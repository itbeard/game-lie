// Realtime transport for a static site: public MQTT brokers over WSS.
// Topics:  <base>/s  host -> all   signed state (retained + heartbeat)
//          <base>/u  player -> host encrypted messages
//          <base>/q  player -> host plaintext "please resend state" pings
import { MqttClient } from './mqtt.js';
import { params, sleep } from './util.js';

export const BROKERS = [
  { name: 'hivemq', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { name: 'emqx', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'mosquitto', url: 'wss://test.mosquitto.org:8081/mqtt' },
];

export function brokerList() {
  const custom = params().get('broker');
  return custom ? [{ name: 'custom', url: custom }] : BROKERS;
}

const base = (code) => `git-blame-lies/v1/${code}`;

export class HostLink {
  constructor(code, { onUp, onSync, onStatus }) {
    this.code = code;
    this.h = { onUp, onSync, onStatus };
    this.client = null;
    this.idx = 0;
  }

  async start(pref = 0) {
    const list = brokerList();
    for (let attempt = 0; !this.client; attempt++) {
      const idx = (pref + attempt) % list.length;
      this.h.onStatus?.('connecting', list[idx].name);
      const c = new MqttClient(list[idx].url, {
        onMessage: (topic, text) => {
          if (topic.endsWith('/u')) this.h.onUp?.(text);
          else if (topic.endsWith('/q')) this.h.onSync?.();
        },
        onStatus: (s) => {
          this.h.onStatus?.(s, list[idx].name);
          if (s === 'online' && this.client === c) this.h.onSync?.();
        },
      });
      try {
        await c.connect();
        this.client = c;
        this.idx = idx;
        c.subscribe(base(this.code) + '/u');
        c.subscribe(base(this.code) + '/q');
        this.h.onStatus?.('online', list[idx].name);
        this.h.onSync?.();
      } catch {
        c.close();
        if ((attempt + 1) % list.length === 0) await sleep(2500);
      }
    }
    return this.idx;
  }

  publishState(text) {
    return this.client?.publish(base(this.code) + '/s', text, true) ?? false;
  }

  /** Remove the retained message so the room disappears from the broker. */
  clear() { this.client?.publish(base(this.code) + '/s', '', true); }
}

export class PlayerLink {
  /**
   * @param {string} code
   * @param {{onState:(text:string)=>Promise<boolean>, onStatus:(s:string, broker:string)=>void}} h
   */
  constructor(code, h) {
    this.code = code;
    this.h = h;
    this.client = null;
    this.found = false;
    this.idx = 0;
  }

  async start(pref = 0) {
    const list = brokerList();
    for (let attempt = 0; !this.found; attempt++) {
      const idx = (pref + attempt) % list.length;
      const name = list[idx].name;
      this.h.onStatus('connecting', name);
      const c = new MqttClient(list[idx].url, {
        onMessage: async (topic, text) => {
          if (!text || this.client !== c) return;
          const ok = await this.h.onState(text);
          if (ok && !this.found) { this.found = true; this.idx = idx; }
        },
        onStatus: (s) => {
          if (this.client !== c) return;
          this.h.onStatus(s === 'online' && !this.found ? 'searching' : s, name);
          if (s === 'online') this.sync();
        },
      });
      this.client = c;
      try {
        await c.connect();
        c.subscribe(base(this.code) + '/s');
        this.h.onStatus(this.found ? 'online' : 'searching', name);
        // retained state usually arrives instantly; the ping makes the host resend it anyway
        for (let i = 0; i < 12 && !this.found; i++) {
          if (i % 3 === 0) this.sync();
          await sleep(500);
        }
      } catch { /* try the next broker */ }
      if (!this.found) {
        this.client = null;
        c.close();
        if ((attempt + 1) % list.length === 0) {
          this.h.onStatus('notfound', name);
          await sleep(2000);
        }
      } else {
        this.h.onStatus('online', name);
      }
    }
    return this.idx;
  }

  sync() { this.client?.publish(base(this.code) + '/q', '1'); }

  send(text) { return this.client?.publish(base(this.code) + '/u', text) ?? false; }

  get online() { return !!this.client?.online; }
}

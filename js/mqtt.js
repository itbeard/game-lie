// A tiny MQTT 3.1.1 client over WebSocket. QoS 0 only, which is all we need:
// CONNECT / SUBSCRIBE / PUBLISH (+retain) / PINGREQ. ~150 lines instead of a 300 KB dependency.

const te = new TextEncoder();
const td = new TextDecoder();

function mqttStr(s) {
  const b = te.encode(s);
  const o = new Uint8Array(2 + b.length);
  o[0] = b.length >> 8;
  o[1] = b.length & 255;
  o.set(b, 2);
  return o;
}

function concat(parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const o = new Uint8Array(len);
  let off = 0;
  for (const p of parts) { o.set(p, off); off += p.length; }
  return o;
}

function packet(first, ...parts) {
  const body = concat(parts);
  const len = [];
  let x = body.length;
  do {
    let d = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) d |= 128;
    len.push(d);
  } while (x > 0);
  return concat([Uint8Array.of(first, ...len), body]);
}

export class MqttClient {
  /**
   * @param {string} url wss://host:port/path (user:pass@ supported)
   * @param {{onMessage?:(topic:string,text:string,retained:boolean)=>void,onStatus?:(s:string)=>void}} opts
   */
  constructor(url, opts = {}) {
    const u = new URL(url);
    this.user = decodeURIComponent(u.username || '');
    this.pass = decodeURIComponent(u.password || '');
    u.username = '';
    u.password = '';
    this.url = u.toString();
    this.opts = opts;
    this.subs = new Set();
    this.ws = null;
    this.online = false;
    this.closed = false;
    this.pid = 1;
    this.buf = new Uint8Array(0);
    this.backoff = 800;
    this.timers = {};
    this._onVis = () => { if (document.visibilityState === 'visible') this.checkAlive(); };
    document.addEventListener('visibilitychange', this._onVis);
    window.addEventListener('online', this._onVis);
  }

  /** Resolves on the first CONNACK, rejects on failure/timeout. Afterwards auto-reconnects forever. */
  connect(timeout = 7000) {
    return new Promise((resolve, reject) => {
      this._first = { resolve, reject };
      this.timers.first = setTimeout(() => {
        if (this._first) { this._first = null; this.close(); reject(new Error('timeout')); }
      }, timeout);
      this._open();
    });
  }

  _status(s) { this.opts.onStatus?.(s); }

  _open() {
    clearTimeout(this.timers.re);
    this._status('connecting');
    let ws;
    try {
      ws = new WebSocket(this.url, ['mqtt']);
    } catch (e) {
      this._fail(e);
      return;
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    this.buf = new Uint8Array(0);
    ws.onopen = () => {
      const clientId = 'gbl-' + Math.random().toString(36).slice(2, 12);
      let flags = 0x02; // clean session
      const payload = [mqttStr(clientId)];
      if (this.user) { flags |= 0x80; payload.push(mqttStr(this.user)); }
      if (this.pass) { flags |= 0x40; payload.push(mqttStr(this.pass)); }
      this._send(packet(0x10, mqttStr('MQTT'), Uint8Array.of(4, flags, 0, 45), ...payload));
      this.timers.ack = setTimeout(() => ws.close(), 6000);
    };
    ws.onmessage = (e) => this._feed(new Uint8Array(e.data));
    ws.onerror = () => {};
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this._down();
      this._fail(new Error('closed'));
    };
  }

  _fail(err) {
    if (this._first) {
      // let the first connect() promise handle it (timeout); just retry quickly
    }
    if (this.closed) return;
    this.timers.re = setTimeout(() => this._open(), this.backoff);
    this.backoff = Math.min(this.backoff * 1.7, 8000);
    void err;
  }

  _down() {
    this.online = false;
    clearTimeout(this.timers.ack);
    clearInterval(this.timers.ping);
    clearTimeout(this.timers.pong);
    this._status('offline');
  }

  _send(bytes) {
    if (this.ws && this.ws.readyState === 1) { this.ws.send(bytes); return true; }
    return false;
  }

  _feed(chunk) {
    this.lastRx = Date.now();
    this.buf = this.buf.length ? concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.buf.length < 2) return;
      let mult = 1, len = 0, i = 1, byte;
      do {
        if (i >= this.buf.length) return; // incomplete length
        byte = this.buf[i++];
        len += (byte & 127) * mult;
        mult *= 128;
      } while (byte & 128 && i < 5);
      if (this.buf.length < i + len) return; // incomplete body
      const first = this.buf[0];
      const body = this.buf.subarray(i, i + len);
      this.buf = this.buf.subarray(i + len);
      try { this._handle(first >> 4, first & 15, body); } catch (e) { console.warn('[mqtt] bad packet', e); }
    }
  }

  _handle(type, flags, body) {
    switch (type) {
      case 2: { // CONNACK
        clearTimeout(this.timers.ack);
        if (body[1] !== 0) { this.ws.close(); return; }
        this.online = true;
        this.backoff = 800;
        for (const t of this.subs) this._sub(t);
        this.timers.ping = setInterval(() => this._ping(), 20000);
        this._status('online');
        if (this._first) {
          clearTimeout(this.timers.first);
          this._first.resolve(this);
          this._first = null;
        }
        break;
      }
      case 3: { // PUBLISH
        const qos = (flags >> 1) & 3;
        const tlen = (body[0] << 8) | body[1];
        const topic = td.decode(body.subarray(2, 2 + tlen));
        let off = 2 + tlen;
        if (qos > 0) {
          const pid = body.subarray(off, off + 2);
          off += 2;
          if (qos === 1) this._send(packet(0x40, pid)); // PUBACK
        }
        const text = td.decode(body.subarray(off));
        this.opts.onMessage?.(topic, text, !!(flags & 1));
        break;
      }
      case 13: // PINGRESP
        clearTimeout(this.timers.pong);
        break;
      default: // SUBACK etc.
        break;
    }
  }

  _ping() {
    if (!this._send(Uint8Array.of(0xc0, 0))) return;
    clearTimeout(this.timers.pong);
    this.timers.pong = setTimeout(() => this.ws?.close(), 8000);
  }

  /** Called when the tab comes back: mobile browsers silently kill sockets in background. */
  checkAlive() {
    if (this.closed) return;
    if (!this.ws || this.ws.readyState > 1) { this.backoff = 300; clearTimeout(this.timers.re); this._open(); return; }
    if (this.online) this._ping();
  }

  _sub(topic) {
    const id = this.pid++ & 0xffff || 1;
    this._send(packet(0x82, Uint8Array.of(id >> 8, id & 255), mqttStr(topic), Uint8Array.of(0)));
  }

  subscribe(topic) {
    this.subs.add(topic);
    if (this.online) this._sub(topic);
  }

  publish(topic, text, retain = false) {
    if (!this.online) return false;
    return this._send(packet(0x30 | (retain ? 1 : 0), mqttStr(topic), te.encode(text)));
  }

  close() {
    this.closed = true;
    clearTimeout(this.timers.re);
    clearTimeout(this.timers.first);
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('online', this._onVis);
    if (this.ws) {
      try { this._send(Uint8Array.of(0xe0, 0)); this.ws.close(); } catch { /* noop */ }
    }
    this._down();
  }
}

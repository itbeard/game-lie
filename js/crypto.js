// Anti-cheat crypto. The audience are programmers: they WILL open DevTools and sniff WebSocket frames.
//  * player -> host messages are encrypted: ECDH P-256 -> HKDF-SHA256 -> AES-GCM-256
//  * host -> all state is signed with ECDSA P-256
//  * room code = fingerprint of the host's signing key, so a forged state is rejected

const te = new TextEncoder();
const td = new TextDecoder();
const S = crypto.subtle;

export const b64 = {
  enc(buf) {
    const b = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s);
  },
  dec(str) {
    const s = atob(str);
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
  },
};

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
export const CODE_LEN = 5;

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };

export async function sha256(data) {
  return new Uint8Array(await S.digest('SHA-256', typeof data === 'string' ? te.encode(data) : data));
}

/** base31 fingerprint of raw bytes */
export async function fingerprint(raw, len = CODE_LEN) {
  const h = await sha256(raw);
  let n = 0n;
  for (const x of h.subarray(0, 16)) n = (n << 8n) | BigInt(x);
  let out = '';
  for (let i = 0; i < len; i++) { out += CODE_ALPHABET[Number(n % 31n)]; n /= 31n; }
  return out;
}

export async function playerIdFromRaw(raw) {
  const h = await sha256(raw);
  return [...h.subarray(0, 6)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------- host keys ----------

export async function createHostKeys() {
  const sig = await S.generateKey(ECDSA, true, ['sign', 'verify']);
  const kx = await S.generateKey(ECDH, true, ['deriveBits']);
  return loadHostKeys({
    sigPriv: await S.exportKey('jwk', sig.privateKey),
    sigPub: await S.exportKey('jwk', sig.publicKey),
    kxPriv: await S.exportKey('jwk', kx.privateKey),
    kxPub: await S.exportKey('jwk', kx.publicKey),
  });
}

/** jwk bundle -> usable keys + derived room code */
export async function loadHostKeys(jwk) {
  const sigPriv = await S.importKey('jwk', jwk.sigPriv, ECDSA, false, ['sign']);
  const sigPub = await S.importKey('jwk', jwk.sigPub, ECDSA, true, ['verify']);
  const kxPriv = await S.importKey('jwk', jwk.kxPriv, ECDH, false, ['deriveBits']);
  const kxPub = await S.importKey('jwk', jwk.kxPub, ECDH, true, []);
  const sigRaw = new Uint8Array(await S.exportKey('raw', sigPub));
  const kxRaw = new Uint8Array(await S.exportKey('raw', kxPub));
  return {
    jwk,
    sigPriv,
    kxPriv,
    sigPubB64: b64.enc(sigRaw),
    kxPubB64: b64.enc(kxRaw),
    code: await fingerprint(sigRaw),
  };
}

export async function signState(keys, payload) {
  const sig = await S.sign(SIGN, keys.sigPriv, te.encode(payload));
  return JSON.stringify({ d: payload, k: keys.sigPubB64, g: b64.enc(sig) });
}

const verifyCache = new Map();
/** Returns parsed state or null if the envelope is forged / for another room. */
export async function openState(code, text) {
  try {
    const env = JSON.parse(text);
    if (!env || typeof env.d !== 'string') return null;
    let key = verifyCache.get(env.k);
    if (!key) {
      const raw = b64.dec(env.k);
      if ((await fingerprint(raw)) !== code) return null;
      key = await S.importKey('raw', raw, ECDSA, false, ['verify']);
      verifyCache.set(env.k, key);
    }
    const ok = await S.verify(SIGN, key, b64.dec(env.g), te.encode(env.d));
    return ok ? JSON.parse(env.d) : null;
  } catch {
    return null;
  }
}

// ---------- ECDH channel ----------

async function deriveAes(priv, pubRaw, code) {
  const pub = await S.importKey('raw', pubRaw, ECDH, false, []);
  const bits = await S.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hk = await S.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return S.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: te.encode('git-blame-lies/v1'), info: te.encode(code) },
    hk,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Player side: persistent identity + encrypt-to-host. */
export class PlayerCrypto {
  static async load(saved) {
    const pc = new PlayerCrypto();
    let jwk = saved;
    if (!jwk) {
      const kp = await S.generateKey(ECDH, true, ['deriveBits']);
      jwk = { priv: await S.exportKey('jwk', kp.privateKey), pub: await S.exportKey('jwk', kp.publicKey) };
    }
    pc.jwk = jwk;
    pc.priv = await S.importKey('jwk', jwk.priv, ECDH, false, ['deriveBits']);
    const pub = await S.importKey('jwk', jwk.pub, ECDH, true, []);
    const raw = new Uint8Array(await S.exportKey('raw', pub));
    pc.pubB64 = b64.enc(raw);
    pc.id = await playerIdFromRaw(raw);
    pc.aes = null;
    pc.aesFor = null;
    return pc;
  }

  async seal(code, hostKxB64, obj) {
    if (this.aesFor !== hostKxB64) {
      this.aes = await deriveAes(this.priv, b64.dec(hostKxB64), code);
      this.aesFor = hostKxB64;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await S.encrypt({ name: 'AES-GCM', iv }, this.aes, te.encode(JSON.stringify(obj)));
    return JSON.stringify({ p: this.pubB64, i: b64.enc(iv), c: b64.enc(ct) });
  }
}

/** Host side: decrypt anything players send. Caches one AES key per player. */
export class HostInbox {
  constructor(keys) {
    this.keys = keys;
    this.cache = new Map();
  }

  async open(text) {
    try {
      const env = JSON.parse(text);
      if (!env || typeof env.p !== 'string' || env.p.length > 120) return null;
      let entry = this.cache.get(env.p);
      if (!entry) {
        const raw = b64.dec(env.p);
        entry = {
          aes: await deriveAes(this.keys.kxPriv, raw, this.keys.code),
          id: await playerIdFromRaw(raw),
        };
        this.cache.set(env.p, entry);
      }
      const pt = await S.decrypt({ name: 'AES-GCM', iv: b64.dec(env.i) }, entry.aes, b64.dec(env.c));
      const msg = JSON.parse(td.decode(pt));
      return msg && typeof msg === 'object' ? { from: entry.id, msg } : null;
    } catch {
      return null;
    }
  }
}

// Web Push with nothing but WebCrypto: message encryption (RFC 8291, aes128gcm) and the VAPID
// signature (RFC 8292) that push services ask for. Plain .mjs so scripts/reminders-check.mjs can run
// the same file under Node.

const enc = new TextEncoder();
export const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64url = (s) => Uint8Array.from(
  atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), (c) => c.charCodeAt(0));
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

// `keys` is the browser's subscription.keys: { p256dh, auth }
export async function encrypt(text, keys) {
  const theirs = unb64url(keys.p256dh), auth = unb64url(keys.auth);
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const pair = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, curve, false, []) }, pair.privateKey, 256));
  const ikm = await hkdf(auth, shared, join(enc.encode("WebPush: info\0"), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // one record, so its padding delimiter is 2 ("last record")
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(enc.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, sealed); // record size 4096
}

// publicKey: 65 raw bytes, privateKey: 32 raw bytes, both base64url
export async function vapidHeader(endpoint, { publicKey, privateKey, subject }, now = Date.now()) {
  const pub = unb64url(publicKey);
  const key = await crypto.subtle.importKey("jwk",
    { kty: "EC", crv: "P-256", d: privateKey, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true },
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (o) => b64url(enc.encode(JSON.stringify(o)));
  const body = part({ typ: "JWT", alg: "ES256" }) + "." +
    part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject });
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(body));
  return `vapid t=${body}.${b64url(sig)}, k=${publicKey}`;
}

// The status of the push service. 404 and 410 mean the subscription is gone for good.
export async function sendPush(sub, message, vapid) {
  const res = await fetch(sub.endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
      TTL: "14400", Urgency: "normal", Authorization: await vapidHeader(sub.endpoint, vapid),
    },
    body: await encrypt(JSON.stringify(message), sub),
  });
  return res.status;
}

// Only the real push services. The function posts to whatever address a caller hands it, so without
// this it could be pointed at anything.
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
export function validSubscription(s) {
  try {
    const url = new URL(s.endpoint);
    return url.protocol === "https:" && !url.port && s.endpoint.length < 1000 && PUSH_HOSTS.some((h) => h.test(url.hostname)) &&
      unb64url(s.keys.p256dh).length === 65 && unb64url(s.keys.auth).length === 16;
  } catch { return false; }
}

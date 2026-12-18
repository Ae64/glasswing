// End-to-end encryption for proof photos.
// The admin's device holds a private ECDH key (in IndexedDB, plus a passphrase-protected backup file).
// The user's device only ever sees the public key, encrypts each photo to it, uploads the ciphertext and
// keeps nothing. Anyone who logs in as the user — or reads the database — sees only unreadable bytes.
import * as db from './db.js';

const EC = { name: 'ECDH', namedCurve: 'P-256' };
const enc = new TextEncoder(), dec = new TextDecoder();

// ---------------------------------------------------------------- user side
export async function adminPublicKey() {
  const rows = await db.list('app_config', { key: 'proof_public_key' });
  if (!rows[0]) return null;
  return crypto.subtle.importKey('jwk', rows[0].value, EC, false, []);
}

/** Encrypt bytes to the admin key. Layout: [1 version][65 ephemeral pubkey][12 iv][ciphertext]. */
export async function encryptForAdmin(bytes, pub) {
  const eph = await crypto.subtle.generateKey(EC, false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey({ name: 'ECDH', public: pub }, eph.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, bytes));
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const out = new Uint8Array(1 + raw.length + 12 + ct.length);
  out[0] = 1; out.set(raw, 1); out.set(iv, 66); out.set(ct, 78);
  return out;
}

// ---------------------------------------------------------------- admin side
export async function decryptWith(priv, blob) {
  if (blob[0] !== 1) throw new Error('Unknown format');
  const eph = await crypto.subtle.importKey('raw', blob.slice(1, 66), EC, false, []);
  const aes = await crypto.subtle.deriveKey({ name: 'ECDH', public: eph }, priv, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(66, 78) }, aes, blob.slice(78)));
}

/** Make a new key pair. Returns a backup file body; the private key is also kept on this device. */
export async function createAdminKeys(passphrase) {
  const kp = await crypto.subtle.generateKey(EC, true, ['deriveKey']);
  const pubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const backup = await wrap(privJwk, passphrase);
  await keepOnDevice(privJwk);
  await db.upsert('app_config', { key: 'proof_public_key', value: pubJwk });
  return JSON.stringify({ glasswing: 'proof-key', v: 1, pub: pubJwk, ...backup });
}

export async function restoreFromBackup(text, passphrase) {
  const b = JSON.parse(text);
  const privJwk = await unwrap(b, passphrase);
  await keepOnDevice(privJwk);
  return true;
}

export async function deviceKey() {
  return (await idb('get')) || null;
}
export const forgetDeviceKey = () => idb('delete');

// Passphrase wrapping: PBKDF2-SHA256 (600k) -> AES-GCM.
async function kdf(pass, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function wrap(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await kdf(pass, salt), enc.encode(JSON.stringify(obj)));
  return { salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}
async function unwrap(b, pass) {
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(b.iv) }, await kdf(pass, unb64(b.salt)), unb64(b.ct));
    return JSON.parse(dec.decode(pt));
  } catch { throw new Error('Wrong passphrase or damaged backup'); }
}

// The private key lives in IndexedDB on the admin's device only, as a non-extractable CryptoKey:
// scripts can use it to decrypt but can never read the key material back out.
async function keepOnDevice(jwk) { await idb('put', await crypto.subtle.importKey('jwk', jwk, EC, false, ['deriveKey'])); }
function idb(op, value) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('glasswing-keys', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('k');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const tx = r.result.transaction('k', op === 'get' ? 'readonly' : 'readwrite');
      const st = tx.objectStore('k');
      const q = op === 'get' ? st.get('proof') : op === 'put' ? st.put(value, 'proof') : st.delete('proof');
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    };
  });
}

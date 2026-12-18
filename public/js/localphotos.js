// Her own copies of proof photos, kept only in this browser's storage on her device.
// The server only ever gets the sealed copy that just the admin can open, so signing in
// to her account somewhere else shows nothing.
const DB = 'glasswing-photos', STORE = 'photos';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); res(req?.result); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  });
}

export const savePhoto = (path, blob) => run('readwrite', s => s.put(blob, path)).catch(() => {});
export const getPhoto = (path) => run('readonly', s => s.get(path)).catch(() => null);
export const removePhoto = (path) => run('readwrite', s => s.delete(path)).catch(() => {});

// Ask the browser not to clear these when space runs low.
navigator.storage?.persist?.().catch(() => {});

/* IndexedDB for cover images. The database name is prefixed with the tool name because the origin
   (afonsobranco.github.io) is shared with the hub and the other tools. Store: covers (keyPath id = book id). */
const DB_NAME = 'reading-list';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (!('indexedDB' in self)) return reject(new Error('IndexedDB is not available'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('covers')) req.result.createObjectStore('covers', { keyPath: 'id' }); };
    req.onsuccess = () => { const db = req.result; db.onversionchange = () => { db.close(); dbp = null; }; resolve(db); };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('The database is open in another tab with an older version'));
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}
const done = tx => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('aborted')); });
const result = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export async function getCover(id) { const db = await open(); return (await result(db.transaction('covers').objectStore('covers').get(id)))?.blob || null; }
export async function putCover(id, blob) { const db = await open(); const tx = db.transaction('covers', 'readwrite'); tx.objectStore('covers').put({ id, blob }); return done(tx); }
export async function delCover(id) { const db = await open(); const tx = db.transaction('covers', 'readwrite'); tx.objectStore('covers').delete(id); return done(tx); }
export async function allCovers() { const db = await open(); return result(db.transaction('covers').objectStore('covers').getAll()); }
/** Replace every cover in one transaction (used by sync pulls, restores and undo). */
export async function replaceCovers(entries) {
  const db = await open(); const tx = db.transaction('covers', 'readwrite'); const st = tx.objectStore('covers');
  st.clear(); for (const e of entries) if (e.blob) st.put(e);
  return done(tx);
}

/* IndexedDB storage. Database name is prefixed with the tool name because the origin
   (afonsobranco.github.io) is shared with the hub and the other tools.
   Stores: items (keyPath id) and photos (keyPath id, index itemId; holds the JPEG blob and a thumbnail). */
const DB_NAME = 'warranty-vault';
const DB_VERSION = 1;
let dbp = null;

export function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (!('indexedDB' in self)) return reject(new Error('IndexedDB is not available'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' }).createIndex('itemId', 'itemId');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbp = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('The database is open in another tab with an older version'));
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}

const done = tx => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('Transaction aborted')); });
const result = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export async function allItems() {
  const db = await open();
  return result(db.transaction('items').objectStore('items').getAll());
}

/* Saves an item together with any new photo records, and deletes removed photos, in one transaction. */
export async function saveItem(item, { addPhotos = [], removePhotoIds = [] } = {}) {
  const db = await open();
  const tx = db.transaction(['items', 'photos'], 'readwrite');
  tx.objectStore('items').put(item);
  const ps = tx.objectStore('photos');
  for (const p of addPhotos) ps.put(p);
  for (const id of removePhotoIds) ps.delete(id);
  return done(tx);
}

export async function getPhoto(id) {
  const db = await open();
  return result(db.transaction('photos').objectStore('photos').get(id));
}

export async function photosOf(itemId) {
  const db = await open();
  return result(db.transaction('photos').objectStore('photos').index('itemId').getAll(itemId));
}

export async function allPhotos() {
  const db = await open();
  return result(db.transaction('photos').objectStore('photos').getAll());
}

/* Deletes an item and its photos; returns what was deleted so it can be restored (undo). */
export async function deleteItem(id) {
  const db = await open();
  const tx = db.transaction(['items', 'photos'], 'readwrite');
  const items = tx.objectStore('items'), photos = tx.objectStore('photos');
  const item = await result(items.get(id));
  const ph = await result(photos.index('itemId').getAll(id));
  items.delete(id);
  for (const p of ph) photos.delete(p.id);
  await done(tx);
  return { item, photos: ph };
}

export async function restore({ item, photos }) {
  return saveItem(item, { addPhotos: photos });
}

/* Writes many items and photos at once (import). With replace, clears everything first. */
export async function bulkPut(items, photos, { replace = false, removePhotoIds = [] } = {}) {
  const db = await open();
  const tx = db.transaction(['items', 'photos'], 'readwrite');
  const is = tx.objectStore('items'), ps = tx.objectStore('photos');
  if (replace) { is.clear(); ps.clear(); }
  for (const id of removePhotoIds) ps.delete(id);
  for (const it of items) is.put(it);
  for (const p of photos) ps.put(p);
  return done(tx);
}

export async function clearAll() { return bulkPut([], [], { replace: true }); }

/* Total bytes of stored photos (full size + thumbnails). */
export async function photoBytes() {
  const db = await open();
  return new Promise((resolve, reject) => {
    let total = 0, count = 0;
    const req = db.transaction('photos').objectStore('photos').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve({ total, count });
      total += (c.value.blob?.size || 0) + (c.value.thumb?.size || 0);
      count++;
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

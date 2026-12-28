// Pages waiting to be sent, on disk. What's shown in lists and what's sent are kept apart, so that
// thousands of waiting pages can be listed without reading them.

/** @returns {Promise<IDBDatabase>} */
const open = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('waiting', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('items', { keyPath: 'id' });
    request.result.createObjectStore('contents');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('blocked'));
});

/** @type {Promise<IDBDatabase> | undefined} */
let opening;
const database = () => (opening ??= open().then((db) => {
  db.onclose = db.onversionchange = () => { opening = undefined; };
  return db;
}, (error) => {
  opening = undefined;
  throw error;
}));

/**
 * @template T
 * @param {IDBTransactionMode} mode
 * @param {(items: IDBObjectStore, contents: IDBObjectStore) => IDBRequest<T> | void} work
 * @returns {Promise<T>} settled once the change is on disk
 */
async function transaction(mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['items', 'contents'], mode);
    const request = work(tx.objectStore('items'), tx.objectStore('contents'));
    tx.oncomplete = () => resolve(/** @type {T} */ (request?.result));
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('aborted'));
  });
}

/** @param {Uint8Array<ArrayBuffer>} bytes @param {CompressionStream | DecompressionStream} through */
const pipe = async (bytes, through) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(/** @type {any} */ (through))).arrayBuffer());

export const store = {
  /** @returns {Promise<Item[]>} */
  items: () => transaction('readonly', (items) => items.getAll()),

  // `wanted` is asked inside the transaction. Transactions run in the order in which they begin, so whatever is
  // removed after that is removed for good.

  /**
   * @param {Item} item
   * @param {Uint8Array<ArrayBuffer>} content
   * @param {() => boolean} wanted
   * @returns {Promise<number>} bytes on disk
   */
  async add(item, content, wanted) {
    const packed = await pipe(content, new CompressionStream('gzip'));
    await transaction('readwrite', (items, contents) => {
      if (!wanted()) return;
      items.put({ ...item, stored: packed.byteLength });
      contents.put(packed.buffer, item.id);
    });
    return packed.byteLength;
  },

  /** @param {Item[]} changed @param {(item: Item) => boolean} wanted */
  update: (changed, wanted) => transaction('readwrite', (items) => { for (const item of changed) if (wanted(item)) items.put(item); }),

  /** @param {string} id @returns {Promise<Uint8Array<ArrayBuffer> | undefined>} */
  async content(id) {
    const packed = await transaction('readonly', (_, contents) => contents.get(id));
    return packed && pipe(new Uint8Array(packed), new DecompressionStream('gzip'));
  },

  /** @param {string[]} ids */
  remove: (ids) => transaction('readwrite', (items, contents) => {
    for (const id of ids) {
      items.delete(id);
      contents.delete(id);
    }
  }),
};

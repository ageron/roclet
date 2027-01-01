import { descendingByNumber } from '../shared/ordering.mjs';
import { sha256 } from './offline-cache.mjs';

function conflict() {
  return Object.assign(new Error('Another tab changed this draft. Download your edits or save a recovery copy before reopening it.'), {name:'DraftConflictError'});
}

function uncertain() {
  return Object.assign(new Error('A previous save could not be confirmed. Download your edits before reopening this draft.'), {name:'OutcomeUnknown'});
}

// Visibility belongs to the store and may have changed after the commit.
function payload(record) {
  const {_storageVersion, _hiddenFromRecents, ...content} = record;
  return content;
}

function immutable(value) {
  if (value && typeof value === 'object' && !(value instanceof Blob)) {
    Object.freeze(value);
    for (const field of Object.values(value)) immutable(field);
  }
  return value;
}

// v1 records contain plain data and immutable attachment blobs. A matching
// digest field and length alone cannot prove that both copies have those bytes.
function sameData(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Blob || b instanceof Blob) return a instanceof Blob && b instanceof Blob && a.size === b.size && a.type === b.type;
  if (Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== b.length)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b,key) && sameData(a[key], b[key]));
}

// Browser Blobs are immutable. Hash each handle once, including a restored
// ticket or a replay read back from IndexedDB, outside the write transaction.
const digests = new WeakMap();
async function verifyBlobs(record) {
  for (const file of record.attachments ?? []) {
    if (!(file.blob instanceof Blob)) throw conflict();
    if (!digests.has(file.blob)) digests.set(file.blob, await sha256(await file.blob.arrayBuffer()));
    if (digests.get(file.blob) !== file.sha256) throw conflict();
  }
}

const defaultDatabase = 'roclet-notebooks-v1';

// Transactional browser recovery with optimistic concurrency: a stale tab cannot
// overwrite a draft saved by another tab. Export/fork preserves its local edits.
export class DraftStore {
  #db;
  #opening;
  #resolveDefault;
  #versions = new Map();
  #unconfirmed = new Map();

  constructor(name = defaultDatabase) {
    this.name = name;
    this.#resolveDefault = name === defaultDatabase;
  }
  async open() {
    if (this.#db) return this.#db;
    return this.#opening ??= this.#connect().finally(() => { this.#opening = null; });
  }
  async #connect() {
    // Reuse an existing app database across product renames. Test stores always
    // provide an explicit name. Never move or delete the user's draft records.
    if (this.#resolveDefault) {
      this.#resolveDefault = false;
      const databases = await indexedDB.databases?.().catch(() => []) ?? [];
      if (!databases.some(db => db.name === this.name)) {
        const previous = databases.filter(db => /^roclet-[a-z]+-v1$/.test(db.name));
        if (previous.length === 1) this.name = previous[0].name;
      }
    }
    this.#db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts', { keyPath: 'id' });
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          if (this.#db === db) this.#db = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Close another Roclet tab to finish opening storage.'));
    });
    return this.#db;
  }
  async transact(mode, operation) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('drafts', mode);
      const request = operation(transaction.objectStore('drafts'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = event => reject(event.target.error ?? transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error('Draft save was interrupted.'));
    });
  }

  // Prepare only when the preceding write has settled. The ticket survives
  // structured cloning and can be retried without the original store instance.
  prepareSave(record) {
    if (this.#unconfirmed.has(record.id)) throw uncertain();
    const create = !this.#versions.has(record.id);
    const snapshot = structuredClone(payload(record));
    // Keep immutable source handles for deduplication across autosaves.
    snapshot.attachments?.forEach((file,i) => { file.blob = record.attachments[i].blob; });
    return immutable({
      record: snapshot, create,
      expected: create ? null : this.#versions.get(record.id),
      next: crypto.randomUUID(),
    });
  }

  async commitSave(ticket) {
    const {record, create, expected, next} = immutable(ticket);
    if (typeof next !== 'string' || !next || next === expected ||
        typeof create !== 'boolean' || (create && expected !== null)) throw conflict();
    const {id} = record;
    if (this.#unconfirmed.has(id) && this.#unconfirmed.get(id) !== next) throw uncertain();
    if (record.attachments?.length) await verifyBlobs(record);
    const db = await this.open();
    const duplicate = await new Promise((resolve, reject) => {
      const tx = db.transaction('drafts','readwrite'), store = tx.objectStore('drafts'), read = store.get(id);
      let old, failure;
      read.onsuccess = () => {
        const existing = read.result;
        try {
          if (existing?._storageVersion === next) {
            if (!sameData(payload(existing), record)) throw conflict();
            old = existing;
            return;
          }
          if (create ? existing : !existing || (existing._storageVersion ?? null) !== expected) throw conflict();
          store.put({...record, _hiddenFromRecents:existing?._hiddenFromRecents === true, _storageVersion:next});
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(old);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Draft save was interrupted.'));
    });
    // A replay never writes. Any intervening write still invalidates the next CAS.
    if (duplicate) await verifyBlobs(duplicate);
    this.#versions.set(id, next);
    return {version:next, duplicate:!!duplicate};
  }

  async save(record) {
    const ticket = this.prepareSave(record);
    try {
      return await this.commitSave(ticket);
    } catch (error) {
      if (error.name !== 'OutcomeUnknown') throw error;
      this.#unconfirmed.set(ticket.record.id, ticket.next);
      // A second failure leaves this ID blocked until reconciliation or a
      // fresh store on reload. A recovery copy always has its own identity.
      const receipt = await this.commitSave(ticket);
      this.#unconfirmed.delete(ticket.record.id);
      return receipt;
    }
  }
  async get(id) {
    const record = await this.transact('readonly', store => store.get(id));
    if (record) this.#versions.set(id, record._storageVersion ?? null);
    return record;
  }
  async list() {
    const records = await this.transact('readonly', store => store.getAll());
    // Listing recents must never advance a writer's expected version.
    for (const record of records) {
      if (!this.#versions.has(record.id)) this.#versions.set(record.id, record._storageVersion ?? null);
    }
    return descendingByNumber(records.filter(record => !record._hiddenFromRecents), record => record.updatedAt);
  }
  // History visibility is separate from draft contents and concurrency tokens.
  // An autosave from an already-open tab must not undo removal from recents.
  async removeFromRecents(id) {
    await this.transact('readwrite', store => {
      const read = store.get(id);
      read.onsuccess = () => {
        if (read.result) store.put({...read.result, _hiddenFromRecents:true});
      };
      return read;
    });
  }
  // Another instance on the same database, with its own optimistic-concurrency
  // tokens: each notebook panel saves through its own instance.
  async fork() {
    await this.open();
    const store = new DraftStore(this.name);
    store.#resolveDefault = false;
    return store;
  }
  close() { this.#db?.close(); this.#db = null; }
}

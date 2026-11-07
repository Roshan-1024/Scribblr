// Tiny IndexedDB key-value store for data kept on this device (offline caches, undo history).
// Every call fails soft: if storage is unavailable, reads return undefined and writes are skipped.

const DB_NAME = 'scribblr-kv';
const STORE = 'kv';
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return db()
    .then((d) => new Promise<T | undefined>((res) => {
      const req = fn(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => res(req.result);
      req.onerror = () => res(undefined);
    }))
    .catch(() => undefined);
}

export const kvGet = <T>(key: string) => run<T>('readonly', (s) => s.get(key) as IDBRequest<T>);
export const kvSet = (key: string, value: unknown) => run('readwrite', (s) => s.put(value, key)).then(() => {});
export const kvDel = (key: string) => run('readwrite', (s) => s.delete(key)).then(() => {});
export const kvKeys = async (prefix: string) =>
  ((await run<IDBValidKey[]>('readonly', (s) => s.getAllKeys())) ?? []).map(String).filter((k) => k.startsWith(prefix));

/** Remove everything Scribblr stored on this device (used on sign-out). */
export async function clearAllLocalData() {
  try { dbp && (await dbp).close(); } catch { /* ignore */ }
  dbp = null;
  const names = (await indexedDB.databases?.().catch(() => [])) ?? [];
  await Promise.all(
    names.map((d) => d.name).filter((n): n is string => !!n && n.startsWith('scribblr-'))
      .map((n) => new Promise<void>((res) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => res(); })),
  );
  try {
    Object.keys(localStorage).filter((k) => k.startsWith('scribblr-') && k !== 'scribblr-tools').forEach((k) => localStorage.removeItem(k));
  } catch { /* ignore */ }
}

/** Ids of boards whose drawings are saved on this device (opened here at least once). */
export async function localBoardIds(): Promise<Set<string>> {
  const names = (await indexedDB.databases?.().catch(() => [])) ?? [];
  return new Set(names.map((d) => d.name ?? '').filter((n) => n.startsWith('scribblr-board-')).map((n) => n.slice('scribblr-board-'.length)));
}

/** Vorschaubilder der Startseite in IndexedDB. */
let db: Promise<IDBDatabase> | null = null;
const open = () =>
  (db ??= new Promise((res, rej) => {
    const r = indexedDB.open("velinpdf-thumbs", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("t");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));

async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const s = (await open()).transaction("t", mode).objectStore("t");
    return await new Promise((res, rej) => {
      const r = f(s);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  } catch {
    return undefined; // Vorschaubilder sind verzichtbar
  }
}
export const getThumb = (path: string) => run<string>("readonly", (s) => s.get(path));
export const putThumb = (path: string, url: string) => run("readwrite", (s) => s.put(url, path));
export const dropThumb = (path: string) => run("readwrite", (s) => s.delete(path));

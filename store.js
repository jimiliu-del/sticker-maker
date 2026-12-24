// 貼紙留存：存在這支手機的瀏覽器裡（IndexedDB），不會上傳到任何地方
const DB = "sticker-maker", STORE = "items";
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode); const st = t.objectStore(STORE);
    const out = fn(st);
    t.oncomplete = () => res(out && "result" in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const putRec = (rec) => tx("readwrite", (s) => s.put(rec));
export const delRec = (id) => tx("readwrite", (s) => s.delete(id));
export const allRecs = () => tx("readonly", (s) => s.getAll());
// 請瀏覽器不要自動清掉（iPhone 加到主畫面後才比較保險）
export const askPersist = () => navigator.storage?.persist?.().catch(() => false);

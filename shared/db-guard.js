// 新旧两个 App 共用的本地数据库保护：
// 1. 跨页面广播：一个页面写了本地数据库，另一个同时打开的页面马上读进内存（避免读到旧数据、被同步游标跳过）
// 2. 同步锁：同一时间只有一个页面在和云端同步
// 3. 账号归属：本地数据记下属于哪个账号；换账号登录时先清空本机数据，避免 A 的数据被写进 B
const CH = "BroadcastChannel" in self ? new BroadcastChannel("study-cards-db") : null;
const TAB = Math.random().toString(36).slice(2);

export function broadcast(msg) { try { CH?.postMessage({ ...msg, tab: TAB }); } catch {} }
export function onBroadcast(fn) { CH?.addEventListener("message", e => { if (e.data?.tab !== TAB) fn(e.data); }); }

// 读出指定 id 的最新记录（别的页面刚写过的）
export function idbGetMany(idb, ids) {
  return new Promise((res, rej) => {
    const out = []; const tx = idb.transaction("items"); const st = tx.objectStore("items");
    for (const id of ids) { const r = st.get(id); r.onsuccess = () => { if (r.result) out.push(r.result); }; }
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error);
  });
}

// 拿到锁才同步；拿不到（别的页面正在同步）就跳过这一次
export async function withSyncLock(fn) {
  if (!navigator.locks) return fn();
  return navigator.locks.request("study-cards-sync", { ifAvailable: true }, lock => (lock ? fn() : false));
}

function metaGet(idb, key) { return new Promise((res, rej) => { const r = idb.transaction("meta").objectStore("meta").get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function metaPut(idb, key, val) { return new Promise((res, rej) => { const tx = idb.transaction("meta", "readwrite"); tx.objectStore("meta").put(val, key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }

// 清空本机数据（items + 同步游标），并通知其他页面
export function wipeLocal(idb) {
  return new Promise((res, rej) => {
    const tx = idb.transaction(["items", "meta"], "readwrite");
    tx.objectStore("items").clear(); tx.objectStore("meta").clear();
    tx.oncomplete = () => {
      try { for (const k of Object.keys(localStorage)) if (/^zw_/.test(k)) localStorage.removeItem(k); } catch {}
      broadcast({ type: "wipe" }); res();
    };
    tx.onerror = () => rej(tx.error);
  });
}

// 登录后调用：本机数据属于别的账号 → 清空；还没有归属（老数据或未登录时建的）→ 归给当前账号
// 返回 true 表示清空过，调用方要重新载入内存
export async function ensureOwner(idb, userId) {
  if (!userId) return false;
  const owner = await metaGet(idb, "owner");
  if (owner === userId) return false;
  if (owner) { await wipeLocal(idb); await metaPut(idb, "owner", userId); return true; }
  await metaPut(idb, "owner", userId);
  return false;
}

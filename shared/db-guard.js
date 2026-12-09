// 刷题 App、知万物、书读共用的本地数据库保护：
// 1. 跨页面广播：一个页面写了本地数据库，另一个同时打开的页面马上读进内存（避免读到旧数据、被同步游标跳过）
// 2. 同步锁：同一时间只有一个页面在和云端同步
// 3. 账号归属：本地数据记下属于哪个账号；换账号登录时把本机数据换成新账号的，避免 A 的数据被写进 B
//    还没上传的改动不会丢：按账号暂存在 meta "stash_<账号>"（未登录时建的记在 "stash_anon"），那个账号再登录时放回去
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

// 清空本机数据（items + 同步游标），并通知其他页面。
// 没上传的改动先暂存到 stash_<原账号>，其他账号的暂存原样保留。一个事务完成，失败就什么都不改。
export function wipeLocal(idb) {
  return new Promise((res, rej) => {
    const tx = idb.transaction(["items", "meta"], "readwrite");
    const items = tx.objectStore("items"), meta = tx.objectStore("meta");
    const keep = []; let owner, dirty = [];
    meta.openCursor().onsuccess = e => {
      const c = e.target.result;
      if (c) { if (/^stash_/.test(c.key)) keep.push([c.key, c.value]); if (c.key === "owner") owner = c.value; c.continue(); return; }
      items.getAll().onsuccess = ev => {
        dirty = ev.target.result.filter(it => it.dirty);
        items.clear(); meta.clear();
        for (const [k, v] of keep) meta.put(v, k);
        if (dirty.length) {
          const key = "stash_" + (owner || "anon");
          const prev = keep.find(([k]) => k === key)?.[1] || [];
          const byId = new Map(prev.map(it => [it.id, it])); for (const it of dirty) byId.set(it.id, it);
          meta.put([...byId.values()], key);
        }
      };
    };
    tx.oncomplete = () => {
      try { for (const k of Object.keys(localStorage)) if (/^zw_/.test(k)) localStorage.removeItem(k); } catch {}
      broadcast({ type: "wipe" }); res(dirty.length);
    };
    tx.onerror = () => rej(tx.error);
  });
}

// 把暂存的改动放回本机（仍标为待上传），返回放回了几条
function restoreStash(idb, userId) {
  return new Promise((res, rej) => {
    const tx = idb.transaction(["items", "meta"], "readwrite");
    const items = tx.objectStore("items"), meta = tx.objectStore("meta"); let n = 0;
    meta.get("stash_" + userId).onsuccess = e => {
      const list = e.target.result; if (!list?.length) return;
      for (const it of list) items.put({ ...it, dirty: true });
      meta.delete("stash_" + userId); n = list.length;
    };
    tx.oncomplete = () => { if (n) broadcast({ type: "wipe" }); res(n); }; tx.onerror = () => rej(tx.error);
  });
}
const hasItems = idb => new Promise((res, rej) => { const r = idb.transaction("items").objectStore("items").count(); r.onsuccess = () => res(r.result > 0); r.onerror = () => rej(r.error); });

// 登录后调用：本机数据属于别的账号 → 暂存未上传的改动后清空；还没有归属（未登录时建的）→ 归给当前账号。
// opts.confirmClaim()：可选，返回 false 时不把未登录时的数据并进这个账号（暂存为 stash_anon）。
// 返回 true 表示本机数据换过了，调用方要重新载入内存
export async function ensureOwner(idb, userId, opts = {}) {
  if (!userId) return false;
  const owner = await metaGet(idb, "owner");
  if (owner === userId) return false;
  let changed = false;
  if (owner || (opts.confirmClaim && await hasItems(idb) && !(await opts.confirmClaim()))) { await wipeLocal(idb); changed = true; }
  await metaPut(idb, "owner", userId);
  if (await restoreStash(idb, userId)) changed = true;
  return changed;
}

// 退出登录后调用：本机回到"未登录"状态，并放回未登录时暂存的数据
export async function enterAnon(idb) {
  await wipeLocal(idb);
  await restoreStash(idb, "anon");
}

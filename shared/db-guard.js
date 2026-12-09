// 刷题 App、知万物、书读、单词go 共用的本地数据库保护（导出的函数名和参数与第一版兼容）：
// 1. 跨页面广播：一个页面写了本地数据库，另一个同时打开的页面马上读进内存
// 2. 同步锁：同一时间只有一个页面在和云端同步；浏览器没有 Web Locks 时用 localStorage 租约代替
// 3. 账号归属：本地数据记下属于哪个账号；换账号或退出时，还没上传的记录先按账号单独保管（不删除），
//    下次这个账号登录时自动放回去再上传；归属不明的未上传记录要用户确认后才归入当前账号
// 4. syncItems：统一的同步流程（从本地数据库读待上传记录、稳定的分页游标、固定账号、过期就停）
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

// ---------- 同步锁 ----------
const LEASE_KEY = "study-cards-sync-lease", LEASE_MS = 60000;
function takeLease() {
  try {
    const now = Date.now(); const cur = JSON.parse(localStorage.getItem(LEASE_KEY) || "null");
    if (cur && cur.tab !== TAB && cur.until > now) return false;
    localStorage.setItem(LEASE_KEY, JSON.stringify({ tab: TAB, until: now + LEASE_MS }));
    return JSON.parse(localStorage.getItem(LEASE_KEY)).tab === TAB;
  } catch { return true; }
}
function dropLease() { try { const cur = JSON.parse(localStorage.getItem(LEASE_KEY) || "null"); if (cur?.tab === TAB) localStorage.removeItem(LEASE_KEY); } catch {} }
// 拿到锁才执行 fn；拿不到（别的页面正在同步）返回 false，调用方应稍后重试
export async function withSyncLock(fn) {
  if (navigator.locks) return navigator.locks.request("study-cards-sync", { ifAvailable: true }, lock => (lock ? fn() : false));
  if (!takeLease()) return false;
  try { return await fn(); } finally { dropLease(); }
}

// ---------- meta ----------
function metaGet(idb, key) { return new Promise((res, rej) => { const r = idb.transaction("meta").objectStore("meta").get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function metaPut(idb, key, val) { return new Promise((res, rej) => { const tx = idb.transaction("meta", "readwrite"); tx.objectStore("meta").put(val, key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
export const getOwner = idb => metaGet(idb, "owner");
const STASH = "stash:"; // meta 里 "stash:<账号id>" / "stash:unclaimed" 保存还没上传的记录
const allItems = idb => new Promise((res, rej) => { const r = idb.transaction("items").objectStore("items").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
export async function dirtyItems(idb) { return (await allItems(idb)).filter(it => it.dirty); }

// 清空本机数据，并通知其他页面。还没上传的记录不会删除：按当前归属账号保管起来
export async function wipeLocal(idb) {
  const owner = await getOwner(idb);
  const dirty = await dirtyItems(idb);
  const stashKey = STASH + (owner || "unclaimed");
  const old = dirty.length ? (await metaGet(idb, stashKey)) || [] : [];
  const metaKeys = await new Promise((res, rej) => { const r = idb.transaction("meta").objectStore("meta").getAllKeys(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  await new Promise((res, rej) => {
    const tx = idb.transaction(["items", "meta"], "readwrite");
    const ms = tx.objectStore("meta");
    if (dirty.length) { const byId = new Map(old.map(it => [it.id, it])); for (const it of dirty) { const o = byId.get(it.id); if (!o || it.updated_at >= o.updated_at) byId.set(it.id, it); } ms.put([...byId.values()], stashKey); }
    tx.objectStore("items").clear();
    for (const k of metaKeys) if (!String(k).startsWith(STASH)) ms.delete(k);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
  try { for (const k of Object.keys(localStorage)) if (/^zw_/.test(k)) localStorage.removeItem(k); } catch {}
  broadcast({ type: "wipe" });
  return dirty.length;
}

async function restoreStash(idb, key) {
  const list = (await metaGet(idb, key)) || [];
  if (!list.length) return 0;
  await new Promise((res, rej) => {
    const tx = idb.transaction(["items", "meta"], "readwrite"); const st = tx.objectStore("items");
    for (const it of list) st.put({ ...it, dirty: true });
    tx.objectStore("meta").delete(key);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
  broadcast({ type: "items", ids: list.map(it => it.id) });
  return list.length;
}
export async function unclaimedCount(idb) { return ((await metaGet(idb, STASH + "unclaimed")) || []).length; }
export const claimUnclaimed = idb => restoreStash(idb, STASH + "unclaimed");

// 登录后调用。返回 true 表示本机数据变过，调用方要重新载入内存。
// - 本机数据属于别的账号：那个账号没上传的记录先保管，再清空
// - 本机数据归属不明（老版本或未登录时建的）：没上传的记录先保管为「待认领」，问用户要不要归入当前账号
// - 这个账号以前被保管的记录：放回来，下次同步上传
// opts.confirmClaim(n) 返回 Promise<boolean>；不传时用浏览器确认框
export async function ensureOwner(idb, userId, opts = {}) {
  if (!userId) return false;
  const owner = await getOwner(idb);
  let changed = false;
  if (owner !== userId) {
    await wipeLocal(idb);
    await metaPut(idb, "owner", userId);
    changed = true;
  }
  if (await restoreStash(idb, STASH + userId)) changed = true;
  const n = await unclaimedCount(idb);
  if (n) {
    const ask = opts.confirmClaim || (k => Promise.resolve(confirm(`这台设备上有 ${k} 条登录前（或旧版本）产生、还没上传的学习记录。\n要把它们归入现在登录的账号吗？\n\n选「取消」会继续单独保管，不会删除，下次登录时还会再问。`)));
    if (await ask(n)) { await claimUnclaimed(idb); changed = true; }
  }
  return changed;
}

// ---------- 同步 ----------
// 冲突规则：同一条记录以 updated_at（最后修改时间）较新的为准；时间相同时以云端为准。
// 拉取游标用 (server_ts, id) 两个字段，避免同一时间戳的记录跨页时漏掉。
// sb: supabase 客户端；userId: 开始同步时的账号（全程固定）；isCurrent(): 账号或页面代次变了就返回 false，立即停止
// memory: 页面内存里的 Map（可选），同步结果写回它；onPulled(list): 拉到新记录时回调
// skip(it): 可选，返回 true 的待上传记录这次不上传（书读「只保存在这台设备」的书），仍保持待上传、换账号时照样暂存
export async function syncItems({ sb, idb, userId, isCurrent = () => true, memory, onPulled, skip }) {
  const stale = () => !isCurrent();
  if ((await getOwner(idb)) !== userId) throw new Error("本机数据不属于当前账号，已停止同步");
  const curKey = "cursor2_" + userId;
  let cur = (await metaGet(idb, curKey)) || { ts: (await metaGet(idb, "lastPull_" + userId)) || "1970-01-01T00:00:00Z", id: "" };
  const pulled = [];
  for (;;) {
    let q = sb.from("items").select("id,kind,data,updated_at,deleted,server_ts").eq("user_id", userId);
    q = cur.id ? q.or(`server_ts.gt."${cur.ts}",and(server_ts.eq."${cur.ts}",id.gt."${cur.id.replace(/"/g, '\\"')}")`) : q.gt("server_ts", cur.ts);
    const { data, error } = await q.order("server_ts").order("id").limit(1000);
    if (error) throw error;
    if (stale()) return { stale: true, pulled };
    if (!data.length) break;
    const ids = data.map(r => r.id);
    const local = new Map((await idbGetMany(idb, ids)).map(it => [it.id, it]));
    const save = [];
    for (const r of data) {
      const l = local.get(r.id); const ru = Number(r.updated_at);
      if (!l || !l.dirty || ru >= l.updated_at) save.push({ id: r.id, kind: r.kind, data: r.data, updated_at: ru, deleted: r.deleted, dirty: false });
    }
    if (stale()) return { stale: true, pulled };
    await putIfOwner(idb, userId, save);
    if (memory) for (const it of save) memory.set(it.id, it);
    pulled.push(...save);
    const last = data[data.length - 1]; cur = { ts: last.server_ts, id: last.id };
    await metaPut(idb, curKey, cur);
    if (data.length < 1000) break;
  }
  if (pulled.length) { broadcast({ type: "items", ids: pulled.map(it => it.id) }); onPulled?.(pulled); }
  // 上传：从本地数据库（而不是页面内存）读待上传记录，别的页面写的也一起传
  const dirty = (await dirtyItems(idb)).filter(it => !skip?.(it));
  let pushed = 0;
  for (let i = 0; i < dirty.length; i += 200) {
    if (stale()) return { stale: true, pulled, pushed };
    const chunk = dirty.slice(i, i + 200);
    const rows = chunk.map(it => ({ user_id: userId, id: it.id, kind: it.kind, data: it.data, updated_at: it.updated_at, deleted: it.deleted }));
    const { error } = await sb.from("items").upsert(rows, { onConflict: "user_id,id" });
    if (error) throw error;
    // 上传期间又被改过的记录（updated_at 变了）保持待上传
    const done = await new Promise((res, rej) => {
      const out = []; const tx = idb.transaction(["items", "meta"], "readwrite"); const st = tx.objectStore("items");
      const o = tx.objectStore("meta").get("owner");
      o.onsuccess = () => {
        if (o.result !== userId) return; // 账号中途变了：什么都不改
        for (const it of chunk) { const r = st.get(it.id); r.onsuccess = () => { const c = r.result; if (c && c.dirty && c.updated_at === it.updated_at) { const n = { ...c, dirty: false }; st.put(n); out.push(n); } }; }
      };
      tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error);
    });
    if (memory) for (const it of done) { const m = memory.get(it.id); if (m && m.updated_at === it.updated_at) m.dirty = false; }
    pushed += done.length;
    if (done.length) broadcast({ type: "items", ids: done.map(it => it.id) });
  }
  return { pulled, pushed, left: dirty.length - pushed };
}
// 只在本机数据仍属于 userId 时写入（同一个事务里检查归属）
export function putIfOwner(idb, userId, list) {
  if (!list.length) return Promise.resolve(true);
  return new Promise((res, rej) => {
    let ok = false; const tx = idb.transaction(["items", "meta"], "readwrite"); const st = tx.objectStore("items");
    const o = tx.objectStore("meta").get("owner");
    o.onsuccess = () => { if ((o.result || null) !== (userId || null)) return; ok = true; for (const it of list) st.put(it); };
    tx.oncomplete = () => res(ok); tx.onerror = () => rej(tx.error);
  });
}

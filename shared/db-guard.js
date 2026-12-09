// 刷题 App、知万物、书读、单词go 共用的本地数据层（第三版，唯一权威实现）。
// 四个 App 都通过 shared/store.js 使用这里的函数；不要在 App 里再直接写 IndexedDB 或直接 upsert items。
//
// 1. 账号归属：meta "owner" = 本机数据属于哪个账号（没有 = 未登录）；meta "epoch" = 账号切换的代次。
//    所有写入（writeItems）在同一个事务里核对 owner + epoch，切换过账号的旧页面、旧回调写不进来。
// 2. 账号切换（switchOwner）在一个事务里完成：读归属 → 暂存未上传和本机专属的记录 → 清空 → 写新归属和代次 → 放回新账号的暂存。
//    暂存在 meta "stash:<账号id>"；未登录时产生的、或者旧版本留下归属不明的记录在 "stash:unclaimed"，要用户确认才归入账号。
//    兼容书读旧版的 "stash_<账号id>" / "stash_anon"：打开数据库时在一个事务里迁移（可重复执行，失败整体回滚）。
// 3. 本机专属（local-only）：记录上带 local:true 的永不上传。书读「只存在这台设备」的书，它的正文、译文、查词、位置
//    在写入时由这里自动打上 local（看同一事务里父记录 rb_<书>），父记录删除后也保留；找不到父记录的书读子记录按本机专属处理（宁可不传）。
// 4. 同步（syncItems）：固定账号和代次；拉取的合并、写入、游标推进在同一个事务；上传前在事务里重新核对归属并排除本机专属。
// 5. 同步锁：优先 Web Locks；没有时用 IndexedDB 里的租约（事务内比较并写入，跨标签原子），同步期间续租，丢锁就停止上传。
const CH = "BroadcastChannel" in self ? new BroadcastChannel("study-cards-db") : null;
const TAB = Math.random().toString(36).slice(2);
export const GUARD_VERSION = 3;
export const DB_NAME = "study-cards";

export function broadcast(msg) { try { CH?.postMessage({ ...msg, tab: TAB }); } catch {} }
export function onBroadcast(fn) { CH?.addEventListener("message", e => { if (e.data?.tab !== TAB) fn(e.data); }); }

export function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("items", { keyPath: "id" }); r.result.createObjectStore("meta"); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error("数据库被其他页面占用"));
  });
}

// 在一个事务里运行 fn(stores, done)；fn 只能用请求回调，不能 await 外部操作。done(v) 设定返回值。事务失败整体回滚并 reject。
export function txRun(idb, names, mode, fn) {
  return new Promise((res, rej) => {
    let out, tx;
    try { tx = idb.transaction(names, mode); } catch (e) { rej(e); return; }
    const stores = Object.fromEntries([].concat(names).map(n => [n, tx.objectStore(n)]));
    try { fn(stores, v => (out = v), tx); } catch (e) { try { tx.abort(); } catch {} rej(e); return; }
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error("事务被中止"));
  });
}
const req = (r, cb) => { r.onsuccess = () => cb(r.result); };

export function idbGetMany(idb, ids) {
  return txRun(idb, "items", "readonly", ({ items }, done) => { const out = []; done(out); for (const id of ids) req(items.get(id), v => { if (v) out.push(v); }); });
}
export const idbAll = idb => txRun(idb, "items", "readonly", ({ items }, done) => req(items.getAll(), done));
export function metaGet(idb, key) { return txRun(idb, "meta", "readonly", ({ meta }, done) => req(meta.get(key), done)); }
export function metaPut(idb, key, val) { return txRun(idb, "meta", "readwrite", ({ meta }) => { meta.put(val, key); }); }
export const getOwner = idb => metaGet(idb, "owner");
export async function getState(idb) {
  return txRun(idb, "meta", "readonly", ({ meta }, done) => { const s = {}; done(s); req(meta.get("owner"), v => (s.owner = v || null)); req(meta.get("epoch"), v => (s.epoch = v || 0)); });
}

// ---------- 本机专属（local-only）规则 ----------
const BOOK_RE = /^rb[a-z]?_([0-9a-z]{12})(?:_|$)/;
export const bookIdOf = id => BOOK_RE.exec(id)?.[1] || null;
export const isLocal = it => !!(it && (it.local || (it.kind === "rb" && it.data?.localOnly)));
// 给一批将要写入的记录打 local 标记。parent(bookId, cb) 在事务里读父记录。全部决定后调用 then()
function markLocal(list, parentGet, then) {
  const need = new Map(); // bookId → [items]
  const inBatch = new Map(list.filter(it => it.kind === "rb").map(it => [bookIdOf(it.id), it]));
  for (const it of list) {
    if (it.kind === "rb") { if (it.data?.localOnly) it.local = true; continue; }
    const b = bookIdOf(it.id); if (!b || it.local) continue;
    const p = inBatch.get(b); if (p) { if (isLocal(p)) it.local = true; continue; }
    if (!need.has(b)) need.set(b, []); need.get(b).push(it);
  }
  if (!need.size) return then();
  let left = need.size;
  for (const [b, its] of need) parentGet("rb_" + b, p => { if (!p || isLocal(p)) for (const it of its) it.local = true; if (--left === 0) then(); });
}

// ---------- 写入（核对账号和代次）----------
// ctx = { owner, epoch }：调用方读进内存时的归属。返回 true = 已写入；false = 本机数据已换账号，什么都没写
export function writeItems(idb, ctx, list) {
  if (!list.length) return Promise.resolve(true);
  const copy = list.map(it => ({ ...it }));
  return txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, done) => {
    done(false);
    req(meta.get("owner"), owner => req(meta.get("epoch"), epoch => {
      if ((owner || null) !== (ctx.owner || null) || (epoch || 0) !== (ctx.epoch || 0)) return;
      markLocal(copy, (id, cb) => req(items.get(id), cb), () => {
        let left = copy.length;
        for (const it of copy) {
          // 本机专属一旦标上就不会被后来的写入去掉（例如删除时只写了删除标记）
          req(items.get(it.id), old => { if (old?.local) it.local = true; items.put(it); if (--left === 0) done(true); });
        }
      });
    }));
  }).then(ok => { if (ok) broadcast({ type: "items", ids: copy.map(it => it.id), owner: ctx.owner || null, epoch: ctx.epoch || 0 }); return ok ? copy : null; });
}
// 第二版兼容：只核对账号
export async function putIfOwner(idb, userId, list) {
  const s = await getState(idb);
  if ((s.owner || null) !== (userId || null)) return false;
  return !!(await writeItems(idb, { owner: userId || null, epoch: s.epoch }, list));
}
export async function dirtyItems(idb) { return (await idbAll(idb)).filter(it => it.dirty); }

// ---------- 暂存 ----------
const STASH = "stash:";
const newer = (a, b) => !b || (a.updated_at || 0) > (b.updated_at || 0); // a 比 b 新（相同时保留已有的 b）
function mergeInto(map, list) { for (const it of list || []) { const o = map.get(it.id); if (newer(it, o)) map.set(it.id, it); } return map; }
const keepOnSwitch = it => it.dirty || isLocal(it);

// 打开数据库后调用一次：旧暂存键迁移 + 给旧数据里本机专属的书补 local 标记。一个事务，可重复执行。
export function migrate(idb) {
  return txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, done) => {
    const rep = { moved: 0, keys: [], flagged: 0 }; done(rep);
    const legacy = [];
    meta.openCursor().onsuccess = e => {
      const c = e.target.result;
      if (c) { if (/^stash_/.test(c.key)) legacy.push([c.key, c.value]); c.continue(); return; }
      // 1) stash_<账号> → stash:<账号>；stash_anon → stash:unclaimed（未登录时产生，要用户确认才归入账号）
      const targets = new Map();
      for (const [k, list] of legacy) { const t = STASH + (k === "stash_anon" ? "unclaimed" : k.slice(6)); if (!targets.has(t)) targets.set(t, []); targets.get(t).push(...(Array.isArray(list) ? list : [])); rep.keys.push(k); }
      let left = targets.size;
      const after = () => {
        for (const [k] of legacy) meta.delete(k);
        // 2) 本机专属标记（含暂存里的）
        req(items.getAll(), all => {
          const localBooks = new Set(all.filter(isLocal).map(it => bookIdOf(it.id)).filter(Boolean));
          const allBooks = new Set(all.filter(it => it.kind === "rb").map(it => bookIdOf(it.id)));
          for (const it of all) {
            const b = bookIdOf(it.id);
            if (!it.local && (isLocal(it) || (b && it.kind !== "rb" && (localBooks.has(b) || !allBooks.has(b))))) { items.put({ ...it, local: true }); rep.flagged++; }
          }
        });
      };
      if (!left) return after();
      for (const [t, list] of targets) req(meta.get(t), cur => {
        const m = mergeInto(new Map((cur || []).map(it => [it.id, it])), list);
        meta.put([...m.values()], t); rep.moved += list.length;
        if (--left === 0) after();
      });
    };
  });
}

// 原子账号切换。newOwner = 账号 id 或 null（未登录）。
// 返回 { changed, owner, epoch, stashed, restored }。只有真正换了账号才清空并递增 epoch。
// opts.force：账号没变也清空（第二版 wipeLocal 的语义）；opts.restore=false：不放回暂存
export function switchOwner(idb, newOwner, opts = {}) {
  newOwner = newOwner || null;
  const doRestore = opts.restore !== false;
  return txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, done) => {
    const r = { changed: false, owner: newOwner, epoch: 0, stashed: 0, restored: 0 }; done(r);
    req(meta.get("owner"), owner => req(meta.get("epoch"), epoch => {
      owner = owner || null; r.epoch = epoch || 0;
      const restoreKey = STASH + (newOwner || "unclaimed");
      const restore = () => doRestore && req(meta.get(restoreKey), list => {
        if (!list?.length) return;
        // 不能无条件用暂存覆盖：逐条比较，较新的留下
        let left = list.length;
        for (const it of list) req(items.get(it.id), cur => {
          if (newer(it, cur) || (cur && !cur.dirty && it.dirty && it.updated_at === cur.updated_at)) { items.put(it); r.restored++; }
          if (--left === 0) meta.delete(restoreKey);
        });
      });
      if (owner === newOwner && !opts.force) { if (newOwner) restore(); return; }
      r.changed = true; r.epoch = (epoch || 0) + 1;
      req(items.getAll(), all => {
        const keep = all.filter(keepOnSwitch);
        const stashKey = STASH + (owner || "unclaimed");
        const finish = () => {
          items.clear();
          meta.openCursor().onsuccess = e => {
            const c = e.target.result;
            if (c) { const k = String(c.key); if (!k.startsWith(STASH) && !k.startsWith("lock:") && k !== "epoch") c.delete(); c.continue(); return; }
            meta.put(r.epoch, "epoch");
            if (newOwner) meta.put(newOwner, "owner"); else meta.delete("owner");
            restore();
          };
        };
        if (!keep.length) return finish();
        req(meta.get(stashKey), cur => { meta.put([...mergeInto(new Map((cur || []).map(it => [it.id, it])), keep).values()], stashKey); r.stashed = keep.length; finish(); });
      });
    }));
  }).then(r => { if (r.changed || r.restored) broadcast({ type: "wipe", owner: r.owner, epoch: r.epoch }); return r; });
}

export async function unclaimedCount(idb) { return ((await metaGet(idb, STASH + "unclaimed")) || []).length; }
// 用户确认后把待认领记录归入当前账号。ctx 必须仍是当前归属（确认框在事务外，回来后重新核对）
export function claimUnclaimed(idb, ctx) {
  return txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, done) => {
    const r = { n: 0, ids: [] }; done(r);
    req(meta.get("owner"), owner => req(meta.get("epoch"), epoch => {
      if (!owner || owner !== ctx.owner || (epoch || 0) !== (ctx.epoch || 0)) return;
      req(meta.get(STASH + "unclaimed"), list => {
        if (!list?.length) return;
        let left = list.length;
        for (const it of list) req(items.get(it.id), cur => {
          if (newer(it, cur)) { items.put({ ...it, dirty: !isLocal(it) || !!it.dirty }); r.n++; r.ids.push(it.id); }
          if (--left === 0) meta.delete(STASH + "unclaimed");
        });
      });
    }));
  }).then(r => { if (r.n) broadcast({ type: "items", ids: r.ids, owner: ctx.owner, epoch: ctx.epoch }); return r.n; });
}

// ---------- 第二版兼容 API（新代码请用 switchOwner / claimUnclaimed）----------
export async function wipeLocal(idb) { const r = await switchOwner(idb, null, { force: true, restore: false }); return r.stashed; }
// 退出登录后进入「未登录」：书读旧版语义 = 清空当前账号数据并放回未登录时暂存的记录
export async function enterAnon(idb) { return switchOwner(idb, null); }
export async function ensureOwner(idb, userId, opts = {}) {
  if (!userId) return false;
  const r = await switchOwner(idb, userId);
  let changed = r.changed || r.restored > 0;
  const n = await unclaimedCount(idb);
  if (n) {
    const ask = opts.confirmClaim || (k => Promise.resolve(confirm(`这台设备上有 ${k} 条登录前（或旧版本）产生、还没上传的记录。\n要把它们归入现在登录的账号吗？\n\n选「取消」会继续单独保管，不会删除，下次登录时还会再问。`)));
    if (await ask(n)) { const s = await getState(idb); if (await claimUnclaimed(idb, s)) changed = true; }
  }
  return changed;
}

// ---------- 同步锁 ----------
const LOCK_KEY = "lock:sync", LEASE_MS = 30000;
// 每次加锁一个独立令牌（同一个标签里的两次同步也互斥）；比较并写入在同一个 readwrite 事务里，跨标签原子
function leaseTry(idb, tok) {
  return txRun(idb, "meta", "readwrite", ({ meta }, done) => {
    done(false);
    req(meta.get(LOCK_KEY), cur => { const now = Date.now(); if (cur && cur.tok !== tok && cur.until > now) return; meta.put({ tok, tab: TAB, until: now + LEASE_MS }, LOCK_KEY); done(true); });
  });
}
function leaseRenew(idb, tok) {
  return txRun(idb, "meta", "readwrite", ({ meta }, done) => {
    done(false);
    req(meta.get(LOCK_KEY), cur => { if (cur?.tok !== tok || cur.until < Date.now()) return; meta.put({ tok, tab: TAB, until: Date.now() + LEASE_MS }, LOCK_KEY); done(true); });
  });
}
const leaseDrop = (idb, tok) => txRun(idb, "meta", "readwrite", ({ meta }) => req(meta.get(LOCK_KEY), cur => { if (cur?.tok === tok) meta.delete(LOCK_KEY); }));
const LS_LEASE = "study-cards-sync-lease";
async function withLsLease(fn) {
  try {
    const now = Date.now(); const cur = JSON.parse(localStorage.getItem(LS_LEASE) || "null");
    if (cur && cur.tab !== TAB && cur.until > now) return false;
    localStorage.setItem(LS_LEASE, JSON.stringify({ tab: TAB, until: now + 60000 }));
  } catch {}
  try { return await fn(() => true); } finally { try { const cur = JSON.parse(localStorage.getItem(LS_LEASE) || "null"); if (cur?.tab === TAB) localStorage.removeItem(LS_LEASE); } catch {} }
}
// 拿到锁才执行 fn(held)；拿不到返回 false。held() 为 false 时（租约丢了）fn 必须停止写云端。
// opts.forceLease：测试用，强制走 IndexedDB 租约
export async function withSyncLock(fn, idb, opts = {}) {
  if (navigator.locks && !opts.forceLease) return navigator.locks.request("study-cards-sync", { ifAvailable: true }, lock => (lock ? fn(() => true) : false));
  if (!idb) return withLsLease(fn); // 第二版调用方式（没传 idb）：localStorage 租约，非原子，只为兼容
  const tok = TAB + ":" + Math.random().toString(36).slice(2);
  if (!(await leaseTry(idb, tok))) return false;
  let held = true; const until = () => Date.now() < lastOk + LEASE_MS - 2000; let lastOk = Date.now();
  const t = setInterval(() => leaseRenew(idb, tok).then(ok => { if (ok) lastOk = Date.now(); else held = false; }, () => { held = false; }), LEASE_MS / 3);
  try { return await fn(() => held && until()); } finally { clearInterval(t); await leaseDrop(idb, tok).catch(() => {}); }
}

// ---------- 同步 ----------
// 冲突规则（如实说明）：整条记录「最后修改时间较新的为准」（LWW，按各设备自己的时钟）；时间相同时以云端为准。
// 两台设备同时改同一条记录时，旧的那次修改会被覆盖；设备时钟不准会影响结果。没有字段级合并。
// 拉取游标 (server_ts, id)，按页在同一个事务里写数据和游标；旧版 lastPull_<账号> 迁移时重放边界时间戳（>=），写入幂等。
// ctx = { owner, epoch }：开始同步时的归属；isCurrent() 为 false（换账号、页面代次变了）就停；held() 为 false（丢锁）就停止上传。
export async function syncItems({ sb, idb, userId, ctx, isCurrent = () => true, held = () => true, memory, onPulled, pageSize = 1000, pushSize = 200 }) {
  const s = await getState(idb);
  ctx = ctx || { owner: userId, epoch: s.epoch };
  if (s.owner !== userId || ctx.owner !== userId || s.epoch !== ctx.epoch) throw new Error("本机数据不属于当前账号，已停止同步");
  const stale = () => !isCurrent();
  const curKey = "cursor2_" + userId;
  let cur = await metaGet(idb, curKey);
  if (!cur) { const old = await metaGet(idb, "lastPull_" + userId); cur = { ts: old || "1970-01-01T00:00:00Z", id: "", replay: !!old }; }
  const pulled = [];
  for (;;) {
    let q = sb.from("items").select("id,kind,data,updated_at,deleted,server_ts").eq("user_id", userId);
    q = cur.id ? q.or(`server_ts.gt."${cur.ts}",and(server_ts.eq."${cur.ts}",id.gt."${cur.id.replace(/"/g, '\\"')}")`) : cur.replay ? q.gte("server_ts", cur.ts) : q.gt("server_ts", cur.ts);
    const { data, error } = await q.order("server_ts").order("id").limit(pageSize);
    if (error) throw error;
    if (stale()) return { stale: true, pulled };
    if (!data.length) break;
    const last = data[data.length - 1]; const next = { ts: last.server_ts, id: last.id };
    // 合并、写入、推进游标：同一个事务；归属或代次不对就整页不写、游标不动
    const saved = await txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, done) => {
      const out = []; done(null);
      req(meta.get("owner"), o => req(meta.get("epoch"), ep => {
        if (o !== userId || (ep || 0) !== ctx.epoch) return;
        done(out);
        for (const r of data) req(items.get(r.id), l => {
          const ru = Number(r.updated_at);
          if (l?.local) return; // 本机专属不会被云端同 id 记录覆盖
          if (!l || !l.dirty || ru >= l.updated_at) { const it = { id: r.id, kind: r.kind, data: r.data, updated_at: ru, deleted: r.deleted, dirty: false }; items.put(it); out.push(it); }
        });
        meta.put(next, curKey);
      }));
    });
    if (!saved) return { stale: true, pulled };
    if (memory) for (const it of saved) memory.set(it.id, it);
    pulled.push(...saved); cur = next;
    if (data.length < pageSize) break;
  }
  if (pulled.length) { broadcast({ type: "items", ids: pulled.map(it => it.id), owner: userId, epoch: ctx.epoch }); onPulled?.(pulled); }
  // 上传：在事务里核对归属，选出待上传且不是本机专属的记录
  const dirty = await txRun(idb, ["items", "meta"], "readonly", ({ items, meta }, done) => {
    done([]);
    req(meta.get("owner"), o => req(meta.get("epoch"), ep => {
      if (o !== userId || (ep || 0) !== ctx.epoch) return;
      req(items.getAll(), all => {
        const books = new Map(all.filter(it => it.kind === "rb").map(it => [bookIdOf(it.id), it]));
        done(all.filter(it => {
          if (!it.dirty || isLocal(it)) return false;
          const b = bookIdOf(it.id); if (!b || it.kind === "rb") return true;
          const p = books.get(b); return !!p && !isLocal(p); // 父记录是本机专属或不存在：不传
        }));
      });
    }));
  });
  let pushed = 0;
  for (let i = 0; i < dirty.length; i += pushSize) {
    if (stale()) return { stale: true, pulled, pushed };
    if (!held()) return { lost: true, pulled, pushed };
    const now = await getState(idb); // 每批上传前重新核对数据库里的归属（别的标签可能刚换了账号）
    if (now.owner !== userId || now.epoch !== ctx.epoch) return { stale: true, pulled, pushed };
    const chunk = dirty.slice(i, i + pushSize);
    const rows = chunk.map(it => ({ user_id: userId, id: it.id, kind: it.kind, data: it.data, updated_at: it.updated_at, deleted: !!it.deleted }));
    const { error } = await sb.from("items").upsert(rows, { onConflict: "user_id,id" });
    if (error) throw error;
    // 上传期间又被改过的（updated_at 变了）保持待上传；账号或代次变了什么都不改
    const done = await txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, setOut) => {
      const out = []; setOut(out);
      req(meta.get("owner"), o => req(meta.get("epoch"), ep => {
        if (o !== userId || (ep || 0) !== ctx.epoch) return;
        for (const it of chunk) req(items.get(it.id), c => { if (c && c.dirty && c.updated_at === it.updated_at && !c.local) { const n = { ...c, dirty: false }; items.put(n); out.push(n); } });
      }));
    });
    if (memory) for (const it of done) { const m = memory.get(it.id); if (m && m.updated_at === it.updated_at) m.dirty = false; }
    pushed += done.length;
    if (done.length) broadcast({ type: "items", ids: done.map(it => it.id), owner: userId, epoch: ctx.epoch });
  }
  return { pulled, pushed, left: dirty.length - pushed };
}

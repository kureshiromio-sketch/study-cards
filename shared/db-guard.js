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

// 数据库版本 2（集成版起）：旧版代码只会用版本 1 打开，遇到版本 2 会打开失败、启动不了，
// 因此旧版页面（旧缓存、旧标签重新打开）不能再写入或同步，不会绕过本机专属等保护。
// 升级不改动任何数据（只升版本号）。旧版标签还开着时升级会被挡住：onBlocked 提示用户关掉旧页面，等它关闭后自动继续。
export const DB_VERSION = 2;
export function openDB({ onBlocked, onVersionChange } = {}) {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("items")) db.createObjectStore("items", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    r.onsuccess = () => {
      const db = r.result;
      // 以后再升级时，让出连接（页面提示刷新），不挡住新版本
      db.onversionchange = () => { try { db.close(); } catch {} onVersionChange?.(); };
      res(db);
    };
    r.onerror = () => rej(r.error);
    r.onblocked = () => onBlocked?.();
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
// 归属、代次和数据在同一个事务里读出（R17-02）：要么全是切换前的，要么全是切换后的
export function loadAll(idb) {
  return txRun(idb, ["items", "meta"], "readonly", ({ items, meta }, done) => {
    const out = { owner: null, epoch: 0, items: [] }; done(out);
    req(meta.get("owner"), v => (out.owner = v || null)); req(meta.get("epoch"), v => (out.epoch = v || 0)); req(items.getAll(), v => (out.items = v));
  });
}
export function getManyChecked(idb, ids) {
  return txRun(idb, ["items", "meta"], "readonly", ({ items, meta }, done) => {
    const out = { owner: null, epoch: 0, items: [] }; done(out);
    req(meta.get("owner"), v => (out.owner = v || null)); req(meta.get("epoch"), v => (out.epoch = v || 0));
    for (const id of ids) req(items.get(id), v => { if (v) out.items.push(v); });
  });
}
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
// 每次写入给记录一个新的修改号 rev（R17-05）：上传确认按 rev 判断，不靠 updated_at（同一毫秒两次修改时间相同）
// rev：「8 位 36 进制计数」+「.」+ 随机串。同一条记录每改一次计数加一（在写入事务里读旧 rev 算出），
// 所以同一设备上后改的 rev 一定更大；同一毫秒冲突时客户端和服务端（迁移 001）都按 rev 的字节顺序判定，结果一致（R3-02）。
const REV_RE = /^([0-9a-z]{8})\./;
const rnd = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).slice(0, 12);
export const nextRev = prev => { const m = REV_RE.exec(prev || ""); const n = m ? parseInt(m[1], 36) + 1 : 1; return n.toString(36).padStart(8, "0") + "." + rnd(); };
export const newRev = () => nextRev(null);
// 与迁移 001 一致：同一毫秒、内容不同时，rev 按字节比较（JS 字符串比较对这些 ASCII 字符就是字节顺序）
export const revWins = (a, b) => (a || "") > (b || "");
export function writeItems(idb, ctx, list) {
  if (!list.length) return Promise.resolve(true);
  const copy = list.map(it => ({ ...it }));
  return txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, done) => {
    done(false);
    req(meta.get("owner"), owner => req(meta.get("epoch"), epoch => {
      if ((owner || null) !== (ctx.owner || null) || (epoch || 0) !== (ctx.epoch || 0)) return;
      markLocal(copy, (id, cb) => req(items.get(id), cb), () => {
        let left = copy.length; const last = new Map(); // 同一批里同一条写了多次：rev 继续递增
        for (const it of copy) {
          // 本机专属一旦标上就不会被后来的写入去掉（例如删除时只写了删除标记）
          req(items.get(it.id), old => {
            if (old?.local) it.local = true;
            it.rev = nextRev(last.has(it.id) ? last.get(it.id) : old?.rev); last.set(it.id, it.rev);
            items.put(it); if (--left === 0) done(true);
          });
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
export const MIGRATION_VERSION = 3;
const isLegacyKey = k => /^stash_/.test(String(k));
// 迁移是否还没完成。两个条件任一成立就算没完成（第四轮 R4-02：不能只看旧暂存键）：
//   1) 还留着旧暂存键 stash_…（迁移失败或别的旧版页面又写了）；
//   2) 没有迁移完成标记 meta "migrated" ≥ MIGRATION_VERSION。迁移除了搬旧暂存键，还要给旧数据里本机专属书的正文等补 local 标记；
//      这一步失败时没有任何旧暂存键，但标记不会写下（标记和补标记在同一个事务里，失败一起回滚）。
// 依赖迁移的切换、清理、同步都先看这个（R3-03、R4-02）；在事务里判断用 pendingIn(keys, marker)
const pendingIn = (keys, marker) => keys.some(isLegacyKey) || !(Number(marker) >= MIGRATION_VERSION);
export function migrationPending(idb) {
  return txRun(idb, ["meta"], "readonly", ({ meta }, done) => { done(true); req(meta.getAllKeys(), keys => req(meta.get("migrated"), m => done(pendingIn(keys, m)))); });
}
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
        meta.put(MIGRATION_VERSION, "migrated"); // 和迁移在同一个事务里：看到这个标记就说明迁移整体成功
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
      // 暂存里的本机专属书（及其子记录）也补上 local 标记，放回后同样不会上传
      const flagLocal = list => { const lb = new Set(list.filter(isLocal).map(it => bookIdOf(it.id)).filter(Boolean));
        return list.map(it => { const b = bookIdOf(it.id); return !it.local && (isLocal(it) || (b && lb.has(b))) ? (rep.flagged++, { ...it, local: true }) : it; }); };
      for (const [t, list] of targets) req(meta.get(t), cur => {
        const m = mergeInto(new Map((cur || []).map(it => [it.id, it])), flagLocal(list));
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
    // 迁移还没完成（还有旧暂存键，或没有完成标记）：不换归属、不清理，整个事务放弃（R3-03、R4-02）
    req(meta.getAllKeys(), keys => req(meta.get("migrated"), mig => { if (pendingIn(keys, mig)) { r.pending = true; return; }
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
        // 除了待上传和带 local 标记的，本机专属书（rb.localOnly）的子记录即使还没补上标记也一起保管（与迁移的补标记规则相同，第二道保险）
        const localBooks = new Set(all.filter(isLocal).map(it => bookIdOf(it.id)).filter(Boolean));
        const keep = all.filter(it => keepOnSwitch(it) || (it.kind !== "rb" && localBooks.has(bookIdOf(it.id))));
        const stashKey = STASH + (owner || "unclaimed");
        const finish = () => {
          items.clear();
          meta.openCursor().onsuccess = e => {
            const c = e.target.result;
            if (c) { const k = String(c.key); if (!k.startsWith(STASH) && !isLegacyKey(k) && !k.startsWith("lock:") && k !== "epoch" && k !== "migrated") c.delete(); c.continue(); return; }
            meta.put(r.epoch, "epoch");
            if (newOwner) meta.put(newOwner, "owner"); else meta.delete("owner");
            restore();
          };
        };
        if (!keep.length) return finish();
        req(meta.get(stashKey), cur => { meta.put([...mergeInto(new Map((cur || []).map(it => [it.id, it])), keep).values()], stashKey); r.stashed = keep.length; finish(); });
      });
    }));
    }));
  }).then(r => { if (r.pending) throw Object.assign(new Error("本地数据升级（迁移）还没完成，为了保护旧数据，暂不切换账号"), { migrationPending: true }); if (r.changed || r.restored) broadcast({ type: "wipe", owner: r.owner, epoch: r.epoch }); return r; });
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
// 冲突规则（如实说明）：整条记录「最后修改时间 updated_at 较新的为准」（LWW，时间来自各设备的时钟）；
//   - 本机有未上传修改时，拉到的云端版本只有 updated_at >= 本机的才覆盖本机；
//   - 上传时如果云端部署了版本保护触发器（supabase/migrations/001-items-version-guard.sql），较旧或相同时间的写入被服务端丢弃，
//     客户端从返回结果里看出哪些没被接受，不标为已同步，改为取回云端权威版本（R17-04）；没部署触发器时服务端无条件覆盖。
//   - 设备时钟不准会影响结果（触发器会把超前 5 分钟以上的时间压回服务器时间）；没有字段级合并。
// 增量拉取（R17-06）：游标 (server_ts, id)。server_ts 是 PostgreSQL 事务开始时间，较晚提交的事务可能带着较早的时间戳，
//   所以每次拉取都从「上次游标 − OVERLAP_MS」开始重放一段（写入幂等：相同版本不重复写），补上这种迟提交的记录。
//   窗口取 120 秒，远大于 Supabase authenticated 角色的语句超时（默认 8 秒），即单条写入事务的最长存活时间。
export const OVERLAP_MS = 120000;
const shiftTs = (ts, ms) => { const t = Date.parse(ts); return Number.isFinite(t) ? new Date(Math.max(0, t - ms)).toISOString() : ts; };
// 内容比较不受键顺序影响（jsonb 会重排键）
const canon = v => Array.isArray(v) ? "[" + v.map(canon).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}" : JSON.stringify(v);
const sameContent = (l, r) => !!l.deleted === !!r.deleted && l.kind === r.kind && canon(l.data) === canon(r.data);
// 同一版本：updated_at、内容相同，服务端有 rev 列时 rev 也相同
const sameVersion = (l, r, hasRev) => l && Number(l.updated_at) === Number(r.updated_at) && sameContent(l, r) && (!hasRev || (l.rev || "") === (r.rev || ""));
// 本机有未上传修改 l 时，云端行 r 是否应该胜出（本机上传会被服务端丢弃）——与服务端迁移 001 的判定一致（R3-02、R4-03）：
//   updated_at 大者胜；相同时服务端有 rev 列：rev 大者胜（内容相同也一样，版本不倒退），rev 也相同则内容不同时云端胜；
//   没有 rev 列（后写覆盖）时本机上传会覆盖，所以本机胜。
const remoteWins = (l, r, hasRev) => { const ru = Number(r.updated_at), lu = Number(l.updated_at);
  if (ru !== lu) return ru > lu; if (!hasRev) return false;
  const lr = l.rev || "", rr = r.rev || ""; if (lr !== rr) return revWins(rr, lr); return !sameContent(l, r); };
// PostgREST 过滤条件里的值：一律加双引号，里面的反斜杠和双引号前面加反斜杠（PostgREST 引号内按「\ 后面的字符照原样」解析）。
// 这样 id 里有 , ( ) . : | # \ " 空格、日文韩文都按原样比较（#81）。supabase-js 的 .in() 不转义 \ 和 "，所以 id 列表也自己拼。
export const pgQuote = v => '"' + String(v).replace(/[\\"]/g, "\\$&") + '"';
// 「取回云端权威版本」按 id 列表查：按网址长度分批。日语、韩语的 id 编码后很长（日语 200 个约 16 KB），
// supabase-js 在网址超过 8000 字符时就提示可能超出服务器限制；这里每批 id 部分编码后不超过 ID_URL_BUDGET 字符，也不超过 maxIds 个。
export const ID_URL_BUDGET = 4000;
// 按查询参数实际的编码方式（URLSearchParams，和 supabase-js 拼网址时一样）算长度：( ) ' ! ~ 也会被编码（R88-1）
const qsLen = v => new URLSearchParams({ x: v }).toString().length - 2;
export function idBatches(ids, budget = ID_URL_BUDGET, maxIds = 200) {
  const out = []; let cur = [], len = 2;
  for (const id of ids) {
    const n = qsLen(pgQuote(id)) + 3; // 加上分隔的逗号（%2C）
    if (cur.length && (len + n > budget || cur.length >= maxIds)) { out.push(cur); cur = []; len = 2; }
    cur.push(id); len += n;
  }
  if (cur.length) out.push(cur);
  return out;
}
const inList = ids => "(" + ids.map(pgQuote).join(",") + ")";
const noRevCol = e => e && (e.code === "PGRST204" || e.code === "42703") && /\brev\b/.test(e.message || "");
// ctx = { owner, epoch }：开始同步时的归属；isCurrent() 为 false（换账号、页面代次变了）就停；held() 为 false（丢锁）就停止上传。
// onSaved(list)：本地数据库已提交的记录（拉到的、被确认的、取回的权威版本），调用方自己核对代次后再放进内存。
export async function syncItems({ sb, idb, userId, ctx, isCurrent = () => true, held = () => true, memory, onSaved, onPulled, pageSize = 1000, pushSize = 200, overlapMs = OVERLAP_MS }) {
  if (await migrationPending(idb)) throw Object.assign(new Error("本地数据升级（迁移）还没完成，暂不同步"), { migrationPending: true });
  const s = await getState(idb);
  ctx = ctx || { owner: userId, epoch: s.epoch };
  if (s.owner !== userId || ctx.owner !== userId || s.epoch !== ctx.epoch) throw new Error("本机数据不属于当前账号，已停止同步");
  const stale = () => !isCurrent();
  // 服务端有没有 rev 列（迁移 001 是否已执行）：第一次遇到「没有 rev 列」的错误就记在客户端对象上，之后不再带 rev
  let hasRev = sb.__scNoRev !== true;
  const cols = () => "id,kind,data,updated_at,deleted,server_ts" + (hasRev ? ",rev" : "");
  const retryNoRev = async f => { let r = await f(); if (r.error && hasRev && noRevCol(r.error)) { hasRev = false; try { sb.__scNoRev = true; } catch {} r = await f(); } return r; };
  const apply = list => { if (!list.length) return; if (onSaved) onSaved(list); else if (memory) for (const it of list) memory.set(it.id, it); };
  // 在一个事务里核对归属，把云端行合并进本机（本机专属不被覆盖；本机有更新的未上传修改时不覆盖；相同版本不重复写）
  const mergeRows = (data, extraMeta) => txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, done) => {
    done(null);
    req(meta.get("owner"), o => req(meta.get("epoch"), ep => {
      if (o !== userId || (ep || 0) !== ctx.epoch) return;
      const out = []; done(out);
      for (const r of data) req(items.get(r.id), l => {
        const ru = Number(r.updated_at);
        if (l?.local || sameVersion(l, r, hasRev)) return;
        // 本机有未上传的修改：只有按服务端规则云端会胜出时才覆盖（重放拉回的旧行不能提前确认或丢掉本机的新 rev）
        if (!l || !l.dirty || remoteWins(l, r, hasRev)) { const it = { id: r.id, kind: r.kind, data: r.data, updated_at: ru, deleted: !!r.deleted, dirty: false, ...(r.rev ? { rev: r.rev } : {}) }; items.put(it); out.push(it); }
      });
      if (extraMeta) for (const [k, v] of extraMeta) meta.put(v, k);
    }));
  });
  const curKey = "cursor2_" + userId;
  let hw = await metaGet(idb, curKey);
  if (!hw) { const old = await metaGet(idb, "lastPull_" + userId); hw = { ts: old || "1970-01-01T00:00:00Z", id: "" }; }
  // 本次拉取从 hw.ts − overlapMs 开始，页内用 (server_ts, id) 复合游标
  let cur = { ts: hw.ts === "1970-01-01T00:00:00Z" ? hw.ts : shiftTs(hw.ts, overlapMs), id: null };
  const pulled = [];
  for (;;) {
    const page = () => { let q = sb.from("items").select(cols()).eq("user_id", userId);
      q = cur.id != null ? q.or(`server_ts.gt.${pgQuote(cur.ts)},and(server_ts.eq.${pgQuote(cur.ts)},id.gt.${pgQuote(cur.id)})`) : q.gte("server_ts", cur.ts);
      return q.order("server_ts").order("id").limit(pageSize); };
    const { data, error } = await retryNoRev(page);
    if (error) throw error;
    if (stale()) return { stale: true, pulled };
    if (!data.length) break;
    const last = data[data.length - 1]; cur = { ts: last.server_ts, id: last.id };
    const newHw = String(last.server_ts) > String(hw.ts) ? { ts: last.server_ts, id: last.id } : hw;
    const saved = await mergeRows(data, [[curKey, newHw]]);
    if (!saved) return { stale: true, pulled };
    hw = newHw; apply(saved); pulled.push(...saved);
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
  let pushed = 0, rejected = 0;
  for (let i = 0; i < dirty.length; i += pushSize) {
    if (stale()) return { stale: true, pulled, pushed };
    if (!held()) return { lost: true, pulled, pushed };
    const now = await getState(idb); // 每批上传前重新核对数据库里的归属（别的标签可能刚换了账号）
    if (now.owner !== userId || now.epoch !== ctx.epoch) return { stale: true, pulled, pushed };
    const chunk = dirty.slice(i, i + pushSize);
    const rows = () => chunk.map(it => ({ user_id: userId, id: it.id, kind: it.kind, data: it.data, updated_at: it.updated_at, deleted: !!it.deleted, ...(hasRev ? { rev: it.rev || null } : {}) }));
    // 要求返回实际写入的行：被服务端版本保护丢弃的行不会出现在结果里
    const { data: acc, error } = await retryNoRev(() => sb.from("items").upsert(rows(), { onConflict: "user_id,id" }).select(hasRev ? "id,updated_at,rev" : "id,updated_at"));
    if (error) throw error;
    const accepted = new Map((acc || []).map(r => [r.id, r]));
    // 确认 = 服务端返回了这一行，并且 updated_at（有 rev 列时还有 rev）和上传的一致
    const ok = chunk.filter(it => { const a = accepted.get(it.id); return a && Number(a.updated_at) === Number(it.updated_at) && (!hasRev || (a.rev || null) === (it.rev || null)); });
    const lost = chunk.filter(it => !ok.includes(it));
    // 被接受的：只有本机仍是刚才上传的那个修改（rev 相同）才清掉待上传标记
    const done = await txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, setOut) => {
      const out = []; setOut(out);
      req(meta.get("owner"), o => req(meta.get("epoch"), ep => {
        if (o !== userId || (ep || 0) !== ctx.epoch) return;
        for (const it of ok) req(items.get(it.id), c => {
          const same = c && (c.rev || it.rev ? c.rev === it.rev : c.updated_at === it.updated_at);
          if (c && c.dirty && same && !c.local) { const n = { ...c, dirty: false }; items.put(n); out.push(n); }
        });
      }));
    });
    apply(done); pushed += done.length;
    if (done.length) broadcast({ type: "items", ids: done.map(it => it.id), owner: userId, epoch: ctx.epoch });
    // 没被接受的：取回云端权威版本（本机在此期间又改过的保持待上传，下次再比）
    if (lost.length) {
      rejected += lost.length;
      const auth = [];
      for (const ids of idBatches(lost.map(it => it.id))) {
        if (stale()) return { stale: true, pulled, pushed };
        const { data: part, error: e2 } = await retryNoRev(() => sb.from("items").select(cols()).eq("user_id", userId).filter("id", "in", inList(ids)));
        if (e2) throw e2;
        auth.push(...(part || []));
      }
      const fresh = await txRun(idb, ["items", "meta"], "readwrite", ({ items, meta }, setOut) => {
        const out = []; setOut(out);
        req(meta.get("owner"), o => req(meta.get("epoch"), ep => {
          if (o !== userId || (ep || 0) !== ctx.epoch) return;
          const byId = new Map(auth.map(r => [r.id, r]));
          for (const it of lost) req(items.get(it.id), c => {
            const r = byId.get(it.id); if (!r || !c || c.local) return;
            if (c.rev !== it.rev) return; // 上传后本机又改了：保留，下次再比
            const n = { id: r.id, kind: r.kind, data: r.data, updated_at: Number(r.updated_at), deleted: !!r.deleted, dirty: false, ...(r.rev ? { rev: r.rev } : {}) };
            items.put(n); out.push(n);
          });
        }));
      });
      apply(fresh);
      if (fresh.length) broadcast({ type: "items", ids: fresh.map(it => it.id), owner: userId, epoch: ctx.epoch });
    }
  }
  return { pulled, pushed, rejected, left: dirty.length - pushed - rejected };
}

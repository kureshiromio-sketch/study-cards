// 四个 App 共用的账号 + 数据 + 同步服务（auth coordinator / repository / sync service）。
// 每个 App 只做界面：读 store.items，写用 store.put / putMany / remove，登录退出用 store.login / logout，同步用 store.syncNow。
// 规则：
// - 启动时先确认会话和本机数据归属，再把数据读进内存。数据属于某个账号但这台设备没有这个账号的会话：锁住（不显示、不写），
//   提示重新登录；也可以选择「不登录使用」，那个账号的数据会保管好（stash），不会删除。
// - 已认证离线：这台设备保存着该账号的登录凭据（没有退出），网络不通时仍可查看和修改，联网后由 Supabase 验证；
//   凭据被服务器判定失效会触发 SIGNED_OUT，立即锁住。
// - 所有写入带上「读数据时的账号和代次」（ctx）；账号换过就拒绝，内存回滚并提示，不会显示保存成功。
//   AI 之类的延迟任务要在开始时 const t = store.ctx()，写结果时 store.put(..., { ctx: t })。
// - 同步：统一走 db-guard.syncItems，同一时间一个页面；失败按 5s、10s、20s… 最多 5 分钟退避重试。
// - 启动超过 stallMs（默认 8 秒）还没完成、并且探测到数据库确实被别的页面占着：显示「本地数据正被其他页面占用」提示，回调 onStall(true/false)；不跳过等待。
import * as G from "./db-guard.js";
import { $t } from "./t.js";
export { G };
// 新 store.js 必须配第三版 db-guard.js；离线时缓存里可能混着旧版文件，混用会出错，直接停下来提示联网刷新
export const STORE_VERSION = 3;
if (G.GUARD_VERSION !== STORE_VERSION) throw new Error($t("top.k1xi4n"));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
// 跟账号走的本机缓存（localStorage），换账号时清掉。设备级设置（字号等）不在这里。AI 密钥只存在服务器（shared/ai.js）。
const ACCOUNT_LS = [/^zw_(?!fs$)/, /^wrongOpen$/, /^study-cards-sync-lease$/, /^ai_cache$/]; // ai_cache：AI 偏好和密钥末四位（shared/ai.js），不含密钥
function clearAccountLS() { try { for (const k of Object.keys(localStorage)) if (ACCOUNT_LS.some(r => r.test(k))) localStorage.removeItem(k); } catch {} }
function dropStoredSession(url) { try { const ref = new URL(url).hostname.split(".")[0]; localStorage.removeItem(`sb-${ref}-auth-token`); } catch {} }
function storedSessionUser(url) {
  try {
    const ref = new URL(url).hostname.split(".")[0];
    const raw = localStorage.getItem(`sb-${ref}-auth-token`); if (!raw) return null;
    const s = JSON.parse(raw); return s?.user?.id ? s.user : (s?.currentSession?.user || null);
  } catch { return null; }
}

export function createStore(o) {
  const S = {
    items: new Map(), idb: null, sb: null, user: null, owner: null, epoch: 0, locked: false, offlineAuth: false, ready: false, migrationFailed: null,
    syncing: false, fails: 0, gen: 0, G,
  };
  const toast = (m, ms) => o.toast?.(m, ms);
  const dot = s => o.onSyncState?.(s);
  let chain = Promise.resolve(), syncTimer = null, banner = null;
  const serial = fn => (chain = chain.then(fn, fn));
  // 作废所有进行中的任务（AI、计时器、旧同步）：换账号/退出/别的页面清库时先调用，再换数据
  const cancel = () => { S.gen++; clearTimeout(syncTimer); try { o.onCancel?.(); } catch (e) { console.error(e); } };

  S.ctx = () => ({ owner: S.owner, epoch: S.epoch });
  S.live = it => it && !it.deleted;
  S.get = id => { const it = S.items.get(id); return S.live(it) ? it : null; };
  S.all = kind => { const out = []; for (const it of S.items.values()) if (it.kind === kind && S.live(it)) out.push(it); return out; };

  // 归属、代次、数据在同一个事务里读（R17-02）；读完如果期间又发生了作废（gen 变了），结果丢弃，由后面的 reload 处理
  async function reload() {
    const gen = S.gen;
    let snap;
    try { snap = await G.loadAll(S.idb); } catch (e) { console.error(e); S.locked = true; S.items.clear(); paintBanner(); return; } // 读不出来：默认锁定
    if (gen !== S.gen) return;
    S.owner = snap.owner; S.epoch = snap.epoch;
    S.locked = (!!S.owner && S.user?.id !== S.owner) || !!S.staleAuth || !!S.migrationFailed;
    S.items.clear();
    if (!S.locked) for (const it of snap.items) S.items.set(it.id, it);
    paintBanner();
  }
  S.reload = reload;

  let blockedEl = null;
  function blockedNotice(on) {
    if (typeof document === "undefined") return;
    if (!on) { blockedEl?.remove(); blockedEl = null; return; }
    if (blockedEl) return;
    blockedEl = document.createElement("div"); blockedEl.setAttribute("role", "alert");
    blockedEl.style.cssText = "position:fixed;inset:auto 8px 8px 8px;z-index:10000;background:#fdecea;color:#7f1d1d;border:1px solid #f5c2c0;border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.5";
    blockedEl.textContent = $t("blockedNotice.k0wbys");
    document.body.appendChild(blockedEl);
  }
  // 启动卡住提示：同源的另一个页面（别的学习 App、浏览器标签页，或被系统冻结在后台的旧窗口）一直占着数据库事务时，
  // 这里的读写会一直排队等待。超过 stallMs 还没完成就提示关闭其他页面；占用一解除，启动自动继续，提示随之消失。
  // 不跳过等待、不改数据：在拿不到数据库的情况下继续运行，可能用过时的数据覆盖账号数据。
  let stallEl = null;
  function stallNotice(on) {
    S.stalled = !!on;
    try { o.onStall?.(!!on); } catch (e) { console.error(e); }
    if (typeof document === "undefined") return;
    if (!on) { stallEl?.remove(); stallEl = null; return; }
    if (stallEl) return;
    stallEl = document.createElement("div"); stallEl.setAttribute("role", "alert"); stallEl.dataset.kind = "stall";
    stallEl.style.cssText = "position:fixed;inset:auto 8px 8px 8px;z-index:10000;background:#fdecea;color:#7f1d1d;border:1px solid #f5c2c0;border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.5;box-shadow:0 2px 8px rgba(0,0,0,.15)";
    stallEl.innerHTML = `<div>${$t("stallNotice.k1q7ld")}</div><div style="margin-top:6px"><button data-k="reload" style="padding:4px 10px">${$t("stallNotice.k1ghz5")}</button></div>`;
    stallEl.addEventListener("click", e => { if (e.target?.dataset?.k === "reload") location.reload(); });
    document.body.appendChild(stallEl);
  }

  function paintBanner() {
    if (o.banner === false || typeof document === "undefined") return;
    if (!S.locked) { banner?.remove(); banner = null; return; }
    const kind = S.migrationFailed ? "migrate" : S.staleAuth ? "stale" : "owner";
    if (banner && banner.dataset.kind !== kind) { banner.remove(); banner = null; }
    if (!banner && kind === "migrate") {
      banner = document.createElement("div"); banner.dataset.kind = "migrate";
      banner.setAttribute("role", "alert");
      banner.style.cssText = "position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;background:#fdecea;color:#7f1d1d;border:1px solid #f5c2c0;border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.5;box-shadow:0 2px 8px rgba(0,0,0,.15)";
      banner.innerHTML = `<div>${$t("paintBanner.k1nmpk")}</div><div style="margin-top:6px"><button data-k="retry" style="padding:4px 10px">${$t("paintBanner.k1hbcu")}</button></div>`;
      banner.addEventListener("click", async e => { if (e.target?.dataset?.k === "retry") { await S.retryMigration(); if (S.migrationFailed) toast($t("paintBanner.k00j0d"), 4000); else toast($t("paintBanner.k0q9ux"), 2500); } });
      document.body.appendChild(banner);
    }
    if (!banner && kind === "stale") {
      banner = document.createElement("div"); banner.dataset.kind = "stale";
      banner.setAttribute("role", "alert");
      banner.style.cssText = "position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;background:#fff8e1;color:#5d4037;border:1px solid #ffcc80;border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.5;box-shadow:0 2px 8px rgba(0,0,0,.15)";
      banner.innerHTML = `<div>${$t("paintBanner.k1pjf2")}</div><div style="margin-top:6px"><button data-k="reload" style="padding:4px 10px">${$t("paintBanner.k1a17f")}</button></div>`;
      banner.addEventListener("click", e => { if (e.target?.dataset?.k === "reload") location.reload(); });
      document.body.appendChild(banner);
    }
    if (!banner) {
      banner = document.createElement("div"); banner.dataset.kind = "owner";
      banner.setAttribute("role", "alert");
      banner.style.cssText = "position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;background:#fff8e1;color:#5d4037;border:1px solid #ffcc80;border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.5;box-shadow:0 2px 8px rgba(0,0,0,.15)";
      banner.innerHTML = `<div>${$t("paintBanner.k0we5f")}</div><div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap"><button data-k="login" style="padding:4px 10px">${$t("paintBanner.k0533b")}</button><button data-k="anon" style="padding:4px 10px">${$t("paintBanner.k10lxi")}</button></div>`;
      banner.addEventListener("click", async e => {
        const k = e.target?.dataset?.k;
        if (k === "login") location.hash = o.settingsHash || "#/settings";
        if (k === "anon") { await S.enterAnon(); toast($t("paintBanner.k1xmlm"), 5000); }
      });
      document.body.appendChild(banner);
    }
  }

  // 迁移（旧暂存键 → 新格式 + 给本机专属书补 local 标记）是否完成：以数据库状态为准——还留着旧键，或者没有迁移完成标记，
  // 都算没完成；不只看有没有报错，也不只看旧键（R3-03、R4-02：没有旧键但补标记失败时，以前会被当作成功而继续换账号）。
  // 没完成时：锁定，不切换归属、不清理、不同步，原始数据保持不动；可以重试。
  async function ensureMigrated() {
    let err = null;
    try { await G.migrate(S.idb); } catch (e) { err = e; console.error("迁移失败（已回滚，数据未改动）", e); }
    let pending = true;
    try { pending = await G.migrationPending(S.idb); } catch (e) { err = err || e; }
    S.migrationFailed = pending ? (err || new Error($t("ensureMigrated.k1hq2x"))) : null;
    return !pending;
  }
  // 按当前会话确认本机数据归属（串行执行）
  const adopt = () => serial(async () => {
    if (!(await ensureMigrated())) {
      cancel(); await reload();
      o.onAccount?.({ user: S.user, owner: S.owner, locked: S.locked, changed: false, migrationFailed: true });
      return;
    }
    const before = S.user?.id || null;
    if (S.ready && (before !== S.owner || S.locked)) cancel();
    let uid = S.user?.id || null;
    // 这一页内存里的会话可能已经过时（别的页面退出或换了账号，而这页当时被确认框等挡住，事件晚到）。
    // 以设备上保存的会话为准核对一次：对不上就不改本机数据的归属，锁定并提示刷新（R17-03 复测发现）
    S.staleAuth = false;
    if (uid && S.sb) {
      const su = storedSessionUser(o.sbUrl?.());
      if ((su?.id || null) !== uid) { console.warn("页面会话与设备保存的会话不一致，不切换归属"); S.staleAuth = true; S.user = null; uid = null; }
    }
    let r = null;
    if (uid) {
      try { r = await G.switchOwner(S.idb, uid); }
      catch (e) { // 迁移检查之后又出现了旧暂存键（理论上旧版已无法打开数据库）：同样锁定、不动数据
        if (!e.migrationPending) throw e;
        S.migrationFailed = e; await reload(); o.onAccount?.({ user: S.user, owner: S.owner, locked: S.locked, changed: false, migrationFailed: true }); return;
      }
      if (r.changed) clearAccountLS();
      const n = await G.unclaimedCount(S.idb);
      if (n) {
        const ask = o.confirmClaim || (k => Promise.resolve(confirm($t("ask.k12pq0", { k, p: S.user?.email || "" }))));
        if (await ask(n)) { const st = await G.getState(S.idb); if (st.owner === uid) await G.claimUnclaimed(S.idb, st); }
      }
    }
    await reload();
    o.onAccount?.({ user: S.user, owner: S.owner, locked: S.locked, changed: !!(r && (r.changed || r.restored)) });
    if (r?.changed && S.ready) toast($t("adopt.k0c21m"), 3000);
  });

  // 邮件链接、Google 登录回跳时地址栏带着 #access_token=… 或 #error=…（Supabase 在 createClient 时读取）。
  // 这里先记下类型，start() 之后清掉地址栏，回到跳转前的页面（App 用 # 做路由）。
  const RETURN_KEY = "sc_auth_return";
  function readAuthHash() {
    let h = ""; try { h = location.hash || ""; } catch {}
    const p = new URLSearchParams(h.replace(/^#/, ""));
    const has = p.has("access_token") || p.has("error_description") || p.has("error");
    if (!has) return null;
    const r = { type: p.get("type") || "", error: p.get("error_description") || p.get("error") || "" };
    if (r.type === "recovery") S.recovery = true;
    if (r.error) S.authError = r.error.replace(/\+/g, " ");
    return r;
  }
  function cleanAuthHash(r) {
    if (!r) return;
    let back = ""; try { back = sessionStorage.getItem(RETURN_KEY) || ""; sessionStorage.removeItem(RETURN_KEY); } catch {}
    const to = S.recovery || S.authError ? (o.accountHash || o.settingsHash || "#/settings") : back;
    try { history.replaceState(null, "", location.pathname + location.search + to); } catch {}
  }

  async function initAuth() {
    const url = o.sbUrl?.(), key = o.sbKey?.();
    if (!url || !key) return;
    const fromLink = readAuthHash();
    try {
      // 路径按页面地址解析（不是按本模块的位置）
      const { createClient } = await import(new URL(o.supabaseEsm, location.href).href);
      S.sb = createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
      try {
        const { data, error } = await withTimeout(S.sb.auth.getSession(), 8000);
        if (error) throw error;
        S.user = data.session?.user || null;
      } catch (e) {
        // 网络不通或超时：设备上还保存着登录凭据 → 已认证离线
        const u = storedSessionUser(url);
        if (u) { S.user = u; S.offlineAuth = true; }
      }
      cleanAuthHash(fromLink);
      S.sb.auth.onAuthStateChange((ev, session) => {
        const u = session?.user || null;
        if (ev === "PASSWORD_RECOVERY") S.recovery = true;
        if (ev === "INITIAL_SESSION") return;
        if (u) S.offlineAuth = false;
        if ((u?.id || null) !== (S.user?.id || null)) { S.user = u; if (S.ready) adopt().then(() => { o.onData?.(null); if (S.user) S.syncNow(); }); }
        else if (u) S.user = u;
      });
    } catch (e) { console.error(e); S.sb = null; dot("err"); cleanAuthHash(fromLink); }
  }

  // 探测数据库是否被占用：发一个只读小事务。别的页面占着 readwrite 事务时它会一直排队；没被占用时立即完成。
  function idbProbe() {
    let free; const freed = new Promise(res => { free = res; });
    try { const t = S.idb.transaction("meta", "readonly"); t.objectStore("meta").get("owner"); t.oncomplete = t.onerror = t.onabort = () => free(); }
    catch { free(); }
    return freed;
  }
  // 启动迟迟没完成时，只有探测到数据库确实被占用才显示占用提示。
  // 启动慢还有别的原因（库文件或网络慢、等用户回答确认框），那些情况不能让用户去关别的页面（R26-1）。
  S.start = async () => {
    const stallMs = o.stallMs ?? 8000, lead = Math.min(1500, stallMs / 2);
    let over = false, timer = null;
    const sleep = ms => new Promise(res => { timer = setTimeout(res, ms); });
    (async () => {
      await sleep(stallMs - lead);
      while (!over) {
        if (!S.idb) { await sleep(1000); continue; } // 数据库还没打开（升级被旧版页面挡住时另有提示）
        let free = false; const freed = idbProbe().then(() => { free = true; });
        await sleep(lead);
        if (over) break;
        if (!free) { stallNotice(true); await freed; if (!over) stallNotice(false); } // 探测事务一完成 = 占用解除
        if (!over) await sleep(4000);
      }
    })();
    try { return await startInner(); } finally { over = true; clearTimeout(timer); if (S.stalled || stallEl) stallNotice(false); }
  };
  async function startInner() {
    S.idb = await G.openDB({
      // 旧版页面还开着，数据库升级被挡住：提示关掉旧页面（旧版不能再写入，避免绕过保护）
      onBlocked: () => { blockedNotice(true); },
      onVersionChange: () => { cancel(); S.locked = true; S.items.clear(); toast($t("onVersionChange.k1vb8k"), 8000); o.onData?.(null); },
    });
    blockedNotice(false);
    await initAuth();
    await adopt(); // 先迁移；失败就锁定（见 ensureMigrated）
    if (S.migrationFailed) toast($t("startInner.k1djuh") + (S.migrationFailed.message || S.migrationFailed), 5000);
    S.ready = true;
    // 邮件链接过期、Google 登录被拒绝：回到设置页后提示原因（文字由 shared/account.js 翻译）
    if (S.authError) { const m = S.authError; S.authError = null; import("./account.js").then(a => toast($t("startInner.k1gvq7") + a.authMessage({ message: m }), 6000)).catch(() => toast($t("startInner.k1gvq7") + m, 6000)); }
    G.onBroadcast(onMsg);
    addEventListener("online", () => S.syncNow());
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") S.schedule(500); });
    return S;
  }

  async function onMsg(msg) {
    if (!S.idb || !S.ready) return;
    if (msg.type === "wipe") {
      cancel();
      // 别的页面退出或换了账号：重新读这台设备上保存的会话，避免用已退出的账号又把数据换回来
      if (S.sb) { try { const { data } = await withTimeout(S.sb.auth.getSession(), 5000); S.user = data.session?.user || null; } catch { S.user = storedSessionUser(o.sbUrl?.()); } }
      await serial(reload); o.onAccount?.({ user: S.user, owner: S.owner, locked: S.locked, changed: true, remote: true }); o.onData?.(null); return; }
    if (msg.type !== "items" || S.locked) return;
    // 广播只是提示：归属和数据在同一个事务里重新读，核对后才放进内存，不依赖消息到达顺序
    const gen = S.gen;
    const snap = await G.getManyChecked(S.idb, msg.ids);
    if (gen !== S.gen) return;
    if (snap.owner !== S.owner || snap.epoch !== S.epoch) { await serial(reload); o.onData?.(null); return; }
    const changed = [];
    for (const it of snap.items) { const cur = S.items.get(it.id); if (!cur || it.updated_at >= cur.updated_at) { S.items.set(it.id, it); changed.push(it); } }
    if (changed.length) o.onData?.({ items: changed, remote: true });
  }

  // ---------- 写入 ----------
  // 内存先更新（界面马上有反应），数据库事务核对账号和代次；被拒绝时内存回滚、提示，并返回 false
  S.write = (its, opts = {}) => {
    const c = opts.ctx || S.ctx();
    if (S.locked) { toast($t("write.k0x8ui"), 3500); return Promise.resolve(false); }
    if (c.owner !== S.owner || c.epoch !== S.epoch) { toast($t("write.k0tqr0"), 4000); return Promise.resolve(false); }
    for (const it of its) S.items.set(it.id, it);
    const p = G.writeItems(S.idb, c, its).then(async saved => {
      if (!saved) { toast($t("p.k0tqr0"), 4000); await serial(reload); o.onData?.(null); return false; }
      if (S.owner !== c.owner || S.epoch !== c.epoch) return true; // 写入已提交，但页面已换成别的账号：不放进内存
      for (const it of saved) { const m = S.items.get(it.id); if (m === undefined || m.updated_at <= it.updated_at) S.items.set(it.id, it); }
      if (saved.some(it => it.dirty && !it.local)) S.schedule(opts.delay);
      return true;
    }, async e => { console.error(e); toast($t("p.k0sjn4") + (e?.message || e), 4000); await serial(reload); o.onData?.(null); return false; });
    return p;
  };
  const mk = (kind, id, data, extra) => ({ id, kind, data, updated_at: Date.now(), deleted: false, dirty: true, ...(extra || {}) });
  S.putMany = (list, opts = {}) => { const its = list.map(x => mk(x.kind, x.id, x.data, x.local ? { local: true } : null)); its.saved = S.write(its, opts); return its; };
  S.put = (kind, id, data, opts = {}) => S.putMany([{ kind, id, data, local: opts.local }], opts)[0];
  // opts.clear：删除标记里不保留内容（书读、单词go 的做法）
  S.removeMany = (ids, opts = {}) => {
    const now = Date.now(); const its = [];
    for (const id of ids) { const old = S.items.get(id); if (!old || old.deleted) continue; its.push({ ...old, ...(opts.clear ? { data: {} } : {}), deleted: true, updated_at: now, dirty: true }); }
    its.saved = S.write(its, opts); return its;
  };
  // 已经组好的记录（例如批量导入、恢复备份）
  S.putItems = (its, opts = {}) => S.write(its.map(it => ({ ...it, updated_at: it.updated_at || Date.now(), dirty: true })), opts);

  // ---------- 账号 ----------
  S.login = async (email, password) => {
    if (!S.sb) return { error: new Error("云同步未配置") };
    const { data, error } = await S.sb.auth.signInWithPassword({ email, password });
    if (error) return { error };
    return S.setSession(data.session);
  };
  // 跳转到 Google 选择账号；回来后由 Supabase 读出会话，照常走 onAuthStateChange / start() → adopt（归属核对、锁定、暂存规则不变）
  const backUrl = () => location.origin + location.pathname;
  S.loginWithGoogle = async () => {
    if (!S.sb) return { error: new Error("云同步未配置") };
    try { sessionStorage.setItem(RETURN_KEY, location.hash || ""); } catch {}
    const { error } = await S.sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: backUrl(), queryParams: { prompt: "select_account" } } });
    if (error) { try { sessionStorage.removeItem(RETURN_KEY); } catch {} }
    return { error };
  };
  // 返回 { error } 或 { user }（已登录）或 { confirm: true }（需要到邮箱确认）
  S.signup = async (email, password) => {
    if (!S.sb) return { error: new Error("云同步未配置") };
    const { data, error } = await S.sb.auth.signUp({ email, password, options: { emailRedirectTo: backUrl() } });
    if (error) return { error };
    if (!data.session) return { confirm: true };
    return S.setSession(data.session);
  };
  S.resetPassword = async email => {
    if (!S.sb) return { error: new Error("云同步未配置") };
    const { error } = await S.sb.auth.resetPasswordForEmail(email, { redirectTo: backUrl() });
    return { error };
  };
  S.updatePassword = async password => {
    if (!S.sb || !S.user) return { error: new Error("请先登录") };
    const { error } = await S.sb.auth.updateUser({ password });
    if (!error) S.recovery = false;
    return { error };
  };
  // 登录方式（email / google），用于账号页显示
  S.providers = () => { const u = S.user; const l = u?.app_metadata?.providers || (u?.app_metadata?.provider ? [u.app_metadata.provider] : []); return l; };
  S.setSession = async session => {
    if (!session?.user) return { user: null };
    S.user = session.user; S.offlineAuth = false;
    await adopt(); o.onData?.(null);
    S.syncNow();
    return { user: S.user };
  };
  // 退出：先尽量上传（最多 8 秒），再退出，再把本机数据换成「未登录」（未上传和本机专属的记录按账号保管）
  S.logout = async () => {
    if (S.user && !S.locked) { try { await withTimeout(S.syncNow(), 8000); } catch {} }
    cancel();
    S.user = null; S.recovery = false;
    // 没网时 supabase 的 signOut 会返回错误且不删本机凭据：这里手动删掉，保证本机确实退出（服务器上的刷新令牌到期前仍有效，见报告）
    let outErr = null;
    try { const r = await withTimeout(S.sb?.auth.signOut() || Promise.resolve({}), 8000); outErr = r?.error || null; } catch (e) { outErr = e; }
    if (outErr) { console.error(outErr); dropStoredSession(o.sbUrl?.()); }
    // 迁移没完成时不清理本机数据（旧暂存还没转换），只退出登录并保持锁定
    let r = { changed: false, stashed: 0 };
    try { r = await serial(() => G.switchOwner(S.idb, null)); } catch (e) { if (!e.migrationPending) throw e; S.migrationFailed = S.migrationFailed || e; toast(e.message, 5000); }
    if (r.changed) clearAccountLS();
    await serial(reload);
    o.onAccount?.({ user: null, owner: S.owner, locked: S.locked, changed: true }); o.onData?.(null);
    return r.stashed;
  };
  S.retryMigration = () => adopt();
  S.enterAnon = async () => {
    cancel();
    let r = { changed: false, stashed: 0 };
    try { r = await serial(() => G.switchOwner(S.idb, null)); } catch (e) { if (!e.migrationPending) throw e; S.migrationFailed = S.migrationFailed || e; toast(e.message, 5000); }
    if (r.changed) clearAccountLS();
    await serial(reload);
    o.onAccount?.({ user: S.user, owner: S.owner, locked: S.locked, changed: true }); o.onData?.(null);
    return r;
  };

  // ---------- 同步 ----------
  S.schedule = (delay = 4000) => { if (!S.sb || !S.user || S.locked) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => S.syncNow(), delay); };
  const retryLater = () => { S.fails++; S.schedule(Math.min(300000, 5000 * 2 ** (S.fails - 1)) + Math.floor(Math.random() * 1000)); };
  // 返回 { ok, pulled, pushed, left } 或 { ok:false, reason }
  S.syncNow = async (manual = false) => {
    if (!S.sb || !S.user || S.locked) { if (manual) toast(S.locked ? $t("syncNow.k1ow48") : "请先登录"); return { ok: false, reason: "no-user" }; }
    if (S.syncing) { S.schedule(2000); return { ok: false, reason: "busy" }; }
    const r = await G.withSyncLock(held => run(manual, held), S.idb);
    if (r === false) { S.schedule(5000 + Math.floor(Math.random() * 3000)); if (manual) toast($t("syncNow.k1jk18")); return { ok: false, reason: "locked" }; }
    return r;
  };
  async function run(manual, held) {
    S.syncing = true; dot("busy");
    const uid = S.user.id; const c = S.ctx(); const gen = S.gen;
    try {
      if (c.owner !== uid) { await adopt(); throw new Error($t("run.k1jb8r")); }
      const r = await G.syncItems({
        sb: S.sb, idb: S.idb, userId: uid, ctx: c, held,
        // 已提交到数据库的同步结果，核对页面仍是这个账号、这一代才放进内存
        onSaved: list => { if (S.gen !== gen || S.owner !== c.owner || S.epoch !== c.epoch) return; for (const it of list) S.items.set(it.id, it); },
        isCurrent: () => S.gen === gen && S.epoch === c.epoch && S.user?.id === uid,
        onPulled: list => o.onData?.({ items: list, pulled: true }),
      });
      if (r.stale || r.lost) { dot(""); S.schedule(3000); return { ok: false, reason: r.stale ? "stale" : "lost-lock" }; }
      S.fails = 0;
      if (r.left) S.schedule(2000);
      dot(r.left ? "busy" : "ok");
      if (manual) toast(r.left ? $t("run.k0tm90", { left: r.left }) : $t("run.k0qjn2"));
      return { ok: true, ...r };
    } catch (e) {
      console.error(e); dot("err");
      if (manual) toast($t("run.k0csyq") + (e.message || e), 4000);
      retryLater();
      return { ok: false, reason: "error", error: e };
    } finally { S.syncing = false; }
  }

  if (typeof location !== "undefined" && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) (window.__stores ||= {})[o.app || "app"] = S;
  return S;
}

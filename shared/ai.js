// 三个 App（刷题、书读、单词go）共用的 AI 接入：密钥「只写不读」，请求经云端函数 ai-proxy 代发。
// - API 密钥保存在服务器（Supabase Vault，按账号隔离）。App 只能写入、替换、删除，能看到末四位；没有任何读取明文的接口。
// - 服务商、各家模型、每日上限是账号的 AI 偏好（ai_prefs 表），多台设备、三个 App 共用。
// - 必须登录才能用 AI；请求带登录凭证发给 ai-proxy，函数在服务器端取密钥再转发给服务商。
// - 旧版保存在本机的明文密钥（刷题 sc_settings、书读 sd_settings、单词go wg_settings）：登录后引导上传，成功后从本机删除。
// 服务器端见 supabase/migrations/002-ai-keys.sql 和 supabase/functions/ai-proxy/。
//
// 用法：const ai = createAI(store, { sbUrl, toast, sound, confirm });
//   ai.ready() → "" 或不能用的原因；ai.provider() / ai.model(p, 默认) / ai.url(p) / await ai.headers()
//   ai.refresh()（登录状态变化后调用）、ai.offerLegacy()（启动或登录后调用一次）、renderAISettings(容器, ai, opts)
import { $t } from "./t.js";
export const PROVIDERS = {
  openai: { name: "OpenAI", keyHint: "sk-…", models: [["gpt-6-luna", "gpt-6-luna"], ["gpt-6.2-sol", "gpt-6.2-sol"], ["gpt-6.2-astra", "gpt-6.2-astra"], ["gpt-5.4-mini", "gpt-5.4-mini"]], json: true },
  claude: { name: "Anthropic Claude", keyHint: "sk-ant-…", models: [["claude-haiku-5-5", "Claude Haiku 5.5"], ["claude-sonnet-5-5", "Claude Sonnet 5.5"], ["claude-opus-5-5", "Claude Opus 5.5"]] },
  deepseek: { name: "DeepSeek", keyHint: "sk-…", models: [["deepseek-chat", "deepseek-chat"], ["deepseek-reasoner", "deepseek-reasoner"], ["deepseek-flash", "deepseek-flash"], ["deepseek-v4-pro", "deepseek-v4-pro"]], json: true },
  qwen: { name: $t("PROVIDERS.k1st7r"), keyHint: "sk-…", models: [["qwen-plus", "qwen-plus"], ["qwen-max", "qwen-max"], ["qwen-turbo", "qwen-turbo"]], json: true },
  custom: { name: $t("PROVIDERS.k0budc"), keyHint: $t("PROVIDERS.k0xt42"), models: [] },
};
export const DEFAULT_PROVIDER = "openai";
const LEGACY = [["wg_settings", $t("LEGACY.k0qfy1")], ["sd_settings", $t("LEGACY.k0ni0s")], ["sc_settings", $t("LEGACY.k1e2ec")]]; // 合并顺序：越新的 App 越靠前
const CACHE = "ai_cache"; // 本机缓存（不含密钥）：{ uid, provider, models, limits, keys:{服务商:{last4,base}} }，换账号时由 store 清除
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const readJSON = k => { try { const v = JSON.parse(localStorage.getItem(k) || "null"); return v && typeof v === "object" ? v : null; } catch { return null; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const str = v => (typeof v === "string" ? v.trim() : "");

// 旧版本机设置里的明文密钥（纯函数，便于测试）：返回 { keys:{p:key}, models:{p:model}, base, provider }
export function legacyKeys(list = LEGACY.map(([k]) => readJSON(k))) {
  const out = { keys: {}, models: {}, base: "", provider: "" };
  for (const L of list) {
    if (!L) continue;
    const ks = { ...(L.keys || {}) };
    for (const p of Object.keys(L.keySrc || {})) if (L.keySrc[p] === "inherit") delete ks[p]; // 书读选了「使用刷题的密钥」：生效的是刷题那份
    if (!str(ks.claude) && str(L.apiKey)) { ks.claude = L.apiKey; if (str(L.model)) out.models.claude ||= str(L.model); }
    for (const p of Object.keys(PROVIDERS)) {
      if (!out.keys[p] && str(ks[p])) out.keys[p] = str(ks[p]);
      if (!out.models[p] && str((L.models || {})[p])) out.models[p] = str(L.models[p]);
    }
    if (!out.base && str(L.customBase)) out.base = str(L.customBase).replace(/\/+$/, "");
  }
  if (!out.keys.custom || !/^https:\/\//.test(out.base)) delete out.keys.custom; // 其他接口必须有 HTTPS 地址才能上传
  // 当前服务商：按同样顺序，第一个「选中的服务商最终有密钥」的 App
  out.provider = list.map(L => L?.provider).find(p => PROVIDERS[p] && out.keys[p]) || "";
  return out;
}
// 各 App 自己的设置对象里不再保存 AI 字段：启动时 stripAI 去掉；保存时 saveAppSettings 把磁盘上旧版留下的 AI 字段原样带回
// （它们等待上传；上传成功后由 clearLegacyKeys 删掉明文），这样 App 保存别的设置时不会把明文密钥写回去、也不会提前丢掉。
export const LEGACY_AI_FIELDS = ["provider", "keys", "keySrc", "models", "customBase", "apiKey", "model"];
export function stripAI(obj) { for (const k of LEGACY_AI_FIELDS) delete obj[k]; return obj; }
export function saveAppSettings(key, obj) {
  const disk = readJSON(key) || {}; const keep = {};
  for (const k of LEGACY_AI_FIELDS) if (k in disk) keep[k] = disk[k];
  writeJSON(key, { ...keep, ...stripAI({ ...obj }) });
}
// 从旧版设置里删掉这些服务商的明文密钥（只删密钥字段，其他设置不动）。没上传的（例如地址不是 HTTPS 的其他接口）保留
export function clearLegacyKeys(providers) {
  for (const [k] of LEGACY) {
    const L = readJSON(k); if (!L) continue;
    let changed = false;
    for (const p of providers) {
      if (L.keys && p in L.keys) { delete L.keys[p]; changed = true; }
      if (L.keySrc && p in L.keySrc) { delete L.keySrc[p]; changed = true; }
      if (p === "claude" && L.apiKey) { L.apiKey = ""; changed = true; }
    }
    if (changed) writeJSON(k, L);
  }
}

export function createAI(store, o = {}) {
  const sbUrl = () => String(o.sbUrl?.() || "").replace(/\/+$/, "");
  let st = null; // 当前账号的状态（缓存）
  const uid = () => store.user?.id || null;
  const load = () => { const c = readJSON(CACHE); st = c && c.uid && c.uid === uid() ? c : null; return st; };
  const save = () => { if (st) writeJSON(CACHE, st); };
  const cur = () => (st && st.uid === uid() ? st : load());

  const ai = {
    get status() { return cur(); },
    provider: () => { const s = cur(); return PROVIDERS[s?.provider] ? s.provider : DEFAULT_PROVIDER; },
    storedModel: (p = ai.provider()) => str(cur()?.models?.[p]),
    model: (p = ai.provider(), fallback) => ai.storedModel(p) || fallback || PROVIDERS[p]?.models[0]?.[0] || "",
    keyInfo: (p = ai.provider()) => cur()?.keys?.[p] || null, // { last4, base }
    limits: () => ({ daily_requests: cur()?.daily_requests ?? 2000, hourly_requests: cur()?.hourly_requests ?? 400, daily_tokens: cur()?.daily_tokens ?? 0 }),
    // 不能用的原因（空串 = 可以用）
    ready(p = ai.provider()) {
      if (!store.sb) return "云同步未配置";
      if (!store.user || store.locked) return "请先登录";
      if (unavailable) return unavailable;
      if (cur() && !ai.keyInfo(p)) return $t("ready.k0x0ia");
      return "";
    },
    url: (p = ai.provider()) => sbUrl() + "/functions/v1/ai-proxy" + (p === "claude" ? "/anthropic" : "/p/" + p),
    async headers() {
      const { data } = await store.sb.auth.getSession();
      const t = data?.session?.access_token;
      if (!t) throw Object.assign(new Error("请先登录"), { noKey: true });
      if (usageSubs.size) pingUsage(); // 马上要发 AI 请求：过一会儿让开着的「用量」一行重新读取
      return { Authorization: "Bearer " + t, apikey: String(o.sbKey?.() || "") };
    },
    // 从服务器读取偏好和密钥状态（只有末四位）
    // 账号页用：最近 ms 毫秒内是否已为当前账号刷新过；订阅「刷新完成」（返回取消订阅的函数）
    fresh: ms => refreshedFor === uid() && Date.now() - refreshedAt < ms,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    onUsage(fn) { usageSubs.add(fn); return () => usageSubs.delete(fn); },
    refresh() {
      const u = uid();
      if (!store.sb || !u || store.locked) { st = null; return Promise.resolve(null); }
      if (inflight && inflightFor === u) return inflight; // 同一账号同时只发一组请求
      const done = () => { if (inflight === pr) inflight = null; for (const fn of [...subs]) { try { fn(); } catch {} } };
      const pr = ai._refresh(u); inflight = pr; inflightFor = u;
      pr.then(done, done);
      return pr;
    },
    async _refresh(u) {
      const [prefs, keys] = await Promise.all([
        store.sb.from("ai_prefs").select("*").maybeSingle(), // 用 *：服务器执行 004 前后列不同（004 加了 hourly_requests）
        store.sb.rpc("ai_key_status"),
      ]);
      const err = prefs.error || keys.error;
      if (uid() !== u) return null; // 期间换了账号
      // 服务器还没执行 002 迁移（表或函数不存在）：AI 暂不可用，不当作「没设密钥」
      unavailable = err && /42P01|42883|PGRST20[25]/.test(String(err.code || "")) ? "AI 服务暂不可用" : "";
      if (err) throw err;
      st = { uid: u, provider: prefs.data?.provider || DEFAULT_PROVIDER, models: prefs.data?.models || {}, daily_requests: prefs.data?.daily_requests ?? 2000, hourly_requests: prefs.data?.hourly_requests ?? 400, daily_tokens: prefs.data?.daily_tokens ?? 0, hasPrefs: !!prefs.data, keys: {} };
      for (const k of keys.data || []) st.keys[k.provider] = { last4: k.last4, base: k.base || "", len: k.key_len || 0 };
      refreshedAt = Date.now(); refreshedFor = u;
      save(); o.onChange?.();
      return st;
    },
    async savePrefs(patch) {
      const s = cur() || {};
      const row = { provider: patch.provider ?? ai.provider(), models: patch.models ?? s.models ?? {}, daily_requests: patch.daily_requests ?? s.daily_requests ?? 2000, hourly_requests: patch.hourly_requests ?? s.hourly_requests ?? 400, daily_tokens: patch.daily_tokens ?? s.daily_tokens ?? 0, updated_at: new Date().toISOString() };
      const u = uid();
      let { error } = await store.sb.from("ai_prefs").upsert({ user_id: u, ...row }, { onConflict: "user_id" });
      // 服务器还没执行 004（或回滚了 004）：没有 hourly_requests 列。去掉这一项再保存，其余设置照常保存
      if (error && /PGRST204|42703/.test(String(error.code || "")) && /hourly_requests/.test(String(error.message || ""))) {
        const { hourly_requests: _h, ...rest } = row;
        ({ error } = await store.sb.from("ai_prefs").upsert({ user_id: u, ...rest }, { onConflict: "user_id" }));
      }
      if (error) throw error;
      if (st && st.uid === u && uid() === u) { Object.assign(st, row, { hasPrefs: true }); save(); }
    },
    async setKey(p, key, base) {
      const { data, error } = await store.sb.rpc("ai_key_set", { p_provider: p, p_key: key, p_base: base || null });
      if (error) throw error;
      const r = Array.isArray(data) ? data[0] : data;
      if (st && st.uid === uid() && r) { st.keys[p] = { last4: r.last4, base: r.base || "", len: key.length }; save(); }
    },
    async deleteKey(p) {
      const { error } = await store.sb.rpc("ai_key_delete", { p_provider: p });
      if (error) throw error;
      if (st && st.uid === uid()) { delete st.keys[p]; save(); }
    },
    async usageToday() {
      const { data, error } = await store.sb.rpc("ai_usage_now");
      const r = Array.isArray(data) ? data[0] : data;
      if (!error && r) return { requests: r.day_requests || 0, tokens: r.day_tokens || 0, hour: r.hour_requests || 0, chars: r.day_chars || 0 };
      const d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); // 东京时间，与服务器 ai_today() 一致
      const { data: u } = await store.sb.from("ai_usage").select("requests,tokens").eq("day", d).maybeSingle();
      return { requests: u?.requests || 0, tokens: u?.tokens || 0, hour: null, chars: 0 };
    },
    // 机器翻译（云端代理，服务器端密钥）：返回和 texts 等长的译文数组。失败抛错，err.code：auth / limit / unavailable / rate / upstream
    async translate(texts, target, source) {
      if (!store.sb) throw Object.assign(new Error("云同步未配置"), { code: "unavailable" });
      const list = [].concat(texts || []).map(t => String(t ?? ""));
      if (!list.length) return [];
      let h; try { h = await ai.headers(); } catch (e) { throw Object.assign(e, { code: "auth" }); }
      let res;
      try {
        res = await fetch(sbUrl() + "/functions/v1/ai-proxy/translate", { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify({ q: list, target, ...(source ? { source } : {}) }) });
      } catch { throw Object.assign(new Error($t("translate.k0ohgz")), { code: "network" }); }
      // 云端函数还是旧版本（没有 /translate，返回 404）或没部署：当作「翻译服务暂不可用」，调用方可以改用别的办法
      if (res.status === 404) throw Object.assign(new Error($t("translate.k1oo09")), { code: "unavailable", status: 404 });
      if (!res.ok) {
        const e = await aiError(res);
        if (e.detail != null) e.message = `${$t("translate.k11yyz")} ` + e.status; // Google 返回的错误：不显示原文（在 e.detail 里）
        throw Object.assign(e, { code: e.code || "upstream" });
      }
      const j = await res.json();
      if (!Array.isArray(j?.translations) || j.translations.length !== list.length) throw Object.assign(new Error($t("translate.k08eh0")), { code: "upstream" });
      return j.translations;
    },
    // 本机旧版明文密钥：登录后问一次是否上传；上传成功后从本机删除。
    // 账号里已经有同一家的密钥时以账号为准（不覆盖），本机那份同样删除。
    legacyCount: () => Object.keys(legacyKeys().keys).length,
    async uploadLegacy() {
      const L = legacyKeys(); const ps = Object.keys(L.keys);
      if (!ps.length) return 0;
      const s = await ai.refresh(); if (!s) throw new Error("请先登录");
      let n = 0;
      for (const p of ps) if (!s.keys[p]) { await ai.setKey(p, L.keys[p], p === "custom" ? L.base : null); n++; }
      if (!s.hasPrefs) await ai.savePrefs({ provider: L.provider || ps[0], models: L.models });
      clearLegacyKeys(ps);
      return n;
    },
    async offerLegacy() {
      if (offered || !store.sb || ai.ready() === "请先登录" || unavailable) return; // 服务器还没就绪时不问，免得上传失败
      const n = ai.legacyCount(); if (!n) return;
      offered = true;
      const yes = await (o.confirm || (m => Promise.resolve(confirm(m))))($t("yes.k0l1va", { n }));
      if (!yes) return;
      try { await ai.uploadLegacy(); o.sound?.("success"); o.toast?.($t("offerLegacy.k0dozr")); o.onChange?.(); }
      catch (e) { o.sound?.("error"); o.toast?.($t("offerLegacy.k0hl42") + (e?.message || e), 4000); offered = false; }
    },
  };
  let offered = false, unavailable = "";
  let refreshedAt = 0, refreshedFor = null, inflight = null, inflightFor = null;
  const subs = new Set(), usageSubs = new Set();
  let usageTimers = [];
  const pingUsage = () => { usageTimers.forEach(clearTimeout); usageTimers = [2500, 8000, 20000].map(ms => setTimeout(() => { for (const fn of [...usageSubs]) { try { fn(); } catch {} } }, ms)); };
  load();
  return ai;
}

// 自定义接口地址的格式检查，规则和服务器端一致（supabase/functions/ai-proxy/handler.js 的 checkBaseUrl、迁移 004 的 ai_key_set）。
// 返回问题说明，空串 = 没问题。这里只是让用户立刻看到原因，真正的把关在服务器端
const BAD_HOST = /(^|\.)(localhost|local|internal|localdomain|home|lan|corp|intranet)$/;
export function baseUrlProblem(base) {
  let u; try { u = new URL(base); } catch { return $t("baseUrlProblem.k0nhu8"); }
  if (u.protocol !== "https:") return $t("baseUrlProblem.k18g0a");
  if (u.username || u.password) return $t("baseUrlProblem.k0nhu8");
  if (u.port && u.port !== "443") return $t("baseUrlProblem.k1eijz");
  if (u.search || u.hash) return $t("baseUrlProblem.k0nhu8");
  const h = u.hostname.toLowerCase();
  if (!h.includes(".") || /^[0-9.]+$/.test(h) || h.startsWith("[") || h.includes(":") || BAD_HOST.test(h)) return $t("baseUrlProblem.k1jq7j");
  return "";
}

// 读取 ai-proxy 或服务商的错误响应，返回给用户看的文字
export async function aiError(res) {
  let j = null, t = ""; try { t = await res.text(); j = JSON.parse(t); } catch {}
  const code = j?.error?.code;
  const msg = j?.error?.message || j?.message || t || "";
  if (code && ["auth", "no_key", "no_base", "bad_base"].includes(code)) return Object.assign(new Error(msg), { status: res.status, code, noKey: true });
  if (code === "limit") return Object.assign(new Error(msg), { status: res.status, code, reason: j.error.reason || "", budget: j.error.reason !== "busy", retry: j.error.reason === "busy" });
  if (code && ["rate", "unavailable", "server", "too_large", "bad_json", "origin"].includes(code)) return Object.assign(new Error(msg), { status: res.status, code, retry: code === "server" });
  // Supabase 网关自己的拒绝（还没到 ai-proxy）：网关开着旧版 JWT 校验（应关闭，见 supabase/config.toml）、函数还没部署
  if (res.status === 401 && !code && /jwt|token|header/i.test(msg)) return Object.assign(new Error($t("aiError.k0q1qc")), { status: 401, code: "gateway", noKey: true });
  if (res.status === 404 && /function/i.test(msg)) return Object.assign(new Error("AI 服务暂不可用"), { status: 404, noKey: true });
  // 代理自己的说明（连不上、超时、拒绝跳转）：中文原样显示。服务商返回的错误：只显示状态和中文说明，
  // 服务商的原文（多为英文）不显示给用户，放在 err.detail 里供排查
  if (code === "upstream" && res.status === 502 && j.error.status == null) return Object.assign(new Error(msg || $t("aiError.k0lgfh")), { status: res.status, code, retry: true });
  const st = res.status;
  const hint = st === 401 || st === 403 ? $t("hint.k0ro8e") : st === 402 ? $t("hint.k14g6i") : st === 429 ? $t("hint.k09e97") : st === 404 ? $t("hint.k0xvop") : st === 400 || st === 422 ? $t("hint.k0pwof") : st >= 500 ? $t("hint.k1wf94") : "";
  return Object.assign(new Error($t("aiError.k1nglp", { st, hint })), { status: st, detail: String(msg).slice(0, 500), retry: st === 429 || st >= 500 });
}

// 设置页的 AI 服务区（服务商、接口地址、API 密钥、模型、每日上限、今日用量）。各 App 自己的选项放在 opts.extra 里另行渲染。
// opts: { toast, sound(kind), onSaved, defaultModel(p) }
// 密钥显示：按实际长度显示圆点 + 末四位（长度未知时 4 个圆点）
export function maskKey(info, maxDots = 64) {
  if (!info) return "";
  const n = Math.max(4, Math.min(maxDots, (info.len || 8) - 4));
  return "•".repeat(info.len ? n : 4) + (info.last4 || "");
}
// 输入框里一行能放下多少个圆点（留出末四位的位置）：密钥很长时圆点封顶，末四位始终看得见（R26-2）。量不出来时按 20 个
function dotsThatFit(input, last4) {
  try {
    const cs = getComputedStyle(input);
    const w = input.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
    if (!(w > 0)) return 20;
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const dot = ctx.measureText("•").width, tail = ctx.measureText(last4 || "").width;
    if (!(dot > 0)) return 20;
    return Math.max(4, Math.floor((w - tail - 4) / dot));
  } catch { return 20; }
}

// 三栏上限并排所需的最小宽度：最长的名称「每日 token 数上限」12px 时约 96px，三栏加两处间距。
// 容器比这窄（约 360 宽及以下的手机）时，三栏改为各占一行，名称不会互相压住（#68）。
const LIMS_ROW = 306;
// 并排时名称小一号、输入框内边距窄一些才放得下；各占一行时不加这些，和同页其他栏目一样（R80-2）。
// 按容器宽度切换，和上面的换行用同一个宽度；不支持容器查询的旧浏览器一律用并排的样式。
const LIMS_TIGHT = ".ai-lims label{font-size:12px!important;letter-spacing:-.2px!important}.ai-lims input{padding-left:6px!important;padding-right:6px!important}";
const LIMS_CSS = `.ai-lims{container-type:inline-size}@container (min-width:${LIMS_ROW}px){${LIMS_TIGHT}}@supports not (container-type:inline-size){${LIMS_TIGHT}}`;
// 设置里的「AI 服务」一节（服务商、接口地址、API 密钥、模型、上限、用量）。放在账号页里（shared/account.js），三个 App 共用。
// opts: { toast, sound(kind), onSaved, defaultModel(p) }
export const NOT_SIGNED_IN = $t("NOT_SIGNED_IN.k0f7q0");
export function renderAISettings(el, ai, opts = {}) {
  const snd = k => { try { opts.sound?.(k); } catch {} };
  const fail = e => { snd("error"); opts.toast?.(typeof e === "string" ? e : $t("fail.k0sjn4") + (e?.message || e), 4000); };
  const why = ai.ready(); // 「请先登录」是内部的原因代号，界面上写明是什么（#122）
  if (why === "请先登录" || why === "云同步未配置" || why === "AI 服务暂不可用") { el.innerHTML = `<div class="muted">${why === "请先登录" ? NOT_SIGNED_IN : why}</div>`; return; }
  const p = ai.provider(), P = PROVIDERS[p], info = ai.keyInfo(p), lim = ai.limits();
  const legacy = ai.legacyCount();
  const stored = ai.storedModel(p), dflt = ai.model(p, opts.defaultModel?.(p));
  const listed = P.models.some(m => m[0] === (stored || dflt));
  const cur = stored || dflt;
  el.innerHTML = `\n    ${legacy ? `<div class="ai-legacy" style="display:flex;align-items:center;gap:10px;margin-bottom:10px"><span style="flex:1">${$t("renderAISettings.k1vozq", { legacy })}</span><button id="ai-up" class="secondary" style="width:auto">${$t("renderAISettings.k1gpmq")}</button></div>` : ""}\n    <label for="ai-prov">${$t("renderAISettings.k03cpt")}</label><select id="ai-prov">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === p ? "selected" : ""}>${esc(v.name)}</option>`).join("")}</select>\n    ${p === "custom" ? `<label for="ai-base">${$t("renderAISettings.k0vcbm")}</label><input id="ai-base" value="${esc(info?.base || "")}" placeholder="https://…/v1" autocomplete="off">` : ""}\n    <label for="ai-key">${$t("renderAISettings.k0xt42")}</label>\n    <input id="ai-key" type="password" value="" placeholder="${info ? esc(maskKey(info)) : esc(P.keyHint)}" autocomplete="off">\n    ${info ? `<button id="ai-del" class="secondary" style="width:100%;margin-top:6px">${$t("renderAISettings.k18g82")}</button>` : ""}\n    <label for="ai-model">${$t("renderAISettings.k01ow6")}</label>\n    <select id="ai-model">${P.models.map(m => `<option value="${esc(m[0])}" ${listed && m[0] === cur ? "selected" : ""}>${esc(m[1])}</option>`).join("")}<option value="" ${listed ? "" : "selected"}>${$t("renderAISettings.k0ougz")}</option></select>\n    <input id="ai-model-custom" value="${listed ? "" : esc(cur)}" placeholder="${$t("renderAISettings.k0k04u")}" autocomplete="off" style="margin-top:6px;${listed ? "display:none" : ""}">\n    <style>${LIMS_CSS}</style>\n    <div class="ai-lims" style="display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end;margin-top:6px">\n      ${[["ai-lim", $t("renderAISettings.k0n1y2"), lim.daily_requests, ""], ["ai-hour", $t("renderAISettings.k1re6t"), lim.hourly_requests, ""], ["ai-tok", $t("renderAISettings.k065ok"), lim.daily_tokens || "", "—"]].map(([id, t, v, ph]) =>
        `<div style="flex:1 1 calc((${LIMS_ROW}px - 100%) * 999);min-width:0"><label for="${id}" style="white-space:nowrap">${t}</label><input id="${id}" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" value="${v}" placeholder="${ph}" style="width:100%;min-width:0;box-sizing:border-box"></div>`).join("")}\n    </div>\n    <div class="kv" style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;margin-top:10px"><span style="white-space:nowrap">${$t("renderAISettings.k0yetr")}</span><b id="ai-used" style="text-align:right;font-size:13px">—</b></div>\n    <button id="ai-save" style="width:100%;margin-top:10px">${$t("renderAISettings.k1c3ma")}</button>`;
  const $ = s => el.querySelector(s);
  if (info) $("#ai-key").placeholder = maskKey(info, dotsThatFit($("#ai-key"), info.last4));
  const showUsage = () => ai.usageToday().then(u => { const b = $("#ai-used"); if (b) b.textContent = $t("showUsage.k0cx3r", { p: u.hour == null ? "" : `${$t("showUsage.k1997a", { hour: u.hour })} `, requests: u.requests, tokens: u.tokens }); }, () => {});
  showUsage();
  // 这一页开着的时候发出了 AI 请求（各 App 的请求都先取 ai.headers()）：稍后自动更新用量（R26-7）
  el._aiOffUsage?.();
  el._aiOffUsage = ai.onUsage?.(() => { if (!el.isConnected || !$("#ai-used")) { el._aiOffUsage?.(); el._aiOffUsage = null; return; } showUsage(); });
  const rerender = () => renderAISettings(el, ai, opts);
  $("#ai-model").onchange = e => { const c = $("#ai-model-custom"); c.style.display = e.target.value ? "none" : ""; if (!e.target.value) c.focus(); };
  // 切换服务商：已经填好但还没保存的密钥留在输入框里（R26-4）
  $("#ai-prov").onchange = async e => { const typed = $("#ai-key").value; try { await ai.savePrefs({ provider: e.target.value }); rerender(); if (typed) { const k = $("#ai-key"); if (k) k.value = typed; } opts.onSaved?.(); } catch (er) { fail(er); e.target.value = p; } };
  $("#ai-up")?.addEventListener("click", async () => { try { await ai.uploadLegacy(); snd("success"); opts.toast?.($t("renderAISettings.k0dozr")); rerender(); opts.onSaved?.(); } catch (e) { fail($t("renderAISettings.k0hl42") + (e?.message || e)); } });
  $("#ai-del")?.addEventListener("click", async () => { try { await ai.deleteKey(p); snd("success"); opts.toast?.($t("renderAISettings.k1gyqc")); rerender(); opts.onSaved?.(); } catch (e) { fail(e); } });
  $("#ai-save").onclick = async () => {
    const key = $("#ai-key").value.trim(), base = $("#ai-base")?.value.trim().replace(/\/+$/, "");
    const reqLim = Math.round(Number($("#ai-lim").value)), hourLim = Math.round(Number($("#ai-hour").value)), tokLim = Math.round(Number($("#ai-tok").value || 0));
    if (!(reqLim >= 1 && reqLim <= 10000)) return fail($t("onclick.k0vlqw"));
    if (!(hourLim >= 1 && hourLim <= 10000)) return fail($t("onclick.k0wkbg"));
    if (!(tokLim >= 0 && tokLim <= 100000000)) return fail($t("onclick.k0xezc"));
    if (p === "custom" && base) { const bad = baseUrlProblem(base); if (bad) return fail(bad); }
    if (p === "custom" && info && base !== (info.base || "") && !key) return fail($t("onclick.k10bt4"));
    const m = $("#ai-model").value || $("#ai-model-custom").value.trim();
    if (!m) return fail($t("onclick.k0xxdt"));
    try {
      if (key) await ai.setKey(p, key, p === "custom" ? base : null);
      const models = { ...(ai.status?.models || {}) }; if (m === dflt && !stored) delete models[p]; else models[p] = m;
      await ai.savePrefs({ models, daily_requests: reqLim, hourly_requests: hourLim, daily_tokens: tokLim });
      snd("success"); opts.toast?.($t("onclick.k1lziv")); rerender(); opts.onSaved?.();
    } catch (e) { fail(e); }
  };
}

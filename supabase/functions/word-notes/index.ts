// 由 tools/build-word-notes.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「word-notes」：单词go 词根与词源全站共用（#146）。需要先执行迁移 005-word-notes.sql。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；
//   WORDGO_DATA_URL（词库所在网址，Demo 项目设成 https://kureshiromio-sketch.github.io/study-cards/demo/wordgo/data/；不设时用正式版网址）；
//   ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）。部署时关闭「Verify JWT」：本函数自己核对登录。
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

// 单词go「词根与词源」全站共用（Supabase Edge Function「word-notes」的核心逻辑，不依赖 Deno，Node 测试直接 import）。#146
// 部署用的单文件 index.ts 由 tools/build-word-notes.mjs 从本文件生成：改这里之后重新生成，不要直接改 index.ts。
//
// 一个词的词根词源全站只请 AI 生成一次，存进共用表 word_notes（迁移 005）；之后登录用户直接读表。
// 请求：POST JSON { lang: "en"|"ja"|"ko", hl: "zh-CN", provider, model, words: [词…（最多 4 个）] }，带 Authorization: Bearer <登录凭证>
// 依次：来源检查 → 按 IP 限流 → 核对登录 → 按账号限流 → 查共用表 → 没有的词：
//   只收词库里有的词（服务器自己从网站取词库，释义也从词库取，指令写死在服务器上，App 只能说「要哪个词」）；
//   只收 App 设置里列出的服务商和型号（「其他（OpenAI 兼容接口）」和不认识的型号不进共用表，交回 App 照旧存个人记录）；
//   用这位用户自己的密钥请 AI（照常计入他的用量，失败退还）→ 写进共用表（先到先得，不覆盖）→ 返回表里实际存的那行。
// 返回 { items:[{word, root, ety, model}], personal:[词…]（不进共用表的，App 照旧自己生成），failed:[{word, msg}] }
// ---- 以下一节由构建脚本从 shared/ai-call.js 原样复制 ----
// AI 请求的组装和响应读取（#54）。书读、单词go 在浏览器里用，知万物的云端函数 learn-gen 由构建脚本原样复制一份。
// 只放纯函数：不读设置、不发请求、不碰页面。超时、重试、取消、流式显示由调用方自己做。
// 规则：
// - Claude：下拉里的三个型号默认会先思考，思考的 token 也算在 max_tokens 里。额度放大到 4 倍（至少 4000），并把思考深度设为 low；
//   自定义型号可能是不支持 effort 的旧型号，只放大额度。不发 thinking disabled（Sonnet 5.5、Opus 5.5 会报错）。
// - OpenAI：推理型号的思考也占 max_completion_tokens，放大到 4 倍。
// - DeepSeek：现在的型号默认开思考，思考也算在输出长度里（官方推理模型文档：max_tokens 含思维链）。旧名 deepseek-chat、deepseek-reasoner
//   换成 deepseek-flash 并关闭或打开思考（和刷题 App 的写法一致）；开思考时额度放大到 4 倍（至少 4000）。
// - 通义千问、其他接口：额度不变。
// - 加倍重试（boost 2）时，关思考的 DeepSeek 和通义千问的额度不超过 OUTPUT_CAP（这两家常见型号的输出上限是 8192，超了服务商会直接拒绝，#103 R88-3）。
// - 读响应：只取正文（Claude 的 text 块），并统一结束原因：被截断 → "truncated"，被拒绝 → "refusal"。截断时调用方可以把 boost 设为 2 重试一次。
const CLAUDE_EFFORT_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
const OUTPUT_CAP = 8192;
const AI_MESSAGES = { truncated: "AI 输出超出长度上限", refusal: "AI 拒绝处理此请求", empty: "AI 未返回内容" };

function deepSeekModel(model) {
  switch (model) {
    case "deepseek-chat": return { model: "deepseek-flash", thinking: { type: "disabled" } };
    case "deepseek-reasoner": return { model: "deepseek-flash", thinking: { type: "enabled" } };
    case "deepseek-v4-flash": case "deepseek-v4-flash-vision-exp": return { model: "deepseek-flash" };
    default: return { model };
  }
}

// p：服务商（claude / openai / deepseek / qwen / custom）。返回 { path, headers, body }：path 接在服务商地址后面，headers 是额外的请求头（不含登录）。
// json：要求只返回 JSON 对象（OpenAI 兼容接口的 response_format，自定义接口不发）；stream：流式返回；boost：额度倍数（截断后重试用 2）
function aiRequest(p, { model, system, user, messages, maxTokens = 2000, json = false, stream = false, boost = 1 } = {}) {
  const msgs = messages || [{ role: "user", content: user }];
  if (p === "claude") {
    const body = { model, max_tokens: Math.max(4000, maxTokens * 4) * boost, system, messages: msgs };
    if (CLAUDE_EFFORT_MODELS.includes(model)) body.output_config = { effort: "low" };
    if (stream) body.stream = true;
    return { path: "/v1/messages", headers: { "anthropic-version": "2023-06-01" }, body };
  }
  const body = { model, messages: [{ role: "system", content: system }, ...msgs] };
  if (p === "openai") body.max_completion_tokens = maxTokens * 4 * boost;
  else if (p === "deepseek") {
    const d = deepSeekModel(model); body.model = d.model; if (d.thinking) body.thinking = d.thinking;
    body.max_tokens = d.thinking?.type === "disabled" ? capped(maxTokens, boost) : Math.max(4000, maxTokens * 4) * boost;
  } else body.max_tokens = p === "qwen" ? capped(maxTokens, boost) : maxTokens * boost;
  if (json && p !== "custom") body.response_format = { type: "json_object" };
  if (stream) { body.stream = true; if (p !== "custom") body.stream_options = { include_usage: true }; }
  return { path: "/chat/completions", headers: {}, body };
}

// 加倍后不超过 OUTPUT_CAP；原来的额度已经超过上限时保持原样（那是调用方自己定的，不在这里改小）
const capped = (mt, boost) => (boost > 1 ? Math.max(mt, Math.min(mt * boost, OUTPUT_CAP)) : mt);

// 结束原因统一成 "truncated" / "refusal" / ""（流式时调用方从事件里读到原始值后也用它换算）
function stopKind(p, raw) {
  const s = String(raw || "");
  if (s === "max_tokens" || s === "length" || s === "model_context_window_exceeded") return "truncated";
  if (s === "refusal" || s === "content_filter") return "refusal";
  return "";
}

// 非流式响应 → { text, stop, usage: { in, out } }
function aiResult(p, j) {
  j = j || {};
  const u = j.usage || {};
  const usage = { in: u.input_tokens ?? u.prompt_tokens ?? 0, out: u.output_tokens ?? u.completion_tokens ?? 0 };
  if (p === "claude") return { text: (j.content || []).filter(b => b?.type === "text").map(b => b.text).join(""), stop: stopKind(p, j.stop_reason), usage };
  const c = j.choices?.[0] || {};
  return { text: typeof c.message?.content === "string" ? c.message.content : "", stop: stopKind(p, c.finish_reason), usage };
}

// 统一的错误：kind = truncated / refusal / empty。有正文且没被截断、没被拒绝时返回 null
function aiStopError(r) {
  const kind = r.stop === "refusal" ? "refusal" : r.stop === "truncated" ? "truncated" : !r.text ? "empty" : "";
  return kind ? Object.assign(new Error(AI_MESSAGES[kind]), { kind }) : null;
}
// ---- 复制结束 ----
// ---- 以下一节由构建脚本从 wordgo/core.js 原样复制 ----
// ---------- 词性缩写：词库（ECDICT）里的 a. / ad. 等改成通用写法，全 App 统一 ----------
// （从这里到「词根词源指令结束」由 tools/build-word-notes.mjs 原样复制进云端函数 word-notes，两边用同一份）
const POS_MAP = { a: "adj", ad: "adv", interj: "int", vbl: "v", na: "n" };
const POS_HEAD = /^((?:[a-z]+\.(?:\s+|$))+)/; // 词性后面必须有空格（释义里的 a.m. 之类不算）
function normPos(mean) {
  return String(mean || "").split("\n").map(l => l.replace(POS_HEAD, h => h.replace(/([a-z]+)\./g, (m, t) => (POS_MAP[t] || t) + "."))).join("\n");
}
// 词根与词源（wgn）的 AI 指令：App 自己生成和云端函数 word-notes 生成全站共用的那份，用的是同一段文字（#146）
// items：[{ w: 词, mean: 词库释义（已经 normPos）}]；langName / learner：输出语言的英文全称、简称（shared/i18n.js 的 langName，现在是 Simplified Chinese、Chinese）
const noteSys = (learner = "Chinese") => `You write concise vocabulary notes for ${learner} learners of English. Reply with JSON only.`;
const noteMean = mean => String(mean || "").replace(/\.{3,}/g, "…").split("\n")[0];
const notesMaxTokens = n => 300 + 200 * n;
function notesPrompt(items, langName = "Simplified Chinese") {
  return `For each English word below, write in ${langName}:
- "root": breakdown into prefix / root / suffix with the meaning of each part, e.g. "in-（不）+ cred（相信）+ -ible（能…的）"; if it cannot be broken down, write how the word was formed instead, e.g. "拟声词", "外来词（法语）", "复合词 boom + town", "缩写词", "源自人名" — never leave it empty;
- "ety": its etymology — origin language and how the meaning developed (at most 60 characters).
Do not invent etymology; if it is unknown, use "".
Return {"items":[{"word":"...","root":"...","ety":"..."}]}

Words:
${items.map((it, i) => `${i + 1}. ${it.w}${it.mean ? ` — ${it.mean}` : ""}`).join("\n")}`;
}
// AI 返回的词根词源：按词取出，每项去空白、限 200 个字符。norm：词的归一写法（和 App 的 normWord 相同）
function parseNotes(j, norm) {
  const got = new Map(), str = v => (typeof v === "string" ? Array.from(v.trim()).slice(0, 200).join("") : ""); // 按字符截（不切开 emoji、生僻字）；和表上「200 字」的限制同一种数法
  for (const it of Array.isArray(j?.items) ? j.items : []) if (it && typeof it.word === "string") got.set(norm(it.word), { root: str(it.root), ety: str(it.ety) });
  return got;
}
// ---------- 词根词源指令结束 ----------
// ---- 复制结束 ----
// ---- 以下一节由构建脚本从 shared/i18n.js 原样复制 ----
// 语言底层（#144 界面文字、#145 AI 内容语言）。现在只有简体中文：界面和生成的内容都和以前一样，没有语言设置。
// 以后加语言时只加文字表、在这里加语言名，调用的地方不用改。
//
// 界面语言：各 App 的界面文字放在自己的文字表里（<App>/strings.zh.js；shared/ 用的放 shared/strings.zh.js），
//   makeT(文字表) 得到取字函数 t(键, 参数)。带数字、名字的句子在表里写 {名字}，取字时用参数替换。
// 内容语言：AI 生成、存进云端的内容（例句译文、释义、词根词源、讲解等）用的语言，记录里用 hl 字段记下（BCP 47 写法，如 zh-CN）。
//   旧记录没有 hl，一律按简体中文处理。

const UI_LANG = "zh-CN"; // 默认界面语言
const DEFAULT_CONTENT_LANG = "zh-CN";

// 界面语言（#144，创始人定：只在 Demo 版能切换，正式版固定简体中文）。选项用各语言自己的名字，不随界面语言变
const UI_LANGS = [["zh-CN", "中文"], ["en", "English"], ["ja", "日本語"], ["ko", "한국어"]];
const UI_LANG_KEY = "ui_lang"; // 设备级设置（不跟账号走）；Demo 版的 localStorage 自带 demo: 前缀，碰不到正式版
const uiLangSwitchable = () => !!globalThis.window?.__DEMO_ENV__;
function uiLang() {
  if (!uiLangSwitchable()) return UI_LANG;
  try { const v = localStorage.getItem(UI_LANG_KEY); return UI_LANGS.some(([k]) => k === v) ? v : UI_LANG; } catch { return UI_LANG; }
}
// 换界面语言：存下来、重新载入页面（文字表在载入时选定）
function setUiLang(v) {
  if (!uiLangSwitchable() || !UI_LANGS.some(([k]) => k === v) || v === uiLang()) return;
  try { localStorage.setItem(UI_LANG_KEY, v); } catch { return; }
  location.reload();
}
// 某个界面语言的译文表文件名（和 strings.zh.js 放同一目录）；简体中文用 strings.zh.js 本身
const tableFile = l => ({ en: "strings.en.js", ja: "strings.ja.js", ko: "strings.ko.js" })[l] || null;

// 内容语言。现在固定简体中文，不提供设置；以后从设置取值
const contentLang = () => DEFAULT_CONTENT_LANG;

// 写进 AI 指令里的语言名。en：英文全称；enShort：英文简称；zh：中文全称；zhShort：中文简称
const NAMES = {
  "zh-CN": { en: "Simplified Chinese", enShort: "Chinese", zh: "简体中文", zhShort: "中文" },
};
const langName = (hl, form = "en") => (NAMES[hl] || NAMES[DEFAULT_CONTENT_LANG])[form];

// 一条记录（或其中一句）的内容语言：没有语言标记的旧记录按简体中文
const hlOf = rec => (rec && typeof rec.hl === "string" && rec.hl) || DEFAULT_CONTENT_LANG;

// 取字函数：t("键") 返回文字；t("键", { n: 3 }) 把文字里的 {n} 换成 3（只换参数里有的名字，其余原样保留）。
// 表里没有这个键时返回键本身并在控制台提示，方便发现漏加的文字。
// 单复数（中文表用不到，译文表按需用）：值写成 { one: "{n} word", other: "{n} words" }，按 _n 指定的参数选（不写 _n 时用第一个数字参数），
// 分类名照 Intl.PluralRules（zero / one / two / few / many / other），缺的用 other
function makeT(table, lang = UI_LANG) {
  let rules = null;
  return (key, params) => {
    let s = table[key];
    if (s == null) { console.warn("i18n: missing key " + key); return key; }
    if (typeof s === "object") {
      // 数字参数也可能是已经排好版的字符串（"1,234"），去掉千分位再当数字
      const p = params || {}, num = v => (typeof v === "number" ? v : Number(String(v ?? "").replace(/[,\s\u00a0]/g, "")));
      const name = s._n || Object.keys(p).find(k => Number.isFinite(num(p[k])));
      rules ||= new Intl.PluralRules(lang);
      s = s[rules.select(num(p[name]) || 0)] ?? s.other;
    }
    return params ? s.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : m)) : s;
  };
}

// 页面上写死在 HTML 里的文字（index.html 的底部标签等）：元素带 data-i18n="键" 时换成表里的文字；
// data-i18n-attr="属性:键;属性:键" 换属性（如 aria-label）。HTML 里原有的中文留作加载前的显示，和表里的一致
function applyI18n(t, root = document) {
  for (const el of root.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll("[data-i18n-attr]")) for (const pair of el.dataset.i18nAttr.split(";")) {
    const i = pair.indexOf(":"); if (i > 0) el.setAttribute(pair.slice(0, i).trim(), t(pair.slice(i + 1).trim()));
  }
  document.documentElement.lang = uiLang();
}
// ---- 复制结束 ----
const PROVIDER_BASE = {
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
};
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const LANGS = ["en", "ja", "ko"];
const HLS = ["zh-CN"]; // 收的内容语言（#145）；指令里的语言名用 shared/i18n.js 的 langName，和 App 同一份
const LIMITS = {
  words: 4,                 // 一次最多几个词（和 App 一批的词数相同）
  wordLen: 64,
  body: 10_000,
  timeout: 60_000,          // 一次 AI 请求的超时
  inflight: 4,
  ipPerMin: 120,
  userPerMin: 60,
  dictTTL: 3600_000,        // 词库在内存里缓存 1 小时
};
const normWord = raw => String(raw ?? "").normalize("NFC").trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, " "); // 和 App 的 normWord 相同
function parseJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  return null;
}
// 词库文件 → Map(词 → 指令里用的释义)。格式不对就抛错（按「取不到词库」处理，不当作「词不在词库」）
function dictFromJSON(j) {
  if (!j || !Array.isArray(j.rows) || !j.rows.length) throw new Error("词库格式错误");
  const m = new Map();
  for (const r of j.rows) if (Array.isArray(r) && typeof r[0] === "string") m.set(r[0], noteMean(normPos(r[2])));
  if (!m.size) throw new Error("词库格式错误");
  return m;
}
const scrub = (text, key) => { let s = String(text ?? ""); if (key) s = s.split(key).join("（已隐藏）"); return s.replace(/Bearer\s+\S+/gi, "Bearer （已隐藏）"); };
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// deps：getUser(token)、rpc(fn, args)、fetch、dictBase（词库所在网址，写死在部署配置里，绝不从请求里取）、
//       known（{服务商: {models:[型号…], json}}，构建时从 shared/ai.js 的 PROVIDERS 生成）、allowedOrigins、quickTokenCheck、log、now
function createHandler(deps) {
  const allowed = (deps.allowedOrigins || []).filter(Boolean);
  const log = deps.log || (() => {});
  const now = deps.now || (() => Date.now());
  const L = { ...LIMITS, ...(deps.limits || {}) };
  const known = deps.known || {};
  const cors = req => {
    const origin = req.headers.get("origin") || "";
    const ok = !allowed.length || allowed.includes(origin);
    return { ok, headers: { "access-control-allow-origin": ok ? origin || "*" : "null", "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": req.headers.get("access-control-request-headers") || "authorization, apikey, content-type, x-client-info",
      "access-control-max-age": "600", vary: "origin", "x-content-type-options": "nosniff" } };
  };
  const json = (c, status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...c.headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  const fail = (c, status, code, message, extra = {}) => json(c, status, { error: { code, message, ...extra } });
  const one = d => (Array.isArray(d) ? d[0] : d);
  async function hit(key, limit) {
    const { data, error } = await deps.rpc("ai_rate_hit", { p_key: key, p_limit: limit, p_window_s: 60 });
    if (error) { log("rate limit failed", scrub(error.message)); return null; }
    return data === true || one(data) === true || one(data)?.ai_rate_hit === true;
  }

  // 词库：每种语言一份，内存缓存 1 小时；同时到的请求共用一次下载；下载失败不缓存（下次再试）
  const dicts = new Map();
  function dictOf(lang) {
    const d = dicts.get(lang);
    if (d && (d.promise || now() - d.at < L.dictTTL)) return d.promise || Promise.resolve(d.map);
    const promise = (async () => {
      const base = String(deps.dictBase || "");
      if (!/^https:\/\//.test(base)) throw new Error("没有配置词库地址");
      const res = await deps.fetch(base.replace(/\/*$/, "/") + lang + ".json", { redirect: "manual" });
      if (!res.ok) throw new Error("词库下载失败（" + res.status + "）");
      return dictFromJSON(await res.json());
    })();
    dicts.set(lang, { promise });
    return promise.then(map => { dicts.set(lang, { map, at: now() }); return map; }, e => { dicts.delete(lang); throw e; });
  }

  // 用这位用户的密钥请一次 AI（被截断时额度加倍重试一次，和 App 一样）；计次只在这里，失败退还
  async function generate(user, provider, model, items, hl) {
    const { data: u, error: uErr } = await deps.rpc("ai_usage_begin", { p_user: user.id, p_max_inflight: L.inflight });
    if (uErr) { log("usage failed", scrub(uErr.message)); throw Object.assign(new Error("服务器错误"), { http: 500, code: "server" }); }
    const ur = one(u);
    if (!ur?.ok) {
      const why = ur?.reason || "daily";
      const msg = why === "busy" ? "同时进行的请求过多，请稍后再试" : why === "hourly" ? `已达到每小时请求上限（${ur?.hourly_requests ?? 0} 次）` : why === "tokens" ? `已达到每日 token 上限（${ur?.daily_tokens ?? 0}）` : `已达到每日请求上限（${ur?.daily_requests ?? 0} 次）`;
      throw Object.assign(new Error(msg), { http: 429, code: "limit", reason: why });
    }
    let ended = false, tokens = 0, key = "";
    const end = ok => { if (ended) return; ended = true;
      const args = { p_user: user.id, p_res: ur.res || null, p_ok: ok, p_tokens: tokens };
      const call = () => deps.rpc("ai_usage_end", args).then(x => { if (x?.error) throw x.error; });
      return call().catch(() => call()).catch(e => log("usage end failed", scrub(e?.message || e, key)));
    };
    try {
      const { data: keyRows, error: keyErr } = await deps.rpc("ai_key_get", { p_user: user.id, p_provider: provider });
      if (keyErr) { log("key lookup failed", scrub(keyErr.message)); throw Object.assign(new Error("服务器错误"), { http: 500, code: "server" }); }
      key = one(keyRows)?.key || "";
      if (!key) throw Object.assign(new Error("未设置 API 密钥"), { http: 400, code: "no_key" });
      const user_ = notesPrompt(items, langName(hl));
      const ask = async boost => {
        const q = aiRequest(provider, { model, system: noteSys(langName(hl, "enShort")), user: user_, maxTokens: notesMaxTokens(items.length), json: !!known[provider]?.json, boost });
        const headers = { "content-type": "application/json", ...q.headers };
        if (provider === "claude") headers["x-api-key"] = key; else headers.authorization = "Bearer " + key;
        const url = provider === "claude" ? ANTHROPIC : PROVIDER_BASE[provider] + q.path;
        const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), L.timeout);
        let res, text = "";
        try { res = await deps.fetch(url, { method: "POST", headers, body: JSON.stringify(q.body), signal: ac.signal, redirect: "manual" }); text = await res.text(); }
        catch (e) { throw Object.assign(new Error(ac.signal.aborted ? "AI 服务响应超时" : "无法连接 AI 服务"), { http: 502, code: "upstream" }); }
        finally { clearTimeout(timer); }
        if (!res.ok) {
          let m = text; try { const j = JSON.parse(text); m = j.error?.message || j.message || text; } catch {}
          log("upstream error", res.status, scrub(String(m).slice(0, 300), key));
          throw Object.assign(new Error(res.status === 401 || res.status === 403 ? `API 密钥无效或没有权限（${res.status}）` : res.status === 429 ? "AI 服务请求过于频繁（429）" : res.status >= 500 ? `AI 服务暂时不可用（${res.status}）` : `AI 服务拒绝了请求（${res.status}）`), { http: 502, code: "upstream", status: res.status });
        }
        let j; try { j = JSON.parse(text); } catch { throw Object.assign(new Error("AI 返回格式错误"), { http: 502, code: "upstream" }); }
        const r = aiResult(provider, j); tokens += (r.usage.in || 0) + (r.usage.out || 0);
        return r;
      };
      let r = await ask(1);
      if (r.stop === "truncated") r = await ask(2);
      const se = aiStopError(r); if (se) throw Object.assign(se, { http: 502, code: "upstream" });
      const parsed = parseJSON(r.text);
      if (parsed == null) throw Object.assign(new Error("AI 返回格式错误"), { http: 502, code: "upstream" });
      await end(true);
      return parseNotes(parsed, normWord);
    } catch (e) { await end(false); throw e; }
  }

  return async function handle(req) {
    const c = cors(req);
    if (req.method === "OPTIONS") return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    if (!c.ok) return fail(c, 403, "origin", "不允许的来源");
    if (req.method !== "POST") return fail(c, 404, "not_found", "不支持的请求");

    const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
    const ipOk = await hit("ip:" + (await sha256Hex("word-notes:" + ip)).slice(0, 32), L.ipPerMin);
    if (ipOk === null) return fail(c, 503, "server", "服务暂不可用");
    if (!ipOk) return fail(c, 429, "rate", "请求过于频繁，请稍后再试");

    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (deps.quickTokenCheck && !deps.quickTokenCheck(token, Math.floor(now() / 1000))) return fail(c, 401, "auth", "请先登录");
    let user = null;
    try { user = token ? await deps.getUser(token) : null; } catch (e) { log("auth error", scrub(e?.message || e)); }
    if (!user?.id || user.is_anonymous) return fail(c, 401, "auth", "请先登录");
    const uOk = await hit("u:" + user.id + ":notes", L.userPerMin);
    if (uOk === null) return fail(c, 503, "server", "服务暂不可用");
    if (!uOk) return fail(c, 429, "rate", "请求过于频繁，请稍后再试");

    let body;
    try { const t = await req.text(); if (t.length > L.body) return fail(c, 413, "too_large", "请求内容过长"); body = JSON.parse(t); } catch { return fail(c, 400, "bad_json", "请求格式错误"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail(c, 400, "bad_json", "请求格式错误");
    const lang = body.lang, hl = body.hl;
    if (!LANGS.includes(lang)) return fail(c, 400, "bad_request", "语言无效");
    if (!HLS.includes(hl)) return fail(c, 400, "bad_request", "内容语言无效");
    if (!Array.isArray(body.words) || !body.words.length || body.words.length > L.words || !body.words.every(w => typeof w === "string")) return fail(c, 400, "bad_request", "请求格式错误");
    const words = [...new Set(body.words.map(w => w.normalize("NFC").trim()))];
    if (words.some(w => !w || w.length > L.wordLen)) return fail(c, 400, "bad_request", "请求格式错误");

    try {
      const { data: rows, error } = await deps.rpc("word_notes_get", { p_lang: lang, p_hl: hl, p_words: words });
      if (error) { log("notes lookup failed", scrub(error.message)); return fail(c, 503, "server", "服务暂不可用"); }
      const items = [], have = new Set();
      for (const r of rows || []) { items.push({ word: r.word, root: r.root, ety: r.ety, model: r.model }); have.add(r.word); }
      const missing = words.filter(w => !have.has(w));
      if (!missing.length) return json(c, 200, { items, personal: [], failed: [] });
      // 只收设置里列出的服务商和型号；「其他（OpenAI 兼容接口）」不进共用表
      const provider = String(body.provider || ""), model = String(body.model || "");
      if (provider === "custom" || !known[provider]?.models?.includes(model) || (provider !== "claude" && !PROVIDER_BASE[provider])) return json(c, 200, { items, personal: missing, failed: [] });
      let dict;
      try { dict = await dictOf(lang); } catch (e) { log("dict failed", lang, String(e?.message || e)); return fail(c, 503, "dict", "词库暂时取不到，请稍后再试"); }
      const inDict = missing.filter(w => dict.has(w)), personal = missing.filter(w => !dict.has(w));
      if (!inDict.length) return json(c, 200, { items, personal, failed: [] });
      const got = await generate(user, provider, model, inDict.map(w => ({ w, mean: dict.get(w) })), hl);
      const failed = [];
      for (const w of inDict) {
        const n = got.get(normWord(w));
        if (!n) { failed.push({ word: w, msg: "AI 未返回内容" }); continue; }
        const { data: saved, error: putErr } = await deps.rpc("word_notes_put", { p_lang: lang, p_word: w, p_hl: hl, p_root: n.root, p_ety: n.ety, p_model: model.slice(0, 100) });
        const s = one(saved);
        if (putErr || !s) { log("notes save failed", scrub(putErr?.message || "no row")); items.push({ word: w, root: n.root, ety: n.ety, model }); continue; } // 存不进去：这次照样返回，下次有人打开再存
        items.push({ word: s.word, root: s.root, ety: s.ety, model: s.model });
      }
      return json(c, 200, { items, personal, failed });
    } catch (e) {
      if (e?.http) return fail(c, e.http, e.code || "server", e.message, e.reason ? { reason: e.reason } : {});
      log("failed", scrub(e?.message || e));
      return fail(c, 500, "server", "服务器错误");
    }
  };
}

// ---- 以下一节由构建脚本从 supabase/functions/ai-proxy/handler.js 原样复制 ----
// 登录凭证的快速检查（不代替服务器核对，只为少调用一次登录服务）：必须像 JWT，角色是 authenticated，没过期
function quickTokenCheck(token, nowSec) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) return false;
  try {
    const b = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b + "=".repeat((4 - b.length % 4) % 4));
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, ch => ch.charCodeAt(0))));
    if (c.role !== "authenticated") return false;
    if (Number.isFinite(c.exp) && c.exp < nowSec) return false;
    return true;
  } catch { return false; }
}
// ---- 复制结束 ----

const KNOWN = {"openai":{"models":["gpt-6-luna","gpt-6.2-sol","gpt-6.2-astra","gpt-5.4-mini"],"json":true},"claude":{"models":["claude-haiku-5-5","claude-sonnet-5-5","claude-opus-5-5"],"json":false},"deepseek":{"models":["deepseek-chat","deepseek-reasoner","deepseek-flash","deepseek-v4-pro"],"json":true},"qwen":{"models":["qwen-plus","qwen-max","qwen-turbo"],"json":true}}; // 由构建脚本从 shared/ai.js 的 PROVIDERS 生成
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(Deno.env.get("SUPABASE_URL"), secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  quickTokenCheck,
  known: KNOWN,
  dictBase: Deno.env.get("WORDGO_DATA_URL") || "https://kureshiromio-sketch.github.io/study-cards/wordgo/data/",
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[word-notes]", ...a),
});
Deno.serve(req => handle(req));

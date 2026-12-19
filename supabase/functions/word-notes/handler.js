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
//
// 英语例句全站共用（迁移 006，创始人 2026-12-18 定）：同一个函数，请求里 kind 区分（不写 kind 就是词源）：
//   kind "sents" { lang:"en", hl, provider, model, words:[{ w, n }] } → 表里这个词不到 n 句（最多 8 句）时生成补上，
//     统一难度：其他词都在最常见的 2,000 个以内，每句最多 1 个生词（服务器逐句检查，不合格的不收）。返回 { items:[{word, sents}], personal, failed }
//   kind "zh"    { lang:"en", hl, provider, model, items:[{ word, ens:[句子…] }] } → 给表里还没有译文的这几句翻译并存回。返回 { items:[{word, sents}] }
import { aiRequest, aiResult, aiStopError } from "../../../shared/ai-call.js";
import * as C from "../../../wordgo/core.js";
import { langName } from "../../../shared/i18n.js";
export const PROVIDER_BASE = {
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
};
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
export const LANGS = ["en", "ja", "ko"];
export const HLS = ["zh-CN"]; // 收的内容语言（#145）；指令里的语言名用 shared/i18n.js 的 langName，和 App 同一份
export const SENT_LEVEL = 2000, SENT_EXTRA = 1, SENT_MAX = 8; // 共用例句的难度和每词上限（创始人 2026-12-18 定）
export const LIMITS = {
  words: 4,                 // 一次最多几个词（和 App 一批的词数相同）
  wordLen: 64,
  body: 10_000,
  timeout: 60_000,          // 一次 AI 请求的超时
  inflight: 4,
  ipPerMin: 120,
  userPerMin: 60,
  dictTTL: 3600_000,        // 词库在内存里缓存 1 小时
  sentRounds: 2,            // 例句：不合格的多，最多再请一轮
  zhItems: 40,              // 译文：一次最多几句
};
export const normWord = raw => String(raw ?? "").normalize("NFC").trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, " "); // 和 App 的 normWord 相同
export function parseJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  return null;
}
// 词库文件 → { has, forms, get(词) → { mean（指令里用的释义）, rank } }。格式不对就抛错（按「取不到词库」处理，不当作「词不在词库」）
export function dictFromJSON(j) {
  if (!j || !Array.isArray(j.rows) || !j.rows.length) throw new Error("词库格式错误");
  const lex = C.lexFromRows(j.rows);
  if (!lex.size) throw new Error("词库格式错误");
  const meanOf = new Map();
  return { ...lex, mean: w => { if (!meanOf.has(w)) meanOf.set(w, C.noteMean(C.normPos(lex.get(w)?.mean))); return meanOf.get(w); } };
}
const cut300 = x => Array.from(String(x).trim()).slice(0, 300).join(""); // 按字符截，不切开四字节字符
const scrub = (text, key) => { let s = String(text ?? ""); if (key) s = s.split(key).join("（已隐藏）"); return s.replace(/Bearer\s+\S+/gi, "Bearer （已隐藏）"); };
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// deps：getUser(token)、rpc(fn, args)、fetch、dictBase（词库所在网址，写死在部署配置里，绝不从请求里取）、
//       known（{服务商: {models:[型号…], json}}，构建时从 shared/ai.js 的 PROVIDERS 生成）、allowedOrigins、quickTokenCheck、log、now
export function createHandler(deps) {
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

  // 用这位用户的密钥请一次 AI（被截断时额度加倍重试一次，和 App 一样），返回解析好的 JSON；计次只在这里，失败退还
  async function askAI(user, provider, model, { system, prompt, maxTokens }) {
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
      const ask = async boost => {
        const q = aiRequest(provider, { model, system, user: prompt, maxTokens, json: !!known[provider]?.json, boost });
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
      return parsed;
    } catch (e) { await end(false); throw e; }
  }
  const generateNotes = (user, provider, model, items, hl) => askAI(user, provider, model, { system: C.noteSys(langName(hl, "enShort")), prompt: C.notesPrompt(items, langName(hl)), maxTokens: C.notesMaxTokens(items.length) }).then(j => C.parseNotes(j, normWord));

  // ---------- 词根词源 ----------
  async function doNotes(c, user, body, lang, hl, provider, model) {
    if (!Array.isArray(body.words) || !body.words.length || body.words.length > L.words || !body.words.every(w => typeof w === "string")) return fail(c, 400, "bad_request", "请求格式错误");
    const words = [...new Set(body.words.map(w => w.normalize("NFC").trim()))];
    if (words.some(w => !w || w.length > L.wordLen)) return fail(c, 400, "bad_request", "请求格式错误");
    const { data: rows, error } = await deps.rpc("word_notes_get", { p_lang: lang, p_hl: hl, p_words: words });
    if (error) { log("notes lookup failed", scrub(error.message)); return fail(c, 503, "server", "服务暂不可用"); }
    const items = [], have = new Set();
    for (const r of rows || []) { items.push({ word: r.word, root: r.root, ety: r.ety, sum: r.sum || "", model: r.model }); have.add(r.word); }
    const missing = words.filter(w => !have.has(w));
    if (!missing.length) return json(c, 200, { items, personal: [], failed: [] });
    if (!shareable(provider, model)) return json(c, 200, { items, personal: missing, failed: [] });
    const dict = await dictOrFail(c, lang); if (dict instanceof Response) return dict;
    const inDict = missing.filter(w => dict.has(w)), personal = missing.filter(w => !dict.has(w));
    if (!inDict.length) return json(c, 200, { items, personal, failed: [] });
    const got = await generateNotes(user, provider, model, inDict.map(w => ({ w, mean: dict.mean(w) })), hl);
    const failed = [];
    for (const w of inDict) {
      const n = got.get(normWord(w));
      if (!n) { failed.push({ word: w, msg: "AI 未返回内容" }); continue; }
      const { data: saved, error: putErr } = await deps.rpc("word_notes_put", { p_lang: lang, p_word: w, p_hl: hl, p_root: n.root, p_ety: n.ety, p_model: model.slice(0, 100), p_sum: n.sum });
      const s = one(saved);
      if (putErr || !s) { log("notes save failed", scrub(putErr?.message || "no row")); items.push({ word: w, root: n.root, ety: n.ety, sum: n.sum, model }); continue; } // 存不进去：这次照样返回，下次有人打开再存
      items.push({ word: s.word, root: s.root, ety: s.ety, sum: s.sum || "", model: s.model });
    }
    return json(c, 200, { items, personal, failed });
  }

  // ---------- 英语例句 ----------
  async function doSents(c, user, body, lang, hl, provider, model) {
    if (lang !== "en") return fail(c, 400, "bad_request", "语言无效");
    const list = Array.isArray(body.words) ? body.words : null;
    if (!list || !list.length || list.length > L.words || !list.every(x => x && typeof x.w === "string" && Number.isInteger(x.n) && x.n >= 1 && x.n <= 4)) return fail(c, 400, "bad_request", "请求格式错误");
    const want = new Map();
    for (const x of list) { const w = x.w.normalize("NFC").trim(); if (!w || w.length > L.wordLen) return fail(c, 400, "bad_request", "请求格式错误"); want.set(w, Math.max(want.get(w) || 0, x.n)); }
    const words = [...want.keys()];
    const { data: rows, error } = await deps.rpc("word_sents_get", { p_lang: lang, p_hl: hl, p_words: words });
    if (error) { log("sents lookup failed", scrub(error.message)); return fail(c, 503, "server", "服务暂不可用"); }
    const cur = new Map(words.map(w => [w, []]));
    for (const r of rows || []) cur.set(r.word, Array.isArray(r.sents) ? r.sents : []);
    const added = new Map(words.map(w => [w, 0])); // 这次已经补进去几句：补够 n 句就不再要（第二轮只补第一轮不够的）
    const room = w => Math.max(0, Math.min(want.get(w) - added.get(w), SENT_MAX - cur.get(w).length));
    if (!words.some(w => room(w) > 0)) return json(c, 200, { items: words.map(w => ({ word: w, sents: cur.get(w) })), personal: [], failed: [] });
    if (!shareable(provider, model)) return json(c, 200, { items: words.map(w => ({ word: w, sents: cur.get(w) })), personal: words.filter(w => room(w) > 0), failed: [] });
    const dict = await dictOrFail(c, lang); if (dict instanceof Response) return dict;
    const personal = words.filter(w => room(w) > 0 && !dict.has(w));
    const knownOk = w => (dict.get(w)?.rank ?? 1e6) <= SENT_LEVEL;
    const avoid = new Map(words.map(w => [w, new Set()]));
    const failed = new Map();
    for (let round = 0; round < L.sentRounds; round++) {
      const todo = words.filter(w => dict.has(w) && room(w) > 0);
      if (!todo.length) break;
      const prompt = C.sentPromptEn(todo.map(w => ({ w, mean: dict.mean(w), n: room(w) + 1, avoid: [...avoid.get(w)].slice(0, 15), old: cur.get(w).map(s => s.en).slice(-8) })), { known: SENT_LEVEL, level: SENT_LEVEL, lang: langName(hl, "enShort") });
      let j;
      try { j = await askAI(user, provider, model, { system: C.SENT_SYS_EN(langName(hl, "enShort")), prompt, maxTokens: 400 + 90 * todo.reduce((a, w) => a + room(w) + 1, 0) }); }
      catch (e) { if (round === 0) throw e; log("sents round failed", scrub(e?.message || e)); break; } // 第二轮失败：第一轮存下的照样返回
      const got = new Map();
      for (const it of Array.isArray(j?.items) ? j.items : []) if (it && typeof it.word === "string") got.set(normWord(it.word), Array.isArray(it.s) ? it.s : []);
      for (const w of todo) {
        const ss = got.get(normWord(w)) || [];
        if (!ss.length) { failed.set(w, "AI 未返回内容"); continue; }
        const add = [], seen = new Set(cur.get(w).map(s => String(s.en).toLowerCase()));
        for (const s of ss) {
          if (!s || typeof s.en !== "string") continue;
          const en = cut300(s.en); if (!en || seen.has(en.toLowerCase())) continue;
          const chk = C.checkSentence(en, w, dict, knownOk);
          if (!chk.hit) continue;
          if (chk.extra > SENT_EXTRA) { chk.unknown.forEach(x => avoid.get(w).add(x)); chk.names.forEach(x => avoid.get(w).add(x)); continue; }
          seen.add(en.toLowerCase());
          add.push({ en, m: typeof s.m === "string" ? s.m.trim().slice(0, 20) : "", p: typeof s.p === "string" ? C.posGroup(s.p.trim()).slice(0, 6) : "", hl, v: C.VALIDATOR_VERSION, src: model.slice(0, 100) });
        }
        if (!add.length) continue;
        failed.delete(w);
        const { data: saved, error: putErr } = await deps.rpc("word_sents_add", { p_lang: lang, p_word: w, p_hl: hl, p_sents: add.slice(0, room(w)), p_max: SENT_MAX });
        const r = one(saved);
        if (putErr || !r) { log("sents save failed", scrub(putErr?.message || "no row")); continue; }
        const before = cur.get(w).length;
        cur.set(w, Array.isArray(r.sents) ? r.sents : cur.get(w));
        added.set(w, added.get(w) + Math.max(0, cur.get(w).length - before));
      }
    }
    return json(c, 200, { items: words.map(w => ({ word: w, sents: cur.get(w) })), personal, failed: [...failed].filter(([w]) => !cur.get(w).length).map(([word, msg]) => ({ word, msg })) });
  }

  // ---------- 例句译文 ----------
  async function doZh(c, user, body, lang, hl, provider, model) {
    if (lang !== "en") return fail(c, 400, "bad_request", "语言无效");
    const list = Array.isArray(body.items) ? body.items : null;
    if (!list || !list.length || list.length > 10 || !list.every(x => x && typeof x.word === "string" && Array.isArray(x.ens) && x.ens.length <= SENT_MAX && x.ens.every(e => typeof e === "string"))) return fail(c, 400, "bad_request", "请求格式错误");
    const words = [...new Set(list.map(x => x.word.normalize("NFC").trim()))].slice(0, 8);
    if (words.some(w => !w || w.length > L.wordLen)) return fail(c, 400, "bad_request", "请求格式错误");
    const { data: rows, error } = await deps.rpc("word_sents_get", { p_lang: lang, p_hl: hl, p_words: words });
    if (error) { log("sents lookup failed", scrub(error.message)); return fail(c, 503, "server", "服务暂不可用"); }
    const byWord = new Map((rows || []).map(r => [r.word, Array.isArray(r.sents) ? r.sents : []]));
    const asked = new Map(); for (const x of list) { const w = x.word.normalize("NFC").trim(); asked.set(w, new Set([...(asked.get(w) || []), ...x.ens])); }
    // 只翻译表里真有、还没有译文的句子（App 不能带自己的文字进来）
    const todo = [];
    for (const [w, ss] of byWord) for (const s of ss) if (asked.get(w)?.has(s.en) && !s.zh && todo.length < L.zhItems) todo.push({ w, en: s.en });
    if (todo.length) {
      if (!shareable(provider, model)) return json(c, 200, { items: [...byWord].map(([word, sents]) => ({ word, sents })), personal: true });
      const j = await askAI(user, provider, model, { system: C.TR_SYS(langName(hl)), prompt: C.trPrompt(todo.map(x => x.en)), maxTokens: 200 + 80 * todo.length });
      // 译文按位置对应：条数和请求的不一样时整批不写（防止错位的译文留在共用表里）
      const t = Array.isArray(j?.t) && j.t.length === todo.length ? j.t : [];
      const per = new Map();
      todo.forEach((x, i) => { const z = typeof t[i] === "string" ? cut300(t[i]) : ""; if (z) { if (!per.has(x.w)) per.set(x.w, []); per.get(x.w).push({ en: x.en, zh: z }); } });
      for (const [w, items] of per) {
        const { data: saved, error: e2 } = await deps.rpc("word_sents_zh", { p_lang: lang, p_word: w, p_hl: hl, p_items: items });
        const r = one(saved);
        if (e2 || !r) { log("zh save failed", scrub(e2?.message || "no row")); byWord.set(w, byWord.get(w).map(s => { const z = items.find(i => i.en === s.en); return z && !s.zh ? { ...s, zh: z.zh } : s; })); continue; }
        byWord.set(w, r.sents);
      }
    }
    return json(c, 200, { items: [...byWord].map(([word, sents]) => ({ word, sents })) });
  }

  // 只收设置里列出的服务商和型号；「其他（OpenAI 兼容接口）」不进共用表
  const shareable = (provider, model) => provider !== "custom" && !!known[provider]?.models?.includes(model) && (provider === "claude" || !!PROVIDER_BASE[provider]);
  async function dictOrFail(c, lang) {
    try { return await dictOf(lang); } catch (e) { log("dict failed", lang, String(e?.message || e)); return fail(c, 503, "dict", "词库暂时取不到，请稍后再试"); }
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
    const provider = String(body.provider || ""), model = String(body.model || "");
    const kind = body.kind == null ? "notes" : body.kind;
    try {
      let r;
      if (kind === "notes") r = await doNotes(c, user, body, lang, hl, provider, model);
      else if (kind === "sents") r = await doSents(c, user, body, lang, hl, provider, model);
      else if (kind === "zh") r = await doZh(c, user, body, lang, hl, provider, model);
      else return fail(c, 400, "bad_request", "请求格式错误");
      return r;
    } catch (e) {
      if (e?.http) return fail(c, e.http, e.code || "server", e.message, e.reason ? { reason: e.reason } : {});
      log("failed", scrub(e?.message || e));
      return fail(c, 500, "server", "服务器错误");
    }
  };
}

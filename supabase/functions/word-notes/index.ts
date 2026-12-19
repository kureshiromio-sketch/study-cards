// 由 tools/build-word-notes.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「word-notes」：单词go 词根与词源、英语例句全站共用（#146）。需要先执行迁移 005-word-notes.sql、006-word-sents.sql。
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
//
// 英语例句全站共用（迁移 006，创始人 2026-12-18 定）：同一个函数，请求里 kind 区分（不写 kind 就是词源）：
//   kind "sents" { lang:"en", hl, provider, model, words:[{ w, n }] } → 表里这个词不到 n 句（最多 8 句）时生成补上，
//     统一难度：其他词都在最常见的 2,000 个以内，每句最多 1 个生词（服务器逐句检查，不合格的不收）。返回 { items:[{word, sents}], personal, failed }
//   kind "zh"    { lang:"en", hl, provider, model, items:[{ word, ens:[句子…] }] } → 给表里还没有译文的这几句翻译并存回。返回 { items:[{word, sents}] }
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
const C = (() => {
// 单词go 的纯逻辑（不碰页面和数据库），浏览器和 node 测试共用：
// 切词、词形还原、例句校验、词汇量测验的出题和估计、间隔复习
const $t = k => k; // 云端函数不显示界面文字（构建脚本换掉了 ./t.js 的引入）
const VALIDATOR_VERSION = 2;

// ---------- 随机数（测验可用固定种子复现）----------
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function shuffle(a, rand = Math.random) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---------- 切词 ----------
// 英语句子切词：[{t: 原文, i: 起点, end: 终点, base: 去掉缩写后的词, cap: 首字母大写}]
function tokens(text) {
  const out = []; const re = /[A-Za-z]+(?:['’][A-Za-z]+)*/g; let m;
  while ((m = re.exec(text))) {
    const t = m[0]; let base = t;
    const low = t.toLowerCase().replace(/’/g, "'");
    if (/^(can't|cannot)$/.test(low)) base = "can"; else if (low === "won't") base = "will"; else if (low === "shan't") base = "shall";
    else if (low.endsWith("n't")) base = t.slice(0, -3);
    else base = t.replace(/['’](s|re|ve|ll|d|m)$/i, "");
    out.push({ t, i: m.index, end: m.index + t.length, base, cap: /^[A-Z]/.test(t) });
  }
  return out;
}

// 词形还原：返回按可信度排好的候选原形（第一个最可信）
// lex = { has(w), forms(w) → [原形…] }
function lemmaCandidates(tok, lex) {
  const t = tok.toLowerCase().replace(/’/g, "'");
  const out = [];
  const add = s => { if (s && s.length > 1 && !out.includes(s) && lex.has(s)) out.push(s); };
  add(t);                                          // 本身就是词库里的词（词库按词形统计词频）
  for (const l of lex.forms(t)) add(l);           // 词库里记录的变形（ran→run, apples→apple）
  if (t.endsWith("ies")) add(t.slice(0, -3) + "y");
  if (t.endsWith("ied")) add(t.slice(0, -3) + "y");
  if (t.endsWith("es")) add(t.slice(0, -2));
  if (t.endsWith("s") && !t.endsWith("ss")) add(t.slice(0, -1));
  if (t.endsWith("ed")) { if (/(.)\1ed$/.test(t)) add(t.slice(0, -3)); add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith("ing")) { if (/(.)\1ing$/.test(t)) add(t.slice(0, -4)); add(t.slice(0, -3)); add(t.slice(0, -3) + "e"); }
  if (t.endsWith("ly")) add(t.slice(0, -2));
  if (t.endsWith("er")) { add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith("est")) { add(t.slice(0, -3)); add(t.slice(0, -2)); }
  return out;
}
// 某个词形能不能是 target 的变形（命中判断用宽松规则：任一候选是 target 即可）
const formOf = (tok, target, lex) => tok.toLowerCase().replace(/’/g, "'") === target || lemmaCandidates(tok, lex).includes(target);

// 目标词（可以是短语、连字符词）在句子里的位置：同一个结果既用来判断「有没有用到」，也用来加粗
function targetSpans(text, target, lex, toks = tokens(text)) {
  const parts = target.toLowerCase().split(/[\s-]+/).filter(Boolean);
  const spans = [];
  for (let i = 0; i + parts.length <= toks.length; i++) {
    let ok = true;
    for (let j = 0; j < parts.length && ok; j++) {
      const k = toks[i + j];
      if (j > 0) { const gap = text.slice(toks[i + j - 1].end, k.i); if (!/^[\s-]{1,3}$/.test(gap)) { ok = false; break; } }
      // 短语最后一个词以外要求原样；单个词或最后一个词允许变形
      ok = j === parts.length - 1 || parts.length === 1 ? formOf(k.base, parts[j], lex) || k.t.toLowerCase() === parts[j] : k.t.toLowerCase() === parts[j] || formOf(k.base, parts[j], lex);
    }
    if (ok) { spans.push([toks[i].i, toks[i + parts.length - 1].end, i, i + parts.length]); i += parts.length - 1; }
  }
  return spans;
}

const NAME_OK = new Set("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december english chinese".split(" "));
// 例句校验：命中目标词？哪些词（原形）不在已掌握范围？
// known(l) 判断原形 l 算不算已掌握；返回 { hit, spans, unknown:[原形或原文], names:[专名] }
function checkSentence(text, target, lex, known) {
  const toks = tokens(text);
  const spans = targetSpans(text, target, lex, toks);
  const inTarget = new Set(); for (const [, , a, b] of spans) for (let i = a; i < b; i++) inTarget.add(i);
  const unknown = [], names = [];
  toks.forEach((k, idx) => {
    if (inTarget.has(idx)) return;
    const low = k.base.toLowerCase();
    if (low === "a" || k.t === "I") return;
    if (low.length === 1) { if (!unknown.includes(low)) unknown.push(low); return; }
    const cands = lemmaCandidates(k.base, lex);
    if (!cands.length) {
      // 词库里没有：大写的当专名，也算一个生词（专名不自动当作已掌握），星期月份除外
      if (NAME_OK.has(low)) return;
      if (k.cap) { if (!names.includes(k.t)) names.push(k.t); return; }
      if (!unknown.includes(low)) unknown.push(low); return;
    }
    const l = cands[0]; // 用最可信的那个原形判断，不是「任一候选认识就通过」
    if (!known(l) && !unknown.includes(l)) unknown.push(l);
  });
  return { hit: spans.length > 0, spans, unknown, names, extra: unknown.length + names.length };
}

// ---------- 词汇量测验 ----------
const BANDS = [[1, 500], [501, 1000], [1001, 2000], [2001, 3000], [3001, 4000], [4001, 5000], [5001, 6000], [6001, 8000], [8001, 10000], [10001, 12000], [12001, 15000], [15001, 20000], [20001, 25000], [25001, 30000]];
const TEST = { perBand: 4, extra: 4, extraBands: 4, fakes: 8, verifyP: 0.35 };
// pools[b] = 这一段可抽的词（同一个总体：词库里该词频段的普通词，排除缩写、感叹词、冠词、两个字母以下的词）
// 测验状态是纯数据（可以存进 localStorage 续做）
function newTest(pools, fakes, seed) {
  const rand = rng(seed);
  const fk = shuffle(fakes.slice(), rand).slice(0, TEST.fakes);
  const pos = new Set(); while (pos.size < fk.length) pos.add(2 + Math.floor(rand() * 40));
  return { seed, step: 0, band: 0, queue: [], used: [], ans: [], fakes: fk, fakePos: [...pos], stop: false, round2: false, sizes: pools.map(p => p.length) };
}
function draw(T, pools, b, n) {
  const rand = rng(T.seed * 31 + T.step * 7 + b);
  const used = new Set(T.used);
  const c = shuffle(pools[b].filter(w => !used.has(w)), rand).slice(0, n);
  T.used.push(...c); T.queue.push(...c.map(w => ({ w, band: b })));
}
function bandStats(T) {
  return BANDS.map((_, b) => { const a = T.ans.filter(x => x.band === b); return { n: a.length, k: a.filter(x => x.yes).length }; });
}
// 取下一题；null 表示测完了
function nextTestItem(T, pools) {
  T.step++;
  const fi = T.fakePos.indexOf(T.ans.length);
  if (fi >= 0 && T.fakes.length) { T.fakePos.splice(fi, 1); return { w: T.fakes.pop(), fake: true }; }
  if (!T.queue.length) {
    const st = bandStats(T);
    const last = T.band - 1;
    if (!T.round2 && last >= 1 && st[last].n >= TEST.perBand && st[last].k === 0 && st[last - 1].k === 0) T.stop = true;
    if (!T.round2 && !T.stop && T.band < BANDS.length) { draw(T, pools, T.band, TEST.perBand); T.band++; }
    else if (!T.round2) {
      T.round2 = true;
      // 第二轮：认识率区间太宽（结果不确定）的段再多测几个
      const wide = st.map((s, b) => ({ b, w: s.n ? betaInterval(s.k, s.n)[1] - betaInterval(s.k, s.n)[0] : 0 })).filter(x => x.w > 0.5).sort((x, y) => y.w - x.w).slice(0, TEST.extraBands);
      for (const x of wide) draw(T, pools, x.b, TEST.extra);
    }
  }
  if (T.queue.length) return T.queue.shift();
  if (T.fakes.length) return { w: T.fakes.pop(), fake: true }; // 假词保证都出完
  return null;
}
function answerTest(T, item, selfYes, verified) {
  // verified: true 抽查答对 / false 抽查答错或选「不确定」/ undefined 没抽查
  T.ans.push(item.fake ? { w: item.w, fake: true, yes: selfYes } : { w: item.w, band: item.band, self: selfYes, verified, yes: selfYes && verified !== false });
}

// Jeffreys 区间（Beta(k+0.5, n-k+0.5) 的 5%–95% 分位，用正态近似 + 边界修正）
function betaInterval(k, n, z = 1.645) {
  if (!n) return [0, 1];
  const a = k + 0.5, b = n - k + 0.5; const m = a / (a + b); const v = a * b / ((a + b) ** 2 * (a + b + 1));
  let lo = Math.max(0, m - z * Math.sqrt(v)), hi = Math.min(1, m + z * Math.sqrt(v));
  if (k === 0) lo = 0; if (k === n) hi = 1;
  return [lo, hi];
}
// 估计：
// - 每段认识率 r = k/n（自评认识且抽查没错才算认识）；按假词误报率 f 修正：p = (r - f)/(1 - f)
// - 词汇量 = Σ 段内实际可抽词数 N_b × p_b；90% 区间用各段 Beta 后验方差相加（正态近似）
// - 没测到的段（提前结束）：按 0 计入估计，区间上限另加这些段词数的 5%
// 这里估计的是「词库里按词形计的常用词中，你自评认识的数量」，不是严格的词族数
function estimate(T) {
  const st = bandStats(T);
  const fk = T.ans.filter(a => a.fake); const fy = fk.filter(a => a.yes).length;
  const f = fk.length ? Math.min(0.5, fy / fk.length) : 0;
  let est = 0, varSum = 0, untested = 0;
  const bands = BANDS.map(([a, b], i) => {
    const N = T.sizes[i]; const { n, k } = st[i];
    if (!n) { untested += N; return { a, b, N, n, k, p: 0, lo: 0, hi: 0, tested: false }; }
    const adj = x => Math.max(0, Math.min(1, (x - f) / (1 - f)));
    const p = adj(k / n); const [l, h] = betaInterval(k, n);
    const aa = k + 0.5, bb = n - k + 0.5; const v = aa * bb / ((aa + bb) ** 2 * (aa + bb + 1)) / (1 - f) ** 2;
    est += N * p; varSum += N * N * v;
    return { a, b, N, n, k, p: +p.toFixed(3), lo: +adj(l).toFixed(3), hi: +adj(h).toFixed(3), tested: true };
  });
  const sd = Math.sqrt(varSum);
  const quality = fk.length < 6 ? "few-fakes" : f > 0.25 ? "unreliable" : "ok";
  return {
    est: Math.round(est / 10) * 10, lo: Math.max(0, Math.round((est - 1.645 * sd) / 10) * 10), hi: Math.round((est + 1.645 * sd + 0.05 * untested) / 10) * 10,
    bands, fake: { y: fy, n: fk.length, f: +f.toFixed(2) }, quality, answered: T.ans.length,
  };
}

// ---------- 间隔复习（简化 SM-2）----------
const DAY = 86400000;
const REV_NODES = [1, 2, 4, 7, 15, 30];
// 旧记录（按倍数算的间隔）换成节点：间隔落在哪一段就算到哪一节点
const stageOf = iv => { for (let i = 1; i < REV_NODES.length; i++) if ((iv || 0) <= REV_NODES[i] - REV_NODES[i - 1]) return i; return REV_NODES.length - 1; };
function nextProg(p0, g, now) { // g: 1 不会/答错  2 模糊  3 认识/答对
  const p = Object.assign({ n: 0, iv: 0, ef: 2.5, lap: 0, first: now }, p0 || {});
  delete p.want;
  // 连续答错 cw、连续答对 cr、累计答错 wr（单词本的分色和排序用；「模糊」两边都清零）
  if (g === 1) { p.cw = (p.cw || 0) + 1; p.cr = 0; p.wr = (p.wr || 0) + 1; } else if (g === 3) { p.cr = (p.cr || 0) + 1; p.cw = 0; } else { p.cw = 0; p.cr = 0; }
  if (g === 1) { if (p.n) p.lap++; p.n = 0; p.iv = 0; p.ef = Math.max(1.3, p.ef - 0.2); p.due = now + 10 * 60000; }
  else {
    // 复习节点（创始人 2026-12-18）：学会后第 1、2、4、7、15、30 天复习；第 30 天那次也答对 = 已掌握（ms），不再复习。「模糊」重复这一次的间隔
    if (p.n === 0) { p.st = 0; p.iv = 1; }
    else {
      if (p.st == null) p.st = stageOf(p.iv);
      if (g === 3) { if (p.st >= REV_NODES.length - 1) { p.ms = 1; p.iv = 3650; } else { p.st++; p.iv = REV_NODES[p.st] - REV_NODES[p.st - 1]; } }
      else p.iv = p.st ? REV_NODES[p.st] - REV_NODES[p.st - 1] : 1;
    }
    p.n++; p.due = now + p.iv * DAY - 2 * 3600000;
  }
  p.last = now;
  return p;
}

// ---------- 四选一的干扰项：和正确释义有重叠（同义、义项重合）的都不要 ----------
const terms = s => String(s || "").replace(/^[a-z]+\.\s*/gm, "").split(/[，,；;、\n]+/).map(x => x.replace(/[的地得]$/, "").trim()).filter(x => x.length >= 1);
function overlaps(a, b) {
  const A = terms(a), B = terms(b);
  for (const x of A) for (const y of B) { if (x === y) return true; if (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))) return true; }
  return false;
}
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
const notesMaxTokens = n => 300 + 260 * n;
function notesPrompt(items, langName = "Simplified Chinese") {
  return `For each English word below, write in ${langName}:
- "root": breakdown into prefix / root / suffix with the meaning of each part, e.g. "in-（不）+ cred（相信）+ -ible（能…的）"; if it cannot be broken down, write how the word was formed instead, e.g. "拟声词", "外来词（法语）", "复合词 boom + town", "缩写词", "源自人名" — never leave it empty;
- "ety": its etymology — origin language and how the meaning developed (at most 60 characters);
- "sum": only when "root" breaks the word into two or more parts: one line showing how the parts make the meaning, in the form "part meaning + part meaning + … → literal meaning → current meaning", e.g. "不 + 相信 + 能…的 → 不能相信的 → 难以置信的", "朝着 + 转 + 人 → 转过身来对着你的人 → 对手"; one short meaning per part, in the same order as "root"; if the literal meaning is already the current meaning, write "part + part → current meaning"; no labels, no full stop; otherwise "".
Do not invent etymology; if it is unknown, use "".
Return {"items":[{"word":"...","root":"...","ety":"...","sum":"..."}]}

Words:
${items.map((it, i) => `${i + 1}. ${it.w}${it.mean ? ` — ${it.mean}` : ""}`).join("\n")}`;
}
// AI 返回的词根词源：按词取出，每项去空白、限 200 个字符。norm：词的归一写法（和 App 的 normWord 相同）
function parseNotes(j, norm) {
  const got = new Map(), str = v => (typeof v === "string" ? Array.from(v.trim()).slice(0, 200).join("") : ""); // 按字符截（不切开 emoji、生僻字）；和表上「200 字」的限制同一种数法
  for (const it of Array.isArray(j?.items) ? j.items : []) if (it && typeof it.word === "string") got.set(norm(it.word), { root: str(it.root), ety: str(it.ety), sum: /→/.test(str(it.sum)) ? str(it.sum) : "" }); // sum 没有「→」的不算
  return got;
}
// ---------- 词根词源指令结束 ----------
const posTag = line => { const m = String(line || "").match(/^([a-z]+)\.(?:\s|$)/); return m ? m[1] : ""; };
const stripPos = line => String(line || "").replace(POS_HEAD, "").trim();
// 词性归组：vt. vi. v. 都算动词
const posGroup = t => { t = String(t || "").toLowerCase().replace(/\.$/, ""); t = POS_MAP[t] || t; return /^v/.test(t) ? "v" : t; };
// 四选一的正确项：词典释义里和例句用法一致的一行（带词性）。
// 先在「本句词性」对应的行里找和「本句意思」重合的；找不到就用该词性的第一行。
// 不知道本句词性时：按「本句意思」找；仍对不上而词典有多种词性的，返回空（这一题不出四选一，免得给出和例句不符的答案）
function rightLine(mean, ctxMeaning, ctxPos) {
  const lines = String(mean || "").split("\n").filter(Boolean);
  if (!lines.length) return "";
  const p = posGroup(ctxPos);
  const byPos = p ? lines.filter(l => posGroup(posTag(l)) === p) : [];
  if (p && !byPos.length && lines.some(l => posTag(l))) return "";
  const pool = byPos.length ? byPos : lines;
  if (ctxMeaning) { const hit = pool.find(l => overlaps(l, ctxMeaning)); if (hit) return hit; }
  if (byPos.length) return byPos[0];
  return new Set(lines.map(l => posGroup(posTag(l)))).size > 1 ? "" : lines[0];
}
// 四选一的干扰项：和正确项同一来源（词典释义的一行）、同一格式。
// 正确项带词性：干扰项都取同一词性组（vt. vi. v. 都算动词）的行，优先缩写完全相同的；凑不够就少给（这一题改出别的题型），不混入别的词性。
// 正确项不带词性：干扰项都去掉词性
function choiceDistractors(right, rightMeanings, candMeans, n = 3) {
  const tag = posTag(right), grp = posGroup(tag);
  const exact = [], group = [], plain = [];
  for (const mean of candMeans) {
    const lines = String(mean || "").split("\n").filter(Boolean);
    if (!lines.length) continue;
    if (!tag) { plain.push(stripPos(lines[0])); continue; }
    const hit = lines.find(l => posTag(l) === tag) || lines.find(l => posGroup(posTag(l)) === grp);
    if (hit) (posTag(hit) === tag ? exact : group).push(hit);
  }
  if (!tag) return pickDistractors(rightMeanings, plain, n);
  const ds = pickDistractors(rightMeanings, exact, n);
  return ds.length >= n ? ds : pickDistractors(rightMeanings, [...exact, ...group], n);
}
function pickDistractors(rightMeanings, candidates, n = 3) {
  const out = [];
  for (const m of candidates) {
    if (!m || rightMeanings.some(r => overlaps(r, m)) || out.some(o => overlaps(o, m))) continue;
    out.push(m); if (out.length === n) break;
  }
  return out;
}

// ---------- 流式返回（#42）：例句一句一句显示 ----------
// AI 还没写完的 JSON 里，取出已经写完整的例句对象 {"en":…,"m":…,"p":…}（按出现顺序）。
// 只认 "s"（或 "sentences"）数组里的对象；没写完的最后一个对象不算
function partialSentences(text) {
  text = String(text || "");
  const out = [];
  const start = text.search(/"(?:s|sentences)"\s*:\s*\[/);
  if (start < 0) return out;
  let i = text.indexOf("[", start) + 1;
  while (i < text.length) {
    while (i < text.length && /[\s,]/.test(text[i])) i++;
    if (text[i] !== "{") break; // 数组结束（]）或者还没写到
    let depth = 0, inStr = false, esc = false, j = i;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true; else if (ch === "{") depth++; else if (ch === "}") { depth--; if (!depth) break; }
    }
    if (j >= text.length) break; // 这个对象还没写完
    try { const o = JSON.parse(text.slice(i, j + 1)); if (o && typeof (o.en ?? o.t) === "string" && (o.en ?? o.t).trim()) out.push(o); } catch {} // 日韩的句子字段是 t
    i = j + 1;
  }
  return out;
}
// 一次请求几个词时：按 "word" 分段，各段取出写完整的例句 → [{ word, s: [...] }]（"word" 要写在 "s" 前面，提示词里的格式就是这样）
function partialItems(text) {
  text = String(text || "");
  const re = /"word"\s*:\s*"((?:[^"\\]|\\.)*)"/g; const marks = [];
  for (let m; (m = re.exec(text));) { try { marks.push({ word: JSON.parse(`"${m[1]}"`), at: m.index }); } catch {} }
  return marks.map((m, i) => ({ word: m.word, s: partialSentences(text.slice(m.at, i + 1 < marks.length ? marks[i + 1].at : text.length)) }));
}
// 服务器推送事件（text/event-stream）的一段文字 → 新增的正文。OpenAI 兼容接口：choices[0].delta.content；Claude：content_block_delta 的 delta.text
// （思考块的 thinking_delta 不算正文）；Claude 的结束原因在 message_delta 的 delta.stop_reason。
// buf 是上次没处理完的半行；返回 { text, buf, stop }
function sseText(buf, chunk) {
  const lines = (buf + chunk).split(/\r?\n/); const rest = lines.pop();
  let text = "", stop = "", error = "", end = false;
  for (const l of lines) {
    const m = l.match(/^data:\s?(.*)$/); if (!m) continue;
    if (m[1] === "[DONE]") { end = true; continue; }
    try {
      const j = JSON.parse(m[1]);
      text += j.choices?.[0]?.delta?.content || (j.type === "content_block_delta" && j.delta?.type !== "thinking_delta" ? j.delta?.text || "" : "");
      if (j.type === "message_delta" && j.delta?.stop_reason) stop = j.delta.stop_reason;
      if (j.choices?.[0]?.finish_reason) stop = j.choices[0].finish_reason; // OpenAI 兼容接口的结束原因（length = 被截断）
      if (j.type === "message_stop" || j.choices?.[0]?.finish_reason) end = true;
      // 流式中途的错误事件（Claude：type=error，如高峰时的 overloaded_error；OpenAI 兼容：error 字段）
      if (j.type === "error" || (j.error && !j.choices)) error = j.error?.message || j.error?.type || $t("sseText.k1fcel");
    } catch {}
  }
  return { text, buf: rest, stop, error, end };
}


// ---------- 日语例句（#62）----------
// 句子生成时先用 kuromoji 分好词，存成 k = [[表层, 原形, 品词, 细分, 读音(片假名)], …]，读取、显示时同步用（分词库要下载约 18MB，只在生成时用）
const kata2hira = s => String(s || "").replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
const jaPack = toks => toks.map(t => [t.surface_form, !t.basic_form || t.basic_form === "*" ? t.surface_form : t.basic_form, t.pos || "", t.pos_detail_1 || "", t.reading || ""]);
// 不算生词的：助词、助动词、符号；数词；只有标点、数字、空白、拉丁字母的
const JA_FREE = new Set(["助詞", "助動詞", "記号", "フィラー"]);
const JA_PLAIN = /^[\s\p{P}\p{S}\p{N}A-Za-zＡ-Ｚａ-ｚ]+$/u;
// 句中每个词的字符位置
function jaOffsets(k) { const o = []; let p = 0; for (const t of k) { o.push(p); p += t[0].length; } o.push(p); return o; }
// 目标词的位置：一个词的原形（或表层）是目标的表记、读音或别的写法；或者连续几个词拼起来（前面取表层、最后一个取原形）等于它们，最多 4 个词
function jaTargetSpans(k, target, forms = []) {
  const [head, rd] = String(target).split("|");
  const keys = new Set([head, rd, ...forms].filter(Boolean));
  const off = jaOffsets(k), out = [];
  for (let i = 0; i < k.length; i++) {
    if (JA_FREE.has(k[i][2]) && !keys.has(k[i][0])) continue;
    let pre = "";
    for (let j = i; j < Math.min(k.length, i + 4); j++) {
      if (keys.has(pre + k[j][1]) || keys.has(pre + k[j][0])) { out.push([off[i], off[j + 1], i, j + 1]); i = j; break; }
      pre += k[j][0];
    }
  }
  return out;
}
// lookup(原形, 这个词) → 词库里的候选词键（最可信的在前）；known(词键) → 是否掌握
function checkJa(k, target, lookup, known, forms = []) {
  const spans = jaTargetSpans(k, target, forms);
  const inT = new Set(); for (const [, , a, b] of spans) for (let i = a; i < b; i++) inT.add(i);
  const unknown = [], names = [];
  k.forEach((t, idx) => {
    if (inT.has(idx)) return;
    const [sf, base, pos, p1] = t;
    if (JA_FREE.has(pos) || p1 === "数" || JA_PLAIN.test(sf)) return;
    if (p1 === "固有名詞") { if (!names.includes(sf)) names.push(sf); return; }
    const c = lookup(base, t);
    if (!c.length) { if (p1 === "非自立" || p1 === "接尾" || pos === "接頭詞") return; if (!unknown.includes(base)) unknown.push(base); return; }
    if (!known(c[0]) && !unknown.includes(c[0])) unknown.push(c[0]);
  });
  return { hit: spans.length > 0, spans, unknown, names, extra: unknown.length + names.length };
}

// ---------- 韩语例句（#63）：AI 在每句后列出句中实词的原形 w，这里按规则核对后再判断生词 ----------
// 韩语活用会改词干的最后一个音节（쓰다→써요、듣다→들어요、하다→해요），所以「在句中出现」按：词干除最后一个音节外原样出现，
// 紧接着的音节和词干最后一个音节的首辅音相同；只有一个音节的词干同样按首辅音比较
const isHangul = ch => !!ch && ch >= "가" && ch <= "힣";
// 可以接在词中间的补助用言（只有一个音节的词干）
const KO_AUX = new Set(["지", "보", "주", "두", "놓", "있", "싶", "않", "말", "하", "되", "오", "가", "내"]);
const cho = ch => Math.floor((ch.charCodeAt(0) - 0xac00) / 588);
const koStemOf = lemma => { const h = String(lemma).replace(/#.*$/, ""); return h.length > 1 && h.endsWith("다") ? h.slice(0, -1) : h; };
// 返回词在句中所有可能的位置 [[起, 止], …]（没有就是空数组）
function koFindAll(text, lemma) {
  const stem = koStemOf(lemma); if (!stem) return [];
  const out = [];
  for (let i = text.indexOf(stem); i >= 0; i = text.indexOf(stem, i + 1)) out.push([i, i + stem.length]);
  const last = stem[stem.length - 1]; if (!isHangul(last)) return out;
  const pre = stem.slice(0, -1);
  for (let i = 0; i + pre.length < text.length; i++) {
    if (pre && !text.startsWith(pre, i)) continue;
    if (!pre && i > 0 && isHangul(text[i - 1]) && !KO_AUX.has(stem)) continue; // 单音节词干只在一个词的开头找（补助动词 -어 주다、-어 보다、-어지다 等可以接在词中间）
    const ch = text[i + pre.length];
    if (isHangul(ch) && ch !== last && cho(ch) === cho(last)) out.push([i, i + pre.length + 1]);
  }
  // 르 不规则：모르다→몰라요、부르다→불러요（词干倒数第二个音节加收音 ㄹ）
  if (last === "르" && pre && isHangul(pre[pre.length - 1])) { const p2 = pre.slice(0, -1) + String.fromCharCode(pre.charCodeAt(pre.length - 1) + 8 * ((pre.charCodeAt(pre.length - 1) - 0xac00) % 28 === 0)); for (let i = text.indexOf(p2); i >= 0; i = text.indexOf(p2, i + 1)) out.push([i, i + p2.length]); }
  return out;
}
const koFind = (text, lemma) => koFindAll(text, lemma)[0] || null;
// lemmas：AI 给的原形；lookup(原形) → 词键候选；known(词键)。
// 不合格（返回 hit=false）：目标词不在原形里或句中找不到；有原形在句中找不到（AI 写错原形）；有一个词（按空格分）没有任何原形对得上（可能漏报了生词）
function checkKo(text, lemmas, target, lookup, known) {
  const bad = { hit: false, spans: [], unknown: [], names: [], extra: 0 };
  if (!Array.isArray(lemmas) || !lemmas.length) return bad;
  const th = String(target).replace(/#.*$/, "");
  const ls = [...new Set(lemmas.map(x => String(x || "").trim()).filter(Boolean))];
  // 이다（이에요、예요、입니다，在元音后常常整个省掉）不核对位置
  const found = ls.filter(l => l !== "이다").map(l => [l, koFindAll(text, l)]);
  if (found.some(([, f]) => !f.length)) return bad;
  const tg = found.find(([l]) => l === th); if (!tg) return bad;
  // 每个「词」（空格分开、去掉标点）至少有一个原形可能落在里面
  const cover = new Set(); for (const [, fs] of found) for (const [a, b] of fs) for (let i = a; i < b; i++) cover.add(i);
  for (const m of text.matchAll(/[가-힣]+/g)) { let ok = false; for (let i = m.index; i < m.index + m[0].length; i++) if (cover.has(i)) { ok = true; break; } if (!ok) return bad; }
  const unknown = [];
  for (const [l] of found) { if (l === th) continue; const c = lookup(l); if (!c.length) { if (!unknown.includes(l)) unknown.push(l); continue; } if (!known(c[0]) && !unknown.includes(c[0])) unknown.push(c[0]); }
  // 目标词的位置：词干原样出现的优先，其次在一个词开头的，最后是接在词中间的
  const stem = koStemOf(th), score = ([a, b]) => (text.slice(a, b) === stem ? 0 : a === 0 || !isHangul(text[a - 1]) ? 1 : 2);
  const best = tg[1].slice().sort((x, y) => score(x) - score(y) || x[0] - y[0])[0];
  return { hit: true, spans: [best], unknown, names: [], extra: unknown.length };
}

// ---------- 日语「选择读音」的干扰项（#101，教研建议）：用词里各个汉字的其他读音拼，送假名原样保留；不用外来语和带「ー」的读音 ----------
// row：ja-kanji.json 的一行 [音读, 训读, 简体]。训读去掉送假名部分（「.」后面）和接头接尾标记「-」
function kanjiReadings(row) {
  if (!row) return [];
  const on = String(row[0] || "").split("、").map(kata2hira), kun = String(row[1] || "").split("、").map(x => x.replace(/-/g, "").split(".")[0]);
  return [...new Set([...on, ...kun].filter(x => x && /^[ぁ-ゖ]+$/.test(x)))];
}
// 汉字后面紧跟送假名时能用的读音：音读 + 带「.」的训读词干（なや.む → なや）。不带「.」的整词训读（なやみ、わび）后面再接送假名会重复（なやみむ）
function kanjiStems(row) {
  if (!row) return [];
  const on = String(row[0] || "").split("、").map(kata2hira), kun = String(row[1] || "").split("、").filter(x => x.includes(".")).map(x => x.replace(/-/g, "").split(".")[0]);
  return [...new Set([...on, ...kun].filter(x => x && /^[ぁ-ゖ]+$/.test(x)))];
}
const DAKU = { か: "が", き: "ぎ", く: "ぐ", け: "げ", こ: "ご", さ: "ざ", し: "じ", す: "ず", せ: "ぜ", そ: "ぞ", た: "だ", ち: "ぢ", つ: "づ", て: "で", と: "ど", は: "ば", ひ: "び", ふ: "ぶ", へ: "べ", ほ: "ぼ" };
// 这一段读音是不是这个字的某个读音（允许连浊、促音化：学校 がっこう 的「がっ」）
const readingFits = (seg, rs) => rs.some(r => seg === r || (DAKU[r[0]] && seg === DAKU[r[0]] + r.slice(1)) || (/[つくちき]$/.test(r) && seg === r.slice(0, -1) + "っ"));
// 把写法和读音对齐：连续的汉字一段（逐字切分，尽量让每个字的读音对得上），假名原样对上假名。对不上返回 null
function jaSplitReading(head, right, readingsOf) {
  const parts = []; for (const ch of head) { const k = /\p{Script=Han}|々/u.test(ch); const last = parts[parts.length - 1]; if (last && last.k === k) last.s += ch; else parts.push({ k, s: ch }); }
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = right.match(new RegExp("^" + parts.map(p => p.k ? "(.+?)" : esc(kata2hira(p.s))).join("") + "$"));
  if (!m) return null;
  const out = []; let gi = 0;
  for (const p of parts) {
    if (!p.k) { out.push({ t: kata2hira(p.s) }); continue; }
    const R = m[++gi], ks = [...p.s], n = ks.length;
    // 逐字切分：每个字至少一个假名，取对得上的字最多的切法
    let best = null;
    const go = (i, j, acc, sc) => { if (i === n) { if (j === R.length && (!best || sc > best.sc)) best = { acc, sc }; return; }
      for (let e = j + 1; e <= R.length - (n - i - 1); e++) { const seg = R.slice(j, e); go(i + 1, e, [...acc, { k: ks[i], cur: seg }], sc + (readingFits(seg, readingsOf(ks[i])) ? 1 : 0)); } };
    go(0, 0, [], 0);
    if (!best) return null;
    out.push(...best.acc.map(x => ({ ...x, fit: readingFits(x.cur, readingsOf(x.k)) })));
  }
  return out;
}
// 换掉对得上的字的读音，拼出几个像样的错误读音（不等于正确读音和 bad 里的任何一个）
// 只有一个汉字的词（空く、良い、皆）不拼：同一个字的另一个训读常常也是这个写法的正确读音（空く あく、良い いい），交给其他词的读音
// stemsOf(字)：汉字后面紧跟送假名时只用这些读音（音读和带「.」的训读词干），不传就用 readingsOf
function jaReadingVariants(head, right, readingsOf, bad = new Set(), n = 3, rand = Math.random, stemsOf = null) {
  if ([...head].filter(ch => /\p{Script=Han}|々/u.test(ch)).length < 2) return [];
  const segs = jaSplitReading(head, right, readingsOf); if (!segs) return [];
  const slots = segs.map((s, i) => s.k && s.fit ? i : -1).filter(i => i >= 0);
  if (!slots.length) return [];
  const out = new Set();
  for (let t = 0; t < 300 && out.size < n * 4; t++) {
    const pick = segs.map((s, i) => {
      if (s.t != null) return s.t;
      if (!slots.includes(i) || rand() < 0.35) return s.cur;
      const okuri = stemsOf && segs[i + 1]?.t != null; // 后面紧跟送假名
      const alts = (okuri ? stemsOf(s.k) : readingsOf(s.k)).filter(r => r !== s.cur); return alts.length ? alts[Math.floor(rand() * alts.length)] : s.cur;
    }).join("");
    if (pick !== right && !bad.has(pick) && /^[ぁ-ゖ]+$/.test(pick)) out.add(pick);
  }
  return shuffle([...out], rand).slice(0, n);
}

// ---------- 英语例句：指令和词库（App 自己生成和云端函数 word-notes 生成全站共用的例句用同一份，#146） ----------
const IRREG = { am: "be", are: "be", is: "be", was: "be", were: "be", been: "be", being: "be", has: "have", had: "have", does: "do", did: "do", done: "do",
  me: "i", my: "i", mine: "i", us: "we", our: "we", ours: "we", him: "he", his: "he", her: "she", hers: "she", them: "they", their: "they", theirs: "they", its: "it",
  an: "a", children: "child", men: "man", women: "woman", people: "person", feet: "foot", teeth: "tooth", mice: "mouse", better: "good", best: "good", worse: "bad", worst: "bad" };
// 词库行 [词, 音标, 释义, 标签, 词频排名, 词性, 变形] → 检查例句用的 lex（has / forms）和词频排名
function lexFromRows(rows) {
  const byWord = new Map(), forms = new Map();
  for (const r of rows) {
    if (!Array.isArray(r) || typeof r[0] !== "string") continue;
    byWord.set(r[0], { mean: r[2], rank: Number(r[4]) || 1e6 });
    for (const fm of r[6] ? String(r[6]).split(" ") : []) { if (!forms.has(fm)) forms.set(fm, []); forms.get(fm).push(r[0]); }
  }
  for (const [fm, w] of Object.entries(IRREG)) { if (!forms.has(fm)) forms.set(fm, []); forms.get(fm).unshift(w); }
  return { has: w => byWord.has(w), forms: w => forms.get(w) || [], get: w => byWord.get(w), size: byWord.size };
}
// list：[{ w, mean, n, avoid?, old? }]；known：学习者认识的词数；level：只用最常见的多少个词；lang：学习者母语（英文简称）
function sentPromptEn(list, { known, level, lang = "Chinese", zh = false }) { // zh：同时写出整句译文（App 里现场生成时用；云端函数不传，照旧不写）
  return `The learner knows about ${known} English words — roughly only the ${level} most frequent words.
For each target, write the number of different example sentences given in brackets:
- use the target (any inflected form is fine); cover its common meanings across the sentences, one clear meaning per sentence;
- 6 to 14 words, natural and everyday, concrete situations, each sentence in a different context;
- every other word must be a very common word the learner surely knows; avoid rare words, idioms, slang and names of people or places;
- "m": the short ${lang} meaning of the target in THIS sentence (2–8 characters).${zh ? `
- "zh": a natural ${lang} translation of the whole sentence.` : " Do not translate the sentence."}
- "p": the part of speech of the target in THIS sentence: n, v, adj, adv, prep, conj, pron, num or int.
Return {"items":[{"word":"...","s":[{"en":"...","m":"..."${zh ? ',"zh":"..."' : ""},"p":"..."}]}]}

Targets:
${list.map((x, i) => `${i + 1}. ${x.w}${x.mean ? ` — ${x.mean}` : ""} (write ${x.n} sentences)${x.avoid?.length ? ` (do NOT use these words, they are too hard: ${x.avoid.join(", ")})` : ""}${x.old?.length ? ` (must differ from these and preferably show a different meaning, usage or collocation: ${x.old.map(s => `"${s}"`).join("; ")})` : ""}`).join("\n")}`;
}
const SENT_SYS_EN = lang => `You write example sentences for an English vocabulary app. The learner's native language is ${lang}. Reply with JSON only.`;
const TR_SYS = langFull => `You translate sentences into natural ${langFull}. Reply with JSON only.`;
const trPrompt = texts => `Translate each sentence below. Return {"t":["..."]} with one translation per sentence, in the same order.\n\n${texts.map((t, i) => `${i + 1}. ${t}`).join("\n")}`;
// ---------- 英语例句指令结束 ----------
return { VALIDATOR_VERSION, rng, shuffle, tokens, lemmaCandidates, targetSpans, checkSentence, BANDS, TEST, newTest, bandStats, nextTestItem, answerTest, betaInterval, estimate, DAY, REV_NODES, stageOf, nextProg, terms, overlaps, POS_MAP, normPos, noteSys, noteMean, notesMaxTokens, notesPrompt, parseNotes, posTag, stripPos, posGroup, rightLine, choiceDistractors, pickDistractors, partialSentences, partialItems, sseText, kata2hira, jaPack, jaTargetSpans, checkJa, koStemOf, koFindAll, koFind, checkKo, kanjiReadings, kanjiStems, jaSplitReading, jaReadingVariants, IRREG, lexFromRows, sentPromptEn, SENT_SYS_EN, TR_SYS, trPrompt };
})();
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
const SENT_LEVEL = 2000, SENT_EXTRA = 1, SENT_MAX = 8; // 共用例句的难度和每词上限（创始人 2026-12-18 定）
const LIMITS = {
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
const normWord = raw => String(raw ?? "").normalize("NFC").trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, " "); // 和 App 的 normWord 相同
function parseJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  return null;
}
// 词库文件 → { has, forms, get(词) → { mean（指令里用的释义）, rank } }。格式不对就抛错（按「取不到词库」处理，不当作「词不在词库」）
function dictFromJSON(j) {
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

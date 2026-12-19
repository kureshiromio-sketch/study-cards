// 由 tools/build-learn-gen.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「learn-gen」：知万物 AI 生成（资料分段、章节、知识点、讲解、题目），在服务器端分步执行。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）。
// 部署时关闭「Verify JWT」：本函数自己核对登录；分步自调用用服务端密钥（x-learn-internal）而不是用户的 JWT。
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

// 知万物 AI 生成（Supabase Edge Function「learn-gen」的核心逻辑，不依赖 Deno，Node 测试直接 import）。
// 部署用的单文件 index.ts 由 tools/build-learn-gen.mjs 从本文件生成：改这里之后重新生成。
//
// 流程（服务器端分步执行，每一步一次 AI 调用，结果立即写库，手机锁屏、关掉 App 都不影响）：
//   outline  ：资料切成段（每段约 6000 字），逐段让 AI 列出主题要点
//   chapters ：按全部段落的要点规划章节 → 写成 lc 记录 → 等用户在 App 里增删改、确认（chapters_review）
//   points   ：每章按对应段落拆知识点（只有标题）→ 写成 lk 记录 → 等用户确认（points_review）
//   content  ：每个知识点写讲解 + 1~2 道小题；每章出课后练习 → done
// 每一步开始前用 lg_job_claim 原子占用租约，所以同一任务不会被两个执行者同时跑；一步做完再把下一步交给自己（自调用），
// 执行者死掉后租约到期，App 打开或用户点「继续」时从断点接着跑。
// 请求：POST，JSON {action, …}；登录用户带 Authorization: Bearer <access_token>；自调用带 x-learn-internal: <服务端密钥>。
//   start   {projectId, opts:{lang, qtypes, provider, model, replace?}} 新建任务（资料来自 lg_sources；replace=true 时新章节生成后替换旧内容）
//   run     {jobId}                                            占用租约并执行若干步（paused / error 的任务先改回 running）
//   confirm {jobId}                                            用户确认章节 / 知识点，进入下一阶段
//   cancel  {jobId}
//   regen   {projectId, pointId | chapterId}                   重新生成一个知识点 / 一章的课后练习
// 请求组装和响应读取和书读、单词go 共用（#54）；构建 index.ts 时由 tools/build-learn-gen.mjs 原样内联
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
const PROVIDER_BASE = {
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
};
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const SEG_CHARS = 6000;        // 每段字数
const MAX_STEP_TEXT = 40000;   // 一步送给 AI 的资料原文上限
const LEASE_SECS = 150;               // 租约时长（≥ 一次 AI 调用的超时）
const AI_TIMEOUT = 110_000;
const STEP_BUDGET = 60_000;           // 一次调用里连续执行多步的时间预算，超过就交给下一次自调用
const MAX_FAILS = 3;
const LANGS = { zh: "简体中文", ja: "日本語", en: "English" };
// 生成的章节、知识点记录里用 hl 记下内容语言（#145，BCP 47 写法）；旧记录没有 hl，按简体中文
const HL = { zh: "zh-CN", ja: "ja", en: "en" };
const hlOf = job => HL[job.opts?.lang] || HL.zh;
const LETTERS = "ABCDEFGH";

// ---------- 资料分段 ----------
function splitSources(sources, segChars = SEG_CHARS) {
  const out = [];
  for (const s of sources) {
    const text = String(s.text || "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!text) continue;
    const paras = text.split(/\n\s*\n/);
    let buf = "";
    const flush = () => { if (buf.trim()) out.push({ idx: out.length, name: s.name || "", text: buf.trim() }); buf = ""; };
    for (let p of paras) {
      while (p.length > segChars) { // 单段过长：按句子切
        let cut = Math.max(p.lastIndexOf("\n", segChars), p.lastIndexOf("。", segChars), p.lastIndexOf(".", segChars), p.lastIndexOf("！", segChars), p.lastIndexOf("？", segChars));
        if (cut < segChars / 2) cut = segChars - 1;
        if (buf) flush();
        buf = p.slice(0, cut + 1); flush(); p = p.slice(cut + 1).trim();
      }
      if (buf.length + p.length + 2 > segChars) flush();
      buf += (buf ? "\n\n" : "") + p;
    }
    flush();
  }
  return out;
}

// ---------- AI 输出解析 / 校验 ----------
function parseJSON(text) {
  let s = String(text ?? "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[{[]/); if (a < 0) return null;
  const close = s[a] === "{" ? "}" : "]"; const b = s.lastIndexOf(close);
  if (b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
// 讲解正文开头若是与知识点标题相同的一行（标题、粗体），去掉，避免和卡片标题重复
const normTitle = t => String(t || "").replace(/^[#\s*_>]+|[\s*_:：。.]+$/g, "").replace(/\s+/g, "").toLowerCase();
function stripTitle(body, title) {
  const lines = String(body || "").split("\n"); let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && normTitle(lines[i]) && normTitle(lines[i]) === normTitle(title)) return lines.slice(i + 1).join("\n").replace(/^\s+/, "");
  return String(body || "");
}
// 去掉错误信息里的密钥和类似密钥的片段（上游 401 时常把部分密钥写进错误信息）
function scrub(text, key) {
  let s = String(text ?? "");
  if (key) { s = s.split(key).join("（已隐藏）"); if (key.length > 12) for (const part of [key.slice(0, 12), key.slice(-8)]) s = s.split(part).join("（已隐藏）"); }
  return s.replace(/\b(sk|pk|ak|key)[-_][A-Za-z0-9_\-*.]{3,}/gi, "（已隐藏）").replace(/Bearer\s+\S+/gi, "Bearer （已隐藏）");
}
const str = v => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const TF_T = ["对", "正确", "○", "◯", "t", "true", "正", "是", "yes", "o"], TF_F = ["错", "错误", "×", "✗", "x", "f", "false", "誤", "误", "否", "no"];
function choiceIndex(a, n) {
  if (typeof a === "number" && Number.isInteger(a)) return a >= 1 && a <= n ? a - 1 : -1;
  const s = str(a).toUpperCase().replace(/[.．、)）\s]/g, "");
  if (/^[A-H]$/.test(s)) { const i = LETTERS.indexOf(s); return i < n ? i : -1; }
  if (/^\d+$/.test(s)) { const i = +s - 1; return i >= 0 && i < n ? i : -1; }
  return -1;
}
// 把 AI 给的题目整理成 App 的题目格式；不合格返回 null。qtypes：项目的题型 [{id, name, ui}]
function normalizeQuestion(o, qtypes, id) {
  if (!o || typeof o !== "object") return null;
  const qtext = str(o.q || o.question); if (!qtext) return null;
  let t = qtypes.find(x => x.id === str(o.type)) || qtypes.find(x => x.ui === str(o.type)) || qtypes.find(x => x.name === str(o.type));
  if (!t) return null;
  const q = { id, type: t.id, q: qtext };
  const note = str(o.note || o.explanation); if (note) q.note = note;
  const opts = Array.isArray(o.options) ? o.options.map(str).filter(Boolean) : null;
  const a = o.answer;
  switch (t.ui) {
    case "choice": {
      if (!opts || opts.length < 2 || opts.length > 8) return null;
      const i = choiceIndex(Array.isArray(a) ? a[0] : a, opts.length); if (i < 0) return null;
      q.options = opts; q.answer = i; return q;
    }
    case "multi": {
      if (!opts || opts.length < 2 || opts.length > 8) return null;
      const list = Array.isArray(a) ? a : str(a).split(/[,，、\s]+/).filter(Boolean);
      const idx = [...new Set(list.map(x => choiceIndex(x, opts.length)))]; if (!idx.length || idx.some(i => i < 0)) return null;
      q.options = opts; q.answer = idx.sort((x, y) => x - y); return q;
    }
    case "tf": {
      const s = typeof a === "boolean" ? String(a) : str(a).toLowerCase();
      const i = TF_T.includes(s) ? 0 : TF_F.includes(s) ? 1 : -1; if (i < 0) return null;
      q.answer = i; if (opts && opts.length === 2) q.options = opts; return q;
    }
    case "fill": {
      const list = (Array.isArray(a) ? a : [a]).map(str).filter(Boolean); if (!list.length) return null;
      q.answer = list.length === 1 ? list[0] : list; return q;
    }
    case "num": {
      const n = typeof a === "number" ? a : Number(str(a).replace(/[,\s]/g, "")); if (!Number.isFinite(n)) return null;
      q.answer = n; const tol = Number(o.tol); if (Number.isFinite(tol) && tol > 0) q.tol = tol; const u = str(o.unit); if (u) q.unit = u; return q;
    }
    default: { // essay / self / journal：这一期不自动出，AI 给了就当「看答案自评」
      const s = typeof a === "string" || typeof a === "number" ? str(a) : ""; if (!s) return null;
      q.answer = s; return q;
    }
  }
}

// ---------- 提示词 ----------
const qtypeRules = (qtypes, lang) => {
  const rows = qtypes.map(t => {
    const ex = { choice: `{"type":"${t.id}","q":"题目","options":["甲","乙","丙","丁"],"answer":"B","note":"解析"}`, multi: `{"type":"${t.id}","q":"题目","options":["甲","乙","丙","丁"],"answer":["A","C"],"note":"解析"}`,
      tf: `{"type":"${t.id}","q":"陈述句","answer":"对","note":"解析"}`, fill: `{"type":"${t.id}","q":"题目（　　）","answer":["答案","另一种写法"],"note":"解析"}`,
      num: `{"type":"${t.id}","q":"题目","answer":12.5,"unit":"円","note":"解析"}` }[t.ui] || `{"type":"${t.id}","q":"题目","answer":"参考答案","note":"解析"}`;
    return `- ${t.name}（type 填 "${t.id}"）：${ex}`;
  });
  return `可用题型（只能用这些，type 必须照填）：\n${rows.join("\n")}\n题目和选项用资料的语言（与真题一致）；note 是解析，用${LANGS[lang] || LANGS.zh}。判断题 answer 只能是 "对" 或 "错"；选择题 answer 用选项字母。`;
};
const seg = (s, i) => `【段 ${i}】\n${s}`;
const PROMPTS = {
  outline: (j, s, n) => ({
    system: `你是考试教材分析助手。只输出 JSON，不要任何解释。`,
    user: `下面是《${j.opts.projectName || ""}》（${j.opts.exam || "考试"}）的资料「${s.source_name}」第 ${s.idx + 1}/${n} 段。请用${LANGS[j.opts.lang] || LANGS.zh}列出这一段涉及的主题要点：每条一行，不超过 15 条，每条不超过 40 字，保留资料里的专业术语原文。\n只输出 JSON：{"topics":["…","…"]}\n\n${s.text}`,
    max: 1500,
  }),
  chapters: (j, segs) => ({
    system: `你是考试学习规划助手。只输出 JSON，不要任何解释。`,
    user: `下面是学习项目「${j.opts.projectName || ""}」（考试：${j.opts.exam || "未指定"}）全部资料分段后的主题要点。请按这门考试的学习逻辑顺序规划章节：6～20 章，每章给标题（用${LANGS[j.opts.lang] || LANGS.zh}，不超过 25 字）、一句导语（不超过 60 字），并列出该章对应的资料段号（segs，整数数组，可以多段，尽量覆盖所有段落）。\n只输出 JSON：{"chapters":[{"title":"…","intro":"…","segs":[1,2]}]}\n\n${segs.map(s => `【段 ${s.idx + 1}】${s.source_name ? `（${s.source_name}）` : ""}\n${s.outline || ""}`).join("\n\n")}`,
    max: 4000,
  }),
  locate: (j, title, segs) => ({
    system: `你是考试教材分析助手。只输出 JSON，不要任何解释。`,
    user: `下面是资料各段的主题要点。请找出与章节「${title}」相关的段号。\n只输出 JSON：{"segs":[1,2]}\n\n${segs.map(s => `【段 ${s.idx + 1}】\n${s.outline || ""}`).join("\n\n")}`,
    max: 500,
  }),
  points: (j, c, text) => ({
    system: `你是考试教材编写助手。只输出 JSON，不要任何解释。`,
    user: `下面是章节「${c.title}」对应的资料原文（带段号）。请把这一章拆成 3～10 个知识点，按学习顺序排列；每个知识点给标题（用${LANGS[j.opts.lang] || LANGS.zh}，不超过 30 字，保留术语原文）、一句概括（不超过 60 字）和它主要依据的段号。\n只输出 JSON：{"points":[{"title":"…","summary":"…","segs":[1]}]}\n\n${text}`,
    max: 3000,
  }),
  content: (j, c, k, text, qtypes) => ({
    system: `你是考试教材编写助手，只根据给出的资料原文写作：数字、法条、税率、年份等一律以资料为准，资料里没有的不要编造。只输出 JSON，不要任何解释。`,
    user: `请为学习项目「${j.opts.projectName || ""}」（考试：${j.opts.exam || "未指定"}）章节「${c.title}」里的知识点「${k.title}」写讲解，并出小题。\n讲解（body）：用${LANGS[j.opts.lang] || LANGS.zh}，Markdown 格式，400～900 字；可以用 **粗体**、- 列表、> 要点、| 表格 |；术语保留资料原文；面向第一次学这门考试的人，先说是什么、再说为什么、最后给例子。\n小题（quiz）：1～2 道，考查这个知识点，题目形式参照真题。\n${qtypeRules(qtypes, j.opts.lang)}\n只输出 JSON：{"body":"…","quiz":[…]}\n\n资料原文：\n${text}`,
    max: 6000,
  }),
  practice: (j, c, titles, text, qtypes, n) => ({
    system: `你是考试出题助手，只根据给出的资料原文出题：数字、法条、税率等一律以资料为准。只输出 JSON，不要任何解释。`,
    user: `请为章节「${c.title}」出 ${n} 道课后练习题，覆盖本章各知识点（${titles.join("、")}），题目形式参照真题，难度接近真题，不要和知识点小题重复。\n${qtypeRules(qtypes, j.opts.lang)}\n只输出 JSON：{"questions":[…]}\n\n资料原文：\n${text}`,
    max: 6000,
  }),
};

// ---------- 处理器 ----------
// 自定义接口地址的网络安全检查：地址格式和 IP 判断用 ai-proxy 的 checkBaseUrl / isPublicIp（构建时从 ai-proxy/handler.js 原样内联），
// 再解析域名（A / AAAA）：解析不到、或任一地址不是公网地址都拒绝；判定和提示与 ai-proxy 一致。不缓存，每次请求前检查。返回空字符串表示通过，否则是提示文字。
function makeCheckBase({ checkBaseUrl, isPublicIp, resolve }) {
  return async base => {
    const bad = checkBaseUrl(base); if (bad) return bad;
    let ips = []; try { ips = await resolve(new URL(base).hostname); } catch {}
    if (!ips.length) return "无法连接 AI 服务";
    if (!ips.every(isPublicIp)) return "接口地址须为公网地址";
    return "";
  };
}

function createHandler(deps) {
  const allowed = (deps.allowedOrigins || []).filter(Boolean);
  const log = deps.log || (() => {});
  const cors = req => {
    const origin = req.headers.get("origin") || "";
    const ok = !origin || !allowed.length || allowed.includes(origin); // 自调用没有 origin
    return { ok, headers: { "access-control-allow-origin": ok ? origin || "*" : "null", "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": req.headers.get("access-control-request-headers") || "authorization, apikey, content-type, x-client-info", "access-control-max-age": "600", vary: "origin" } };
  };
  const json = (c, status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...c.headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  const fail = (c, status, code, message, extra = {}) => json(c, status, { error: { code, message, ...extra } });
  const rpc = async (fn, args) => { const { data, error } = await deps.rpc(fn, args); if (error) { const e = new Error(error.message || String(error)); e.code = error.code; e.rpc = fn; throw e; } return data; };
  const one = d => (Array.isArray(d) ? d[0] : d);
  const pub = j => j && { id: j.id, projectId: j.project_id, phase: j.phase, status: j.status, progress: j.progress || {}, error: j.error || "", requests: j.requests || 0, tokens: j.tokens || 0, opts: { lang: j.opts?.lang, provider: j.opts?.provider, model: j.opts?.model, segments: j.opts?.segments, chars: j.opts?.chars }, updatedAt: j.updated_at };

  // 自调用：把下一步交给一个新的函数实例（本实例马上结束，不占用执行时间）
  const kick = (jobId, ctx) => {
    if (!deps.selfUrl || !deps.internalKey) return;
    const p = deps.fetch(deps.selfUrl, { method: "POST", headers: { "content-type": "application/json", "x-learn-internal": deps.internalKey, authorization: "Bearer " + deps.internalKey, apikey: deps.internalKey }, body: JSON.stringify({ action: "run", jobId }) })
      .then(r => { if (!r.ok) log("kick failed", r.status); }, e => log("kick failed", String(e?.message || e)));
    if (ctx?.waitUntil) ctx.waitUntil(p);
    return p;
  };

  // ---------- AI 调用（记用量；返回解析后的 JSON）----------
  async function callAI(job, prompt) {
    const u = one(await rpc("ai_usage_begin", { p_user: job.user_id }));
    // reason（迁移 004 起返回）：daily / hourly / tokens / busy；没有 reason 时按每日上限判断
    if (!u?.ok) {
      if (u?.reason === "busy") throw new Error("同时进行的 AI 请求过多");
      const hourly = u?.reason === "hourly";
      const e = new Error(hourly ? `已达到每小时请求上限（${u.hourly_requests ?? 0} 次）`
        : u?.reason === "tokens" || (u?.daily_tokens > 0 && u.tokens >= u.daily_tokens) ? `已达到每日用量上限（${u.daily_tokens} tokens）` : `已达到每日请求上限（${u?.daily_requests ?? 0} 次）`);
      e.limit = hourly ? "hourly" : "daily"; throw e;
    }
    const provider = job.opts.provider || "openai", model = job.opts.model || "";
    const row = one(await rpc("ai_key_get", { p_user: job.user_id, p_provider: provider }));
    const key = row?.key || "";
    if (!key) { const e = new Error("未设置 API 密钥"); e.fatal = true; throw e; }
    const base = (provider === "custom" ? row.base || "" : PROVIDER_BASE[provider] || "").replace(/\/+$/, "");
    if (provider !== "claude" && !/^https:\/\//.test(base)) { const e = new Error("未设置接口地址"); e.fatal = true; throw e; }
    const ask = async (extra, boost = 1) => {
      // 自定义接口地址：每次发请求前（含 JSON 无效后的重试）都做网络安全检查（地址格式、DNS 解析后的每个 IP 都须为公网），不沿用上一次的结果；
      // 检查代码和 ai-proxy 同一份（deps.checkBase）。没有接入检查时一律拒绝，不放行。检查和下面的 deps.fetch 之间没有其他等待。
      if (provider === "custom") {
        const bad = deps.checkBase ? await deps.checkBase(base) : "AI 生成暂不支持自定义接口，请选择其他服务商";
        if (bad) { const e = new Error(bad); e.fatal = true; throw e; }
      }
      const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), AI_TIMEOUT);
      let url, headers = { "content-type": "application/json" }, body;
      const user = prompt.user + (extra ? "\n\n" + extra : "");
      // 思考型号放大额度、Claude 下拉型号设 effort low、DeepSeek 旧名换算（shared/ai-call.js）；JSON 输出：自定义接口不发 response_format
      const q = aiRequest(provider, { model, system: prompt.system, user, maxTokens: prompt.max || 4000, json: true, boost });
      if (provider === "claude") { url = ANTHROPIC; headers["x-api-key"] = key; }
      else { url = base + q.path; headers.authorization = "Bearer " + key; }
      Object.assign(headers, q.headers); body = q.body;
      let res;
      // 不跟随跳转：自定义接口地址跳到别处（如内网）时直接拒绝
      try { res = await deps.fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: ac.signal, redirect: "manual" }); }
      catch (e) { clearTimeout(timer); throw new Error(ac.signal.aborted ? "AI 服务响应超时" : "无法连接 AI 服务"); }
      clearTimeout(timer);
      if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect") { const e = new Error("接口地址发生跳转，已拒绝"); e.fatal = true; throw e; }
      const text = await res.text();
      if (!res.ok) {
        let m = text; try { const j = JSON.parse(text); m = j.error?.message || j.message || text; } catch {}
        log("upstream error", res.status, scrub(String(m).slice(0, 300), key));
        const e = new Error(res.status === 401 || res.status === 403 ? `API 密钥无效或没有权限（${res.status}）` : res.status === 429 ? "AI 服务请求过于频繁（429）" : res.status >= 500 ? `AI 服务暂时不可用（${res.status}）` : `AI 服务拒绝了请求（${res.status}）`);
        if (res.status === 401 || res.status === 403) e.fatal = true; throw e;
      }
      let j; try { j = JSON.parse(text); } catch { throw new Error("AI 服务返回了无法解析的内容"); }
      const usage = j.usage || {};
      const tokens = Number.isFinite(usage.total_tokens) ? usage.total_tokens : (usage.prompt_tokens || usage.input_tokens || 0) + (usage.completion_tokens || usage.output_tokens || 0);
      const r = aiResult(provider, j);
      return { out: r.text, stop: r.stop, tokens };
    };
    let recorded = false;
    const recordTokens = async () => { if (recorded) return; recorded = true;
      if (tokens > 0) await rpc("ai_usage_add_tokens", { p_user: job.user_id, p_tokens: tokens }).catch(e => log("token record failed", e.message));
      await rpc("lg_job_update", { p_job: job.id, p_patch: { addRequests: calls, addTokens: tokens }, p_release: false }).catch(() => {}); };
    let tokens = 0, parsed = null, calls = 1;
    let r = await ask(); tokens += r.tokens;
    // 撞到长度上限（多半是思考用掉了额度）：额度加倍重试一次
    // 加倍后的请求被服务商拒绝（多半是超过了它的输出上限）：报「超出长度上限」，不报服务商的拒绝（#103 R88-3）
    let boost = 1;
    if (r.stop === "truncated") { calls++; boost = 2; r = await ask("", 2).catch(async e => { await recordTokens(); if (!e.fatal && /拒绝了请求/.test(e.message)) { const t = aiStopError({ text: "", stop: "truncated" }); t.fatal = true; throw t; } throw e; }); tokens += r.tokens; }
    const stopErr = aiStopError({ text: r.out, stop: r.stop });
    if (stopErr && stopErr.kind !== "empty") { stopErr.fatal = true; await recordTokens(); throw stopErr; } // 加大额度后仍被截断、被拒绝：这一步不再重试
    parsed = parseJSON(r.out);
    // JSON 无效时再问一次：沿用上一次的额度（加倍过就仍然加倍），并且照样看是否被截断、被拒绝（#103 R88-4）
    if (parsed == null) {
      calls++; r = await ask("上一次的输出不是有效的 JSON。请只输出一个 JSON 对象，不要用 Markdown 代码块。", boost).catch(async e => { await recordTokens(); throw e; }); tokens += r.tokens;
      const e2 = aiStopError({ text: r.out, stop: r.stop });
      if (e2 && e2.kind !== "empty") { e2.fatal = true; await recordTokens(); throw e2; }
      parsed = parseJSON(r.out);
    }
    await recordTokens();
    if (parsed == null) throw new Error("AI 返回的内容不是有效的 JSON");
    return parsed;
  }

  // ---------- 读取项目内容 ----------
  const byOrder = (a, b) => (a.data.order ?? 0) - (b.data.order ?? 0) || (a.updated_at || 0) - (b.updated_at || 0);
  async function loadProject(job) {
    const rows = await rpc("lg_items_get", { p_user: job.user_id, p_project: job.project_id });
    const lp = rows.find(r => r.kind === "lp" && r.id === job.project_id) || null;
    const cs = rows.filter(r => r.kind === "lc" && r.data?.projectId === job.project_id).sort(byOrder);
    const ks = rows.filter(r => r.kind === "lk" && r.data?.projectId === job.project_id).sort(byOrder);
    return { lp, cs, ks, pointsOf: cid => ks.filter(k => k.data.chapterId === cid) };
  }
  const qtypesOf = (job, lp) => {
    const all = lp?.data?.qtypes?.length ? lp.data.qtypes : [{ id: "choice", name: "选择题", ui: "choice" }, { id: "tf", name: "判断题", ui: "tf" }, { id: "fill", name: "填空题", ui: "fill" }];
    const want = Array.isArray(job.opts.qtypes) && job.opts.qtypes.length ? all.filter(t => job.opts.qtypes.includes(t.id)) : all.filter(t => ["choice", "multi", "tf", "fill", "num"].includes(t.ui));
    return want.length ? want : all.slice(0, 1);
  };
  const segText = (segs, idxs) => {
    const want = (idxs || []).map(i => segs[i]).filter(Boolean);
    const list = want.length ? want : segs;
    let out = "", n = 0;
    for (const s of list) { if (out.length + s.text.length > MAX_STEP_TEXT && n) break; out += (out ? "\n\n" : "") + seg(s.text, s.idx + 1); n++; }
    return out.slice(0, MAX_STEP_TEXT);
  };
  const normSegs = (arr, n) => [...new Set((Array.isArray(arr) ? arr : []).map(x => Math.round(Number(x)) - 1).filter(i => i >= 0 && i < n))].sort((a, b) => a - b);
  const rid = () => Math.random().toString(36).slice(2, 8);
  const update = (job, patch, release) => rpc("lg_job_update", { p_job: job.id, p_patch: patch, p_release: !!release }).then(one);
  const putItems = (job, list) => rpc("lg_items_put", { p_user: job.user_id, p_items: list });

  // ---------- 一步 ----------
  // 返回 { job, stop }：stop = 这一阶段没有更多工作（等用户 / 完成 / 出错）
  async function step(job) {
    const plan = job.plan && typeof job.plan === "object" ? { ...job.plan, chapters: { ...(job.plan.chapters || {}) } } : { chapters: {} };
    const prog = { ...(job.progress || {}) };
    if (job.phase === "outline") {
      const segs = await rpc("lg_segments_get", { p_job: job.id });
      const s = segs.find(x => x.outline == null);
      if (!s) return { job: await update(job, { phase: "chapters", progress: { done: 0, total: 1, step: "chapters" } }) };
      const r = await callAI(job, PROMPTS.outline(job, s, segs.length));
      const topics = (Array.isArray(r.topics) ? r.topics : []).map(str).filter(Boolean).slice(0, 20);
      await rpc("lg_segment_outline", { p_job: job.id, p_idx: s.idx, p_outline: topics.length ? topics.map(t => "- " + t).join("\n") : "（无）" });
      return { job: await update(job, { progress: { done: s.idx + 1, total: segs.length, step: "outline" } }) };
    }
    if (job.phase === "chapters") {
      const { lp, cs, ks } = await loadProject(job);
      if (!lp) throw Object.assign(new Error("学习项目不存在"), { fatal: true });
      // 重新开始生成（opts.replace）：旧内容保留到新章节生成出来为止，再在同一次写入里替换
      // 上次已写入本任务的新章节、但任务状态没来得及更新（例如数据库短暂出错）时，不再替换，避免把新章节也删掉
      const replacing = !!job.opts?.replace && !plan.replaced && !cs.some(c => c.data?.gen?.job === job.id);
      if (cs.length && !replacing) return { job: await update(job, { phase: "chapters_review", status: "waiting", progress: { done: 1, total: 1, step: "chapters" } }, true), stop: true };
      const segs = await rpc("lg_segments_get", { p_job: job.id });
      const r = await callAI(job, PROMPTS.chapters(job, segs));
      const list = (Array.isArray(r.chapters) ? r.chapters : []).map(c => ({ title: str(c?.title), intro: str(c?.intro), segs: normSegs(c?.segs, segs.length) })).filter(c => c.title).slice(0, 40);
      if (!list.length) throw new Error("AI 没有给出章节");
      const stamp = rid(); const puts = [];
      list.forEach((c, i) => { const key = `g${stamp}${i + 1}`; const id = `lc_${job.project_id}_${key}`; plan.chapters[id] = { segs: c.segs }; puts.push({ id, kind: "lc", data: { projectId: job.project_id, key, order: i, title: c.title, intro: c.intro, practice: [], hl: hlOf(job), gen: { at: Date.now(), born: Date.now(), job: job.id } } }); }); // born：章节写入（替换）的时间，之后不再改写
      if (replacing) { for (const x of [...cs, ...ks]) puts.push({ id: x.id, kind: x.kind, data: x.data, deleted: true }); plan.replaced = true; }
      await putItems(job, puts);
      return { job: await update(job, { phase: "chapters_review", status: "waiting", plan, progress: { done: 1, total: 1, step: "chapters" } }, true), stop: true };
    }
    if (job.phase === "points") {
      const { cs, pointsOf } = await loadProject(job);
      const need = cs.filter(c => !pointsOf(c.id).length && !plan.chapters[c.id]?.pointsDone);
      const done = cs.length - need.length;
      if (!need.length) return { job: await update(job, { phase: "points_review", status: "waiting", plan, progress: { done: cs.length, total: cs.length, step: "points" } }, true), stop: true };
      const c = need[0];
      const segs = await rpc("lg_segments_get", { p_job: job.id });
      let segIdx = plan.chapters[c.id]?.segs;
      if (!segIdx?.length) { const r = await callAI(job, PROMPTS.locate(job, c.data.title, segs)); segIdx = normSegs(r.segs, segs.length); plan.chapters[c.id] = { ...(plan.chapters[c.id] || {}), segs: segIdx }; }
      const r = await callAI(job, PROMPTS.points(job, c.data, segText(segs, segIdx)));
      const list = (Array.isArray(r.points) ? r.points : []).map(k => ({ title: str(k?.title), summary: str(k?.summary), segs: normSegs(k?.segs, segs.length) })).filter(k => k.title).slice(0, 20);
      if (!list.length) throw new Error("AI 没有给出知识点");
      const ckey = c.data.key || c.id.replace(/^lc_[^_]*_/, "");
      const puts = list.map((k, i) => { const key = `${ckey}k${i + 1}`; return { id: `lk_${job.project_id}_${key}`, kind: "lk", data: { projectId: job.project_id, chapterId: c.id, key, order: i, title: k.title, body: "", quiz: [], hl: hlOf(job), gen: { pending: true, summary: k.summary, segs: k.segs.length ? k.segs : segIdx } } }; });
      await putItems(job, puts);
      plan.chapters[c.id] = { ...(plan.chapters[c.id] || {}), segs: segIdx, pointsDone: true };
      return { job: await update(job, { plan, progress: { done: done + 1, total: cs.length, step: "points" } }) };
    }
    if (job.phase === "content") {
      const { lp, cs, ks, pointsOf } = await loadProject(job);
      const qtypes = qtypesOf(job, lp);
      const order = new Map(cs.map((c, i) => [c.id, i]));
      const pending = ks.filter(k => k.data.gen?.pending && order.has(k.data.chapterId)).sort((a, b) => order.get(a.data.chapterId) - order.get(b.data.chapterId) || byOrder(a, b));
      const pracs = cs.filter(c => { const ps = pointsOf(c.id); return ps.length && !ps.some(k => k.data.gen?.pending) && (c.data.gen?.pracPending || (!(c.data.practice || []).length && !c.data.gen?.pracDone)); });
      const remaining = pending.length + pracs.length;
      const doneN = prog.step === "content" ? prog.done || 0 : 0;
      const total = Math.max(prog.step === "content" ? prog.total || 0 : 0, doneN + remaining);
      if (!remaining) return { job: await update(job, { phase: "done", status: "done", plan, progress: { done: total, total, step: "content" }, error: "" }, true), stop: true };
      const segs = await rpc("lg_segments_get", { p_job: job.id });
      if (pending.length) {
        const k = pending[0], c = cs.find(x => x.id === k.data.chapterId);
        const r = await callAI(job, PROMPTS.content(job, c.data, k.data, segText(segs, k.data.gen.segs?.length ? k.data.gen.segs : plan.chapters[c.id]?.segs), qtypes));
        const body = stripTitle(str(r.body), k.data.title); if (body.length < 20) throw new Error("AI 没有给出讲解");
        const quiz = (Array.isArray(r.quiz) ? r.quiz : []).map((q, i) => normalizeQuestion(q, qtypes, `${k.data.key}q${i + 1}`)).filter(Boolean).slice(0, 3);
        await putItems(job, [{ id: k.id, kind: "lk", data: { ...k.data, body, quiz, gen: { segs: k.data.gen.segs, at: Date.now() } } }]);
      } else {
        const c = pracs[0], ps = pointsOf(c.id);
        const n = Math.min(10, Math.max(5, ps.length * 2));
        const segIdx = plan.chapters[c.id]?.segs?.length ? plan.chapters[c.id].segs : [...new Set(ps.flatMap(k => k.data.gen?.segs || []))];
        const r = await callAI(job, PROMPTS.practice(job, c.data, ps.map(k => k.data.title), segText(segs, segIdx), qtypes, n));
        const ckey = c.data.key || c.id.replace(/^lc_[^_]*_/, "");
        const qs = (Array.isArray(r.questions) ? r.questions : []).map((q, i) => normalizeQuestion(q, qtypes, `${ckey}p${i + 1}`)).filter(Boolean).slice(0, 20);
        if (!qs.length) throw new Error("AI 没有给出练习题");
        await putItems(job, [{ id: c.id, kind: "lc", data: { ...c.data, practice: qs, gen: { ...(c.data.gen || {}), pracPending: undefined, pracDone: true, at: Date.now() } } }]);
      }
      return { job: await update(job, { plan, progress: { done: doneN + 1, total, step: "content", fails: 0 } }) };
    }
    return { job, stop: true }; // chapters_review / points_review / done
  }

  // 占用租约后连续执行若干步；出错按次数重试，达到上限记为 error；达到每日上限记为 paused
  async function runSteps(job, ctx) {
    const t0 = Date.now(); let j = job;
    try {
      while (j.status === "running") {
        if (Date.now() - t0 > STEP_BUDGET) { j = await update(j, {}, true); kick(j.id, ctx); return j; }
        let r;
        try { r = await step(j); }
        catch (e) {
          log("step failed", j.id, j.phase, e.message);
          if (e.rpc) throw e; // 数据库出错：不算 AI 失败，释放租约下次再来
          const fails = (j.progress?.fails || 0) + 1;
          if (e.limit) return update(j, { status: "paused", error: e.message + (e.limit === "hourly" ? "，下一个小时打开 App 后自动继续" : "，次日打开 App 后自动继续"), progress: { ...(j.progress || {}), fails: 0, limit: e.limit } }, true);
          if (e.fatal || fails >= MAX_FAILS) return update(j, { status: "error", error: e.message, progress: { ...(j.progress || {}), fails } }, true);
          j = await update(j, { progress: { ...(j.progress || {}), fails }, error: e.message });
          continue;
        }
        j = r.job;
        if (r.stop) return j.status === "running" ? update(j, {}, true) : j;
        if (j.status === "running" && Date.now() - t0 > STEP_BUDGET) { j = await update(j, {}, true); kick(j.id, ctx); return j; }
      }
      return j;
    } catch (e) { // 数据库出错等：释放租约，下次再来
      log("run aborted", j.id, e.message);
      try { await update(j, { error: e.message }, true); } catch {}
      return j;
    }
  }

  return async function handle(req, ctx = {}) {
    const c = cors(req);
    if (req.method === "OPTIONS") return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    if (!c.ok) return fail(c, 403, "origin", "不允许的来源");
    if (req.method !== "POST") return fail(c, 404, "not_found", "不支持的请求");
    let body; try { body = await req.json(); } catch { return fail(c, 400, "bad_json", "请求格式错误"); }
    if (!body || typeof body !== "object") return fail(c, 400, "bad_json", "请求格式错误");
    const internal = !!deps.internalKey && req.headers.get("x-learn-internal") === deps.internalKey;
    let user = null;
    if (!internal) {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      try { user = token ? await deps.getUser(token) : null; } catch (e) { log("auth error", String(e?.message || e)); }
      if (!user?.id) return fail(c, 401, "auth", "请先登录");
    }
    try {
      const getJob = async () => {
        const j = one(await rpc("lg_job_get", { p_job: String(body.jobId || "") }));
        if (!j) throw Object.assign(new Error("任务不存在"), { http: 404, code: "not_found" });
        if (!internal && j.user_id !== user.id) throw Object.assign(new Error("任务不存在"), { http: 404, code: "not_found" });
        return j;
      };
      switch (body.action) {
        case "start": {
          if (internal) return fail(c, 403, "auth", "不允许");
          const projectId = str(body.projectId); if (!projectId) return fail(c, 400, "bad_request", "缺少项目");
          const o = body.opts && typeof body.opts === "object" ? body.opts : {};
          const rows = await rpc("lg_items_get", { p_user: user.id, p_project: projectId });
          const lp = rows.find(r => r.kind === "lp" && r.id === projectId);
          if (!lp) return fail(c, 404, "not_found", "学习项目不存在");
          const sources = await rpc("lg_sources_get", { p_user: user.id, p_project: projectId });
          const segs = splitSources(sources);
          if (!segs.length) return fail(c, 400, "no_sources", "请先上传资料");
          const prefs = one(await rpc("lg_ai_prefs", { p_user: user.id })) || {};
          const provider = str(o.provider) || prefs.provider || "openai";
          const model = (str(o.model) || str(prefs.models?.[provider])).slice(0, 100);
          if (!model) return fail(c, 400, "no_model", "未设置模型");
          const key = one(await rpc("ai_key_get", { p_user: user.id, p_provider: provider }));
          if (!key?.key) return fail(c, 400, "no_key", "未设置 API 密钥");
          const opts = { replace: o.replace === true, lang: LANGS[o.lang] ? o.lang : "zh", qtypes: Array.isArray(o.qtypes) ? o.qtypes.map(str).filter(Boolean) : [], provider, model,
            projectName: str(lp.data?.name), exam: str(lp.data?.exam), chars: segs.reduce((s, x) => s + x.text.length, 0), segments: segs.length };
          let job;
          try { job = one(await rpc("lg_job_create", { p_user: user.id, p_project: projectId, p_opts: opts })); }
          catch (e) { if (e.code === "55006") return fail(c, 409, "job_exists", e.message); throw e; }
          await rpc("lg_segments_put", { p_job: job.id, p_segments: segs.map(s => ({ idx: s.idx, name: s.name, text: s.text })) });
          job = await update(job, { progress: { done: 0, total: segs.length, step: "outline" } });
          kick(job.id, ctx);
          return json(c, 202, { job: pub(job) });
        }
        case "run": {
          let j = await getJob();
          if (!internal && (j.status === "paused" || j.status === "error")) j = await update(j, { status: "running", error: "", progress: { ...(j.progress || {}), fails: 0 } });
          if (j.status !== "running") return json(c, 200, { job: pub(j) });
          const claimed = one(await rpc("lg_job_claim", { p_job: j.id, p_lease_secs: LEASE_SECS }));
          if (!claimed) return json(c, 200, { job: pub(j), busy: true });
          const p = runSteps(claimed, ctx);
          if (ctx.waitUntil) ctx.waitUntil(p); else await p;
          return json(c, 202, { job: pub(claimed), started: true });
        }
        case "confirm": {
          if (internal) return fail(c, 403, "auth", "不允许");
          let j = await getJob();
          const next = j.phase === "chapters_review" ? "points" : j.phase === "points_review" ? "content" : null;
          if (!next || j.status !== "waiting") return fail(c, 409, "state", "当前阶段不能确认");
          j = await update(j, { phase: next, status: "running", error: "", progress: { done: 0, total: 0, step: next } }, true);
          kick(j.id, ctx);
          return json(c, 200, { job: pub(j) });
        }
        case "cancel": {
          if (internal) return fail(c, 403, "auth", "不允许");
          let j = await getJob();
          if (j.status === "done" || j.status === "cancelled") return json(c, 200, { job: pub(j) });
          j = await update(j, { status: "cancelled", error: "" }, true);
          return json(c, 200, { job: pub(j) });
        }
        case "regen": {
          if (internal) return fail(c, 403, "auth", "不允许");
          const projectId = str(body.projectId), pointId = str(body.pointId), chapterId = str(body.chapterId);
          if (!projectId || (!pointId && !chapterId)) return fail(c, 400, "bad_request", "缺少参数");
          const rows = await rpc("lg_items_get", { p_user: user.id, p_project: projectId });
          const it = rows.find(r => r.id === (pointId || chapterId));
          if (!it || (pointId && it.kind !== "lk") || (chapterId && it.kind !== "lc")) return fail(c, 404, "not_found", "内容不存在");
          let j = one(await rpc("lg_job_latest", { p_user: user.id, p_project: projectId }));
          if (!j || j.status === "cancelled") return fail(c, 409, "no_job", "这个项目还没有生成任务");
          const gen = { ...(it.data.gen || {}) };
          if (pointId) gen.pending = true; else gen.pracPending = true;
          await putItems({ user_id: user.id }, [{ id: it.id, kind: it.kind, data: { ...it.data, gen } }]);
          if (j.phase === "done" || (j.phase === "content" && j.status !== "running")) j = await update(j, { phase: "content", status: "running", error: "", progress: { ...(j.progress || {}), step: "content", fails: 0 } }, true);
          if (j.status === "running") kick(j.id, ctx);
          return json(c, 200, { job: pub(j) });
        }
        default: return fail(c, 400, "bad_request", "不支持的操作");
      }
    } catch (e) {
      if (e.http) return fail(c, e.http, e.code || "error", e.message);
      log("error", body.action, String(e?.message || e), e.rpc || "");
      if (e.rpc && /42P01|42883|PGRST20[25]/.test(String(e.code || ""))) return fail(c, 503, "unavailable", "AI 生成服务暂不可用");
      return fail(c, 500, "server", "服务器错误");
    }
  };
}

// ---- 以下一节由构建脚本从 supabase/functions/ai-proxy/handler.js 原样复制 ----
// ---------- 自定义接口地址的网络安全检查（SSRF） ----------
// 只允许 https、默认端口、公网域名；DNS 解析出的每个地址都不能是内网、本机、链路本地、云服务元数据等保留地址
const BAD_HOST = /(^|\.)(localhost|local|internal|localdomain|home|lan|corp|intranet)$/;
function checkBaseUrl(base) {
  let u; try { u = new URL(base); } catch { return "接口地址无效"; }
  if (u.protocol !== "https:") return "接口地址须为 HTTPS";
  if (u.username || u.password) return "接口地址无效";
  if (u.port && u.port !== "443") return "接口地址须使用默认端口";
  if (u.search || u.hash) return "接口地址无效";
  const h = u.hostname.toLowerCase();
  if (!h.includes(".") || /^[0-9.]+$/.test(h) || h.startsWith("[") || h.includes(":") || BAD_HOST.test(h)) return "接口地址须为公网域名";
  return "";
}
// 解析域名的全部地址：A 和 AAAA 同时查。某一种「没有记录」(isNotFound) 算空；查询出错（超时、服务器故障等）向上抛，调用方按解析失败拒绝（#53）
async function resolveAll(host, resolveDns, isNotFound) {
  const one = t => Promise.resolve().then(() => resolveDns(host, t)).catch(e => { if (isNotFound(e)) return []; throw e; });
  const [a, b] = await Promise.all([one("A"), one("AAAA")]);
  return [...a, ...b];
}
function v4(ip) { const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip); return m ? m.slice(1).map(Number) : null; }
function isPublicIp(ip) {
  ip = String(ip || "").toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip); if (mapped) ip = mapped[1];
  const a = v4(ip);
  if (a) {
    const [x, y] = a;
    if (x === 0 || x === 10 || x === 127 || x >= 224) return false;
    if (x === 100 && y >= 64 && y <= 127) return false;   // 运营商级 NAT
    if (x === 169 && y === 254) return false;              // 链路本地（含云元数据 169.254.169.254）
    if (x === 172 && y >= 16 && y <= 31) return false;
    if (x === 192 && y === 168) return false;
    if (x === 192 && y === 0 && (a[2] === 0 || a[2] === 2)) return false;
    if (x === 198 && (y === 18 || y === 19)) return false;
    if (x === 198 && y === 51 && a[2] === 100) return false;
    if (x === 203 && y === 0 && a[2] === 113) return false;
    return true;
  }
  if (!ip.includes(":")) return false;
  if (ip === "::" || ip === "::1") return false;
  const first = parseInt(ip.split(":")[0] || "0", 16);
  if (!Number.isFinite(first) || first === 0) return false; // 0000::/8 保留（含 ::1、IPv4 映射/兼容地址的未压缩写法）
  if (first === 0x2002) return false;             // 6to4：地址里内嵌 IPv4，可能指向内网
  if ((first & 0xfe00) === 0xfc00) return false;  // fc00::/7 内网
  if ((first & 0xffc0) === 0xfe80) return false;  // fe80::/10 链路本地
  if ((first & 0xff00) === 0xff00) return false;  // 组播
  if (ip.startsWith("64:ff9b:") || ip.startsWith("2001:db8:") || ip.startsWith("::")) return false;
  return true;
}

// ---- 复制结束 ----

// 服务端密钥：新版项目在 SUPABASE_SECRET_KEYS（JSON，取 default），旧版在 SUPABASE_SERVICE_ROLE_KEY
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const admin = createClient(supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  internalKey: secretKey,
  checkBase: makeCheckBase({ checkBaseUrl, isPublicIp, resolve: host => resolveAll(host, (h, t) => Deno.resolveDns(h, t), e => e instanceof Deno.errors.NotFound) }),
  selfUrl: supabaseUrl + "/functions/v1/learn-gen",
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[learn-gen]", ...a),
});
Deno.serve(req => handle(req, { waitUntil: p => globalThis.EdgeRuntime?.waitUntil?.(p) ?? p }));

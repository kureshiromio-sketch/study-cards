// 由 tools/build-ai-proxy.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「ai-proxy」：AI 请求代发（密钥只在服务器端读取）。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）；
// GOOGLE_TRANSLATE_KEY（可选，机器翻译用，在 Edge Functions → Secrets 里设置；不设置时翻译接口返回「暂不可用」）。
// 部署设置：verify_jwt 必须为 false（见 supabase/config.toml；函数内部自己核对登录）。版本号：1f7fb9886bb9
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

// AI 代理（Supabase Edge Function「ai-proxy」的核心逻辑，不依赖 Deno，Node 测试直接 import）。
// 部署用的单文件 index.ts 由 tools/build-ai-proxy.mjs 从本文件生成：改这里之后重新生成，不要直接改 index.ts。
//
// 每个请求依次：来源检查（只是辅助，不当身份认证）→ 路径白名单 → 按来源 IP 限流（数据库计数，多实例共用）
// → 登录凭证格式和过期时间的快速检查 → 服务器端核对登录（Supabase Auth getUser）→ 按账号限流
// → 读请求体（上限 1 MB）→ 在服务器端取该账号的密钥 → 自定义地址的网络安全检查（DNS 解析后不许内网地址）
// → 占用一次额度（每小时 + 每日 + token + 并发，数据库里原子完成）→ 转发（不跟随跳转）→ 返回（含流式），过程中去掉密钥
// → 结束时记 token；网络失败、超时、上游出错时退还这一次。
// 密钥不出现在响应、日志和错误信息里。
// 路径（函数地址之后）：
//   POST /anthropic/v1/messages            → Anthropic Messages API（刷题用官方 SDK，把 baseURL 指到 …/ai-proxy/anthropic）
//   POST /p/<服务商>/chat/completions        → OpenAI 兼容接口（openai / deepseek / qwen / custom；custom 的地址随密钥保存在服务器）
//   GET  /p/deepseek/user/balance           → DeepSeek 余额查询（不计用量，单独限流）
//   POST /translate                         → 机器翻译（Google Cloud Translation，服务器端密钥；每账号和全部账号合计两层每日字符上限）
//   GET  /health                            → 部署检查（不需要登录）：返回版本号，用来确认部署的是哪个版本、网关没有拦截
const PROVIDER_BASE = {
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
};
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const GOOGLE_TRANSLATE = "https://translation.googleapis.com/language/translate/v2";
const LIMITS = {
  body: 1_000_000,          // 请求体上限（字节）
  response: 10_000_000,     // 响应上限（字节），超过就截断
  timeout: 150_000,         // 上游总超时（毫秒）
  inflight: 4,              // 同一账号同时进行中的 AI 请求数
  ipPerMin: 120,            // 每个来源 IP 每分钟请求数（登录核对之前）
  userPerMin: { ai: 60, balance: 10, translate: 60 }, // 每个账号每分钟请求数（含失败）
  translateItems: 100,
  translateChars: 5000,
};

// 去掉密钥和类似密钥的片段（用于错误信息：上游 401 时常把部分密钥写进错误文字）
function scrub(text, key) {
  let s = String(text ?? "");
  if (key) { s = s.split(key).join("（已隐藏）"); if (key.length > 12) for (const part of [key.slice(0, 12), key.slice(-8)]) s = s.split(part).join("（已隐藏）"); }
  return s.replace(/\b(sk|pk|ak|key)[-_][A-Za-z0-9_\-*.]{3,}/gi, "（已隐藏）").replace(/Bearer\s+\S+/gi, "Bearer （已隐藏）");
}

// 正常响应（JSON、流式）里只去掉这个密钥本身和它的末尾片段，不动其他内容（不能误改 AI 回答里的普通文字）
function keyPatterns(key) {
  if (!key) return [];
  const p = [key];
  if (key.length >= 24) p.push(key.slice(-12));
  return p;
}
function scrubExact(text, pats) { let s = text; for (const p of pats) s = s.split(p).join("[REDACTED]"); return s; }
// 流式去密钥：每段都留下最后 (最长片段长度 - 1) 个字符，和下一段拼起来再检查，密钥被切在两段之间也能去掉
function streamScrubber(pats) {
  const keep = Math.max(0, ...pats.map(p => p.length)) - 1;
  let carry = "";
  return {
    push(text) {
      const s = scrubExact(carry + text, pats);
      if (keep <= 0) { carry = ""; return s; }
      carry = s.slice(-keep); return s.slice(0, s.length - carry.length);
    },
    end() { const s = scrubExact(carry, pats); carry = ""; return s; },
  };
}

// 从 JSON 或流式（SSE）文本里累计 token 数
function tokenCounter() {
  let buf = "", total = 0, aIn = 0, aOut = 0;
  const seen = obj => {
    if (!obj || typeof obj !== "object") return;
    const u = obj.usage;
    if (u && typeof u === "object") {
      if (Number.isFinite(u.total_tokens)) total = Math.max(total, u.total_tokens);
      else if (Number.isFinite(u.prompt_tokens) || Number.isFinite(u.completion_tokens)) total = Math.max(total, (u.prompt_tokens || 0) + (u.completion_tokens || 0));
      if (Number.isFinite(u.input_tokens)) aIn = Math.max(aIn, u.input_tokens + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0));
      if (Number.isFinite(u.output_tokens)) aOut = Math.max(aOut, u.output_tokens);
    }
    if (obj.message?.usage) seen({ usage: obj.message.usage });
  };
  const line = l => { const t = l.trim(); if (!t.startsWith("data:")) return; const d = t.slice(5).trim(); if (!d || d === "[DONE]") return; try { seen(JSON.parse(d)); } catch {} };
  return {
    push(text) { buf += text; const parts = buf.split("\n"); buf = parts.pop(); parts.forEach(line); },
    json(text) { try { seen(JSON.parse(text)); } catch {} },
    end() { if (buf) line(buf); buf = ""; return Math.max(total, aIn + aOut); },
  };
}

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

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const LIMIT_MESSAGES = {
  daily: n => `已达到每日请求上限（${n} 次）`,
  hourly: n => `已达到每小时请求上限（${n} 次）`,
  tokens: n => `已达到每日 token 上限（${n}）`,
  busy: () => "同时进行的请求过多，请稍后再试",
};

function createHandler(deps) {
  const allowed = (deps.allowedOrigins || []).filter(Boolean);
  const log = deps.log || (() => {});
  const now = deps.now || (() => Date.now());
  const L = { ...LIMITS, ...(deps.limits || {}), userPerMin: { ...LIMITS.userPerMin, ...(deps.limits?.userPerMin || {}) } };
  const cors = req => {
    const origin = req.headers.get("origin") || "";
    const ok = !allowed.length || allowed.includes(origin);
    return {
      ok,
      headers: {
        "access-control-allow-origin": ok ? origin || "*" : "null",
        "access-control-allow-methods": "POST, GET, OPTIONS",
        "access-control-allow-headers": req.headers.get("access-control-request-headers") || "authorization, apikey, content-type, x-client-info, anthropic-version, anthropic-beta",
        "access-control-max-age": "600",
        vary: "origin",
        "x-content-type-options": "nosniff",
      },
    };
  };
  const reply = (c, status, code, message, extra = {}) => new Response(JSON.stringify({ error: { code, message, ...extra } }), { status, headers: { ...c.headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

  function route(method, path) {
    let m;
    if (method === "POST" && path === "/anthropic/v1/messages") return { kind: "ai", provider: "claude", url: () => ANTHROPIC, count: true };
    if (method === "POST" && (m = /^\/p\/(openai|deepseek|qwen|custom)\/chat\/completions$/.exec(path))) return { kind: "ai", provider: m[1], url: base => base + "/chat/completions", count: true };
    if (method === "GET" && path === "/p/deepseek/user/balance") return { kind: "balance", provider: "deepseek", url: () => "https://api.deepseek.com/user/balance", count: false };
    if (method === "POST" && path === "/translate") return { kind: "translate" };
    if (method === "GET" && path === "/health") return { kind: "health" };
    return null;
  }
  const one = d => (Array.isArray(d) ? d[0] : d);
  // 限流：数据库计数（多实例共用）。数据库出错时拒绝（不静默放行）
  async function hit(key, limit) {
    const { data, error } = await deps.rpc("ai_rate_hit", { p_key: key, p_limit: limit, p_window_s: 60 });
    if (error) { log("rate limit failed", scrub(error.message)); return null; }
    return data === true || one(data) === true || one(data)?.ai_rate_hit === true;
  }

  return async function handle(req, ctx = {}) {
    const c = cors(req);
    const url = new URL(req.url);
    const i = url.pathname.indexOf("/ai-proxy");
    const path = i >= 0 ? url.pathname.slice(i + "/ai-proxy".length) : url.pathname;
    if (req.method === "OPTIONS") return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    const r = route(req.method, path);
    if (r?.kind === "health") return new Response(JSON.stringify({ ok: true, build: deps.build || "dev" }), { status: 200, headers: { ...c.headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    if (!c.ok) return reply(c, 403, "origin", "不允许的来源");
    if (!r) return reply(c, 404, "not_found", "不支持的请求");

    // 按来源 IP 限流（登录核对之前，挡住大量无效请求对登录服务的消耗）
    // 来源 IP：优先用 Cloudflare / 网关写入的头（客户端改不了）；x-forwarded-for 的第一项可能被客户端伪造，只作最后备用
    const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
    const ipOk = await hit("ip:" + (await sha256Hex("ai-proxy:" + ip)).slice(0, 32), L.ipPerMin);
    if (ipOk === null) return reply(c, 503, "server", "服务暂不可用");
    if (!ipOk) return reply(c, 429, "rate", "请求过于频繁，请稍后再试");

    // 身份认证：只认服务器核对过的登录凭证；用户编号只取自核对结果
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!quickTokenCheck(token, Math.floor(now() / 1000))) return reply(c, 401, "auth", "请先登录");
    let user = null;
    try { user = await deps.getUser(token); } catch (e) { log("auth error", scrub(e?.message || e)); }
    if (!user?.id || user.is_anonymous) return reply(c, 401, "auth", "请先登录");

    const uOk = await hit("u:" + user.id + ":" + r.kind, L.userPerMin[r.kind] || 60);
    if (uOk === null) return reply(c, 503, "server", "服务暂不可用");
    if (!uOk) return reply(c, 429, "rate", "请求过于频繁，请稍后再试");

    let body = null;
    if (req.method === "POST") {
      const len = Number(req.headers.get("content-length") || 0);
      if (len > L.body) return reply(c, 413, "too_large", "请求内容过长");
      let text;
      try { text = await readLimited(req, L.body); }
      catch (e) { if (e?.tooLarge) return reply(c, 413, "too_large", "请求内容过长"); return reply(c, 400, "bad_json", "请求格式错误"); }
      try { body = JSON.parse(text); } catch { return reply(c, 400, "bad_json", "请求格式错误"); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return reply(c, 400, "bad_json", "请求格式错误");
    }

    if (r.kind === "translate") return translate(c, user, body);

    const { data: keyRows, error: keyErr } = await deps.rpc("ai_key_get", { p_user: user.id, p_provider: r.provider });
    if (keyErr) { log("key lookup failed", scrub(keyErr.message)); return reply(c, 500, "server", "服务器错误"); }
    const row = one(keyRows);
    const key = row?.key || "";
    if (!key) return reply(c, 400, "no_key", "未设置 API 密钥");
    const base = (r.provider === "custom" ? row.base || "" : PROVIDER_BASE[r.provider] || "").replace(/\/+$/, "");
    if (r.provider === "custom") {
      if (!base) return reply(c, 400, "no_base", "未设置接口地址");
      const bad = checkBaseUrl(base);
      if (bad) return reply(c, 400, "bad_base", bad);
      if (deps.resolve) {
        let ips = [];
        try { ips = await deps.resolve(new URL(base).hostname); } catch (e) { log("dns failed", scrub(e?.message || e, key)); }
        if (!ips.length) return reply(c, 502, "upstream", "无法连接 AI 服务");
        if (!ips.every(isPublicIp)) return reply(c, 400, "bad_base", "接口地址须为公网地址");
      }
    }

    let res = null;
    if (r.count) {
      const { data: u, error: uErr } = await deps.rpc("ai_usage_begin", { p_user: user.id, p_max_inflight: L.inflight });
      if (uErr) { log("usage failed", scrub(uErr.message, key)); return reply(c, 500, "server", "服务器错误"); }
      const ur = one(u);
      if (!ur?.ok) {
        const why = ur?.reason || "daily";
        const n = why === "hourly" ? ur?.hourly_requests : why === "tokens" ? ur?.daily_tokens : ur?.daily_requests;
        return reply(c, 429, "limit", (LIMIT_MESSAGES[why] || LIMIT_MESSAGES.daily)(n ?? 0), { reason: why, requests: ur?.requests ?? null, hour_requests: ur?.hour_requests ?? null, tokens: ur?.tokens ?? null });
      }
      res = ur.res || null;
    }
    // 结束：记 token；失败退还。同一请求只结束一次；记账失败重试一次并写日志（不会让上限失效：占用在请求前已经计入）
    let ended = false;
    const end = (ok, tokens) => {
      if (ended || !r.count) return null; ended = true;
      const args = { p_user: user.id, p_res: res, p_ok: ok, p_tokens: tokens || 0 };
      const call = () => deps.rpc("ai_usage_end", args).then(x => { if (x?.error) throw x.error; });
      return call().catch(() => call()).catch(e => log("usage end failed", scrub(e?.message || e, key)));
    };
    const later = p => { if (p) ctx.waitUntil ? ctx.waitUntil(p) : p; };

    const headers = { "content-type": "application/json" };
    if (r.provider === "claude") {
      headers["x-api-key"] = key;
      headers["anthropic-version"] = req.headers.get("anthropic-version") || "2023-06-01";
      const beta = req.headers.get("anthropic-beta"); if (beta && /^[A-Za-z0-9,._-]+$/.test(beta)) headers["anthropic-beta"] = beta;
    } else headers.authorization = "Bearer " + key;

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), L.timeout);
    req.signal?.addEventListener?.("abort", () => ac.abort());
    let up;
    try {
      up = await deps.fetch(r.url(base), { method: req.method, headers, body: body ? JSON.stringify(body) : undefined, signal: ac.signal, redirect: "manual" });
    } catch (e) {
      clearTimeout(timer);
      log("upstream fetch failed", scrub(e?.message || e, key));
      await end(false, 0);
      return reply(c, 502, "upstream", ac.signal.aborted ? "AI 服务响应超时" : "无法连接 AI 服务");
    }
    if (up.status >= 300 && up.status < 400) {
      clearTimeout(timer); try { await up.body?.cancel(); } catch {}
      await end(false, 0);
      return reply(c, 502, "upstream", "AI 服务返回了跳转，已拒绝");
    }
    if (!up.ok) {
      clearTimeout(timer);
      let msg = ""; try { const t = await up.text(); try { const j = JSON.parse(t); msg = j.error?.message || j.message || t; } catch { msg = t; } } catch {}
      await end(false, 0);
      return reply(c, up.status, "upstream", scrub(String(msg).slice(0, 500), key), { status: up.status });
    }
    const pats = keyPatterns(key);
    const outHeaders = { ...c.headers, "content-type": up.headers.get("content-type") || "application/json", "cache-control": "no-store" };
    const counter = tokenCounter();
    const isStream = up.body && /event-stream/.test(outHeaders["content-type"]);
    if (!isStream) {
      let t;
      try { t = await readLimited(up, L.response); }
      catch (e) { clearTimeout(timer); log("upstream read failed", scrub(e?.message || e, key)); await end(false, 0); return reply(c, 502, "upstream", e?.tooLarge ? "AI 服务返回内容过长" : ac.signal.aborted ? "AI 服务响应超时" : "无法连接 AI 服务"); }
      clearTimeout(timer); counter.json(t);
      later(end(true, counter.end()));
      return new Response(scrubExact(t, pats), { status: up.status, headers: outHeaders });
    }
    // 流式：逐段转发，去掉密钥；超过响应上限就结束；客户端取消、上游中断都会记账
    const reader = up.body.getReader();
    const dec = new TextDecoder(), enc = new TextEncoder();
    const sc = streamScrubber(pats);
    let bytes = 0;
    const finish = () => { clearTimeout(timer); later(end(true, counter.end())); };
    const stream = new ReadableStream({
      async pull(ctrl) {
        let chunk;
        try { chunk = await reader.read(); }
        catch (e) { log("stream failed", scrub(e?.message || e, key)); const tail = sc.end(); if (tail) ctrl.enqueue(enc.encode(tail)); finish(); ctrl.error(new Error("stream interrupted")); return; }
        if (chunk.done) { const t = dec.decode(); counter.push(t); const tail = sc.push(t) + sc.end(); if (tail) ctrl.enqueue(enc.encode(tail)); finish(); ctrl.close(); return; }
        bytes += chunk.value.byteLength;
        if (bytes > L.response) { try { await reader.cancel(); } catch {} const tail = sc.end(); if (tail) ctrl.enqueue(enc.encode(tail)); finish(); ctrl.close(); return; }
        const text = dec.decode(chunk.value, { stream: true }); counter.push(text);
        const out = sc.push(text); if (out) ctrl.enqueue(enc.encode(out));
      },
      async cancel() { try { await reader.cancel(); } catch {} ac.abort(); finish(); },
    });
    return new Response(stream, { status: up.status, headers: outHeaders });
  };

  async function readLimited(res, max) {
    if (!res.body) return await res.text();
    const reader = res.body.getReader(); const dec = new TextDecoder(); let n = 0, s = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return s + dec.decode();
      n += value.byteLength;
      if (n > max) { try { await reader.cancel(); } catch {} throw Object.assign(new Error("too large"), { tooLarge: true }); }
      s += dec.decode(value, { stream: true });
    }
  }

  // 机器翻译：服务器端密钥（deps.translateKey），按账号每日字符上限；失败退还字符数
  async function translate(c, user, body) {
    if (!deps.translateKey) return reply(c, 503, "unavailable", "翻译服务暂不可用");
    const q = body.q, target = body.target, source = body.source;
    if (!Array.isArray(q) || !q.length || q.length > L.translateItems || !q.every(s => typeof s === "string")) return reply(c, 400, "bad_json", "请求格式错误");
    if (typeof target !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(target)) return reply(c, 400, "bad_json", "目标语言无效");
    if (source != null && (typeof source !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(source))) return reply(c, 400, "bad_json", "源语言无效");
    const chars = q.reduce((n, s) => n + s.length, 0);
    if (chars > L.translateChars) return reply(c, 413, "too_large", "请求内容过长");
    const { data: u, error: uErr } = await deps.rpc("ai_translate_use", { p_user: user.id, p_chars: chars });
    if (uErr) { log("translate usage failed", scrub(uErr.message, deps.translateKey)); return reply(c, 500, "server", "服务器错误"); }
    const ur = one(u);
    if (!ur?.ok) return ur?.reason === "total"
      ? reply(c, 429, "limit", "翻译服务今日额度已用完", { reason: "chars_total" })   // 所有账号合计的每日上限（费用保护）
      : reply(c, 429, "limit", `已达到每日翻译上限（${ur?.daily_chars ?? 0} 字符）`, { reason: "chars" });
    const refund = () => deps.rpc("ai_translate_use", { p_user: user.id, p_chars: -chars }).then(() => {}, e => log("translate refund failed", scrub(e?.message || e, deps.translateKey)));
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 30_000);
    let up;
    try {
      up = await deps.fetch(GOOGLE_TRANSLATE, {
        method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": deps.translateKey }, redirect: "manual", signal: ac.signal,
        body: JSON.stringify({ q, target, ...(source ? { source } : {}), format: "text" }),
      });
    } catch (e) { clearTimeout(timer); log("translate fetch failed", scrub(e?.message || e, deps.translateKey)); await refund(); return reply(c, 502, "upstream", ac.signal.aborted ? "翻译服务响应超时" : "无法连接翻译服务"); }
    let j = null; try { j = JSON.parse(await readLimited(up, L.response)); } catch {}
    clearTimeout(timer);
    const list = j?.data?.translations;
    if (!up.ok || !Array.isArray(list) || list.length !== q.length) {
      await refund();
      const msg = scrub(String(j?.error?.message || "").slice(0, 300), deps.translateKey);
      return reply(c, up.ok ? 502 : up.status, "upstream", "翻译服务错误" + (msg ? "：" + msg : ""), { status: up.status });
    }
    const out = list.map(t => String(t?.translatedText ?? ""));
    return new Response(JSON.stringify({ translations: out }), { status: 200, headers: { ...c.headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
}

// 服务端密钥：新版项目在 SUPABASE_SECRET_KEYS（JSON，取 default），旧版在 SUPABASE_SERVICE_ROLE_KEY
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(Deno.env.get("SUPABASE_URL"), secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  resolve: host => resolveAll(host, (h, t) => Deno.resolveDns(h, t), e => e instanceof Deno.errors.NotFound),
  translateKey: Deno.env.get("GOOGLE_TRANSLATE_KEY") || "",
  build: "1f7fb9886bb9",
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[ai-proxy]", ...a),
});
Deno.serve(req => handle(req, { waitUntil: p => globalThis.EdgeRuntime?.waitUntil?.(p) ?? p }));

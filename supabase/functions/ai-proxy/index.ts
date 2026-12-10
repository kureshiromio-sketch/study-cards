// 由 tools/build-ai-proxy.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「ai-proxy」：AI 请求代发（密钥只在服务器端读取）。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）。
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

// AI 代理（Supabase Edge Function「ai-proxy」的核心逻辑，不依赖 Deno，Node 测试直接 import）。
// 部署用的单文件 index.ts 由 tools/build-ai-proxy.mjs 从本文件生成：改这里之后重新生成。
//
// App 带登录凭证请求本函数；本函数核对用户 → 检查并占用当日额度 → 在服务器端取该用户的密钥 → 转发给 AI 服务商 → 原样（含流式）返回。
// 密钥不出现在响应、日志和错误信息里：上游的错误文字先去掉密钥和类似密钥的片段再返回。
// 路径（函数地址之后）：
//   POST /anthropic/v1/messages            → Anthropic Messages API（刷题用官方 SDK，把 baseURL 指到 …/ai-proxy/anthropic）
//   POST /p/<服务商>/chat/completions        → OpenAI 兼容接口（openai / deepseek / qwen / custom；custom 的地址随密钥保存在服务器）
//   GET  /p/deepseek/user/balance           → DeepSeek 余额查询（不计用量）
// 以后知万物的云端功能可以在 ROUTES 里加路径，复用同一套登录核对、额度和密钥。
const PROVIDER_BASE = {
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
};
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const MAX_BODY = 1_000_000;
const TIMEOUT = 150_000;

// 去掉密钥和类似密钥的片段（上游 401 时常把部分密钥写进错误信息）
function scrub(text, key) {
  let s = String(text ?? "");
  if (key) { s = s.split(key).join("（已隐藏）"); if (key.length > 12) for (const part of [key.slice(0, 12), key.slice(-8)]) s = s.split(part).join("（已隐藏）"); }
  return s.replace(/\b(sk|pk|ak|key)[-_][A-Za-z0-9_\-*.]{3,}/gi, "（已隐藏）").replace(/Bearer\s+\S+/gi, "Bearer （已隐藏）");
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

function createHandler(deps) {
  const allowed = (deps.allowedOrigins || []).filter(Boolean);
  const log = deps.log || (() => {});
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
      },
    };
  };
  const reply = (c, status, code, message, extra = {}) => new Response(JSON.stringify({ error: { code, message, ...extra } }), { status, headers: { ...c.headers, "content-type": "application/json; charset=utf-8" } });

  function route(method, path) {
    let m;
    if (method === "POST" && path === "/anthropic/v1/messages") return { provider: "claude", url: () => ANTHROPIC, count: true };
    if (method === "POST" && (m = /^\/p\/(openai|deepseek|qwen|custom)\/chat\/completions$/.exec(path))) return { provider: m[1], url: base => base + "/chat/completions", count: true };
    if (method === "GET" && path === "/p/deepseek/user/balance") return { provider: "deepseek", url: () => "https://api.deepseek.com/user/balance", count: false };
    return null;
  }

  return async function handle(req, ctx = {}) {
    const c = cors(req);
    if (req.method === "OPTIONS") return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    if (!c.ok) return reply(c, 403, "origin", "不允许的来源");
    const url = new URL(req.url);
    const i = url.pathname.indexOf("/ai-proxy");
    const path = i >= 0 ? url.pathname.slice(i + "/ai-proxy".length) : url.pathname;
    const r = route(req.method, path);
    if (!r) return reply(c, 404, "not_found", "不支持的请求");

    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    let user = null;
    try { user = token ? await deps.getUser(token) : null; } catch (e) { log("auth error", String(e?.message || e)); }
    if (!user?.id) return reply(c, 401, "auth", "请先登录");

    let body = null;
    if (req.method === "POST") {
      const text = await req.text();
      if (text.length > MAX_BODY) return reply(c, 413, "too_large", "请求内容过长");
      try { body = JSON.parse(text); } catch { return reply(c, 400, "bad_json", "请求格式错误"); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return reply(c, 400, "bad_json", "请求格式错误");
    }

    const { data: keyRows, error: keyErr } = await deps.rpc("ai_key_get", { p_user: user.id, p_provider: r.provider });
    if (keyErr) { log("key lookup failed", scrub(keyErr.message)); return reply(c, 500, "server", "服务器错误"); }
    const row = Array.isArray(keyRows) ? keyRows[0] : keyRows;
    const key = row?.key || "";
    if (!key) return reply(c, 400, "no_key", "未设置 API 密钥");
    const base = (r.provider === "custom" ? row.base || "" : PROVIDER_BASE[r.provider] || "").replace(/\/+$/, "");
    if (r.provider === "custom" && !/^https:\/\//.test(base)) return reply(c, 400, "no_base", "未设置接口地址");

    if (r.count) {
      const { data: u, error: uErr } = await deps.rpc("ai_usage_begin", { p_user: user.id });
      if (uErr) { log("usage failed", scrub(uErr.message, key)); return reply(c, 500, "server", "服务器错误"); }
      const ur = Array.isArray(u) ? u[0] : u;
      if (!ur?.ok) {
        const msg = ur?.daily_tokens > 0 && ur.tokens >= ur.daily_tokens ? `已达到每日用量上限（${ur.daily_tokens} tokens）` : `已达到每日请求上限（${ur?.daily_requests ?? 0} 次）`;
        return reply(c, 429, "limit", msg, { requests: ur?.requests ?? null, tokens: ur?.tokens ?? null });
      }
    }

    const headers = { "content-type": "application/json" };
    if (r.provider === "claude") {
      headers["x-api-key"] = key;
      headers["anthropic-version"] = req.headers.get("anthropic-version") || "2023-06-01";
      const beta = req.headers.get("anthropic-beta"); if (beta) headers["anthropic-beta"] = beta;
    } else headers.authorization = "Bearer " + key;

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT);
    req.signal?.addEventListener?.("abort", () => ac.abort());
    let up;
    try {
      up = await deps.fetch(r.url(base), { method: req.method, headers, body: body ? JSON.stringify(body) : undefined, signal: ac.signal });
    } catch (e) {
      clearTimeout(timer);
      log("upstream fetch failed", scrub(e?.message || e, key));
      return reply(c, 502, "upstream", ac.signal.aborted ? "AI 服务响应超时" : "无法连接 AI 服务");
    }
    if (!up.ok) {
      clearTimeout(timer);
      let msg = ""; try { const t = await up.text(); try { const j = JSON.parse(t); msg = j.error?.message || j.message || t; } catch { msg = t; } } catch {}
      return reply(c, up.status, "upstream", scrub(String(msg).slice(0, 500), key), { status: up.status });
    }
    const outHeaders = { ...c.headers, "content-type": up.headers.get("content-type") || "application/json", "cache-control": "no-store" };
    const counter = tokenCounter();
    const record = () => { const n = counter.end(); if (r.count && n > 0) return deps.rpc("ai_usage_add_tokens", { p_user: user.id, p_tokens: n }).then(() => {}, e => log("token record failed", scrub(e?.message || e, key))); };
    if (!up.body || !/event-stream/.test(outHeaders["content-type"])) {
      const t = await up.text(); clearTimeout(timer); counter.json(t);
      const p = record(); if (p) ctx.waitUntil ? ctx.waitUntil(p) : await p;
      return new Response(t, { status: up.status, headers: outHeaders });
    }
    const dec = new TextDecoder();
    const ts = new TransformStream({
      transform(chunk, ctrl) { counter.push(dec.decode(chunk, { stream: true })); ctrl.enqueue(chunk); },
      flush() { clearTimeout(timer); counter.push(dec.decode()); const p = record(); if (p) ctx.waitUntil ? ctx.waitUntil(p) : p; },
    });
    return new Response(up.body.pipeThrough(ts), { status: up.status, headers: outHeaders });
  };
}

// 服务端密钥：新版项目在 SUPABASE_SECRET_KEYS（JSON，取 default），旧版在 SUPABASE_SERVICE_ROLE_KEY
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(Deno.env.get("SUPABASE_URL"), secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[ai-proxy]", ...a),
});
Deno.serve(req => handle(req, { waitUntil: p => globalThis.EdgeRuntime?.waitUntil?.(p) ?? p }));

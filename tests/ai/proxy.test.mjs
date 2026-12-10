// AI 代理核心逻辑（supabase/functions/ai-proxy/handler.js）单元测试：Node 22 自带 Request/Response/ReadableStream。
// 登录核对、数据库函数、上游 AI 服务都是模拟的；真实 Deno 运行见 tests/ai/deno-run.sh。
import { createHandler, scrub, tokenCounter } from "../../supabase/functions/ai-proxy/handler.js";
const KEY = "sk-proj-REALSECRET-abcdef123456";
let pass = 0, fail = 0;
const ok = (id, cond, info = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${id}  ${info}`); cond ? pass++ : fail++; };
const ORIGIN = "https://kureshiromio-sketch.github.io";
function setup(over = {}) {
  const st = { calls: [], upstream: [], logs: [], usage: { requests: 0, tokens: 0 }, limit: 5, keys: { openai: { key: KEY }, claude: { key: "sk-ant-CLAUDE-secret-777" }, deepseek: { key: "sk-deepseek-secret-444" }, custom: { key: "sk-custom-zzz-999", base: "https://llm.example.com/v1" } }, ...over };
  const deps = {
    allowedOrigins: [ORIGIN],
    log: (...a) => st.logs.push(a.join(" ")),
    getUser: async t => (t === "good" ? { id: "u1" } : null),
    rpc: async (fn, a) => {
      st.calls.push([fn, a]);
      if (fn === "ai_key_get") { const k = st.keys[a.p_provider]; return { data: k ? [{ key: k.key, base: k.base || null }] : [], error: null }; }
      if (fn === "ai_usage_begin") { if (st.usage.requests >= st.limit) return { data: [{ ok: false, requests: st.usage.requests, tokens: st.usage.tokens, daily_requests: st.limit, daily_tokens: 0 }] }; st.usage.requests++; return { data: [{ ok: true }] }; }
      if (fn === "ai_usage_add_tokens") { st.usage.tokens += a.p_tokens; return { data: null }; }
    },
    fetch: async (url, o) => { st.upstream.push({ url, ...o }); return st.respond ? st.respond(url, o) : new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { headers: { "content-type": "application/json" } }); },
  };
  return { st, handle: createHandler(deps) };
}
const FN = "https://x.supabase.co/functions/v1/ai-proxy";
const req = (path, { method = "POST", token = "good", body = { model: "m", messages: [] }, origin = ORIGIN, headers = {} } = {}) =>
  new Request(FN + path, { method, headers: { origin, ...(token ? { authorization: "Bearer " + token } : {}), "content-type": "application/json", ...headers }, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined });
const j = async r => { try { return JSON.parse(await r.text()); } catch { return null; } };

{ const { st, handle } = setup(); const r = await handle(req("/p/openai/chat/completions", { token: "" })); const b = await j(r);
  ok("P01", r.status === 401 && b.error.message === "请先登录" && st.upstream.length === 0, `status=${r.status}`); }
{ const { st, handle } = setup(); const r = await handle(req("/p/openai/chat/completions", { token: "forged" }));
  ok("P02 伪造/过期凭证被拒绝", r.status === 401 && st.upstream.length === 0); }
{ const { st, handle } = setup(); const w = []; const r = await handle(req("/p/openai/chat/completions"), { waitUntil: p => w.push(p) }); await Promise.all(w); const t = await r.text(); const up = st.upstream[0];
  ok("P03 正常请求：密钥只在发往服务商的请求头里，响应里没有", r.status === 200 && up.url === "https://api.openai.com/v1/chat/completions" && up.headers.authorization === "Bearer " + KEY && !t.includes(KEY), up.url);
  ok("P04 记录用量：1 次、15 tokens", st.usage.requests === 1 && st.usage.tokens === 15, JSON.stringify(st.usage));
  ok("P05 CORS 只回应允许的来源", r.headers.get("access-control-allow-origin") === ORIGIN); }
{ const { st, handle } = setup(); const r = await handle(req("/p/openai/chat/completions", { origin: "https://evil.example" }));
  ok("P06 其他网站来源被拒绝，不转发", r.status === 403 && st.upstream.length === 0); }
{ const { handle } = setup(); const r = await handle(new Request(FN + "/p/openai/chat/completions", { method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-headers": "authorization,x-stainless-os" } }));
  ok("P07 预检请求：204，允许 SDK 的自定义请求头", r.status === 204 && /x-stainless-os/.test(r.headers.get("access-control-allow-headers"))); }
{ const { st, handle } = setup({ keys: {} }); const r = await handle(req("/p/openai/chat/completions")); const b = await j(r);
  ok("P08 没有密钥：400「未设置 API 密钥」，不占用额度", r.status === 400 && b.error.code === "no_key" && st.usage.requests === 0 && st.upstream.length === 0); }
{ const { st, handle } = setup({ limit: 2 }); const s = [];
  for (let i = 0; i < 3; i++) s.push((await handle(req("/p/openai/chat/completions"))).status);
  const b = await j(await handle(req("/p/openai/chat/completions")));
  ok("P09 每日上限 2：第 3 次 429，提示上限，不转发", s.join() === "200,200,429" && /每日请求上限（2 次）/.test(b.error.message) && st.upstream.length === 2, s.join()); }
{ const { st, handle } = setup(); st.respond = () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY.slice(0, 12)}********${KEY.slice(-4)}. You can find your API key at ...` } }), { status: 401 });
  const r = await handle(req("/p/openai/chat/completions")); const t = await r.text();
  ok("P10 上游 401 错误信息里的密钥片段被去掉", r.status === 401 && !t.includes(KEY.slice(0, 12)) && !t.includes("REALSECRET") && /已隐藏/.test(t), t.slice(0, 160)); }
{ const { st, handle } = setup(); st.respond = () => { throw new Error("connect ECONNREFUSED " + KEY); };
  const r = await handle(req("/p/openai/chat/completions")); const t = await r.text();
  ok("P11 连不上服务商：502，日志和响应都没有密钥", r.status === 502 && !t.includes(KEY) && !st.logs.join().includes(KEY) && !st.logs.join().includes("REALSECRET"), st.logs.join()); }
{ const { st, handle } = setup();
  const sse = ['data: {"choices":[{"delta":{"content":"你"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":20,"comp', 'letion_tokens":7,"total_tokens":27}}\n\ndata: [DONE]\n\n'];
  st.respond = () => new Response(new ReadableStream({ start(c) { for (const s of sse) c.enqueue(new TextEncoder().encode(s)); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
  const w = []; const r = await handle(req("/p/deepseek/chat/completions", { body: { model: "deepseek-chat", stream: true, messages: [] } }), { waitUntil: p => w.push(p) });
  const t = await r.text(); await Promise.all(w);
  ok("P12 流式返回原样转发；跨块的用量也能统计（27 tokens）", t === sse.join("") && st.usage.tokens === 27 && st.upstream[0].url === "https://api.deepseek.com/v1/chat/completions", `tokens=${st.usage.tokens}`); }
{ const { st, handle } = setup();
  const sse = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":40}}\n\n';
  st.respond = () => new Response(sse, { headers: { "content-type": "text/event-stream" } });
  const w = []; const r = await handle(req("/anthropic/v1/messages", { headers: { "anthropic-version": "2023-06-01", "anthropic-beta": "server-side-fallback-2026-07-01", "x-api-key": "proxy" } }), { waitUntil: p => w.push(p) });
  await r.text(); await Promise.all(w); const h = st.upstream[0].headers;
  ok("P13 Claude：换成服务器端密钥（不用 App 传来的 x-api-key），带上版本和 beta 头", h["x-api-key"] === "sk-ant-CLAUDE-secret-777" && h["anthropic-beta"] === "server-side-fallback-2026-07-01" && !h.authorization, JSON.stringify(Object.keys(h)));
  ok("P14 Claude 用量 = 输入 100 + 输出 40", st.usage.tokens === 140, `tokens=${st.usage.tokens}`); }
{ const { st, handle } = setup(); await handle(req("/p/custom/chat/completions"));
  ok("P15 其他接口：用服务器端保存的地址，不接受 App 指定", st.upstream[0].url === "https://llm.example.com/v1/chat/completions"); }
{ const { st, handle } = setup(); const r1 = await handle(req("/p/openai/models", { method: "GET" })); const r2 = await handle(req("/p/evil/chat/completions")); const r3 = await handle(req("/../p/openai/chat/completions"));
  ok("P16 只开放三类路径，其他一律 404", r1.status === 404 && r2.status === 404 && r3.status === 404 && st.upstream.length === 0, `${r1.status} ${r2.status} ${r3.status}`); }
{ const { st, handle } = setup(); const r = await handle(req("/p/deepseek/user/balance", { method: "GET" }));
  ok("P17 DeepSeek 余额查询经代理、不占额度", r.status === 200 && st.upstream[0].url === "https://api.deepseek.com/user/balance" && st.usage.requests === 0); }
{ const { handle } = setup(); const r = await handle(req("/p/openai/chat/completions", { body: "x".repeat(1_000_001) }));
  const r2 = await handle(req("/p/openai/chat/completions", { body: "not json" }));
  ok("P18 超大请求 413、非 JSON 400", r.status === 413 && r2.status === 400); }
{ const { st, handle } = setup(); await handle(req("/p/openai/chat/completions", { headers: { cookie: "a=b", "x-forwarded-for": "1.2.3.4" } }));
  const h = st.upstream[0].headers;
  ok("P19 不把 App 的登录凭证、Cookie 等转给服务商", Object.keys(h).sort().join() === "authorization,content-type" && h.authorization === "Bearer " + KEY); }
ok("P20 scrub：各种密钥写法都被去掉", !/sk-|secret|abc/i.test(scrub("bad key sk-ant-api03-XYZ and Bearer abc.def key_live_123456", "zzz")), scrub("bad key sk-ant-api03-XYZ and Bearer abc.def key_live_123456", "zzz"));
{ const c = tokenCounter(); c.json('{"usage":{"prompt_tokens":3,"completion_tokens":4}}'); ok("P21 没有 total_tokens 时用输入+输出", c.end() === 7); }
console.log(`SUMMARY {"PASS":${pass},"FAIL":${fail}}`);
process.exit(fail ? 1 : 0);

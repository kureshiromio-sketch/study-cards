// AI 代理核心逻辑（supabase/functions/ai-proxy/handler.js）单元测试：Node 22 自带 Request/Response/ReadableStream。
// 登录核对、数据库函数、上游 AI 服务都是模拟的；真实 Deno 运行见 tests/ai/deno-run.sh。
import { createHandler, scrub, tokenCounter, streamScrubber, keyPatterns, checkBaseUrl, isPublicIp, quickTokenCheck, resolveAll } from "../../supabase/functions/ai-proxy/handler.js";
const KEY = "sk-proj-REALSECRET-abcdef123456";
let pass = 0, fail = 0;
const ok = (id, cond, info = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${id}  ${info}`); cond ? pass++ : fail++; };
const ORIGIN = "https://kureshiromio-sketch.github.io";
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (claims = {}) => `${b64u({ alg: "ES256" })}.${b64u({ sub: "u1", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}.c2ln`;
const GOOD = jwt(), FORGED = jwt({ sub: "u2" }), ANONJWT = jwt({ sub: "anon1" });
// 模拟数据库：限流计数、每日/每小时上限、进行中记录（退还）
function setup(over = {}) {
  const st = { calls: [], upstream: [], logs: [], usage: { requests: 0, tokens: 0, hour: 0, chars: 0 }, limit: 5, hourly: 400, inflight: new Map(), maxInflight: null, rate: new Map(), rateLimit: {}, keys: { openai: { key: KEY }, claude: { key: "sk-ant-CLAUDE-secret-777" }, deepseek: { key: "sk-deepseek-secret-444" }, custom: { key: "sk-custom-zzz-999", base: "https://llm.example.com/v1" } }, dns: { "llm.example.com": ["93.184.216.34"] }, ...over };
  let seq = 0;
  const deps = {
    allowedOrigins: [ORIGIN],
    log: (...a) => st.logs.push(a.join(" ")),
    getUser: async t => (t === GOOD ? { id: "u1" } : t === ANONJWT ? { id: "anon1", is_anonymous: true } : null),
    resolve: over.resolve || (async h => st.dns[h] || []),
    translateKey: over.translateKey ?? "GOOGLE-TRANSLATE-KEY-123456789",
    limits: over.limits,
    rpc: async (fn, a) => {
      st.calls.push([fn, a]);
      if (st.dbDown) return { data: null, error: { message: "db down" } };
      if (fn === "ai_rate_hit") { const n = (st.rate.get(a.p_key) || 0) + 1; st.rate.set(a.p_key, n); return { data: n <= (st.rateLimit[a.p_key.split(":")[0] === "ip" ? "ip" : a.p_key.split(":").pop()] ?? a.p_limit), error: null }; }
      if (fn === "ai_key_get") { const k = st.keys[a.p_provider]; return { data: k ? [{ key: k.key, base: k.base || null }] : [], error: null }; }
      if (fn === "ai_usage_begin") {
        st.maxInflight = a.p_max_inflight;
        const base = { requests: st.usage.requests, tokens: st.usage.tokens, daily_requests: st.limit, daily_tokens: 0, hour_requests: st.usage.hour, hourly_requests: st.hourly };
        if (st.usage.requests >= st.limit) return { data: [{ ok: false, reason: "daily", ...base }] };
        if (st.usage.hour >= st.hourly) return { data: [{ ok: false, reason: "hourly", ...base }] };
        if (st.inflight.size >= a.p_max_inflight) return { data: [{ ok: false, reason: "busy", ...base }] };
        st.usage.requests++; st.usage.hour++; const res = "r" + ++seq; st.inflight.set(res, true); return { data: [{ ok: true, res }] };
      }
      if (fn === "ai_usage_end") { if (!st.inflight.delete(a.p_res)) return { data: false }; if (!a.p_ok) { st.usage.requests--; st.usage.hour--; } st.usage.tokens += a.p_tokens; st.ended = (st.ended || 0) + 1; return { data: true }; }
      if (fn === "ai_translate_use") { if (a.p_chars > 0 && st.totalFull) return { data: [{ ok: false, chars: st.usage.chars, daily_chars: 500000, reason: "total" }] };
        if (a.p_chars > 0 && st.usage.chars + a.p_chars > (st.charLimit ?? 200000)) return { data: [{ ok: false, chars: st.usage.chars, daily_chars: st.charLimit, reason: "account" }] }; st.usage.chars += a.p_chars; return { data: [{ ok: true, chars: st.usage.chars }] }; }
      return { data: null, error: { message: "unknown " + fn } };
    },
    fetch: async (url, o) => { st.upstream.push({ url, ...o }); return st.respond ? st.respond(url, o) : new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { headers: { "content-type": "application/json" } }); },
  };
  return { st, handle: createHandler(deps) };
}
const FN = "https://x.supabase.co/functions/v1/ai-proxy";
const req = (path, { method = "POST", token = GOOD, body = { model: "m", messages: [] }, origin = ORIGIN, headers = {} } = {}) =>
  new Request(FN + path, { method, headers: { origin, ...(token ? { authorization: "Bearer " + token } : {}), "content-type": "application/json", ...headers }, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined });
const j = async r => { try { return JSON.parse(await r.text()); } catch { return null; } };

{ const { st, handle } = setup(); const r = await handle(req("/p/openai/chat/completions", { token: "" })); const b = await j(r);
  ok("P01", r.status === 401 && b.error.message === "请先登录" && st.upstream.length === 0, `status=${r.status}`); }
{ const { st, handle } = setup(); const r = await handle(req("/p/openai/chat/completions", { token: FORGED }));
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

// ---------- 安全加固（SEC-001～006） ----------
const wait = async (r, w) => { const t = await r.text(); await Promise.all(w); return t; };
{ const { st, handle } = setup(); const exp = jwt({ exp: Math.floor(Date.now() / 1000) - 10 }); const svc = jwt({ role: "service_role" });
  const r1 = await handle(req("/p/openai/chat/completions", { token: exp })); const r2 = await handle(req("/p/openai/chat/completions", { token: svc })); const r3 = await handle(req("/p/openai/chat/completions", { token: "sb_publishable_abc" }));
  ok("S01 过期凭证、非用户角色、非 JWT（如公开密钥）：401，不调用登录服务", [r1, r2, r3].every(r => r.status === 401) && st.upstream.length === 0, `${r1.status} ${r2.status} ${r3.status}`); }
{ const { st, handle } = setup(); const r = await handle(req("/p/openai/chat/completions", { token: ANONJWT }));
  ok("S02 匿名登录用户被拒绝", r.status === 401 && st.upstream.length === 0); }
{ const { st, handle } = setup(); await handle(req("/p/openai/chat/completions", { body: { model: "m", messages: [], user: "u-evil", p_user: "u-evil" } }));
  const ids = st.calls.filter(([f]) => f === "ai_key_get" || f === "ai_usage_begin").map(([, a]) => a.p_user);
  ok("S03 密钥和用量只用核对后的账号（请求体里写别的账号无效）", ids.length === 2 && ids.every(x => x === "u1"), ids.join()); }
{ const { st, handle } = setup({ rateLimit: { ip: 3 } }); const s = [];
  for (let i = 0; i < 4; i++) s.push((await handle(req("/p/openai/chat/completions", { token: "" , headers: { "x-forwarded-for": "9.9.9.9" } }))).status);
  const other = (await handle(req("/p/openai/chat/completions", { headers: { "x-forwarded-for": "8.8.8.8" } }))).status;
  ok("S04 同一 IP 每分钟超限 429（登录前就拦下），别的 IP 不受影响", s.join() === "401,401,401,429" && other === 200, s.join() + " / " + other);
  ok("S05 限流键里没有明文 IP（哈希）", [...st.rate.keys()].every(k => !k.includes("9.9.9.9"))); }
{ const { st, handle } = setup({ rateLimit: { balance: 2 } }); const s = [];
  for (let i = 0; i < 3; i++) s.push((await handle(req("/p/deepseek/user/balance", { method: "GET" }))).status);
  ok("S06 余额查询单独限流（每分钟 2 次时第 3 次 429），不占 AI 额度", s.join() === "200,200,429" && st.usage.requests === 0, s.join()); }
{ const { st, handle } = setup({ dbDown: true }); const r = await handle(req("/p/openai/chat/completions"));
  ok("S07 限流计数失败时拒绝（503），不静默放行", r.status === 503 && st.upstream.length === 0); }
{ const { st, handle } = setup(); st.respond = () => new Response(JSON.stringify({ echo: "your key is " + KEY, note: "sk-other-not-a-key key_points" }), { headers: { "content-type": "application/json" } });
  const w = []; const t = await wait(await handle(req("/p/openai/chat/completions"), { waitUntil: p => w.push(p) }), w); const j2 = JSON.parse(t);
  ok("S08 正常 JSON 响应里出现密钥也会去掉，JSON 结构不变，普通文字不被误改", !t.includes(KEY) && !t.includes(KEY.slice(-12)) && j2.note === "sk-other-not-a-key key_points", t); }
{ const { st, handle } = setup(); const full = `data: {"choices":[{"delta":{"content":"${KEY}"}}]}\n\ndata: [DONE]\n\n`;
  const cut = [full.slice(0, 40), full.slice(40, 47), full.slice(47)];
  st.respond = () => new Response(new ReadableStream({ start(c) { for (const x of cut) c.enqueue(new TextEncoder().encode(x)); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
  const w = []; const t = await wait(await handle(req("/p/openai/chat/completions", { body: { model: "m", stream: true, messages: [] } }), { waitUntil: p => w.push(p) }), w);
  ok("S09 流式：密钥被切在两段之间也能去掉，SSE 格式保持", !t.includes(KEY) && !t.includes(KEY.slice(-12)) && t.startsWith('data: {"choices"') && t.endsWith("data: [DONE]\n\n"), JSON.stringify(t)); }
{ const sc = streamScrubber(keyPatterns("sk-abcdefghijklmnopqrstuvwxyz0123"));
  const pieces = "前缀sk-abcdefghijklmnopqrstuvwxyz0123后缀".split(""); const out = pieces.map(p => sc.push(p)).join("") + sc.end();
  ok("S10 逐字切分的流也能去掉密钥", out === "前缀[REDACTED]后缀", out); }
{ const bad = ["http://a.example.com", "https://10.0.0.1", "https://localhost", "https://x.internal", "https://u:p@a.example.com", "https://a.example.com:8443", "https://[::1]", "https://intranet", "https://a.example.com/v1?x=1"].filter(u => !checkBaseUrl(u));
  ok("S11 自定义地址格式：http、IP、localhost、.internal、带用户名、非 443、带参数都拒绝", bad.length === 0 && checkBaseUrl("https://openrouter.ai/api/v1") === "", bad.join()); }
{ const priv = ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "224.0.0.1"].filter(isPublicIp);
  ok("S12 内网、本机、链路本地、云元数据地址都不算公网", priv.length === 0 && isPublicIp("93.184.216.34") && isPublicIp("2606:4700::1111"), priv.join()); }
{ const { st, handle } = setup({ dns: { "llm.example.com": ["93.184.216.34", "10.0.0.5"] } }); const r = await handle(req("/p/custom/chat/completions")); const b = await j(r);
  ok("S13 自定义地址解析出内网 IP（DNS 重绑定）：400，不发请求、不占额度", r.status === 400 && b.error.code === "bad_base" && st.upstream.length === 0 && st.usage.requests === 0); }
{ const { st, handle } = setup({ keys: { custom: { key: "sk-custom-zzz-999", base: "https://169.254.169.254/v1" } } }); const r = await handle(req("/p/custom/chat/completions"));
  ok("S14 数据库里已有的旧地址不合规（IP）也拒绝", r.status === 400 && st.upstream.length === 0); }
{ const { st, handle } = setup(); st.respond = () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
  const r = await handle(req("/p/custom/chat/completions"));
  ok("S15 上游返回跳转：不跟随，502，退还次数", r.status === 502 && st.upstream[0].redirect === "manual" && st.usage.requests === 0, `req=${st.usage.requests}`); }
{ const { st, handle } = setup(); st.respond = () => { throw new Error("network down"); }; await handle(req("/p/openai/chat/completions"));
  st.respond = () => new Response('{"error":{"message":"overloaded"}}', { status: 529 }); await handle(req("/p/openai/chat/completions"));
  ok("S16 网络失败、上游出错：不计次（退还）", st.usage.requests === 0 && st.usage.hour === 0 && st.inflight.size === 0, JSON.stringify(st.usage)); }
{ const { st, handle } = setup({ limits: { timeout: 30 } }); st.respond = (u, o) => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted"))));
  const r = await handle(req("/p/openai/chat/completions")); const b = await j(r);
  ok("S17 超时：502「响应超时」，不计次", r.status === 502 && /超时/.test(b.error.message) && st.usage.requests === 0); }
{ const { st, handle } = setup({ hourly: 2, limit: 100 }); const s = [];
  for (let i = 0; i < 3; i++) s.push((await handle(req("/p/openai/chat/completions"))).status);
  const b = await j(await handle(req("/p/openai/chat/completions")));
  ok("S18 每小时上限 2：第 3 次 429，提示每小时上限", s.join() === "200,200,429" && /每小时请求上限（2 次）/.test(b.error.message) && b.error.reason === "hourly", s.join()); }
{ const { st, handle } = setup(); let release; const gate = new Promise(r => (release = r));
  st.respond = async () => { await gate; return new Response('{"usage":{"total_tokens":1}}', { headers: { "content-type": "application/json" } }); };
  const ps = []; for (let i = 0; i < 4; i++) ps.push(handle(req("/p/openai/chat/completions")));
  await new Promise(r => setTimeout(r, 20));
  const r5 = await handle(req("/p/openai/chat/completions")); const b5 = await j(r5);
  release(); const all = await Promise.all(ps); for (const r of all) await r.text(); await new Promise(r => setTimeout(r, 10));
  ok("S19 同一账号同时进行中最多 4 个，第 5 个 429「同时进行的请求过多」", st.maxInflight === 4 && r5.status === 429 && b5.error.reason === "busy" && all.every(r => r.status === 200), `${r5.status}`); }
{ const { st, handle } = setup(); let ctrl;
  st.respond = () => new Response(new ReadableStream({ start(c) { ctrl = c; c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}],"usage":{"total_tokens":9}}\n\n')); } }), { headers: { "content-type": "text/event-stream" } });
  const w = []; const r = await handle(req("/p/openai/chat/completions", { body: { model: "m", stream: true, messages: [] } }), { waitUntil: p => w.push(p) });
  const rd = r.body.getReader(); await rd.read(); await rd.cancel(); await Promise.all(w);
  ok("S20 客户端中途取消流：记账（计 1 次、记已收到的 9 tokens），进行中记录清掉", st.usage.requests === 1 && st.usage.tokens === 9 && st.inflight.size === 0, JSON.stringify(st.usage)); }
{ const { st, handle } = setup({ limits: { response: 100 } }); const big = "data: " + "x".repeat(300) + "\n\n";
  st.respond = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.enqueue(new TextEncoder().encode(big)); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
  const w = []; const t = await wait(await handle(req("/p/openai/chat/completions", { body: { model: "m", stream: true, messages: [] } }), { waitUntil: p => w.push(p) }), w);
  ok("S21 响应超过上限：截断结束，记账", t.length < 400 && st.inflight.size === 0 && st.usage.requests === 1, `len=${t.length}`); }
{ const { st, handle } = setup(); const r = await handle(new Request(FN + "/health", { method: "GET" })); const b = await j(r);
  ok("S22 /health 不需要登录、不查数据库（用来确认部署版本和网关没有拦截）", r.status === 200 && b.ok === true && st.calls.length === 0); }
{ const { st, handle } = setup(); st.respond = (u, o) => { const q = JSON.parse(o.body).q; return new Response(JSON.stringify({ data: { translations: q.map(s => ({ translatedText: "译:" + s })) } }), { headers: { "content-type": "application/json" } }); };
  const r = await handle(req("/translate", { body: { q: ["apple", "pear"], target: "zh-CN" } })); const b = await j(r);
  const up = st.upstream[0];
  ok("S23 翻译：经服务器端密钥调 Google（密钥在请求头，不在网址里），返回等长译文；密钥不在响应里", r.status === 200 && b.translations.join() === "译:apple,译:pear" && up.url === "https://translation.googleapis.com/language/translate/v2" && up.headers["x-goog-api-key"] === "GOOGLE-TRANSLATE-KEY-123456789" && !JSON.stringify(b).includes("GOOGLE") && st.usage.chars === 9, JSON.stringify(b)); }
{ const { st, handle } = setup({ charLimit: 5 }); const r = await handle(req("/translate", { body: { q: ["abcdef"], target: "zh-CN" } })); const b = await j(r);
  const { st: st2, handle: h2 } = setup(); st2.respond = () => new Response('{"error":{"message":"API key not valid GOOGLE-TRANSLATE-KEY-123456789"}}', { status: 400 });
  const r2 = await h2(req("/translate", { body: { q: ["abc"], target: "zh-CN" } })); const t2 = await r2.text();
  ok("S24 翻译超每日字符上限 429；上游出错退还字符、错误里没有密钥", r.status === 429 && b.error.code === "limit" && st.upstream.length === 0 && st2.usage.chars === 0 && !t2.includes("GOOGLE-TRANSLATE-KEY"), t2); }
{ const { handle } = setup({ translateKey: "" }); const r = await handle(req("/translate", { body: { q: ["a"], target: "zh-CN" } })); const b = await j(r);
  const { handle: h2 } = setup(); const r2 = await h2(req("/translate", { body: { q: Array(101).fill("a"), target: "zh-CN" } })); const r3 = await h2(req("/translate", { body: { q: ["a"], target: "zh CN; drop" } }));
  ok("S25 没配翻译密钥 503 unavailable；超过 100 条、语言代码非法 400", r.status === 503 && b.error.code === "unavailable" && r2.status === 400 && r3.status === 400); }
ok("S26 凭证快速检查：只接受 authenticated 且未过期的 JWT", quickTokenCheck(GOOD, Date.now() / 1000) && !quickTokenCheck(jwt({ role: "anon" }), Date.now() / 1000) && !quickTokenCheck("a.b", 0));
{ const { st, handle } = setup({ rateLimit: { ip: 2 } }); const s = [];
  for (let i = 0; i < 3; i++) s.push((await handle(req("/p/openai/chat/completions", { headers: { "cf-connecting-ip": "7.7.7.7", "x-forwarded-for": "1.1.1." + i } }))).status);
  ok("S27 伪造 x-forwarded-for 绕不过 IP 限流（以网关写入的 cf-connecting-ip 为准）", s.join() === "200,200,429", s.join()); }
{ const priv = ["0:0:0:0:0:0:0:1", "0:0:0:0:0:ffff:a00:1", "0000:0000:0000:0000:0000:0000:7f00:0001", "2002:a00:1::1", "2002:c0a8:101::"].filter(isPublicIp);
  ok("S28 IPv6 未压缩写法的本机/IPv4 映射地址、6to4 内嵌内网地址都不算公网；正常公网 IPv6 仍可用", priv.length === 0 && isPublicIp("2606:4700::1111") && isPublicIp("2a00:1450:4001:81b::200e"), priv.join()); }
{ // 没有 content-length 的分块请求体：读到上限就停，不把整个请求体读进内存
  const { st, handle } = setup({ limits: { body: 1000 } }); let sent = 0; const chunk = new TextEncoder().encode("x".repeat(500));
  const body = new ReadableStream({ pull(c) { if (sent >= 5_000_000) return c.close(); sent += chunk.length; c.enqueue(chunk); } }, { highWaterMark: 0 });
  const r = await handle(new Request(FN + "/p/openai/chat/completions", { method: "POST", headers: { origin: ORIGIN, authorization: "Bearer " + GOOD, "content-type": "application/json" }, body, duplex: "half" })); const b = await j(r);
  ok("S29 分块请求体超过上限：413，读到上限就停（5 MB 的请求体只读了不到 5 KB），不转发、不占额度", r.status === 413 && b.error.code === "too_large" && sent < 5000 && st.upstream.length === 0 && st.usage.requests === 0, `读了 ${sent} 字节`); }
{ // 非流式响应读到一半中断（网络断开、超时）：客户端收到错误 ⇒ 不计次
  const { st, handle } = setup();
  st.respond = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"choices":[')); }, pull(c) { c.error(new Error("connection reset")); } }), { headers: { "content-type": "application/json" } });
  const r = await handle(req("/p/openai/chat/completions")); const b = await j(r);
  ok("S30 非流式响应读到一半中断：502，不计次，进行中记录清掉", r.status === 502 && b.error.code === "upstream" && st.usage.requests === 0 && st.usage.hour === 0 && st.inflight.size === 0, JSON.stringify(st.usage)); }
{ const { st, handle } = setup({ limits: { response: 100 } });
  st.respond = () => new Response(JSON.stringify({ choices: [{ message: { content: "y".repeat(500) } }] }), { headers: { "content-type": "application/json" } });
  const r = await handle(req("/p/openai/chat/completions")); const b = await j(r);
  ok("S31 非流式响应超过上限：502「返回内容过长」，不计次", r.status === 502 && /过长/.test(b.error.message) && st.usage.requests === 0 && st.inflight.size === 0, JSON.stringify(st.usage)); }
{ const { st, handle } = setup({ totalFull: true }); const r = await handle(req("/translate", { body: { q: ["abc"], target: "zh-CN" } })); const b = await j(r);
  ok("S32 翻译合计额度用完：429，提示「翻译服务今日额度已用完」，不调 Google", r.status === 429 && b.error.code === "limit" && b.error.reason === "chars_total" && b.error.message === "翻译服务今日额度已用完" && st.upstream.length === 0, JSON.stringify(b)); }
// #53：域名解析（resolveAll + 生成的入口里注入的写法）。NotFound 算「没有这一种记录」，其他错误向上抛
{
  class NotFound extends Error {} class TimedOut extends Error {}
  const isNF = e => e instanceof NotFound;
  const fake = map => async (h, t) => { const v = map[t]; if (v instanceof Error) throw v; return v; };
  const order = []; const slow = async (h, t) => { order.push("start " + t); await new Promise(r => setTimeout(r, 30)); order.push("end " + t); return t === "A" ? ["93.184.216.34"] : []; };
  const r1 = await resolveAll("x.example", fake({ A: ["93.184.216.34"], AAAA: new NotFound("no AAAA") }), isNF);
  ok("S33 A 有地址、AAAA 没有记录：返回 A 的地址", JSON.stringify(r1) === '["93.184.216.34"]', JSON.stringify(r1));
  let e2 = null; try { await resolveAll("x.example", fake({ A: ["93.184.216.34"], AAAA: new TimedOut("timeout") }), isNF); } catch (e) { e2 = e; }
  ok("S34 一种查询超时、另一种返回公网地址：整体报错（不当作没有记录）", e2 instanceof TimedOut, String(e2));
  let e3 = null; try { await resolveAll("x.example", fake({ A: new Error("SERVFAIL"), AAAA: ["2606:2800:220:1::"] }), isNF); } catch (e) { e3 = e; }
  ok("S35 查询出了别的错误：整体报错", e3?.message === "SERVFAIL", String(e3));
  const r4 = await resolveAll("x.example", fake({ A: new NotFound("a"), AAAA: new NotFound("b") }), isNF);
  ok("S36 两种都没有记录：返回空", Array.isArray(r4) && r4.length === 0);
  await resolveAll("x.example", slow, isNF);
  ok("S37 A 和 AAAA 同时查（不是一个等完再查另一个）", order[0] === "start A" && order[1] === "start AAAA", order.join(","));
  let e6 = null; try { await resolveAll("x.example", () => { throw new TimedOut("sync"); }, isNF); } catch (e) { e6 = e; }
  ok("S38 解析函数同步抛错也按出错处理", e6 instanceof TimedOut);
  // 接进 handler：解析出错 → 502「无法连接 AI 服务」，不调上游、不计次
  const { st, handle } = setup({ resolve: h => resolveAll(h, fake({ A: ["93.184.216.34"], AAAA: new TimedOut("timeout") }), isNF) });
  const r = await handle(req("/p/custom/chat/completions")); const b = await j(r);
  ok("S39 接进 handler：一种查询超时时 502「无法连接 AI 服务」，不调上游、不计次", r.status === 502 && b.error.message === "无法连接 AI 服务" && st.upstream.length === 0 && st.usage.requests === 0, JSON.stringify(b));
  const z = setup({ resolve: h => resolveAll(h, fake({ A: ["93.184.216.34"], AAAA: new NotFound("none") }), isNF) });
  const r2 = await z.handle(req("/p/custom/chat/completions"));
  ok("S40 接进 handler：只有 A 记录的公网域名照常转发", r2.status === 200 && z.st.upstream.length === 1, String(r2.status));
}
console.log(`SUMMARY {"PASS":${pass},"FAIL":${fail}}`);
process.exit(fail ? 1 : 0);

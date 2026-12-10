// shared/ai.js 的纯函数测试：旧版明文密钥合并规则、错误文字。运行：node tests/ai/client.test.mjs
const mem = new Map(); globalThis.localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
const { legacyKeys, aiError, stripAI, clearLegacyKeys } = await import("../../shared/ai.js");
let pass = 0, fail = 0;
const ok = (id, c, info = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${id}  ${info}`); c ? pass++ : fail++; };
const wg = { keys: { openai: "sk-wg-openai-1" }, keyMode: "inherit" };
const sd = { keys: { openai: "sk-sd-openai-2", deepseek: "sk-sd-deep-3" }, keySrc: { deepseek: "inherit" }, provider: "deepseek" };
const sc = { provider: "claude", apiKey: "sk-ant-old-4", model: "claude-opus-5-5", keys: { deepseek: "sk-sc-deep-5" }, customBase: "http://insecure.example/v1" };
let L = legacyKeys([wg, sd, sc]);
ok("C01 顺序 单词go → 书读 → 刷题，取第一个非空", L.keys.openai === "sk-wg-openai-1", JSON.stringify(L.keys));
ok("C02 书读选了沿用刷题的密钥：用刷题那份", L.keys.deepseek === "sk-sc-deep-5");
ok("C03 刷题最早的 apiKey 当作 Claude 密钥，模型一起带上", L.keys.claude === "sk-ant-old-4" && L.models.claude === "claude-opus-5-5");
ok("C04 当前服务商：第一个「选中的服务商有密钥」的 App", L.provider === "deepseek", L.provider);
L = legacyKeys([null, null, { keys: { custom: "sk-custom-6" }, customBase: "http://x.example" }]);
ok("C05 其他接口地址不是 HTTPS：不上传", !L.keys.custom);
L = legacyKeys([null, null, { keys: { custom: "sk-custom-6" }, customBase: "https://x.example/v1/" }]);
ok("C06 其他接口地址 HTTPS：上传，去掉末尾斜杠", L.keys.custom === "sk-custom-6" && L.base === "https://x.example/v1");
ok("C07 都没有：空", Object.keys(legacyKeys([null, {}, { keys: {} }]).keys).length === 0);
const s = stripAI({ provider: "x", keys: {}, keySrc: {}, models: {}, customBase: "", apiKey: "k", model: "m", soundVolume: 3, keyMode: "off" });
ok("C08 stripAI 只去掉 AI 字段，保留其他（含单词go 的 keyMode）", JSON.stringify(s) === '{"soundVolume":3,"keyMode":"off"}', JSON.stringify(s));
const r = (st, b) => new Response(JSON.stringify(b), { status: st });
const e1 = await aiError(r(401, { code: 401, message: "Invalid JWT" }));
ok("C09 网关的旧版 JWT 校验拦截（应关闭）：显示配置错误", e1.message === "AI 服务配置错误" && e1.noKey && e1.code === "gateway");
const e1b = await aiError(r(401, { msg: "Invalid Token or Protected Header formatting" }));
ok("C09b 新式密钥被网关拦截的另一种写法", e1b.code === "gateway");
const e2 = await aiError(r(404, { code: "NOT_FOUND", message: "Requested function was not found" }));
ok("C10 函数未部署", e2.message === "AI 服务暂不可用" && e2.noKey);
const e3 = await aiError(r(429, { error: { code: "limit", message: "已达到每日请求上限（3 次）" } }));
ok("C11 每日上限：原样显示、不重试", e3.message === "已达到每日请求上限（3 次）" && e3.budget && !e3.retry);
const e5 = await aiError(r(429, { error: { code: "limit", reason: "hourly", message: "已达到每小时请求上限（400 次）" } }));
ok("C14 每小时上限：原样显示、不重试", e5.message === "已达到每小时请求上限（400 次）" && e5.budget && !e5.retry && e5.reason === "hourly");
const e6 = await aiError(r(429, { error: { code: "limit", reason: "busy", message: "同时进行的请求过多，请稍后再试" } }));
ok("C15 并发过多：可稍后重试，不算额度用完", e6.retry && !e6.budget);
const e7 = await aiError(r(429, { error: { code: "rate", message: "请求过于频繁，请稍后再试" } }));
const e8 = await aiError(r(400, { error: { code: "bad_base", message: "接口地址须为公网地址" } }));
ok("C16 限流、地址不合规：原样显示，地址问题当作设置问题", e7.message === "请求过于频繁，请稍后再试" && e7.code === "rate" && e8.noKey && e8.code === "bad_base");
const e4 = await aiError(r(500, { error: { code: "upstream", message: "x" } }));
ok("C12 服务商 500：可重试", e4.retry && /500/.test(e4.message));
localStorage.setItem("sd_settings", JSON.stringify({ keys: { openai: "a", deepseek: "b" }, keySrc: { deepseek: "inherit" }, target: "en" }));
localStorage.setItem("sc_settings", JSON.stringify({ apiKey: "c", keys: { custom: "d" }, customBase: "http://x", effort: "high" }));
clearLegacyKeys(["openai", "deepseek", "claude"]);
const sd2 = JSON.parse(localStorage.getItem("sd_settings")), sc2 = JSON.parse(localStorage.getItem("sc_settings"));
ok("C13 只删已上传服务商的明文；没上传的其他接口保留；其他设置不动", JSON.stringify(sd2) === '{"keys":{},"keySrc":{},"target":"en"}' && sc2.apiKey === "" && sc2.keys.custom === "d" && sc2.effort === "high", JSON.stringify([sd2, sc2]));
{ // ai.translate：带登录凭证调云端 /translate，返回等长数组；出错带 code
  const { createAI } = await import("../../shared/ai.js");
  const calls = [];
  const store = { user: { id: "u1" }, locked: false, sb: { auth: { getSession: async () => ({ data: { session: { access_token: "tok-1" } } }) } } };
  const ai = createAI(store, { sbUrl: () => "https://p.supabase.co/", sbKey: () => "sb_publishable_x" });
  globalThis.fetch = async (u, o) => { calls.push([u, o]); const q = JSON.parse(o.body).q; return new Response(JSON.stringify({ translations: q.map(x => "译" + x) }), { status: 200 }); };
  const out = await ai.translate(["a", "b"], "zh-CN");
  ok("C17 translate：请求 …/ai-proxy/translate，带登录凭证，返回等长译文", out.join() === "译a,译b" && calls[0][0] === "https://p.supabase.co/functions/v1/ai-proxy/translate" && calls[0][1].headers.Authorization === "Bearer tok-1", JSON.stringify(out));
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "unavailable", message: "翻译服务暂不可用" } }), { status: 503 });
  let e; try { await ai.translate(["a"], "zh-CN"); } catch (x) { e = x; }
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  let e2; try { await ai.translate(["a"], "zh-CN"); } catch (x) { e2 = x; }
  ok("C18 translate 出错：unavailable / network 两种 code", e?.code === "unavailable" && e2?.code === "network", `${e?.code} ${e2?.code}`);
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "not_found", message: "不支持的请求" } }), { status: 404 });
  let e3; try { await ai.translate(["a"], "zh-CN"); } catch (x) { e3 = x; }
  globalThis.fetch = async () => new Response(JSON.stringify({ code: "NOT_FOUND", message: "Requested function was not found" }), { status: 404 });
  let e4; try { await ai.translate(["a"], "zh-CN"); } catch (x) { e4 = x; }
  ok("C18b translate：云端函数是旧版本（没有这个接口）或没部署 → unavailable「翻译服务暂不可用」", e3?.code === "unavailable" && e3.message === "翻译服务暂不可用" && e4?.code === "unavailable", `${e3?.code} ${e3?.message} / ${e4?.code}`);
}
{ // savePrefs：服务器没有 hourly_requests 列（004 未执行或已回滚）时去掉这一项重试；其他错误照常抛出
  const { createAI } = await import("../../shared/ai.js");
  const sent = []; let mode = "no-column";
  const store = { user: { id: "u1" }, locked: false, sb: { from: () => ({ upsert: async row => { sent.push(row);
    if (mode === "no-column" && "hourly_requests" in row) return { error: { code: "PGRST204", message: "Could not find the 'hourly_requests' column of 'ai_prefs' in the schema cache" } };
    if (mode === "denied") return { error: { code: "42501", message: "permission denied for table ai_prefs" } };
    return { error: null }; } }) } };
  const ai = createAI(store, { sbUrl: () => "https://p.supabase.co" });
  let e1 = null; try { await ai.savePrefs({ provider: "deepseek", daily_requests: 300, hourly_requests: 50 }); } catch (x) { e1 = x; }
  ok("C19 没有 hourly_requests 列：去掉这一项重试成功，其余字段原样保存", !e1 && sent.length === 2 && sent[0].hourly_requests === 50 && !("hourly_requests" in sent[1]) && sent[1].provider === "deepseek" && sent[1].daily_requests === 300 && sent[1].user_id === "u1", JSON.stringify(sent[1]));
  mode = "denied"; sent.length = 0; let e2 = null; try { await ai.savePrefs({ provider: "qwen" }); } catch (x) { e2 = x; }
  ok("C20 其他保存错误不重试、照常抛出", e2?.code === "42501" && sent.length === 1);
  mode = "ok"; sent.length = 0; await ai.savePrefs({ hourly_requests: 77 });
  ok("C21 有这一列时一次保存成功，带上每小时上限", sent.length === 1 && sent[0].hourly_requests === 77);
}
{ // R26-6：服务商返回的英文原文不显示给用户（放在 detail 里）；代理自己的中文说明原样显示
  const up = (st, m) => r(st, { error: { code: "upstream", message: m, status: st } });
  const a = await aiError(up(401, "Incorrect API key provided: （已隐藏）"));
  const b = await aiError(up(429, "You exceeded your current quota")), c = await aiError(up(404, "The model `x` does not exist")), d = await aiError(up(400, "max_tokens is too large")), e = await aiError(up(503, "overloaded")), f = await aiError(up(402, "Insufficient Balance"));
  const msgs = [a, b, c, d, e, f].map(x => x.message);
  ok("C22 服务商报错：只显示状态和中文说明，没有英文原文；原文在 detail 里", msgs.join("|") === "AI 服务错误 401（API 密钥无效）|AI 服务错误 429（请求过于频繁或额度不足）|AI 服务错误 404（模型不存在）|AI 服务错误 400（请求无效）|AI 服务错误 503（服务商暂时不可用）|AI 服务错误 402（余额不足）" && a.detail.startsWith("Incorrect API key") && !a.retry && b.retry && e.retry && !d.retry, msgs.join("|"));
  const g = await aiError(r(502, { error: { code: "upstream", message: "无法连接 AI 服务" } })), h = await aiError(r(502, { error: { code: "upstream", message: "AI 服务响应超时" } }));
  ok("C23 代理自己的说明（连不上、超时）：中文原样显示，可重试", g.message === "无法连接 AI 服务" && h.message === "AI 服务响应超时" && g.retry && g.status === 502, g.message + " / " + h.message);
  const { createAI } = await import("../../shared/ai.js");
  const store = { user: { id: "u1" }, locked: false, sb: { auth: { getSession: async () => ({ data: { session: { access_token: "tok-1" } } }) } } };
  const ai = createAI(store, { sbUrl: () => "https://p.supabase.co/" });
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "upstream", message: "翻译服务错误：API key not valid", status: 400 } }), { status: 400 });
  let te; try { await ai.translate(["a"], "zh-CN"); } catch (x) { te = x; }
  ok("C24 翻译：Google 返回的错误不显示原文", te?.message === "翻译服务错误 400" && te.code === "upstream" && /API key not valid/.test(te.detail), te?.message);
}
{ // 网页上的地址检查和服务器端（handler.js 的 checkBaseUrl）是同一套规则
  const { baseUrlProblem } = await import("../../shared/ai.js"); const { checkBaseUrl } = await import("../../supabase/functions/ai-proxy/handler.js");
  const urls = ["https://openrouter.ai/api/v1", "https://api.example.com:443/v1", "http://a.example.com", "https://10.0.0.1", "https://192.168.1.10/v1", "https://localhost", "https://x.internal", "https://printer.local/v1", "https://u:p@a.example.com", "https://a.example.com:8443", "https://[::1]", "https://intranet", "https://a.example.com/v1?x=1", "https://a.example.com/v1#f", "not a url", ""];
  const diff = urls.filter(u => baseUrlProblem(u) !== checkBaseUrl(u));
  ok("C25 自定义地址：网页上的检查和服务器端逐条一致（16 个地址）", diff.length === 0 && baseUrlProblem(urls[0]) === "" && baseUrlProblem(urls[4]) === "接口地址须为公网域名", diff.join());
}
{ // R26-7：发出 AI 请求（取 headers）后，订阅了用量的界面会被通知重新读取；没人订阅时不设定时器
  const { createAI } = await import("../../shared/ai.js");
  const store = { user: { id: "u1" }, locked: false, sb: { auth: { getSession: async () => ({ data: { session: { access_token: "tok-1" } } }) } } };
  const ai = createAI(store, { sbUrl: () => "https://p.supabase.co/" });
  const realST = globalThis.setTimeout; const timers = []; globalThis.setTimeout = (fn, ms) => { timers.push([fn, ms]); return timers.length; };
  await ai.headers(); const none = timers.length;
  let pinged = 0; const off = ai.onUsage(() => pinged++);
  await ai.headers(); const set = timers.length; timers.forEach(([fn]) => fn());
  off(); const before = pinged; timers.length = 0; await ai.headers();
  globalThis.setTimeout = realST;
  ok("C26 用量通知：没人订阅时不设定时器；订阅后每次请求触发 3 次延迟通知；取消订阅后不再触发", none === 0 && set === 3 && before === 3 && timers.length === 0, `${none} ${set} ${before} ${timers.length}`);
}
console.log(`SUMMARY {"PASS":${pass},"FAIL":${fail}}`);
process.exit(fail ? 1 : 0);

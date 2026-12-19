// 云端函数 word-notes（#146 词根词源全站共用）的核心逻辑测试：假数据库、假 AI、假词库，不连网络。
// 用法：node tests/word-notes/handler.test.mjs
import { createHandler, dictFromJSON, normWord } from "../../supabase/functions/word-notes/handler.js";
import { PROVIDERS } from "../../shared/ai.js";
import { notesPrompt, noteSys } from "../../wordgo/core.js";

let pass = 0, fail = 0;
const ok = (id, cond, info = "") => { if (cond) { pass++; console.log("PASS", id); } else { fail++; console.log("FAIL", id, info); } };
const known = Object.fromEntries(Object.entries(PROVIDERS).filter(([p]) => p !== "custom").map(([p, v]) => [p, { models: v.models.map(m => m[0]), json: !!v.json }]));
const DICT = { rows: [["abandon", "", "v. 放弃\nn. 放任", 3, 1, "v", ""], ["satisfy", "", "vt. 使满意", 3, 2, "v", ""], ["...dots", "", "a. 很...好", 0, 3, "adj", ""]] };

function setup(o = {}) {
  const db = { notes: new Map(), usage: [], ends: [], keys: { [o.uid || "u1"]: { openai: "sk-test-1234567890", claude: "sk-ant-x" } }, rate: o.rate ?? true, putFail: false, getFail: false };
  const calls = { ai: [], dict: 0 };
  const rpc = async (fn, a) => {
    if (fn === "ai_rate_hit") return { data: db.rate };
    if (fn === "word_notes_get") { if (db.getFail) return { error: { message: "boom" } }; return { data: a.p_words.slice(0, 8).map(w => db.notes.get(`${a.p_lang}|${w}|${a.p_hl}`)).filter(Boolean) }; }
    if (fn === "word_notes_put") {
      if (db.putFail) return { error: { message: "boom" } };
      const k = `${a.p_lang}|${a.p_word}|${a.p_hl}`;
      if (!db.notes.has(k)) db.notes.set(k, { lang: a.p_lang, word: a.p_word, hl: a.p_hl, root: a.p_root, ety: a.p_ety, model: a.p_model, sum: a.p_sum ?? "" });
      return { data: [db.notes.get(k)] };
    }
    if (fn === "ai_usage_begin") { db.usage.push(a); return { data: [o.limit ? { ok: false, reason: o.limit, daily_requests: 200 } : { ok: true, res: "r" + db.usage.length }] }; }
    if (fn === "ai_usage_end") { db.ends.push(a); return { data: null }; }
    if (fn === "ai_key_get") return { data: [{ key: db.keys[a.p_user]?.[a.p_provider] || "" }] };
    throw new Error("unexpected rpc " + fn);
  };
  const aiReply = o.aiReply || (body => ({ items: JSON.parse(JSON.stringify(body)).messages.at(-1).content.match(/^\d+\. (\S+)/gm).map(l => { const w = l.replace(/^\d+\. /, ""); return { word: w, root: "R-" + w, ety: "E-" + w }; }) }));
  const fetch = async (url, init) => {
    if (url.startsWith("https://site.test/data/")) { calls.dict++; if (o.dictFail) return new Response("no", { status: 500 }); return new Response(JSON.stringify(o.dict || DICT), { status: 200 }); }
    const body = JSON.parse(init.body); calls.ai.push({ url, body, headers: init.headers });
    if (o.aiStatus) return new Response(JSON.stringify({ error: { message: "bad key sk-test-1234567890" } }), { status: o.aiStatus });
    if (o.aiNetErr) throw new Error("net");
    const content = JSON.stringify(aiReply(body));
    if (url.includes("anthropic")) return new Response(JSON.stringify({ content: [{ type: "text", text: content }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 });
    const trunc = o.truncFirst && calls.ai.length === 1;
    return new Response(JSON.stringify({ choices: [{ message: { content: trunc ? "{\"items\":[" : content }, finish_reason: trunc ? "length" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
  };
  let t = 1_000_000;
  const handle = createHandler({ rpc, fetch, known, dictBase: "https://site.test/data", allowedOrigins: ["https://app.test"], now: () => t,
    getUser: async tok => (tok === "good" ? { id: o.uid || "u1" } : tok === "anon" ? { id: "x", is_anonymous: true } : null), limits: o.limits });
  const req = (body, h = {}) => handle(new Request("https://fn.test/word-notes", { method: "POST", headers: { origin: "https://app.test", authorization: "Bearer good", "content-type": "application/json", ...h }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { db, calls, req, handle, tick: ms => { t += ms; } };
}
const base = { lang: "en", hl: "zh-CN", provider: "openai", model: known.openai.models[0] };
const J = async r => ({ status: r.status, j: await r.json() });

// 正常：没有 → 生成 → 写入共用表；第二次（换账号）直接读表，不请求 AI、不计次
{
  const s = setup();
  const a = await J(await s.req({ ...base, words: ["abandon", "satisfy"] }));
  ok("N1 生成并返回两词", a.status === 200 && a.j.items.length === 2 && a.j.items.every(x => x.root === "R-" + x.word && x.model === base.model), JSON.stringify(a));
  ok("N2 写进共用表", s.db.notes.size === 2);
  ok("N3 计次一次、成功结束", s.db.usage.length === 1 && s.db.ends.length === 1 && s.db.ends[0].p_ok === true && s.db.ends[0].p_tokens === 15, JSON.stringify(s.db.ends));
  const sent = s.calls.ai[0];
  const prompt = notesPrompt([{ w: "abandon", mean: "v. 放弃" }, { w: "satisfy", mean: "vt. 使满意" }], "Simplified Chinese");
  ok("N4 指令和 App 同一段文字（释义取自服务器上的词库，已整理词性、只取第一行）", sent.body.messages[0].content === "You write concise vocabulary notes for Chinese learners of English. Reply with JSON only." && sent.body.messages[1].content === prompt, sent.body.messages[1].content);
  ok("N5 用这位用户自己的密钥、官方地址", sent.url === "https://api.openai.com/v1/chat/completions" && sent.headers.authorization === "Bearer sk-test-1234567890");
  const b = await J(await s.req({ ...base, words: ["satisfy"] }));
  ok("N6 再次请求直接读表，不请求 AI、不计次", b.status === 200 && b.j.items[0].root === "R-satisfy" && s.calls.ai.length === 1 && s.db.usage.length === 1);
}
// 先到先得：表里已有的词不覆盖
{
  const s = setup();
  s.db.notes.set("en|abandon|zh-CN", { lang: "en", word: "abandon", hl: "zh-CN", root: "FIRST", ety: "FIRST", model: "m0" });
  const a = await J(await s.req({ ...base, words: ["abandon", "satisfy"] }));
  ok("F1 只为没有的词请 AI", s.calls.ai.length === 1 && !/abandon/.test(s.calls.ai[0].body.messages[1].content));
  ok("F2 已有的照原样返回", a.j.items.find(x => x.word === "abandon").root === "FIRST");
}
// 不进共用表的情况：自定义接口、不认识的型号、词库外的词
{
  const s = setup();
  const a = await J(await s.req({ ...base, provider: "custom", model: "x", words: ["abandon"] }));
  ok("P1 自定义接口：交回 App 自己生成，不请求 AI", a.status === 200 && a.j.personal[0] === "abandon" && !s.calls.ai.length && !s.db.notes.size);
  const b = await J(await s.req({ ...base, model: "my-own-model", words: ["abandon"] }));
  ok("P2 设置里没有的型号：交回 App", b.j.personal[0] === "abandon" && !s.calls.ai.length);
  const c = await J(await s.req({ ...base, words: ["abandon", "notindict"] }));
  ok("P3 词库外的词交回 App，词库里的照常共用", c.j.personal.join() === "notindict" && c.j.items.length === 1 && !/notindict/.test(s.calls.ai[0].body.messages[1].content));
  const d = await J(await s.req({ ...base, words: ["zzz"] }));
  ok("P4 全是词库外的词：不请求 AI、不计次", d.j.personal[0] === "zzz" && s.calls.ai.length === 1 && s.db.usage.length === 1);
}
// 失败：额度用完、密钥错、网络错都退还；词库取不到拒绝（不当作词库外）
{
  const s = setup({ limit: "daily" });
  const a = await J(await s.req({ ...base, words: ["abandon"] }));
  ok("E1 额度用完 429，不请求 AI", a.status === 429 && a.j.error.code === "limit" && !s.calls.ai.length);
  const s2 = setup({ aiStatus: 401 });
  const b = await J(await s2.req({ ...base, words: ["abandon"] }));
  ok("E2 密钥无效：报错、退还、不写表、错误里不带密钥", b.status === 502 && s2.db.ends[0]?.p_ok === false && !s2.db.notes.size && !JSON.stringify(b.j).includes("sk-test"), JSON.stringify(b));
  const s3 = setup({ aiNetErr: true });
  const c = await J(await s3.req({ ...base, words: ["abandon"] }));
  ok("E3 网络错：退还", c.status === 502 && s3.db.ends[0]?.p_ok === false);
  const s4 = setup({ dictFail: true });
  const d = await J(await s4.req({ ...base, words: ["abandon"] }));
  ok("E4 词库取不到：503，不当作词库外，不请求 AI", d.status === 503 && d.j.error.code === "dict" && !d.j.personal && !s4.calls.ai.length);
  const s5 = setup({ aiReply: () => ({ items: [{ word: "abandon", root: "r", ety: "e" }] }) });
  const e = await J(await s5.req({ ...base, words: ["abandon", "satisfy"] }));
  ok("E5 AI 漏了一个词：那个词记失败，另一个照常写表", e.j.failed[0]?.word === "satisfy" && e.j.items.length === 1 && s5.db.notes.size === 1);
  const s6 = setup({ aiReply: () => ({ items: [{ word: "abandon", root: "x".repeat(500), ety: 5 }] }) });
  const f = await J(await s6.req({ ...base, words: ["abandon"] }));
  ok("E6 超长截到 200 字、非文字当空", f.j.items[0].root.length === 200 && f.j.items[0].ety === "");
  const s6b = setup({ aiReply: () => ({ items: [{ word: "abandon", root: "x".repeat(199) + "😀😀", ety: "" }] }) });
  const f2 = await J(await s6b.req({ ...base, words: ["abandon"] }));
  ok("E6b 按字符截，不切开 emoji（不留半个字符）", Array.from(f2.j.items[0].root).length === 200 && f2.j.items[0].root.endsWith("😀") && !/[\ud800-\udbff]$/.test(f2.j.items[0].root), f2.j.items[0].root.slice(-4));
  const s7 = setup({ truncFirst: true });
  const g = await J(await s7.req({ ...base, words: ["abandon"] }));
  ok("E7 被截断时额度加倍重试一次，只计一次", g.status === 200 && s7.calls.ai.length === 2 && s7.calls.ai[1].body.max_completion_tokens === 2 * s7.calls.ai[0].body.max_completion_tokens && s7.db.usage.length === 1);
  const s8 = setup(); s8.db.getFail = true;
  const h = await J(await s8.req({ ...base, words: ["abandon"] }));
  ok("E8 查表出错：503，不请求 AI", h.status === 503 && !s8.calls.ai.length);
}
// 词库缓存：1 小时内只下载一次；下载失败不缓存
{
  const s = setup();
  await s.req({ ...base, words: ["abandon"] }); await s.req({ ...base, words: ["satisfy"] });
  ok("D1 词库缓存", s.calls.dict === 1);
  s.tick(3600_001); await s.req({ ...base, words: ["...dots"] });
  ok("D2 过 1 小时重新下载", s.calls.dict === 2);
  ok("D3 释义整理（a. → adj.、... → …）", /— adj\. 很…好/.test(s.calls.ai.at(-1).body.messages[1].content), s.calls.ai.at(-1).body.messages[1].content);
  let threw = false; try { dictFromJSON({ rows: [] }); } catch { threw = true; }
  ok("D4 空词库当格式错误", threw);
}
// 请求检查：登录、来源、限流、格式
{
  const s = setup();
  ok("V1 没登录 401", (await s.req({ ...base, words: ["abandon"] }, { authorization: "Bearer bad" })).status === 401);
  ok("V2 匿名用户 401", (await s.req({ ...base, words: ["abandon"] }, { authorization: "Bearer anon" })).status === 401);
  ok("V3 别的来源 403", (await s.req({ ...base, words: ["abandon"] }, { origin: "https://evil.test" })).status === 403);
  for (const [id, b] of [["V4 语言无效", { ...base, lang: "fr", words: ["a"] }], ["V5 内容语言无效", { ...base, hl: "en", words: ["a"] }], ["V6 词太多", { ...base, words: ["a", "b", "c", "d", "e"] }], ["V7 词太长", { ...base, words: ["x".repeat(65)] }], ["V8 空词", { ...base, words: [" "] }], ["V9 不是文字", { ...base, words: [1] }]])
    ok(id, (await s.req(b)).status === 400);
  ok("V10 不是 JSON", (await s.req("{bad")).status === 400);
  ok("V11 以上都没请求 AI", !s.calls.ai.length && !s.db.usage.length);
  const s2 = setup({ rate: false });
  ok("V12 限流 429", (await s2.req({ ...base, words: ["abandon"] })).status === 429);
  ok("V13 OPTIONS", (await s.handle(new Request("https://fn.test/word-notes", { method: "OPTIONS", headers: { origin: "https://app.test" } }))).status === 204);
}
// Claude：走 Anthropic 地址、x-api-key、不发 response_format
{
  const s = setup();
  const a = await J(await s.req({ ...base, provider: "claude", model: known.claude.models[0], words: ["abandon"] }));
  ok("C1 Claude 生成", a.status === 200 && s.calls.ai[0].url === "https://api.anthropic.com/v1/messages" && s.calls.ai[0].headers["x-api-key"] === "sk-ant-x" && !s.calls.ai[0].body.response_format);
}
// 整体解释 sum（007）：一起生成、一起存；没有「→」的不算；指令里要求写 sum
{
  const s = setup({ aiReply: () => ({ items: [{ word: "abandon", root: "a-（处于）+ bandon（控制）", ety: "E", sum: "处于 + 控制 → 交出控制 → 放弃" }, { word: "satisfy", root: "satis（足够）+ -fy（使）", ety: "E", sum: "随便写的" }] }) });
  const a = await J(await s.req({ ...base, words: ["abandon", "satisfy"] }));
  const by = Object.fromEntries(a.j.items.map(x => [x.word, x]));
  ok("S1 sum 一起返回并存进表", by.abandon.sum === "处于 + 控制 → 交出控制 → 放弃" && s.db.notes.get("en|abandon|zh-CN").sum === by.abandon.sum, JSON.stringify(a.j));
  ok("S2 没有「→」的 sum 当空", by.satisfy.sum === "" && s.db.notes.get("en|satisfy|zh-CN").sum === "");
  ok("S3 指令里要求写 sum", /"sum"/.test(s.calls.ai[0].body.messages[1].content) && /→ 难以置信的/.test(s.calls.ai[0].body.messages[1].content));
  const b = await J(await s.req({ ...base, words: ["abandon"] }));
  ok("S4 表里已有：照样返回 sum，不请 AI", b.j.items[0].sum === by.abandon.sum && s.calls.ai.length === 1);
}
ok("K1 normWord 和 App 一致", normWord(" Don’t  Stop ") === "don't stop");
console.log(`word-notes handler: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// 云端函数 word-notes 的英语例句共用部分（kind "sents"、"zh"）测试：假数据库、假 AI、假词库，不连网络。
// 用法：node tests/word-notes/sents.test.mjs
import { createHandler, SENT_MAX } from "../../supabase/functions/word-notes/handler.js";
import { PROVIDERS } from "../../shared/ai.js";
import * as C from "../../wordgo/core.js";

let pass = 0, fail = 0;
const ok = (id, cond, info = "") => { if (cond) { pass++; console.log("PASS", id); } else { fail++; console.log("FAIL", id, info); } };
const known = Object.fromEntries(Object.entries(PROVIDERS).filter(([p]) => p !== "custom").map(([p, v]) => [p, { models: v.models.map(m => m[0]), json: !!v.json }]));
// 词库：常用词排名靠前（2,000 以内），xylophone、zephyr 是生僻词
const common = ["the", "to", "park", "every", "day", "she", "fast", "we", "home", "they", "will", "again", "you", "should", "more", "often", "it", "now", "want", "can", "this", "today", "did", "not", "then", "be", "go", "school", "with", "friend"];
const DICT = { rows: [["run", "", "v. 跑\nn. 跑步", 3, 50, "v", "ran runs running"], ...common.map((w, i) => [w, "", "x. 词", 0, 100 + i, "x", ""]), ["xylophone", "", "n. 木琴", 0, 25000, "n", ""], ["zephyr", "", "n. 和风", 0, 26000, "n", ""], ["notcommon", "", "a. 少见的", 0, 3000, "adj", ""]] };
function setup(o = {}) {
  const db = { sents: new Map(), usage: [], ends: [] };
  const calls = { ai: [] };
  const rpc = async (fn, a) => {
    if (fn === "ai_rate_hit") return { data: true };
    if (fn === "word_sents_get") return { data: a.p_words.map(w => db.sents.get(`${a.p_lang}|${w}|${a.p_hl}`)).filter(Boolean).map(r => JSON.parse(JSON.stringify(r))) };
    if (fn === "word_sents_add") {
      const k = `${a.p_lang}|${a.p_word}|${a.p_hl}`; const r = db.sents.get(k) || { lang: a.p_lang, word: a.p_word, hl: a.p_hl, sents: [] };
      for (const e of a.p_sents) { if (r.sents.length >= a.p_max) break; if (!r.sents.some(x => x.en.toLowerCase() === e.en.toLowerCase())) r.sents.push(e); }
      db.sents.set(k, r); return { data: [JSON.parse(JSON.stringify(r))] };
    }
    if (fn === "word_sents_zh") { const r = db.sents.get(`${a.p_lang}|${a.p_word}|${a.p_hl}`); if (!r) return { data: [] }; r.sents = r.sents.map(s => { const z = a.p_items.find(i => i.en === s.en); return z && !s.zh ? { ...s, zh: z.zh } : s; }); return { data: [JSON.parse(JSON.stringify(r))] }; }
    if (fn === "ai_usage_begin") { db.usage.push(a); return { data: [{ ok: true, res: "r" + db.usage.length }] }; }
    if (fn === "ai_usage_end") { db.ends.push(a); return { data: null }; }
    if (fn === "ai_key_get") return { data: [{ key: "sk-test-1234567890" }] };
    throw new Error("unexpected rpc " + fn);
  };
  const fetch = async (url, init) => {
    if (url.startsWith("https://site.test/data/")) return new Response(JSON.stringify(DICT), { status: 200 });
    const body = JSON.parse(init.body); calls.ai.push({ url, body });
    const content = JSON.stringify(o.reply(body.messages.at(-1).content, calls.ai.length));
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
  };
  const handle = createHandler({ rpc, fetch, known, dictBase: "https://site.test/data", allowedOrigins: [], getUser: async t => (t === "good" ? { id: "u1" } : null) });
  const req = body => handle(new Request("https://fn.test/word-notes", { method: "POST", headers: { authorization: "Bearer good" }, body: JSON.stringify(body) })).then(async r => ({ status: r.status, j: await r.json() }));
  return { db, calls, req };
}
const base = { kind: "sents", lang: "en", hl: "zh-CN", provider: "openai", model: known.openai.models[0] };
const GOOD = [{ en: "She will run to the park every day.", m: "跑", p: "v" }, { en: "We run home today.", m: "跑", p: "vt." }, { en: "They ran fast.", m: "跑", p: "v" }];

// 生成：合格的存进共用表；带生僻词超过 1 个的不收，生僻词进下一轮的 avoid；用的是统一难度（2,000 词）的指令
{
  const s = setup({ reply: (u, n) => ({ items: [{ word: "run", s: n === 1 ? [GOOD[0], { en: "You run with a xylophone and a zephyr.", m: "跑" }, { en: "I run with a xylophone.", m: "跑", p: "v" }, { en: "No target word here.", m: "x" }] : [GOOD[1], GOOD[2]] }] }) });
  const a = await s.req({ ...base, words: [{ w: "run", n: 4 }] });
  const ens = a.j.items[0]?.sents.map(x => x.en) || [];
  ok("SE1 合格的句子存进共用表（每句最多 1 个生词）", a.status === 200 && ens.includes(GOOD[0].en) && ens.includes("I run with a xylophone.") && !ens.some(e => /zephyr/.test(e)) && !ens.includes("No target word here."), JSON.stringify(a.j));
  ok("SE2 不够时再请一轮，生僻词写进 avoid", s.calls.ai.length === 2 && /do NOT use these words, they are too hard: .*(xylophone|zephyr)/.test(s.calls.ai[1].body.messages[1].content) && ens.length === 4, s.calls.ai[1]?.body.messages[1].content.slice(-200));
  const prompt = s.calls.ai[0].body.messages[1].content;
  ok("SE3 指令用统一难度（2,000 词）和词库释义，和 App 同一段文字", prompt === C.sentPromptEn([{ w: "run", mean: "v. 跑", n: 5, avoid: [], old: [] }], { known: 2000, level: 2000, lang: "Chinese" }) && s.calls.ai[0].body.messages[0].content === C.SENT_SYS_EN("Chinese"), prompt.slice(0, 120));
  const one = a.j.items[0].sents.find(x => x.en === GOOD[0].en);
  ok("SE4 每句带意思、词性、内容语言、校验版本、型号", one.m === "跑" && one.p === "v" && one.hl === "zh-CN" && one.v === C.VALIDATOR_VERSION && one.src === base.model);
  ok("SE5 词性整理（vt. → v）", a.j.items[0].sents.find(x => x.en === GOOD[1].en)?.p === "v");
  ok("SE6 每次请 AI 计一次、都成功结束", s.db.usage.length === 2 && s.db.ends.every(e => e.p_ok));
  const b = await s.req({ ...base, words: [{ w: "run", n: 4 }] });
  ok("SE7 再要（App 说还缺几句）：重复的句子不收，指令里带上已有的句子", b.j.items[0].sents.length === 4 && s.calls.ai.length >= 3 && /must differ from these/.test(s.calls.ai[2].body.messages[1].content));
}
// 上限 8 句；词库外的词交回 App；自定义接口交回 App；日语不收
{
  const many = Array.from({ length: 12 }, (_, i) => ({ en: `She will run to the park ${["every day", "today", "again", "now", "more often", "with a friend", "then", "fast", "to school", "home", "this day", "it"][i]}.`, m: "跑", p: "v" }));
  const s = setup({ reply: () => ({ items: [{ word: "run", s: many }] }) });
  for (let i = 0; i < 3; i++) await s.req({ ...base, words: [{ w: "run", n: 4 }] });
  ok("SE8b 每次只补要的 n 句（第一轮够了不再要第二轮）", s.calls.ai.length === 2, s.calls.ai.length);
  ok("SE8 一个词最多 8 句", s.db.sents.get("en|run|zh-CN").sents.length === SENT_MAX, s.db.sents.get("en|run|zh-CN").sents.length);
  const n0 = s.calls.ai.length; const c = await s.req({ ...base, words: [{ w: "run", n: 4 }] });
  ok("SE9 满了不再请 AI", s.calls.ai.length === n0 && c.j.items[0].sents.length === 8);
  const d = await s.req({ ...base, words: [{ w: "qwerty", n: 3 }] });
  ok("SE10 词库外的词交回 App", d.j.personal?.[0] === "qwerty" && s.calls.ai.length === n0);
  const e = await s.req({ ...base, provider: "custom", model: "x", words: [{ w: "the", n: 3 }] });
  ok("SE11 自定义接口交回 App", e.j.personal?.[0] === "the" && s.calls.ai.length === n0);
  const f = await s.req({ ...base, lang: "ja", words: [{ w: "ねこ", n: 3 }] });
  ok("SE12 现在只收英语", f.status === 400);
  for (const [id, w] of [["SE13 n 超出 1～4", [{ w: "run", n: 9 }]], ["SE14 词太多", Array.from({ length: 5 }, (_, i) => ({ w: "w" + i, n: 1 }))], ["SE15 格式不对", ["run"]]]) ok(id, (await s.req({ ...base, words: w })).status === 400);
}
// AI 没返回这个词：记失败；第一轮出错照常报错并退还
{
  const s = setup({ reply: () => ({ items: [] }) });
  const a = await s.req({ ...base, words: [{ w: "run", n: 3 }] });
  ok("SE16 AI 没返回：记失败，不写表", a.j.failed?.[0]?.word === "run" && !s.db.sents.size, JSON.stringify(a.j));
  const s2 = setup({ reply: () => { throw new Error("x"); } });
  const b = await s2.req({ ...base, words: [{ w: "run", n: 3 }] }).catch(e => ({ status: 0, j: String(e) }));
  ok("SE17 AI 返回的不是 JSON：报错并退还", b.status === 502 && s2.db.ends.every(e => e.p_ok === false), JSON.stringify(b));
}
// 译文：只翻译表里真有、还没有译文的句子；App 带来的别的文字不翻译、不存
{
  const s = setup({ reply: u => ({ t: [...u.matchAll(/^\d+\. (.+)$/gm)].map(m => "译：" + m[1]) }) });
  s.db.sents.set("en|run|zh-CN", { lang: "en", word: "run", hl: "zh-CN", sents: [{ en: "A run.", m: "跑" }, { en: "B run.", m: "跑", zh: "已有" }] });
  const a = await s.req({ ...base, kind: "zh", items: [{ word: "run", ens: ["A run.", "B run.", "Hacked text."] }] });
  const ss = a.j.items[0].sents;
  ok("ZH1 补上没有译文的句子并存回共用表", ss[0].zh === "译：A run." && s.db.sents.get("en|run|zh-CN").sents[0].zh === "译：A run.");
  ok("ZH2 已有译文的不重翻；表里没有的句子不翻译", ss[1].zh === "已有" && s.calls.ai.length === 1 && !/Hacked/.test(s.calls.ai[0].body.messages[1].content) && /^1\. A run\.$/m.test(s.calls.ai[0].body.messages[1].content));
  ok("ZH3 指令和 App 的 AI 翻译相同", s.calls.ai[0].body.messages[0].content === C.TR_SYS("Simplified Chinese") && s.calls.ai[0].body.messages[1].content === C.trPrompt(["A run."]));
  const b = await s.req({ ...base, kind: "zh", items: [{ word: "run", ens: ["A run."] }] });
  ok("ZH4 都有译文了：不请 AI", s.calls.ai.length === 1 && b.j.items[0].sents[0].zh === "译：A run.");
  ok("ZH5 格式不对 400", (await s.req({ ...base, kind: "zh", items: [{ word: "run", ens: "A" }] })).status === 400);
  ok("ZH6 不认识的 kind 400", (await s.req({ ...base, kind: "hack", words: ["run"] })).status === 400);
}
// 译文条数对不上：整批不写（防止错位）；按字符截断，不切开四字节字符
{
  const s = setup({ reply: () => ({ t: ["只有一条"] }) });
  s.db.sents.set("en|run|zh-CN", { lang: "en", word: "run", hl: "zh-CN", sents: [{ en: "A run.", m: "跑" }, { en: "B run.", m: "跑" }] });
  await s.req({ ...base, kind: "zh", items: [{ word: "run", ens: ["A run.", "B run."] }] });
  ok("ZH7 AI 少给一条：整批不写进表", s.db.sents.get("en|run|zh-CN").sents.every(x => !x.zh), JSON.stringify(s.db.sents.get("en|run|zh-CN").sents));
  const s2 = setup({ reply: () => ({ t: ["字".repeat(299) + "😀😀"] }) });
  s2.db.sents.set("en|run|zh-CN", { lang: "en", word: "run", hl: "zh-CN", sents: [{ en: "A run.", m: "跑" }] });
  await s2.req({ ...base, kind: "zh", items: [{ word: "run", ens: ["A run."] }] });
  const z = s2.db.sents.get("en|run|zh-CN").sents[0].zh || "";
  ok("ZH8 译文按字符截到 300 个，不切开表情符号", Array.from(z).length === 300 && z.endsWith("😀") && !/[\uD800-\uDBFF]$/.test(z), Array.from(z).length);
}
console.log(`word-notes sents: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

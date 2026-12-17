// 单词go 纯逻辑测试：node wordgo/tests/core.test.mjs
// 不联网、不调用 AI；词汇量测验用固定种子模拟不同水平的用户
import * as C from "../core.js";
import { readFileSync } from "node:fs";
const D = JSON.parse(readFileSync(new URL("../data/en.json", import.meta.url)));
const fakes = JSON.parse(readFileSync(new URL("../data/en-fake.json", import.meta.url)));
const byWord = new Map(), forms = new Map();
for (const [w, , , , rank, pos, f] of D.rows) { byWord.set(w, { rank, pos }); for (const x of f ? f.split(" ") : []) { if (!forms.has(x)) forms.set(x, []); forms.get(x).push(w); } }
const IRREG = { am: "be", are: "be", is: "be", was: "be", were: "be", has: "have", had: "have", did: "do", children: "child", people: "person" };
for (const [f, w] of Object.entries(IRREG)) { if (!forms.has(f)) forms.set(f, []); forms.get(f).unshift(w); }
const lex = { has: w => byWord.has(w), forms: w => forms.get(w) || [] };
const pools = C.BANDS.map(([a, b]) => D.rows.filter(r => r[4] >= a && r[4] <= b && r[0].length > 2 && !r[0].includes("-") && !["abbr", "int", "art"].includes(r[5])).map(r => r[0]));

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, info = "") { if (cond) pass++; else { fail++; fails.push(name + (info ? "：" + info : "")); } console.log(`${cond ? "PASS" : "FAIL"}  ${name}${info ? "  " + info : ""}`); }

// ---------- T19 词形、大小写、缩写、连字符、子串 ----------
const knownTop = w => (byWord.get(w)?.rank ?? 1e9) <= 3000;
const chk = (s, t) => C.checkSentence(s, t, lex, knownTop);
ok("T19 不规则变化命中目标词 ran→run", chk("She ran to the shop.", "run").hit);
ok("T19 复数命中 apples→apple", chk("I bought three apples.", "apple").hit);
ok("T19 缩写 don't 不算生词", chk("I don't like it.", "like").extra === 0, JSON.stringify(chk("I don't like it.", "like").unknown));
ok("T19 子串不误命中 cat ≠ category", !chk("This category is new.", "cat").hit);
ok("T19 连字符目标 well-known 命中并只标一段", (() => { const r = chk("He is a well-known man.", "well-known"); return r.hit && r.spans.length === 1; })());
ok("T19 短语目标 give up 命中 gave up", chk("She gave up too soon.", "give up").hit);
ok("T19 句中专名算生词（不自动当会）", chk("We met Zorblax at the park.", "park").extra === 1);
ok("T19 句首大写普通词按普通词判断", chk("Yesterday we went home.", "home").extra === 0, JSON.stringify(chk("Yesterday we went home.", "home").unknown));
ok("T19 星期不算生词", chk("We meet on Monday.", "meet").extra === 0);
ok("T19 难词被检出 ostentatious", chk("She wore an ostentatious hat.", "hat").unknown.includes("ostentatious"));
ok("T19 单个字母（除 a/I）算生词", chk("Press x now.", "press").unknown.includes("x"));
ok("T19 不是「任一候选认识就过」：用最可信原形判断", (() => { const c = C.lemmaCandidates("found", lex); return c[0] === "found"; })(), JSON.stringify(C.lemmaCandidates("found", lex)));

// ---------- T10/T09 干扰项 ----------
ok("T09 近义释义被排除", C.pickDistractors(["放弃，抛弃"], ["抛弃，丢弃", "桌子", "快速的", "苹果", "跑"]).every(d => !d.includes("抛弃")));
ok("T09 选项互不重叠（包含关系也算）", (() => { const d = C.pickDistractors(["红色"], ["桌子", "小桌子", "椅子", "苹果"]); return !(d.includes("桌子") && d.includes("小桌子")); })());
ok("T09 不足 3 个时如实返回（调用方换题型）", C.pickDistractors(["a"], ["a", "a"]).length < 3);

// ---------- T06 复习 ----------
let p = C.nextProg(null, 3, 0); ok("T06 第一次认识：间隔 1 天", p.iv === 1 && p.n === 1);
p = C.nextProg(p, 3, 1); ok("T06 第二次认识：复习节点第 1→2 天，间隔 1 天", p.iv === 1 && p.st === 1);
{ let q = p; for (const iv of [2, 3, 8, 15]) { q = C.nextProg(q, 3, 2); ok(`T06 复习节点：下一间隔 ${iv} 天`, q.iv === iv && !q.ms, JSON.stringify(q)); } q = C.nextProg(q, 3, 3); ok("T06 第 30 天也答对：已掌握", q.ms === 1, JSON.stringify(q)); }
p = C.nextProg(p, 1, 2); ok("T06 忘了：间隔归零、忘记次数+1", p.iv === 0 && p.lap === 1 && p.due === 2 + 600000);

// ---------- T13 词汇量测验模拟 ----------
function simulate(profile, seed) {
  const r = C.rng(seed * 977 + 13);
  const truth = new Map(); // 每个词这个人真的认不认识（固定）
  const knows = w => { if (!truth.has(w)) truth.set(w, r() < profile.p(byWord.get(w).rank)); return truth.get(w); };
  const T = C.newTest(pools, fakes, seed);
  let it, n = 0;
  while ((it = C.nextTestItem(T, pools)) && n++ < 400) {
    if (it.fake) { C.answerTest(T, it, r() < profile.fa); continue; }
    const k = knows(it.w);
    const say = profile.guess != null ? r() < profile.guess : k || r() < (profile.lie || 0);
    let ver;
    if (say && r() < C.TEST.verifyP) ver = k ? r() < 0.95 : r() < 0.25;
    C.answerTest(T, it, say, ver);
  }
  const est = C.estimate(T);
  // 真实词汇量：词库每段里按同样概率认识的期望数
  let trueN = 0; pools.forEach(pool => { for (const w of pool) trueN += profile.p(byWord.get(w).rank); });
  return { est, trueN, answered: T.ans.length, fakesShown: T.ans.filter(a => a.fake).length };
}
const logistic = (c, w) => rank => 1 / (1 + Math.exp((rank - c) / w));
const profiles = {
  初学者: { p: r => r <= 1000 ? 0.95 : r >= 4000 ? 0 : 0.95 * (4000 - r) / 3000, fa: 0.02 },
  中级: { p: r => 0.97 * logistic(5000, 1200)(r), fa: 0.05 },
  高级: { p: r => 0.98 * logistic(15000, 4000)(r), fa: 0.05 },
  偏科: { p: r => r >= 10001 && r <= 12000 ? 0.7 : 0.97 * logistic(5000, 1200)(r), fa: 0.05 },
  乱点: { p: r => 0.97 * logistic(3000, 800)(r), fa: 0.5, guess: 0.5 },
  全部认识: { p: () => 1, fa: 0 },
  全不认识: { p: () => 0, fa: 0 },
};
console.log("\n词汇量测验模拟（每种 200 次，固定种子 1..200）");
console.log("类型     真实期望  估计中位  平均绝对误差  相对误差  90%区间覆盖率  平均题数  可靠性标记");
for (const [name, pr] of Object.entries(profiles)) {
  const runs = []; for (let s = 1; s <= 200; s++) runs.push(simulate(pr, s));
  const trueN = runs[0].trueN;
  const ests = runs.map(r => r.est.est).sort((a, b) => a - b);
  const mae = runs.reduce((s, r) => s + Math.abs(r.est.est - trueN), 0) / runs.length;
  const cover = runs.filter(r => r.est.lo <= trueN && trueN <= r.est.hi).length / runs.length;
  const len = runs.reduce((s, r) => s + r.answered, 0) / runs.length;
  const flag = runs.filter(r => r.est.quality !== "ok").length / runs.length;
  const fakesAll = runs.every(r => r.fakesShown === C.TEST.fakes);
  console.log(`${name.padEnd(6, "　")}  ${String(Math.round(trueN)).padStart(7)}  ${String(ests[100]).padStart(7)}  ${String(Math.round(mae)).padStart(10)}  ${(mae / Math.max(trueN, 1) * 100).toFixed(0).padStart(6)}%  ${(cover * 100).toFixed(0).padStart(10)}%  ${len.toFixed(0).padStart(7)}  ${(flag * 100).toFixed(0)}% 标为不可靠`);
  if (name === "乱点") ok("T13 乱点：多数结果被标为不可靠", flag >= 0.8, (flag * 100).toFixed(0) + "%");
  else if (name !== "全不认识") ok(`T13 ${name}：90% 区间覆盖率 ≥ 75%`, cover >= 0.75, (cover * 100).toFixed(0) + "%");
  ok(`T13 ${name}：8 个假词都出过`, fakesAll);
  ok(`T13 ${name}：题数 ≤ 110`, len <= 110, len.toFixed(0));
}
// 词性缩写和四选一选项格式
ok("POS 缩写：a.→adj.、ad.→adv.、interj.→int.，其他不变", C.normPos("a. 好的\nad. 很快地\nvt. 放弃\ninterj. 哎呀\nn. 苹果") === "adj. 好的\nadv. 很快地\nvt. 放弃\nint. 哎呀\nn. 苹果", C.normPos("a. 好的\nad. 很快地"));
ok("POS 缩写：只改行首的词性，不改释义里的字母", C.normPos("n. a.m. 上午") === "n. a.m. 上午" && C.normPos("a.m. 上午") === "a.m. 上午", C.normPos("n. a.m. 上午"));
ok("POS 缩写：连写的词性都改（a. ad. → adj. adv.）", C.normPos("a. ad. 快") === "adj. adv. 快", C.normPos("a. ad. 快"));
ok("四选一正确项：取和本句意思对应的那一行，带词性", C.rightLine("n. 裂缝，爆裂声\nv. 爆裂，裂开\nadj. 第一流的", "裂开") === "v. 爆裂，裂开");
ok("四选一正确项：本句意思对不上、词典只有一种词性时用第一行", C.rightLine("n. 裂缝\nn. 缝隙", "完全无关") === "n. 裂缝");
ok("四选一正确项（R25-1）：本句意思对不上、词典有多种词性、又不知道本句词性 → 不出四选一", C.rightLine("n. 堆，大堆\nvt. 堆起\nvi. 堆积", "义1") === "");
ok("四选一正确项（R25-1）：知道本句是动词 → 取动词行，不取第一行的名词", C.rightLine("n. 堆，大堆\nvt. 堆起\nvi. 堆积", "义1", "v") === "vt. 堆起");
ok("四选一正确项：本句词性的几行里取和本句意思重合的那一行", C.rightLine("n. 堆\nvt. 堆起\nvi. 堆积，挤", "挤", "v") === "vi. 堆积，挤");
ok("四选一正确项：本句意思碰巧和别的词性重合时，仍以本句词性为准", C.rightLine("n. 堆\nvt. 堆起", "堆", "v") === "vt. 堆起");
ok("四选一正确项：词典里没有本句的词性 → 不出四选一", C.rightLine("n. 苹果", "吃", "v") === "");
ok("四选一正确项：词典释义不带词性（自建词库）时照常取第一行", C.rightLine("放弃", "", "v") === "放弃");
ok("词性归组：vt. vi. v. 都是动词；a. 是 adj；ad. 是 adv", C.posGroup("vt") === "v" && C.posGroup("vi.") === "v" && C.posGroup("a") === "adj" && C.posGroup("ad") === "adv" && C.posGroup("n") === "n");
{ const ds = C.choiceDistractors("adj. 快的", ["adj. 快的"], ["n. 桌子\nadj. 红色的", "adj. 高的", "v. 跑\nadj. 冷的", "n. 苹果", "adj. 迅速的，快的"]);
  ok("四选一干扰项：都带和正确项相同的词性", ds.length === 3 && ds.every(d => C.posTag(d) === "adj"), JSON.stringify(ds));
  ok("四选一干扰项：和正确项意思重叠的不选", !ds.some(d => d.includes("快的"))); }
{ const ds = C.choiceDistractors("vt. 放弃", ["vt. 放弃"], ["n. 桌子", "n. 椅子", "vt. 打开", "n. 苹果"]);
  ok("四选一干扰项（R25-6）：同词性不够时不混入别的词性，少给（改出别的题型）", ds.length === 1 && ds[0] === "vt. 打开", JSON.stringify(ds)); }
{ const ds = C.choiceDistractors("v. 登记，预订", ["v. 登记，预订"], ["n. 桌子\nvt. 摆放", "vi. 跑步", "n. 苹果\nv. 吃", "vt. 打开", "n. 书"]);
  ok("四选一干扰项（R25-6）：正确项是 v. 时，vt. vi. 也算同一词性组，不出现 n.", ds.length === 3 && ds.every(d => C.posGroup(C.posTag(d)) === "v"), JSON.stringify(ds)); }
{ const ds = C.choiceDistractors("放弃", ["放弃"], ["n. 桌子", "椅子", "vt. 打开"]);
  ok("四选一干扰项：正确项没有词性时，干扰项也都不带", ds.length === 3 && ds.every(d => !C.posTag(d)), JSON.stringify(ds)); }
// 连续答错 / 答对次数（单词本分色、连错 3 次自动加入）
{ let q = C.nextProg(null, 1, 0); q = C.nextProg(q, 1, 1); ok("连错计数：两次不认识 → cw=2, wr=2, cr=0", q.cw === 2 && q.wr === 2 && q.cr === 0, JSON.stringify(q));
  q = C.nextProg(q, 1, 2); ok("连错计数：第三次 → cw=3", q.cw === 3 && q.wr === 3);
  q = C.nextProg(q, 3, 3); ok("答对一次：连错清零、累计答错保留、连对 1", q.cw === 0 && q.wr === 3 && q.cr === 1, JSON.stringify(q));
  q = C.nextProg(C.nextProg(q, 3, 4), 3, 5); ok("连对三次 → cr=3", q.cr === 3 && q.cw === 0);
  q = C.nextProg(q, 2, 6); ok("「模糊」：连对、连错都清零，累计答错不变", q.cr === 0 && q.cw === 0 && q.wr === 3, JSON.stringify(q));
  const old = C.nextProg({ n: 2, iv: 3, ef: 2.5, lap: 0, first: 0, due: 0 }, 1, 9); ok("旧记录（没有计数字段）答错：从 1 开始计", old.cw === 1 && old.wr === 1 && old.cr === 0, JSON.stringify(old)); }
// ---------- #42 流式：只取写完整的例句；SSE 两种格式 ----------
{ const full = '{"items":[{"word":"run","s":[{"en":"I run every day.","m":"跑","p":"v"},{"en":"He said \\"run\\" {now}.","m":"跑","p":"v"},{"en":"We ran';
  const a = C.partialSentences(full);
  ok("#42 半截 JSON：取出写完整的两句（含转义引号和花括号），没写完的第三句不算", a.length === 2 && a[0].en === "I run every day." && a[1].en === 'He said "run" {now}.', JSON.stringify(a));
  ok("#42 还没写到 s 数组：空", C.partialSentences('{"items":[{"word":"ru').length === 0);
  ok("#42 写完整的 JSON：全部取出", C.partialSentences(full + ' home.","m":"跑","p":"v"}]}]}').length === 3);
  ok("#42 代码块包着也能取", C.partialSentences('```json\n{"items":[{"word":"x","s":[{"en":"A b c.","m":"m"}').length === 1);
  const two = '{"items":[{"word":"run","s":[{"en":"I run.","m":"跑"},{"en":"Run now.","m":"跑"}]},{"word":"set","s":[{"en":"Set it.","m":"放"},{"en":"Set';
  const it = C.partialItems(two);
  ok("#42 几个词一起：按词分开，各取写完整的句子", it.length === 2 && it[0].word === "run" && it[0].s.length === 2 && it[1].word === "set" && it[1].s.length === 1, JSON.stringify(it));
  let r = C.sseText("", 'data: {"choices":[{"delta":{"content":"{\\"it"}}]}\n\ndata: {"choices":[{"delta":{"content":"ems\\""}}]}\ndata: {"choi');
  ok("#42 SSE（OpenAI 兼容）：拼出正文，半行留到下次", r.text === '{"items"' && r.buf === 'data: {"choi', JSON.stringify(r));
  r = C.sseText(r.buf, 'ces":[{"delta":{"content":":"}}]}\ndata: [DONE]\n');
  ok("#42 SSE：接上半行；[DONE] 忽略", r.text === ":" && r.buf === "", JSON.stringify(r));
  r = C.sseText("", 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":3}}\n');
  ok("#42 SSE（Claude）：取 content_block_delta 的文字", r.text === "Hi", JSON.stringify(r));
  r = C.sseText("", 'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":4000}}\n');
  ok("Claude 流式：思考内容不算正文；读出结束原因 max_tokens", r.text === "" && r.stop === "max_tokens", JSON.stringify(r)); }
// #62 日语：用手写的分词结果测 checkJa（不依赖 kuromoji）
{ const k = [["私", "私", "名詞", "代名詞", "ワタシ"], ["は", "は", "助詞", "係助詞", "ハ"], ["田中", "田中", "名詞", "固有名詞", "タナカ"], ["と", "と", "助詞", "格助詞", "ト"], ["りんご", "りんご", "名詞", "一般", "リンゴ"], ["を", "を", "助詞", "格助詞", "ヲ"], ["食べ", "食べる", "動詞", "自立", "タベ"], ["まし", "ます", "助動詞", "*", "マシ"], ["た", "た", "助動詞", "*", "タ"], ["。", "。", "記号", "句点", "。"]];
  const dictJ = { "私": ["私|わたし"], "りんご": ["林檎|りんご"], "食べる": ["食べる|たべる"] };
  const r = C.checkJa(k, "食べる|たべる", b => dictJ[b] || [], w => w !== "林檎|りんご");
  ok("#62 checkJa：找到目标词（原形）；助词、助动词、符号不算；专有名词另记；没掌握的词按词键记生词", r.hit && JSON.stringify(r.unknown) === '["林檎|りんご"]' && JSON.stringify(r.names) === '["田中"]' && r.extra === 2, JSON.stringify(r));
  ok("#62 jaTargetSpans：字符位置对", JSON.stringify(C.jaTargetSpans(k, "食べる|たべる").map(x => x.slice(0, 2))) === "[[9,11]]", JSON.stringify(C.jaTargetSpans(k, "食べる|たべる")));
  ok("#62 checkJa：句中没有目标词时 hit=false", !C.checkJa(k, "飲む|のむ", b => dictJ[b] || [], () => true).hit);
  ok("#62 kata2hira", C.kata2hira("タベ") === "たべ"); }
// #63 韩语：原形核对
{ const look = l => [l + "#0"], yes = () => true;
  ok("#63 checkKo：不规则活用也能找到（들었어요、써요、공부했어요）", ["어제 음악을 들었어요.|어제,음악,듣다|듣다#0", "편지를 써요.|편지,쓰다|쓰다#0", "도서관에서 공부했어요.|도서관,공부하다|공부하다#0", "이 단어의 뜻을 몰라요.|이,단어,뜻,모르다|모르다#0"].every(x => { const [t, l, w] = x.split("|"); return C.checkKo(t, l.split(","), w, look, yes).hit; }));
  ok("#63 checkKo：漏报实词、多报句中没有的词、目标不在原形里 → 不合格", !C.checkKo("저는 매일 학교에 가요.", ["저", "학교", "가다"], "가다#0", look, yes).hit && !C.checkKo("아침에 빵을 먹었어요.", ["아침", "빵", "먹다", "우유"], "먹다#0", look, yes).hit && !C.checkKo("그 책은 다 팔렸어요.", ["그", "책", "다", "팔리다"], "팔다#0", look, yes).hit);
  const r = C.checkKo("버스를 타고 회사에 갑니다.", ["버스", "타다", "회사", "가다"], "가다#0", look, w => w !== "회사#0");
  ok("#63 checkKo：目标位置取词开头的「갑」，不取「타고」里的「고」；没掌握的词记生词", r.hit && JSON.stringify(r.spans) === "[[11,12]]" && JSON.stringify(r.unknown) === '["회사#0"]', JSON.stringify(r)); }
// #101 日语「选择读音」干扰项：用词里各个汉字的其他读音拼，送假名原样保留
{ const K = { "生": ["セイ、ショウ", "い.きる、う.まれる、なま", ""], "活": ["カツ", "い.きる", ""], "学": ["ガク", "まな.ぶ", ""], "校": ["コウ、キョウ", "", ""], "済": ["サイ、セイ", "す.む、す.ます", "济"], "載": ["サイ", "の.せる、の.る", "载"] };
  const ro = k => C.kanjiReadings(K[k]);
  ok("#101 kanjiReadings：音读转平假名，训读去掉送假名部分", JSON.stringify(ro("生")) === '["せい","しょう","い","う","なま"]', JSON.stringify(ro("生")));
  ok("#101 jaSplitReading：学校 がっこう 按字对齐（促音化也认）", JSON.stringify(C.jaSplitReading("学校", "がっこう", ro).map(x => x.cur)) === '["がっ","こう"]');
  ok("#101 jaSplitReading：送假名单独一段", JSON.stringify(C.jaSplitReading("済ませる", "すませる", ro)) === '[{"k":"済","cur":"す","fit":true},{"t":"ませる"}]');
  const r = C.rng(3), v1 = C.jaReadingVariants("生活", "せいかつ", ro, new Set(), 3, r), v2 = C.jaReadingVariants("済ませる", "すませる", ro, new Set(["さいませる"]), 3, r);
  ok("#101 jaReadingVariants：生活 拼出 3 个不同的错误读音，都是平假名、没有「ー」", v1.length === 3 && new Set(v1).size === 3 && !v1.includes("せいかつ") && v1.every(x => /^[ぁ-ゖ]+$/.test(x)), JSON.stringify(v1));
  ok("#101 jaReadingVariants：只有一个汉字的词（済ませる）不拼，交给其他词的读音（教研抽查①：空く あく、良い いい 这类本身也是正确读音）", v2.length === 0, JSON.stringify(v2));
  const v3 = C.jaReadingVariants("学生", "がくせい", ro, new Set(), 3, C.rng(5));
  ok("#101 jaReadingVariants：两个汉字的词照常拼", v3.length >= 1 && !v3.includes("がくせい"), JSON.stringify(v3));
  ok("#101 jaReadingVariants：对不上读音时返回空（交给其他办法）", C.jaReadingVariants("大人", "おとな", k => [], new Set()).length === 0); }
// #101 教研抽查（1.07）：用真实词库和 KANJIDIC2 全量生成一遍——单字词不出干扰项；汉字后面紧跟送假名时只用音读和带「.」的训读词干，不再出「なやみむ」「おいきにはいり」这类送假名重复
{ const fs = await import("node:fs"); const dir = new URL("../data/", import.meta.url);
  const KJ = JSON.parse(fs.readFileSync(new URL("ja-kanji.json", dir))).rows, JA = JSON.parse(fs.readFileSync(new URL("ja.json", dir))).rows;
  const ro = k => C.kanjiReadings(KJ[k]), st = k => C.kanjiStems(KJ[k]);
  ok("#101 kanjiStems：悩 只给音读和带「.」的词干（なや），不给整词训读", JSON.stringify(st("悩")) === JSON.stringify(C.kanjiStems(["ノウ", "なや.む、なや.ます、なや.ましい、なやみ", ""])) && !st("悩").includes("なやみ"), JSON.stringify(st("悩")));
  const han = /\p{Script=Han}|々/u; let single = 0, dup = 0, words = 0, made = 0; const dupEx = [], singleEx = [];
  for (const row of JA) { if (row[4] > 8000) continue; const [head] = String(row[0]).split("|"); const right = row[1]; if (!han.test(head) || !/^[ぁ-ゖ]+$/.test(right)) continue;
    words++; const v = C.jaReadingVariants(head, right, ro, new Set(), 3, C.rng(words), st); if (v.length) made++;
    const nk = [...head].filter(ch => han.test(ch)).length;
    if (nk < 2 && v.length) { single++; if (singleEx.length < 3) singleEx.push(head + ":" + v.join("/")); }
    // 送假名重复：按规则能拼出的全部读音（汉字紧跟送假名的位置只许原读音或 stems）里必须有这个干扰项
    const segs = C.jaSplitReading(head, right, ro); if (!segs || !v.length) continue;
    let all = [""]; for (let i = 0; i < segs.length && all.length < 20000; i++) { const q = segs[i];
      const opts = q.t != null ? [q.t] : [...new Set([q.cur, ...(segs[i + 1]?.t != null ? st(q.k) : ro(q.k))])]; all = all.flatMap(x => opts.map(o => x + o)); }
    const can = new Set(all);
    for (const x of v) if (all.length < 20000 && !can.has(x)) { dup++; if (dupEx.length < 3) dupEx.push(head + "→" + x); } }
  ok("#101 全量（词频 8000 内带汉字的词）：单字词不出干扰项", single === 0, `words=${words} made=${made} single=${single} ${singleEx.join(" ")}`);
  ok("#101 全量：汉字紧跟送假名时不用整词训读（没有 なやみむ 这类重复）", dup === 0, `dup=${dup} ${dupEx.join(" ")}`);
  const ok2 = C.jaReadingVariants("お気に入り", "おきにいり", ro, new Set(), 3, C.rng(7), st);
  ok("#101 お気に入り：干扰项里没有「おいきに…」", ok2.every(x => !x.startsWith("おいきに")), JSON.stringify(ok2));
  ok("#101 空く、良い、皆、悩む：单字词返回空", ["空く|すく", "良い|よい", "皆|みな", "悩む|なやむ"].every(t => { const [h, r] = t.split("|"); return C.jaReadingVariants(h, r, ro, new Set(), 3, C.rng(1), st).length === 0; }));
}
console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
if (fail) { console.log("失败：\n" + fails.join("\n")); process.exitCode = 1; }

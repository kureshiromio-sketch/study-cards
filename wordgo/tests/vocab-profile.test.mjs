// 个人词汇档案与智能筛除（vocab-profile.js）单元测试：node wordgo/tests/vocab-profile.test.mjs
// 对应任务书 11.3：A05 模式隔离、A06 证据等级、A07 筛除安全、A08 可撤销、A09 不动学习记录、A10 计数一致、A13 版本兼容（纯逻辑部分）
import { readFileSync } from "node:fs";
import * as C from "../core.js";
import * as V2 from "../vocab-test-v2.js?v=1.05";
import * as VP from "../vocab-profile.js?v=1.05";

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name + (info ? " — " + info : "")); } };

const root = new URL("../", import.meta.url);
const d = JSON.parse(readFileSync(new URL("data/en.json", root)));
const fakes = JSON.parse(readFileSync(new URL("data/en-fake.json", root)));
const pools = C.BANDS.map(([a, b]) => d.rows.filter(r => r[4] >= a && r[4] <= b && r[0].length > 2 && !r[0].includes("-") && !["abbr", "int", "art"].includes(r[5])).map(r => ({ w: r[0], rank: r[4] })));
const pop = V2.population(pools);
const rankOf = new Map(pools.flat().map(e => [e.w, e.rank]));

function runTest(mode, seed, cut, stopAt) {
  const r = C.rng(seed); const T = V2.newTestV2(mode, pop, fakes, seed); let it, i = 0;
  while ((it = V2.nextItemV2(T, pop)) && (!stopAt || i++ < stopAt)) {
    if (it.fake) { V2.answerV2(T, it, false); continue; }
    const k = rankOf.get(it.w) <= cut; const y = k ? r() < 0.97 : r() < 0.02;
    V2.answerV2(T, it, y, y && it.verify ? (k ? "correct" : "wrong") : undefined);
  }
  const res = V2.estimateV2(T, pop);
  return VP.testRecord(T, res, { testId: mode + seed, startedAt: 1000 + seed, completedAt: 2000 + seed });
}
// 高水平用户（前 12000 都认识）的完整测验：高频段应当可筛除
const full = runTest("full", 7, 12000), quick = runTest("quick", 8, 12000);

// ---------- 记录 ----------
ok("R01 测验记录：只含必要字段，obs 可解析，题数一致", full.v === 2 && full.mode === "full" && VP.parseObs(full).words.size + VP.parseObs(full).fakeN === full.obs.split("\n").length);
ok("R02 记录可 JSON 往返（存进 items.data）", JSON.stringify(JSON.parse(JSON.stringify(full))) === JSON.stringify(full));
ok("R03 记录不大（<8KB）", JSON.stringify(full).length < 8192, JSON.stringify(full).length + " 字节");
{ const later = { ...quick, completedAt: 9e9 };
  ok("A05 档案只取完整测验：更新的快速测验不覆盖档案", VP.pickProfile([full, later], pop.hash).testId === full.testId && VP.latestTest([full, later]).testId === later.testId);
  ok("A05 只有快速测验时没有档案", VP.pickProfile([quick], pop.hash) === null);
  const low = { ...full, testId: "low", quality: "low", completedAt: 9e9 };
  ok("A05 质量低的完整测验不成为档案", VP.pickProfile([full, low], pop.hash).testId === full.testId);
  ok("A13 词库总体变了（版本不同）：旧完整测验不再作为档案", VP.pickProfile([full], "other-hash") === null);
  ok("A13 V1 记录、坏记录被忽略，不报错", VP.sortTests([{ est: 1 }, null, { v: 2, mode: "x" }, full]).length === 1); }
{ const recs = Array.from({ length: 25 }, (_, i) => ({ ...quick, testId: "q" + i, completedAt: i })).concat(Array.from({ length: 22 }, (_, i) => ({ ...full, testId: "f" + i, completedAt: i })));
  const del = VP.prunable(recs, new Set(["f0"]));
  ok("R04 每种模式只保留最近 20 次；被筛除决定引用的不删", del.length === 5 + 1 && del.includes("q0") && !del.includes("f0") && del.includes("f1") && !del.includes("q24"), del.join());
  // 架构评审 A：连续 20 次以上低质量完整测验，档案（最近的合格完整测验）不能被删
  const lows = Array.from({ length: 23 }, (_, i) => ({ ...full, testId: "L" + i, quality: "low", completedAt: 100 + i }));
  const good = { ...full, testId: "good", completedAt: 50 };
  const del2 = VP.prunable([good, ...lows], new Set(), pop.hash);
  ok("R04 连续 20 次以上低质量完整测验后，当前档案仍保留", !del2.includes("good") && VP.pickProfile([good, ...lows].filter(r => !del2.includes(r.testId)), pop.hash)?.testId === "good", del2.join()); }

// ---------- A06 证据等级 ----------
const idx = VP.indexProfile(full);
const obs = [...idx.obs];
const wNo = obs.find(([, c]) => c === 0)?.[0], wOk = obs.find(([, c]) => c === 2)?.[0], wSelf = obs.find(([, c]) => c === 1)?.[0];
const K = (w, prog) => VP.wordKnowledge(w, { prog, idx, rank: rankOf.get(w) ?? null });
ok("A06 测验里自评不认识 → CONFIRMED_UNKNOWN，不可筛除", K(wNo).state === "CONFIRMED_UNKNOWN" && !K(wNo).skipEligible);
ok("A06 抽查答对 → CONFIRMED_KNOWN（直接证据），不算推断筛除候选", !wOk || (K(wOk).state === "CONFIRMED_KNOWN" && !K(wOk).skipEligible));
ok("A06 只自评认识 → SELF_REPORTED_KNOWN", !wSelf || K(wSelf).state === "SELF_REPORTED_KNOWN");
const topUntested = pop.bands[0].words.find(w => !idx.obs.has(w));
ok("A06 没测过的高频词（高水平用户）→ INFERRED_KNOWN，可筛除", K(topUntested).state === "INFERRED_KNOWN" && K(topUntested).skipEligible, JSON.stringify(K(topUntested)));
ok("A06 主动重学优先于一切推测", K(topUntested, { want: true }).state === "LEARNING");
ok("A06 手动标为掌握 → CONFIRMED_KNOWN", K(wNo, { known: true, n: 1 }).state === "CONFIRMED_KNOWN");
ok("A06 近期忘记（lap 且间隔 <7 天）优先于测验认识", K(wOk || wSelf, { n: 3, lap: 1, iv: 1 }).state === "CONFIRMED_UNKNOWN");
ok("A06 正在学 → LEARNING，不被推测覆盖", K(topUntested, { n: 1, iv: 1 }).state === "LEARNING");
ok("A06 复习间隔 ≥7 天 → CONFIRMED_KNOWN", K(topUntested, { n: 4, iv: 9 }).state === "CONFIRMED_KNOWN");
ok("A06 测评总体外的词：UNCERTAIN、p 为空（不编造概率）", VP.wordKnowledge("zzqx", { idx, rank: null }).state === "UNCERTAIN" && VP.wordKnowledge("zzqx", { idx, rank: null }).p === null);
ok("A06 没有档案：UNCERTAIN（no-profile）", VP.wordKnowledge(topUntested, { idx: null, rank: 10 }).source === "no-profile");
const lowBandWord = pop.bands[13].words.find(w => !idx.obs.has(w));
ok("A06 低频段（用户不认识）不可筛除，例句里也不当作认识", !K(lowBandWord).skipEligible && !VP.usableInSentence(K(lowBandWord)));
ok("M4 例句可用：负面证据优先于高频推断", !VP.usableInSentence(K(wNo)) && VP.usableInSentence(K(topUntested)));

// ---------- A07 / A08 / A09 / A10 筛除 ----------
const book = [...pop.bands[0].words.slice(0, 200), ...pop.bands[13].words.slice(0, 100), wNo, "zzqx"].filter(Boolean);
const prog = new Map([[book[0], { n: 2, iv: 3, due: 1 }], [book[1], { want: true }], [book[2], { known: true }]]);
const ctx = { progOf: w => prog.get(w), rankOf: w => rankOf.get(w) ?? null, idx, popHash: pop.hash };
const P = VP.skipPreview(book, ctx);
const sum = P.candidates.length + P.direct.length + P.learning.length + P.negative.length + P.uncertain.length;
ok("A10 预览分类互不重叠、合计等于总数", sum === P.total && new Set([...P.candidates, ...P.direct, ...P.learning, ...P.negative, ...P.uncertain]).size === P.total);
ok("A07 学习中、重学、已掌握、负面证据、词库外的词都不在候选里", ![book[0], book[1], book[2], wNo, "zzqx"].some(w => P.candidates.includes(w)));
ok("A07 低频段（不认识）的词不在候选里", !pop.bands[13].words.slice(0, 100).some(w => P.candidates.includes(w)));
ok("A07 高频段有候选（规则不是保守到不起作用）", P.candidates.length > 100, P.candidates.length);
{ const qIdx = VP.indexProfile({ ...quick, skipGate: false });
  ok("A07 快速测验或不合格的测验：没有任何候选", VP.skipPreview(book, { ...ctx, idx: qIdx }).candidates.length === 0);
  ok("A07 没有档案：没有候选", VP.skipPreview(book, { ...ctx, idx: null }).candidates.length === 0); }
const hash = VP.bookHash(book);
const rec = { status: "active", op: "o1", testId: full.testId, pop: pop.hash, bookHash: hash, policy: VP.POLICY, excl: [], at: 1 };
const act = VP.activeSkip(rec, [full], book, ctx);
ok("A08 确认后生效集合 = 预览的候选", act.active && act.set.size === P.candidates.length && P.candidates.every(w => act.set.has(w)));
ok("A08 逐词取消：被排除的词回到队列", VP.activeSkip({ ...rec, excl: [P.candidates[0]] }, [full], book, ctx).set.has(P.candidates[0]) === false);
ok("A08 整体恢复（undone）：不再筛除任何词", VP.activeSkip({ ...rec, status: "undone" }, [full], book, ctx).set.size === 0);
ok("A08 词库内容变了：决定不再生效（需要重新预览）", VP.activeSkip(rec, [full], book.slice(1), ctx).reason === "book-changed");
ok("A08 依据的测验记录不见了：不生效", VP.activeSkip(rec, [], book, ctx).reason === "test-missing");
ok("A08 规则版本变了：不生效", VP.activeSkip({ ...rec, policy: "old" }, [full], book, ctx).reason === "policy-changed");
{ const c = P.candidates[5]; const p2 = new Map(prog); p2.set(c, { n: 1, iv: 0, lap: 1, due: 1 });
  ok("A09 筛除后又学了 / 忘了的词：自动回到学习（学习记录优先）", !VP.activeSkip(rec, [full], book, { ...ctx, progOf: w => p2.get(w) }).set.has(c)); }
ok("A11 预览令牌绑定账号、语言、词库、内容、测验", VP.previewToken("A", "en", "tag:cet4", hash, "t1") !== VP.previewToken("B", "en", "tag:cet4", hash, "t1") && VP.previewToken("A", "en", "tag:cet4", hash, "t1") !== VP.previewToken("A", "ja", "tag:cet4", hash, "t1"));

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);

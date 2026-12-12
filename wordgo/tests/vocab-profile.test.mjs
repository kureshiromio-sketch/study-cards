// 个人词汇档案与智能筛除（vocab-profile.js）单元测试：node wordgo/tests/vocab-profile.test.mjs
// 对应任务书 11.3：A05 模式隔离、A06 证据等级、A07 不按推断筛除、A13 版本兼容（纯逻辑部分）；A08～A11 随智能筛除一起停用（教研 #76）
import { readFileSync } from "node:fs";
import * as C from "../core.js";
import * as V2 from "../vocab-test-v2.js?v=1.06";
import * as VP from "../vocab-profile.js?v=1.06";

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name + (info ? " — " + info : "")); } };

const root = new URL("../", import.meta.url);
const d = JSON.parse(readFileSync(new URL("data/en.json", root)));
const fakes = JSON.parse(readFileSync(new URL("data/en-fake.json", root)));
const pools = C.BANDS.map(([a, b]) => d.rows.filter(r => r[4] >= a && r[4] <= b && r[0].length > 2 && !r[0].includes("-") && !["abbr", "int", "art"].includes(r[5])).map(r => ({ w: r[0], rank: r[4], sub: (r[3] & 3) !== 0 })));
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
ok("A06 没测过的高频词：只靠测验推断不筛除（UNCERTAIN，带段认识率）", K(topUntested).state === "UNCERTAIN" && !K(topUntested).skipEligible && K(topUntested).p > 0.9, JSON.stringify(K(topUntested)));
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

// ---------- A07 本版不开放推断筛除（教研 #76 退回方案 A） ----------
{ const sample = pop.bands.flatMap(b => b.words.filter(w => !idx.obs.has(w)).slice(0, 30));
  ok("A07 没测过的词：无论段认识率多高都不可筛除、不是 INFERRED_KNOWN", sample.every(w => { const k = K(w); return !k.skipEligible && k.state === "UNCERTAIN"; }));
  ok("A07 测验记录不再带段级筛除标记", full.bands.every(b => !("skip" in b)) && full.bands.every(b => Number.isFinite(b.pm) && Number.isFinite(b.psd))); }

// ---------- 按测验结果去除（用户自己选；教研 2026-12-12 规则） ----------
{ const words = pools.flat().map(e => e.w); const obs = VP.parseObs(full).words;
  const ctx = { progOf: () => null, rankOf: w => rankOf.get(w) ?? null, removed: new Set(), oneTap: true };
  const c = VP.removeCandidates(full, words, ctx); const listed = new Set([...c.verified, ...c.bands.flatMap(b => b.words)]);
  ok("K01 测验里认识且四选一答对的词进「确认认识」（默认勾上）", c.verified.length > 0 && c.verified.every(w => obs.get(w) === 2));
  ok("K02 答「不认识」或四选一答错的词一律不列（整段去除也不含）", [...obs].filter(([, v]) => v === 0 || v === 3).every(([w]) => !listed.has(w)));
  ok("K03 只列估计认识率 ≥80% 的段", c.bands.length > 0 && c.bands.every(b => b.p >= 0.8));
  ok("K04 每段写「约 N 个可能不认识」：N = 段内词数 ×（1 − 估计认识率）", c.bands.every(b => b.unsure === Math.round(b.words.length * (1 - b.p))));
  ok("K05 一键整段去除只给 90% 范围下限也 ≥80% 的段", c.bands.every(b => b.oneTap === (full.bands.find(x => x.a === b.a).lo >= 0.8)) && c.bands.some(b => b.oneTap));
  ok("K06 日语：不给一键整段去除", VP.removeCandidates(full, words, { ...ctx, oneTap: false }).bands.every(b => !b.oneTap));
  ok("K07 低频段（用户不认识）不列", !c.bands.some(b => b.a >= 20000));
  const someW = c.bands[0].words[0];
  ok("K08 正在学或学过的词、已经去除的词不列", !VP.removeCandidates(full, words, { ...ctx, progOf: w => (w === someW ? { n: 1 } : null) }).bands[0].words.includes(someW)
    && !VP.removeCandidates(full, words, { ...ctx, removed: new Set([someW]) }).bands[0].words.includes(someW));
  ok("K09 可信度低、超过 30 天、词库版本变了、没测过：不提供", VP.removeBlock({ ...full, quality: "low" }, pop.hash) === "low" && VP.removeBlock(full, pop.hash, full.completedAt + 31 * 86400000) === "old"
    && VP.removeBlock(full, "other", full.completedAt) === "pop" && VP.removeBlock(null) === "none" && VP.removeBlock(full, pop.hash, full.completedAt + 1000) === null);
  const r = VP.removeRecord(["a", "b", "a"]);
  ok("K10 去除记录：只存词清单（去重），可 JSON 往返", r.v === 1 && r.words.length === 2 && VP.removedWords(JSON.parse(JSON.stringify(r))).has("b") && VP.removedWords(null).size === 0); }

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);

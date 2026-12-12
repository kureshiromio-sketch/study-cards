// 词汇量测评 V2（M1 纯算法）单元测试：node wordgo/tests/vocab-v2.test.mjs
// 对应任务书 11.3 的算法部分：A01 题量、A02 确定性续做、A03 边界、A04 低频优势、A05 模式隔离、逐词知识
import { readFileSync } from "node:fs";
import * as C from "../core.js";
import * as V2 from "../vocab-test-v2.js?v=1.05";

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name + (info ? " — " + info : "")); } };

const root = new URL("../", import.meta.url);
const d = JSON.parse(readFileSync(new URL("data/en.json", root)));
const fakes = JSON.parse(readFileSync(new URL("data/en-fake.json", root)));
const pools = C.BANDS.map(([a, b]) => d.rows.filter(r => r[4] >= a && r[4] <= b && r[0].length > 2 && !r[0].includes("-") && !["abbr", "int", "art"].includes(r[5])).map(r => ({ w: r[0], rank: r[4] })));
const pop = V2.population(pools);
const rankOf = new Map(pools.flat().map(e => [e.w, e.rank]));
const finite = x => typeof x === "number" && Number.isFinite(x);

// 跑一次完整测验；answer(item) → [自评, 抽查结果]
function run(mode, seed, answer, P = pop, opts) {
  const T = V2.newTestV2(mode, P, fakes, seed, opts); const seq = []; let it, guard = 0;
  while ((it = V2.nextItemV2(T, P)) && guard++ < 500) { seq.push(it.w + (it.verify ? "*" : "")); const [y, v] = answer(it); V2.answerV2(T, it, y, v); }
  return { T, seq, res: V2.estimateV2(T, P) };
}
const honest = (cut, seed = 1) => { const r = C.rng(seed); return it => { if (it.fake) return [false]; const k = rankOf.get(it.w) <= cut; const y = k ? r() < 0.95 : r() < 0.03; return [y, y && it.verify ? (k ? "correct" : "wrong") : undefined]; }; };
const sane = (res, total) => finite(res.est) && finite(res.lo) && finite(res.hi) && res.lo >= 0 && res.lo <= res.est && res.est <= res.hi && res.hi <= total && res.bands.every(b => finite(b.p) && b.p >= 0 && b.p <= 1 && b.lo <= b.p + 1e-9 && b.p <= b.hi + 1e-9);

// ---------- 总体 ----------
ok("P01 总体：14 段、指纹稳定、没有问题条目", pop.bands.length === 14 && pop.issues.length === 0 && V2.population(pools).hash === pop.hash);
ok("P02 N_b 是实际可抽词数，不是区间跨度", pop.bands[0].N === pools[0].length && pop.bands[13].N < 5000 && pop.total === pools.reduce((s, p) => s + p.length, 0));
{ const bad = V2.population([[{ w: "aa1", rank: 3 }, { w: "aa1", rank: 4 }, { w: "x", rank: 9999 }, { w: "y", rank: NaN }]]);
  ok("P03 重复词、越段排名、非法排名被剔除并记录", bad.bands[0].N === 1 && bad.issues.length === 3, JSON.stringify(bad.issues)); }

// ---------- A01 题量 ----------
for (const mode of ["quick", "full"]) {
  const cfg = V2.MODES[mode];
  for (const [name, ans] of [["全认识", it => [true, it.verify ? "correct" : undefined]], ["全不认识", () => [false]], ["诚实中级", honest(5000, 3)]]) {
    const { T, res } = run(mode, 11, ans);
    const nf = T.ans.filter(a => a.fake).length;
    ok(`A01 ${mode}·${name}：总题数 ${T.ans.length} 在 [${cfg.min}, ${cfg.max}]，假词 ${nf} 个`, T.ans.length <= cfg.max && T.ans.length >= cfg.min && nf === cfg.fakes && res.stopReason);
  }
}
{ // 小池：每段只有 1～2 个词，不能死循环
  const tiny = V2.population(pools.map(p => p.slice(0, p === pools[3] ? 0 : 2)));
  const { T, res } = run("full", 5, () => [true, "correct"], tiny);
  ok("A01 小池/空段不死循环，词用完就结束", T.ans.filter(a => !a.fake).length <= tiny.total && res.stopReason && sane(res, tiny.total), res.stopReason);
  ok("A01 空段不出题、结果里 N=0", tiny.bands[3].N === 0 && !T.ans.some(a => a.band === 3) && res.bands[3].N === 0);
}
{ const { T } = run("full", 9, honest(8000, 2));
  const pos = T.ans.map((a, i) => a.fake ? i : -1).filter(i => i >= 0);
  ok("A01 假词分散在前 min 题内，不集中在结尾", pos.length === 11 && Math.max(...pos) < V2.MODES.full.min && pos[pos.length - 1] - pos[0] > 30, pos.join(",")); }

// ---------- A02 确定性续做 ----------
{ const a = run("full", 42, honest(6000, 7)), b = run("full", 42, honest(6000, 7));
  ok("A02 同种子同回答：题序（含抽查标记）和结果完全一致", a.seq.join() === b.seq.join() && a.res.estRaw === b.res.estRaw && a.res.loRaw === b.res.loRaw);
  const c = run("full", 43, honest(6000, 7)); ok("A02 换种子题序不同", c.seq.join() !== a.seq.join()); }
{ // 中途存档（JSON）再读回，后续题目、抽查和结果都一样；刷新时同一题不变
  const ans = honest(4000, 5);
  const T1 = V2.newTestV2("full", pop, fakes, 77); let it;
  for (let i = 0; i < 37; i++) { it = V2.nextItemV2(T1, pop); V2.answerV2(T1, it, ...ans(it)); }
  const pend = V2.nextItemV2(T1, pop); const again = V2.nextItemV2(T1, pop);
  ok("A02 刷新：未答的题原样返回（词和抽查标记都不变）", pend === again && pend.w === again.w && pend.verify === again.verify);
  const saved = JSON.parse(JSON.stringify(T1));
  const restored = V2.nextItemV2(saved, pop);
  ok("A02 存档读回：待答题一致", restored.w === pend.w && restored.verify === pend.verify && restored.n === pend.n);
  const rest = (T, first) => { const out = []; let x = first; const a2 = honest(4000, 99); while (x) { out.push(x.w + (x.verify ? "*" : "")); V2.answerV2(T, x, ...a2(x)); x = V2.nextItemV2(T, pop); } return { out, res: V2.estimateV2(T, pop) }; };
  const r1 = rest(T1, pend), r2 = rest(saved, restored);
  ok("A02 存档读回：后续题序和结果与不中断一致", r1.out.join() === r2.out.join() && r1.res.estRaw === r2.res.estRaw, r1.out.length + " vs " + r2.out.length);
}
{ const T = V2.newTestV2("quick", pop, fakes, 5); const it = V2.nextItemV2(T, pop);
  const first = V2.answerV2(T, it, true, "correct"), dup = V2.answerV2(T, it, true, "correct");
  ok("A02 重复提交同一题只计一次", first === true && dup === false && T.ans.length === 1);
  const stale = { ...it }; const it2 = V2.nextItemV2(T, pop); const wrong = V2.answerV2(T, stale, false);
  ok("A02 旧题的回答（过期按钮）不计入当前题", wrong === false && T.pending === it2 && T.ans.length === 1); }

// ---------- A03 边界 ----------
{ const all = run("full", 1, it => [true, it.verify ? "correct" : undefined]).res;
  ok("A03 全认识：无 NaN、不越界、接近总体上限", sane(all, pop.total) && all.est > pop.total * 0.8, `${all.lo}–${all.est}–${all.hi}`);
  const none = run("full", 1, () => [false]).res;
  ok("A03 全不认识：无 NaN、不越界、接近 0", sane(none, pop.total) && none.est < 300, `${none.lo}–${none.est}–${none.hi}`);
  const zero = V2.estimateV2(V2.newTestV2("full", pop, fakes, 3), pop);
  ok("A03 零样本：给出先验范围、不授权筛除", sane(zero, pop.total) && zero.skipGate === false && zero.qualityReasons.includes("low-coverage") && zero.bands.every(b => !b.skip));
  const liar = run("full", 4, it => [true, it.fake ? undefined : it.verify ? "wrong" : undefined]);
  ok("A03 极端误报（假词全认、抽查全错）：质量低、不授权筛除", sane(liar.res, pop.total) && liar.res.quality === "low" && !liar.res.skipGate, liar.res.qualityReasons.join());
  const quickNone = run("quick", 2, () => [false]).res; ok("A03 快速模式边界同样无 NaN", sane(quickNone, pop.total));
  const unav = run("full", 6, it => [true, it.verify ? "unavailable" : undefined]);
  ok("A03 抽查出不了题（unavailable）：按未抽查处理，不算答错", sane(unav.res, pop.total) && unav.res.verifyClicks === 0 && unav.T.ans.some(a => a.ver === "unavailable"));
}

// ---------- A04 低频优势 ----------
{ // 常用词一般，但 12001–15000 段（专业词）几乎都认识
  const r = C.rng(8);
  const ans = it => { if (it.fake) return [false]; const rk = rankOf.get(it.w); const k = rk <= 3000 || (rk >= 12001 && rk <= 15000); const y = k ? r() < 0.97 : r() < 0.02; return [y, y && it.verify ? (k ? "correct" : "wrong") : undefined]; };
  const { T, res } = run("full", 21, ans);
  const b10 = res.bands[10];
  ok("A04 低频段的真实优势不被趋势抹掉（段认识率估计 > 0.5）", b10.p > 0.5, `p=${b10.p} (${b10.yes}/${b10.n})`);
  ok("A04 不因中间连续不认识就停止：14 段都测到", res.bands.every(b => b.n > 0) && T.ans.length >= V2.MODES.full.min);
}

// ---------- A05 模式隔离（算法层：快速结果不给筛除资格） ----------
{ const q = run("quick", 3, it => [true, it.verify ? "correct" : undefined]).res;
  ok("A05 快速测试即使全认识也不授权推断筛除", q.mode === "quick" && q.skipGate === false && q.bands.every(b => !b.skip));
  const T = V2.newTestV2("full", pop, fakes, 3); for (let i = 0; i < 30; i++) { const it = V2.nextItemV2(T, pop); V2.answerV2(T, it, true, it.verify ? "correct" : undefined); }
  const mid = V2.estimateV2(T, pop); ok("A05 完整测试中断（未结束）不授权筛除", mid.skipGate === false && mid.bands.every(b => !b.skip)); }

// ---------- 逐词知识 ----------
{ const { T, res } = run("full", 31, honest(9000, 4));
  const self = T.ans.find(a => !a.fake && a.yes && !a.ver), no = T.ans.find(a => !a.fake && !a.yes), ver = T.ans.find(a => a.ver === "correct");
  const K = w => V2.wordKnowledge(res, T, w, rankOf.get(w) ?? null);
  ok("W01 自评不认识 → CONFIRMED_UNKNOWN，不可筛除", K(no.w).state === "CONFIRMED_UNKNOWN" && !K(no.w).skip);
  ok("W02 只有自评认识 → SELF_REPORTED_KNOWN，不可筛除", !self || K(self.w).state === "SELF_REPORTED_KNOWN" && !K(self.w).skip);
  ok("W03 抽查答对 → CONFIRMED_KNOWN，筛除资格待评审（暂不可）", !ver || K(ver.w).state === "CONFIRMED_KNOWN" && K(ver.w).skip === false);
  const out = V2.wordKnowledge(res, T, "zzzz", null);
  ok("W04 测评总体外的词：UNCERTAIN、p 为空、不可筛除（不编造概率）", out.state === "UNCERTAIN" && out.p === null && !out.skip);
  const top = pop.bands[0].words.find(w => !T.ans.some(a => a.w === w));
  const kt = K(top); ok("W05 没测过的高频词：按段模型推断，带区间", (kt.state === "INFERRED_KNOWN" || kt.state === "UNCERTAIN") && finite(kt.p) && kt.lo <= kt.p && kt.p <= kt.hi);
  ok("W06 本版不开放推断筛除：没测过的词一律不可筛除（教研 #76 退回方案 A）", !kt.skip && kt.state === "UNCERTAIN" && pop.bands.every(b => b.words.slice(0, 50).every(w => !K(w).skip)));
  ok("W07 段结果带后验均值和标准差（模拟工具和 #75 用）", res.bands.every(b => finite(b.pm) && finite(b.psd) && b.psd >= 0) && finite(res.vMean));
}

// ---------- V1 不受影响 ----------
ok("V1 core.js 的测验函数仍在（V1 历史和回归用）", typeof C.newTest === "function" && typeof C.estimate === "function" && C.TEST.perBand === 4);

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);

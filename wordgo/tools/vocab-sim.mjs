// 词汇量测评 V1 / V2 模拟对比（M1）。只用合成用户，不读任何真实答题数据。
// 用法：node wordgo/tools/vocab-sim.mjs [--reps 1000] [--seedBase 1000] [--out 结果.json] [--only 场景名,…] [--sens]
//   开发/调参用 seedBase 1000；最终评估用独立种子 seedBase 9000000（调参结束后只跑一次）
// 真值：每个模拟用户对总体里每个词固定「认识/不认识」（有限总体），曲线形状故意不用 V2 的 logistic-in-ln(rank) 形式。
import { readFileSync, writeFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { cpus } from "node:os";
import * as C from "../core.js";
import * as V2 from "../vocab-test-v2.js";
import * as SR from "./vocab-skip-rules.mjs";

const root = new URL("../", import.meta.url);
const d = JSON.parse(readFileSync(new URL("data/en.json", root)));
const fakes = JSON.parse(readFileSync(new URL("data/en-fake.json", root)));
// 和 wordgo.js loadDict 同一条抽样规则
const pools = C.BANDS.map(([a, b]) => d.rows.filter(r => r[4] >= a && r[4] <= b && r[0].length > 2 && !r[0].includes("-") && !["abbr", "int", "art"].includes(r[5])).map(r => ({ w: r[0], rank: r[4], sub: (r[3] & 3) !== 0 })));
const pop = V2.population(pools);
const v1pools = pop.bands.map(b => b.words);
const rankOf = new Map(pools.flat().map(e => [e.w, e.rank]));

// ---------- 场景（教研 M1 预注册草案，Issue #76） ----------
const tagOf = new Map(d.rows.map(r => [r[0], r[3]]));
const bandIdx = r => C.BANDS.findIndex(([a, b]) => r >= a && r <= b);
const clamp01 = x => Math.max(0, Math.min(1, x));
const g1 = V50 => r => 1 / (1 + Math.exp((r - V50) / (0.25 * V50)));
// 真值生成器：返回 (词, 排名) → 认识概率；ur = 该用户自己的随机数（G3 选段、G5 扰动）
export const GENS = {
  G1: (V50) => (w, r) => g1(V50)(r),
  G2: (V50) => (w, r) => (tagOf.get(w) & 3) ? Math.min(0.98, g1(V50)(r) + 0.25) : g1(V50)(r),
  G3: (V50, ur) => { const pb = 8 + Math.floor(ur() * 3); return (w, r) => bandIdx(r) === pb ? Math.max(0.5, g1(V50)(r)) : g1(V50)(r); },
  G4: (V50) => (w, r) => bandIdx(r) === 3 ? Math.max(0, g1(V50)(r) - 0.3) : g1(V50)(r),
  // G6：ln(排名) 上的 logistic（s=2.5），每个词另加独立的 logit 偏移 N(0, 1)（教研定稿）
  G6: (V50, ur) => (w, r) => { let z = 0; for (let i = 0; i < 12; i++) z += ur(); return 1 / (1 + Math.exp(-(2.5 * (Math.log(V50) - Math.log(r)) + (z - 6)))); },
  // G7：ln(排名) 上的分段线性：V50/3 之前 0.97，到 3·V50 线性降到 0.02，之后 0.02（教研定稿）
  G7: (V50) => (w, r) => { const x = (Math.log(r) - Math.log(V50 / 3)) / (2 * Math.log(3)); return x <= 0 ? 0.97 : x >= 1 ? 0.02 : 0.97 - 0.95 * x; },
  G5: (V50, ur) => { const dz = C.BANDS.map(() => { let z = 0; for (let i = 0; i < 12; i++) z += ur(); return (z - 6) * 0.1; }); return (w, r) => clamp01(g1(V50)(r) + dz[bandIdx(r)]); },
};
// 作答者：u 认识时说认识，v 不认识时说认识，g 假词说认识，c1/c0 抽查答对率
export const RESP = {
  R1: { u: 0.95, v: 0.03, c1: 0.92, c0: 0.25, g: 0.03 },
  R2: { u: 0.95, v: 0.20, c1: 0.92, c0: 0.30, g: 0.15 },
  R3: { u: 0.97, v: 0.35, c1: 0.92, c0: 0.35, g: 0.30 },
  R4: { u: 0.75, v: 0.02, c1: 0.92, c0: 0.25, g: 0.02 },
  R5: { u: 0.95, v: 0.10, c1: 0.92, c0: 0.30, g: 0.35 },
  R6: { yes: 0.5, c1: 0.25, c0: 0.25, g: 0.5 },
  R7: { u: 0.95, v: 0.05, c1: 0.75, c0: 0.35, g: 0.05 },
};
export const LEVELS = [800, 2000, 4000, 8000, 15000, 25000];
export const CORE = new Set(["G1", "G2", "G6", "G7"].flatMap(g => ["R1", "R2"].flatMap(r => LEVELS.map(l => `${g}·${r}·${l}`))));
export const SCENARIOS = Object.keys(GENS).flatMap(g => Object.keys(RESP).flatMap(r => LEVELS.map(l => [`${g}·${r}·${l}`, g, r, l])));

// ---------- 一个模拟用户 ----------
function makeUser(gen, V50, seed) {
  const ur = C.rng(Math.imul(seed, 2654435761) >>> 0 || 7);
  const f = GENS[gen](V50, ur);
  const know = new Set(); let truth = 0;
  for (const b of pop.bands) for (const w of b.words) if (ur() < f(w, rankOf.get(w))) { know.add(w); truth++; }
  return { know, truth };
}
// 逐段确认的四选一（带「不认识」）：认识的词按 c1 选对；不认识的词按虚报倾向去猜（v 或 yes），猜对率 c0，否则点「不认识」
function confirmOk(user, beh, w, r) { if (user.know.has(w)) return r() < beh.c1; return r() < (beh.v ?? beh.yes) && r() < beh.c0; }
function respond(user, beh, w, fake, r) {
  if (fake) return r() < beh.g;
  if (beh.yes != null) return r() < beh.yes;
  return user.know.has(w) ? r() < beh.u : r() < beh.v;
}
const verifyOk = (user, beh, w, r) => r() < (user.know.has(w) ? beh.c1 : beh.c0);

// V1 原版；realCap = 真词数达到这个数就停（教研定的 V1 截断规则：和 V2 完整的真词数相同）
function runV1(user, beh, seed, realCap) {
  const r = C.rng(seed * 31 + 5);
  const T = C.newTest(v1pools, fakes, seed); let it, n = 0, clicks = 0;
  while ((it = C.nextTestItem(T, v1pools)) && n++ < 400) {
    const yes = respond(user, beh, it.w, it.fake, r);
    if (it.fake) { C.answerTest(T, it, yes); continue; }
    let ver; if (yes && r() < C.TEST.verifyP) { ver = verifyOk(user, beh, it.w, r); clicks++; }
    C.answerTest(T, it, yes, ver);
    if (realCap && T.ans.filter(a => !a.fake).length >= realCap) break;
  }
  const e = C.estimate(T);
  return { est: e.est, lo: e.lo, hi: e.hi, items: T.ans.length, real: T.ans.filter(a => !a.fake).length, ops: T.ans.length + clicks };
}
function runV2(user, beh, mode, seed, max) {
  const r = C.rng(seed * 31 + 5);
  const T = V2.newTestV2(mode, pop, fakes, seed, max ? { max } : {}); let it;
  const t0 = performance.now(); let steps = 0, worst = 0;
  for (;;) {
    const s0 = performance.now(); it = V2.nextItemV2(T, pop); const dt = performance.now() - s0; if (dt > worst) worst = dt; steps++;
    if (!it) break;
    const yes = respond(user, beh, it.w, it.fake, r);
    let ver; if (yes && !it.fake && it.verify) ver = verifyOk(user, beh, it.w, r) ? "correct" : "wrong";
    V2.answerV2(T, it, yes, ver);
  }
  const e = V2.estimateV2(T, pop);
  const out = { est: e.est, lo: e.lo, hi: e.hi, items: e.answered, real: e.real, ops: e.answered + e.verifyClicks, quality: e.quality, stop: e.stopReason, msPerStep: (performance.now() - t0) / steps, worstMs: worst };
  if (mode === "full") { // 含匹配题量的那一次
    // 筛除：推断候选（可筛段里没测过的词）、测试里答对抽查的词、只自评认识的词 —— 各自实际不认识的数量
    const tested = new Set(T.ans.filter(a => !a.fake).map(a => a.w));
    let cand = 0, miss = 0;
    e.bands.forEach((b, i) => { if (!b.skip) return; for (const w of pop.bands[i].words) if (!tested.has(w)) { cand++; if (!user.know.has(w)) miss++; } });
    const ver = T.ans.filter(a => a.ver === "correct"), self = T.ans.filter(a => !a.fake && a.yes && !a.ver);
    out.skip = { gate: e.skipGate, cand, miss, truth: user.truth, verN: ver.length, verMiss: ver.filter(a => !user.know.has(a.w)).length, selfN: self.length, selfMiss: self.filter(a => !user.know.has(a.w)).length };
    // 段认识率误差（#75 按认识率分档用）：测过和没测过的段分开
    // 阈值扫描用（教研 #76 第 2 节）：每段的后验 p、下限，没测过的词数 / 其中实际不认识 / 实际认识；带中考高考标签的同样单列
    out.bandSk = e.bands.map((b, i) => { let n = 0, miss = 0, kn = 0, tn = 0, tmiss = 0, tkn = 0; for (const w of pop.bands[i].words) { if (tested.has(w)) continue; const k = user.know.has(w), tg = (tagOf.get(w) & 3) !== 0; n++; if (k) kn++; else miss++; if (tg) { tn++; if (k) tkn++; else tmiss++; } } return [b.pm, b.lo, n, miss, kn, tn, tmiss, tkn, b.n, b.yes]; });
    out.gate = e.skipGate; out.vMean = e.vMean;
    // 方案 B 原始数据：每个可确认单位抽 15 个没测过的词模拟作答（8、10 档取前几个）。码 = (实际不认识 ? 2 : 0) + (选对 ? 1 : 0)
    const rc = C.rng(seed * 131 + 17);
    out.units = SR.confirmUnits(e, pop, tested, { ...SR.CONFIRM, m: 15, preT: 0.5, vMax: null, maxUnits: null }).map(u => {
      const ws = C.shuffle(u.words.slice(), rc).slice(0, 15);
      let miss = 0, kn = 0, tkn = 0; for (const w of u.words) { if (user.know.has(w)) kn++; else miss++; }
      return [u.band, u.sub ? 1 : 0, u.prior.pm, u.prior.psd, u.words.length, miss, kn, ws.map(w => (user.know.has(w) ? 0 : 2) + (confirmOk(user, beh, w, rc) ? 1 : 0)).join("")];
    });
    out.bandErr = e.bands.map((b, i) => ({ t: b.tested, err: Math.abs(b.p - pop.bands[i].words.filter(w => user.know.has(w)).length / pop.bands[i].N) }));
  }
  return out;
}

// lite：压力测试格只跑一个种子（不算重测），不跑匹配题量；sens：敏感性只跑 V2 完整一个种子
function oneRep(sc, i, seedBase, lite, sens) {
  const [, gen, resp, V50] = sc; const beh = RESP[resp];
  const user = makeUser(gen, V50, seedBase + i);
  const out = { truth: user.truth };
  if (sens === "quick") { for (const k of [0, 1]) out["V2快速#" + k] = runV2(user, beh, "quick", (seedBase + i) * 2 + k + 1); return out; } // 只调快速模式
  if (sens) { out["V2完整#0"] = runV2(user, beh, "full", (seedBase + i) * 2 + 1); return out; }
  if (lite) {
    const s = (seedBase + i) * 2 + 1;
    out["V2完整#0"] = runV2(user, beh, "full", s); out["V2快速#0"] = runV2(user, beh, "quick", s); out["V1#0"] = runV1(user, beh, s);
    return out;
  }
  for (const k of [0, 1]) {
    const s = (seedBase + i) * 2 + k + 1;
    const full = runV2(user, beh, "full", s);
    out["V2完整#" + k] = full;
    out["V2快速#" + k] = runV2(user, beh, "quick", s);
    out["V1#" + k] = runV1(user, beh, s);
    out["V1截断#" + k] = runV1(user, beh, s, full.real);
    out["V2完整·V1题量#" + k] = runV2(user, beh, "full", s, out["V1#" + k].items); // 另一方向的匹配：V2 完整只答 V1 原版的总题数
  }
  return out;
}

// 先验变体（敏感性分析；名字对应教研草案第 1 节）
const lnq = (med, sd, zs) => zs.map(z => +(med * Math.exp(sd * z)).toFixed(3));
const Z5 = [-1.2816, -0.5244, 0, 0.5244, 1.2816], Z3 = [-0.9674, 0, 0.9674];
// Beta(a,b) 的 n 个等概率分箱中点（分位 (i+0.5)/n），数值积分；只给调参用的先验变体
function betaBins(a, b, n) { const M = 20000, xs = [], cdf = []; let c = 0; for (let i = 0; i < M; i++) { const x = (i + 0.5) / M; c += x ** (a - 1) * (1 - x) ** (b - 1); xs.push(x); cdf.push(c); }
  return Array.from({ length: n }, (_, k) => { const q = (k + 0.5) / n * c; return +xs[cdf.findIndex(y => y >= q)].toFixed(4); }); }
function patchModes(js) { const m = JSON.parse(js); for (const k of Object.keys(m)) Object.assign(V2.MODES[k], m[k]); }
export const PRIOR_VARIANTS = {
  // v 先验（教研 #76：v 已按联合似然更新，所以只调先验，并只用开发种子决定）
  v8: { v: betaBins(2, 8, 8), vW: Array(8).fill(1) },
  v_b1_5_8: { v: betaBins(1.5, 8, 8), vW: Array(8).fill(1) },
  v_b1_10: { v: betaBins(1, 10, 8), vW: Array(8).fill(1) },
  v_b2_12: { v: betaBins(2, 12, 8), vW: Array(8).fill(1) },
  main: {},
  // 诊断用（开发种子）：把某个参数固定为 R1 的真值，看区间过宽来自哪一项
  诊断v0_03: { v: [0.03], vW: [1] }, 诊断u0_95v0_03: { u: 0.95, v: [0.03], vW: [1] },
  m正态: (() => { const n = V2.defaultPriors().theta.n; return { thetaW: Array.from({ length: n }, (_, t) => { const th = Math.log(200) + (Math.log(40000) - Math.log(200)) * t / (n - 1); return Math.exp(-0.5 * ((th - Math.log(3000)) / 1.2) ** 2); }) }; })(),
  s中位1_5: { s: lnq(1.5, 0.5, Z5) }, s中位4: { s: lnq(4, 0.5, Z5) },
  任务书原式λ0: { lambda: [0], lambdaW: [1] }, eps0: { eps: 0 }, eps0_05: { eps: 0.05 },
  kappa5: { kappa: [5], kappaW: [1] }, kappa50: { kappa: [50], kappaW: [1] },
  u0_95: { u: 0.95 }, u0_83: { u: 0.83 },
  v均值0_1: { v: [0.0347, 0.0714, 0.1106, 0.1735] }, v均值0_3: { v: [0.104, 0.214, 0.332, 0.52] },
  c1_0_8: { c1: 0.8 }, c1_0_97: { c1: 0.97 }, c0_0_25: { c0: 0.25 }, c0_0_45: { c0: 0.45 },
};
export const SWEEP_T = [0.01, 0.02, 0.03, 0.05, 0.08, 0.10, 0.15], SWEEP_LO = [0, 0.85, 0.9, 0.93], SWEEP_V = [1, 0.25, 0.2, 0.15, 0.1];
const METHODS = ["V1", "V1截断", "V2快速", "V2完整", "V2完整·V1题量"];
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
const median = a => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
function summarize(reps) {
  const res = { n: reps.length, truthMean: Math.round(mean(reps.map(r => r.truth))) };
  for (const m of METHODS) {
    if (!reps[0][m + "#0"]) continue;
    const xs = reps.map(r => ({ t: r.truth, a: r[m + "#0"], b: r[m + "#1"] }));
    const err = xs.map(x => x.a.est - x.t);
    res[m] = {
      bias: Math.round(mean(err)), MAE: Math.round(mean(err.map(Math.abs))), relMAE: +mean(xs.map(x => Math.abs(x.a.est - x.t) / Math.max(x.t, 1))).toFixed(3), RMSE: Math.round(Math.sqrt(mean(err.map(e => e * e)))),
      retestSD: xs[0].b ? Math.round(Math.sqrt(mean(xs.map(x => (x.a.est - x.b.est) ** 2)) / 2)) : null,
      cover90: +mean(xs.map(x => x.a.lo <= x.t && x.t <= x.a.hi ? 1 : 0)).toFixed(3),
      width: Math.round(mean(xs.map(x => x.a.hi - x.a.lo))), items: +mean(xs.map(x => x.a.items)).toFixed(1), realMedian: median(xs.map(x => x.a.real)), ops: +mean(xs.map(x => x.a.ops)).toFixed(1),
    };
    if (m.startsWith("V2")) Object.assign(res[m], { lowQuality: +mean(xs.map(x => x.a.quality === "low" ? 1 : 0)).toFixed(3), ...(() => { const ok = xs.filter(x => x.a.quality !== "low"); return { nOk: ok.length, cover90Ok: ok.length ? +mean(ok.map(x => x.a.lo <= x.t && x.t <= x.a.hi ? 1 : 0)).toFixed(3) : null }; })(), msPerStep: +mean(xs.map(x => x.a.msPerStep)).toFixed(2), worstMs: Math.round(Math.max(...xs.map(x => x.a.worstMs))) });
    if (m === "V2完整" || m === "V2完整·V1题量") {
      const sk = xs.map(x => x.a.skip); const sum = k => sk.reduce((s, x) => s + x[k], 0);
      res[m].skip = { gateRate: +mean(sk.map(x => x.gate ? 1 : 0)).toFixed(3), repsWithCand: sk.filter(x => x.cand > 0).length, cand: sum("cand"), miss: sum("miss"), missRate: sum("cand") ? +(sum("miss") / sum("cand")).toFixed(4) : null,
        coverage: +mean(sk.map(x => x.cand / Math.max(1, x.truth))).toFixed(4),
        repMissUpper95: (() => { const rs = sk.filter(x => x.cand).map(x => x.miss / x.cand); if (!rs.length) return null; const m = mean(rs), sd = Math.sqrt(mean(rs.map(x => (x - m) ** 2))); return +(m + 1.645 * sd / Math.sqrt(rs.length)).toFixed(4); })(),
        repMissMax: sk.filter(x => x.cand).length ? +Math.max(...sk.filter(x => x.cand).map(x => x.miss / x.cand)).toFixed(3) : null,
        verN: sum("verN"), verMissRate: sum("verN") ? +(sum("verMiss") / sum("verN")).toFixed(4) : null, selfN: sum("selfN"), selfMissRate: sum("selfN") ? +(sum("selfMiss") / sum("selfN")).toFixed(4) : null };
      // 阈值扫描：规则「1 - p_b ≤ t」（gate 同正式规则）在各个 t 下的误筛率、每人误筛率 95% 上限、覆盖率、标签词覆盖率
      res[m].sweep = {};
      for (const t of SWEEP_T) for (const loMin of SWEEP_LO) for (const vMax of SWEEP_V) {
        const rule = { maxUnknown: t, bandLo: loMin || null, vMax: vMax < 1 ? vMax : null };
        let cand = 0, miss = 0, kn = 0, knAll = 0, tkn = 0, tknAll = 0, elig = 0; const rs = [];
        for (const x of xs) { if (!x.a.bandSk) continue; let c = 0, mi = 0;
          x.a.bandSk.forEach(([pm, lo, n, ms, k, tn, tm, tk]) => { knAll += k; tknAll += tk; if (SR.skipOk(x.a.gate, { N: n + 1, pm, lo }, x.a.vMean, rule) && n > 0) { c += n; mi += ms; kn += k; tkn += tk; } });
          cand += c; miss += mi; if (c) { rs.push(mi / c); elig++; } }
        const mr = rs.length ? mean(rs) : null, sd = rs.length ? Math.sqrt(mean(rs.map(r => (r - mr) ** 2))) : 0;
        res[m].sweep[`${t}|${loMin}|${vMax}`] = { cand, missRate: cand ? +(miss / cand).toFixed(4) : null, reps: rs.length, eligRate: +(elig / xs.length).toFixed(3), repMissUpper95: rs.length ? +(mr + 1.645 * sd / Math.sqrt(rs.length)).toFixed(4) : null, wordUpper95: cand ? +(miss / cand + 1.645 * Math.sqrt(miss / cand * (1 - miss / cand) / cand)).toFixed(4) : null, coverage: knAll ? +(kn / knAll).toFixed(4) : 0, tagCoverage: tknAll ? +(tkn / tknAll).toFixed(4) : 0 };
      }
      const be = xs.flatMap(x => x.a.bandErr);
      res[m].bandP = { testedMAE: +mean(be.filter(x => x.t).map(x => x.err)).toFixed(3), untestedMAE: +mean(be.filter(x => !x.t).map(x => x.err)).toFixed(3) };
    }
  }
  return res;
}

if (isMainThread) {
  const arg = k => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : null; };
  const coreReps = +(arg("reps") || 100), stressReps = +(arg("stress") || coreReps), seedBase = +(arg("seedBase") || 1000);
  const onlyRe = arg("only") ? new RegExp(arg("only")) : null; const sens = process.argv.includes("--quickOnly") ? "quick" : process.argv.includes("--sens"); const coreOnly = process.argv.includes("--core");
  const scs = SCENARIOS.filter(s => (!onlyRe || onlyRe.test(s[0])) && (!coreOnly || CORE.has(s[0])));
  const nw = Math.max(1, Math.min(cpus().length, 8));
  console.log(`总体 N=${pop.total}，指纹 ${pop.hash}，问题 ${pop.issues.length} 条；各段 N=${pop.bands.map(b => b.N).join(",")}`);
  console.log(`场景 ${scs.length} 个（核心 ${coreReps} 人/格，其余 ${stressReps} 人/格），种子基数 ${seedBase}，${nw} 个进程；算法 ${V2.ALGORITHM_VERSION}`);
  const pv = arg("priors") || "main"; V2.setPriors(PRIOR_VARIANTS[pv]); console.log("先验变体：" + pv);
  // --modes '{"quick":{"probe":[0,2,4]}}'：调参时临时改测验模式参数（只用开发种子）
  if (arg("modes")) { patchModes(arg("modes")); console.log("模式改动：" + arg("modes")); }
  const t0 = Date.now(); const results = {};
  // 每个场景的用户种子 = seedBase + 场景序号 * 100000 + i（场景之间不共用种子）
  const jobs = []; scs.forEach(sc => { const n = CORE.has(sc[0]) ? coreReps : stressReps; const si = SCENARIOS.findIndex(x => x[0] === sc[0]); for (let i = 0; i < n; i++) jobs.push([sc, si * 100000 + i]); });
  for (let i = jobs.length - 1; i > 0; i--) { const j = (i * 7919) % (i + 1); [jobs[i], jobs[j]] = [jobs[j], jobs[i]]; } // 打散，各进程负载均匀
  const per = Math.ceil(jobs.length / nw);
  const outs = await Promise.all(Array.from({ length: nw }, (_, k) => new Promise((res, rej) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { jobs: jobs.slice(k * per, (k + 1) * per), seedBase, pv, sens, modes: arg("modes") } });
    w.on("message", res); w.on("error", rej);
  })));
  const by = {}; for (const o of outs.flat()) (by[o.sc] ||= []).push(o.r);
  console.log("\n场景\t真值\t方法\t偏差\t相对MAE\t重测SD\t90%覆盖\t区间宽\t真词中位\t操作数\t低质量\t筛除候选\t误筛率");
  for (const sc of scs) {
    const R = results[sc[0]] = summarize(by[sc[0]]);
    // --raw：保存 V2 完整每人每段的筛除原始数据，离线试筛除规则用：[gate, vMean, est, lo, [[pm, lo, 未测词数, 其中不认识, 其中认识, 标签词数, 标签不认识, 标签认识, 段内已测, 段内认识], …]]
    if (process.argv.includes("--raw")) R.raw = by[sc[0]].map(r => r["V2完整#0"]).filter(a => a && a.bandSk).map(a => [a.gate ? 1 : 0, a.vMean, a.est, a.lo, a.bandSk, a.units]);
    for (const m of METHODS) { const x = R[m]; if (!x) continue; console.log([sc[0] + (CORE.has(sc[0]) ? "*" : ""), R.truthMean, m, x.bias, x.relMAE, x.retestSD, x.cover90, x.width, x.realMedian, x.ops, x.lowQuality ?? "", x.skip ? x.skip.cand : "", x.skip ? x.skip.missRate ?? "不适用" : ""].join("\t")); }
  }
  console.log(`\n用时 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
  const out = arg("out"); if (out) writeFileSync(out, JSON.stringify({ algorithm: V2.ALGORITHM_VERSION, commit: process.env.COMMIT || null, priorVariant: pv, sens, priors: V2.PRIORS, modes: V2.MODES, skip: SR.SKIP, confirm: SR.CONFIRM, population: { N: pop.total, hash: pop.hash, bands: pop.bands.map(b => ({ a: b.a, b: b.b, N: b.N, rankMid: b.rankMid })) }, coreReps, stressReps, seedBase, results }, null, 1));
} else {
  const { jobs, seedBase, pv, sens, modes } = workerData; V2.setPriors(PRIOR_VARIANTS[pv]); if (modes) patchModes(modes);
  parentPort.postMessage(jobs.map(([sc, i]) => ({ sc: sc[0], r: oneRep(sc, i, seedBase, !CORE.has(sc[0]), sens) })));
}

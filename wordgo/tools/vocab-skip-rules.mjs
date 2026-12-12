// 单词go 词汇量测评 V2：智能筛除的两种候选规则（只给模拟工具用，App 不加载）。
// 教研 #76 的结论：本版不开放智能筛除。纯推断（规则 1）和逐段确认（规则 2，方案 B）在开发种子上都达不到
// 「每个核心格和压力格误筛 95% 上限 ≤ 5%」，且核心格覆盖率中位数不到 10%，退回方案 A（只按手动标记和学习记录跳词）。
// 保留在这里是为了 M1 报告可复现，以及以后重新评估。
import { PRIORS } from "../vocab-test-v2.js";

// ---------- 规则 1：纯推断（段后验） ----------
// 合格完整测验（gate）+ 段内不认识的后验期望 ≤ maxUnknown，可选 5% 分位 ≥ bandLo、虚报率后验均值 ≤ vMax
export const SKIP = { maxUnknown: 0.05, bandLo: null, vMax: null };
export function skipOk(gate, b, vMean, S = SKIP) { return !!gate && b.N > 0 && 1 - b.pm <= S.maxUnknown && (S.bandLo == null || b.lo >= S.bandLo) && (S.vMax == null || vMean <= S.vMax); }

// ---------- 逐段确认（教研 #76 方案 B） ----------
// 确认单位：一个词频段里没测过的词；英语里带中考/高考标签的词单独成一个单位（sub）。
// 每个单位随机抽 CONFIRM.m 个没测过的词，只出四选一（带「不认识」），不先问认不认识。
// 判定：单位认识率的先验 = 该段测验后验（均值、标准差配成 Beta，集中度不超过 kMax，让确认数据说了算），
//   每题「通过」的概率 = p·c1 + (1 − p)·gq（gq = 不认识却选对的概率，在 gqBins 上边际化，均值约 0.15），
//   筛除条件：完整测验合格（gate）、虚报率后验均值 ≤ vMax、错题（含选「不认识」）< maxErr、且 1 − E[p | 确认] ≤ t。
export const CONFIRM = { m: 10, t: 0.05, maxErr: 2, kMax: 10, vMax: 0.15, preT: 0.25, maxUnits: 6, gqBins: [0.08, 0.12, 0.17, 0.28] };
export function confirmUnits(res, pop, tested = new Set(), C = CONFIRM) {
  // 值得确认的单位：段内没测过的词至少 m 个，且测验后不认识的期望 ≤ preT（明显不熟的段不浪费题）
  const out = [];
  if (!res || !res.skipGate || (C.vMax != null && res.vMean > C.vMax)) return out;
  res.bands.forEach((b, i) => {
    if (1 - b.pm > C.preT) return;
    const sub = new Set(pop.bands[i].sub || []);
    for (const isSub of [false, true]) {
      const words = pop.bands[i].words.filter(w => sub.has(w) === isSub && !tested.has(w));
      if (words.length >= C.m) out.push({ band: i, sub: isSub, words, prior: { pm: b.pm, psd: b.psd } });
    }
  });
  // 题量上限：最多确认 maxUnits 个单位，先确认词多的（同样题量筛掉的词最多）
  return out.sort((x, y) => y.words.length - x.words.length || x.band - y.band).slice(0, C.maxUnits ?? Infinity);
}
// answers：每题 true = 选对，false = 选错或「不认识」。返回 { mean, err, skip }
export function confirmDecision(prior, answers, C = CONFIRM, P = PRIORS) {
  const n = answers.length, k = answers.filter(Boolean).length, err = n - k;
  const mu = Math.min(0.999, Math.max(0.001, prior.pm)), v = Math.max(prior.psd ** 2, 1e-6);
  let kk = mu * (1 - mu) / v - 1; kk = Math.max(2, Math.min(C.kMax, kk));
  const a = mu * kk, b = (1 - mu) * kk, G = 400; let Z = 0, M = 0;
  for (let i = 0; i < G; i++) {
    const p = (i + 0.5) / G, lp = (a - 1) * Math.log(p) + (b - 1) * Math.log(1 - p);
    for (const gq of C.gqBins) { const q = p * P.c1 + (1 - p) * gq; const w = Math.exp(lp + k * Math.log(q) + err * Math.log(1 - q)); Z += w; M += w * p; }
  }
  const mean = Z > 0 ? M / Z : 0;
  return { mean, err, skip: n >= C.m && err < C.maxErr && 1 - mean <= C.t };
}

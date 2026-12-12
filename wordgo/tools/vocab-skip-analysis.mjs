// 智能筛除规则的离线分析（教研 #76）：读 vocab-sim.mjs --sens --raw 的结果，试两类规则的参数组合。
// 用法：node wordgo/tools/vocab-skip-analysis.mjs 原始结果.json > 报告.md
// 门槛（不放宽）：除 R3/R6 外每格「每人误筛率」95% 单侧上限 ≤ 5%；R3、R6 不给资格；
// 退回方案 A 的条件：误筛达标时核心格覆盖率中位数 < 10%，或确认题量中位数 > 60。
import { readFileSync } from "node:fs";
import { skipOk, confirmDecision, CONFIRM } from "./vocab-skip-rules.mjs";

const J = JSON.parse(readFileSync(process.argv[2])); const R = J.results;
const cells = Object.keys(R).filter(c => R[c].raw); const BU = J.population.bands.map(b => b.b);
const isCore = c => /^(G1|G2|G6|G7)·(R1|R2)·/.test(c), isBad = c => /·(R3|R6)·/.test(c);
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0, med = a => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;

// 一个规则在每格的结果。pick(rep) 返回 [{ n 筛掉的词数, miss 其中不认识, kn 其中认识, tkn 标签词里认识的, items 确认题数 }]
function evalRule(pick) {
  const per = {};
  for (const c of cells) {
    let cand = 0, miss = 0; const rs = [], covs = [], tags = [], items = []; let elig = 0;
    for (const rep of R[c].raw) {
      const [, , , , bs] = rep; let knAll = 0, tknAll = 0; for (const b of bs) { knAll += b[4]; tknAll += b[7]; }
      let cc = 0, mi = 0, kn = 0, tkn = 0, it = 0;
      for (const x of pick(rep)) { cc += x.n; mi += x.miss; kn += x.kn; tkn += x.tkn || 0; it += x.items || 0; }
      cand += cc; miss += mi; if (cc) { rs.push(mi / cc); elig++; }
      covs.push(knAll ? kn / knAll : 0); tags.push(tknAll ? tkn / tknAll : 0); items.push(it);
    }
    const m = mean(rs), sd = Math.sqrt(mean(rs.map(r => (r - m) ** 2)));
    per[c] = { up: rs.length ? m + 1.645 * sd / Math.sqrt(rs.length) : 0, n: rs.length, miss: cand ? miss / cand : 0, cov: mean(covs), covMed: med(covs), tag: mean(tags), elig: elig / R[c].raw.length, itMed: med(items) };
  }
  const over = cells.filter(c => !isBad(c) && per[c].up > 0.05).sort((a, b) => per[b].up - per[a].up);
  const core = cells.filter(isCore);
  return { per, over, covMed: med(core.map(c => per[c].covMed)), cov: mean(core.map(c => per[c].cov)), tag: mean(core.filter(c => c.startsWith("G2")).map(c => per[c].tag)),
    bad: Math.max(0, ...cells.filter(isBad).map(c => per[c].elig)), itMed: med(core.map(c => per[c].itMed)) };
}
// 规则 1：纯推断。bandSk 行 = [pm, lo, 未测词数, 不认识, 认识, 标签词数, 标签不认识, 标签认识, 段内已测, 段内认识]
const rule1 = o => ([gate, vMean, , lo, bs]) => bs.map((b, i) => ({ b, i })).filter(({ b, i }) => b[2] > 0 && skipOk(gate, { N: b[2], pm: b[0], lo: b[1] }, vMean, o) && (!o.f || BU[i] <= o.f * lo) && (!o.k || (b[8] >= o.k && b[9] === b[8])))
  .map(({ b }) => ({ n: b[2], miss: b[3], kn: b[4], tkn: b[7] }));
// 规则 2：逐段确认。units 行 = [段, 是否标签词, pm, psd, 未测词数, 不认识, 认识, 15 题作答码（(不认识?2:0)+(选对?1:0)）]
const rule2 = o => ([gate, vMean, , lo, , units]) => {
  if (!gate || (o.vMax != null && vMean > o.vMax)) return [];
  const C = { ...CONFIRM, ...o };
  return (units || []).filter(u => 1 - u[2] <= C.preT && (!o.f || BU[u[0]] <= o.f * lo)).sort((x, y) => y[4] - x[4] || x[0] - y[0]).slice(0, C.maxUnits ?? Infinity).map(([, sub, pm, psd, n, ms, k, codes]) => {
    const cs = codes.slice(0, C.m).split("").map(Number); const d = confirmDecision({ pm, psd }, cs.map(x => (x & 1) === 1), C);
    if (!d.skip) return { n: 0, miss: 0, kn: 0, items: cs.length };
    const wu = cs.filter(x => x === 2).length, wk = cs.filter(x => x === 0).length;
    return { n: n - wu - wk, miss: ms - wu, kn: k - wk, tkn: sub ? k - wk : 0, items: cs.length };
  });
};
const grid = (o) => { const keys = Object.keys(o); let out = [{}]; for (const k of keys) out = out.flatMap(x => o[k].map(v => ({ ...x, [k]: v }))); return out; };
const fmt = x => (x * 100).toFixed(1) + "%";
function table(title, rule, combos, label) {
  const rows = combos.map(o => ({ o, r: evalRule(rule(o)) })).sort((a, b) => a.r.over.length - b.r.over.length || b.r.covMed - a.r.covMed).slice(0, 15);
  console.log(`\n## ${title}\n\n共试 ${combos.length} 种组合，按超标格数、覆盖率中位数排序，列前 15：\n\n| 参数 | 超 5% 的格数 | 最差的格 | 核心覆盖率中位数 | 核心平均 | G2 标签词 | R3/R6 给资格 | 确认题中位数 |\n|---|---|---|---|---|---|---|---|`);
  for (const { o, r } of rows) console.log(`| ${label(o)} | ${r.over.length} | ${r.over.slice(0, 3).map(c => `${c} ${fmt(r.per[c].up)}（${r.per[c].n} 人）`).join("、") || "—"} | ${fmt(r.covMed)} | ${fmt(r.cov)} | ${fmt(r.tag)} | ${fmt(r.bad)} | ${r.itMed} |`);
  return rows;
}
console.log(`# 智能筛除规则离线分析\n\n- 数据：${process.argv[2]}，算法 ${J.algorithm}，种子基数 ${J.seedBase}，每格 ${J.coreReps} 人，${cells.length} 格`);
if (cells.some(c => R[c].raw[0]?.[4])) table("规则 1：纯推断（段后验）", rule1, grid({ maxUnknown: [0.02, 0.05, 0.1], bandLo: [null, 0.9], vMax: [null, 0.15], f: [0, 0.35, 0.25], k: [0, 3] }),
  o => `t=${o.maxUnknown}${o.bandLo ? " 分位≥" + o.bandLo : ""}${o.vMax ? " v≤" + o.vMax : ""}${o.f ? " 段≤" + o.f + "×下限" : ""}${o.k ? " 段内≥" + o.k + "全认识" : ""}`);
if (cells.some(c => R[c].raw[0]?.[5])) {
  const rows = table("规则 2：逐段确认（方案 B）", rule2, grid({ m: [8, 10, 15], t: [0.03, 0.05, 0.08], f: [0, 0.35, 0.25], vMax: [null, 0.2, 0.15], maxUnits: [6], preT: [0.25], kMax: [10] }),
    o => `m=${o.m} t=${o.t}${o.f ? " 段≤" + o.f + "×下限" : ""}${o.vMax ? " v≤" + o.vMax : ""}`);
  const one = evalRule(rule2({ m: 10, t: 0.05, maxUnits: 6, preT: 0.25, kMax: 10 }));
  console.log(`\n### 规则 2 默认设置（m=10、t=0.05、最多 6 组）各核心格\n\n| 格 | 误筛上限 | 给资格 | 覆盖率中位数 | 标签词 | 确认题中位数 |\n|---|---|---|---|---|---|`);
  for (const c of cells.filter(isCore)) { const x = one.per[c]; console.log(`| ${c} | ${fmt(x.up)} | ${fmt(x.elig)} | ${fmt(x.covMed)} | ${fmt(x.tag)} | ${x.itMed} |`); }
}

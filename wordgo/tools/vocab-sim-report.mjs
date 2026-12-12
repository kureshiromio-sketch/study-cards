// 把 vocab-sim.mjs 的结果（一个或多个 JSON）汇总成门槛判定表（教研 #76 预注册定稿的第 3、4 节）
// 用法：node wordgo/tools/vocab-sim-report.mjs 结果1.json 结果2.json … > 报告.md
import { readFileSync } from "node:fs";
const files = process.argv.slice(2);
const R = {}; let meta = null;
for (const f of files) { const j = JSON.parse(readFileSync(f)); meta ||= j; Object.assign(R, j.results); }
const CORE_G = ["G1", "G2", "G6", "G7"], CORE_R = ["R1", "R2"];
const parse = k => { const [g, r, l] = k.split("·"); return { g, r, l: +l }; };
const isCore = k => { const { g, r } = parse(k); return CORE_G.includes(g) && CORE_R.includes(r); };
const keys = Object.keys(R).sort((a, b) => { const x = parse(a), y = parse(b); return x.g.localeCompare(y.g) || x.r.localeCompare(y.r) || x.l - y.l; });
const core = keys.filter(isCore), stress = keys.filter(k => !isCore(k));
const pct = x => x == null ? "—" : (x * 100).toFixed(1) + "%";
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const out = [];
const P = s => out.push(s);
let failures = [];

P(`# 词汇量测评 V2 · M1 模拟评估`);
P(``);
P(`- 算法 ${meta.algorithm}，代码提交 ${meta.commit || "（未记录）"}，先验变体 ${meta.priorVariant}，种子基数 ${meta.seedBase}`);
P(`- 测评总体 N=${meta.population.N}（指纹 ${meta.population.hash}）`);
P(`- 核心格 ${core.length} 个（每格 ${core.length ? R[core[0]].n : 0} 人），压力测试格 ${stress.length} 个（每格 ${stress.length ? R[stress[0]].n : 0} 人，只跑一个种子、不算重测）`);
P(``);

// 1. 匹配题量 (a)
if (core.length) {
  const a = core.map(k => ({ k, v1: R[k]["V1"], v2: R[k]["V2完整·V1题量"], v2b: R[k]["V2完整"] }));
  const mae1 = mean(a.map(x => x.v1.MAE)), mae2 = mean(a.map(x => x.v2.MAE)), sd1 = mean(a.map(x => x.v1.retestSD)), sd2 = mean(a.map(x => x.v2.retestSD));
  const redM = 1 - mae2 / mae1, redS = 1 - sd2 / sd1;
  P(`## 1. 精度门槛 (a)：V2 完整只答 V1 原版的题数，核心格合并`);
  P(``);
  P(`| 指标 | V1 | V2（匹配题量） | 降低 | 门槛 ≥15% |`);
  P(`|---|---|---|---|---|`);
  P(`| MAE（各格平均） | ${mae1.toFixed(0)} | ${mae2.toFixed(0)} | ${pct(redM)} | ${redM >= 0.15 ? "通过" : "未通过"} |`);
  P(`| 重测 SD（各格平均） | ${sd1.toFixed(0)} | ${sd2.toFixed(0)} | ${pct(redS)} | ${redS >= 0.15 ? "通过" : "未通过"} |`);
  if (redM < 0.15) failures.push("(a) MAE 降低不足 15%"); if (redS < 0.15) failures.push("(a) 重测 SD 降低不足 15%");
  const worseA = a.filter(x => x.v2.MAE > x.v1.MAE * 1.05 || x.v2.retestSD > x.v1.retestSD * 1.05);
  P(``);
  P(`(a) 方向比 V1 差 5% 以上的核心格（需逐格解释）：${worseA.length ? "" : "无"}`);
  if (worseA.length) { P(``); P(`| 格 | V1 MAE | V2 MAE | V1 重测SD | V2 重测SD | V1 真词 | V2 真词 |`); P(`|---|---|---|---|---|---|---|`); for (const x of worseA) P(`| ${x.k} | ${x.v1.MAE} | ${x.v2.MAE} | ${x.v1.retestSD} | ${x.v2.retestSD} | ${x.v1.realMedian} | ${x.v2.realMedian} |`); }
  P(``);
  // (b)
  const worseB = a.filter(x => x.v2b.MAE > x.v1.MAE * 1.05 || x.v2b.retestSD > x.v1.retestSD * 1.05);
  P(`## 2. 产品对比 (b)：V2 完整按自己的题量 vs V1 原版（任何核心格差 5% 以上即失败）`);
  P(``);
  P(`结果：${worseB.length ? "未通过" : "通过"}${worseB.length ? "，劣化格：" + worseB.map(x => x.k).join("、") : ""}`);
  if (worseB.length) failures.push("(b) 有核心格劣化：" + worseB.map(x => x.k).join("、"));
  P(``);
  P(`| 格 | 真值 | V1 MAE | V2 MAE | V1 重测SD | V2 重测SD | V1 题数 | V2 题数 | V2 90%覆盖 | V2 区间宽 |`);
  P(`|---|---|---|---|---|---|---|---|---|---|`);
  for (const x of a) P(`| ${x.k} | ${R[x.k].truthMean} | ${x.v1.MAE} | ${x.v2b.MAE} | ${x.v1.retestSD} | ${x.v2b.retestSD} | ${x.v1.items} | ${x.v2b.items} | ${pct(x.v2b.cover90)} | ${x.v2b.width} |`);
  P(``);
}
// 3. 覆盖率
P(`## 3. 区间覆盖（V2 完整，标称 90%）`);
P(``);
const covCoreBad = core.filter(k => R[k]["V2完整"].cover90 < 0.85 || R[k]["V2完整"].cover90 > 0.95);
const covStressBad = stress.filter(k => R[k]["V2完整"].cover90 < 0.75);
P(`- 核心格要求 85%～95%：${covCoreBad.length ? "未通过 " + covCoreBad.length + " 格：" + covCoreBad.map(k => `${k} ${pct(R[k]["V2完整"].cover90)}`).join("、") : "全部通过"}`);
P(`- 压力测试格要求 ≥75%：${covStressBad.length ? "未通过 " + covStressBad.length + " 格：" + covStressBad.map(k => `${k} ${pct(R[k]["V2完整"].cover90)}`).join("、") : "全部通过"}`);
if (covCoreBad.length) failures.push(`核心格覆盖率不在 85%～95%：${covCoreBad.length} 格`); if (covStressBad.length) failures.push(`压力测试格覆盖率 <75%：${covStressBad.length} 格`);
P(``);
// 4. 快速模式
P(`## 4. 快速模式（单独评估，核心格）`);
P(``);
const qBad = core.filter(k => { const q = R[k]["V2快速"]; const { l } = parse(k); return q.realMedian > 25 || (l < 1000 ? q.MAE > 300 : q.relMAE > 0.3); });
P(`- 真词中位数 ≤25；相对 MAE ≤30%（V50<1000 时绝对 MAE ≤300）：${qBad.length ? "未通过 " + qBad.length + " 格：" + qBad.map(k => `${k}（真词 ${R[k]["V2快速"].realMedian}，MAE ${R[k]["V2快速"].MAE}，相对 ${pct(R[k]["V2快速"].relMAE)}）`).join("、") : "全部通过"}`);
if (qBad.length) failures.push(`快速模式 ${qBad.length} 格未达标`);
P(``);
// 5. 绝对精度（参考）
P(`## 5. 绝对精度（完整模式，参考，不自动判失败）`);
P(``);
for (const k of core) { const x = R[k]["V2完整"]; const { r, l } = parse(k); const lim = l < 1000 ? `MAE ≤200（实际 ${x.MAE}）` : `相对 MAE ≤${r === "R1" ? 12 : 20}%（实际 ${pct(x.relMAE)}）`; const okk = l < 1000 ? x.MAE <= 200 : x.relMAE <= (r === "R1" ? 0.12 : 0.2); if (!okk) P(`- ${k}：未达 ${lim}`); }
P(`- 其余核心格均达到。`);
P(``);
// 6. 筛除
const noInfer = keys.every(k => !(R[k]["V2完整"].skip?.cand));
P(noInfer ? `## 6. 筛除（本版不开放推断筛除，教研 #76 退回方案 A；推断和逐段确认两种规则的离线分析见 vocab-skip-analysis.mjs 的报告。下表只供参考：测验里的直接证据如果拿来跳词会误筛多少）` : `## 6. 推断筛除资格（每格误筛率 ≤5% 且 95% 单侧上限 ≤5%；R3、R6 不应给资格）`);
P(``);
P(`| 格 | 给资格的比例 | 有候选的次数 | 候选词总数 | 推断误筛率 | 95% 上限 | 覆盖率（候选/真实认识） | 抽查答对误筛 | 只自评误筛 |`);
P(`|---|---|---|---|---|---|---|---|---|`);
const skBad = [];
for (const k of keys) {
  const s = R[k]["V2完整"].skip; if (!s) continue; const { r } = parse(k);
  const bad = (s.missRate != null && (s.missRate > 0.05 || (s.repMissUpper95 ?? 0) > 0.05)) || ((r === "R3" || r === "R6") && s.cand > 0);
  if (bad) skBad.push(k);
  if (isCore(k) || bad || r === "R3" || r === "R6") P(`| ${k}${bad ? " ✗" : ""} | ${pct(s.gateRate)} | ${s.repsWithCand} | ${s.cand} | ${s.missRate == null ? "不适用" : pct(s.missRate)} | ${s.repMissUpper95 == null ? "—" : pct(s.repMissUpper95)} | ${pct(s.coverage)} | ${s.verMissRate == null ? "—" : pct(s.verMissRate)} | ${s.selfMissRate == null ? "—" : pct(s.selfMissRate)} |`);
}
P(``);
P(`筛除门槛：${skBad.length ? "未通过 " + skBad.length + " 格：" + skBad.join("、") : "全部通过"}（表中列出核心格、R3/R6 和未通过的格）`);
if (skBad.length) failures.push(`筛除门槛未通过 ${skBad.length} 格`);
P(``);
// 7. 段认识率误差（#75）
P(`## 7. 段认识率估计误差（#75「学新词」按认识率分档用；V2 完整，各格平均绝对误差）`);
P(``);
const be = core.map(k => R[k]["V2完整"].bandP).filter(Boolean);
if (be.length) P(`- 测过的段：${pct(mean(be.map(x => x.testedMAE)))}；没测过的段：${be.some(x => !isNaN(x.untestedMAE)) ? pct(mean(be.filter(x => !isNaN(x.untestedMAE)).map(x => x.untestedMAE))) : "完整模式 14 段都测"}`);
P(``);
P(`## 结论`);
P(``);
P(failures.length ? `未通过的门槛：\n\n${failures.map(f => "- " + f).join("\n")}` : `全部预注册门槛通过。`);
console.log(out.join("\n"));

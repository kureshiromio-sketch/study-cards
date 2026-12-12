// 敏感性分析汇总：node wordgo/tools/vocab-sens-report.mjs sens-main.json sens-*.json …
// 每个先验变体在核心格上的 V2 完整：平均相对 MAE、90% 覆盖率范围、推断筛除的合并误筛率和最差一格
import { readFileSync } from "node:fs";
const rows = [];
for (const f of process.argv.slice(2)) {
  const j = JSON.parse(readFileSync(f)); const cells = Object.values(j.results).map(r => r["V2完整"]);
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const cand = cells.reduce((s, c) => s + (c.skip?.cand || 0), 0), miss = cells.reduce((s, c) => s + (c.skip?.miss || 0), 0);
  const worst = Math.max(...cells.map(c => c.skip?.missRate ?? 0));
  const low = Object.entries(j.results).filter(([k]) => /·(800|2000)$/.test(k)).map(([k, r]) => `${k.replace(/·/g, " ")} ${r["V2完整"].bias}`);
  rows.push({ v: j.priorVariant, relMAE: mean(cells.map(c => c.relMAE)), covMin: Math.min(...cells.map(c => c.cover90)), covMax: Math.max(...cells.map(c => c.cover90)), covMean: mean(cells.map(c => c.cover90)), missRate: cand ? miss / cand : null, worst, coverage: mean(cells.map(c => c.skip?.coverage || 0)), low, n: Object.values(j.results)[0].n });
}
const pct = x => x == null ? "—" : (x * 100).toFixed(1) + "%";
console.log(`| 先验变体 | 每格人数 | 平均相对 MAE | 90% 覆盖（最低 / 平均 / 最高） | 推断误筛率（合并） | 最差一格误筛率 | 筛除覆盖率 |`);
console.log(`|---|---|---|---|---|---|---|`);
for (const r of rows) console.log(`| ${r.v} | ${r.n} | ${pct(r.relMAE)} | ${pct(r.covMin)} / ${pct(r.covMean)} / ${pct(r.covMax)} | ${pct(r.missRate)} | ${pct(r.worst)} | ${pct(r.coverage)} |`);
console.log(`\n低词汇量（V50 = 800、2000）的偏差（词）：\n`);
for (const r of rows.filter(r => /^(main|eps0|eps0_05)$/.test(r.v))) console.log(`- ${r.v}：${r.low.join("；")}`);

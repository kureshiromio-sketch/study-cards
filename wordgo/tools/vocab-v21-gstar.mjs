// 预注册补充五（#76 issuecomment-7662635207）：估计的猜测倾向 > g* 时不提供激进档。用开发种子扫 g*。
// 用法：node wordgo/tools/vocab-v21-gstar.mjs 结果目录
import { readFileSync, readdirSync } from "node:fs";
const dir = process.argv[2], meta = JSON.parse(readFileSync(dir + "/meta.json"));
const cells = {};
for (const f of readdirSync(dir + "/jobs")) { if (!f.includes(`__${meta.seedBase}__`)) continue; const j = JSON.parse(readFileSync(dir + "/jobs/" + f)); (cells[j.key] ||= { ...j.cell, key: j.key, rows: [] }).rows.push(...j.rows); }
const all = Object.values(cells), mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const M = ["进阶产品@0.6", "进阶+词库产品@0.6", "进阶+词库教育产品@0.6"];
const calOf = x => x.r[0] / (x.r[0] + x.r[1]) - x.r[2];
const open = x => x && !x.low && x.r[2] != null && x.r[0] + x.r[1] > 0;
const gs = [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65];
const allG = []; for (const c of all) for (const o of c.rows) for (const m of M) if (open(o.m[m])) allG.push([c.rp, o.m[m].g]);
for (const rp of ["R1", "R2", "R4", "R7", "R3"]) { const v = allG.filter(x => x[0] === rp).map(x => x[1]).sort((a, b) => a - b); if (v.length) console.log(rp, "g 分位 5/50/95%:", [0.05, 0.5, 0.95].map(q => v[Math.floor(q * (v.length - 1))]).join(" / ")); }
console.log("\ng*  | 方法 | R2 最差格（格子，人数） | R2 平均 | 全部格平均 | R1/R4/R7 可用激进档比例 | R2 可用比例 | R3 可用人数");
for (const g of [...gs, Infinity]) for (const m of M) {
  const per = all.map(c => { const xs = c.rows.map(o => o.m[m]).filter(open); const ok = xs.filter(x => x.g <= g); return { c, n: xs.length, k: ok.length, cal: ok.length ? mean(ok.map(calOf)) : null }; });
  const r2 = per.filter(p => p.c.rp === "R2" && p.cal != null); const w = r2.reduce((a, b) => (b.cal < a.cal ? b : a), r2[0]);
  const share = rps => { const ps = per.filter(p => rps.includes(p.c.rp)); const n = ps.reduce((s, p) => s + p.n, 0); return n ? ps.reduce((s, p) => s + p.k, 0) / n : NaN; };
  const r3 = per.filter(p => p.c.rp === "R3").reduce((s, p) => s + p.k, 0);
  console.log(`${g === Infinity ? "无" : g} | ${m} | ${w ? (w.cal * 100).toFixed(1) + " " + w.c.key + " " + w.k : "—"} | ${(mean(r2.map(p => p.cal)) * 100).toFixed(1)} | ${(mean(per.filter(p => p.cal != null).map(p => p.cal)) * 100).toFixed(1)} | ${(share(["R1", "R4", "R7"]) * 100).toFixed(1)}% | ${(share(["R2"]) * 100).toFixed(1)}% | ${r3}`);
}

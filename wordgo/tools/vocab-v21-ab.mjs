// 词汇量两种口径对比（教研 2026-12-16）：A = 只算题库范围内的词族，B = 每级认识率 × 这一级可测词族总数；真值 = 全部可测词族里认识的数
// 用法：node wordgo/tools/vocab-v21-ab.mjs 结果目录
import { readFileSync, readdirSync } from "node:fs";
const dir = process.argv[2], meta = JSON.parse(readFileSync(dir + "/meta.json"));
const cells = {}; for (const f of readdirSync(dir + "/jobs")) { const j = JSON.parse(readFileSync(dir + "/jobs/" + f)); (cells[j.key] ||= { ...j.cell, key: j.key, rows: [] }).rows.push(...j.rows); }
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const all = Object.values(cells);
const core = c => ["U1", "U2", "U6"].includes(c.g) && ["R1", "R2"].includes(c.rp) && ["B2", "B3"].includes(c.b) && c.share === 0.8;
for (const k of ["basic", "adv"]) for (const rps of [["R1"], ["R2"], ["R4"], ["R7"], ["R1", "R2", "R4", "R7"]]) {
  const ok = o => o[k]?.ext && !(k === "basic" ? o[k].status === "retry" : o.lowAdv);
  const per = all.filter(c => rps.includes(c.rp)).map(c => { const xs = c.rows.filter(ok); return xs.length ? { c, A: mean(xs.map(o => (o[k].a ?? o[k]).est / o.trueAll - 1)), P: mean(xs.map(o => o[k].est / o.trueAll - 1)), B: mean(xs.map(o => o[k].ext.est / o.trueAll - 1)), Bt: mean(xs.map(o => o[k].ext.est / o.trueAll)), cov: mean(xs.map(o => o.trueAll >= o[k].ext.lo && o.trueAll <= o[k].ext.hi ? 1 : 0)) } : null; }).filter(Boolean);
  const f = x => (x * 100).toFixed(1);
  const cs = per.filter(p => core(p.c));
  console.log(k, rps.join("+"), "A", f(mean(per.map(p => p.A))), "产品", f(mean(per.map(p => p.P))), "产品核心最高", cs.length ? f(Math.max(...cs.map(p => p.P))) : "-", "B", f(mean(per.map(p => p.B))), "B最低", f(Math.min(...per.map(p => p.B))), "B最高", f(Math.max(...per.map(p => p.B))), per.reduce((a, b) => b.B > a.B ? b : a).c.key, "核心最高", cs.length ? f(Math.max(...cs.map(p => p.B))) : "-", "覆盖", f(mean(per.map(p => p.cov))));
}

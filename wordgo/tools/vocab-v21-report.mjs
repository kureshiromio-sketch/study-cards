// 把 vocab-v21-sim.mjs 的结果汇总成报告（教研预注册 #76 issuecomment-7649228935 第 3、4 节 + 创始人 12-12 补充的格式）
// 用法：node wordgo/tools/vocab-v21-report.mjs 结果目录 > 报告.md   （另写 结果目录/cells.csv：每个格子一行，给教研核对）
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const dir = process.argv[2];
const meta = JSON.parse(readFileSync(dir + "/meta.json"));
const SEC = { self: 4, check: 8 };
const TIERS = [[0.9, "保守 90%"], [0.75, "均衡 75%"], [0.6, "激进 60%"]];
const RN = { R1: "诚实", R2: "爱猜", R3: "全猜", R4: "谨慎", R6: "乱点", R7: "干扰项差" };
const UN = { U1: "平滑下降", U2: "平滑下降+逐词差异", U3: "平台后线性下降", U4: "2001～3000 有缺口", U5: "低频专业词优势", U6: "明显跟考试级别走", U7: "一般地跟考试级别走" };
const BN = { B1: "词频前5000", B2: "前1.5万随机5000", B3: "四六级5000", B4: "雅思", B5: "四六级2000" };
// 读块 → 每格的行
const cells = {};
for (const f of readdirSync(dir + "/jobs")) { if (!f.includes(`__${meta.seedBase}__`)) continue; const j = JSON.parse(readFileSync(dir + "/jobs/" + f)); (cells[j.key] ||= { ...j.cell, key: j.key, rows: [] }).rows.push(...j.rows); }
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
// 每格每方案的统计
function stat(c, m) {
  const xs = c.rows.map(o => ({ o, x: o.m[m] })).filter(z => z.x);
  if (!xs.length) return null;
  const ok = mean(xs.map(z => z.x.r[0])), bad = mean(xs.map(z => z.x.r[1]));
  // 校准误差只算会开放去除的人（可信度低的人不提供去除）
  const cal = xs.filter(z => !z.x.low && z.x.r[2] != null && z.x.r[0] + z.x.r[1] > 0).map(z => z.x.r[0] / (z.x.r[0] + z.x.r[1]) - z.x.r[2]);
  const known = mean(xs.map(z => z.o.known)), n = mean(xs.map(z => z.o.n));
  return { ok, bad, known, n, kl: known - ok, ul: n - known - bad, left: n - ok - bad, reach: mean(xs.map(z => (z.x.r[0] >= 3500 ? 1 : 0))),
    cal: cal.length ? mean(cal) : null, calN: cal.length, items: mean(xs.map(z => z.x.items ?? 0)), unsure: mean(xs.map(z => z.x.unsure ?? 0)), sec: mean(xs.map(z => z.x.sec ?? 0)),
    low: mean(xs.map(z => z.x.low ?? 0)), negBad: xs.reduce((s, z) => s + (z.x.negBad || 0), 0), reps: xs.length };
}
const all = Object.values(cells);
const sel = f => all.filter(f);
const avgOf = (cs, m) => { const ss = cs.map(c => stat(c, m)).filter(Boolean); if (!ss.length) return null; const o = {}; for (const k of Object.keys(ss[0])) o[k] = k === "cal" ? mean(ss.filter(s => s.cal != null).map(s => s.cal)) : k === "negBad" ? ss.reduce((a, s) => a + s.negBad, 0) : mean(ss.map(s => s[k])); o.cells = ss.length; return o; };
const R0 = x => Math.round(x), pct = x => (x == null || isNaN(x) ? "—" : Math.round(x * 100) + "%"), pp = x => (x == null || isNaN(x) ? "—" : (x >= 0 ? "+" : "") + (x * 100).toFixed(1));
const minutes = s => s.sec / 60; // 按模拟的作答时间
const METHODS = [["V1", "旧版（V1，自评 + 假词，参照）", false], ...[20, 40, 60, 100].map(x => [`进阶${x}`, `进阶测试做到第 ${x} 题（按 BNC/COCA 级别分段）`, true]), ["进阶产品", "进阶测试（产品：100 题，可信度低时加到 150）", true],
  ...["100", "200", "300", "产品"].map(x => [`进阶+词库${x}`, `进阶测试 + 词库测试 ${x === "产品" ? "按词库 4%" : x + " 题"}`, true]),
  ...["100", "200", "300", "产品"].map(x => [`进阶+词库教育${x}`, `同上，教育体系分段开（${x === "产品" ? "4%" : x + " 题"}）`, true]), ["理想100", "参照：已知每 100 词真实认识率（没有测量误差）", true]];
const lab = (m, t) => (m === "V1" ? "V1" : `${m}@${t}`);
const out = []; const P = s => out.push(s);
const nReps = mean(all.map(c => c.rows.length));
P(`# 词汇量测评 V2.1 · M4 筛除实验结果（开发种子 ${meta.seedBase}，计划 ${meta.kind}，${all.length} 个格子，平均每格 ${R0(nReps)} 人）`);
P(``);
P(`全部是模拟结果（有限证据）。题型：释义四选一 + 「不认识」「不确定」；按 BNC/COCA 词族计数，测试只考词族代表词；筛除按词库里的每个词统计（派生词在词族认识时有 5% 不认识）。用时按模拟的作答时间（中位 7 秒；全猜 5 秒；乱点 1～2 秒）。`);
P(``);
const main = sel(c => ["R1", "R2"].includes(c.rp) && ["B1", "B2", "B3"].includes(c.b) && c.share === 0.8);
const table = (cs, title) => {
  P(`### ${title}`); P(``);
  P(`| 做法 | 档位 | 总题数（其中选「不确定」） | 用时 | 一共筛掉 | 其中认识 | 误筛生词 | 还要学的认识词 | 还要学的生词 | 筛后要学 | 认识词筛掉 ≥3500 | 校准误差 |`);
  P(`|---|---|---|---|---|---|---|---|---|---|---|---|`);
  for (const [m, name, tiered] of METHODS) for (const [t, tn] of tiered ? TIERS : [[null, "—"]]) {
    const s = avgOf(cs, lab(m, t)); if (!s) continue;
    const it = m === "理想100" ? "—" : `${R0(s.items)}（${R0(s.unsure)}）`, tm = m === "理想100" ? "—" : `${minutes(s).toFixed(0)} 分钟`;
    P(`| ${name} | ${tn} | ${it} | ${tm} | ${R0(s.ok + s.bad)} | ${R0(s.ok)} | ${R0(s.bad)} | ${R0(s.kl)} | ${R0(s.ul)} | ${R0(s.left)} | ${pct(s.reach)} | ${m === "理想100" ? "—" : pp(s.cal)} |`);
  }
  P(``);
};
P(`## 1. 主要结果：诚实和爱猜的作答者，5000 词词库（B1～B3），认识其中 80%（约 4000）`); P(``);
table(main, `7 类用户平均（${main.length} 格）`);
// 硬条件
P(`## 2. 必须满足的两条`); P(``);
P(`校准误差 = 被筛掉的词的实际认识率 − 这些词的估计认识率的平均（每人算一次再平均；只算可信度正常、会开放去除的人）。条件 1：每档平均 ≥ −3 个百分点。下表「平均」按所有格子（每格同权）平均，「最差格」是最低的一格。`); P(``);
P(`| 做法 | 档位 | 平均 | 最差格 | 最差格是哪一格 | 低于 −3 的格子数 / 有筛除的格子数 |`); P(`|---|---|---|---|---|---|`);
for (const [m, name, tiered] of METHODS) { if (m === "理想100" || !tiered) continue; for (const [t, tn] of TIERS) {
  const ss = all.map(c => [c, stat(c, lab(m, t))]).filter(([, s]) => s && s.cal != null); if (!ss.length) continue;
  const worst = ss.reduce((a, b) => (b[1].cal < a[1].cal ? b : a));
  P(`| ${name} | ${tn} | ${pp(mean(ss.map(([, s]) => s.cal)))} | ${pp(worst[1].cal)} | ${worst[0].key} | ${ss.filter(([, s]) => s.cal < -0.03).length} / ${ss.length} |`); } }
P(``);
const UNIT = { U1: "词汇量随词频平滑下降的", U2: "平滑下降但逐词差异大的", U3: "高频词全会、之后线性下降的", U4: "2001～3000 段有缺口的", U5: "低频专业词偏多的", U6: "明显按考试级别学的", U7: "一般地按考试级别学的" };
for (const m of ["进阶产品", "进阶+词库产品"]) {
  const name = METHODS.find(x => x[0] === m)[1];
  const ws = []; for (const c of all) { let w = null; for (const [t, tn] of TIERS) { const s = stat(c, lab(m, t)); if (s && s.cal != null && (!w || s.cal < w[2])) w = [c, tn, s.cal, s.calN]; } if (w) ws.push(w); }
  ws.sort((a, b) => a[2] - b[2]); if (!ws.length) continue;
  P(`偏差最大的 5 格（${name}；每格取最差的一档；「人数」= 这一格里会开放去除、算进校准的人数）：`); P(``); P(`| 格子 | 档位 | 校准误差 | 人数 | 哪类用户 |`); P(`|---|---|---|---|---|`);
  for (const [c, tn, cal, n] of ws.slice(0, 5)) P(`| ${c.key} | ${tn} | ${pp(cal)} | ${n} / ${c.rows.length} | ${UNIT[c.g] ?? c.g}${RN[c.rp] ?? c.rp}作答者，${BN[c.b] ?? c.b}，认识 ${c.share * 100}%：被筛掉的词实际认识率比估计低 ${(-cal * 100).toFixed(1)} 个百分点 |`);
  P(``); }
const negTot =all.reduce((a, c) => a + Object.keys(c.rows[0].m).reduce((b, m) => b + (stat(c, m)?.negBad || 0), 0), 0);
P(`条件 2：答过「不认识」或四选一答错的词被筛掉的次数，全部格子、全部做法合计 **${negTot}**。`); P(``);
// 一键筛除开放率
P(`## 3. 一键筛除是否开放（可信度低就不开放）`); P(``);
// 门槛：只做了进阶测试时更严（证据少），做完词库测试后放宽一点
const O = meta.opt || {};
const openAdv = o => !o.lowAdv, openEnd = o => !o.lowEnd;
P(`判断（App 里同一段代码）：估计的「不认识时去猜」比例 ≥ ${Math.round((O.lowAdv ?? 0) * 100)}%，或 ${O.fastSec} 秒内作答的题 ≥ ${Math.round((O.fastShare ?? 0) * 100)}%，或答错 ≥ 28%，或几乎不选「不认识」「不确定」（< 6%）且答错 ≥ 12%。进阶测试可信度低时一直加题，到 150 题还低就要求重测（不开放）；词库测试结束时可信度低也不开放。`); P(``);
P(`| 作答者 | 只做进阶测试后开放的比例 | 做完词库测试后开放的比例 |`); P(`|---|---|---|`);
for (const rp of Object.keys(RN)) { const cs = sel(c => c.rp === rp); if (!cs.length) continue; const rows = cs.flatMap(c => c.rows);
  P(`| ${RN[rp]}（${rp}） | ${pct(mean(rows.map(o => (openAdv(o) ? 1 : 0))))}（${rows.filter(openAdv).length}/${rows.length} 人） | ${pct(mean(rows.map(o => (openEnd(o) ? 1 : 0))))}（${rows.filter(openEnd).length}/${rows.length} 人） |`); }
P(``); P(`预注册要求：严重过度自信（R3）和乱点（R6）不开放；开放了就算失败。`); P(``);
// 分组表：产品做法
const prodRows = (cs) => {
  P(`| 档位 | 教育体系分段 | 一共筛掉 | 其中认识 | 误筛生词 | 还要学的认识词 | 认识词筛掉 ≥3500 | 校准误差 |`); P(`|---|---|---|---|---|---|---|---|`);
  for (const [t, tn] of TIERS) for (const [m, e] of [["进阶+词库产品", "关"], ["进阶+词库教育产品", "开"]]) { const s = avgOf(cs, lab(m, t)); if (!s) continue;
    P(`| ${tn} | ${e} | ${R0(s.ok + s.bad)} | ${R0(s.ok)} | ${R0(s.bad)} | ${R0(s.kl)} | ${pct(s.reach)} | ${pp(s.cal)} |`); }
  P(``);
};
P(`## 4. 分开看（产品做法：基础 + 进阶 100 + 词库测试按 4%）`); P(``);
for (const g of Object.keys(UN)) { const cs = sel(c => c.g === g && ["R1", "R2"].includes(c.rp) && ["B1", "B2", "B3"].includes(c.b) && c.share === 0.8); if (!cs.length) continue; P(`### 用户：${UN[g]}（${g}），诚实+爱猜，B1～B3，认识 80%`); P(``); prodRows(cs); }
for (const rp of Object.keys(RN)) { const cs = sel(c => c.rp === rp && ["B1", "B2", "B3"].includes(c.b) && c.share === 0.8); if (!cs.length) continue; P(`### 作答者：${RN[rp]}（${rp}），7 类用户，B1～B3，认识 80%`); P(``); prodRows(cs); }
for (const b of Object.keys(BN)) { const cs = sel(c => c.b === b && ["R1", "R2"].includes(c.rp) && c.share === 0.8); if (!cs.length) continue; const n = cs[0].rows[0].n; P(`### 词库：${BN[b]}（${b}，${n} 词），诚实+爱猜，7 类用户，认识 80%`); P(``); prodRows(cs); }
for (const sh of [0.5, 0.9]) { const cs = sel(c => c.share === sh && ["R1", "R2"].includes(c.rp)); if (!cs.length) continue; P(`### 认识词库的 ${sh * 100}%（B2、B3，诚实+爱猜）`); P(``); prodRows(cs); }
// 5. 词汇量估计（基础、进阶）
P(`## 5. 词汇量估计的准确度（产品口径：进阶、词库测试按级外推，基础测试按级外推 × ${meta.opt?.basicShrink ?? "—"}；真值 = 模拟用户认识的全部可测词族，共 ${meta.famAll ?? meta.fam ?? "—"} 个，含题库范围外的）`); P(``);
P(`| 作答者 | 测试 | 相对误差中位数 | 误差绝对值 ≤10% 的比例 | 真值落在估计范围内的比例 | 平均题数 | 平均用时 |`); P(`|---|---|---|---|---|---|---|`);
const med = a => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
for (const rp of Object.keys(RN)) { const rows = sel(c => c.rp === rp).flatMap(c => c.rows); if (!rows.length || rows[0].trueFam == null) continue;
  for (const [k, name, ph] of [["basic", "基础", 1], ["adv", "进阶", 2]]) { const xs = rows.filter(o => o[k]); const tv = o => o.trueAll ?? o.trueFam; const e = xs.map(o => o[k].est / tv(o) - 1);
    P(`| ${RN[rp]}（${rp}） | ${name} | ${pp(med(e))} | ${pct(mean(e.map(x => (Math.abs(x) <= 0.1 ? 1 : 0))))} | ${pct(mean(xs.map(o => (tv(o) >= o[k].lo && tv(o) <= o[k].hi ? 1 : 0))))} | ${R0(mean(xs.map(o => o.ph[ph].items)))} | ${(mean(xs.map(o => o.ph[ph].sec)) / 60).toFixed(1)} 分钟 |`); } }
P(``);
// 5b. 两种估计口径（教研 2026-12-16）：A = 只算题库范围内的词族；B = 每级认识率 × 这一级可测词族总数（按级外推）。真值都用全部可测词族（含范围外）
if (all.some(c => c.rows.some(o => o.trueAll != null && o.adv?.ext))) {
  P(`### 5b. 两种估计口径对比（真值 = 模拟用户认识的全部可测词族，含题库范围外的）`); P(``);
  P(`A = 只算题库范围内的词族（上限 = 范围内词族数）；B = 每级估计认识率 × 这一级可测词族总数。偏差 = 估计 ÷ 真值 − 1。「平均」按格子同权；「核心格最高」只看核心格（U1/U2/U6 × R1/R2 × B2/B3、认识 80%）。可信度低、不出结果的人不算。`); P(``);
  P(`| 测试 | 口径 | 平均偏差 | 中位偏差 | 最低格 | 最高格 | 核心格最高 | 真值落在估计范围内 |`); P(`|---|---|---|---|---|---|---|---|`);
  const isCore = c => ["U1", "U2", "U6"].includes(c.g) && ["R1", "R2"].includes(c.rp) && ["B2", "B3"].includes(c.b) && c.share === 0.8;
  for (const [k, name] of [["basic", "基础"], ["adv", "进阶"]]) for (const [q, qn] of [["A", "A 范围内"], ["B", "B 按级外推"], ["P", "产品口径"]]) {
    const pick = o => (q === "A" ? o[k].a ?? o[k] : q === "B" ? o[k].ext : o[k]);
    const okRow = o => o[k] && o[k].ext && o.trueAll > 0 && !(k === "basic" ? o[k].status === "retry" : o.lowAdv);
    for (const [grp, rps] of [["全部作答者", null], ["R1/R2/R4/R7", ["R1", "R2", "R4", "R7"]]]) {
    const per = all.filter(c => !rps || rps.includes(c.rp)).map(c => { const xs = c.rows.filter(okRow); return { c, xs, b: xs.length ? mean(xs.map(o => pick(o).est / o.trueAll - 1)) : null }; }).filter(x => x.b != null);
    if (!per.length) continue;
    const lo = per.reduce((a, b) => (b.b < a.b ? b : a)), hi = per.reduce((a, b) => (b.b > a.b ? b : a)); const core = per.filter(x => isCore(x.c)); const chi = core.length ? core.reduce((a, b) => (b.b > a.b ? b : a)) : null;
    const rows = per.flatMap(x => x.xs);
    P(`| ${name} | ${qn}（${grp}） | ${pp(mean(per.map(x => x.b)))} | ${pp(med(rows.map(o => pick(o).est / o.trueAll - 1)))} | ${pp(lo.b)}（${lo.c.key}） | ${pp(hi.b)}（${hi.c.key}） | ${chi ? pp(chi.b) + "（" + chi.c.key + "）" : "—"} | ${pct(mean(rows.map(o => (o.trueAll >= pick(o).lo && o.trueAll <= pick(o).hi ? 1 : 0))))} |`); } }
  P(``);
  // 按级看：B 的偏差来自哪几级（真值按级没存，这里看各作答者的平均）
}
// 6. #75 学新词选词
P(`## 6. 学新词选词（#75，预注册补充四）：每档按词频取前 N 个词，真实认识率`); P(``);
P(`档：巩固 60～85%、适中 25～60%、挑战 <25%。偏差 = 真实认识率落在档的区间外多少个点（在区间内为 0）。只统计诚实和爱猜、可信度正常的人。`); P(``);
P(`| 依据 | 档 | N | 真实认识率（平均） | 偏差中位数 | 偏差 >10 点的人 | 答错/不认识/不确定的词（单独统计）真实认识率 |`); P(`|---|---|---|---|---|---|---|`);
const TB = { 巩固: [0.6, 0.85], 适中: [0.25, 0.6], 挑战: [0, 0.25] };
for (const L of ["进阶产品", "进阶+词库产品"]) { const rows = sel(c => ["R1", "R2"].includes(c.rp)).flatMap(c => c.rows).filter(o => o.sel?.[L] && !o.sel[L].low);
  for (const [t, [lo, hi]] of Object.entries(TB)) for (const [ni, N] of [[0, 50], [1, 200]]) {
    const xs = rows.map(o => o.sel[L][t][ni]).filter(([n]) => n > 0).map(([n, k]) => k / n); if (!xs.length) continue;
    const dev = xs.map(x => (x < lo ? lo - x : x > hi ? x - hi : 0));
    const ng = rows.map(o => o.sel[L].neg).filter(([n]) => n > 0);
    P(`| ${L === "进阶产品" ? "进阶测试" : "进阶 + 词库测试"} | ${t} | ${N} | ${pct(mean(xs))} | ${pp(med(dev))} | ${dev.filter(d => d > 0.1).length}/${dev.length} | ${ni === 0 ? pct(mean(ng.map(([n, k]) => k / n))) : ""} |`); } }
P(``);
console.log(out.join("\n"));
// 每格明细
const csv = ["格子,人数,做法,档位,一共筛掉,其中认识,误筛生词,还要学的认识词,还要学的生词,筛后要学,达到3500比例,校准误差,题数,其中不确定,用时秒,不开放比例"];
for (const c of all) for (const [m, , tiered] of METHODS) for (const [t] of tiered ? TIERS : [[null]]) { const s = stat(c, lab(m, t)); if (!s) continue;
  csv.push([c.key, s.reps, m, t ?? "", R0(s.ok + s.bad), R0(s.ok), R0(s.bad), R0(s.kl), R0(s.ul), R0(s.left), s.reach.toFixed(3), s.cal == null ? "" : s.cal.toFixed(4), R0(s.items), R0(s.unsure), R0(s.sec), s.low.toFixed(3)].join(",")); }
writeFileSync(dir + "/cells.csv", csv.join("\n"));

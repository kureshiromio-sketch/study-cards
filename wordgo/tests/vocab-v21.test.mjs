// 词汇量测评 V2.1（#94）单元测试：node wordgo/tests/vocab-v21.test.mjs
import { readFileSync } from "node:fs";
import * as C from "../core.js";
import * as E from "../vocab-test-v21.js?v=0.01";

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name + (info ? " — " + info : "")); } };
const root = new URL("../", import.meta.url);
const F = JSON.parse(readFileSync(new URL("data/en-families.json", root)));
const bank = E.makeBank(F.fam.map(f => ({ w: f[0], r: f[1], pos: f[5], sense: f[6], sent: f[7], frame: f[8], d: f[9] ? [f[9], f[10]] : null, leak: f[11] ? 1 : 0 })), F.levelN);
const itemOf = w => bank.by.get(F.rep[w] || w) || null;
// 模拟作答：前 V 个词族认识（答对），其余按 mode 作答
function run(kind, seed, V, mode = "honest", opts = {}) {
  const T = E.newTest(bank, kind, { seed, ...opts }); const r = C.rng(seed + 9); let it, n = 0;
  while ((it = E.next(bank, T)) && n++ < 500) {
    const k = it.r <= V; let o;
    if (mode === "honest") o = k ? 0 : 3;
    else if (mode === "guess") o = k ? 0 : r() < 0.3 ? 0 : 1;
    else o = r() < 0.25 ? 0 : 1;
    E.answer(bank, T, it, o, mode === "fast" ? 1 : 6);
  }
  return T;
}

// 题量和停止
{ const T = run("basic", 1, 5000); ok("V01 基础测试：诚实作答 20～50 题结束（估计稳定就停，题数是 5 的倍数）、状态 ok", T.used >= 20 && T.used <= 50 && T.used % 5 === 0 && E.status(T) === "ok", `${T.used} ${E.status(T)}`); }
{ const T = run("adv", 2, 8000); ok("V02 进阶测试：诚实作答 100 题结束", T.used === 100 && E.status(T) === "ok", `${T.used}`); }
{ const T = run("adv", 3, 8000, "guess"); ok("V03 进阶测试：不认识也猜（从不选「不认识」）→ 不再因此判不可靠（创始人 2026-12-16 关掉 pickAll 规则）", E.status(T) !== "retry", `${T.used} ${E.status(T)} g=${E.guessRate(T).toFixed(2)}`); }
{ const T = run("basic", 4, 8000, "fast"); ok("V04 乱点（每题 1 秒）→ 也照常出结果（创始人 2026-12-16 关掉全部可信度判定）", E.status(T) === "ok", `${T.used}`); }
// 估计
{ const res = E.result(bank, run("adv", 5, 6000)); const truth = bank.list.filter(x => x.r <= 6000).length;
  ok("V05 进阶测试估计接近真值（±20%）", Math.abs(res.est / truth - 1) < 0.2 && res.lo <= res.est && res.est <= res.hi, `${res.est} vs ${truth}`); }
// 筛除和学新词顺序
{ const T = run("adv", 6, 6000); const wrong = bank.list.filter(x => x.r < 2000 && !T.ans.has(x.w)).slice(0, 3);
  for (const x of wrong) E.answer(bank, T, x, 1, 6);
  const rec = { ...E.result(bank, T), log: T.log };
  const words = [...bank.list.filter(x => x.r <= 3000).map(x => x.w)];
  const rm = E.removable(rec, words, itemOf, "保守");
  ok("V06 答错的词不去除", rm.length > 0 && !wrong.some(x => rm.includes(x.w)), `${rm.length}`);
  ok("V07 三档：激进去除得最多，保守最少", E.removable(rec, words, itemOf, "激进").length >= E.removable(rec, words, itemOf, "均衡").length && E.removable(rec, words, itemOf, "均衡").length >= rm.length);
  const ord = E.learnOrder(rec, words, itemOf, "挑战");
  ok("V08 学新词顺序：答错的词排最前、不删词", wrong.every(x => ord.indexOf(x.w) < wrong.length) && ord.length === words.length);
  const st = E.removeStats(rec, words, itemOf, "均衡"); ok("V09 去除统计：去除数 + 剩余数 = 总数", st.n + st.left === words.length); }
// 词库测试：接着进阶测试、题数 = 4%（100～300）
{ const A = run("adv", 7, 6000); const book = bank.list.filter(x => x.r <= 8000).map(x => x.w).slice(0, 5000);
  const T = E.newTest(bank, "book", { seed: 8, book, itemOf, prev: A }); let it; while ((it = E.next(bank, T))) E.answer(bank, T, it, it.r <= 6000 ? 0 : 3, 6);
  ok("V10 词库测试题数 = 词库 4%（5000 词 → 200 题）", T.used === E.bookBudget(5000) && E.bookBudget(5000) === 200 && E.bookBudget(1000) === 100 && E.bookBudget(20000) === 300, `${T.used}`);
  const res = E.result(bank, T); const um = E.bookUnits(book, itemOf);
  ok("V11 单位归属按词库重算，和测验里一致", res.units.length === T.units.length && [...um.values()].every(i => i < res.units.length)); }
// 题库范围外的词（创始人 2026-12-16：题库只含内置词库词族 + 高级别补充）：词库测试只测范围内的部分，题数按范围内词数算，范围外的词不去除
{ const A = run("adv", 7, 6000); const inB = bank.list.filter(x => x.r <= 8000).map(x => x.w).slice(0, 2600); const out = Array.from({ length: 2400 }, (_, i) => "zzout" + i);
  const book = []; for (let i = 0; i < 2600; i++) { book.push(inB[i]); if (i < 2400) book.push(out[i]); }
  const T = E.newTest(bank, "book", { seed: 8, book, itemOf, prev: A }); let it, n = 0; while ((it = E.next(bank, T)) && n++ < 500) E.answer(bank, T, it, it.r <= 6000 ? 0 : 3, 6);
  ok("V13 部分覆盖：题数按范围内词数（2600 → 104），能正常结束", E.bookCover(book, itemOf) === 2600 && T.used === E.bookBudget(2600) && E.status(T) === "ok", `${T.used} ${E.status(T)}`);
  const rec = E.result(bank, T); const rm = E.removable(rec, book, itemOf, "激进");
  ok("V14 部分覆盖：范围外的词不去除，范围内的照常去除", rm.length > 0 && rm.every(w => itemOf(w)), `${rm.length}`);
  const small = inB.slice(0, 40).concat(out.slice(0, 500)); const T2 = E.newTest(bank, "book", { seed: 9, book: small, itemOf, prev: A }); n = 0; while ((it = E.next(bank, T2)) && n++ < 500) E.answer(bank, T2, it, 0, 6);
  ok("V15 范围内只有 40 词：题目用完就停，不卡住", T2.used <= 40 && n <= 40 && !E.next(bank, T2), `${T2.used}`); }
// 易猜题、固定干扰项、按级外推（教研 2026-12-16）
{ const T = run("adv", 21, 6000); const drawn = T.log.map(x => bank.by.get(x[0]));
  ok("V16 基础、进阶测试不出易猜题（leak = 1）", drawn.length >= 100 && drawn.every(x => !x.leak) && bank.list.some(x => x.leak), `${drawn.filter(x => x.leak).length}`);
  const lk = bank.list.find(x => x.leak && x.r <= 3000); const book = bank.list.filter(x => x.r <= 3000).map(x => x.w);
  const Tb = E.newTest(bank, "book", { seed: 3, book, itemOf, prev: T }); let it, n = 0, sawLeak = 0;
  while ((it = E.next(bank, Tb)) && n++ < 400) { if (it.leak) sawLeak++; E.answer(bank, Tb, it, it.w === lk.w ? 0 : it.r <= 2000 ? 0 : 3, 6); }
  ok("V17 词库测试照样出易猜题，记成单独的类别", sawLeak > 0 && [...Tb.ans].some(([w, c]) => bank.by.get(w).leak && c >= 3) && [...Tb.ans].every(([w, c]) => !!bank.by.get(w).leak === c >= 3));
  const rec = { ...E.result(bank, Tb), log: Tb.log.concat([[lk.w, 0, 6]]) }; const S = E.scorer(rec, itemOf);
  ok("V18 易猜题答对不算「确认认识」，普通题答对算", !S.pos.has(lk.w) && [...S.pos].length > 0 && [...S.pos].every(w => !bank.by.get(w).leak));
  const r0 = E.result(bank, T);
  ok("V19 按级外推：总数 = 每级可测词族数之和，估计不小于只算范围内的", r0.ext && r0.ext.total === F.levelN.reduce((a, b) => a + b, 0) && r0.ext.est >= r0.est && r0.ext.lo <= r0.ext.est && r0.ext.hi >= r0.ext.est, JSON.stringify(r0.ext)); }
{ const it0 = bank.list.find(x => x.d); const r = C.rng(5); const o = E.options(bank, it0, r);
  ok("V20 出题用题库的固定干扰项（d1 或 d2 整组）", o && (it0.d[0].every(x => o.opts.includes(E.noPos(x))) || it0.d[1].every(x => o.opts.includes(E.noPos(x)))) && o.opts.includes(E.noPos(it0.sense)));
  { let pos = 0; for (let i = 0; i < 300; i++) { const it = bank.list[i * 7 % bank.list.length]; const q = E.options(bank, it, r); if (q && q.opts.concat(q.right).some(x => /^[a-z]+\./.test(x))) pos++; }
    ok("V25 选项和正确项都不带词性缩写（adj. n. v. …），四个选项仍互不相同", pos === 0 && new Set(o.opts).size === 4 && E.noPos("adj. 包容的") === "包容的", `带词性 ${pos}`); }
  const bad = { ...it0, d: [[it0.sense, "a", "b"], it0.d[1]] }; let all2 = true; for (let i = 0; i < 20; i++) { const q = E.options(bank, bad, r); if (!q || q.group !== 2) all2 = false; }
  ok("V21 一组不合格（含正确项）时总用另一组；两组都不合格就跳过", all2 && E.options(bank, { ...it0, d: [[it0.sense, "a", "b"], ["x", "x", "y"]] }, r) === null); }
{ const Ta = run("adv", 31, 5000), Tb = run("basic", 32, 5000); const ra = E.result(bank, Ta), rb = E.result(bank, Tb);
  ok("V22 进阶给用户看的是按级外推（B），另存只算范围内的（A）", ra.est === ra.ext.est && ra.a.est <= ra.est && ra.total === ra.ext.total, JSON.stringify({ e: ra.est, a: ra.a.est }));
  ok("V24 进阶的范围 = B 的半宽 × rangeK（0.668）", E.OPT.rangeK === 0.668 && (ra.ext.lo === 0 || Math.abs((ra.est - ra.lo) - (ra.ext.est - ra.ext.lo) * 0.668) <= 2) && Math.abs((ra.hi - ra.est) - (ra.ext.hi - ra.ext.est) * 0.668) <= 2, JSON.stringify({ lo: ra.lo, hi: ra.hi, x: ra.ext }));
  ok("V23 基础测试 = 按级外推（不收缩），范围 = 半宽 × basicRangeK（1.14）", rb.est === rb.ext.est && E.OPT.basicShrink === 1 && E.OPT.basicRangeK === 1.14 && (Math.abs((rb.est - rb.lo) - (rb.ext.est - rb.ext.lo) * 1.14) <= 2 || rb.lo === 0), JSON.stringify({ e: rb.est, lo: rb.lo, hi: rb.hi, x: rb.ext })); }
{ const T = run("basic", 41, 9000); const R = E.result(bank, T); // 2026-12-16：前面全答对时不能稳定在上限停下
  ok("V26 基础测试：认识前 9000 族、其余都选「不认识」→ 估计不贴上限，结果在 8000～10000", R.est < 10000 && R.est > 8000, `${T.used} 题 ${R.est}`); }
// 2026-12-16 基础测试按任务书 4.3 重做：先跳级找边界，再只在交界几级出题；改老偏差（高级别凭空加词、会猜偏高）
const lvOf = T => T.log.map(([w]) => Math.ceil(bank.by.get(w).r / 1000));
{ const T = run("basic", 51, 30000); const R = E.result(bank, T); const lv = lvOf(T);
  ok("V27 全对：跳级到最高级（3→6→12→24→25），不在 1～2 级出题，结果接近题库上限", lv.slice(0, 8).join() === "3,3,6,6,12,12,24,24" && !lv.includes(1) && !lv.includes(2) && R.est > 0.95 * R.total, `${lv.join()} ${R.est}/${R.total}`); }
{ const T = run("basic", 52, 8000); const R = E.result(bank, T); const lv = lvOf(T); const above = R.segs.slice(8).reduce((t, g) => t + g.p * g.F, 0);
  const mid = lv.slice(T.pr.path.length * 2);
  ok("V28 前 8000 族会、其余点不认识：第二步只在交界几级出题；9 级以上合计推算 < 600 词；结果在真值 ±5%", mid.every(l => l >= 6 && l <= 10) && above < 600 && Math.abs(R.est - 7881) < 400, `${lv.join()} 9级以上 ${Math.round(above)} 结果 ${R.est}`); }
{ const T = run("basic", 53, 0); const R = E.result(bank, T);
  ok("V29 全点不认识：25 题内出结果，结果 < 500", T.used <= 25 && R.est < 500, `${T.used} ${R.est}`); }
{ const es = []; for (let s = 60; s < 80; s++) es.push(E.result(bank, run("basic", s, 3000, "guess")).est); es.sort((a, b) => a - b);
  ok("V30 前 3000 族会、其余全去蒙（30% 蒙对）：20 次中位 < 6000、最高 < 15000（原来会被估到 2 万）", es[10] < 6000 && es[19] < 15000, es.join()); }
{ const Ta = run("adv", 1, 8000), Tb = E.newTest(bank, "basic", { seed: 1 }), Tk = E.newTest(bank, "book", { seed: 1, book: bank.list.slice(0, 500).map(x => x.w), itemOf: w => bank.by.get(w), prev: Ta });
  ok("V31 改老偏差的参数用在基础和进阶测试（保底 0.2%、蒙对校正、跳级找边界），词库测试不变", Ta.opt.mfloor === 0.002 && Ta.opt.guessFix === 0.33 && !!Ta.pr && Tb.opt.mfloor === 0.002 && !!Tb.pr && Tk.opt.mfloor === 0.02 && !Tk.opt.guessFix && !Tk.pr); }
{ const T = run("adv", 55, 30000); const lv = lvOf(T); const c = l => lv.filter(x => x === l).length;
  ok("V33 进阶·全对：先跳级到最高级，1～23 级每级只抽 1～2 题，其余都在最高两级", lv.slice(0, 10).join() === "3,3,6,6,12,12,24,24,25,25" && [...Array(23).keys()].every(i => c(i + 1) >= 1 && c(i + 1) <= 2) && c(24) + c(25) >= 70, lv.join()); }
{ const T = run("adv", 56, 8000); const R = E.result(bank, T); const lv = lvOf(T); const inWin = lv.filter(l => l >= 6 && l <= 10).length; const above = R.segs.slice(8).reduce((t, g) => t + g.p * g.F, 0);
  ok("V34 进阶·前 8000 族会：100 题里 ≥ 60 题在 6～10 级；9 级以上合计推算 < 600；结果在真值 ±5%", T.used === 100 && inWin >= 60 && above < 600 && Math.abs(R.est - 7881) < 400, `${inWin} ${Math.round(above)} ${R.est}`); }
{ const T = run("basic", 54, 8000); const R = E.result(bank, T);
  ok("V32 结果每级带出题数 n（0 = 推算），有直接测的级也有推算的级", R.segs.every(g => Number.isInteger(g.n)) && R.segs.some(g => g.n === 0) && R.segs.some(g => g.n > 0)); }
// 出题
{ const r = C.rng(11); let bad = 0, same = 0, n = 0;
  for (let i = 0; i < 400; i++) { const it = bank.list[Math.floor(r() * bank.list.length)]; const o = E.options(bank, it, r); if (!o) { bad++; continue; } n++;
    if (new Set(o.opts).size !== 4 || !o.opts.includes(E.noPos(it.sense)) || o.right !== E.noPos(it.sense)) same++; }
  ok("V12 出题：四个不同的选项，含正确项；凑不齐的很少", same === 0 && bad <= 8, `凑不齐 ${bad}/400，重复 ${same}`); }

console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);

// 词汇量测评 V2.1（#94）单元测试：node wordgo/tests/vocab-v21.test.mjs
import { readFileSync } from "node:fs";
import * as C from "../core.js";
import * as E from "../vocab-test-v21.js?v=0.01";

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { if (cond) { pass++; console.log("PASS " + name + (process.env.V && info ? " — " + info : "")); } else { fail++; console.log("FAIL " + name + (info ? " — " + info : "")); } };
const root = new URL("../", import.meta.url);
const F = JSON.parse(readFileSync(new URL("data/en-families.json", root)));
const bank = E.makeBank(F.fam.map(f => ({ w: f[0], r: f[1], pos: f[5], sense: f[6], sent: f[7], frame: f[8], d: f[9] ? [f[9], f[10], f[12] || []] : null, leak: f[11] ? 1 : 0, nv: f[13] ? 1 : 0 })), F.levelN); // 和 wordgo.js 的 loadBank 一样（第 13 列是多出的干扰项，第 14 列是不计词汇量的词）
const TOP8 = bank.segs.slice(0, 8).reduce((t, s) => t + s.full, 0); // 「前 8,000 名都认识」的人的对照数 = 前 8 级的词族数相加（题库的词族数变了，对照数跟着变，不写死）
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
// 2026-12-16 起进阶不再固定 100 题（创始人定，照 VST）：从第 1 级往上逐级测，每级先 3 题；测完再补题，补到范围上下各 ≤ ADV.target 个词族或满 ADV.cap 题就停。
// 这一条原来写死「100 题结束」，从那时起一直不过；2026-12-19 改成按现在的规则核对
{ const T = E.newTest(bank, "adv", { seed: 2 }); let it, n = 0, tops = 0, late = 0; // 和 run("adv", 2, 8000) 一样的作答，自己走一遍：补题阶段每出一题，都看出这一题时范围是不是还没到目标（到了还出 = 多出题）
  while ((it = E.next(bank, T)) && n++ < 500) { if (T.vst.alloc) { tops++; if (E.vstHw(bank, T) <= E.ADV.target) late++; } E.answer(bank, T, it, it.r <= 8000 ? 0 : 3, 6); }
  const hw = E.vstHw(bank, T), per = T.segs.map(u => u.cnt.reduce((x, y) => x + y, 0)), nLv = per.filter(x => x > 0).length;
  ok("V02 进阶测试（前面没做基础）：诚实作答，从第 1 级往上逐级测（测到的级每级至少 3 题），再补题到范围上下各 ≤ 500 或满 120 题就停，到了就不再多出；题数不固定、状态 ok",
    E.status(T) === "ok" && nLv >= 10 && per.slice(0, nLv).every(x => x >= 3) && T.used <= E.ADV.cap && (hw <= E.ADV.target || T.used === E.ADV.cap) && late === 0, `${T.used} 题（其中补题 ${tops} 题），测了 ${nLv} 级，范围上下各 ${Math.round(hw)}，范围已经够窄还出的题 ${late} 道`); }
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
  // 原来要求「这一场 ≥ 100 题」：2026-12-16 进阶改成题数不固定以后，这一场只有 30 多题，这一条从那时起一直不过。2026-12-19 改成：真题库上基础、进阶再各做 6 场凑够题数；
  // 真题库的易猜题只占 1% 左右（就算不去掉，几百题里也只会碰上几道），所以再加一份「名次是单数的词全标成易猜题」的题库：不去掉的话一半的题都是易猜题，同样一道都不能出
  const lkBank = E.makeBank(bank.list.map(x => ({ ...x, leak: x.leak || x.r % 2 ? 1 : 0 })), F.levelN), nLk = lkBank.list.filter(x => x.leak).length;
  const playOn = (bk, kind, seed, V) => { const t = E.newTest(bk, kind, { seed }); let it, n = 0; while ((it = E.next(bk, t)) && n++ < 500) E.answer(bk, t, it, it.r <= V ? 0 : 3, 6); return t.log.map(x => bk.by.get(x[0])); };
  let real = drawn.slice(), halfLk = [];
  for (let s = 0; s < 6; s++) for (const kind of ["basic", "adv"]) { real = real.concat(playOn(bank, kind, 160 + s, 2500 + s * 1500)); halfLk = halfLk.concat(playOn(lkBank, kind, 170 + s, 2500 + s * 1500)); }
  ok("V16 基础、进阶测试不出易猜题（leak = 1）：真题库和「一半的词是易猜题」的题库上各做 12 场以上，一道都不出", bank.list.some(x => x.leak) && real.length >= 200 && real.every(x => !x.leak) && nLk > lkBank.list.length * 0.4 && halfLk.length >= 200 && halfLk.every(x => !x.leak),
    `真题库 ${real.length} 道里易猜题 ${real.filter(x => x.leak).length} 道；一半易猜的题库 ${halfLk.length} 道里 ${halfLk.filter(x => x.leak).length} 道`);
  const lk = bank.list.find(x => x.leak && x.r <= 3000); const book = bank.list.filter(x => x.r <= 3000).map(x => x.w);
  const Tb = E.newTest(bank, "book", { seed: 3, book, itemOf, prev: T }); let it, n = 0, sawLeak = 0;
  while ((it = E.next(bank, Tb)) && n++ < 400) { if (it.leak) sawLeak++; E.answer(bank, Tb, it, it.w === lk.w ? 0 : it.r <= 2000 ? 0 : 3, 6); }
  ok("V17 词库测试照样出易猜题，记成单独的类别", sawLeak > 0 && [...Tb.ans].some(([w, c]) => bank.by.get(w).leak && c >= 3) && [...Tb.ans].every(([w, c]) => !!bank.by.get(w).leak === c >= 3));
  const rec = { ...E.result(bank, Tb), log: Tb.log.concat([[lk.w, 0, 6]]) }; const S = E.scorer(rec, itemOf);
  ok("V18 易猜题答对不算「确认认识」，普通题答对算", !S.pos.has(lk.w) && [...S.pos].length > 0 && [...S.pos].every(w => !bank.by.get(w).leak));
  const r0 = E.result(bank, T);
  ok("V19 按级外推：总数 = 每级可测词族数之和，估计不小于只算范围内的", r0.ext && r0.ext.total === F.levelN.reduce((a, b) => a + b, 0) && r0.ext.est >= r0.est && r0.ext.lo <= r0.ext.est && r0.ext.hi >= r0.ext.est, JSON.stringify(r0.ext)); }
{ const it0 = bank.list.find(x => x.d); const r = C.rng(5); const o = E.options(bank, it0, r);
  const pool0 = new Set(it0.d.flat().map(E.noPos));
  ok("V20 出题从题库的干扰项池里抽 3 个（加正确项共 4 个）", o && o.opts.length === 4 && o.opts.includes(E.noPos(it0.sense)) && o.opts.filter(x => x !== E.noPos(it0.sense)).every(x => pool0.has(x)));
  { const big = { ...it0, d: [["n. 甲", "n. 乙", "n. 丙"], ["n. 丁", "n. 戊", "n. 己"], ["n. 庚", "n. 辛", "n. 壬", "n. 癸"]] }; const seen = new Set(), used = new Set(); const r2 = C.rng(11);
    for (let i = 0; i < 200; i++) { const q = E.options(bank, big, r2); const ds = q.opts.filter(x => x !== q.right).sort(); seen.add(ds.join()); ds.forEach(x => used.add(x)); }
    const a1 = E.options(bank, big, C.rng(7)), a2 = E.options(bank, big, C.rng(7));
    ok("V20b 10 个干扰项每次随机抽 3 个：组合多变、10 个都会用到；同一种子结果相同", seen.size > 30 && used.size === 10 && JSON.stringify(a1) === JSON.stringify(a2), `组合 ${seen.size}，用到 ${used.size}`); }
  { let pos = 0; for (let i = 0; i < 300; i++) { const it = bank.list[i * 7 % bank.list.length]; const q = E.options(bank, it, r); if (q && q.opts.concat(q.right).some(x => /^[a-z]+\./.test(x))) pos++; }
    ok("V25 选项和正确项都不带词性缩写（adj. n. v. …），四个选项仍互不相同", pos === 0 && new Set(o.opts).size === 4 && E.noPos("adj. 包容的") === "包容的", `带词性 ${pos}`); }
  const bad = { ...it0, d: [[it0.sense, "n. 甲", "n. 甲"], ["n. 乙乙", "n. 乙乙丙"], ["n. 丁"]] }; let okBad = true;
  for (let i = 0; i < 50; i++) { const q = E.options(bank, bad, r); const ds = q ? q.opts.filter(x => x !== q.right) : []; if (!q || ds.length !== 3 || !ds.includes("甲") || !ds.includes("丁") || ds.includes("乙乙") === ds.includes("乙乙丙")) okBad = false; }
  ok("V21 池里不合格的（和正确项相同、重复、互相重叠）跳过换下一个；凑不满 3 个就跳过这题", okBad && E.options(bank, { ...it0, d: [[it0.sense, "n. 甲", "n. 甲"], ["n. 乙乙", "n. 乙乙丙"], []] }, r) === null); }
{ const Ta = run("adv", 31, 5000), Tb = run("basic", 32, 5000); const ra = E.result(bank, Ta), rb = E.result(bank, Tb);
  ok("V22 进阶给用户看的是按级外推（B），另存只算范围内的（A）", ra.est === ra.ext.est && ra.a.est <= ra.est && ra.total === ra.ext.total, JSON.stringify({ e: ra.est, a: ra.a.est }));
  // 2026-12-16 进阶改成逐级测以后，范围不再是「B 的半宽 × rangeK」（各级误差按完全相关加起来再缩，现在只剩词库测试这样算），而是各级按互相独立合起来：
  // 上下各 1.645 × √Σ(这一级词族数 × 这一级认识率的标准差)²。这一条原来写死旧算法，从那时起一直不过；2026-12-19 改成按现在的规则核对
  const hwA = 1.645 * Math.sqrt(ra.segs.reduce((t, g) => t + (g.F * g.sd) ** 2, 0));
  ok("V24 进阶（逐级测）的范围：各级误差按互相独立合起来，上下各 1.645 × √Σ(词族数 × 标准差)²，比按完全相关加起来的（B）窄", hwA > 0 && Math.abs((ra.est - ra.lo) - hwA) <= 2 && Math.abs((ra.hi - ra.est) - hwA) <= 2 && ra.hi - ra.lo < ra.ext.hi - ra.ext.lo,
    JSON.stringify({ lo: ra.lo, hi: ra.hi, hw: Math.round(hwA), x: ra.ext }));
  // 2026-12-16 晚基础测试的范围改成按「哪些认识率曲线和作答对得上」算（曲线网格按似然加权，词汇量的 5%、95% 分位套在估计上），上下各至少是估计的 4%，不再是「半宽 × basicRangeK」。
  // 这一条原来写死旧算法，从那时起一直不过；2026-12-19 改成按现在的规则核对：估计仍是按级外推、不收缩；范围把估计包在里面、上下各至少 4%。
  // 再加一场「前 9,000 名都会」的：写这一条时，这一场往上那一边按曲线算出来不到 4%、显示的正好是 4%，没有这个下限这一条就不过（题库以后变了、这一场不再碰到下限也不要紧，「至少 4%」照样成立）
  const rc = E.result(bank, run("basic", 34, 9000)), m4 = r => 0.04 * r.est;
  ok("V23 基础测试 = 按级外推（不收缩）；范围按对得上的曲线算、上下各至少是估计的 4%（不再是半宽 × basicRangeK）",
    rb.est === rb.ext.est && rc.est === rc.ext.est && E.OPT.basicShrink === 1 && rb.est - rb.lo >= m4(rb) - 1 && rb.hi - rb.est >= m4(rb) - 1 && rc.est - rc.lo >= m4(rc) - 1 && rc.hi - rc.est >= m4(rc) - 1,
    JSON.stringify({ e: rb.est, lo: rb.lo, hi: rb.hi, x: rb.ext, e9: rc.est, lo9: rc.lo, hi9: rc.hi })); }
{ const T = run("basic", 41, 9000); const R = E.result(bank, T); // 2026-12-16：前面全答对时不能稳定在上限停下
  ok("V26 基础测试：认识前 9000 族、其余都选「不认识」→ 估计不贴上限，结果在 8000～10000", R.est < 10000 && R.est > 8000, `${T.used} 题 ${R.est}`); }
// 2026-12-16 基础测试按任务书 4.3 重做：先跳级找边界，再只在交界几级出题；改老偏差（高级别凭空加词、会猜偏高）
const lvOf = T => T.log.map(([w]) => Math.ceil(bank.by.get(w).r / 1000));
{ const T = run("basic", 51, 30000); const R = E.result(bank, T); const lv = lvOf(T);
  ok("V27 全对：跳级到最高级（3→6→12→24→25），不在 1～2 级出题，结果接近题库上限", lv.slice(0, 8).join() === "3,3,6,6,12,12,24,24" && !lv.includes(1) && !lv.includes(2) && R.est > 0.95 * R.total, `${lv.join()} ${R.est}/${R.total}`); }
{ const T = run("basic", 52, 8000); const R = E.result(bank, T); const lv = lvOf(T); const above = R.segs.slice(8).reduce((t, g) => t + g.p * g.F, 0);
  const mid = lv.slice(T.pr.path.reduce((t, x) => t + x[2], 0)).filter((l, i) => (i + 1) % 3 !== 0); // 去掉每 3 题插的回抽
  ok("V28 前 8000 族会、其余点不认识：第二步只在交界几级出题；9 级以上合计推算 < 600 词；结果在真值 ±5%", mid.every(l => l >= 6 && l <= 10) && above < 600 && Math.abs(R.est - 7881) < 400, `${lv.join()} 9级以上 ${Math.round(above)} 结果 ${R.est}`); }
{ const T = run("basic", 53, 0); const R = E.result(bank, T);
  ok("V29 全点不认识：30 题内出结果，结果 < 500", T.used <= 30 && R.est < 500, `${T.used} ${R.est}`); }
{ const es = []; for (let s = 60; s < 80; s++) es.push(E.result(bank, run("basic", s, 3000, "guess")).est); es.sort((a, b) => a - b);
  ok("V30 前 3000 族会、其余全去蒙（30% 蒙对）：20 次中位 < 6000、最高 < 15000（原来会被估到 2 万）", es[10] < 6000 && es[19] < 15000, es.join()); }
{ const Ta = E.newTest(bank, "adv", { seed: 1 }), Tb = E.newTest(bank, "basic", { seed: 1 });
  ok("V31 改老偏差的参数只用在基础测试：进阶测试保底仍 0.02、上限 0.9、不固定蒙对率（2026-12-17 起进阶只固定「认识时怎么答」）", Ta.opt.mfloor === 0.02 && Ta.opt.mcap === 0.9 && !Ta.opt.guessFix && Ta.opt.fixA === 1 && Ta.opt.pk[0] === 9.7 && !Ta.pr && Tb.opt.mfloor === 0.002 && Tb.opt.guessFix === 0.33 && !!Tb.pr); }
{ const T = run("basic", 54, 8000); const R = E.result(bank, T);
  ok("V32 结果每级带出题数 n（0 = 推算），有直接测的级也有推算的级", R.segs.every(g => Number.isInteger(g.n)) && R.segs.some(g => g.n === 0) && R.segs.some(g => g.n > 0)); }
// 2026-12-17 基础第一次测、进阶「中间密、两边疏」（创始人卡片定）。作答函数 f(级, 随机数) → 0 对 / 1 错 / 3 不认识；基础测试按界面的调用顺序（每题先算顶栏范围）
const runBy = (kind, seed, f, opts = {}) => { const T = E.newTest(bank, kind, { seed, ...opts }); const r = C.rng(seed + 9); let it, n = 0;
  for (;;) { if (kind === "basic") E.liveRange(bank, T); if (!(it = E.next(bank, T)) || n++ > 500) break; E.answer(bank, T, it, f(Math.ceil(it.r / 1000), r), 3); } return T; };
const half = (L, r) => (L <= 3 ? 0 : L <= 9 ? (r() < 0.5 ? 0 : 3) : 3); // 4～9 级半会
const guess8 = (L, r) => (L <= 8 ? 0 : r() < 0.25 ? 0 : 1); // 前 8,000 会，其余全蒙
// 第一次测的新规则（最少 50 题、稳定就停、最多 80 题；创始人 2026-12-17 05:00 定）由开关 KINDS.basic.fresh.on 管，现在开着；V33～V35 在开着的状态测，V48 把它关掉测原来的规则
const freshSet = (on, f) => { const F = E.KINDS.basic.fresh, was = F.on; F.on = on; try { return f(); } finally { F.on = was; } }, freshOn = f => freshSet(true, f);
const widthOf = T => { const R = E.result(bank, T); return R.hi - R.lo; }; // 显示的范围有多宽
{ const rs = freshOn(() => { const rs = []; for (let s = 1; s <= 12; s++) { const T = runBy("basic", 300 + s, half); rs.push([T.used, widthOf(T)]); } return rs; });
  ok("V33 基础第一次测（没有上次结果）、答得有对有错：最少 50 题、最多 80 题；不到 80 题就停的，停下时显示的范围不超过 2,000（创始人 2026-12-17 定，原来是估计稳定就停）", rs.every(([n, w]) => n >= 50 && n <= 80 && (n === 80 || w <= 2000)) && rs.some(([n]) => n < 80), rs.map(x => x.join("题/宽")).join(" ")); }
{ const Ts = freshOn(() => [runBy("basic", 311, () => 3), runBy("basic", 312, () => 0), runBy("basic", 313, L => (L <= 8 ? 0 : 3))]);
  ok("V34 基础第一次测：全点不认识、全对、边界整齐的不用做满 50 题，30 题内出结果", Ts.every(T => T.used <= 30 && E.status(T) === "ok"), Ts.map(T => T.used).join()); }
{ const b = E.newTest(bank, "basic", { seed: 1, priorEst: 6000 }); const rs = []; for (let s = 1; s <= 6; s++) { const T = runBy("basic", 320 + s, half, { priorEst: 6000 }); rs.push([T.used, widthOf(T)]); }
  const on = freshOn(() => { const a = E.newTest(bank, "basic", { seed: 1 }); return a.opt.pk?.[0] === 9.7 && E.basicFresh(a) && E.basicTarget(a) === 55; });
  ok("V35 有上次结果的基础测试：最少 25 题、最多 80 题，显示的范围不超过 2,000 才停（创始人 2026-12-17 定，原来 25～50 题、稳定就停），进度条先按 45 题算；答错照实扣分（认识的词 97% 答对）；第一次测也照实扣分、进度条按 55 题", b.opt.pk?.[0] === 9.7 && E.basicFresh(b) && E.basicTarget(b) === 45 && rs.every(([n, w]) => n >= 25 && n <= 80 && (n === 80 || w <= 2000)) && on, rs.map(x => x.join("题/宽")).join(" ")); }
{ const [a, ns] = freshSet(false, () => { const a = E.newTest(bank, "basic", { seed: 1 }), ns = []; for (let s = 1; s <= 12; s++) ns.push(runBy("basic", 300 + s, half).used); return [{ pk: a.opt.pk, fixA: a.opt.fixA, fr: E.basicFresh(a), tg: E.basicTarget(a), a0: a.th.a[0] }, ns]; });
  ok("V48 开关现在开着；关掉时第一次测照原来的规则：25～50 题、进度条按 30 题、答题模型不变（认识的词按 85% 答对算）", E.KINDS.basic.fresh.on === true && !a.pk && a.fixA === 1 && !a.fr && a.tg === 30 && Math.abs(a.a0 - 0.85) < 1e-9 && ns.every(n => n >= 25 && n <= 50), ns.join()); }
// 2026-12-17 范围缩到 2,000 以内才停（创始人定，KINDS.basic.narrow）：停止规则、边界以上回抽、曲线两段陡度。开关 narrow.on 关掉 = 原来的停止和出题规则；OPT.basic.two 设 0 = 原来的曲线
const narrowSet = (on, f) => { const Nw = E.KINDS.basic.narrow, was = Nw.on; Nw.on = on; try { return f(); } finally { Nw.on = was; } };
{ const [ns, b] = narrowSet(false, () => { const ns = []; for (let s = 1; s <= 6; s++) ns.push(runBy("basic", 300 + s, half).used, runBy("basic", 320 + s, half, { priorEst: 6000 }).used); const b = E.newTest(bank, "basic", { seed: 1, priorEst: 6000 }); return [ns, { fr: E.basicFresh(b), tg: E.basicTarget(b) }]; });
  ok("V49 narrow.on 现在开着；关掉时回到原来的规则：估计稳定就停（题数是 5 的倍数），第一次测 50～80 题，有上次结果 25～50 题、进度条按 30 题", E.KINDS.basic.narrow.on === true && E.KINDS.basic.narrow.width === 2000 && ns.every((n, i) => n % 5 === 0 && (i % 2 ? n >= 25 && n <= 50 : n >= 50 && n <= 80)) && !b.fr && b.tg === 30, ns.join()); }
// 边界以上回抽：每 3 题 1 题的回抽，边界以下没有要抽的级时，去阶梯到过的最高级以上，逐级抽到每级 3 题；连续 3 级一题都不认识就不再往上；第 15 题起
const upProbe = (seed, f, opts = {}) => { const T = E.newTest(bank, "basic", { seed, ...opts }); const r = C.rng(seed + 9); let it, n = 0, ups = 0; const bad = [], cnt = l => T.segs[l - 1].cnt.reduce((x, y) => x + y, 0), okc = l => T.segs[l - 1].cnt[0] + T.segs[l - 1].cnt[3];
  for (;;) { E.liveRange(bank, T); if (!(it = E.next(bank, T)) || n++ > 500) break; const w = T.pr.want, l = Math.ceil(it.r / 1000), top = Math.max(T.pr.stairMax || 0, T.pr.c || 0);
    if (w?.role === "conf" && l > top) { ups++; let zero = 0; for (let k = top + 1; k < l; k++) { if (cnt(k) < 3) bad.push(`第 ${T.used + 1} 题：${k} 级还没抽满就抽 ${l} 级`); zero = okc(k) === 0 ? zero + 1 : 0; }
      if (zero >= 3) bad.push(`第 ${T.used + 1} 题：连续 3 级都不认识还往上抽`); if (cnt(l) >= 3) bad.push(`第 ${T.used + 1} 题：${l} 级已有 3 题还抽`); if (T.used < 15) bad.push(`第 ${T.used + 1} 题：15 题前就往上抽`); }
    E.answer(bank, T, it, f(l, r), 3); }
  return { T, ups, bad }; };
{ const a = upProbe(501, half), b = upProbe(502, half, { priorEst: 6000 }), off = narrowSet(false, () => upProbe(501, half));
  ok("V50 边界以上回抽：阶梯到过的最高级以上逐级抽、每级最多 3 题、连续 3 级一题都不认识就不再往上、第 15 题起；第一次测和有上次结果的都有；narrow.on 关掉时不抽", a.ups >= 3 && b.ups >= 3 && !a.bad.length && !b.bad.length && off.ups === 0, `${a.ups} ${b.ups} ${off.ups} ${a.bad.concat(b.bad).slice(0, 3).join("；")}`); }
{ const T = runBy("basic", 520, half), R = E.result(bank, T), Ta = runBy("adv", 521, half, { midEst: 6400, startLv: 3 }); const was = E.OPT.basic.two; E.OPT.basic.two = 0; let cv0; try { cv0 = runBy("basic", 520, half).cv; } finally { E.OPT.basic.two = was; }
  const s = x => 1 / (1 + Math.exp(-x)), cv = [Math.log(5000), 2, 8];
  ok("V51 基础测试的曲线：边界以上另有一个陡度（不比以下的缓），结果里的 cv 是三个数；进阶仍是两个数；two 设 0 时基础也是两个数；旧记录的两个数照常能算", T.cv.length === 3 && T.cv[2] >= T.cv[1] && R.cv.length === 3 && Ta.cv.length === 2 && cv0.length === 2
    && Math.abs(E.curveAt(cv, 4000) - (0.002 + 0.996 * s(2 * Math.log(5000 / 4000)))) < 1e-12 && Math.abs(E.curveAt(cv, 6000) - (0.002 + 0.996 * s(8 * Math.log(5000 / 6000)))) < 1e-12 && E.curveAt([cv[0], 2], 6000) === E.curveAt([cv[0], 2, 2], 6000), JSON.stringify({ cv: T.cv, cv0 })); }
{ const T = E.newTest(bank, "basic", { seed: 531 }); const r = C.rng(540); let it, n = 0, late = 0, badT = 0, pp = 0, back = 0; // 进度条：界面每题走掉「剩下的 ÷ 预计还剩几题」
  for (;;) { const lr = E.liveRange(bank, T); if (!(it = E.next(bank, T)) || n++ > 500) break; if (T.used >= 50 && lr.hi - lr.lo <= 2000) late++;
    const tg = E.basicTarget(T), left = Math.max(tg, T.used + 5) - T.used; if (!(tg >= 25 && tg <= 80)) badT++; const p2 = pp + (100 - pp) / (1 + left); if (p2 < pp) back++; pp = p2; E.answer(bank, T, it, half(Math.ceil(it.r / 1000), r), 3); }
  ok("V52 停在范围刚缩到 2,000 以内的那一题（到了就不再多出题），没缩到就做到 80 题；进度条预计的题数一直在 25～80 之间、不回退", !late && E.status(T) === "ok" && T.used >= 50 && (T.used === 80 || widthOf(T) <= 2000) && !badT && !back && pp > 80, `${T.used} 题 宽 ${widthOf(T)} 进度 ${pp.toFixed(1)}% late=${late} badT=${badT}`); }
{ const T = runBy("adv", 330, half, { midEst: 6400, startLv: 3 }); const lv = lvOf(T);
  ok("V36 进阶（基础结果 6,400）：先出中间 4 级（5～8 级）各 10 题，再往两边每级固定 5 题（4 级、9 级…）；不超过 120 题", lv.slice(0, 40).join() === [5, 6, 7, 8].flatMap(l => Array(10).fill(l)).join() && lv.slice(40, 45).every(l => l === 4) && lv.slice(45, 50).every(l => l === 9) && T.used <= 120 && E.status(T) === "ok", `${T.used} 题 ${lv.slice(40, 60).join()}`); }
{ const es = [], ns = []; for (let s = 0; s < 8; s++) { const T = runBy("adv", 345 + s, guess8, s % 2 ? { midEst: 8100, startLv: 5 } : {}); es.push(E.result(bank, T).est); ns.push(T.used); }
  ok("V37 进阶：前 8,000 会、其余全蒙 → 结果不到 10,000（原来被估到 16,000～19,000）；有没有基础结果都不超过 120 题", es.every(e => e > 7000 && e < 10000) && ns.every(n => n <= 120), es.join() + " | " + ns.join()); }
{ const a = runBy("adv", 350, () => 0, { midEst: 21000, startLv: 18 }), b = runBy("adv", 351, () => 3, { midEst: 6000, startLv: 3 }), c = runBy("adv", 352, (L, r) => (r() < 0.25 ? 0 : 1), { midEst: 6000, startLv: 3 });
  const ra = E.result(bank, a), rb = E.result(bank, b), rc = E.result(bank, c);
  ok("V38 进阶新出法：全对接近上限、全点不认识接近 0、乱点 < 3,000；都不超过 120 题", ra.est > 0.95 * ra.total && rb.est < 100 && rc.est < 3000 && [a, b, c].every(T => T.used <= 120 && E.status(T) === "ok"), `${ra.est} ${rb.est} ${rc.est} | ${[a, b, c].map(T => T.used).join()}`); }
{ const T = runBy("adv", 360, L => (L <= 8 ? 0 : 3), { midEst: 8100, startLv: 5 }); const R = E.result(bank, T), G = T.vst.m.groups;
  ok("V39 宽段：段里各级用整段合起来的认识率，n = 这一段出过的题数；没有作废重测的级", G.length >= 1 && G.every(ls => new Set(ls.map(l => R.segs[l - 1].p)).size === 1 && new Set(ls.map(l => R.segs[l - 1].n)).size === 1) && T.segs.every(u => !u.re) && Math.abs(R.est - TOP8) < 300, `${JSON.stringify(G)} ${R.est} 对照 ${TOP8}`); }
{ const T = E.newTest(bank, "adv", { seed: 370, midEst: 6400, startLv: 3 }); const r = C.rng(379); let it, pp = 0, back = 0, bad = 0, n = 0; // 进度条：界面每题走掉「剩下的 ÷ 预计还剩几题」，预计题数必须 ≥ 1 且不超过离上限的题数
  while ((it = E.next(bank, T)) && n++ < 500) { const left = E.vstLeft(T, bank); if (!(left >= 1 && left <= 120 - T.used)) bad++; const p2 = pp + (100 - pp) / (1 + left); if (p2 < pp) back++; pp = p2; E.answer(bank, T, it, half(Math.ceil(it.r / 1000), r), 3); }
  ok("V40 进阶新出法的进度条：预计还剩的题数一直在 1 和「离 120 题还差几题」之间，进度不回退、最后到 90% 以上", !bad && !back && pp > 90, `${T.used} 题 ${pp.toFixed(1)}% bad=${bad}`); }
// 2026-12-17 进阶算进刚做的基础测试的题（ADV.reuse，创始人卡片定）：基础答过的词不再出、每级只补还缺的题、最多 80 题；新旧对不上就不用基础的题
const sharp8 = L => (L <= 8 ? 0 : 3);
const reuse = (seed, fb, fa) => { const Tb = runBy("basic", seed, fb), est = E.result(bank, Tb).est; const T = runBy("adv", seed + 1, fa, { midEst: est, startLv: Math.floor(est / 1000) - 3, prev: Tb }); return { Tb, T, R: E.result(bank, T) }; };
const ownAt = T => { const m = {}; for (const [w] of E.ownLog(T)) { const l = Math.ceil(bank.by.get(w).r / 1000); m[l] = (m[l] || 0) + 1; } return m; };
{ const { Tb, T, R } = reuse(400, half, half); const own = E.ownLog(T), pre = E.preLog(T), bw = new Set(Tb.log.map(x => x[0]));
  ok("V41 进阶算进基础的题：基础答过的词不再出，自己最多出 80 题；沿用的作答和自己的作答分开取（记录里分开存）", T.pv.on && own.length === T.used && T.used <= 80 && pre.length === Tb.used && own.every(([w]) => !bw.has(w)) && R.used === T.used && R.n === T.used + Tb.used && E.reuseInfo(T)[0] === 1 && E.reuseInfo(T)[1] === Tb.used, `基础 ${Tb.used} 题，进阶 ${T.used} 题`);
  const M = T.vst.m, o = ownAt(T), tot = l => T.segs[l - 1].cnt.reduce((x, y) => x + y, 0), mid = [], side = [...M.solo].map(i => i + 1).filter(l => l < M.lo || l > M.hi); for (let l = M.lo; l <= M.hi; l++) mid.push(l);
  ok("V42 中间每级至少 5 道新题、连基础的题一共至少 10 题；两边逐级测的级补到 5 题（基础已有 5 题以上的不再出）", mid.every(l => (o[l] || 0) >= 5 && tot(l) >= 10) && side.length > 0 && side.every(l => tot(l) >= 5 || T.used >= 80), `中间 ${mid.map(l => `${l}:${o[l] || 0}/${tot(l)}`).join(" ")} 两边 ${side.map(l => `${l}:${o[l] || 0}/${tot(l)}`).join(" ")}`);
  const G = new Set(M.groups.flat()), far = T.segs.map((u, i) => i + 1).filter(l => !M.solo.has(l - 1) && !G.has(l));
  ok("V43 没有逐级测的级（宽段和更外面）只按进阶自己出的题算：每级题数 n = 进阶在这一级出的题数（宽段 = 整段出的题数）", far.every(l => R.segs[l - 1].n === (o[l] || 0)) && M.groups.every(ls => ls.every(l => R.segs[l - 1].n === ls.reduce((t, x) => t + (o[x] || 0), 0))), `${far.filter(l => R.segs[l - 1].n !== (o[l] || 0)).join()}`); }
{ const rs = [[410, () => 3], [411, (L, r) => (r() < 0.25 ? 0 : 1)], [412, () => 0]].map(([s, fb]) => reuse(s, fb, sharp8));
  ok("V44 保护：基础整场点不认识 / 乱点 / 全对，进阶认真答（前 8,000 会）→ 不用基础的题，上限回到 120，结果在对照数（前 8 级词族数相加）上下 300 以内，基础的词仍不再出", rs.every(({ Tb, T, R }) => { const bw = new Set(Tb.log.map(x => x[0])); return T.pv.dropped && !T.pv.on && E.preLog(T).length === 0 && E.ownLog(T).length === T.used && T.log.length === T.used && T.n === T.used && T.used <= 120 && Math.abs(R.est - TOP8) < 300 && T.log.every(([w]) => !bw.has(w)) && E.reuseInfo(T)[0] === 0; }), rs.map(({ T, R }) => `${T.used} 题 ${R.est} z=${T.pv.z.map(z => z.toFixed(1)).join("/")}`).join(" | ")); }
{ const rs = []; for (let s = 0; s < 6; s++) rs.push(reuse(420 + s * 2, sharp8, sharp8));
  ok("V45 基础和进阶答得一致（前 8,000 会）：基础的题照用，进阶 80 题以内，结果在对照数（前 8 级词族数相加）上下 300 以内", rs.every(({ T, R }) => T.pv.on && T.used <= 80 && Math.abs(R.est - TOP8) < 300), rs.map(({ T, R }) => `${T.used} 题 ${R.est}`).join(" | ")); }
{ const Tb = runBy("basic", 430, half), T = E.newTest(bank, "adv", { seed: 431, prev: Tb });
  ok("V46 没有基础结果定中间位置时不沿用作答（照原来从第 1 级逐级测）", !T.pv && T.ans.size === 0 && !T.vst.m && E.reuseInfo(T) === null && E.ownLog(T) === T.log); }
{ const Tb = runBy("basic", 440, half), est = E.result(bank, Tb).est, T = E.newTest(bank, "adv", { seed: 441, midEst: est, prev: Tb }); const r = C.rng(449); let it, pp = 0, back = 0, bad = 0, n = 0;
  while ((it = E.next(bank, T)) && n++ < 500) { const left = E.vstLeft(T, bank), cap = T.pv.on ? 80 : 120; if (!(left >= 1 && left <= cap - T.used)) bad++; const p2 = pp + (100 - pp) / (1 + left); if (p2 < pp) back++; pp = p2; E.answer(bank, T, it, half(Math.ceil(it.r / 1000), r), 3); }
  ok("V47 算进基础的题时的进度条：预计还剩的题数一直在 1 和「离上限还差几题」之间，进度不回退、最后到 90% 以上", !bad && !back && pp > 90, `${T.used} 题 ${pp.toFixed(1)}% bad=${bad}`); }
// 不计词汇量的词（题库项 nv = 1，创始人 2026-12-19 定：topside 这类一看就懂的合成词，摸底不出）：基础、进阶整场做下来一道都不出；每级的词还是整级（估计按整级算）；
// 题池不动、抽题时避开，所以加标记以前开始、做到一半的测验按记录重建，出的词和原来一个不差
{ const runOn = (bk, kind, seed, f, opts = {}) => { const T = E.newTest(bk, kind, { seed, ...opts }); const r = C.rng(seed + 9); let it, n = 0;
    for (;;) { if (kind === "basic") E.liveRange(bk, T); if (!(it = E.next(bk, T)) || n++ > 500) break; E.answer(bk, T, it, f(Math.ceil(it.r / 1000), r), 3); } return T; };
  const NV = bank.list.filter(x => x.nv), plain = E.makeBank(bank.list.map(x => ({ ...x, nv: 0 })), F.levelN);
  const poolOk = bk => ["basic", "adv"].every(kind => { const T = E.newTest(bk, kind, { seed: 1 }); return T.segs.every((u, i) => u.ws === bk.segs[i].ws && u.pool.length === u.ws.filter(w => !bk.by.get(w).leak).length && u.pool.every(w => !bk.by.get(w).leak)); });
  const sets = [["basic", half, {}], ["basic", () => 0, {}], ["basic", sharp8, { priorEst: 6000 }], ["adv", half, { midEst: 6400, startLv: 3 }], ["adv", () => 0, { midEst: 21000, startLv: 18 }], ["adv", sharp8, {}]];
  const count = bk => { let asked = 0, hit = 0; for (let s = 0; s < 4; s++) for (const [kind, f, opts] of sets) for (const [w] of runOn(bk, kind, 600 + s, f, opts).log) { asked++; if (bk.by.get(w).nv) hit++; } return [asked, hit]; };
  // 基础接着做进阶（进阶算进基础的题）：两步出过的词里都没有
  const chain = bk => { let asked = 0, hit = 0; for (let s = 0; s < 3; s++) { const Tb = runOn(bk, "basic", 640 + s, half), est = E.result(bk, Tb).est, Ta = runOn(bk, "adv", 650 + s, half, { midEst: est, startLv: Math.floor(est / 1000) - 3, prev: Tb }); for (const [w] of Ta.log) { asked++; if (bk.by.get(w).nv) hit++; } } return [asked, hit]; };
  // 为了查得狠，另做一个题库：名次是单数的词全带标记（一半的词）
  const halfBank = E.makeBank(bank.list.map(x => ({ ...x, nv: x.r % 2 ? 1 : 0 })), F.levelN);
  const [a1, h1] = count(bank), [a2, h2] = count(halfBank), [a3, h3] = chain(halfBank);
  // 重建：同样的种子和答法，在不带标记的题库上做一遍（= 加标记以前），再在带标记的题库上做一遍。原来那一遍没抽到带标记的词的，出的词一个不差；抽到过的，到那一道之前一个不差
  let clean = 0, cleanQ = 0, dirty = 0, same = true;
  for (let s = 0; s < 6; s++) for (const [kind, f, opts] of sets) { const a = runOn(plain, kind, 700 + s, f, opts).log.map(x => x[0]), b = runOn(bank, kind, 700 + s, f, opts).log.map(x => x[0]), k = a.findIndex(w => bank.by.get(w).nv);
    if (k < 0) { clean++; cleanQ += a.length; if (a.length !== b.length || a.some((w, i) => w !== b[i])) same = false; } else { dirty++; if (a.slice(0, k).some((w, i) => w !== b[i]) || b[k] === a[k]) same = false; } }
  ok("V53 不计词汇量的词（nv = 1）：基础、进阶整场做下来一道都不出（真题库和「一半的词带标记」的题库，各种答法；基础接着做进阶也一样）；题池和每级的词不动；加标记以前开始的测验按记录重建，出的词和原来一个不差",
    NV.length >= 50 && poolOk(bank) && poolOk(halfBank) && a1 > 1000 && h1 === 0 && a2 > 1000 && h2 === 0 && a3 > 300 && h3 === 0 && same && clean >= 20 && cleanQ > 1000,
    `带标记 ${NV.length} 个；真题库问 ${a1} 道带标记 ${h1}；一半带标记的题库问 ${a2} 道带标记 ${h2}；基础接进阶 ${a3} 道带标记 ${h3}；重建：没抽到过带标记词的 ${clean} 场 ${cleanQ} 道一样 ${same}，抽到过的 ${dirty} 场`); }
// 重建（next 的第三个参数，2026-12-19）：界面按作答记录重建做到一半的测验时，每一步传记录里的那个词，引擎照常走这一步、直接返回这个词，不靠随机数重新抽中它
{ const hsh = w => { let h = 2166136261; for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619); return h >>> 0; };
  const fw = it => (hsh(it.w) % 10 < Math.max(1, 9 - Math.ceil(it.r / 1000)) ? 0 : hsh(it.w) % 3 ? 3 : 1); // 每个词答什么是定死的（名次越靠后越不认识），接着做时才好和原来那一遍逐题比
  // 做一整遍；skipEvery > 0 时每抽到这么多个词跳过 1 个（界面出不了合格选项、或这个词以前见过时会这样）
  const play = (bk, kind, seed, opts, T = null, skipEvery = 0) => { T = T || E.newTest(bk, kind, { seed, ...opts }); let it, n = 0, d = 0; const asked = [];
    for (;;) { if (kind === "basic") E.liveRange(bk, T); if (!(it = E.next(bk, T)) || n++ > 900) break; if (skipEvery && ++d % skipEvery === 0) { E.skip(T, it); continue; } asked.push(it.w); E.answer(bk, T, it, fw(it), 3); } return { T, asked }; };
  const rebuild = (bk, kind, seed, opts, log) => { const T = E.newTest(bk, kind, { seed, ...opts }); let miss = 0, nul = 0;
    for (const [w, o, sec] of log) { if (kind === "basic") E.liveRange(bk, T); const it = E.next(bk, T, w); if (!it) nul++; else if (it.w !== w) miss++; E.answer(bk, T, it && it.w === w ? it : bk.by.get(w), o, sec); } return { T, miss, nul, used: T.used }; }; // used：重建完那一刻引擎记的题数（接着做以后 T.used 还会涨）
  const sets = [["basic", {}], ["basic", { priorEst: 6000 }], ["adv", { midEst: 6400, startLv: 3 }], ["adv", {}]];
  // 1) 题库没变、原来没跳过词：做到一半（记录的前一半）重建，每步给回的就是记录里的词；接着做，后面出的词和原来那一遍一个不差
  let exact = true, nEx = 0, nCont = 0;
  for (let s = 0; s < 3; s++) for (const [kind, opts] of sets) { const full = play(bank, kind, 800 + s, opts), log = E.ownLog(full.T), k = Math.floor(log.length / 2), R = rebuild(bank, kind, 800 + s, opts, log.slice(0, k)), rest = play(bank, kind, 800 + s, opts, R.T).asked;
    nEx += k; nCont += rest.length; if (R.miss || R.nul || R.used !== k || rest.join() !== full.asked.slice(k).join()) exact = false; }
  // 2) 题库的标记变了（名次是单数的词全标成不计词汇量，名次是 5 的倍数的全标成易猜题：题池大变样）：原来那一遍的记录照样能重建，每步给回记录里的词（哪怕它现在带标记），
  //    接着做能正常做完，新出的词里没有带标记的。不传第三个参数、照旧「抽不中就跳过」的做法在这里会跳过一大批词（数出来放在说明里）
  const changed = E.makeBank(bank.list.map(x => ({ ...x, nv: x.r % 2 ? 1 : 0, leak: x.leak || x.r % 5 === 0 ? 1 : 0 })), F.levelN), plain = E.makeBank(bank.list.map(x => ({ ...x, nv: 0 })), F.levelN);
  let poolOk = true, nPool = 0, newAsked = 0, oldSkips = 0, oldLost = 0;
  for (let s = 0; s < 3; s++) for (const [kind, opts] of sets) { const full = play(plain, kind, 820 + s, opts), log = E.ownLog(full.T), k = Math.floor(log.length * 0.6), R = rebuild(changed, kind, 820 + s, opts, log.slice(0, k));
    nPool += k; if (R.miss || R.nul || R.used !== k) poolOk = false;
    const rest = play(changed, kind, 820 + s, opts, R.T).asked; newAsked += rest.length; if (rest.some(w => changed.by.get(w).nv || changed.by.get(w).leak) || !E.status(R.T)) poolOk = false;
    const To = E.newTest(changed, kind, { seed: 820 + s, ...opts }); for (const [w, o, sec] of log.slice(0, k)) { let it = null; for (let j = 0; j < 500; j++) { const x = E.next(changed, To); if (!x) break; if (x.w === w) { it = x; break; } E.skip(To, x); oldSkips++; } if (!it) oldLost++; E.answer(changed, To, it || changed.by.get(w), o, sec); } }
  // 3) 原来那一遍跳过过词（每抽 6 个跳过 1 个，记录里没有跳过的词）：重建时每步照样给回记录里的词，作答一道不少，接着做能正常做完
  let skipOk = true, nSkip = 0;
  for (let s = 0; s < 3; s++) for (const [kind, opts] of sets) { const full = play(bank, kind, 840 + s, opts, null, 6), log = E.ownLog(full.T), R = rebuild(bank, kind, 840 + s, opts, log);
    nSkip += log.length; if (R.miss || R.used !== log.length || log.some(([w]) => !R.T.ans.has(w))) skipOk = false; play(bank, kind, 840 + s, opts, R.T); if (!E.status(R.T)) skipOk = false; }
  ok("V54 重建（next 的第三个参数）：题库没变时，做到一半按记录重建、接着做，后面出的词和原来一个不差；题库的标记大变时照样每步给回记录里的词、接着做不出带标记的词；原来跳过过词的记录也能重建，作答一道不少",
    exact && nEx > 300 && nCont > 300 && poolOk && nPool > 300 && newAsked > 100 && oldSkips > 1000 && skipOk && nSkip > 300,
    `题库没变：重建 ${nEx} 道、接着做 ${nCont} 道一样 ${exact}；标记大变：重建 ${nPool} 道 ${poolOk}，接着做 ${newAsked} 道（照旧的做法这里要跳过 ${oldSkips} 个词、${oldLost} 道找不回）；原来有跳过：重建 ${nSkip} 道 ${skipOk}`); }
// 出题
{ const r = C.rng(11); let bad = 0, same = 0, n = 0;
  for (let i = 0; i < 400; i++) { const it = bank.list[Math.floor(r() * bank.list.length)]; const o = E.options(bank, it, r); if (!o) { bad++; continue; } n++;
    if (new Set(o.opts).size !== 4 || !o.opts.includes(E.noPos(it.sense)) || o.right !== E.noPos(it.sense)) same++; }
  ok("V12 出题：四个不同的选项，含正确项；凑不齐的很少", same === 0 && bad <= 8, `凑不齐 ${bad}/400，重复 ${same}`); }

console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);

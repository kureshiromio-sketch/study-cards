// 词汇量测评 V2.1（#94）单元测试：node wordgo/tests/vocab-v21.test.mjs
import { readFileSync } from "node:fs";
import * as C from "../core.js";
import * as E from "../vocab-test-v21.js?v=1.06";

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name + (info ? " — " + info : "")); } };
const root = new URL("../", import.meta.url);
const F = JSON.parse(readFileSync(new URL("data/en-families.json", root)));
const bank = E.makeBank(F.fam.map(f => ({ w: f[0], r: f[1], pos: f[5], sense: f[6], sent: f[7], frame: f[8] })));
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
{ const T = run("basic", 1, 5000); ok("V01 基础测试：诚实作答 30 题结束、状态 ok", T.used === 30 && E.status(T) === "ok", `${T.used} ${E.status(T)}`); }
{ const T = run("adv", 2, 8000); ok("V02 进阶测试：诚实作答 100 题结束", T.used === 100 && E.status(T) === "ok", `${T.used}`); }
{ const T = run("adv", 3, 8000, "guess"); ok("V03 进阶测试：不认识也猜（从不选「不认识」）→ 加题到 150 后要求重测", T.used === 150 && E.status(T) === "retry", `${T.used} ${E.status(T)} g=${E.guessRate(T).toFixed(2)}`); }
{ const T = run("basic", 4, 8000, "fast"); ok("V04 乱点（每题 1 秒）→ 到上限 60 题后要求重测", T.used === 60 && E.status(T) === "retry", `${T.used}`); }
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
// 出题
{ const r = C.rng(11); let bad = 0, same = 0, n = 0;
  for (let i = 0; i < 400; i++) { const it = bank.list[Math.floor(r() * bank.list.length)]; const o = E.options(bank, it, r); if (!o) { bad++; continue; } n++;
    if (new Set(o.opts).size !== 4 || !o.opts.includes(it.sense)) same++; }
  ok("V12 出题：四个不同的选项，含正确项；凑不齐的很少", same === 0 && bad <= 8, `凑不齐 ${bad}/400，重复 ${same}`); }

console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);

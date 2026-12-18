// 单词go 出题和词汇量（wordgo/go-algo.js）单元测试：node wordgo/tests/go-algo.test.mjs
// 这里的「作答」是为了检查程序照规则办事编的（全对、全不认识、前几千名都认识……），不是用来说明结果准不准的依据。
import { readFileSync } from "node:fs";
import * as C from "../core.js";
import * as E from "../vocab-test-v21.js?v=0.01";
import * as A from "../go-algo.js";

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { if (cond) { pass++; console.log("PASS " + name + (process.env.V && info ? " — " + info : "")); } else { fail++; console.log("FAIL " + name + (info ? " — " + info : "")); } };
const root = new URL("../", import.meta.url);
const F = JSON.parse(readFileSync(new URL("data/en-families.json", root)));
const bank = E.makeBank(F.fam.map(f => ({ w: f[0], r: f[1], pos: f[5], sense: f[6], sent: f[7], frame: f[8], d: f[9] ? [f[9], f[10], f[12] || []] : null, leak: f[11] ? 1 : 0, nv: f[13] ? 1 : 0 })), F.levelN);
const D = JSON.parse(readFileSync(new URL("data/en.json", root)));
const tag = new Map(D.rows.map(r => [r[0], r[3]]));
const cls = w => (tag.get(w) > 0 ? 0 : 1);
const CELL = A.GO.cell, PER = 1000 / CELL, nLv = bank.segs.length;
const rk = w => bank.by.get(w).r, lv = w => Math.floor((rk(w) - 1) / 1000), cellOf = w => Math.floor((rk(w) - 1) / CELL);
const rate = (S, rank, c = 0) => S.at(S.kOf(rank), c).p; // 某个名次上的认识率
const usable = it => !it.leak;
// 每一格（CELL 名）抽 k 个词、按 f(级, 词, 随机数) 作答，当作已有的第一次作答
const sampleCells = (k, f, seed = 1, only = null) => { const r = C.rng(seed), m = new Map(), by = new Map(); for (const it of bank.list) { if (!usable(it) || (only && !only(it.w))) continue; const c = cellOf(it.w); if (!by.has(c)) by.set(c, []); by.get(c).push(it.w); }
  for (const [, ws] of [...by].sort((a, b) => a[0] - b[0])) for (let i = 0; i < k && ws.length; i++) { const w = ws.splice(Math.floor(r() * ws.length), 1)[0]; m.set(w, f(lv(w), w, r)); } return m; };
const unseen = (first, l, n = 1, pred = () => true) => bank.segs[l].ws.filter(w => !first.has(w) && usable(bank.by.get(w)) && pred(w)).slice(0, n);
// 做 n 组：ans(词, 随机数) 给作答；返回每组没答对的个数和全部出过的题
const play = (first, n, ans, seed, opt = {}) => { const r = C.rng(seed), bads = [], items = []; first = new Map(first);
  for (let gi = 0; gi < n; gi++) { let S = A.build(bank, first, opt); const g = { k: 0, bad: 0, probeAt: A.startGroup(S, r) };
    for (let k = 0; k < A.GO.group; k++) { g.k = k; const x = A.pick(S, g, r); if (!x) break; const o = ans(x.w, r); items.push({ ...x, o, gi }); first.set(x.w, o); if (o !== 0 && o !== 4) g.bad++; S = A.build(bank, first, opt); }
    bads.push(g.bad); }
  return { bads, items, first }; };
const mono = S => { for (let c = 0; c < S.nC; c++) for (let l = 1; l < S.nK; l++) if (S.at(l, c).p > S.at(l - 1, c).p + 1e-12) return false; return true; };
// 8,001～12,000 名一格全对一格全不认识（并起来认识率 0.5），前 8,000 名全对，12,000 名以后没出过题
const halfTail = (k, seed, only = null) => { const f = new Map([...sampleCells(k, l => (l < 8 ? 0 : 3), seed, only)].filter(([w]) => lv(w) < 12)); for (const [w] of f) if (lv(w) >= 8) f.set(w, cellOf(w) % 2 ? 0 : 3); return f; };

// ---- 认识率：只降不升，对不上的并成一段 ----
{ const first = sampleCells(3, l => (l < 5 ? 0 : 3)); const S = A.build(bank, first);
  ok("G01 前 5,000 名全对、后面全不认识：前 5,000 名认识率 1，后面 0；认识率随名次只降不升", S.cells.every(x => x.p === (x.l < 5 * PER ? 1 : 0)) && mono(S)); }
{ const first = sampleCells(3, l => (l === 3 ? 3 : l === 9 ? 0 : l < 6 ? 0 : 3)); const S = A.build(bank, first), b = S.bp[0];
  ok("G02 中间 1,000 名全不认识、后面有 1,000 名全对（和前后对不上）：并成一段，一段里认识率一样，整条线仍只降不升", mono(S) && Math.abs(rate(S, 3500) - 24 / 36) < 1e-9 && Math.abs(rate(S, 5500) - 24 / 36) < 1e-9 && Math.abs(rate(S, 6500) - 0.25) < 1e-9 && Math.abs(rate(S, 9500) - 0.25) < 1e-9 && rate(S, 2500) === 1 && rate(S, 10500) === 0, JSON.stringify(b.map(x => [x.a, x.b, +x.p.toFixed(2)]))); }
{ const first = new Map([...sampleCells(3, l => (l < 4 ? 0 : 3))].filter(([w]) => [2, 3, 6, 7, 8].includes(lv(w)))); const S = A.build(bank, first), b = S.bp[0];
  ok("G03 没出过题的格跟离它最近的一段：只在 2,001～4,000 名（全对）和 6,001～9,000 名（全不认识）出过题 → 5,000 名以前认识率 1，5,001 名以后 0；每一格都落在某一段里", b[0].a === 0 && b.at(-1).b === S.nK - 1 && b.every((x, k) => !k || x.a === b[k - 1].b + 1) && S.cells.every(x => x.p === (x.l < 5 * PER ? 1 : 0)), JSON.stringify(b.map(x => [x.a, x.b, x.p]))); }
{ const first = new Map([...sampleCells(3, l => (l < 8 ? 0 : 3))].filter(([w]) => lv(w) < 14)); first.set(unseen(first, 17)[0], 0); const S = A.build(bank, first), last = S.bp[0].at(-1);
  ok("G04 很靠后的地方碰巧答对一题：和前面全不认识的题并在一起算，不会把后面的词都带高", rate(S, 20500) < 0.05 && rate(S, 20500) > 0 && last.n >= A.GO.tailMin && mono(S), `${rate(S, 20500).toFixed(3)}，最后一段 ${last.n} 题`); }
{ // 最后一段题少的时候：缺几道按前一段的认识率补几道，所以一道一道加「不认识」，后面的认识率一点一点降，到 10 道降到 0
  const base = halfTail(4, 1), far = unseen(base, 20, 12), ps = [], es = [];
  for (let k = 0; k <= 12; k++) { const f = new Map(base); far.slice(0, k).forEach(w => f.set(w, 3)); const S = A.build(bank, f); ps.push(rate(S, 24500)); es.push(A.estimate(S).est); }
  const steps = es.slice(1, 11).map((e, i) => es[i] - e);
  ok("G05 最后一段题不够 10 道时：每多答一道不认识，后面的认识率降一点（0.5 → 0.45 → … → 0），词汇量每次降得差不多，没有「差一道题差一大截」", ps.slice(0, 11).every((p, k) => Math.abs(p - 0.05 * (10 - k)) < 1e-9) && ps[12] === 0 && steps.slice(1).every(d => d > 0 && d < 1.5 * steps[1]) && steps[0] > 0 && steps[0] <= steps[1] * 1.5, `认识率 ${ps.map(p => p.toFixed(2)).join(" ")}；词汇量每步降 ${steps.join(" ")}`); }
{ const S = A.build(bank, new Map()); const R = A.estimate(S);
  ok("G06 一题都没答过：照样能算（认识率按一半、范围很宽）、能出题", R.est > 0 && R.lo < R.est && R.hi > R.est && A.pick(S, { k: 0, bad: 0, probeAt: [] }, C.rng(3)) != null, `${R.est} ${R.lo}～${R.hi}`); }

// ---- 词汇量 ----
{ const all = A.estimate(A.build(bank, sampleCells(3, () => 0))), none = A.estimate(A.build(bank, sampleCells(3, () => 3))), wrong = A.estimate(A.build(bank, sampleCells(3, (l, w, r) => (r() < 0.25 ? 0 : 1))));
  ok("G07 全对 = 全部词族数，全不认识 = 0，乱点（四选一蒙）接近 0", all.est === all.total && none.est === 0 && wrong.est < 0.05 * wrong.total, `${all.est}/${all.total} ${none.est} ${wrong.est}`); }
{ const first = sampleCells(3, l => (l < 8 ? 0 : 3)), R = A.estimate(A.build(bank, first)), top8 = bank.segs.slice(0, 8).reduce((t, s) => t + s.full, 0);
  ok("G08 前 8,000 名都认识、后面都不认识：词汇量 = 前 8 级词族数相加，范围包住它", R.est === top8 && R.lo <= top8 && R.hi >= top8, `${R.est} 对照 ${top8}（${R.lo}～${R.hi}）`); }
{ const first = sampleCells(3, l => (l < 8 ? 0 : 3)); const base = A.estimate(A.build(bank, first));
  const f2 = new Map(first); f2.set(unseen(first, 4)[0], 3); const R2 = A.estimate(A.build(bank, f2));
  const f3 = new Map(first); f3.set(unseen(first, 9)[0], 3); const R3 = A.estimate(A.build(bank, f3));
  ok("G09 出过的词直接数：4,001～5,000 名里答错一个新词，词汇量变少；9,001～10,000 名（本来就按 0 算）再答一个不认识，词汇量不变", R2.est < base.est && R3.est === base.est, `${base.est} → ${R2.est} / ${R3.est}`); }
{ const first = sampleCells(3, l => (l < 8 ? 0 : 3)); const miss = unseen(first, 9)[0]; first.set(miss, 3);
  const S = A.build(bank, first), a = A.estimate(S), b = A.estimate(S, { known: [miss] }), never = unseen(first, 10)[0], c = A.estimate(S, { known: [never] }), right = [...first].find(([w, o]) => o === 0)[0], d = A.estimate(S, { known: [right] });
  ok("G10 学会的词：第一次没答对、后来确认认识的加 1；没出过题但确认认识的，按认识率算的那部分补成 1；第一次就答对的不重复加", b.est === a.est + 1 && b.learned === 1 && c.est === a.est + 1 && d.est === a.est, `${a.est} ${b.est} ${c.est} ${d.est}`); }
{ const R = A.estimate(A.build(bank, sampleCells(2, l => (l < 6 ? 0 : 3)), { cls }));
  ok("G11 结果的字段和测试记录对得上：每级一行（a b N F n p sd），曲线两个数，lo ≤ est ≤ hi ≤ 全部词族数", R.segs.length === nLv && R.segs.every((s, i) => s.a === i * 1000 + 1 && s.b === (i + 1) * 1000 && [s.N, s.F, s.n, s.p, s.sd].every(Number.isFinite) && s.p >= 0 && s.p <= 1) && R.cv.length === 2 && R.cv.every(Number.isFinite) && R.lo <= R.est && R.est <= R.hi && R.hi <= R.total && R.total === bank.totalFull && R.blocks.every(b => b.a >= 1 && b.b <= nLv * 1000 && b.a < b.b), `${R.est} ${R.lo}～${R.hi} cv ${R.cv}`); }
{ const f = (l, w, r) => (r() < Math.max(0, 0.95 - l * 0.09) ? 0 : 3), few = A.estimate(A.build(bank, sampleCells(1, f, 3))), many = A.estimate(A.build(bank, sampleCells(8, f, 3)));
  ok("G12 题答得越多范围越窄", many.hw < few.hw, `${few.hw} → ${many.hw}`); }
{ // 学习词是从一格里最常用的往下出的。编的人：4,500 名以前全认识，以后全不认识；先随机答过几题，再从 4,001 名往下学了 400 个词
  const truth = w => (rk(w) <= 4500 ? 0 : 3);
  const first = sampleCells(2, (l, w) => truth(w), 7); const top = bank.segs[4].ws.filter(w => !first.has(w) && usable(bank.by.get(w))).slice(0, 400); for (const w of top) first.set(w, truth(w));
  const R = A.estimate(A.build(bank, first)), real = bank.list.filter(it => truth(it.w) === 0).length, deepest = Math.max(...top.map(rk));
  ok("G13 学习词从最常用的往下出，不会把这一级剩下的词估高：从 4,001 名往下学了 400 个词（学过的全对），4,501 名以后照随机答过的题算", deepest < 4500 && Math.abs(R.est - real) <= 130, `学到第 ${deepest} 名；实际 ${real}，算出来 ${R.est}`); }

// ---- 两类词分开算 ----
{ const first = sampleCells(2, l => (l < 8 ? 0 : 3), 5, w => cls(w) === 0); const S = A.build(bank, first, { cls });
  const same = S.cells.every(x => { if (x.c === 0) return true; const L = Math.floor(x.l / PER); let m = 0; for (let j = 0; j < PER; j++) m += S.at(L * PER + j, 0).p / PER; return Math.abs(x.p - m) < 1e-9; });
  ok("G14 词表以外的词一题没答过：每一级先按同级词表里的认识率估", same && S.nC === 2 && mono(S)); }
{ const first = sampleCells(2, l => (l < 8 ? 0 : 3), 5, w => cls(w) === 0); for (const [w, o] of sampleCells(2, () => 3, 6, w => cls(w) === 1)) if (lv(w) >= 5) first.set(w, o);
  // 编的人：词表里的词前 8,000 名都认识，词表以外的词只认识前 5,000 名
  const truth = bank.list.filter(it => lv(it.w) < (cls(it.w) ? 5 : 8)).length;
  const S = A.build(bank, first, { cls }); const p0 = rate(S, 6500, 0), p1 = rate(S, 6500, 1), one = A.estimate(A.build(bank, first)), two = A.estimate(S);
  ok("G15 词表以外的词答了以后以自己的为准：5,001～8,000 名词表里全对、词表以外全不认识 → 两类认识率分开，分开算的词汇量离实际近（差 150 以内），不分开算的差得远", p0 === 1 && p1 < 0.2 && Math.abs(two.est - truth) < 150 && Math.abs(one.est - truth) > 2 * Math.abs(two.est - truth), `认识率 ${p0} / ${p1.toFixed(2)}；实际 ${truth}，分开算 ${two.est}，不分开算 ${one.est}`); }
{ // 最后一段够不够 10 题，按这些名次上两类词答过的题合起来算
  const f = halfTail(3, 5, w => cls(w) === 0); unseen(f, 16, 3, w => cls(w) === 0).forEach(w => f.set(w, 3)); const p3 = rate(A.build(bank, f, { cls }), 20500, 0);
  unseen(f, 17, 8, w => cls(w) === 1).forEach(w => f.set(w, 3)); const p11 = rate(A.build(bank, f, { cls }), 20500, 0);
  ok("G16 最后一段「题够不够」按两类词合起来的题数：词表里的词在后面只答过 3 题不认识 → 还缺 7 道，按前一段的 0.5 补（0.35）；词表以外的词在同一片名次上再答 8 题，题就够了，按自己的算（0）", Math.abs(p3 - 0.35) < 1e-9 && p11 === 0, `${p3.toFixed(3)} → ${p11}`); }

// ---- 出题 ----
{ const first = sampleCells(2, l => (l < 6 ? 0 : 3)); const can = it => !it.leak && it.w.length % 2 === 0; const { items } = play(first, 6, w => (lv(w) < 6 ? 0 : 3), 11, { can });
  ok("G17 出的词：没出过、不是易猜题、调用方说能出的；不重复", items.length === 60 && new Set(items.map(x => x.w)).size === 60 && items.every(x => !first.has(x.w) && !bank.by.get(x.w).leak && x.w.length % 2 === 0 && x.lv === lv(x.w))); }
{ const first = sampleCells(2, l => (l < 6 ? 0 : 3)); const a = play(first, 3, w => (lv(w) < 6 ? 0 : 3), 21), b = play(first, 3, w => (lv(w) < 6 ? 0 : 3), 21);
  ok("G18 同样的作答、同样的随机数，出的题一样（重开 App 接得上）", a.items.map(x => x.w).join() === b.items.map(x => x.w).join()); }
{ const S = A.build(bank, new Map(bank.list.map(it => [it.w, 0])));
  ok("G19 没有词可出时返回 null", A.pick(S, { k: 0, bad: 0, probeAt: [0] }, C.rng(1)) === null && A.pick(S, { k: 3, bad: 0, probeAt: [] }, C.rng(1)) === null); }
{ const know = w => Math.max(0.02, 1 / (1 + Math.exp((rk(w) - 5200) / 900))); // 编的人：认识率随名次慢慢往下掉，5,200 名左右一半
  const first = sampleCells(2, (l, w, r) => (r() < know(w) ? 0 : 3), 31); const { bads, items } = play(first, 40, (w, r) => (r() < know(w) ? 0 : 3), 32, { prm: { ...A.GO, probeUntil: 0 } });
  const inBand = bads.filter(b => b >= 3 && b <= 5).length, over = bads.filter(b => b > 5).length, probes = items.filter(x => x.probe).length;
  ok("G20 还在出边界题的时候（这里把「只在最初 200 道题出」关掉来查）：认识率随名次慢慢往下掉的作答，40 组里八成半以上的组没答对的在 3～5 个，超过 5 个的最多 2 组；每组 2 道边界题（已经 5 个没答对的组不再出）", inBand >= 34 && over <= 2 && probes > 60 && probes <= 80, `3～5 的组 ${inBand}/40，超过 5 个的 ${over} 组，边界题 ${probes} 道，各组 ${bads.join("")}`);
  // 过了最初 200 道题（创始人 2026-12-18）：10 个全是学习词，照样瞄准一组 4 个没答对
  const big = sampleCells(3, (l, w, r) => (r() < know(w) ? 0 : 3), 33), after = play(big, 40, (w, r) => (r() < know(w) ? 0 : 3), 34);
  const in2 = after.bads.filter(b => b >= 3 && b <= 5).length, over2 = after.bads.filter(b => b > 5).length, mean2 = after.bads.reduce((t, b) => t + b, 0) / 40;
  ok("G29 过了最初 200 道题：一道边界题都不出，40 组里八成半以上的组没答对的在 3～5 个，超过 5 个的最多 2 组，平均在 3.5～4.5 个", big.size >= 200 && after.items.length === 400 && after.items.every(x => !x.probe) && in2 >= 34 && over2 <= 2 && mean2 >= 3.5 && mean2 <= 4.5, `已有 ${big.size} 道，3～5 的组 ${in2}/40，超过 5 个的 ${over2} 组，平均 ${mean2.toFixed(2)}，各组 ${after.bads.join("")}`); }
{ const first = sampleCells(2, l => (l < 5 ? 0 : 3), 41); const { items } = play(first, 10, w => (lv(w) < 5 ? 0 : 3), 42); const learn = items.filter(x => !x.probe);
  const order = learn.every((x, i) => { const prev = learn.slice(0, i).filter(y => cellOf(y.w) === cellOf(x.w) && y.cl === x.cl).at(-1); return !prev || rk(prev.w) < rk(x.w); });
  ok("G21 学习词在一格里从最常用的没出过的词往下出", order && learn.length > 60); }
{ // 学习词是过了最初 200 道题才出的（不到 200 道时那一段全是边界题），所以这几项用已有 288 道的作答查
  const four = (S, seed) => { const r = C.rng(seed), g = { k: 6, bad: 5, probeAt: [7, 8] }, xs = []; for (let k = 6; k < 10; k++) { g.k = k; xs.push(A.pick(S, g, r)); } return xs; };
  const first = sampleCells(3, l => (l < 5 ? 0 : 3), 51); const S = A.build(bank, first), xs = four(S, 5);
  const l0 = Math.floor(S.est * A.GO.skip / CELL); // 学习词跳过的格子数：词汇量 × GO.skip，按格往下取整（这里词汇量将近 5,000，跳过前 1,000 名）
  // 把「摸底那一段全部测词汇量」关掉（probeFill: false）、还不到 200 道时：到了 5 个，原来定好的边界题位置（第 8、9 个）也不出边界题
  const S2 = A.build(bank, sampleCells(2, l => (l < 5 ? 0 : 3), 51), { prm: { ...A.GO, probeFill: false } }), ys = four(S2, 5), l2 = Math.floor(S2.est * A.GO.skip / CELL);
  const notFull = A.pick(S2, { k: 7, bad: 0, probeAt: [7, 8] }, C.rng(5)); // 同一个位置，没到 5 个时是边界题
  ok("G22 一组里没答对的已经到 5 个：剩下的出基本都认识的词；从跳过的那一截后面第一格里最常用的没出过的词出，不出 the、and 这种最前面的词（「全部测词汇量」关掉、不到 200 道时，到了 5 个也不再出边界题）", first.size >= 206 && l0 >= 4 && xs.every(x => x && !x.probe && x.t === A.GO.tMin && cellOf(x.w) === l0 && x.w === S.at(l0, 0).open[0])
    && S2.first.size + 3 <= A.GO.probeUntil && notFull && notFull.probe === 1 && l2 >= 4 && ys.every(x => x && !x.probe && cellOf(x.w) === l2 && x.w === S2.at(l2, 0).open[0]), `跳过前 ${l0 * CELL} 名；出的 ${xs.map(x => `${x.w} ${rk(x.w)}${x.probe ? "边" : ""}`).join()}；关掉时 ${ys.map(x => `${x.w} ${rk(x.w)}${x.probe ? "边" : ""}`).join()}`);
  // 跳过的那一截以外都出完了：回头出前面的；词汇量很小的人不跳
  const done = new Map(first); for (const it of bank.list) if (rk(it.w) > 500 && !done.has(it.w)) done.set(it.w, lv(it.w) < 5 ? 0 : 3);
  const back = A.pick(A.build(bank, done), { k: 9, bad: 5, probeAt: [] }, C.rng(5));
  const weak = A.build(bank, sampleCells(3, (l, w) => (rk(w) <= 500 ? 0 : 3), 52)), y = A.pick(weak, { k: 9, bad: 5, probeAt: [] }, C.rng(5));
  ok("G28 跳过的那一截以外都出完了：回头出前面的；词汇量只有几百的人不跳，从最常用的词出", back && !back.probe && rk(back.w) <= 500 && y && !y.probe && Math.floor(weak.est * A.GO.skip / CELL) === 0 && cellOf(y.w) === 0, `${back ? back.w + " " + rk(back.w) : "没出"}；词汇量 ${Math.round(weak.est)} 的人出 ${y ? y.w + " " + rk(y.w) : "没出"}`); }
{ const first = sampleCells(3, l => (l < 5 ? 0 : 3), 61); const S = A.build(bank, first); const x = A.pick(S, { k: 8, bad: 0, probeAt: [] }, C.rng(6));
  ok("G23 做到后面一个没答对的都没有：换到更靠后的词（不认识的可能更大）", x && !x.probe && x.lv >= 5, `${x.lv + 1} 级`); }
{ const first = sampleCells(2, (l, w, r) => (r() < Math.max(0, 0.95 - l * 0.09) ? 0 : 3), 71); const S = A.build(bank, first); const r = C.rng(7); const hit = {}; for (let i = 0; i < 400; i++) { const x = A.pick(S, { k: 0, bad: 0, probeAt: [0] }, r); hit[x.lv] = (hit[x.lv] || 0) + 1; }
  const lvls = Object.keys(hit).map(Number);
  ok("G24 边界题：按「没出过的词族数 × 认识率可能差多少」抽段、段里随机抽词，不只出在一处", lvls.length >= 8, JSON.stringify(hit)); }
{ const noCut = { ...A.GO, probeUntil: 0 }; // 这一项查位置和「减到 1 道」的开关，把「只在最初 200 道题出」关掉
  const wide = A.build(bank, sampleCells(1, l => (l < 5 ? 0 : 3), 81), { prm: noCut }), narrowF = new Map(bank.list.filter((it, i) => i % 2 === 0).map(it => [it.w, lv(it.w) < 5 ? 0 : 3])), narrow = A.build(bank, narrowF, { prm: noCut }), one = A.build(bank, narrowF, { prm: { ...noCut, one: 500 } });
  const a = A.startGroup(wide, C.rng(1)), b = A.startGroup(narrow, C.rng(1)), c = A.startGroup(one, C.rng(1));
  ok("G25 边界题一组 2 道，位置在 0～9、不重复；「范围收窄后减到 1 道」这个开关现在没开，打开后才减", a.length === 2 && b.length === 2 && c.length === 1 && A.estimate(narrow).hw <= 500 && [...a, ...b, ...c].every(i => i >= 0 && i < 10) && new Set(a).size === 2, `${A.estimate(wide).hw} / ${A.estimate(narrow).hw}`); }
{ // 边界题只在最初 200 道题里出（创始人 2026-12-18，GO.probeUntil）：题数 = 已有的第一次作答数；这一组第 j 个新词是第「已有 + j + 1」道
  // 这一项查的是把「摸底那一段全部测词汇量」关掉（probeFill: false）时的出法 = 2026-12-18 04:42 那一版：最初 200 道题里一组 2 道边界题。现在用的规则在 G33
  const oldP = { ...A.GO, probeFill: false };
  const base = [...sampleCells(3, l => (l < 5 ? 0 : 3), 91)], at = n => A.build(bank, new Map(base.slice(0, n)), { prm: oldP });
  const many = (S, k = 0) => { const out = []; for (let sd = 1; sd <= 60; sd++) out.push(A.startGroup(S, C.rng(sd), k)); return out; };
  const p150 = many(at(150)), p190 = many(at(190)), p195 = many(at(195)), p199 = many(at(199)), p200 = many(at(200)), p260 = many(at(260)), mid = many(at(195), 3), late = many(at(203), 5);
  const two = xs => xs.every(a => a.length === 2 && a[0] < a[1]), below = (xs, n) => xs.every(a => a.every(i => i >= 0 && i < n)), reach = (xs, i) => xs.some(a => a.includes(i));
  const S260 = at(260), x = A.pick(S260, { k: 0, bad: 0, probeAt: A.startGroup(S260, C.rng(1)) }, C.rng(2));
  const off = many(A.build(bank, new Map(base.slice(0, 260)), { prm: { ...oldP, probeUntil: 0 } }));
  // 位置是以前定的（一组做到一半才换上这条规则）：出题时再把一道关，排到第 200 道以后的位置出学习词
  const stale = A.pick(S260, { k: 0, bad: 0, probeAt: [0, 5] }, C.rng(3)), S193 = at(195), in1 = A.pick(S193, { k: 2, bad: 0, probeAt: [2, 9] }, C.rng(3)), S202 = at(202), out1 = A.pick(S202, { k: 7, bad: 0, probeAt: [2, 7] }, C.rng(3)), offP = A.pick(A.build(bank, new Map(base.slice(0, 260)), { prm: { ...oldP, probeUntil: 0 } }), { k: 0, bad: 0, probeAt: [0, 5] }, C.rng(3));
  const learn150 = A.pick(at(150), { k: 3, bad: 0, probeAt: [2, 7] }, C.rng(3)); // 关掉时：不到 200 道、不在定好的位置上 → 学习词
  ok("G30 「全部测词汇量」关掉时（probeFill: false）照原来的出法：已有 150、190 道时一组 2 道、位置 0～9；195 道时 2 道都在前 5 个位置；199 道时只剩 1 道、在第 1 个；200 道起一道都不出，学习词瞄准的「不认识的可能」是 0.4；摸底在一组中间做完（这一组已答 k 个）时位置照整道题数算；以前定的位置排到第 200 道以后的，出题时改出学习词；开关写 0 = 不限",
    A.GO.probeUntil === 200 && two(p150) && below(p150, 10) && reach(p150, 9) && two(p190) && below(p190, 10) && reach(p190, 9) && two(p195) && below(p195, 5) && reach(p195, 4) && p199.every(a => a.length === 1 && a[0] === 0) && p200.every(a => !a.length) && p260.every(a => !a.length)
    && two(mid) && below(mid, 8) && reach(mid, 7) && two(late) && below(late, 2) && x && !x.probe && x.t === 0.4 && two(off) && reach(off, 9)
    && stale && !stale.probe && stale.t === 0.4 && in1 && in1.probe === 1 && out1 && !out1.probe && offP && offP.probe === 1 && learn150 && !learn150.probe, `195 道：${JSON.stringify(p195.slice(0, 4))}，199 道：${JSON.stringify(p199[0])}，260 道后学习词瞄准 ${x?.t}`); }
{ // 摸底那一段全部用来测词汇量（创始人 2026-12-18 卡片选「全部用来测词汇量」，GO.probeFill）：最初 200 道题以内的位置全是边界题，过了才出学习词
  const base = [...sampleCells(3, l => (l < 5 ? 0 : 3), 91)], at = n => A.build(bank, new Map(base.slice(0, n)));
  const noRnd = () => { throw new Error("定位置不该用随机数"); }, seq = n => Array.from({ length: n }, (_, i) => i), eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const sg = (n, k = 0) => A.startGroup(at(n), noRnd, k);
  // 位置：已有 150、190 道 → 10 个全是；195 道 → 头 5 个；199 道 → 头 1 个；200 道起没有；摸底在一组中间做完（这一组已答 k 个）时照整道题数算
  const posOk = eq(sg(0), seq(10)) && eq(sg(150), seq(10)) && eq(sg(190), seq(10)) && eq(sg(195), seq(5)) && eq(sg(199), [0]) && eq(sg(200), []) && eq(sg(260), []) && eq(sg(195, 3), seq(8)) && eq(sg(203, 5), seq(2)) && eq(sg(207, 7), []);
  // 出题：还在最初 200 道以内的位置一定是边界题，不看传进来的位置（做到一半才换上这条规则时，原来定的是 2 个位置），也不看这一组已经错了几个
  const S150 = at(150); let allP = true, nP = 0;
  for (const k of [0, 3, 6, 9]) for (const bad of [0, 5, 9]) for (const probeAt of [[], [2, 7], seq(10)]) { const x = A.pick(S150, { k, bad, probeAt }, C.rng(1 + k * 7 + bad)); nP++; if (!x || x.probe !== 1) allP = false; }
  // 跨过第 200 道的那一组（已有 195 道）：头 5 个是边界题，后 5 个是学习词
  const first = new Map(base.slice(0, 195)), r = C.rng(8), g = { k: 0, bad: 0, probeAt: A.startGroup(at(195), noRnd) }, flags = [];
  for (let k = 0; k < 10; k++) { g.k = k; const x = A.pick(A.build(bank, first), g, r); flags.push(x.probe ? 1 : 0); const o = lv(x.w) < 5 ? 0 : 3; first.set(x.w, o); if (o) g.bad++; }
  // 这一组后面的学习词照整组「没答对的 3～5 个」来调：前面的边界题已经错了 5 个 → 出基本都认识的词；一个都没错 → 出难一些的
  const S200 = at(200), easy = A.pick(S200, { k: 5, bad: 5, probeAt: [] }, C.rng(4)), hard = A.pick(S200, { k: 5, bad: 0, probeAt: [] }, C.rng(4));
  // 过了 200 道：以前定的位置不算数，10 个全是学习词，瞄准的「不认识的可能」是 0.4
  const S260 = at(260), after = [[0, 0], [5, 2], [9, 4]].map(([k, bad]) => A.pick(S260, { k, bad, probeAt: [0, 5, 9] }, C.rng(3)));
  // 「只在最初 200 道题出」写 0（不限）时这个开关不起作用：照一组 2 道
  const noCut = A.startGroup(A.build(bank, new Map(base.slice(0, 150)), { prm: { ...A.GO, probeUntil: 0 } }), C.rng(1));
  ok("G33 摸底那一段全部用来测词汇量：最初 200 道题以内的位置全是边界题（已有 150、190 道时 10 个，195 道时头 5 个，199 道时头 1 个，摸底在一组中间做完时照整道题数算），不看原来定的位置，也不看这一组已经错了几个；跨过第 200 道的那一组后面出学习词，照整组 3～5 个没答对来调；200 道起一道边界题都不出",
    A.GO.probeFill === true && A.GO.probeUntil === 200 && posOk && allP && nP === 36 && flags.join("") === "1111100000"
    && easy && !easy.probe && easy.t === A.GO.tMin && hard && !hard.probe && hard.t >= 0.6 && hard.t <= A.GO.tMax
    && after.every(x => x && !x.probe && x.t === 0.4) && noCut.length === 2,
    `位置 ${posOk}，${nP} 次出题全是边界题 ${allP}，跨 200 道的一组 ${flags.join("")}，后面的学习词瞄准 ${easy?.t} / ${hard?.t}，过了 200 道 ${after.map(x => x?.t).join()}`); }
{ // 从一道题都没答过开始连做 26 组：前 200 道全是边界题，第 201 道起全是学习词
  const know = w => Math.max(0.02, 1 / (1 + Math.exp((rk(w) - 5200) / 900))); const { items, bads } = play(new Map(), 26, (w, r) => (r() < know(w) ? 0 : 3), 95);
  const pr = items.map((x, i) => (x.probe ? i : -1)).filter(i => i >= 0), tail = bads.slice(20), mTail = tail.reduce((t, b) => t + b, 0) / tail.length;
  ok("G31 从头开始连做 26 组：前 200 道（前 20 组）全是边界题，第 21 组起一道都没有，全是学习词，没答对的平均回到 3～5 个", items.length === 260 && pr.length === 200 && pr.every((i, j) => i === j) && items.slice(200).every(x => !x.probe && x.t > 0) && new Set(items.map(x => x.w)).size === 260 && mTail >= 3 && mTail <= 5, `边界题 ${pr.length} 道，最后一道是第 ${pr.at(-1) + 1} 道题；各组没答对 ${bads.join("")}，后 6 组平均 ${mTail.toFixed(2)}`); }
{ // 边界题不加限制（创始人 2026-12-18 卡片选第二项，GO.farShare = 0）。开关还留着：写 0.2 时，认识不到四分之一的地方（GO.far）边界题合起来最多占两成。5,000 名以前全对，5,001～9,000 名四成对，9,001～11,000 名全不认识，再往后没出过题
  const first = new Map([...sampleCells(3, (l, w, r) => (l < 5 ? 0 : l < 9 ? (r() < 0.4 ? 0 : 3) : 3), 91)].filter(([w]) => lv(w) < 11));
  const share = (S, n = 1500) => { const r = C.rng(5); let far = 0; for (let i = 0; i < n; i++) { const x = A.pick(S, { k: 0, bad: 0, probeAt: [0] }, r); if (x.probe && rate(S, rk(x.w), x.cl) < A.GO.far) far++; } return far / n; };
  const now = share(A.build(bank, first)), lim = share(A.build(bank, first, { prm: { ...A.GO, farShare: 0.2 } }));
  const onlyFar = A.build(bank, first, { can: it => !it.leak && lv(it.w) >= 12 }), x = A.pick(onlyFar, { k: 0, bad: 0, probeAt: [0] }, C.rng(6));
  ok("G27 边界题不加限制（farShare 是 0）：认识不到四分之一的地方照分量抽，占三成以上；开关写 0.2 时压到两成左右（不是不出）；别处都没词可出时照样出", A.GO.far === 0.25 && A.GO.farShare === 0 && now > 0.3 && lim > 0.15 && lim < 0.25 && x && x.probe === 1 && lv(x.w) >= 12, `现在（不限）${now.toFixed(2)}，限到两成时 ${lim.toFixed(2)}`); }

// ---- 第一次作答表 ----
{ const recs = [{ completedAt: 200, obs: "b\t1\t2\nc\t0\t3", pre: "a\t0\t1" }, { completedAt: 100, obs: "a\t3\t1\nb\t0\t2\t释义\t\t123" }]; const m = A.firstAnswers(recs, [["c", 3, 1], ["d", 2, 1, 0], ["d", 0, 1]]);
  ok("G26 第一次作答表：同一个词只留最早的一次（记录按做完的时间排，单词go 自己记的排后面）", m.size === 4 && m.get("a") === 3 && m.get("b") === 0 && m.get("c") === 0 && m.get("d") === 2, JSON.stringify([...m])); }

// ---- 学习词的名次上限（单词挑战「一年万词」只学前 10,000 名；单词go 刷题线程 2026-12-18 要的开关，不传就和原来一样） ----
{ // 做 n 组，g 里带 extra（maxRank 等）；at = 指定边界题位置（不给就用 startGroup 的）
  const run = (first, n, ans, seed, extra, opt = {}, at = null) => { const r = C.rng(seed), items = []; first = new Map(first);
    for (let gi = 0; gi < n; gi++) { let S = A.build(bank, first, opt); const g = { k: 0, bad: 0, probeAt: at || A.startGroup(S, r), ...extra };
      for (let k = 0; k < A.GO.group; k++) { g.k = k; const x = A.pick(S, g, r); if (!x) { items.push(null); break; } const o = ans(x.w, r); items.push({ ...x, o, r: rk(x.w) }); first.set(x.w, o); if (o !== 0 && o !== 4) g.bad++; S = A.build(bank, first, opt); } }
    return items; };
  const same = (a, b) => a.length === b.length && a.every((x, i) => (x === null ? b[i] === null : b[i] && x.w === b[i].w && x.probe === b[i].probe && x.t === b[i].t));
  // 1) 不传、null、0：出的词一个不差（三种开头：过了 200 道的、不到 200 道全是边界题的、做着做着过了 200 道又分两类的）
  const midF = (l, w, r) => (r() < Math.max(0.02, 1 - l / 8) ? 0 : 3);
  const strong = sampleCells(3, l => (l < 14 ? 0 : 3)), mid = sampleCells(1, midF, 7), mid2 = sampleCells(2, midF, 7), mid3 = sampleCells(3, midF, 7);
  const ansS = w => (rk(w) <= 14000 ? 0 : 3), ansM = (w, r) => (r() < Math.max(0.02, 1 - lv(w) / 8) ? 0 : 3);
  let idem = true, nId = 0;
  for (const [first, ans, opt] of [[strong, ansS, {}], [mid, ansM, {}], [mid2, ansM, { cls }]]) for (const seed of [3, 11]) { const base = run(first, 6, ans, seed, {}, opt); nId += base.length; for (const ex of [{ maxRank: null }, { maxRank: 0 }, { maxRank: undefined }]) if (!same(base, run(first, 6, ans, seed, ex, opt))) idem = false; }
  // 2) 前 14,000 名都认识的人（已有 300 道，不出边界题）：不限时会出到 10,000 名以后；限 10,000 / 9,900 时学习词全在上限以内，照样一组 10 个
  const free = run(strong, 6, ansS, 5, {}), c10 = run(strong, 6, ansS, 5, { maxRank: 10000 }), c99 = run(strong, 6, ansS, 5, { maxRank: 9900 });
  const beyond = free.filter(x => x && x.r > 10000).length;
  const in10 = c10.length === 60 && c10.every(x => x && !x.probe && x.r <= 10000), in99 = c99.length === 60 && c99.every(x => x && !x.probe && x.r <= 9900);
  // 3) 边界题不受限：不到 200 道（10 个全是边界题）、上限 2,000 → 照样抽到 2,000 名以后的词；同样答法、过了 200 道的开头，学习词在 2,000 名以内
  const pr = run(mid, 3, () => 0, 9, { maxRank: 2000 }), ln = run(mid3, 3, () => 0, 9, { maxRank: 2000 });
  const prOk = mid.size < 170 && pr.length === 30 && pr.every(x => x && x.probe === 1) && pr.some(x => x.r > 2000), lnOk = mid3.size >= 200 && ln.length === 30 && ln.every(x => x && !x.probe && x.r <= 2000);
  // 4) 上限以内没有词可出：返回 null，不往上限以外找；不限时有词
  const far = { can: it => !it.leak && it.r > 3000 }, S4 = A.build(bank, strong, far), g4 = { k: 0, bad: 0, probeAt: [] };
  const none = A.pick(S4, { ...g4, maxRank: 3000 }, C.rng(1)) === null, some = A.pick(S4, g4, C.rng(1)), edge = A.pick(S4, { ...g4, maxRank: 3001 }, C.rng(1));
  ok("G32 学习词的名次上限 maxRank：不传 / null / 0 时出的词和原来一个不差；限 10,000、9,900 时学习词全在上限以内（不限时会出到 10,000 名以后）；边界题不受限；上限以内没词可出返回 null",
    idem && nId >= 300 && beyond > 0 && in10 && in99 && prOk && lnOk && none && !!some && rk(some.w) > 3000 && !!edge && rk(edge.w) === 3001,
    `对比 ${nId} 题 一样 ${idem}；不限时 10,000 名以后 ${beyond} 个；限 10,000 最靠后 ${Math.max(...c10.filter(Boolean).map(x => x.r))}，限 9,900 最靠后 ${Math.max(...c99.filter(Boolean).map(x => x.r))}；边界题 2,000 名以后 ${pr.filter(x => x && x.r > 2000).length}/30，学习词最靠后 ${Math.max(...ln.filter(Boolean).map(x => x.r))}；没词 ${none}，不限 ${some && rk(some.w)}，限 3,001 → ${edge && rk(edge.w)}`); }

// ---- 范围算进「选错倒扣三分之一分」带来的晃动（创始人 2026-12-18 卡片选「放宽约四分之一」；GO.guessVar） ----
{ const oldP = { ...A.GO, guessVar: false };
  // 1) 能手算的例子：1,000 个词的小题库，只答过 10 道（对 6、选错 3、不认识 1）。认识率 (6 − 3 ÷ 3) ÷ 10 = 50%，词汇量 5 + 990 × 50% = 500，新旧一样；
  //    原来的范围当成「10 道里认识 5 道」：上下 247；现在按实际得分（6 个 1、3 个 −1/3、1 个 0）的分散程度：上下 300
  const mini = E.makeBank(Array.from({ length: 1000 }, (_, i) => ({ w: "w" + (i + 1), r: i + 1, leak: 0 })), [1000]);
  const ten = new Map(Array.from({ length: 10 }, (_, i) => ["w" + (i + 1), i < 6 ? 0 : i < 9 ? 1 : 3]));
  const eN = A.estimate(A.build(mini, ten)), eO = A.estimate(A.build(mini, ten, { prm: oldP }));
  const hand = eN.est === 500 && eO.est === 500 && eO.hw === 247 && eO.lo === 253 && eO.hi === 747 && eN.hw === 300 && eN.lo === 200 && eN.hi === 800;
  // 2) 没有选错的题（只有答对和不认识）：范围和原来一样
  const noBad = new Map(Array.from({ length: 10 }, (_, i) => ["w" + (i + 1), i < 5 ? 0 : 3]));
  const nN = A.estimate(A.build(mini, noBad)), nO = A.estimate(A.build(mini, noBad, { prm: oldP }));
  const sameNoBad = nN.est === nO.est && nN.hw === nO.hw && nN.lo === nO.lo && nN.hi === nO.hi;
  // 3) 真题库、带选错的作答（不认识的词四成选错），分不分两类都看：词汇量、每格的认识率和答对率、每段的边界一个不差；范围只宽不窄
  const guessF = (l, w, r) => { const pk = Math.max(0.02, 1 - l / 8), u = r(); return u < pk ? 0 : u < pk + (1 - pk) * 0.4 ? 1 : 3; };
  let keep = true, wider = true; const info = [];
  for (const [k, seed, opt] of [[1, 7, {}], [2, 7, { cls }], [3, 9, { cls }]]) { const first = sampleCells(k, guessF, seed), Sn = A.build(bank, first, opt), So = A.build(bank, first, { ...opt, prm: oldP }), rn = A.estimate(Sn), ro = A.estimate(So);
    if (rn.est !== ro.est || Sn.cells.some((x, i) => x.p !== So.cells[i].p || x.q !== So.cells[i].q) || rn.blocks.length !== ro.blocks.length || rn.blocks.some((b, i) => b.a !== ro.blocks[i].a || b.b !== ro.blocks[i].b || b.p !== ro.blocks[i].p || b.sd < ro.blocks[i].sd - 1e-9)) keep = false;
    if (!(rn.hw > ro.hw && rn.hw < ro.hw * 1.6)) wider = false; info.push(`${first.size} 道：上下 ${ro.hw} → ${rn.hw}`); }
  // 4) 出题不变：同样的开头、同样的随机数，开着和关着出的词（学习词、边界题）一个不差（不到 200 道全是边界题的、过了 200 道的都看）
  const ansG = (w, r) => guessF(lv(w), w, r); let pickSame = true, nCmp = 0, nProbe = 0;
  for (const [k, seed, opt] of [[1, 7, { cls }], [3, 9, { cls }], [3, 9, {}]]) { const first = sampleCells(k, guessF, seed), a = play(first, 4, ansG, 21, opt).items, b = play(first, 4, ansG, 21, { ...opt, prm: oldP }).items; nCmp += a.length; nProbe += a.filter(x => x.probe).length;
    if (a.length !== b.length || a.some((x, i) => x.w !== b[i].w || x.probe !== b[i].probe)) pickSame = false; }
  ok("G34 范围算进选错倒扣的晃动（guessVar）：手算的例子 500 上下 247 → 上下 300；没有选错的题时范围不变；真题库上词汇量、认识率、分段一个不差，范围只宽不窄；出的题一个不差",
    hand && sameNoBad && keep && wider && pickSame && nCmp >= 100 && nProbe >= 30 && nProbe <= nCmp - 30,
    `手算 ${eO.est}±${eO.hw} → ${eN.est}±${eN.hw}；没选错 ${nO.hw} → ${nN.hw}；${info.join("，")}；对比出题 ${nCmp} 道（边界题 ${nProbe}）一样 ${pickSame}`); }

// ---- 不计词汇量的词（创始人 2026-12-19 定；题库项 nv = 1，现在是 topside 这类一看就懂的合成词）：摸底不出；算认识率和词汇量不用它们的作答；过了摸底，学习词照常出 ----
{ const NV = bank.list.filter(it => it.nv), nvW = new Set(NV.map(it => it.w));
  // 1) 能手算的例子（G34 那个 1,000 词的小题库）：w1～w10 对 6、选错 3、不认识 1 → 500 上下 300。w11、w12 是不计词汇量的词，都答对了：
  //    不带标记时算进去 =（8 − 1）÷ 12，词汇量 7 + 988 × 7/12 = 583；带标记时这两道不算，还是 10 道、50%、500 上下 300，w11、w12 留在没出过题的 990 个里，也不会再出
  const mk = nv => E.makeBank(Array.from({ length: 1000 }, (_, i) => ({ w: "w" + (i + 1), r: i + 1, leak: 0, nv: nv && (i === 10 || i === 11) ? 1 : 0 })), [1000]);
  const twelve = o => new Map(Array.from({ length: 12 }, (_, i) => ["w" + (i + 1), i < 6 ? 0 : i < 9 ? 1 : i < 10 ? 3 : o])), ten = new Map([...twelve(0)].slice(0, 10));
  const Sn = A.build(mk(1), twelve(0)), eN = A.estimate(Sn), eP = A.estimate(A.build(mk(0), twelve(0))), S10 = A.build(mk(1), ten), e10 = A.estimate(S10);
  const hand = eN.est === 500 && eN.hw === 300 && e10.est === 500 && e10.hw === 300 && eP.est === 583 && Sn.at(0, 0).n === 10 && eN.segs[0].n === 10 && Sn.first.size === 12
    && !Sn.at(0, 0).open.includes("w11") && S10.at(0, 0).open.includes("w11") && !S10.at(0, 0).po.includes("w11") && S10.at(0, 0).po.includes("w13") && S10.at(0, 0).open.length === 240 && S10.at(0, 0).po.length === 238;
  // 后来在 App 里学会了（复习间隔到 7 天）：不计词汇量的词不看第一次作答，当成没出过题的词，每个把按认识率算的那部分补成 1（2 个 × 0.5 = 加 1，不算进「原来不会、后来学会」的个数）；
  // 不带标记时照原来：第一次没答对的每个加 1（12 道对 6、选错 3 → 5 ÷ 12，417；学会 2 个 → 419）
  const kn = new Set(["w11", "w12"]), kN = A.estimate(A.build(mk(1), twelve(3)), { known: kn }), kP = A.estimate(A.build(mk(0), twelve(3)), { known: kn }), kP0 = A.estimate(A.build(mk(0), twelve(3)));
  const known = kN.est === 501 && kN.learned === 0 && kP0.est === 417 && kP.est === 419 && kP.learned === 2;
  // 2) 真题库：同一批作答，再加上「带标记的词全答对」或「全不认识」，词汇量、范围、每格的认识率 / 答对率 / 题数、每段、每级的题数一个不差；去掉标记时会差（这一项不是空查）
  const guessF = (l, w, r) => { const pk = Math.max(0.02, 1 - l / 8), u = r(); return u < pk ? 0 : u < pk + (1 - pk) * 0.4 ? 1 : 3; };
  const plain = E.makeBank(bank.list.map(x => ({ ...x, nv: 0 })), F.levelN);
  const sameS = (a, b) => { const ra = A.estimate(a), rb = A.estimate(b); return ra.est === rb.est && ra.hw === rb.hw && ra.lo === rb.lo && ra.hi === rb.hi && a.cells.every((x, i) => x.p === b.cells[i].p && x.q === b.cells[i].q && x.n === b.cells[i].n && x.U === b.cells[i].U && x.N === b.cells[i].N)
    && ra.blocks.length === rb.blocks.length && ra.blocks.every((x, i) => x.a === rb.blocks[i].a && x.b === rb.blocks[i].b && x.p === rb.blocks[i].p && x.n === rb.blocks[i].n && x.sd === rb.blocks[i].sd) && ra.segs.every((x, i) => x.n === rb.segs[i].n && x.p === rb.segs[i].p); };
  let ign = true, teeth = true, sizes = true; const info = [];
  for (const [k, seed, opt] of [[1, 7, {}], [2, 7, { cls }], [3, 9, { cls }]]) { const base = new Map([...sampleCells(k, guessF, seed)].filter(([w]) => !nvW.has(w))), add = o => new Map([...base, ...NV.map(it => [it.w, o])]);
    const S0 = A.build(bank, base, opt), S1 = A.build(bank, add(0), opt), S3 = A.build(bank, add(3), opt);
    if (!sameS(S0, S1) || !sameS(S0, S3)) ign = false;
    if (S1.first.size !== base.size + NV.length || NV.some(it => S1.cells.some(x => x.open.includes(it.w))) || !NV.filter(it => !it.leak).every(it => S0.cells.some(x => x.open.includes(it.w))) || NV.some(it => S0.cells.some(x => x.po.includes(it.w)))) sizes = false;
    const p0 = A.estimate(A.build(plain, base, opt)).est, p1 = A.estimate(A.build(plain, add(0), opt)).est, p3 = A.estimate(A.build(plain, add(3), opt)).est;
    if (!(p1 > p0 && p3 < p0) || p0 !== A.estimate(S0).est) teeth = false; info.push(`${base.size} 道：${A.estimate(S0).est}（去掉标记时全对 ${p1}、全不认识 ${p3}）`); }
  // 3) 出题。为了查得狠，另做一个题库：名次是单数的词全带标记（一半的词）。从一道题没答过做 30 组：
  //    前 200 道（摸底，全是边界题）一个带标记的都没有；第 201 道起的学习词里有带标记的（照常出）；带标记的词答了以后，词汇量和只留不带标记的作答算出来的一个不差
  const half = E.makeBank(bank.list.map(x => ({ ...x, nv: x.r % 2 ? 1 : 0 })), F.levelN), isNv = (bk, w) => !!bk.by.get(w).nv;
  const playOn = (bk, n, ans, seed, opt = {}, first = new Map()) => { const r = C.rng(seed), items = []; first = new Map(first);
    for (let gi = 0; gi < n; gi++) { let S = A.build(bk, first, opt); const g = { k: 0, bad: 0, probeAt: A.startGroup(S, r) };
      for (let k = 0; k < A.GO.group; k++) { g.k = k; const x = A.pick(S, g, r); if (!x) break; const o = ans(x.w, r); items.push({ ...x, o }); first.set(x.w, o); if (o !== 0 && o !== 4) g.bad++; S = A.build(bk, first, opt); } }
    return { items, first }; };
  const know = w => Math.max(0.02, 1 / (1 + Math.exp((rk(w) - 5200) / 900))), ansK = (w, r) => { const u = r(); return u < know(w) ? 0 : u < know(w) + 0.15 ? 1 : 3; };
  let placeOk = true, learnNv = 0, nPlace = 0, nLearn = 0, estSame = true;
  for (const [seed, opt] of [[95, {}], [96, { cls }]]) { const { items, first } = playOn(half, 30, ansK, seed, opt);
    items.slice(0, 200).forEach(x => { nPlace++; if (x.probe !== 1 || isNv(half, x.w)) placeOk = false; });
    items.slice(200).forEach(x => { nLearn++; if (x.probe) placeOk = false; if (isNv(half, x.w)) learnNv++; });
    const counted = new Map([...first].filter(([w]) => !isNv(half, w))), a = A.estimate(A.build(half, first, opt)), b = A.estimate(A.build(half, counted, opt));
    if (a.est !== b.est || a.hw !== b.hw || items.length !== 300 || new Set(items.map(x => x.w)).size !== 300) estSame = false; }
  // 真题库（107 个带标记）从零做 20 组、换 6 个随机数种子：200 道边界题里一个带标记的都没有
  let realHit = 0, realN = 0; for (let seed = 1; seed <= 6; seed++) for (const x of playOn(bank, 20, ansK, 300 + seed, { cls }).items) { realN++; if (x.probe !== 1 || nvW.has(x.w)) realHit++; }
  // 4) 只剩带标记的词能出时：还在最初 200 道以内 → 不出题（返回 null），边界题、学习词都不拿它们顶；「全部测词汇量」关掉时一样；过了 200 道 → 当学习词照常出
  const onlyNv = { can: it => !it.leak && !!it.nv }, b150 = new Map([...sampleCells(3, l => (l < 5 ? 0 : 3), 91)].filter(([w]) => !nvW.has(w)).slice(0, 150)), b260 = new Map([...sampleCells(3, l => (l < 5 ? 0 : 3), 91)].filter(([w]) => !nvW.has(w)).slice(0, 260));
  const S150 = A.build(bank, b150, onlyNv), S150b = A.build(bank, b150, { ...onlyNv, prm: { ...A.GO, probeFill: false } }), S260 = A.build(bank, b260, onlyNv);
  const none = [0, 4, 9].every(k => A.pick(S150, { k, bad: 0, probeAt: [] }, C.rng(1 + k)) === null) && [[0, [0, 5]], [3, [0, 5]], [5, [0, 5]]].every(([k, at]) => A.pick(S150b, { k, bad: 0, probeAt: at }, C.rng(2 + k)) === null);
  const after = A.pick(S260, { k: 0, bad: 0, probeAt: [] }, C.rng(3));
  // 跨过第 200 道的那一组（这一组开始时已有 195 道，只剩带标记的词能出）：头 5 个位置（第 196～200 道）不出，第 6 个位置（第 201 道）起出带标记的学习词
  const upTo = n => A.build(bank, new Map([...b260].slice(0, n)), onlyNv), in5 = A.pick(upTo(199), { k: 4, bad: 0, probeAt: [] }, C.rng(4)), out5 = A.pick(upTo(200), { k: 5, bad: 0, probeAt: [] }, C.rng(4));
  // 5) 跨过第 200 道的那一组，后面的学习词瞄准多大的「不认识的可能」，要按前面边界题预计错几个来定；这个预计只按能当边界题的词算（带标记的不算）：
  //    一半带标记的题库上，和「带标记的词干脆都不能出」时瞄准的数一样（已有 200 道、这一组头 2 个是边界题、错了 1 个 → 瞄准的数 = 0.5 − 预计错的可能 ÷ 4，在 0.25～0.5 之间）
  const f200 = playOn(half, 20, ansK, 97, { cls }).first, gX = { k: 2, bad: 1, probeAt: [] };
  const tA = A.pick(A.build(half, f200, { cls }), gX, C.rng(5)), tB = A.pick(A.build(half, f200, { cls, can: it => !it.leak && !it.nv }), gX, C.rng(5));
  const aim = f200.size === 200 && tA && tB && !tA.probe && !tB.probe && tA.t === tB.t && tA.t > 0.25 && tA.t < 0.5;
  ok("G35 不计词汇量的词（nv）：手算的例子带标记的两道不算（500 上下 300，不带标记是 583）；学会以后按没出过题的词补；真题库上加不加这些词的作答，词汇量、范围、认识率、题数一个不差；最初 200 道（摸底）一个都不出，只剩它们能出时宁可不出；过了 200 道当学习词照常出、答了不改词汇量",
    NV.length >= 50 && hand && known && ign && teeth && sizes && placeOk && nPlace === 400 && nLearn === 200 && learnNv >= 30 && estSame && realN === 1200 && realHit === 0
    && none && after && after.probe === 0 && nvW.has(after.w) && in5 === null && out5 && out5.probe === 0 && nvW.has(out5.w) && aim,
    `带标记 ${NV.length} 个；手算 ${eN.est}±${eN.hw}（不带标记 ${eP.est}），学会 ${kN.est}/${kN.learned} 对 ${kP.est}/${kP.learned}；${info.join("，")}；一半带标记的题库：摸底 ${nPlace} 道 ${placeOk}，学习词 ${nLearn} 个里带标记 ${learnNv} 个，词汇量一样 ${estSame}；真题库 ${realN} 道边界题里带标记 ${realHit}；只剩带标记的词：${none} / ${after?.w} / ${in5} / ${out5?.w}；跨 200 道那一组学习词瞄准 ${tA?.t} 对 ${tB?.t}`); }

// ---- 每组题数可选 10 / 20 / 30（创始人 2026-12-19 定，Issue #153）：prmFor(n) 把一组里没答对的个数和边界题道数按 n ÷ 10 放大，别的不动 ----
{ const P20 = A.prmFor(20), P30 = A.prmFor(30), keys = Object.keys(A.GO), scaled = new Set(["group", "target", "lo", "hi", "probes"]);
  // 1) n 是 10、不传、0、负数、不是数：就是 GO 本身；20、30：只有这五项变，别的逐项一样
  const same10 = [10, undefined, null, 0, -5, NaN, "abc", "10"].every(n => A.prmFor(n) === A.GO);
  const vals = P20.group === 20 && P20.target === 8 && P20.lo === 6 && P20.hi === 10 && P20.probes === 4 && P30.group === 30 && P30.target === 12 && P30.lo === 9 && P30.hi === 15 && P30.probes === 6
    && [P20, P30].every(P => Object.keys(P).length === keys.length && keys.every(k => scaled.has(k) || P[k] === A.GO[k])) && A.prmFor("20").group === 20 && A.GO.group === 10 && A.GO.target === 4;
  // 2) 词汇量、范围、每格的认识率不随每组题数变
  const guessF = (l, w, r) => { const pk = Math.max(0.02, 1 - l / 8), u = r(); return u < pk ? 0 : u < pk + (1 - pk) * 0.4 ? 1 : 3; };
  const first = sampleCells(3, guessF, 9), S10 = A.build(bank, first, { cls }), e10 = A.estimate(S10); let estSame = first.size >= 200;
  for (const P of [P20, P30]) { const S = A.build(bank, first, { cls, prm: P }), e = A.estimate(S); if (e.est !== e10.est || e.lo !== e10.lo || e.hi !== e10.hi || S.cells.some((x, i) => x.p !== S10.cells[i].p || x.q !== S10.cells[i].q)) estSame = false; }
  // 3) 过了 200 道，一组 n 个全是学习词；按名次越靠后越不认识的答法做 12 组：没答对的个数平均落在目标里（10 题 3～5、20 题 6～10、30 题 9～15），多数组也在
  const know = w => Math.max(0.02, 1 / (1 + Math.exp((rk(w) - 5200) / 900))), ansK = (w, r) => (r() < know(w) ? 0 : 3);
  const playN = (n, groups, seed) => { const prm = A.prmFor(n), r = C.rng(seed), f = new Map(first), bads = []; let items = 0, probes = 0;
    for (let gi = 0; gi < groups; gi++) { let S = A.build(bank, f, { cls, prm }); const g = { k: 0, bad: 0, probeAt: A.startGroup(S, r) };
      for (let k = 0; k < n; k++) { g.k = k; const x = A.pick(S, g, r); if (!x) break; items++; if (x.probe) probes++; const o = ansK(x.w, r); f.set(x.w, o); if (o !== 0) g.bad++; S = A.build(bank, f, { cls, prm }); }
      bads.push(g.bad); }
    return { bads, items, probes, mean: bads.reduce((t, b) => t + b, 0) / bads.length, inBand: bads.filter(b => b >= prm.lo && b <= prm.hi).length }; };
  const r10 = playN(10, 12, 41), r20 = playN(20, 12, 42), r30 = playN(30, 12, 43);
  const sizes = r10.items === 120 && r20.items === 240 && r30.items === 360 && !r10.probes && !r20.probes && !r30.probes
    && r10.mean >= 3 && r10.mean <= 5 && r20.mean >= 6 && r20.mean <= 10 && r30.mean >= 9 && r30.mean <= 15 && r10.inBand >= 8 && r20.inBand >= 8 && r30.inBand >= 8;
  // 4) 「到上限就改出基本都认识的词」跟着放大：20 题一组，已经 10 个没答对 → 瞄准最低；9 个没答对、还剩 8 个位置 → 瞄准 (10 − 9) ÷ 8；10 题一组照旧是 5 个
  const S20 = A.build(bank, first, { cls, prm: P20 }), cap20 = A.pick(S20, { k: 12, bad: 10, probeAt: [] }, C.rng(1)), near20 = A.pick(S20, { k: 12, bad: 9, probeAt: [] }, C.rng(1)), cap10 = A.pick(S10, { k: 6, bad: 5, probeAt: [] }, C.rng(1)), mid20 = A.pick(S20, { k: 6, bad: 5, probeAt: [] }, C.rng(1));
  const capOk = cap20 && cap20.t === A.GO.tMin && near20 && near20.t === 0.125 && cap10 && cap10.t === A.GO.tMin && mid20 && mid20.t > A.GO.tMin;
  // 5) 边界题的道数跟着放大（现在边界题只在最初 200 道里出，那时一组固定 10 个，这一条只在把那两个开关关掉时用得上）：20 题 4 道、30 题 6 道，位置在这一组以内；
  //    开着「最初 200 道全部测词汇量」时，20 题一组、已有 195 道：头 5 个位置是边界题
  const off = n => ({ ...A.prmFor(n), probeFill: false, probeUntil: 0 }), pos = n => A.startGroup(A.build(bank, first, { cls, prm: off(n) }), C.rng(3));
  const b150 = new Map([...first].slice(0, 195)), fillPos = A.startGroup(A.build(bank, b150, { cls, prm: P20 }), () => { throw new Error("不该用随机数"); });
  const probesOk = pos(20).length === 4 && pos(20).every(i => i >= 0 && i < 20) && pos(30).length === 6 && pos(30).every(i => i >= 0 && i < 30) && pos(10).length === 2 && fillPos.join() === "0,1,2,3,4";
  ok("G36 每组题数 prmFor(n)：10 / 不传 / 不是正数就是原来的参数；20、30 题时只放大没答对的个数（8 个、6～10；12 个、9～15）和边界题道数（4、6），别的一样；词汇量和范围不随每组题数变；过了 200 道一组 n 个全是学习词、没答对的个数落在目标里；到上限改出熟词也跟着放大",
    same10 && vals && estSame && sizes && capOk && probesOk,
    `参数 ${same10}/${vals}；词汇量一样 ${estSame}；各 12 组没答对：10 题 ${r10.bads.join(",")}（平均 ${r10.mean.toFixed(1)}，在 3～5 的 ${r10.inBand} 组），20 题 ${r20.bads.join(",")}（平均 ${r20.mean.toFixed(1)}，在 6～10 的 ${r20.inBand} 组），30 题 ${r30.bads.join(",")}（平均 ${r30.mean.toFixed(1)}，在 9～15 的 ${r30.inBand} 组）；到上限 ${cap20?.t}/${near20?.t}/${cap10?.t}/${mid20?.t}；边界题位置 ${pos(20).join(".")} | ${pos(30).join(".")} | ${fillPos.join(".")}`); }

console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
if (fail) process.exit(1);

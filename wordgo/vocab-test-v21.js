// 单词go 词汇量测评 V2.1（#94）：每题释义四选一 +「不认识」「不确定」，不出假词、不自评。
// 纯逻辑，不读写存储、不碰界面；App（wordgo.js）和模拟器（tools/vocab-v21-sim.mjs）用的是同一份代码。
//
// 题库 bank：按词频排好的可测项 [{ w, r, pos, sense, sent, frame, read }]
//   英语：一项 = 一个 BNC/COCA 词族的词头（wordgo/data/en-families.json），r = 词族排名（(级别−1)×1000 + 级内位置），所以一段 = 一级
//   日语、韩语：一项 = 测评总体里的一个词，r = 在总体里的位置
// 一段 = SEG 个排名（1,000）。词汇量 = 各段「可测项数 × 段认识率」之和（英语 = 认识的词族数，不含不能出题的词族）。
//
// 观测：0 答对 / 1 答错 / 2 没选（「不确定」或「不认识」；「不确定」另记，按不认识算）
// 模型：每段认识率 p 用网格后验；认识 / 不认识时三种观测的概率 th.a / th.b 每人用 EM 估（弱先验）；
//   段的先验均值来自按作答拟合的 logistic 曲线（ln 排名），强度 K0；分配题目按「段大小 × 后验方差」贪心
// 可信度（T-31）：估计的「不认识时去猜」比例 ≥ LOW_GUESS，或 FAST_SEC 秒内作答的题 ≥ FAST_SHARE，算可信度低：不出结果，继续加题，
//   到题数上限仍低就要求重测
import { rng, shuffle, overlaps, terms } from "./core.js?v=1.06";

export const ALGORITHM = "v2.1";
export const SEG = 1000;
export const KINDS = {
  basic: { min: 30, cap: 60, label: "基础测试" },
  adv: { min: 100, cap: 150, label: "进阶测试" },
  book: { label: "词库测试" }, // 题数 = bookBudget(词库词数)，接在进阶测试后面（沿用进阶测试的作答）
};
export const bookBudget = n => Math.max(100, Math.min(300, Math.round(n * 0.04)));
// 词库里在题库范围内（能出题）的词数：词库测试题数按它算，范围外的词不测、不去除
export const bookCover = (book, itemOf) => book.reduce((t, w) => t + (itemOf(w) ? 1 : 0), 0);
export const OPT = { k0: 6, mcap: 0.9, mfloor: 0.02, lowGuess: 0.65, fastSec: 2.5, fastShare: 0.3, pickAll: 0.06, wrongMin: 0.12, wrongMax: 0.28 };
export const TIERS = { 保守: 0.9, 均衡: 0.75, 激进: 0.6 }; // 筛除档位：单位估计认识率 ≥ 这个值的词去掉
export const LEARN_TIERS = { 巩固: [0.6, 0.85], 适中: [0.25, 0.6], 挑战: [0, 0.25] }; // #75 学新词档位（p 区间）
export const LEARN_TOP = 0.85; // p ≥ 这个值的词排在最后

const NC = 3;
export const cat = o => (o >= 2 ? 2 : o);
const GRID = Array.from({ length: 101 }, (_, i) => Math.min(0.999, Math.max(0.001, i / 100)));
const LG = GRID.map(Math.log), LG1 = GRID.map(p => Math.log(1 - p));
const PK = [8.5, 0.5, 1], PU = [0.4, 1.1, 8.5]; // 认识 / 不认识时 [答对, 答错, 没选] 的弱先验（各 10 个伪计数）
const sig = x => 1 / (1 + Math.exp(-x));
const lgt = x => { x = Math.min(0.999, Math.max(0.001, x)); return Math.log(x / (1 - x)); };
const segOf = r => Math.floor((r - 1) / SEG);

// levelN（可选）：每段（每级）的可测词族总数，含题库范围外的。有它时 result 另给按级外推的估计 ext
export function makeBank(items, levelN = null) {
  const list = items.slice().sort((a, b) => a.r - b.r);
  const by = new Map(list.map(x => [x.w, x]));
  const nSeg = Math.max(segOf(list.at(-1).r) + 1, levelN?.length || 0);
  const segs = Array.from({ length: nSeg }, (_, i) => ({ i, a: i * SEG + 1, b: (i + 1) * SEG, ws: [] }));
  for (const x of list) segs[segOf(x.r)].ws.push(x.w);
  for (const s of segs) s.full = Math.max(s.ws.length, levelN?.[s.i] ?? s.ws.length);
  const mid = segs.map(s => s.ws.length ? Math.exp(s.ws.reduce((t, w) => t + Math.log(by.get(w).r), 0) / s.ws.length) : (s.a + s.b) / 2);
  return { list, by, segs, mid, total: list.length, totalFull: segs.reduce((t, s) => t + s.full, 0) };
}

function postW(m0, cnt, th, opt = OPT) {
  m0 = Math.min(opt.mcap, Math.max(opt.mfloor ?? 0.02, m0)); const a = opt.k0 * m0, b = opt.k0 * (1 - m0); // 上限封顶防止先验把段推过筛除门槛；下限放低，高级别没考到的段不被抬高
  const lw = new Float64Array(GRID.length); let mx = -Infinity;
  for (let i = 0; i < GRID.length; i++) { const p = GRID[i]; let s = (a - 1) * LG[i] + (b - 1) * LG1[i];
    for (let k = 0; k < NC; k++) if (cnt[k]) s += cnt[k] * Math.log(p * th.a[k] + (1 - p) * th.b[k]);
    lw[i] = s; if (s > mx) mx = s; }
  let t = 0; for (let i = 0; i < lw.length; i++) { lw[i] = Math.exp(lw[i] - mx); t += lw[i]; }
  for (let i = 0; i < lw.length; i++) lw[i] /= t; return lw;
}
function moments(w) { let m = 0; for (let i = 0; i < w.length; i++) m += w[i] * GRID[i]; let v = 0; for (let i = 0; i < w.length; i++) v += w[i] * (GRID[i] - m) ** 2; return { mean: m, var: v }; }
const th0 = () => ({ a: PK.map(x => x / 10), b: PU.map(x => x / 10) });
function emTheta(units, opt) {
  let th = th0();
  for (let it = 0; it < 4; it++) {
    const K = [...PK], U = [...PU];
    for (const u of units) { if (!u.cnt.some(Boolean)) continue; const w = postW(u.m0, u.cnt, th, opt);
      for (let k = 0; k < NC; k++) { if (!u.cnt[k]) continue; let rk = 0; for (let i = 0; i < w.length; i++) { const p = GRID[i], x = p * th.a[k]; rk += w[i] * x / (x + (1 - p) * th.b[k]); }
        K[k] += u.cnt[k] * rk; U[k] += u.cnt[k] * (1 - rk); } }
    const sk = K[0] + K[1] + K[2], su = U[0] + U[1] + U[2];
    th = { a: K.map(x => x / sk), b: U.map(x => x / su) };
  }
  return th;
}
const LOCS = Array.from({ length: 48 }, (_, i) => Math.log(150) + i * (Math.log(80000) - Math.log(150)) / 47), CS = [0.8, 1.2, 1.6, 2, 2.5, 3, 4, 5.5];
function fitCurve(bank, ans, th) {
  const xs = []; for (const [w, c] of ans) xs.push([Math.log(bank.by.get(w).r), th.a[c], th.b[c]]);
  let best = [Math.log(3000), 2], bl = -Infinity;
  for (const loc of LOCS) for (const sl of CS) { let ll = 0; for (const [x, lk, lu] of xs) { const p = 0.002 + 0.996 * sig(sl * (loc - x)); ll += Math.log(p * lk + (1 - p) * lu); } if (ll > bl) { bl = ll; best = [loc, sl]; } }
  return best;
}
export const curveAt = (cv, r) => 0.002 + 0.996 * sig(cv[1] * (cv[0] - Math.log(r)));

// 词库测试的单位：词库里能出题的词按（组，词频）排好，每 100 个词一个单位（分组时不跨组）；ws = 单位里不同的题库项（一项只归第一个出现它的单位）
export function bookChunks(book, itemOf, groupOf = null) {
  const g = groupOf || (() => 0);
  const words = book.filter(w => itemOf(w)).sort((x, y) => g(x) - g(y) || itemOf(x).r - itemOf(y).r);
  const out = []; const seen = new Set();
  for (let i = 0; i < words.length;) { let j = i; const gi = g(words[i]); while (j < words.length && j - i < 100 && g(words[j]) === gi) j++;
    const bws = words.slice(i, j), ws = []; for (const w of bws) { const it = itemOf(w); if (!seen.has(it.w)) { seen.add(it.w); ws.push(it.w); } }
    out.push({ bws, ws }); i = j; }
  return out;
}
// 项 → 单位下标（记录里不存，用的时候按当前词库重算）
export function bookUnits(book, itemOf, groupOf = null) { const m = new Map(); bookChunks(book, itemOf, groupOf).forEach((c, i) => c.ws.forEach(w => m.set(w, i))); return m; }

// ---------- 测验状态 ----------
// T = { kind, seed, ans: Map(词 → 类别), log: [[词, 结果 0..3, 秒]], n, unsure, fast, ... }；
// book：opts.book = 词库里的词（按顺序）→ 题库项的映射 opts.itemOf(词)；opts.prev = 进阶测试的 T（沿用作答）
// groupOf(词) → 组号（「按教育体系分段」开：先按考试级别分组再按词频，组内每 100 词一个单位）
export function newTest(bank, kind, { seed = 1, book = null, itemOf = null, prev = null, opt = OPT, groupOf = null } = {}) {
  const T = { kind, seed: seed >>> 0, opt, ans: new Map(), log: [], n: 0, unsure: 0, fast: 0, sec: 0, wrong: 0, nopick: 0, th: th0(), cv: null, since: 0, r: rng(seed >>> 0 || 1), used: 0 };
  T.segs = bank.segs.map(s => ({ ws: s.ws, wt: s.ws.length, m0: 0.5, cnt: new Array(NC).fill(0) }));
  if (prev) { for (const [w, c] of prev.ans) T.ans.set(w, c); T.log = prev.log.slice(); T.n = prev.n; T.unsure = prev.unsure; T.fast = prev.fast; T.sec = prev.sec; T.wrong = prev.wrong; T.nopick = prev.nopick; }
  for (const [w, c] of T.ans) T.segs[segOf(bank.by.get(w).r)].cnt[c]++;
  if (kind === "book") {
    // 单位 = 词库里按词频排好的每 100 个词；可测的是这些词的不同题库项（一项只归第一个出现它的单位）
    T.units = bookChunks(book, itemOf, groupOf).map(({ bws, ws }) => ({ ws, wt: bws.length, m0: 0.5, cnt: new Array(NC).fill(0), last: itemOf(bws.at(-1)).r }));
    T.grouped = !!groupOf;
    for (const u of T.units) { u.sc = new Map(); u.sw = new Map(); for (const w of u.ws) { const sI = segOf(bank.by.get(w).r); u.sw.set(sI, (u.sw.get(sI) || 0) + 1 / u.ws.length); if (!u.sc.has(sI)) u.sc.set(sI, new Array(NC).fill(0)); const c = T.ans.get(w); if (c != null) { u.cnt[c]++; u.sc.get(sI)[c]++; } } }
    T.budget = bookBudget(bookCover(book, itemOf)); T.firstPass = 0;
  }
  refit(bank, T);
  return T;
}
function refit(bank, T) {
  T.th = emTheta(T.segs, T.opt); T.cv = fitCurve(bank, T.ans, T.th);
  T.segs.forEach((u, i) => { u.m0 = curveAt(T.cv, bank.mid[i]); });
  T.th = emTheta(T.segs, T.opt);
  if (T.units) for (const u of T.units) { if (!u.ws.length) continue; let m = 0; for (const [sI, wt] of u.sw) { const own = u.sc.get(sI); m += wt * moments(postW(T.segs[sI].m0, T.segs[sI].cnt.map((x, k) => x - own[k]), T.th, T.opt)).mean; } u.m0 = m; }
  T.since = 0;
}
const units = T => T.units || T.segs;
export const guessRate = T => T.th.b[0] + T.th.b[1];
// 答错的题 ≥ wrongMax：诚实作答的人认识的词很少答错、不认识的多选「不认识」，答错这么多只能是在猜。
// 第三条：几乎从不选「不认识」「不确定」（< pickAll）却又答错不少（≥ wrongMin）= 不认识也在猜（认识的词多时 EM 估不准去猜比例，靠这条补）
export const isLow = T => { const n = Math.max(1, T.n); return guessRate(T) >= T.opt.lowGuess || T.fast / n >= T.opt.fastShare || (T.nopick / n < T.opt.pickAll && T.wrong / n >= T.opt.wrongMin) || T.wrong / n >= T.opt.wrongMax; };
const kindMin = T => (T.kind === "book" ? T.budget : KINDS[T.kind].min);
const kindCap = T => (T.kind === "book" ? T.budget : KINDS[T.kind].cap);
// 本次测验自己出的题数（词库测试不算沿用的进阶题）
export const ownItems = T => T.used;
// 状态：null = 继续出题；"ok" = 可以出结果；"retry" = 到上限仍可信度低，要重测
export function status(T) {
  if (T.used < kindMin(T)) return null;
  if (T.kind === "book") return isLow(T) ? "retry" : "ok";
  if (!isLow(T)) return "ok";
  return T.used >= kindCap(T) ? "retry" : null;
}
// 下一题：返回题库项（没有可出的题返回 null）
export function next(bank, T) {
  if (status(T)) return null;
  const U = units(T);
  if (T.kind === "book" && T.firstPass < U.length) { // 词库测试第一轮：每个单位先出 2 题
    while (T.firstPass < U.length) { const u = U[T.firstPass]; const left = u.ws.filter(w => !T.ans.has(w)); const done = u.ws.length - left.length;
      if (done >= 2 || !left.length || (u.fp || 0) >= 2) { T.firstPass++; continue; } u.fp = (u.fp || 0) + 1; return bank.by.get(left[Math.floor(T.r() * left.length)]); }
  }
  let best = -1, bs = -1;
  for (let i = 0; i < U.length; i++) { const u = U[i]; if (!u.ws.some(w => !T.ans.has(w))) continue; const sc = u.wt * moments(postW(u.m0, u.cnt, T.th, T.opt)).var; if (sc > bs) { bs = sc; best = i; } }
  if (best < 0) return null;
  const left = U[best].ws.filter(w => !T.ans.has(w));
  return bank.by.get(left[Math.floor(T.r() * left.length)]);
}
// 作答：o = 0 答对 / 1 答错 / 2 不确定 / 3 不认识；sec = 作答秒数
export function answer(bank, T, item, o, sec) {
  if (T.ans.has(item.w)) return false;
  const c = cat(o); T.ans.set(item.w, c); T.log.push([item.w, o, Math.round(sec * 10) / 10]);
  T.n++; T.used++; T.sec += sec; if (o === 2) T.unsure++; if (o === 1) T.wrong++; if (o >= 2) T.nopick++; if (sec < T.opt.fastSec) T.fast++;
  const sI = segOf(item.r); T.segs[sI].cnt[c]++;
  if (T.units) { for (const u of T.units) if (u.sc.has(sI) && u.ws.includes(item.w)) { u.cnt[c]++; u.sc.get(sI)[c]++; break; } }
  if (++T.since >= 10 || T.used === kindMin(T)) refit(bank, T); // 每 10 题重新拟合
  return true;
}

// ---------- 结果 ----------
export function result(bank, T) {
  refit(bank, T);
  const segs = T.segs.map((u, i) => { const m = moments(postW(u.m0, u.cnt, T.th, T.opt)); const s = bank.segs[i]; return { a: s.a, b: s.b, N: u.ws.length, n: u.cnt.reduce((x, y) => x + y, 0), p: +m.mean.toFixed(4), sd: +Math.sqrt(m.var).toFixed(4) }; });
  // 估计范围：各段的误差通过曲线先验互相关联，按完全相关算（保守，宁宽勿窄）
  let est = 0, v = 0, ex = 0, vx = 0; segs.forEach((s, i) => { est += s.N * s.p; v += s.N * s.sd; const F = bank.segs[i].full ?? s.N; ex += F * s.p; vx += F * s.sd; });
  const z = 1.645 * v;
  const out = { alg: ALGORITHM, kind: T.kind, est: Math.round(est), lo: Math.max(0, Math.round(est - z)), hi: Math.min(bank.total, Math.round(est + z)), total: bank.total,
    segs, th: { a: T.th.a.map(x => +x.toFixed(4)), b: T.th.b.map(x => +x.toFixed(4)) }, cv: T.cv.map(x => +x.toFixed(4)), guess: +guessRate(T).toFixed(3), fastShare: +(T.fast / Math.max(1, T.n)).toFixed(3),
    low: isLow(T), n: T.n, used: T.used, unsure: T.unsure, sec: Math.round(T.sec) };
  // 按级外推（教研 2026-12-16）：每级估计认识率 × 这一级可测词族总数（含题库范围外）。用哪个给用户看待开发种子定
  if (bank.totalFull && bank.totalFull !== bank.total) out.ext = { est: Math.round(ex), lo: Math.max(0, Math.round(ex - 1.645 * vx)), hi: Math.min(bank.totalFull, Math.round(ex + 1.645 * vx)), total: bank.totalFull };
  if (T.units) { // 每个单位：p 和它包含的题库项（scorer 按项查单位；按词频分的单位也记最后一项的排名）
    out.units = T.units.map(u => ({ last: u.last, N: u.wt, p: +moments(postW(u.m0, u.cnt, T.th, T.opt)).mean.toFixed(4) }));
    out.unitOfItem = {}; T.units.forEach((u, i) => { for (const w of u.ws) out.unitOfItem[w] = i; });
    // 空单位（项都被前面的单位占走）：用前一个非空单位的估计
    for (let i = 0; i < T.units.length; i++) if (!T.units[i].ws.length && i > 0) out.units[i].p = out.units[i - 1].p;
  }
  return out;
}

// ---------- 用结果给词打分（记录里只存结果，不存测验状态）----------
// rec = result(...) 再加 log（[[项, 结果, 秒]]）；itemOf(词) → 题库项（{w, r}）或 null
// 返回 { neg:Set(答错/不确定/不认识的项), unitP(词) → 单位估计认识率（筛除用）, wordP(词) → 这个词的 p（#75 选词用，按曲线在单位内微调）}
export function scorer(rec, itemOf) {
  const neg = new Set(), pos = new Set(); for (const [w, o] of rec.log || []) (o === 0 ? pos : neg).add(w);
  // 词库测试的记录：项在哪个单位就用哪个单位；词库测试没考到的项（不在词库里）退回按段。进阶/基础：按段
  const unitOf = it => { if (rec.units && rec.unitOfItem && it.w in rec.unitOfItem) { const i = rec.unitOfItem[it.w]; return { p: rec.units[i].p, i, kind: "u" }; }
    const s = rec.segs[segOf(it.r)]; return s && s.N ? { p: s.p, i: segOf(it.r), kind: "s" } : null; };
  const unitP0 = w => { const it = itemOf(w); if (!it) return null; const u = unitOf(it); return u ? u.p : null; };
  const wordP = w => {
    const it = itemOf(w); if (!it) return null; if (neg.has(it.w)) return 0; const u = unitOf(it); if (!u) return null;
    if (u.kind === "u") return u.p; // 100 词的单位已经很窄，不再调
    const mid = Math.sqrt(rec.segs[u.i].a * rec.segs[u.i].b);
    return sig(lgt(u.p) + lgt(curveAt(rec.cv, it.r)) - lgt(curveAt(rec.cv, mid)));
  };
  // 筛除用的估计：词库测试的单位（100 词，已经很窄）用单位估计；只有段（1000 个词族一级）时用按曲线调过的逐词估计，避免一级里常用、少用的词一样对待
  const unitP = w => { const it = itemOf(w); if (!it) return null; const u = unitOf(it); if (!u) return null; return u.kind === "u" ? u.p : wordP(w); };
  return { neg, pos, unitP, unitP0, wordP, isNeg: w => { const it = itemOf(w); return !!it && neg.has(it.w); } };
}
// 筛除：词库里单位估计认识率 ≥ 档位、且所在题库项没有答错/不确定/不认识的词（答过的负面词一律不筛）
export function removable(rec, words, itemOf, tier) {
  const S = scorer(rec, itemOf); const t = TIERS[tier] ?? tier; const out = [];
  for (const w of words) { if (S.isNeg(w)) continue; const p = S.unitP(w); if (p != null && p >= t) out.push(w); }
  return out;
}
// 估计筛掉的词里大约有多少其实不认识（∑(1 − 单位估计认识率)）
export function removeStats(rec, words, itemOf, tier) {
  const S = scorer(rec, itemOf); const ws = removable(rec, words, itemOf, tier); let miss = 0; for (const w of ws) miss += 1 - S.unitP(w);
  return { n: ws.length, unknown: Math.round(miss), left: words.length - ws.length };
}
// #75 学新词顺序：答错、「不认识」「不确定」的词最先；然后是所选档位里的词，再是其他档（离所选档近的先），p ≥ 0.85 的最后；
// 同一组里保持 words 原来的顺序（词频）。没有题库项的词放在 p ≥ 0.85 的前面。返回排好序的新数组
export function learnOrder(rec, words, itemOf, tier = "适中") {
  const S = scorer(rec, itemOf); const [lo, hi] = LEARN_TIERS[tier] || LEARN_TIERS.适中; const mid = (lo + hi) / 2;
  const key = w => { if (S.isNeg(w)) return 0; const p = S.wordP(w); if (p == null) return 3; if (p >= LEARN_TOP) return 4; if (p >= lo && p < hi) return 1; return 2 + Math.min(0.99, Math.abs(p - mid)); };
  return words.map((w, i) => [key(w), i, w]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
}

// ---------- 出题：四个选项（正确项 + 3 个干扰项）----------
// 干扰项（教研 2026-12-13）：同一句式（frame）、同词性、上下 3 级（段）以内的其他项的 sense；不够 6 个候选放宽到 5 级；再凑不齐用同词性、上下 5 级的
// 都要和正确项、彼此之间不重叠（core.overlaps：义项有包含关系算重叠），和正确项完全相同的不要
// field = "sense"（意思题）或 "read"（日语读音题）。返回 { opts:[4 个], right } 或 null（凑不齐）
export function options(bank, item, r, field = "sense") {
  const right = item[field]; if (!right) return null;
  const s0 = segOf(item.r); const ds = [];
  const ok = x => x.w !== item.w && x[field] && x[field] !== right && (field === "read" || x.pos === item.pos)
    && !(field === "sense" ? overlaps(right, x[field]) : false) && !ds.some(d => d === x[field] || (field === "sense" && overlaps(d, x[field])));
  const near = k => bank.list.filter(x => Math.abs(segOf(x.r) - s0) <= k);
  const same = k => near(k).filter(x => x.frame === item.frame && x.pos === item.pos && x.w !== item.w);
  const tries = field === "sense" && item.frame
    ? [same(3).length >= 6 ? same(3) : same(5), near(5)] // 教研 2026-12-13：同句式上下 3 级不够 6 个放宽到 5 级；虚词凑不出同句式的退回同词性上下 5 级
    : field === "read" ? [near(1).filter(x => Math.abs(x.read.length - right.length) <= 1), near(3)] : [near(3)];
  for (const pool of tries) { for (const x of shuffle(pool.slice(), r)) { if (ds.length >= 3) break; if (ok(x)) ds.push(x[field]); } if (ds.length >= 3) break; }
  if (ds.length < 3) return null;
  return { opts: shuffle([right, ...ds], r), right };
}
void terms;

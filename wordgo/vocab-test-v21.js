// 单词go 词汇量测评 V2.1（#94）：每题释义四选一 +「不认识」「不确定」，不出假词、不自评。
// 纯逻辑，不读写存储、不碰界面；App（wordgo.js）和模拟器（tools/vocab-v21-sim.mjs）用的是同一份代码。
//
// 题库 bank：按词频排好的可测项 [{ w, r, pos, sense, sent, frame, read }]
//   英语：一项 = 一个 BNC/COCA 词族的词头（wordgo/data/en-families.json），r = 词族排名（(级别−1)×1000 + 级内位置），所以一段 = 一级
//   日语、韩语：一项 = 测评总体里的一个词，r = 在总体里的位置
// 一段 = SEG 个排名（1,000）。词汇量 = 各段「这一级可测词族总数（含题库范围外）× 段认识率」之和（按级外推，见 result）。
//
// 观测：0 答对 / 1 答错 / 2 没选（「不确定」或「不认识」；「不确定」另记，按不认识算）
// 模型：每段认识率 p 用网格后验；认识 / 不认识时三种观测的概率 th.a / th.b 每人用 EM 估（弱先验）；
//   段的先验均值来自按作答拟合的 logistic 曲线（ln 排名），强度 K0；分配题目按「段大小 × 后验方差」贪心
// 可信度（T-31）：估计的「不认识时去猜」比例 ≥ LOW_GUESS，或 FAST_SEC 秒内作答的题 ≥ FAST_SHARE，算可信度低：不出结果，继续加题，
//   到题数上限仍低就要求重测
import { rng, shuffle, overlaps, terms } from "./core.js?v=0.02";
import { $t } from "./t.js";

export const ALGORITHM = "v2.1";
export const SEG = 1000;
export const KINDS = {
  // 基础测试题数自适应（创始人 2026-12-16）：第 first 题起每 step 题重新拟合一次；从 min 题起，这次估计和上次相差 ≤ opt.basicStop（相对）就停；
  // 开发种子上诚实作答中位数 30 题，最多 cap 题（含可信度低时加的题）。target = 进度条按它算
  // 2026-12-16 晚加：finishAt 题后可以提前交卷（界面「查看当前结果」，照百词斩）；自动结束照旧（min 题起估计稳定就停）
  // fresh（创始人 2026-12-17）：第一次测（30 天内没有基础或进阶结果、没有上次结果可接）时，最少 min 题、估计稳定就停、最多 cap 题；
  // 前 deepAt 题照常每级最多 perLv 题找边界，之后每级放宽到 deepLv 题，让题留在边界附近的几级来回加密（每级只许 4 题时，50 题以后多出的题只能跑到更高、完全不认识的级，结果不再变稳）
  // 不到 fresh.min 题时，只有作答一清二楚（有对有错的级不超过 clearLv 个：全点不认识、全对、边界很整齐）才照原来的规则 25 题起稳定就停，不用陪着做满 50 题
  // fresh.on（创始人 2026-12-17 05:00 定「最少 50 题，稳定就停」）= true；关掉时第一次测照原来的规则（25 题起稳定就停、最多 50 题、答题模型不变）
  // narrow（创始人 2026-12-17「范围最后至少要缩到 2,000 以内」）：做到最少题数后，显示的范围宽度 ≤ width 才停（取代「和 5 题前相差 ≤ basicStop」），最多仍是 fresh.cap 题；
  //   有上次结果的测试也用第一次测的出题规则（最多 fresh.cap 题、第 deepAt 题后每级放宽到 deepLv 题），最少仍是 min 题，进度条在算出范围前先按 narrow.target 题算
  //   up = 边界以上也回抽：回抽的那一题（每 confEvery 题 1 题），边界以下没有要抽的级时，去阶梯到过的最高级以上，逐级抽到每级 n 题，连续 zeros 级一题都不认识就不再往上（第 from 题起）。
  //     原来 1 万以上几乎不出题，曲线在高处怎么画都和作答对得上，范围的上限收不拢
  //   narrow.on 关掉 = 回到原来的停止规则和出题规则
  basic: { first: 10, step: 5, min: 25, target: 30, cap: 50, finishAt: 20, start: 3, perLv: 4, confEvery: 3, label: $t("KINDS.k0odp9"), fresh: { on: true, min: 50, target: 55, cap: 80, deepAt: 30, deepLv: 10, clearLv: 1 }, narrow: { on: true, width: 2000, target: 45, up: { from: 15, n: 3, zeros: 3 } } },
  adv: { min: 100, cap: 150, label: $t("KINDS.k0idg1") },
  book: { label: $t("KINDS.k1svkw") }, // 题数 = bookBudget(词库词数)，接在进阶测试后面（沿用进阶测试的作答）
};
export const bookBudget = n => Math.max(100, Math.min(300, Math.round(n * 0.04)));
// 只按能出题的词数算词库测试题量。筛除另用 removalLookup，不扩大题库。
export const bookCover = (book, itemOf) => book.reduce((t, w) => t + (itemOf(w) ? 1 : 0), 0);
// basic：只用在基础测试上的模型参数（2026-12-16 改老偏差，进阶、词库测试不变）：
//   mfloor 0.002（原 0.02 给 20 多个没测的高级别各保底 2%，合计凭空多出几百词）；mcap 0.97（跳过的低级别按「会」推算，不再压到 90%）；
//   guessFix 0.33（不认识时「选了」的题里约 1/3 蒙对，固定下来，蒙对的不算认识）；priorN 4（「不认识时怎么答」的先验放弱，会猜的人几题内就能看出来）；
//   fixA 1（认识时怎么答固定用先验，不跟着数据走：否则「一级里一半点不认识」会被当成「全认识但谨慎」）
//   pk [9.7, 0.2, 0.1]（创始人 2026-12-17「答错照实扣分」，第一次测和有上次结果的基础测试都用）：认识的词 97% 答对、2% 答错、1% 不选。
//     原来用通用的 85% / 5% / 10%，等于默认认识的词也有 15% 会答错或不选，答错和不认识几乎不扣分（一级 4 题只对 2 题也算成 97%），她的真实作答重放平均偏高一千多
//   two 1（2026-12-17）：曲线在边界以上可以比以下更陡（不许更缓）。原来两边只能一样陡：3,000～7,000 认识六到八成、8,000 以上很快掉到一两成的人，
//     曲线为了贴前半段只能选缓的，后半段跟着拖出长尾巴，等于假设 1 万以上还认识不少（她的真实作答重放平均偏高约 900，改后约 300～400）。two 设 0 = 原来的两参数曲线
// adv（2026-12-17）：进阶拟合曲线时也固定「认识时怎么答」（对 97% / 错 2% / 不选 1%）。原来跟着数据走，不认识就蒙的人（总是选、经常错）会被解释成「都认识但常答错」，
//   曲线变成全认识、没出题的高级别全按认识算：前 8,000 会其余全蒙被估成 16,000～19,000。进阶每级的认识率仍只按这一级自己的题直接算，曲线只用来估没出题的级、排补题顺序和算范围
// BAND（基础测试，2026-12-16 晚）：prior = 上次结果的强度（对数尺度的标准差，0.25 ≈ ±25%）
export const BAND = { prior: 0.25 };
export const OPT = { advFromBasic: true, k0: 6, mcap: 0.9, mfloor: 0.02, leakGuess: 0.65, basic: { mfloor: 0.002, mcap: 0.97, guessFix: 0.33, priorN: 4, fixA: 1, pk: [9.7, 0.2, 0.1], two: 1 }, adv: { fixA: 1, pk: [9.7, 0.2, 0.1] }, basicShrink: 1, basicStop: 0.08, basicRangeK: 1.14, basicFloor: null, rangeK: 0.668, lowGuess: 0.65, fastSec: 2.5, fastShare: 0.3, pickAll: 0.08, wrongMin: 0.12, wrongMax: 0.28 };
export const TIERS = { 保守: 0.9, 均衡: 0.75, 激进: 0.6 }; // 筛除档位：单位估计认识率 ≥ 这个值的词去掉
export const LEARN_TIERS = { 巩固: [0.6, 0.85], 适中: [0.25, 0.6], 挑战: [0, 0.25] }; // #75 学新词档位（p 区间）
export const LEARN_TOP = 0.85; // p ≥ 这个值的词排在最后

// 类别：0 答对 / 1 答错 / 2 没选；易猜题（leak = 1：只看四个选项不看单词也常能选对，教研 2026-12-16）记成 3/4/5，
// 不认识时选对的概率另用 opt.leakGuess（不参与 EM），答对也不单独算「确认认识」
const NC = 6;
export const cat = o => (o >= 2 ? 2 : o);
export const catOf = (item, o) => cat(o) + (item?.leak ? 3 : 0);
// th 的后三个（易猜题）：认识时同普通题；不认识时「选了」的比例同普通题，选了之后选对的概率 = leakGuess
const ext = (a, b, g) => { const pick = b[0] + b[1]; return { a: [a[0], a[1], a[2], a[0], a[1], a[2]], b: [b[0], b[1], b[2], pick * g, pick * (1 - g), b[2]] }; };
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
const th0 = (opt = OPT) => ext((opt.pk || PK).map(x => x / 10), PU.map(x => x / 10), opt.leakGuess ?? OPT.leakGuess);
function emTheta(units, opt) {
  let th = th0(opt);
  for (let it = 0; it < 4; it++) {
    const K = [...PK], U = PU.map(x => x * (opt.priorN ?? 10) / 10); // priorN：「不认识时」三种作答的先验伪计数（默认 10）；认识时的先验不动，免得乱点的人被当成「认识但常答错」
    for (const u of units) { if (!u.cnt.some(Boolean)) continue; const w = postW(u.m0, u.cnt, th, opt);
      for (let k = 0; k < 3; k++) { if (!u.cnt[k]) continue; let rk = 0; for (let i = 0; i < w.length; i++) { const p = GRID[i], x = p * th.a[k]; rk += w[i] * x / (x + (1 - p) * th.b[k]); }
        K[k] += u.cnt[k] * rk; U[k] += u.cnt[k] * (1 - rk); } }
    const sk = K[0] + K[1] + K[2], su = U[0] + U[1] + U[2];
    const b = U.map(x => x / su); if (opt.guessFix) { const pk = b[0] + b[1]; b[0] = pk * opt.guessFix; b[1] = pk * (1 - opt.guessFix); }
    th = ext(opt.fixA ? (opt.pk || PK).map(x => x / 10) : K.map(x => x / sk), b, opt.leakGuess ?? OPT.leakGuess);
  }
  return th;
}
const LOCS = Array.from({ length: 48 }, (_, i) => Math.log(150) + i * (Math.log(80000) - Math.log(150)) / 47), CS = [0.8, 1.2, 1.6, 2, 2.5, 3, 4, 5.5], CS_STEEP = [...CS, 8, 12, 18, 27]; // CS_STEEP（基础测试）：认识的词到某个排名几乎断崖时曲线也能贴上，不在高级别拖出厚尾巴。进阶测试不用：它出题从低往高爬，没测到的高级别会被陡曲线整段推成「会」
// 曲线网格上每个点的对数似然；prior = { l: ln(上次词汇量), sd }（只有基础测试从上次结果开始时有）：按曲线算出的词汇量离上次结果越远扣得越多
// two（基础测试）：边界以上另有一个陡度，≥ 边界以下的陡度；每行多一项 [位置, 以下陡度, 对数似然, 曲线词汇量, 以上陡度]
function curveGrid(bank, ans, th, steep = false, prior = null, two = false) {
  const xs = []; for (const [w, c] of ans) xs.push([Math.log(bank.by.get(w).r), th.a[c], th.b[c]]);
  const out = [];
  if (steep && two) {
    const SL = CS_STEEP, ec = estParts(bank);
    LOCS.forEach((loc, li) => { // 一条作答只落在边界的一边：两边的对数似然各按陡度算一遍，再两两相加
      const lb = SL.map(() => 0), la = SL.map(() => 0);
      for (const [x, lk, lu] of xs) { const d = loc - x, arr = d >= 0 ? lb : la; for (let k = 0; k < SL.length; k++) { const p = 0.002 + 0.996 * sig(SL[k] * d); arr[k] += Math.log(p * lk + (1 - p) * lu); } }
      for (let a = 0; a < SL.length; a++) for (let b = a; b < SL.length; b++) { let ll = lb[a] + la[b]; const e = ec.B[li][a] + ec.A[li][b];
        if (prior) ll -= 0.5 * ((Math.log(Math.max(1, e)) - prior.l) / prior.sd) ** 2; out.push([loc, SL[a], ll, e, SL[b]]); }
    });
    return out;
  }
  for (const loc of LOCS) for (const sl of steep ? CS_STEEP : CS) { let ll = 0; for (const [x, lk, lu] of xs) { const p = 0.002 + 0.996 * sig(sl * (loc - x)); ll += Math.log(p * lk + (1 - p) * lu); }
    const e = curveEst(bank, [loc, sl]); if (prior) ll -= 0.5 * ((Math.log(Math.max(1, e)) - prior.l) / prior.sd) ** 2; out.push([loc, sl, ll, e]); }
  return out;
}
function fitCurve(bank, ans, th, steep = false, prior = null, two = false) {
  let best = [Math.log(3000), 2], bl = -Infinity;
  for (const [loc, sl, ll, , sl2] of curveGrid(bank, ans, th, steep, prior, two)) if (ll > bl) { bl = ll; best = sl2 == null ? [loc, sl] : [loc, sl, sl2]; }
  return best;
}
// 两段陡度的曲线对应的词汇量：边界以下、以上两部分各按（位置，陡度）先算好，每个题库只算一次
const EST_PARTS = new WeakMap();
function estParts(bank) {
  let c = EST_PARTS.get(bank); if (c) return c;
  const part = up => LOCS.map(loc => CS_STEEP.map(sl => { let e = 0; bank.segs.forEach((s, i) => { const d = loc - Math.log(bank.mid[i]); if (up ? d < 0 : d >= 0) e += (s.full ?? s.ws.length) * (0.002 + 0.996 * sig(sl * d)); }); return e; }));
  c = { B: part(false), A: part(true) }; EST_PARTS.set(bank, c); return c;
}
// 曲线对应的词汇量 = Σ 每级词族数 × 曲线在这一级的值
export function curveEst(bank, cv) { let e = 0; bank.segs.forEach((s, i) => { e += (s.full ?? s.ws.length) * curveAt(cv, bank.mid[i]); }); return e; }
// 基础测试的范围：曲线网格按似然加权，词汇量的 5% / 95% 分位（相对中位数的偏移，套在 est 上）
function curveSpread(bank, T) {
  const g = curveGrid(bank, T.ans, T.th, true, T.prior, !!T.opt.two); let mx = -Infinity; for (const x of g) if (x[2] > mx) mx = x[2];
  const ws = g.map(x => [x[3], Math.exp(x[2] - mx)]).sort((a, b) => a[0] - b[0]); const tot = ws.reduce((t, x) => t + x[1], 0);
  const q = f => { let c = 0; for (const [e, w] of ws) { c += w; if (c >= f * tot) return e; } return ws.at(-1)[0]; };
  return { q05: q(0.05), q50: q(0.5), q95: q(0.95) };
}
// cv = [位置, 陡度] 或 [位置, 边界以下的陡度, 边界以上的陡度]（基础测试，opt.two）
export const curveAt = (cv, r) => { const d = cv[0] - Math.log(r); return 0.002 + 0.996 * sig((d >= 0 ? cv[1] : cv[2] ?? cv[1]) * d); };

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
// adv：opts.midEst = 基础测试的结果（第一轮按「中间密、两边疏」出，见 midInit）；opts.prev = 刚做的基础测试的作答（算进来、不再出这些词，见 ADV.reuse）
// groupOf(词) → 组号（「按教育体系分段」开：先按考试级别分组再按词频，组内每 100 词一个单位）
export function newTest(bank, kind, { seed = 1, book = null, itemOf = null, prev = null, opt = OPT, groupOf = null, startLv = null, priorEst = null, midEst = null } = {}) {
  if (kind === "basic") opt = { ...opt, ...(opt.basic || {}) };
  if (kind === "basic" && !KINDS.basic.fresh.on && !(priorEst > 0)) opt = { ...opt, pk: null }; // fresh.on 关着时：第一次测的答题模型也照原来的，「答错照实扣分」只用在有上次结果的基础测试
  if (kind === "adv") opt = { ...opt, ...(opt.adv || {}) };
  if (kind === "basic" && opt.basicFloor != null) opt = { ...opt, mfloor: opt.basicFloor };
  if (kind === "adv" && !(midEst > 0)) prev = null; // 进阶沿用基础测试的作答只和「中间密、两边疏」一起用
  const T = { kind, seed: seed >>> 0, opt, ans: new Map(), log: [], n: 0, unsure: 0, fast: 0, sec: 0, wrong: 0, nopick: 0, th: th0(opt), cv: null, since: 0, r: rng(seed >>> 0 || 1), used: 0, skip: new Set() };
  // pool = 可以出的题：基础、进阶测试不出易猜题（教研 2026-12-16，每级范围内非易猜项 ≥ 149）；ws / wt 仍是整段（估计按整段算）。不计词汇量的词（nv）留在 pool 里、抽题时避开，见 drawFrom
  T.segs = bank.segs.map(s => ({ ws: s.ws, wt: kind === "basic" ? s.full ?? s.ws.length : s.ws.length, F: s.full ?? s.ws.length, pool: kind === "book" ? [] : s.ws.filter(w => !bank.by.get(w).leak), m0: 0.5, cnt: new Array(NC).fill(0) }));
  if (prev) { for (const [w, c] of prev.ans) T.ans.set(w, c); T.log = prev.log.slice(); T.n = prev.n; T.unsure = prev.unsure; T.fast = prev.fast; T.sec = prev.sec; T.wrong = prev.wrong; T.nopick = prev.nopick; }
  for (const [w, c] of T.ans) T.segs[segOf(bank.by.get(w).r)].cnt[c]++;
  if (kind === "adv" && prev) T.pv = { on: true, cnt: T.segs.map(u => u.cnt.slice()), n: T.log.length, ws: [...T.ans.keys()], tot: { n: T.n, unsure: T.unsure, fast: T.fast, sec: T.sec, wrong: T.wrong, nopick: T.nopick }, z: null };
  if (kind === "book") {
    // 单位 = 词库里按词频排好的每 100 个词；可测的是这些词的不同题库项（一项只归第一个出现它的单位）
    T.units = bookChunks(book, itemOf, groupOf).map(({ bws, ws }) => ({ ws, pool: ws, wt: bws.length, m0: 0.5, cnt: new Array(NC).fill(0), last: itemOf(bws.at(-1)).r }));
    T.grouped = !!groupOf;
    for (const u of T.units) { u.sc = new Map(); u.sw = new Map(); for (const w of u.ws) { const sI = segOf(bank.by.get(w).r); u.sw.set(sI, (u.sw.get(sI) || 0) + 1 / u.ws.length); if (!u.sc.has(sI)) u.sc.set(sI, new Array(NC).fill(0)); const c = T.ans.get(w); if (c != null) { u.cnt[c]++; u.sc.get(sI)[c]++; } } }
    T.budget = bookBudget(bookCover(book, itemOf)); T.firstPass = 0;
  }
  if (kind === "adv") { const s0 = Math.max(1, Math.min(bank.segs.length, Math.round(startLv || 1))); T.vst = { l: 1, s0, need: s0 > 1 ? 1 : 3, low: 0, done: false, lv: [] }; if (midEst > 0) midInit(T, midEst); } // 进阶测试逐级测（创始人 2026-12-16 定，见 vstStep）；有基础结果时第一轮按「中间密、两边疏」出（2026-12-17，见 midInit）
  if (kind === "basic") {
    // 从上次结果开始（创始人 2026-12-16 晚，照百词斩）：有上次的英语词汇量就不跳级找边界，直接在上次结果附近出题，上次结果当作一个可被作答推翻的起点
    T.pr = { phase: "up", k: KINDS.basic.start, got: [], lo: 0, hi: null, c: null, tick: 0, want: null, path: [] };
    if (priorEst > 0) { const c = Math.max(1, Math.min(bank.segs.length, Math.round(priorEst / SEG))); Object.assign(T.pr, { phase: "stair", c, stairMin: c }); }
    if (priorEst > 0) T.prior = { est: priorEst, l: Math.log(priorEst), sd: BAND.prior };
  }
  refit(bank, T);
  return T;
}
function refit(bank, T) {
  T.th = emTheta(T.segs, T.opt); T.cv = fitCurve(bank, T.ans, T.th, T.kind === "basic", T.prior || null, T.kind === "basic" && !!T.opt.two);
  T.segs.forEach((u, i) => { u.m0 = curveAt(T.cv, bank.mid[i]); });
  T.th = emTheta(T.segs, T.opt);
  if (T.units) for (const u of T.units) { if (!u.ws.length) continue; let m = 0; for (const [sI, wt] of u.sw) { const own = u.sc.get(sI); m += wt * moments(postW(T.segs[sI].m0, T.segs[sI].cnt.map((x, k) => x - own[k]), T.th, T.opt)).mean; } u.m0 = m; }
  T.since = 0;
  // 停止条件：只在第 10、15、20… 题（每 step 题）记一次估计，和 step 题前的那次比。顶栏实时范围、「查看当前结果」也会重新拟合，那些不算（否则变成和 1 题前比）
  if (T.kind === "basic" && T.used >= KINDS.basic.first && (T.used - KINDS.basic.first) % KINDS.basic.step === 0 && T.fitAt !== T.used) { T.prevEx = T.curEx; T.curEx = widthNow(T).ex; T.fitAt = T.used; }
}
const units = T => T.units || T.segs;
export const guessRate = T => T.th.b[0] + T.th.b[1];
// 答错的题 ≥ wrongMax：诚实作答的人认识的词很少答错、不认识的多选「不认识」，答错这么多只能是在猜。
// 第三条：几乎从不选「不认识」「不确定」（< pickAll）却又答错不少（≥ wrongMin）= 不认识也在猜（认识的词多时 EM 估不准去猜比例，靠这条补）
export const isLow = () => false; // 创始人 2026-12-16：可信度判定全部关掉，任何作答都出结果
const fresh = T => KINDS.basic.fresh.on && T.kind === "basic" && !T.prior; // 基础测试没有上次结果可接（第一次测，或 30 天内没测过）；fresh.on 关着时第一次测不走新规则
const kindMin = T => (T.kind === "book" ? T.budget : KINDS[T.kind].min);
const narrow = T => KINDS.basic.narrow.on && KINDS.basic.fresh.on && T.kind === "basic"; // 范围缩到 narrow.width 以内才停（用的是第一次测那套题数和出题规则，所以 fresh.on 关着时也不生效）
const deep = T => fresh(T) || narrow(T); // 用第一次测的出题规则（最多 fresh.cap 题、第 deepAt 题后每级放宽）
const kindCap = T => (T.kind === "book" ? T.budget : deep(T) ? KINDS.basic.fresh.cap : KINDS[T.kind].cap);
const perLvOf = T => (deep(T) && T.used >= KINDS.basic.fresh.deepAt ? KINDS.basic.fresh.deepLv : KINDS.basic.perLv);
// 进度条用：基础测试预计的题数。第一次测按 fresh.target 题算；做了 20 题作答仍一清二楚（会在 25 题左右停）的按原来的 target 算
// narrow：算出范围以后按「范围和题数大致成反比」往前推（她的作答重放：30 题约 3,900 宽、40 题约 2,800、50 题约 2,300、60 题约 2,000）
export const basicFresh = T => deep(T); // 题数不固定、进度条要平滑着走（只进不退）的基础测试
export const basicTarget = T => {
  const clear = T.used >= KINDS.basic.finishAt && mixedLv(T) <= KINDS.basic.fresh.clearLv;
  if (narrow(T)) { if (T.rw != null) return Math.max(basicMin(T), Math.min(kindCap(T), Math.round(T.rwAt * T.rw / KINDS.basic.narrow.width))); if (!fresh(T)) return clear ? KINDS.basic.target ?? KINDS.basic.min : KINDS.basic.narrow.target; }
  return fresh(T) && !clear ? KINDS.basic.fresh.target : KINDS.basic.target ?? KINDS.basic.min;
};
// 本次测验自己出的题数（词库测试不算沿用的进阶题）
export const ownItems = T => T.used;
// 状态：null = 继续出题；"ok" = 可以出结果；"retry" = 到上限仍可信度低，要重测
// 当前按级外推的估计 ex 和半宽 / 1.645（各级误差完全相关，未乘范围系数）
export function widthNow(T) { let ex = 0, vx = 0; for (const u of T.segs) { const m = moments(postW(u.m0, u.cnt, T.th, T.opt)); ex += u.F * m.mean; vx += u.F * Math.sqrt(m.var); } return { ex, vx }; }
// 基础测试的估计已稳定：刚拟合过，且和上一次拟合（5 题前）的估计相差 ≤ basicStop（相对）
export const canFinish = T => T.kind === "basic" && T.used >= KINDS.basic.finishAt;
const mixedLv = T => T.segs.filter(u => { const n = u.cnt.reduce((x, y) => x + y, 0), ok = u.cnt[0] + u.cnt[3]; return ok > 0 && ok < n; }).length; // 有对有错的级数
export const basicSteady = T => T.fitAt === T.used && T.prevEx != null && Math.abs(T.curEx - T.prevEx) <= (T.opt.basicStop ?? OPT.basicStop) * Math.max(1, T.curEx) && !(fresh(T) && T.used < KINDS.basic.fresh.min && mixedLv(T) > KINDS.basic.fresh.clearLv);
// 最少题数：第一次测 fresh.min 题（作答一清二楚的照旧从 min 题起）；有上次结果的 min 题
const basicMin = T => (fresh(T) && mixedLv(T) > KINDS.basic.fresh.clearLv ? KINDS.basic.fresh.min : KINDS.basic.min);
// narrow：显示的范围（result 的 lo～hi）已经缩到 narrow.width 以内。T.rw / T.rwAt = 最近一次算的范围宽度和当时的题数（answer 里每题算）
export const basicNarrow = T => T.rw != null && T.rwAt === T.used && T.rw <= KINDS.basic.narrow.width && T.used >= basicMin(T);
export function status(T) {
  if (T.vst) return T.vst.done ? "ok" : null;
  if (T.used < kindMin(T)) return null;
  if (T.kind === "book") return isLow(T) ? "retry" : "ok";
  if (T.kind === "basic") { if (isLow(T)) return T.used >= kindCap(T) ? "retry" : null; return T.used >= kindCap(T) || (narrow(T) ? basicNarrow(T) : basicSteady(T)) ? "ok" : null; }
  if (!isLow(T)) return "ok";
  return T.used >= kindCap(T) ? "retry" : null;
}
// 从 left（还没出过的词）里随机抽一个。基础、进阶测试不出不计词汇量的词（题库项 nv = 1，创始人 2026-12-19 定：topside 这类一看就懂的合成词，拿它们的对错判断词汇量会判高）：
// 抽到带标记的，就顺着往后拿第一个不带标记的。不直接把它们从 pool 里去掉，是因为 pool 一变，同一个随机数抽到的词就变了：
// 做到一半的测验是界面按作答记录重新走一遍出题重建的，pool 变了，重建出来的词对不上记录。这样写，记录里没有带标记的词时重建出来一个不差。词库测试（book）照常出
// redo = 重建时指定的词（见 next 的第三个参数）：照样用掉这一个随机数，然后直接给这个词，不管它现在还在不在这一级的 pool 里
function drawFrom(bank, T, left, redo = null) {
  if (!left.length) return null;
  const i = Math.floor(T.r() * left.length);
  if (redo != null && !T.ans.has(redo)) { const it = bank.by.get(redo); if (it) return it; }
  if (T.kind === "book") return bank.by.get(left[i]);
  for (let k = 0; k < left.length; k++) { const it = bank.by.get(left[(i + k) % left.length]); if (!it.nv) return it; }
  return null;
}
// 下一题：返回题库项（没有可出的题返回 null）
// redo（可不传）= 按作答记录重建做到一半的测验时，记录里这一步出的那个词：照常走这一步（该在哪一级抽题、阶梯和队列怎么动、用掉一个随机数都不变），
// 但返回的是 redo 这个词（它还没答过、题库里有的话），不靠随机数重新抽中它。这样题池变了（易猜题、不计词汇量的标记有增减）也能照记录重建。
// redo 不在这一步要抽的那一级也照给（重建和原来走岔了时，作答照样记到它自己那一级，不会为了找它跳过一大批词）；测验已经该结束时返回 null，调用方直接 answer
export function next(bank, T, redo = null) {
  if (status(T)) return null;
  const U = units(T);
  if (T.kind === "book" && T.firstPass < U.length) { // 词库测试第一轮：每个单位先出 2 题
    while (T.firstPass < U.length) { const u = U[T.firstPass]; const left = u.pool.filter(w => !T.ans.has(w) && !T.skip.has(w)); const done = u.pool.filter(w => T.ans.has(w)).length;
      if (done >= 2 || !left.length || (u.fp || 0) >= 2) { T.firstPass++; continue; } u.fp = (u.fp || 0) + 1; return bank.by.get(left[Math.floor(T.r() * left.length)]); }
  }
  if (T.vst) {
    while (!T.vst.done && !T.vst.alloc) { if (ADV.hard && T.used >= advCap(T)) { T.vst.alloc = true; break; }
      if (T.vst.m && lvN(T.segs[T.vst.l - 1]) >= T.vst.need) { vstEnd(T); continue; } // 这一级的题已经够了（沿用了基础测试的作答）：不再出
      const it = drawFrom(bank, T, leftOf(T, T.vst.l), redo); if (it) return it; vstEnd(T); }
    if (T.vst.alloc) { const l = vstPick(bank, T); if (l) return drawFrom(bank, T, leftOf(T, l), redo); }
    return null;
  }
  const P = T.pr;
  if (P) { const it = basicPick(bank, T, redo); if (it) return it; }
  let best = -1, bs = -1;
  for (let i = 0; i < U.length; i++) { const u = U[i]; if (!u.pool.some(w => !T.ans.has(w) && !T.skip.has(w))) continue; const sc = u.wt * moments(postW(u.m0, u.cnt, T.th, T.opt)).var; if (sc > bs) { bs = sc; best = i; } }
  if (best < 0) return null;
  const left = U[best].pool.filter(w => !T.ans.has(w) && !T.skip.has(w));
  return drawFrom(bank, T, left, redo);
}
// 出不了合格选项的项：跳过（不计分，这次测验里不再抽到；不改变段的大小）
export function skip(T, item) { T.skip.add(item.w); }
// 作答：o = 0 答对 / 1 答错 / 2 不确定 / 3 不认识；sec = 作答秒数
export function answer(bank, T, item, o, sec) {
  if (T.ans.has(item.w)) return false;
  const c = catOf(item, o); T.ans.set(item.w, c); T.log.push([item.w, o, Math.round(sec * 10) / 10]);
  T.n++; T.used++; T.sec += sec; if (o === 2) T.unsure++; if (o === 1) T.wrong++; if (o >= 2) T.nopick++; if (sec < T.opt.fastSec) T.fast++;
  const sI = segOf(item.r); T.segs[sI].cnt[c]++;
  if (T.units) { for (const u of T.units) if (u.sc.has(sI) && u.ws.includes(item.w)) { u.cnt[c]++; u.sc.get(sI)[c]++; break; } }
  ++T.since;
  if (T.pr) basicStep(T, sI + 1, o === 0);
  if (T.vst && !T.vst.alloc && sI + 1 === T.vst.l) vstStep(T);
  if (T.kind === "basic" ? T.used >= KINDS.basic.first && (T.used - KINDS.basic.first) % KINDS.basic.step === 0 : T.since >= 10 || T.used === kindMin(T)) refit(bank, T); // 每 10 题重新拟合；基础测试从第 10 题起每 5 题 // 每 10 题重新拟合；基础测试从第 15 题起每 5 题
  if (narrow(T) && T.used >= KINDS.basic.min) { const r = result(bank, T); T.rw = r.hi - r.lo; T.rwAt = T.used; } // 停不停看显示的范围：从最少题数起每题算一次（界面顶栏本来每题也要算）
  return true;
}

// 基础测试出题（创始人 2026-12-16 定，按任务书 4.3；2026-12-16 晚加：有上次的英语词汇量就跳过 ①，从上次结果所在的级直接走阶梯）：
// ① 跳级找边界：从第 3 级起每级先出 1 题；答对再补 1 题确认，两题都对就往上跳（3→6→12→24→25）；一答错或点不认识就停止往上
// ② 阶梯贴近：从停下的地方（和最后确认会的级取中间）开始，这一级大多答对就上移一级、大多不会就下移一级，跟着作答来回贴近边界；
//    每级最多 perLv 题，满了就按这一级的对错换相邻的级
// ③ 跳过的级回抽：阶梯阶段每 confEvery 题插 1 题，给边界以下跳过没测的级各抽 1 题确认（从靠近边界的开始），不直接按「会」推算
const cntOf = (T, l) => T.segs[l - 1].cnt.reduce((x, y) => x + y, 0);
const okOf = (T, l) => { const c = T.segs[l - 1].cnt; return c[0] + c[3]; };
const leftOf = (T, l) => T.segs[l - 1]?.pool.filter(w => !T.ans.has(w) && !T.skip.has(w)) || [];
function basicPick(bank, T, redo = null) {
  const P = T.pr, L = T.segs.length, pick = (l, role) => { const left = leftOf(T, l); if (!left.length) return null; const it = drawFrom(bank, T, left, redo); if (!it) return null; P.want = { l, role }; return it; };
  if (P.phase === "up") { const it = pick(P.k, "up"); if (it) return it; startStair(T, P.k); }
  if (!P.fit) { P.fit = true; refit(bank, T); }
  P.tick++;
  if (P.tick % KINDS.basic.confEvery === 0) { // 回抽：边界以下没出过题的级，从靠近边界的开始
    for (let l = Math.min(P.c, P.stairMin) - 1; l >= 1; l--) if (!cntOf(T, l)) { const it = pick(l, "conf"); if (it) return it; }
    const up = KINDS.basic.narrow.up; // 边界以上也回抽（narrow）：阶梯到过的最高级再往上，逐级抽到每级 up.n 题；连续 up.zeros 级一题都不认识就不再往上
    if (narrow(T) && up && T.used >= up.from) { let zero = 0; for (let l = Math.max(P.stairMax || 0, P.c) + 1; l <= L && zero < up.zeros; l++) { if (cntOf(T, l) < up.n) { const it = pick(l, "conf"); if (it) return it; } if (okOf(T, l) === 0) zero++; else zero = 0; } } }
  for (let t = 0; t < L; t++) { const it = pick(P.c, "stair"); if (it) return it; P.c = P.c < L ? P.c + 1 : P.c - 1; }
  return null;
}
function startStair(T, k) { const P = T.pr; P.phase = "stair"; P.c = Math.max(1, Math.min(T.segs.length, P.lo > 0 ? Math.max(P.lo, Math.floor((P.lo + k) / 2)) : k - 1)); P.stairMin = P.c; }
function basicStep(T, l, ok) {
  const P = T.pr, L = T.segs.length, w = P.want; P.want = null; if (!w || w.l !== l) return;
  if (w.role === "up") { P.got.push(ok);
    if (!ok) { const tried = P.got.length; P.path.push([l, tried - 1, tried]); P.got = []; P.hi = l; // 停止往上
      if (tried === 2) { P.phase = "stair"; P.c = l; P.stairMin = l; } else startStair(T, l); return; } // 这一级对一错一：就从这一级开始阶梯
    if (P.got.length < 2) return;
    P.path.push([l, 2, 2]); P.got = []; P.lo = l; if (l >= L) { P.phase = "stair"; P.c = L; P.stairMin = L; return; } P.k = Math.min(L, l * 2); return; }
  if (w.role !== "stair") return;
  P.stairMin = Math.min(P.stairMin, l); P.stairMax = Math.max(P.stairMax || 0, l);
  const n = cntOf(T, l), r = okOf(T, l) / Math.max(1, n); let d = 0;
  if (n >= 2 && r >= 0.75) d = 1; else if (n >= 2 && r <= 0.25) d = -1; else if (n >= perLvOf(T)) d = r >= 0.5 ? 1 : -1;
  if (!d) return;
  const cap = perLvOf(T);
  let c = l + d; while (c >= 1 && c <= L && cntOf(T, c) >= cap) c += d; // 满了的级跳过
  if (c < 1 || c > L) { c = l; if (cntOf(T, l) >= cap) { c = l - d; while (c >= 1 && c <= L && cntOf(T, c) >= cap) c -= d; if (c < 1 || c > L) c = l; } }
  P.c = c;
}

// 答题时顶栏的预计范围（基础测试，创始人 2026-12-16 晚）：和结果页同一个算法
export function liveRange(bank, T) { if (!T.used && !T.prior) return null; const r = result(bank, T); return { est: r.est, lo: r.lo, hi: r.hi }; }

// 进阶测试逐级测（创始人 2026-12-16 定，照 VST）：从第 1 级往上，每级先出 3 题；3 题全对 = 全会、全不对 = 全不会，进下一级；
// 有对有错补到 5 题；5 题 5 对或 0～1 对算定了，2～4 对再补到 10 题。这一级认识率 = (答对 − 答错 ÷ 3) ÷ 题数（四选一蒙对 1/4：每蒙错 3 题约蒙对 1 题，扣掉）。
// 连续两级认识率 ≤ 20% 就停，后面的级算 0。不出易猜题（pool 已去掉 leak）
export const vstRate = c => { const n = c.reduce((x, y) => x + y, 0); if (!n) return 0; const ok = c[0] + c[3], bad = c[1] + c[4]; return Math.max(0, Math.min(1, (ok - bad / 3) / n)); };
// startLv（可选，做过基础测试时 = 基础估计 ÷ 1000 − 3）：比它低的级每级只抽 1 题，答对算全会，答错才按 3→5→10 细测；「连续两级不会就停」从 startLv 起算
function vstStep(T) {
  const V = T.vst, c = T.segs[V.l - 1].cnt, n = c.reduce((x, y) => x + y, 0), ok = c[0] + c[3];
  if (n < V.need) return;
  if (V.m) { vstEnd(T); return; } // 「中间密、两边疏」：每级题数事先定死，做够就算
  if (V.need === 1) { if (ok) { vstEnd(T); return; } V.need = 3; return; }
  if (V.need === 3 && ok > 0 && ok < 3) { V.need = 5; return; }
  if (V.need === 5 && ok >= 2 && ok <= 4) { V.need = 10; return; }
  vstEnd(T);
}
function vstEnd(T) {
  const V = T.vst, r = vstRate(T.segs[V.l - 1].cnt);
  if (V.m) { const c = T.segs[V.l - 1].cnt; if (V.job !== "wide") V.lv.push([V.l, +r.toFixed(3)]); midNext(T, c.reduce((x, y) => x + y, 0), c[0] + c[3], r); return; }
  V.lv.push([V.l, +r.toFixed(3)]);
  if (V.l >= V.s0) {
    if (r > 0.2) { V.low = 0; V.extra = null; } // 往上复核时这一级还有认识的：接着正常往上测
    else { V.low++; if (V.extra != null) V.extra--; else if (V.low >= 2) V.extra = 2; }
  }
  if (V.extra === 0 || V.l >= T.segs.length) { V.alloc = true; return; } // 第一轮结束，进入补题
  V.l++; V.need = V.l < V.s0 ? 1 : 3;
}
// 进阶第一轮「中间密、两边疏」（创始人 2026-12-17 定；30 天内做过基础测试、有 midEst 时用，没有就照上面从第 1 级往上逐级测）：
// ① 中间：基础结果上下各 2,000 词的 4 级（ADV.mid.span），每级固定 ADV.mid.n 题，不走「3 题就过」的捷径
//    （用她的真实作答重放：约 117 题，平均只比直接数高 40～130、九成落在上下约 580～740，和 14 级每级 10 题的标准 VST（140 题）相当；原来约 112 题、高约 650、上下约 600～870）
// ② 两边轮流逐级往外：每级固定 ADV.side 题。往下连续两级全对就停；往上连续两级认识率 ≤ 20%（扣掉蒙对后，和原来停止往上的标准一样）就停。
//    每级出几题只看它离中间多远、不看这一级答得怎样（和 VST 一样事先定死）：原来「3 题全对就过」时，认识八成的级有一半机会 3 题全对、被记成全会，她 2,000～4,000 两级各多算约 150 词。
// ③ 最外面才用宽段、少出题：下面剩下的级合成一段，每级 ADV.wide.lowPer 题、最多 ADV.wide.low 题；上面每 ADV.wide.w 级一段，依次出 ADV.wide.up 题。
//    宽段里的级合在一起算一个认识率（一道题代表一千多个词，所以宽段只放在连续全对 / 连续不认识之外）；再往上没出题的级仍用认识率曲线估
// 之后进第二轮（vstPick）只补题；补题时宽段整段当一个单位
//
// 算进刚做的基础测试的题（创始人 2026-12-17 定，opts.prev，ADV.reuse）：基础测试答过的词不再出，进阶只补每级还缺的题，最多 ADV.reuse.cap 题。
// ・只在进阶自己逐级测的级（中间和两边）里算数，那里会补够事先定死的题数：中间每级 = max(ADV.mid.n, 基础已有的题 + ADV.reuse.per 道新题)，两边每级补到 ADV.side 题（已经够了就不出）。
//   宽段和更外面的级只按进阶新出的题算：基础测试在那里只有零星一两题，集中在个别级，混进去等于拿一两题代表上千个词
// ・保护：中间几级出完后，分级比较基础的题和进阶新出的题（pvClash）。「答对」或「答错」的比例差得超出题数能解释的范围（|z| > ADV.reuse.z），或者没有一级两边都有题可比，
//   就不用基础的题（pvDrop）：那些词这次也不再出，进阶按自己的题从中间重新补够，上限回到 ADV.cap。基础测试整场乱点、全点不认识、全对这类都会被挡住
//   门槛 2.5、每级 5 道新题是用她的真实作答定的：认真答的 150 场里误判 1～3 场（误判只是多做题，不影响结果）；基础一半的题乱点，40 场能发现 21～37 场（门槛 3、每级 4 题时只有 11～17 场）。
//   基础只有两三成的题乱点、或者两次测试之间背了几百个词，这个办法发现不了，结果会被基础的旧题带偏几百（已告诉创始人）
const pvN = (T, i) => (T.pv?.on ? T.pv.cnt[i].reduce((x, y) => x + y, 0) : 0); // 这一级沿用了几道基础测试的题
const advCap = T => (T.pv?.on ? ADV.reuse.cap : ADV.cap);
const midNeed = (T, l) => Math.max(ADV.mid.n, T.pv?.on ? pvN(T, l - 1) + ADV.reuse.per : 0);
// 进阶算分用的这一级作答：沿用基础测试的题时，没有逐级测的级只算进阶自己出的题
const advCnt = (T, i) => (T.pv?.on && !T.vst.m.solo.has(i) ? T.segs[i].cnt.map((x, k) => x - T.pv.cnt[i][k]) : T.segs[i].cnt);
// 沿用的基础作答和进阶新出的题在 lo～hi 级上对不对得上：每级内部比（新题里「答对」的题数 − 按两边合起来的比例该有的题数），各级加起来除以标准差；「答错」同样算一遍。返回两个 z
function pvClash(T, lo, hi) {
  const out = [];
  for (const ks of [[0, 3], [1, 4]]) { let d = 0, v = 0, pairs = 0;
    for (let l = lo; l <= hi; l++) { const a = T.pv.cnt[l - 1], t = T.segs[l - 1].cnt, na = a.reduce((x, y) => x + y, 0), N = t.reduce((x, y) => x + y, 0), nb = N - na; if (!na || !nb) continue;
      const m = ks.reduce((x, k) => x + t[k], 0), b = m - ks.reduce((x, k) => x + a[k], 0); pairs++; d += b - nb * m / N; v += na * nb * m * (N - m) / (N * N * (N - 1)); }
    out.push(!pairs ? NaN : v > 0 ? d / Math.sqrt(v) : 0); }
  return out;
}
function pvDrop(T) {
  const P = T.pv;
  T.segs.forEach((u, i) => { u.cnt = u.cnt.map((x, k) => x - P.cnt[i][k]); }); for (const w of P.ws) { T.ans.delete(w); T.skip.add(w); }
  T.log = T.log.slice(P.n); for (const k in P.tot) T[k] -= P.tot[k];
  P.on = false; P.dropped = true;
}
// 记录用：沿用的基础作答 / 进阶自己的作答；沿用的情况 [还在用 1 / 没用上 0, 沿用了几题, 答对的 z, 答错的 z]
export const preLog = T => (T.pv?.on ? T.log.slice(0, T.pv.n) : []);
export const ownLog = T => (T.pv?.on ? T.log.slice(T.pv.n) : T.log);
export const reuseInfo = T => (T.pv ? [T.pv.on ? 1 : 0, T.pv.n, ...(T.pv.z || []).map(z => (Number.isFinite(z) ? +z.toFixed(2) : null))] : null);
const shuf = (T, a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(T.r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function midInit(T, est) {
  const V = T.vst, NL = T.segs.length, [a, b] = ADV.mid.span, c = Math.max(1, Math.min(NL, Math.round(est / SEG)));
  const lo = Math.max(1, Math.min(c + a, NL - (b - a))), hi = Math.min(NL, lo + b - a);
  V.m = { lo, hi, dn: { l: lo - 1, run: 0, done: lo <= 1 }, up: { l: hi + 1, run: 0, done: hi >= NL }, turn: "dn", wq: null, groups: [], solo: new Set() }; // solo = 逐级测的级（下标）
  for (let l = lo; l <= hi; l++) V.m.solo.add(l - 1);
  V.job = "mid"; V.l = lo; V.need = midNeed(T, lo);
}
// 一个级（或宽段里的一题）做完：决定下一个出题的级
function midNext(T, n, ok, r) {
  const V = T.vst, M = V.m, NL = T.segs.length;
  if (V.job === "mid" && V.l < M.hi) { V.l++; V.need = midNeed(T, V.l); return; }
  if (V.job === "mid" && T.pv?.on && !T.pv.z) { // 中间几级出完：核对沿用的基础作答
    T.pv.z = pvClash(T, M.lo, M.hi);
    if (T.pv.z.some(z => !(Math.abs(z) <= ADV.reuse.z))) { pvDrop(T); V.lv = []; V.l = M.lo; V.need = midNeed(T, V.l); return; } // 对不上：从中间第一级起按自己的题补够
  }
  if (V.job === "dn") { const s = M.dn; s.end = V.l; s.run = n >= ADV.side && ok === n ? s.run + 1 : 0; s.l = V.l - 1; s.done = s.run >= 2 || s.l < 1; }
  if (V.job === "up") { const s = M.up; s.end = V.l; s.run = r <= 0.2 ? s.run + 1 : 0; s.l = V.l + 1; s.done = s.run >= 2 || s.l > NL; }
  if (V.job !== "wide") {
    const side = !M.dn.done && (M.turn === "dn" || M.up.done) ? "dn" : !M.up.done ? "up" : null;
    if (side) { V.job = side; V.l = M[side].l; V.need = ADV.side; M.solo.add(V.l - 1); M.turn = side === "dn" ? "up" : "dn"; return; }
    M.wq = wideQueue(T);
  }
  const l = M.wq.shift();
  if (l == null) { V.alloc = true; return; } // 第一轮结束，进入补题
  V.job = "wide"; V.l = l; V.need = T.segs[l - 1].cnt.reduce((x, y) => x + y, 0) + 1;
}
// 宽段：段里的题平摊到各级（每级轮一遍再轮第二遍），几段的题打乱着出
function wideQueue(T) {
  const M = T.vst.m, NL = T.segs.length, W = ADV.wide, q = [];
  const add = (a, b, per, max) => { const ls = []; for (let l = Math.max(1, a); l <= Math.min(NL, b); l++) ls.push(l); const can = ls.filter(l => leftOf(T, l).length); if (!can.length) return;
    const n = Math.min(max, Math.round(per * ls.length)); if (n <= 0) return; M.groups.push(ls); const ord = shuf(T, can); for (let i = 0; i < n; i++) q.push(ord[i % ord.length]); };
  add(1, (M.dn.end ?? M.lo) - 1, W.lowPer, W.low);
  W.up.forEach((n, k) => { const a = (M.up.end ?? M.hi) + 1 + k * W.w; add(a, a + W.w - 1, n / W.w, n); });
  return shuf(T, q);
}
// 进阶的计分单位：一个级，或合在一起算的一个宽段。v = 这个单位认识率的方差（分配题目和范围用，认识率往曲线靠 ADV.k 题的分量）
function advUnits(bank, T) {
  const G = T.vst?.m?.groups || [], gOf = new Map(); G.forEach((ls, g) => ls.forEach(l => gOf.set(l - 1, g)));
  const out = [], byG = new Map();
  T.segs.forEach((u, i) => { let x = gOf.has(i) ? byG.get(gOf.get(i)) : null; if (!x) { x = { ix: [], cnt: new Array(NC).fill(0), F: 0, cF: 0, g: gOf.has(i) }; out.push(x); if (x.g) byG.set(gOf.get(i), x); }
    x.ix.push(i); advCnt(T, i).forEach((v, k) => { x.cnt[k] += v; }); x.F += u.F; x.cF += u.F * curveAt(T.cv, bank.mid[i]); });
  for (const x of out) { x.n = x.cnt.reduce((a, b) => a + b, 0); const ok = x.cnt[0] + x.cnt[3] - (x.cnt[1] + x.cnt[4]) / 3, p = Math.max(0, Math.min(1, (ok + ADV.k * (x.F ? x.cF / x.F : 0)) / (x.n + ADV.k))); x.v = x.n ? p * (1 - p) / x.n : 0; }
  return out;
}
// 第二轮：补题（创始人 2026-12-16 定）。第一轮逐级测完后：
// ① 拿全部作答拟合认识率曲线；某一级的比例和曲线差得超出它题数能解释的范围（> 2.5 倍标准误）= 可疑：这一级之前的题作废，重出 10 道新词（最多重测 ADV.reMax 次）。
//    2026-12-17 起取消（ADV.reMax = 0）：作废旧题、只用最后 10 题，等于「哪次和曲线对得上就留哪次」，把结果往曲线上拉。
//    她 5,000～6,000 两级真实只有五六成、比曲线低，平均被重测 1.5 次，每级多算约 100 词；改成新旧合并也还偏高（和曲线对上了才停），干脆不重测、只做 ②
// ② 其余的题出在「最拿不准」的级：每级的不确定度按 (答对 + 2×曲线值) ÷ (题数 + 2) 算（只用于分配题目和范围，结果仍只用这一级自己的题）
// ③ 整体误差（90%）≤ ADV.target 个词族就停，最多 ADV.cap 题（ADV.hard：第一轮和补题都严格不超过；原来重测不受上限管，蒙的人能出到近 200 题）
// reuse：算进刚做的基础测试的题时（见上面 midInit 前的说明）最多 cap 题、中间每级至少 per 道新题、新旧对不上的门槛 z
export const ADV = { target: 500, cap: 120, hard: true, reN: 10, reMax: 0, flagZ: 2.5, k: 2, side: 5, mid: { n: 10, span: [-1, 2] }, wide: { low: 8, lowPer: 2, up: [4, 3], w: 4 }, reuse: { cap: 80, per: 5, z: 2.5 } };
const lvN = u => u.cnt.reduce((x, y) => x + y, 0);
function lvVar(bank, T, i) { const cnt = advCnt(T, i), n = lvN({ cnt }); if (!n) return 0; const c = curveAt(T.cv, bank.mid[i]), ok = cnt[0] + cnt[3] - (cnt[1] + cnt[4]) / 3, p = Math.max(0, Math.min(1, (ok + ADV.k * c) / (n + ADV.k))); return p * (1 - p) / n; }
export function vstHw(bank, T) { return 1.645 * Math.sqrt(advUnits(bank, T).reduce((t, x) => t + (x.F ** 2) * x.v, 0)); }
function vstPick(bank, T) {
  const V = T.vst; refit(bank, T);
  if (ADV.hard && T.used >= advCap(T)) { V.done = true; return null; }
  for (const [i, u] of T.segs.entries()) if (u.reNeed && lvN(u) < u.reNeed && leftOf(T, i + 1).length) return i + 1; // 重测中的级先补满
  const US = advUnits(bank, T), wide = new Set(US.filter(x => x.g).flatMap(x => x.ix));
  for (const [i, u] of T.segs.entries()) { const n = lvN(u); if (wide.has(i) || n < 3 || (u.re || 0) >= ADV.reMax || leftOf(T, i + 1).length < ADV.reN) continue;
    const c = curveAt(T.cv, bank.mid[i]), p = vstRate(u.cnt), se = Math.sqrt(Math.max(c * (1 - c), 0.05) / n);
    if (Math.abs(p - c) > ADV.flagZ * se) { u.old = (u.old || new Array(NC).fill(0)).map((x, k) => x + u.cnt[k]); u.cnt = new Array(NC).fill(0); u.re = (u.re || 0) + 1; u.reNeed = ADV.reN; return i + 1; } }
  if (T.used >= advCap(T) || vstHw(bank, T) <= ADV.target) { V.done = true; return null; }
  let best = 0, bs = -1; const own = i => lvN({ cnt: advCnt(T, i) });
  for (const x of US) { if (!x.n) continue; const ls = x.ix.filter(i => leftOf(T, i + 1).length); if (!ls.length) continue; const g = (x.F ** 2) * x.v / (x.n + 1);
    if (g > bs) { bs = g; best = ls.reduce((a, b) => (own(a) <= own(b) ? a : b)) + 1; } } // 宽段：补在段里题最少的级
  if (!best) V.done = true;
  return best || null;
}
// 进度条用：估计还要几题（这一级剩下的 + 再测一级）
export const vstSmooth = T => !!T.vst?.m; // 用新出法（预计题数随作答变，进度条按 smoothPct 走）
export const vstLeft = (T, bank = null) => { const V = T.vst; if (!V || V.done) return 0;
  if (V.m) return midLeft(T, bank);
  if (V.alloc) return Math.max(1, Math.min(ADV.cap - T.used, Math.round(T.used * 0.3))); const n = T.segs[V.l - 1].cnt.reduce((x, y) => x + y, 0);
  return Math.max(0, V.need - n) + 3 * (2 - V.low) + 20; };
// 「中间密、两边疏」时预计还要几题（含正在出的这一题）= 第一轮剩下的 + 预计的补题。
// 第一轮剩下的：这一级没出完的 + 中间没出的级 + 两边预计还要测的级（每边到连续两级全对 / 不认识为止）+ 宽段；沿用了基础作答的级只算还缺的题。
// 预计的补题：照补题的挑法往前推（allocMore）。还没测完的级先当成和中间已测完的级一样拿不准（一级都没测完时按半会算）
function midLeft(T, bank) {
  const V = T.vst, M = V.m, NL = T.segs.length, room = Math.max(1, advCap(T) - T.used);
  if (!bank) return Math.max(1, Math.min(room, V.alloc ? Math.round(T.used * 0.3) : room));
  const unit = x => ({ F2: x.F ** 2, n: x.n, pq: x.v * x.n, open: x.n > 0 && x.ix.some(i => leftOf(T, i + 1).length) }); // pq = 认识率 ×（1 − 认识率）
  if (V.alloc) return Math.max(1, allocMore(advUnits(bank, T).map(unit), room));
  const midTodo = V.job === "mid" ? M.hi - V.l : 0, wide = V.job === "wide", lack = (l, need) => Math.max(0, need - lvN(T.segs[l - 1]));
  const sideLv = (s, cur) => (s.done ? 0 : Math.max(cur ? 0 : 1, (cur ? 1 : 2) - s.run)); // 这一边预计还要测几级（不算正在测的这一级）
  const todo = new Map(); if (!wide) todo.set(V.l, V.need); for (let l = V.l + 1; l <= V.l + midTodo; l++) todo.set(l, midNeed(T, l)); // 正在测和预计还要测的级 → 测完时的题数
  if (!M.wq) for (const [s, cur, d] of [[M.dn, V.job === "dn", -1], [M.up, V.job === "up", 1]]) for (let k = sideLv(s, cur), l = cur ? V.l + d : s.l; k > 0 && l >= 1 && l <= NL; k--, l += d) todo.set(l, Math.max(ADV.side, lvN(T.segs[l - 1])));
  let r1 = (wide ? lack(V.l, V.need) : 0) + (M.wq ? M.wq.length : 12); for (const [l, need] of todo) r1 += lack(l, need);
  const mids = []; for (let l = M.lo; l <= M.hi; l++) if (!todo.has(l)) mids.push(l - 1);
  const pqMid = mids.length ? mids.reduce((t, i) => t + lvVar(bank, T, i) * lvN({ cnt: advCnt(T, i) }), 0) / mids.length : 0.125;
  const us = advUnits(bank, T).filter(x => !x.ix.some(i => todo.has(i + 1))).map(unit); // 已经测完的单位照实算
  for (const [l, need] of todo) us.push({ F2: T.segs[l - 1].F ** 2, n: need, pq: pqMid, open: true });
  return Math.max(1, Math.min(room, r1 + allocMore(us, Math.max(0, room - r1))));
}
// 照补题的挑法往前推：每次把一题给「多一题能让范围缩得最多」的单位（假设它的认识率不变），直到范围 ≤ 目标或用完 room 题。返回要补几题
function allocMore(us, room) {
  const lim = (ADV.target / 1.645) ** 2; let v = us.reduce((t, u) => t + u.F2 * u.pq / Math.max(1, u.n), 0), k = 0;
  while (k < room && v > lim) { let b = null, bg = 0; for (const u of us) { if (!u.open) continue; const g = u.F2 * u.pq / (u.n * (u.n + 1)); if (g > bg) { bg = g; b = u; } } if (!b) break; v -= bg; b.n++; k++; }
  return k;
}

// ---------- 结果 ----------
export function result(bank, T) {
  refit(bank, T);
  const segs = T.segs.map((u, i) => { const m = moments(postW(u.m0, u.cnt, T.th, T.opt)); const s = bank.segs[i]; return { a: s.a, b: s.b, N: u.ws.length, F: s.full ?? u.ws.length, n: u.cnt.reduce((x, y) => x + y, 0), p: +m.mean.toFixed(4), sd: +Math.sqrt(m.var).toFixed(4) }; });
  const wideU = T.vst?.m?.groups.length ? advUnits(bank, T).filter(x => x.g && x.n) : [];
  if (T.vst) segs.forEach((g, i) => { const c = advCnt(T, i), x = wideU.find(y => y.ix.includes(i)); g.n = c.reduce((a, b) => a + b, 0); // 沿用基础作答时，没有逐级测的级只算进阶自己出的题
    if (x) { g.p = +vstRate(x.cnt).toFixed(4); g.sd = +Math.sqrt(x.v).toFixed(4); g.n = x.n; } // 宽段里的级：整段合起来的认识率，n = 这一段出过几题
    else if (g.n) { g.p = +vstRate(c).toFixed(4); g.sd = +Math.sqrt(lvVar(bank, T, i)).toFixed(4); } else { g.p = +curveAt(T.cv, bank.mid[i]).toFixed(4); g.sd = 0; } }); // 进阶：测到的级只用这一级自己的题（作废的不算）；没测到的高级别用认识率曲线估
  // 估计范围：各段的误差通过曲线先验互相关联，按完全相关算（保守，宁宽勿窄）
  let est = 0, v = 0, ex = 0, vx = 0; segs.forEach(s => { est += s.N * s.p; v += s.N * s.sd; ex += s.F * s.p; vx += s.F * s.sd; });
  // 两种口径（教研 2026-12-16，开发种子定）：A = 只算题库范围内的词族；B = 每级估计认识率 × 这一级可测词族总数（含范围外，按级外推）。
  // 给用户看的 est/lo/hi：进阶、词库测试用 B；基础测试用 B × basicShrink（现为 1，不收缩），范围系数 basicRangeK 按开发种子拟合（诚实型覆盖约 90%）。没有每级总数（日语韩语）时 A = B
  const A = { est: Math.round(est), lo: Math.max(0, Math.round(est - 1.645 * v)), hi: Math.min(bank.total, Math.round(est + 1.645 * v)), total: bank.total };
  const B = { est: Math.round(ex), lo: Math.max(0, Math.round(ex - 1.645 * vx)), hi: Math.min(bank.totalFull ?? bank.total, Math.round(ex + 1.645 * vx)), total: bank.totalFull ?? bank.total };
  // 范围：各级误差按完全相关算太宽（进阶覆盖约 98%），进阶和词库测试的半宽乘 rangeK（开发种子拟合到诚实型覆盖约 90%）；基础测试不缩
  const k = T.kind === "basic" ? (T.opt.basicShrink ?? OPT.basicShrink) : 1, hw = wideU.length ? vstHw(bank, T) : T.vst ? 1.645 * Math.sqrt(segs.reduce((t, g) => t + (g.F * g.sd) ** 2, 0)) : 1.645 * vx * (T.kind === "basic" ? (T.opt.basicRangeK ?? OPT.basicRangeK) : (T.opt.rangeK ?? OPT.rangeK)); // 进阶逐级测：各级独立
  let lo = (ex - hw) * k, hi = (ex + hw) * k;
  if (T.kind === "basic") { const q = curveSpread(bank, T); const m = 0.04 * ex * k; lo = ex * k - Math.max(m, q.q50 - q.q05); hi = ex * k + Math.max(m, q.q95 - q.q50); } // 至少 ±4% // 基础测试：范围按「哪些曲线和作答（及上次结果）对得上」算，不再把各级误差硬加起来
  const out = { alg: ALGORITHM, kind: T.kind, est: Math.round(ex * k), lo: Math.max(0, Math.round(lo)), hi: Math.min(B.total, Math.round(hi)), prior: T.prior ? Math.round(T.prior.est) : null, total: B.total, a: A, ext: B,
    segs, th: { a: T.th.a.map(x => +x.toFixed(4)), b: T.th.b.map(x => +x.toFixed(4)) }, cv: T.cv.map(x => +x.toFixed(4)), guess: +guessRate(T).toFixed(3), fastShare: +(T.fast / Math.max(1, T.n)).toFixed(3),
    low: isLow(T), n: T.n, used: T.used, unsure: T.unsure, sec: Math.round(T.sec) };
  if (T.units) { // 每个单位：p 和它包含的题库项（scorer 按项查单位；按词频分的单位也记最后一项的排名）
    out.units = T.units.map(u => ({ last: u.last, N: u.wt, p: +moments(postW(u.m0, u.cnt, T.th, T.opt)).mean.toFixed(4) }));
    out.unitOfItem = {}; T.units.forEach((u, i) => { for (const w of u.ws) out.unitOfItem[w] = i; });
    // 空单位（项都被前面的单位占走）：用前一个非空单位的估计
    for (let i = 0; i < T.units.length; i++) if (!T.units[i].ws.length && i > 0) out.units[i].p = out.units[i - 1].p;
  }
  return out;
}

// ---------- 用结果给词打分（记录里只存结果，不存测验状态）----------
// 英语筛除专用。题库外的词头沿用同一份 BNC/COCA 排名，不混用学习词典的 rank。
// 只把补充查询交给 removeStats / removable，不改变题库、测验记录指纹或词库测试的分组。
export function removalLookup(bank, rows, members) {
  const extra = new Map();
  for (const [w, r, lv] of rows) {
    const seg = bank.segs[lv - 1];
    if (!seg || !Number.isInteger(r) || r < seg.a || r > seg.b || r >= seg.a + seg.full) continue;
    extra.set(w, { w, r });
  }
  for (const [head, words] of members || []) {
    const it = extra.get(head);
    if (it) for (const w of words) if (!extra.has(w)) extra.set(w, it);
  }
  return w => bank.itemOf(w) || extra.get(w) || null;
}

// rec = result(...) 再加 log（[[项, 结果, 秒]]）；itemOf(词) → 题库项（{w, r}）或 null
// 返回 { neg:Set(答错/不确定/不认识的项), unitP(词) → 单位估计认识率（筛除用）, wordP(词) → 这个词的 p（#75 选词用，按曲线在单位内微调）}
export function scorer(rec, itemOf) {
  const neg = new Set(), pos = new Set(); for (const [w, o] of rec.log || []) { if (o !== 0) neg.add(w); else if (!itemOf(w)?.leak) pos.add(w); } // 易猜题答对不算「确认认识」
  // 词库测试的记录：项在哪个单位就用哪个单位；词库测试没考到的项（不在词库里）退回按段。进阶/基础：按段
  const unitOf = it => { if (rec.units && rec.unitOfItem && Object.hasOwn(rec.unitOfItem, it.w)) { const i = rec.unitOfItem[it.w]; return { p: rec.units[i].p, i, kind: "u" }; }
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
// 英语：从题库的干扰项池（item.d）里随机抽；日语、韩语没有固定干扰项，按下面的规则现抽
// 干扰项（教研 2026-12-13）：同一句式（frame）、同词性、上下 3 级（段）以内的其他项的 sense；不够 6 个候选放宽到 5 级；再凑不齐用同词性、上下 5 级的
// 都要和正确项、彼此之间不重叠（core.overlaps：义项有包含关系算重叠），和正确项完全相同的不要
// field = "sense"（意思题）或 "read"（日语读音题）。返回 { opts:[4 个], right } 或 null（凑不齐）
// 选项只显示中文释义，去掉开头的词性缩写（adj. n. v. …；创始人 2026-12-16）。题库 en-test.json 不改，出题时去
export const noPos = x => (typeof x === "string" ? x.replace(/^[a-z]+\.(\s*&\s*[a-z]+\.)?\s*/, "") : x);
export function options(bank, item, r, field = "sense") {
  const right0 = item[field]; if (!right0) return null; const right = field === "sense" ? noPos(right0) : right0;
  // 题库给的干扰项池（item.d = [d1, d2, 补充]，合起来 6～10 个，创始人 2026-12-17 定：每题固定 10 个，排名 12,000 以后 6 个）：
  // 每次从池里随机抽 3 个，不再固定成两组；抽到不合格的（去掉词性后和正确项相同或重叠、和已抽到的相同或重叠）跳过换下一个，凑不满 3 个这题跳过
  if (field === "sense" && item.d) {
    const ds = [];
    for (const x of shuffle(item.d.flat().filter(Boolean), r)) {
      const v = noPos(x); if (!v || v === right || overlaps(right, v) || ds.some(d => d === v || overlaps(d, v))) continue;
      ds.push(v); if (ds.length === 3) break;
    }
    if (ds.length < 3) return null;
    return { opts: shuffle([right, ...ds], r), right };
  }
  const s0 = segOf(item.r); const ds = [];
  const val = x => (field === "sense" ? noPos(x[field]) : x[field]);
  const ok = x => x.w !== item.w && val(x) && val(x) !== right && (field === "read" || x.pos === item.pos)
    && !(field === "sense" ? overlaps(right, val(x)) : false) && !ds.some(d => d === val(x) || (field === "sense" && overlaps(d, val(x))));
  const near = k => bank.list.filter(x => Math.abs(segOf(x.r) - s0) <= k);
  const same = k => near(k).filter(x => x.frame === item.frame && x.pos === item.pos && x.w !== item.w);
  const tries = field === "sense" && item.frame
    ? [same(3).length >= 6 ? same(3) : same(5), near(5)] // 教研 2026-12-13：同句式上下 3 级不够 6 个放宽到 5 级；虚词凑不出同句式的退回同词性上下 5 级
    : field === "read" ? [near(1).filter(x => Math.abs(x.read.length - right.length) <= 1), near(3)] : [near(3)];
  for (const pool of tries) { for (const x of shuffle(pool.slice(), r)) { if (ds.length >= 3) break; if (ok(x)) ds.push(val(x)); } if (ds.length >= 3) break; }
  if (ds.length < 3) return null;
  return { opts: shuffle([right, ...ds], r), right };
}
void terms;

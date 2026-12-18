// 单词go 的出题和词汇量（创始人 2026-12-17：每 10 个新词里 3～5 个不认识或不确定；词尽量是最常用的；每 10 题里一两道用来测词汇量边界。
// 2026-12-18 补：边界题只在最初 200 道题里出，之后 10 个全按词汇量出学习词，照样平均 3～5 个不认识）。
// 2026-12-18 再补：最初 200 道题是摸底，基础、进阶两步做完后剩下的题全部用来测词汇量（全是边界题）；过了 200 道才开始出学习词。
// 不带隐藏状态：每次调用只看传进来的作答，关掉 App 再打开不用重放。
//
// 用法（wordgo.js 的「单词go」段）：
//   const first = firstAnswers(测试记录, go.alog); 每个词的第一次作答（摸底的题也算，复习不算）：Map 词 → o
//   const S = build(bank, first, { cls, can });
//   const probeAt = startGroup(S, rnd, k);        一组开始时定：这一组第几个新词是边界题（从 0 数）；最初 GO.probeUntil 道题以内的位置全是（GO.probeFill），过了以后返回 []
//   const x = pick(S, { k, bad, probeAt, maxRank }, rnd);  k = 这一组已经答了几个新词，bad = 其中没答对的个数；返回 { w, probe, lv, cl } 或 null（没有词可出）
//     maxRank（可不传）：大于 0 时学习词只出名次在它以内的词（单词挑战「一年万词」传 10000，只学前 10,000 名）；边界题是量词汇量用的，不受它限制
//   const r = estimate(S, { known });             { est, lo, hi, total, segs, cv, blocks }，字段和 vocab-test-v21.js 的 result 对得上
// o：0 答对 / 1 答错 / 2 不确定 / 3 不认识 / 4 太简单（算认识）
// cls(词) → 0 考试词表里的词 / 1 词表以外的词，两类分开算认识率；不传 = 全部当一类
// can(题库项) → 这个词现在能不能出；不传 = 不是易猜题就能出
// 题库项的 nv = 1：不计词汇量的词（见下面「不计词汇量的词」）
//
// 认识率怎么算：按名次每 GO.cell 名一格，认识率 =（答对 − 答错 ÷ 3）÷ 这一格出过的词数；规定认识率随名次只降不升，
// 后一格不比前一格低就合起来算一个认识率（合起来的叫一段）；没出过题的格跟离它最近的一段一样。
// 最后一段管着后面所有没出过题的词：这些名次上答过的题不够 GO.tailMin 道时，缺几道就按前一段的认识率补几道。
// 为什么格子比一级（1,000 名）细：学习词是从最常用的往下出的，一级里先出的那部分比剩下的容易，整级合着算会把剩下的词估高。
// 词表以外的词：按级（1,000 名）算，每一级先借同级词表里的认识率（分量相当于 GO.lend 道题），自己的作答多了以后以自己的为准。
//
// 范围怎么算（2026-12-18 改，创始人卡片选「放宽约四分之一」）：范围说的是「换一批题再测一次，这个数会差多少」。一道题的得分有三种：答对 +1、没选 0、选错 −1/3。
// 原来把每道题当成只有认识 / 不认识两种结果来算这个差，选错的题带来的晃动没算进去，范围偏窄（从零摸底 120 遍，写的是九成、实际只有约八成包住该有的数）。
// 现在每一段按实际得分的分散程度算（GO.guessVar），不比原来窄；词汇量的数、每段的认识率、边界题往哪里出都不变。
//
// 不计词汇量的词（创始人 2026-12-19 定；题库项带 nv = 1，现在是 topside、pussycat 这类两个常用词拼起来、一看就懂的合成词）：
// 拿它们的对错判断词汇量会判高，所以摸底不出（基础、精确两步在 vocab-test-v21.js 里抽题时避开；这里边界题不抽，最初 probeUntil 道以内的学习词也不出）；
// 算认识率和词汇量时不用它们的作答（答过也当成没出过题的词，照所在那一格的认识率算）；学习词照常可以出。

export const GO = {
  cell: 250, // 考试词表里的词：认识率每多少名算一格（要能整除 1,000）
  tailMin: 10, // 最后一段不够这么多题：缺几道，就按前一段的认识率补几道
  lend: 1, // 词表以外的词每级借来的分量（相当于几道题）
  group: 10, // 一组几个新词
  probes: 2, // 一组几道边界题（probeFill 关着、或 probeUntil 是 0 时才用得上）
  probeUntil: 200, // 边界题只在最初这么多道题里出，过了以后一组 10 个全是学习词（创始人 2026-12-18：「边界题仅会在最初的两百道题出，在两百道题之后就开始根据用户的词汇量来出题」）。题数 = 传进来的第一次作答的个数（摸底的题也算）。0 = 不限
  probeFill: true, // 最初 probeUntil 道题里，摸底两步做完后剩下的题全部是边界题，这一段不管一组里已经错了几个（创始人 2026-12-18 卡片选「全部用来测词汇量」：这一段每 10 道平均 5.7 个不认识，做满 200 道时范围约上下 690；原来每组 2 道时约上下 920）。false = 这一段也是一组 probes 道边界题、其余学习词
  one: 0, // 大于 0 时：范围收到上下这么多以内，边界题减到一组 1 道（现在没开）
  far: 0.25, farShare: 0, // 边界题不加限制（创始人 2026-12-18 卡片选「都换，14,000 名以后不少出」）。开关留着：farShare 写大于 0 的数时，认识率不到 far 的段（认识不到四分之一的地方）边界题合起来最多占 farShare
  target: 4, lo: 3, hi: 5, // 一组里没答对的个数：瞄准几个、最少几个、最多几个
  tMin: 0.03, tMax: 0.75, // 学习词「不认识的可能」最低、最高瞄到多少
  skip: 0.25, // 学习词不从最前面出：名次在「现在的词汇量 × 这么多」以内的格子跳过（词汇量 6,500 时是前 1,500 名，这些词几乎都认识，不出 the、and 这种词）
  near: 0.04, // 找格子时，和最接近的差在这么多以内就算一样，取名次靠前的
  z: 1.645, // 范围按九成算
  guessVar: true, // 范围算进「选错倒扣三分之一分」带来的晃动（创始人 2026-12-18 卡片选「放宽约四分之一」：摸底结束时范围平均从上下 648 变成上下 807，十次里约九次包住实际的词汇量；词汇量的数不变）。false = 原来的算法（每道题当成只有认识 / 不认识两种结果）
};
// 一组的题数可以不是 10（创始人 2026-12-19 定，Issue #153：学新词阶段每组可选 10 / 20 / 30 题，摸底期间固定 10）。
// prmFor(n) = 一组 n 个新词时用的参数：一组里没答对的个数（瞄准几个、最少几个、最多几个）和边界题的道数按 n ÷ 10 放大
//（20 题：瞄准 8 个、6～10 个、边界题 4 道；30 题：12 个、9～15 个、6 道），别的规则不动。n 是 10、不传、不是正数时就是 GO 本身。
// 用法：build(bank, first, { prm: prmFor(n) })。算词汇量和范围不读这几项，所以词汇量不随每组题数变
export function prmFor(n, base = GO) {
  n = Math.round(+n); if (!(n > 0) || n === base.group) return base;
  const f = n / base.group;
  return { ...base, group: n, target: base.target * f, lo: base.lo * f, hi: base.hi * f, probes: Math.round(base.probes * f) };
}
const SEG = 1000;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const sig = x => 1 / (1 + Math.exp(-x));

// 每个词的第一次作答。recs = 还算数的测试记录（wgv：obs 是自己出的题，pre 是进阶算进来的基础题；每行「词<Tab>结果<Tab>秒…」），
// alog = 单词go 自己记的第一次作答 [[词, o, 秒, …], …]（按先后）。同一个词出现几次只留最早的一次：记录按做完的时间排，单词go 的排在记录后面
export function firstAnswers(recs, alog = []) {
  const m = new Map();
  const add = (w, o) => { if (w && Number.isFinite(o) && !m.has(w)) m.set(w, o); };
  const rows = t => String(t || "").split("\n").filter(Boolean).map(l => l.split("\t"));
  for (const r of (recs || []).slice().sort((x, y) => (x.completedAt || 0) - (y.completedAt || 0))) { for (const c of rows(r.pre)) add(c[0], +c[1]); for (const c of rows(r.obs)) add(c[0], +c[1]); }
  for (const x of alog || []) add(x[0], +x[1]);
  return m;
}

// 只降不升：从前往后，后一段不比前一段低就并起来（一样高的也并，题数合在一起算）。rows = [{ i 第几格, s 认识的个数, n 题数, q 各题得分的平方和（答对 1、选错 1/9；算范围用，可不给） }]
const join = (z, y) => ({ a: z.a, b: y.b, s: z.s + y.s, n: z.n + y.n, q: (z.q || 0) + (y.q || 0) });
function pool(rows) {
  const st = [];
  for (const x of rows) {
    st.push({ a: x.i, b: x.i, s: x.s, n: x.n, q: x.q || 0 });
    while (st.length > 1 && st.at(-1).s * st.at(-2).n >= st.at(-2).s * st.at(-1).n) { const y = st.pop(), z = st.pop(); st.push(join(z, y)); }
  }
  return st;
}
const rateOf = b => (b.n > 0 ? clamp(b.s / b.n, 0, 1) : 0.5);
// 「认识率可能差多少」：题越少差得越多；后一段不会比前一段高，所以用前一段的数封顶。
// se = 把每道题当成只有认识 / 不认识两种结果时的差法：边界题往哪里出按它（blockLoad 的 w），不动。
// sr = 算范围用的：按这一段实际得分的分散程度（得分平方的平均 − 认识率的平方；选错的题多，分数晃得厉害），不比 se 小。GO.guessVar 关着时 sr = se
function spread(st, prm = GO) {
  let cap = 1;
  for (const b of st) {
    b.p = rateOf(b); b.ps = Math.min(cap, (Math.max(0, b.s) + 0.5) / (b.n + 1)); cap = b.ps;
    const bin = b.ps * (1 - b.ps), m2 = ((b.q || 0) + 0.5) / (b.n + 1);
    b.se = Math.sqrt(bin / (b.n + 1)); b.sr = Math.sqrt((prm.guessVar ? Math.max(bin, m2 - b.ps * b.ps) : bin) / (b.n + 1));
  }
  return st;
}
// 考试词表里的词（或不分类时的全部词）：只用自己的作答，按格分段
function ownBlocks(nK, cells, num, prm, other, num2 = () => 0) {
  let st = pool(cells.filter(x => x.n > 0).map(x => ({ i: x.l, s: num(x), n: x.n, q: num2(x) })));
  if (!st.length) st = [{ a: 0, b: nK - 1, s: 0, n: 0 }];
  // 最后面题不够 tailMin 道的几段先合成一段（它管着后面所有没出过题的词，不能凭一两道题下结论）
  while (st.length > 1 && st.at(-1).n < prm.tailMin && st.at(-2).n < prm.tailMin) { const y = st.pop(), z = st.pop(); st.push(join(z, y)); }
  // 没出过题的格跟离它最近的一段（前后一样近跟前面的）；最前面的跟第一段，最后面的跟最后一段
  for (let k = 0; k < st.length - 1; k++) { const g = st[k + 1].a - st[k].b - 1; st[k].b += Math.floor((g + 1) / 2); st[k + 1].a = st[k].b + 1; }
  st[0].a = 0; st.at(-1).b = nK - 1;
  spread(st, prm);
  // 合完还不够 tailMin 道：缺几道，按前一段的认识率补几道（题够了就只看自己的）。够不够按这些名次上答过的全部题数（另一类词的也算）
  const t = st.at(-1); let d = prm.tailMin - t.n; if (other) for (let l = t.a; l <= t.b; l++) d -= other(l);
  if (st.length > 1 && d > 0) t.p = clamp((Math.max(0, t.s) + d * st.at(-2).p) / (t.n + d), 0, 1);
  return st;
}
// 词表以外的词：按级分段，每级加上借来的 lend 道题（认识率 = 同级词表里各格的平均），所以每级都有数
function lentBlocks(per, cells, num, ref, prm, num2 = () => 0) {
  const rows = [];
  for (let L = 0; L * per < cells.length; L++) { let s = 0, n = 0, r = 0, q = 0; for (let j = 0; j < per; j++) { const x = cells[L * per + j]; s += num(x); q += num2(x); n += x.n; r += ref(x.l) / per; } rows.push({ i: L, s: s + prm.lend * r, n: n + prm.lend, q: q + prm.lend * Math.max(0, r) }); } // 借来的那道题：得分当成同级的认识率
  const st = pool(rows); for (const b of st) { b.a *= per; b.b = (b.b + 1) * per - 1; }
  return spread(st, prm);
}
const blockAt = (bs, l) => bs.find(b => l >= b.a && l <= b.b);

export function build(bank, first, { cls = null, can = null, prm = GO } = {}) {
  const per = Math.round(SEG / prm.cell), nK = bank.segs.length * per, nC = cls ? 2 : 1; // per = 一级分几格，nK = 一共几格
  const kOf = r => Math.min(nK - 1, Math.floor((r - 1) / prm.cell));
  const cells = []; for (let l = 0; l < nK; l++) for (let c = 0; c < nC; c++) cells.push({ l, c, N: 0, n: 0, ok: 0, bad: 0, open: [], po: [] }); // open = 还能当学习词出的词，po = 其中还能当边界题出的（去掉不计词汇量的词）
  const at = (l, c) => cells[l * nC + c];
  const fm = first instanceof Map ? first : new Map(first);
  const usable = can || (it => !it.leak);
  for (const it of bank.list) { // bank.list 已按词频排好，所以每格的 open 也是从最常用的开始
    const x = at(kOf(it.r), cls ? (cls(it.w) ? 1 : 0) : 0); x.N++;
    const o = fm.get(it.w);
    if (o == null) { if (usable(it)) { x.open.push(it.w); if (!it.nv) x.po.push(it.w); } continue; }
    if (it.nv) continue; // 不计词汇量的词：答过也不算进认识率和已答题数，留在「没出过题的词」里（不会再出）
    x.n++; if (o === 0 || o === 4) x.ok++; else if (o === 1) x.bad++;
  }
  // 这一级的词族比题库里的行多（旧题库）：多出来的平摊到这一级各格，算进词表以外的词
  bank.segs.forEach((s, L) => { let rows = 0; for (let j = 0; j < per; j++) for (let c = 0; c < nC; c++) rows += at(L * per + j, c).N; const extra = (s.full ?? rows) - rows; if (extra > 0) for (let j = 0; j < per; j++) at(L * per + j, nC - 1).N += extra / per; });
  for (const x of cells) { x.U = Math.max(0, x.N - x.n); x.k = Math.max(0, x.ok - x.bad / 3); }
  const byC = c => cells.filter(x => x.c === c);
  const kn = x => x.ok - x.bad / 3, okN = x => x.ok, kn2 = x => x.ok + x.bad / 9; // kn2 = 各题得分的平方和（算范围用）
  // p = 认识率（扣掉猜对的，算词汇量用），q = 答对率（她看到的会 / 不会，出题用）
  const other = nC > 1 ? l => at(l, 1).n : null;
  const bp = [ownBlocks(nK, byC(0), kn, prm, other, kn2)], bq = [ownBlocks(nK, byC(0), okN, prm, other)];
  if (nC > 1) { bp.push(lentBlocks(per, byC(1), kn, l => blockAt(bp[0], l).p, prm, kn2)); bq.push(lentBlocks(per, byC(1), okN, l => blockAt(bq[0], l).p, prm)); }
  for (const x of cells) { x.p = blockAt(bp[x.c], x.l).p; x.q = blockAt(bq[x.c], x.l).p; }
  let est = 0; for (const x of cells) est += x.k + x.U * x.p; // 现在的词汇量（不带 App 里另外确认认识的词）
  return { bank, prm, per, nK, nC, kOf, cells, at, bp, bq, first: fm, cls, est };
}

// 每一段「没出过的词族数 × 认识率可能差多少」
function blockLoad(S, c, b) { let U = 0, open = 0; for (let l = b.a; l <= b.b; l++) { const x = S.at(l, c); U += x.U; open += x.po.length; } return { U, open, w: U * b.se }; } // open = 这一段还能当边界题出的词数

export function estimate(S, { known = null } = {}) {
  const { bank, prm } = S; let est = S.est, v = 0;
  const blocks = []; // 每一段：c 类，a～b 名次，n 题数，p 认识率，U 没出过的词族数，sd 这一段让词汇量上下差多少
  for (let c = 0; c < S.nC; c++) for (const b of S.bp[c]) { const { U } = blockLoad(S, c, b); const vr = U * U * b.sr * b.sr + U * b.ps * (1 - b.ps); v += vr; blocks.push({ c, a: b.a * prm.cell + 1, b: (b.b + 1) * prm.cell, n: +b.n.toFixed(1), p: +b.p.toFixed(4), U: Math.round(U), sd: Math.sqrt(vr) }); }
  // known = App 里确认认识的词（创始人定的是复习间隔到 7 天的；传哪些由调用方定）：第一次没答对的加 1（原来不会、后来学会）；没出过题的，把按认识率算的那部分补成 1
  let learned = 0;
  if (known) for (const w of known) { const it = bank.by.get(w); if (!it) continue; const o = it.nv ? null : S.first.get(w); if (o === 0 || o === 4) continue; const x = S.at(S.kOf(it.r), S.cls ? (S.cls(w) ? 1 : 0) : 0); if (o == null) est += 1 - x.p; else { est += 1; learned++; } } // 不计词汇量的词不看第一次作答，当成没出过题的词
  const total = bank.totalFull ?? bank.total, hw = prm.z * Math.sqrt(v);
  const segs = bank.segs.map((s, L) => { // 给记录用：每级一行
    let U = 0, up = 0, k = 0, n = 0, vv = 0, N = 0;
    for (let j = 0; j < S.per; j++) for (let c = 0; c < S.nC; c++) { const l = L * S.per + j, x = S.at(l, c), b = blockAt(S.bp[c], l); U += x.U; up += x.U * x.p; k += x.k; n += x.n; N += x.N; vv += (x.U * b.sr) ** 2; }
    const p = U ? up / U : n ? k / n : 0;
    return { a: s.a, b: s.b, N: s.ws.length, F: s.full ?? s.ws.length, n, p: +p.toFixed(4), sd: +(U ? Math.sqrt(vv) / U : 0).toFixed(4), all: N ? (k + up) / N : 0 };
  });
  return { est: Math.round(est), lo: Math.max(0, Math.round(est - hw)), hi: Math.min(total, Math.round(est + hw)), hw: Math.round(hw), total, learned, segs, cv: fitCv(bank, segs), blocks };
}
// 给记录用的两个数的曲线 [位置, 陡度]（和 V21.curveAt 同一个式子），按各级的认识率拟合；别处按曲线在一级里微调时用
function fitCv(bank, segs) {
  const pts = segs.map((s, i) => [Math.log(bank.mid[i]), s.all, s.F]).filter(x => x[2] > 0);
  const loss = (mu, k) => { let t = 0; for (const [lr, y, w] of pts) t += w * (y - (0.002 + 0.996 * sig(k * (mu - lr)))) ** 2; return t; };
  let best = [Infinity, Math.log(3000), 1.5];
  for (let mu = Math.log(150); mu <= Math.log(80000); mu += 0.1) for (let k = 0.5; k <= 6; k += 0.25) { const l = loss(mu, k); if (l < best[0]) best = [l, mu, k]; }
  const [, m0, k0] = best;
  for (let mu = m0 - 0.1; mu <= m0 + 0.1; mu += 0.01) for (let k = Math.max(0.3, k0 - 0.25); k <= k0 + 0.25; k += 0.025) { const l = loss(mu, k); if (l < best[0]) best = [l, mu, k]; }
  return [+best[1].toFixed(4), +best[2].toFixed(4)];
}

// 边界题出在哪：每一段的「没出过的词族数 × 认识率可能差多少」当分量，分量越大越容易抽中；段里随机一个能出的词
function probeLoads(S) {
  const out = [], prm = S.prm;
  for (let c = 0; c < S.nC; c++) for (const b of S.bp[c]) { const x = blockLoad(S, c, b); if (x.open && x.w > 0) out.push({ c, b, w: x.w, open: x.open }); }
  if (prm.farShare > 0) { // 几乎都不认识的段合起来超过 farShare：按比例压到正好 farShare（别的段都没词可出时不压）
    let F = 0, R = 0; for (const x of out) if (x.b.p < prm.far) F += x.w; else R += x.w;
    if (R > 0 && F > prm.farShare * (F + R)) { const k = prm.farShare * R / ((1 - prm.farShare) * F); for (const x of out) if (x.b.p < prm.far) x.w *= k; }
  }
  return out;
}
// 一道边界题预计没答对的可能
function probeMiss(S, loads) {
  const W = loads.reduce((t, x) => t + x.w, 0); if (!W) return 0.8;
  let e = 0;
  for (const x of loads) { let u = 0; for (let l = x.b.a; l <= x.b.b; l++) { const y = S.at(l, x.c); u += y.po.length * (1 - y.q); } e += x.w / W * u / x.open; }
  return e;
}
// 一组开始：这一组第几个新词是边界题。k = 这一组已经答了几个新词（摸底在一组中间做完时不是 0）
// 这一组第 j 个新词（从 0 数）是整个第「已有的第一次作答数 − k + j + 1」道题：到了 probeUntil 道以后的位置不出边界题，位置不够就少出，一个都不剩就返回 []
// probeFill 开着时：probeUntil 道以内的位置全是边界题（不抽位置，也不用随机数）
export function startGroup(S, rnd, k = 0) {
  const prm = S.prm, room = prm.probeUntil > 0 ? clamp(prm.probeUntil - (S.first.size - k), 0, prm.group) : prm.group;
  if (prm.probeFill && prm.probeUntil > 0) return Array.from({ length: room }, (_, i) => i); // 全部用来测词汇量：还没到 probeUntil 道的位置都是边界题
  const n = Math.min(room, prm.one > 0 && estimate(S).hw <= prm.one ? Math.min(1, prm.probes) : prm.probes);
  const a = new Set(); while (a.size < n) a.add(Math.floor(rnd() * room));
  return [...a].sort((x, y) => x - y);
}
// 下一个新词。g = { k: 这一组已答几个新词, bad: 其中没答对的个数, probeAt: startGroup 给的位置, maxRank: 学习词的名次上限（可不传，0 或不传 = 不限） }
export function pick(S, g, rnd) {
  const prm = S.prm, loads = probeLoads(S), W = loads.reduce((t, x) => t + x.w, 0);
  const lvOf = w => Math.floor((S.bank.by.get(w).r - 1) / SEG);
  const full = g.bad >= prm.hi; // 没答对的已经到上限：这一组不再出边界题，剩下的出基本都认识的词（摸底那一段全是边界题时不管这个）
  // 这一组开始前已有 n0 道题，所以这一组头 room 个位置还在最初 probeUntil 道题以内，往后的位置不出边界题（startGroup 定位置时已经照这个定，这里再把一道关：一组做到一半才换规则时，原来定的位置可能对不上）
  const n0 = S.first.size - g.k, room = prm.probeUntil > 0 ? clamp(prm.probeUntil - n0, 0, prm.group) : prm.group;
  const fill = !!prm.probeFill && prm.probeUntil > 0; // 摸底那一段全部用来测词汇量：头 room 个位置都是边界题，不看 g.probeAt，也不看这一组已经错了几个
  const at = fill ? (W > 0 ? Array.from({ length: room }, (_, i) => i) : []) : prm.probeUntil > 0 ? g.probeAt.filter(i => i < room) : g.probeAt;
  if (at.includes(g.k) && (fill || !full) && W > 0) {
    let r = rnd() * W, x = loads[0]; for (const y of loads) { x = y; r -= y.w; if (r <= 0) break; }
    let i = Math.floor(rnd() * x.open);
    for (let l = x.b.a; l <= x.b.b; l++) { const ws = S.at(l, x.c).po; if (i < ws.length) return { w: ws[i], probe: 1, lv: lvOf(ws[i]), cl: x.c }; i -= ws.length; }
  }
  // 学习词：先算这一题该瞄准多大的「不认识的可能」
  const eP = probeMiss(S, loads), nP = at.length;
  const pr = full && !fill ? 0 : at.filter(i => i > g.k).length, ls = Math.max(1, prm.group - g.k - pr); // 后面还有几道边界题、几个学习词（含这一个）
  const t0 = clamp((prm.target - nP * eP) / Math.max(1, prm.group - nP), prm.tMin, prm.tMax); // 平时瞄准的
  const proj = g.bad + pr * eP + ls * t0; // 照平时出下去，这一组预计几个没答对
  const t = clamp(proj > prm.hi ? (prm.hi - g.bad - pr * eP) / ls : proj < prm.lo ? (prm.lo - g.bad - pr * eP) / ls : t0, prm.tMin, prm.tMax);
  // 能出学习词的格子：跳过最前面几乎都认识的那一截（都出完了才回头出）
  // g.maxRank 大于 0 时只算名次在它以内的词：一格里出的是最常用的那个没出过的词（open[0]），它超了这一格就不出；上限以内没有词可出就返回 null，不往上限以外找
  // 这一题还在最初 probeUntil 道以内（摸底）：学习词也不出不计词汇量的词，用 po；过了以后用 open，不计词汇量的词照常出
  const ws = prm.probeUntil > 0 && g.k < room ? x => x.po : x => x.open;
  const r0 = x => S.bank.by.get(ws(x)[0]).r;
  const cap = g.maxRank > 0 ? g.maxRank : Infinity, has = x => ws(x).length > 0 && r0(x) <= cap;
  const l0 = Math.floor(S.est * prm.skip / prm.cell);
  let cs = S.cells.filter(x => has(x) && x.l >= l0);
  if (!cs.length) cs = S.cells.filter(has);
  if (!cs.length) return null;
  // 找「不认识的可能」最接近的格子；差不多接近的取名次最靠前的，出它里面最常用的没出过的词
  let dmin = Infinity; for (const x of cs) dmin = Math.min(dmin, Math.abs(1 - x.q - t));
  let best = null;
  for (const x of cs) if (Math.abs(1 - x.q - t) <= dmin + prm.near && (!best || r0(x) < r0(best))) best = x;
  return { w: ws(best)[0], probe: 0, lv: lvOf(ws(best)[0]), cl: best.c, t: +t.toFixed(3) };
}

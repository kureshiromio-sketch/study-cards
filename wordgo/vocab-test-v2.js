// 单词go 词汇量测评 V2（M1：纯算法，未接入界面和数据）
// 依据：词汇量测评 V2.0 任务书第 3–5 节。V1（core.js 的 newTest/nextTestItem/estimate）原样保留，供回归和对比。
//
// 模型（分层，网格积分）：
//   q_b = sigmoid(-s * BoxCox(rank_b / V50, λ))     V50 = e^theta = 认识率 50% 处的词频排名，s > 0 为趋势斜率
//         λ = 0 时就是任务书的 sigmoid(s * (theta - ln rank_b))；λ ∈ {0, 0.5, 1} 等权边际化（模拟发现只用 λ=0 时低词汇量偏高）
//   p_b | theta,s,kappa ~ Beta(kappa*q_b, kappa*(1-q_b))   各段可以偏离趋势（kappa 越小偏离越自由）
//   V = sum_b N_b * p_b                              N_b = 该段实际可抽词数（不是区间跨度）
// 观测（每个真词一次联合观测，Z = 是否认识）：
//   自评认识 P(yes|Z=1)=u，误报 P(yes|Z=0)=v；抽查答对 P(ok|Z=1)=c1，P(ok|Z=0)=c0；答错和「不确定」合并为未通过
//   抽查与否只取决于已观测的自评和预先决定的抽查标记，与 Z 无关，所以似然里抽查概率可以约掉
// v 在网格上边际化；假词只做质量指标，不进似然，也不做全局扣分。
// 所有随机都由种子决定：同一状态 + 同样回答 → 同样题序、抽查、结果。状态是纯数据，可以存起来续做。

export const ALGORITHM_VERSION = "v2.0-m1";
export const BANDS = [[1, 500], [501, 1000], [1001, 2000], [2001, 3000], [3001, 4000], [4001, 5000], [5001, 6000], [6001, 8000], [8001, 10000], [10001, 12000], [12001, 15000], [15001, 20000], [20001, 25000], [25001, 30000]];

// 初始实验参数（任务书第 3 节；都待模拟和教研确认）
export const MODES = {
  quick: { min: 20, max: 30, fakes: 5, verifyP: 0.25, probe: [0, 3, 6, 9, 12], perBandInit: 0, relTarget: 0.25, absFloor: 150, explore: 0.2 },
  full: { min: 60, max: 100, fakes: 11, verifyP: 0.5, probe: null, perBandInit: 2, relTarget: 0.15, absFloor: 150, explore: 0.2 },
};
// 先验与观测参数：按教研 M1 预注册草案（Issue #76 评论，2026-12-12）离散化。
//   theta = m = ln(V50)：[ln 200, ln 40000] 上均匀，30 个格点
//   s：对数正态（中位 2.5，σ 0.5）的 5 个等概率分箱中点；kappa：对数正态（中位 15，σ 0.7）的 3 个等概率分箱中点
//   v：Beta(2,8) 的 4 个等概率分箱中点（边际化）；u、c1、c0 固定在先验均值（草案允许，敏感性见模拟）
//   假词：和 v 独立，只做质量指标（fakePower = 0，不进似然）
export let PRIORS = defaultPriors();
export function defaultPriors() {
  return {
    theta: { from: Math.log(200), to: Math.log(40000), n: 20 },
    s: [1.317, 1.923, 2.5, 3.249, 4.745], sW: [1, 1, 1, 1, 1],
    kappa: [7.62, 15, 29.52], kappaW: [1, 1, 1],
    v: [0.0693, 0.1427, 0.2211, 0.3469], vW: [1, 1, 1, 1],
    lambda: [0, 0.5, 1], lambdaW: [1, 1, 1], // 趋势形状（M1 增加，待教研确认）：0 = 任务书原式，1 = 随排名线性
    eps: 0.02, // 局部偏离分量（M1 增加，待教研确认）
    u: 0.9, c1: 0.9, c0: 0.3, fakePower: 0,
    pGrid: 28, pMin: 0.001, samples: 3000,
  };
}
// 只给模拟器做敏感性分析用：换先验（界面不调用）
export function setPriors(patch) { PRIORS = { ...defaultPriors(), ...patch }; }

// ---------- 工具 ----------
function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
function mix(...xs) { let h = 2166136261; for (const x of xs) { h ^= x >>> 0; h = Math.imul(h, 16777619) >>> 0; h ^= h >>> 13; } return h >>> 0; }
const sig = x => 1 / (1 + Math.exp(-x));
// ln Γ（Lanczos），给 Beta 先验用
function lgamma(x) {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1; let a = c[0]; const t = x + g + 0.5; for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

// 正则化不完全 Beta 函数 I_x(a,b)（连分式，Lentz 法）。给每个 p 网格格子算 Beta 先验的准确质量：
// a 很小（趋势认为几乎不认识）时密度在 0 附近奇异，用格子中点密度会把质量错误地摊到整个网格上
function betacf(x, a, b) {
  const FP = 1e-300; let c = 1, d = 1 - (a + b) * x / (a + 1); if (Math.abs(d) < FP) d = FP; d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FP) d = FP; c = 1 + aa / c; if (Math.abs(c) < FP) c = FP; d = 1 / d; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < FP) d = FP; c = 1 + aa / c; if (Math.abs(c) < FP) c = FP; d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return h;
}
function betaInc(x, a, b, lnB) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const front = Math.exp(a * Math.log(x) + b * Math.log(1 - x) - lnB);
  return x < (a + 1) / (a + b + 2) ? front * betacf(x, a, b) / a : 1 - front * betacf(1 - x, b, a) / b;
}

// ---------- 测评总体 ----------
// pools[b] = [{w, rank}]（和 V1 同一套抽样规则得到的词）。返回每段 N、代表排名（池内排名中位数）和总体指纹
export function population(pools) {
  const seen = new Set(); const issues = [];
  const bands = BANDS.map(([a, b], i) => {
    const ok = [];
    for (const e of pools[i] || []) {
      if (!e || typeof e.w !== "string" || !Number.isFinite(e.rank) || e.rank < a || e.rank > b) { issues.push("bad-rank:" + (e && e.w)); continue; }
      if (seen.has(e.w)) { issues.push("dup:" + e.w); continue; }
      seen.add(e.w); ok.push(e);
    }
    const rs = ok.map(e => e.rank).sort((x, y) => x - y);
    const mid = rs.length ? rs[rs.length >> 1] : Math.round((a + b) / 2);
    return { a, b, N: ok.length, rankMid: mid, words: ok.map(e => e.w), sub: ok.filter(e => e.sub).map(e => e.w) }; // sub：带中考/高考标签的词（逐段确认时单独成一个单位）
  });
  let h = 2166136261; for (const b of bands) for (const w of b.words) for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619) >>> 0;
  return { bands, total: bands.reduce((s, b) => s + b.N, 0), hash: h.toString(16), issues };
}

// ---------- 网格（按总体缓存） ----------
const gridCache = new WeakMap();
function grid(pop) {
  let G = gridCache.get(pop); if (G && G.priors === PRIORS) return G;
  const P = PRIORS, J = P.pGrid, B = pop.bands.length;
  // p 网格按 logit 等距（两端 0.001/0.999），低认识率、高认识率的段也能分辨；cell = 每格在 p 上的宽度
  const L0 = Math.log(P.pMin / (1 - P.pMin)), edges = Float64Array.from({ length: J + 1 }, (_, j) => sig(L0 + (-2 * L0) * j / J));
  edges[0] = 0; edges[J] = 1;
  const p = Float64Array.from({ length: J }, (_, j) => sig(L0 + (-2 * L0) * (j + 0.5) / J));
  const cell = Float64Array.from({ length: J }, (_, j) => edges[j + 1] - edges[j]);
  const lp = p.map(Math.log), l1p = p.map(x => Math.log(1 - x));
  const hyp = [];
  const tw = P.thetaW || Array(P.theta.n).fill(1);
  const lam = P.lambda || [0], lamW = P.lambdaW || lam.map(() => 1);
  for (let t = 0; t < P.theta.n; t++) P.s.forEach((s, si) => P.kappa.forEach((k, ki) => lam.forEach((l, li) => hyp.push({ theta: P.theta.from + (P.theta.to - P.theta.from) * t / (P.theta.n - 1), s, k, l, lw: Math.log(tw[t] * P.sW[si] * P.kappaW[ki] * lamW[li]) }))));
  const H = hyp.length;
  // pmf[h][b][j]：Beta(kq, k(1-q)) 在 p 网格上的离散化（归一）
  const pmf = new Float64Array(H * B * J);
  hyp.forEach((hp, h) => pop.bands.forEach((bd, b) => {
    // 趋势形状：z = Box-Cox(rank / V50, λ)；λ = 0 即任务书的 s·(ln V50 − ln rank)，λ = 1 为随排名线性的 logistic
    const x = bd.rankMid / Math.exp(hp.theta), zz = hp.l ? (x ** hp.l - 1) / hp.l : Math.log(x);
    const q = Math.min(1 - 1e-9, Math.max(1e-9, sig(-hp.s * zz)));
    const al = hp.k * q, be = hp.k * (1 - q), lnB = lgamma(al) + lgamma(be) - lgamma(al + be);
    const o = (h * B + b) * J; let prev = 0, z = 0;
    for (let j = 0; j < J; j++) { const cur = j === J - 1 ? 1 : betaInc(edges[j + 1], al, be, lnB); z += (pmf[o + j] = Math.max(0, cur - prev)); prev = cur; }
    // 局部偏离：每段以 eps 的先验概率不跟随趋势（均匀分布），让低频段的真实优势能被数据确认（任务书 5.1、A04）
    for (let j = 0; j < J; j++) pmf[o + j] = (1 - P.eps) * pmf[o + j] / z + P.eps * cell[j];
  }));
  G = { priors: PRIORS, p, edges, lp, l1p, hyp, H, B, J, pmf };
  gridCache.set(pop, G); return G;
}

// ---------- 观测统计 ----------
// 每段 4 类计数：no 自评不认识 / nv 认识未抽查（含抽查无法出题）/ ok 抽查答对 / bad 抽查答错或不确定
function counts(T) {
  const c = BANDS.map(() => ({ no: 0, nv: 0, ok: 0, bad: 0 }));
  let fy = 0, fn = 0;
  for (const a of T.ans) {
    if (a.fake) { a.yes ? fy++ : fn++; continue; }
    const x = c[a.band];
    if (!a.yes) x.no++; else if (a.ver === "correct") x.ok++; else if (a.ver === "wrong" || a.ver === "uncertain") x.bad++; else x.nv++;
  }
  return { c, fy, fn };
}
function bandLogLik(x, v, G, out) {
  const { u, c1, c0 } = PRIORS;
  for (let j = 0; j < G.J; j++) {
    const p = G.p[j];
    out[j] = x.no * Math.log(p * (1 - u) + (1 - p) * (1 - v)) + x.nv * Math.log(p * u + (1 - p) * v)
      + x.ok * Math.log(p * u * c1 + (1 - p) * v * c0) + x.bad * Math.log(p * u * (1 - c1) + (1 - p) * v * (1 - c0));
  }
  return out;
}

// ---------- 后验 ----------
// 对每个 k = (v 序号, 超参数 h) 和段 b：段边际似然 Z、p_b 条件后验的 1～3 阶矩（3 阶矩用于选题时的一步前瞻）
// 缓存在测验对象旁（WeakMap，不进存档）；每答一个真词只重算那一段
const postCache = new WeakMap();
function bandLik(G, x, v, out) {
  const tmp = bandLogLik(x, v, G, new Float64Array(G.J)); let mx = -Infinity; for (const t of tmp) if (t > mx) mx = t;
  for (let j = 0; j < G.J; j++) out[j] = Math.exp(tmp[j] - mx);
  return mx;
}
function computeBand(post, b) {
  const { G, nv } = post, { H, B, J } = G, P = PRIORS, lik = new Float64Array(J);
  for (let vi = 0; vi < nv; vi++) {
    const mx = bandLik(G, post.c[b], P.v[vi], lik);
    for (let h = 0; h < H; h++) {
      const o = (h * B + b) * J; let z = 0, m = 0, m2 = 0, m3 = 0;
      for (let j = 0; j < J; j++) { const w = G.pmf[o + j] * lik[j], p = G.p[j]; z += w; m += w * p; m2 += w * p * p; m3 += w * p * p * p; }
      z = z || 1e-300; const i = (vi * H + h) * B + b;
      post.logZ[i] = Math.log(z) + mx; post.M[i] = m / z; post.M2[i] = m2 / z; post.M3[i] = m3 / z;
    }
  }
}
function posterior(T, pop) {
  const G = grid(pop), P = PRIORS, { H, B } = G, nv = P.v.length;
  const cnt = counts(T);
  let post = postCache.get(T);
  const n = T.ans.length;
  if (post && post.G === G && post.n === n) return post;
  if (post && post.G === G && post.n === n - 1 && !P.fakePower) {
    const last = T.ans[n - 1]; post.n = n; post.c = cnt.c; post.fy = cnt.fy; post.fn = cnt.fn;
    if (!last.fake) { computeBand(post, last.band); finishPost(post, pop); }
    return post;
  }
  post = { G, nv, n, c: cnt.c, fy: cnt.fy, fn: cnt.fn, logZ: new Float64Array(nv * H * B), M: new Float64Array(nv * H * B), M2: new Float64Array(nv * H * B), M3: new Float64Array(nv * H * B) };
  for (let b = 0; b < B; b++) computeBand(post, b);
  finishPost(post, pop); postCache.set(T, post);
  return post;
}
// 汇总：各 k 的对数权重、给定 k 时 V 的均值和方差
function finishPost(post, pop) {
  const { G, nv } = post, { H, B } = G, P = PRIORS, K = nv * H;
  post.logw = new Float64Array(K); post.meanK = new Float64Array(K); post.varK = new Float64Array(K);
  for (let vi = 0; vi < nv; vi++) {
    const v = P.v[vi], fakeLL = P.fakePower ? P.fakePower * (post.fy * Math.log(v) + post.fn * Math.log(1 - v)) : 0;
    for (let h = 0; h < H; h++) {
      const k = vi * H + h; let lw = Math.log(P.vW[vi]) + fakeLL + G.hyp[h].lw, mean = 0, vr = 0;
      for (let b = 0; b < B; b++) { const i = k * B + b, N = pop.bands[b].N, m = post.M[i]; lw += post.logZ[i]; mean += N * m; vr += N * N * Math.max(0, post.M2[i] - m * m); }
      post.logw[k] = lw; post.meanK[k] = mean; post.varK[k] = vr;
    }
  }
  post.w = postWeights(post);
}
// V 的后验均值和方差（全方差公式：给定 k 时各段独立）。hyp = 对某一段的假设新观测（一步前瞻）
function vMoments(post, hyp) {
  const K = post.logw.length; let sw = 0, e1 = 0, e2 = 0;
  for (let k = 0; k < K; k++) {
    let w = post.w[k], mean = post.meanK[k], vr = post.varK[k];
    if (hyp) { w *= hyp.f[k]; mean += hyp.dMean[k]; vr += hyp.dVar[k]; }
    if (w < 1e-14) continue;
    sw += w; e1 += w * mean; e2 += w * (vr + mean * mean);
  }
  const mean = e1 / sw; return { mean, var: Math.max(0, e2 / sw - mean * mean), sw };
}
// 一步前瞻：段 b 多一个观测，似然乘上 alpha + beta*p（对 p 线性），用 1～3 阶矩精确更新
function lookahead(post, pop, b, yes) {
  const { G, nv } = post, { H, B } = G, P = PRIORS, K = nv * H, N = pop.bands[b].N;
  const f = new Float64Array(K), dMean = new Float64Array(K), dVar = new Float64Array(K);
  for (let vi = 0; vi < nv; vi++) {
    const v = P.v[vi]; const al = yes ? v : 1 - v, be = yes ? P.u - v : v - P.u;
    for (let h = 0; h < H; h++) {
      const k = vi * H + h, i = k * B + b; const m = post.M[i], m2 = post.M2[i], m3 = post.M3[i];
      const z = al + be * m; const nm = (al * m + be * m2) / z, nm2 = (al * m2 + be * m3) / z;
      f[k] = z; dMean[k] = N * (nm - m); dVar[k] = N * N * (Math.max(0, nm2 - nm * nm) - Math.max(0, m2 - m * m));
    }
  }
  return { f, dMean, dVar };
}
// Score(b) = Var(V|D) - E_y[Var(V|D,y)]，y = 自评认识/不认识（近似：不展开抽查结果）
function bandScores(T, pop, post, cur) {
  const out = [];
  for (let b = 0; b < post.G.B; b++) {
    if (!eligible(T, pop, b)) { out.push(-Infinity); continue; }
    let ev = 0;
    for (const yes of [true, false]) { const m = vMoments(post, lookahead(post, pop, b, yes)); ev += m.sw * m.var; } // m.sw = P(y|D)
    out.push(cur.var - ev);
  }
  return out;
}
function postWeights(post) {
  const n = post.logw.length; let mx = -Infinity; for (const x of post.logw) if (x > mx) mx = x;
  const w = new Float64Array(n); let s = 0; for (let k = 0; k < n; k++) s += (w[k] = Math.exp(post.logw[k] - mx)); for (let k = 0; k < n; k++) w[k] /= s; return w;
}
function eligible(T, pop, b) { return pop.bands[b].N > (T.used[b]?.length || 0); }

// ---------- 测验状态 ----------
// opts.max：只给模拟器做「匹配题量」对比用（界面不传）
export function newTestV2(mode, pop, fakes, seed, opts = {}) {
  const base = MODES[mode]; if (!base) throw new Error("unknown mode " + mode);
  const max = Math.max(1, Math.min(base.max, opts.max || base.max)), cfg = { ...base, max, min: Math.min(base.min, max) };
  const r = rng(mix(seed, 1));
  const fk = fakes.slice(); for (let i = fk.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [fk[i], fk[j]] = [fk[j], fk[i]]; }
  const nf = Math.min(cfg.fakes, fk.length);
  // 假词分散插在最少题数之内（不集中在结尾）：每个假词落在自己那一格里的随机位置
  const span = cfg.min - 1, pos = [];
  for (let i = 0; i < nf; i++) { const a = 1 + Math.floor(i * span / nf), b = 1 + Math.floor((i + 1) * span / nf); pos.push(a + Math.floor(r() * Math.max(1, b - a))); }
  // 初始探索顺序
  let init = [];
  if (cfg.perBandInit) { for (let k = 0; k < cfg.perBandInit; k++) for (let b = 0; b < BANDS.length; b++) init.push(b); }
  else init = cfg.probe.slice();
  return { v: 2, algorithmVersion: ALGORITHM_VERSION, populationHash: pop.hash, mode, seed: seed >>> 0, step: 0, ans: [], used: BANDS.map(() => []), fakes: fk.slice(0, nf), fakePos: pos, init, min: cfg.min, max: cfg.max, pending: null, done: false, stopReason: null };
}

// 取下一题。已有未答的题就原样返回（刷新不换题、不重新决定抽查）。null = 结束
export function nextItemV2(T, pop) {
  if (T.pending) return T.pending;
  if (T.done) return null;
  const cfg = MODES[T.mode]; const n = T.ans.length;
  const stop = shouldStop(T, pop); if (stop) { T.done = true; T.stopReason = stop; return null; }
  const r = rng(mix(T.seed, 2, n));
  let item;
  const fi = T.fakePos.indexOf(n);
  if (fi >= 0 && T.fakes.length > T.ans.filter(a => a.fake).length) item = { w: T.fakes[T.ans.filter(a => a.fake).length], fake: true };
  else {
    const b = chooseBand(T, pop, r); if (b < 0) { T.done = true; T.stopReason = "pool-exhausted"; return null; }
    const used = new Set(T.used[b]); const words = pop.bands[b].words;
    let w; for (let tries = 0; tries < 50 && (!w || used.has(w)); tries++) w = words[Math.floor(r() * words.length)];
    if (used.has(w)) w = words.find(x => !used.has(x)); // 池快用完时顺序找
    item = { w, band: b, verify: r() < cfg.verifyP };
  }
  item.n = n; T.pending = item; T.step++;
  return item;
}
function chooseBand(T, pop, r) {
  while (T.init.length) { const b = T.init.shift(); if (eligible(T, pop, b)) return b; }
  const ok = pop.bands.map((_, b) => b).filter(b => eligible(T, pop, b)); if (!ok.length) return -1;
  if (r() < MODES[T.mode].explore) return ok[Math.floor(r() * ok.length)]; // 探索性抽样
  const post = posterior(T, pop); const cur = vMoments(post);
  const sc = bandScores(T, pop, post, cur); let best = ok[0];
  for (const b of ok) if (sc[b] > sc[best]) best = b;
  return best;
}
// verify: "correct" | "wrong" | "uncertain" | "unavailable"（没法出合格题）| undefined（没抽查）
export function answerV2(T, item, selfYes, verify) {
  if (!T.pending || item !== T.pending && !(item && item.n === T.pending.n && item.w === T.pending.w)) return false; // 重复提交不计分
  const it = T.pending; T.pending = null;
  if (it.fake) T.ans.push({ w: it.w, fake: true, yes: !!selfYes });
  else {
    T.used[it.band].push(it.w);
    const ver = selfYes && it.verify ? (["correct", "wrong", "uncertain", "unavailable"].includes(verify) ? verify : "unavailable") : undefined;
    T.ans.push({ w: it.w, band: it.band, yes: !!selfYes, verifyPlanned: !!it.verify, ver });
  }
  return true;
}
function shouldStop(T, pop) {
  const cfg = MODES[T.mode]; const n = T.ans.length;
  if (n >= T.max) return "max";
  if (n < T.min || T.init.length) return null;
  if (T.ans.filter(a => a.fake).length < T.fakes.length) return null;
  const post = posterior(T, pop); const m = vMoments(post);
  const half = 1.645 * Math.sqrt(m.var);
  return half <= Math.max(cfg.relTarget * m.mean, cfg.absFloor) ? "precision" : null;
}

// ---------- 结果 ----------
const sdOf = a => { let m = 0; for (const x of a) m += x; m /= a.length || 1; let v = 0; for (const x of a) v += (x - m) ** 2; return Math.sqrt(v / (a.length || 1)); };
export function estimateV2(T, pop) {
  const post = posterior(T, pop); const { G, nv } = post, { H, B, J } = G;
  const w = post.w;
  const lik = new Float64Array(nv * B * J); for (let vi = 0; vi < nv; vi++) for (let b = 0; b < B; b++) bandLik(G, post.c[b], PRIORS.v[vi], lik.subarray((vi * B + b) * J, (vi * B + b + 1) * J)); const cdf = new Float64Array(w.length); let s = 0; for (let k = 0; k < w.length; k++) cdf[k] = (s += w[k]);
  const r = rng(mix(T.seed, 3, T.ans.length)); const S = PRIORS.samples;
  const Vs = new Float64Array(S), bandS = B ? Array.from({ length: B }, () => new Float64Array(S)) : [];
  const pc = new Float64Array(J); let vSum = 0;
  for (let i = 0; i < S; i++) {
    const u = r(); let lo = 0, hi = cdf.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    const k = lo, vi = Math.floor(k / H), h = k % H;
    let V = 0; vSum += PRIORS.v[vi];
    for (let b = 0; b < B; b++) {
      const o = (h * B + b) * J, l = (vi * B + b) * J; let acc = 0;
      for (let j = 0; j < J; j++) pc[j] = (acc += G.pmf[o + j] * lik[l + j]);
      const t = r() * acc; let j = 0; while (j < J - 1 && pc[j] < t) j++;
      const p = G.edges[j] + r() * (G.edges[j + 1] - G.edges[j]); // 格内均匀抖动
      bandS[b][i] = p; V += pop.bands[b].N * p;
    }
    Vs[i] = V;
  }
  const q = (arr, x) => { const a = Float64Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.floor(x * a.length))]; };
  const total = pop.total;
  const clamp = x => Math.max(0, Math.min(total, x));
  let est = clamp(q(Vs, 0.5)), lo = clamp(q(Vs, 0.05)), hi = clamp(q(Vs, 0.95));
  lo = Math.min(lo, est); hi = Math.max(hi, est);
  const { c, fy, fn } = post;
  const bands = pop.bands.map((bd, b) => {
    const x = c[b]; const n = x.no + x.nv + x.ok + x.bad;
    return { a: bd.a, b: bd.b, N: bd.N, n, yes: x.nv + x.ok + x.bad, ok: x.ok, bad: x.bad, p: +q(bandS[b], 0.5).toFixed(3), pm: +(bandS[b].reduce((a, x) => a + x, 0) / S).toFixed(4), psd: +sdOf(bandS[b]).toFixed(4), lo: +q(bandS[b], 0.05).toFixed(3), hi: +q(bandS[b], 0.95).toFixed(3), tested: n > 0 };
  });
  const reasons = [];
  const nf = fy + fn, verified = T.ans.filter(a => a.ver === "correct" || a.ver === "wrong" || a.ver === "uncertain");
  if (nf < 4) reasons.push("few-fakes");
  if (nf && fy / nf > 0.25) reasons.push("fakes-accepted");
  const vf = verified.filter(a => a.ver !== "correct").length; if (verified.length >= 5 && vf / verified.length > 0.4) reasons.push("verify-failed-often");
  const half = (hi - lo) / 2; const cfg = MODES[T.mode];
  if (half > Math.max(cfg.relTarget * est, cfg.absFloor)) reasons.push("imprecise");
  if (bands.filter(b => b.tested).length < (T.mode === "full" ? B : 3)) reasons.push("low-coverage");
  const quality = reasons.some(x => x === "fakes-accepted" || x === "verify-failed-often") ? "low" : reasons.length ? "fair" : "ok";
  const round = x => Math.round(x / 10) * 10;
  // 推断筛除资格（段级）：完整测试正常结束、质量不低、14 段都测过，且该段随机一个词不认识的后验期望 1 - E[p_b] ≤ SKIP.maxUnknown
  // （教研 #76 第一次正式评估后的调整：旧规则「5% 分位 ≥ 0.95」双重保守，覆盖率只有 0%～1.4%）。阈值用开发种子按「每格误筛 95% 上限 ≤ 5%」选定
  const gate = T.mode === "full" && T.done && quality !== "low" && !reasons.includes("low-coverage");
  const vMean = vSum / S; // 虚报率 v 的后验期望（随抽查结果更新）
  for (const b of bands) b.skip = false; // 只靠模型推断不筛除（教研 #76 方案 B：必须逐段确认，见 confirmUnits / confirmDecision）；skipOk 只留给模拟对比
  return {
    mode: T.mode, algorithmVersion: ALGORITHM_VERSION, populationHash: pop.hash, seed: T.seed,
    estRaw: est, loRaw: lo, hiRaw: hi, est: Math.min(total, round(est)), lo: Math.min(round(lo), round(est), total), hi: Math.min(total, Math.max(round(hi), round(est))),
    bands, fake: { y: fy, n: nf }, quality, qualityReasons: reasons,
    answered: T.ans.length, real: T.ans.filter(a => !a.fake).length, verifyClicks: verified.length, stopReason: T.stopReason,
    coverage: bands.filter(b => b.tested).length, skipGate: gate, vMean: +vMean.toFixed(4),
  };
}

// ---------- 逐词知识（供 #74 去除推测已掌握、#75 按认识率分档；M1 只给算法，不接界面） ----------
export const SKIP = { maxUnknown: 0.05, bandLo: null, vMax: null }; // 待开发种子选定：maxUnknown 段内不认识的期望上限；bandLo 附加的 5% 分位条件；vMax 虚报率后验期望上限（null = 不用）
export function skipOk(gate, b, vMean, S = SKIP) { return !!gate && b.N > 0 && 1 - b.pm <= S.maxUnknown && (S.bandLo == null || b.lo >= S.bandLo) && (S.vMax == null || vMean <= S.vMax); }
// res = estimateV2 的结果；T = 同一次测验；rank = 该词词频排名（不在测评总体里就传 null）
// 返回 { state, p, lo, hi, source, skip, reason }。没有证据时 state = "UNCERTAIN"、p = null，不编造概率
export function wordKnowledge(res, T, w, rank) {
  const a = T.ans.find(x => !x.fake && x.w === w);
  if (a) {
    if (!a.yes) return { state: "CONFIRMED_UNKNOWN", p: null, source: "test-self-no", skip: false, reason: "direct-negative" };
    // 单次四选一答对：正面证据，但还不能单独认定长期掌握（猜中率约 0.3），筛除资格待模拟和教研评审
    if (a.ver === "correct") return { state: "CONFIRMED_KNOWN", p: null, source: "test-verified", skip: false, reason: "direct-verified-pending-review" };
    if (a.ver === "wrong" || a.ver === "uncertain") return { state: "CONFIRMED_UNKNOWN", p: null, source: "test-verify-failed", skip: false, reason: "direct-negative" };
    return { state: "SELF_REPORTED_KNOWN", p: null, source: "test-self-yes", skip: false, reason: "self-report-only" };
  }
  const bi = rank == null ? -1 : BANDS.findIndex(([x, y]) => rank >= x && rank <= y);
  if (bi < 0) return { state: "UNCERTAIN", p: null, source: null, skip: false, reason: "outside-population" };
  const b = res.bands[bi];
  if (b.skip) return { state: "INFERRED_KNOWN", p: b.p, lo: b.lo, hi: b.hi, source: "band-model", skip: true, reason: "band-expected-unknown" };
  return { state: "UNCERTAIN", p: b.p, lo: b.lo, hi: b.hi, source: "band-model", skip: false, reason: res.skipGate ? "band-below-threshold" : "no-qualified-full-test" };
}

// ---------- 逐段确认（教研 #76 方案 B） ----------
// 确认单位：一个词频段里没测过的词；英语里带中考/高考标签的词单独成一个单位（sub）。
// 每个单位随机抽 CONFIRM.m 个没测过的词，只出四选一（带「不认识」），不先问认不认识。
// 判定：单位认识率的先验 = 该段测验后验（均值、标准差配成 Beta，集中度不超过 kMax，让确认数据说了算），
//   每题「通过」的概率 = p·c1 + (1 − p)·gq（gq = 不认识却选对的概率，在 gqBins 上边际化，均值约 0.15），
//   筛除条件：完整测验合格（gate）、虚报率后验均值 ≤ vMax、错题（含选「不认识」）< maxErr、且 1 − E[p | 确认] ≤ t。
export const CONFIRM = { m: 10, t: 0.05, maxErr: 2, kMax: 10, vMax: 0.15, preT: 0.25, maxUnits: 6, gqBins: [0.08, 0.12, 0.17, 0.28] };
export function confirmUnits(res, pop, tested = new Set(), C = CONFIRM) {
  // 值得确认的单位：段内没测过的词至少 m 个，且测验后不认识的期望 ≤ preT（明显不熟的段不浪费题）
  const out = [];
  if (!res || !res.skipGate || (C.vMax != null && res.vMean > C.vMax)) return out;
  res.bands.forEach((b, i) => {
    if (1 - b.pm > C.preT) return;
    const sub = new Set(pop.bands[i].sub || []);
    for (const isSub of [false, true]) {
      const words = pop.bands[i].words.filter(w => sub.has(w) === isSub && !tested.has(w));
      if (words.length >= C.m) out.push({ band: i, sub: isSub, words, prior: { pm: b.pm, psd: b.psd } });
    }
  });
  // 题量上限：最多确认 maxUnits 个单位，先确认词多的（同样题量筛掉的词最多）
  return out.sort((x, y) => y.words.length - x.words.length || x.band - y.band).slice(0, C.maxUnits ?? Infinity);
}
// answers：每题 true = 选对，false = 选错或「不认识」。返回 { mean, err, skip }
export function confirmDecision(prior, answers, C = CONFIRM, P = PRIORS) {
  const n = answers.length, k = answers.filter(Boolean).length, err = n - k;
  const mu = Math.min(0.999, Math.max(0.001, prior.pm)), v = Math.max(prior.psd ** 2, 1e-6);
  let kk = mu * (1 - mu) / v - 1; kk = Math.max(2, Math.min(C.kMax, kk));
  const a = mu * kk, b = (1 - mu) * kk, G = 400; let Z = 0, M = 0;
  for (let i = 0; i < G; i++) {
    const p = (i + 0.5) / G, lp = (a - 1) * Math.log(p) + (b - 1) * Math.log(1 - p);
    for (const gq of C.gqBins) { const q = p * P.c1 + (1 - p) * gq; const w = Math.exp(lp + k * Math.log(q) + err * Math.log(1 - q)); Z += w; M += w * p; }
  }
  const mean = Z > 0 ? M / Z : 0;
  return { mean, err, skip: n >= C.m && err < C.maxErr && 1 - mean <= C.t };
}

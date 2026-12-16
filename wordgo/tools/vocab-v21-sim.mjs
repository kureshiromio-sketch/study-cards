// 词汇量测评 V2.1 · M4 筛除实验（四选一题型 + 词族计数）。只用合成用户。
// 依据：教研预注册 #76 issuecomment-7649228935、补充二 issuecomment-7655665464（四选一作答者、作答时间、可信度条件），
//       创始人补充文件第 6 节（四选一 + 「不认识」「不确定」）、第 7 节（按词族计数），教研 12-13 的真值补充（派生词 5%）。
// 用法：node wordgo/tools/vocab-v21-sim.mjs --dir 结果目录 [--seedBase 1000] [--plan smoke|dev30|dev|full] [--only 正则] [--chunk 20]
//   每个格子分块写文件，已有的块跳过（机器重启后接着跑）。汇总用 vocab-v21-report.mjs。正式种子 20261213 只在代码冻结后跑一次。
//
// 词族：wordgo/data/en-families.json（build-families.mjs 生成）。测试只抽词族代表词；排名用词族排名（按代表词的词频从 1 重新编号）。
// 真值：按词族生成（用户类型的认识率是词族排名的函数）。词库里的词：屈折变化跟词族同认识；派生词在词族认识时有 5% 不认识（逐词独立），词族不认识时也不认识。
// 一次实验 = 一个模拟用户 × 一种作答者 × 一本词库：
//   每题：释义四选一 + 「不认识」「不确定」。观测分三类：答对 / 答错 / 没选（不认识或不确定，「不确定」另外计数）。
//   基础测试：V2 完整测验（现行算法）：选了选项 = V2 的「认识 + 抽查」，答对/答错 = 抽查对/错；没选 = 「不认识」；不出假词。
//   进阶测试：每个 BNC/COCA 级别（1000 个词族）一段，每轮给「段内词族数 × 段后验方差」最大的段 2 题；加测到 20/40/60/100 题各记一次结果。
//   词库测试：词库里的词按词族排名排序，每 100 个词一段（教育体系开：先按考试级别分组），段内抽不同的词族代表词；每段先 2 题，余下按方差分配；
//            100/200/300 题和产品题量（词库 4%，100～300）各记一次。
//   段估计：网格后验，先验 Beta(K0·m0, K0·(1−m0))，m0 由三类作答拟合的 logistic 曲线给（封顶 MCAP）；100 词段先验随 500 段分层更新。
//   作答参数：认识的词 [答对, 答错, 没选]、不认识的词 [猜对, 猜错, 没选]，每个用户用 EM 估计（弱先验），所以「答对」不直接当「认识」。
//   筛除：段后验均值 ≥ 门槛的段，整段去掉词库里的词；答错、选「不认识」或「不确定」的词族不去除。
//   可信度低（不开放一键筛除）：V2 质量为 low，或估计的「不认识时去猜」比例 ≥ 门槛，或作答过快（< fastSec 秒的题占 ≥ fastShare）。
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { cpus } from "node:os";
import * as C from "../core.js";
import * as V2 from "../vocab-test-v2.js";
import * as E from "../vocab-test-v21.js";

const root = new URL("../", import.meta.url);
const d = JSON.parse(readFileSync(new URL("data/en.json", root)));
const FAM = JSON.parse(readFileSync(new URL("data/en-families.json", root)));
// 题库范围外（出不了题）的可测词族：只用来算按级外推的真值（教研 2026-12-16）
const OOS = (() => { try { return JSON.parse(readFileSync(new URL("data/en-families-oos.json", root))).oos; } catch { return []; } })();
const fakesAll = JSON.parse(readFileSync(new URL("data/en-fake.json", root)));
const tagOf = new Map(d.rows.map(r => [r[0], r[3]])); const wordRank = new Map(d.rows.map(r => [r[0], r[4]]));
const TAG = t => 1 << d.tags.indexOf(t);
const famRank = new Map(FAM.fam.map(f => [f[0], f[1]])); // 代表词 → 词族排名
const repOf = w => FAM.rep[w] || (famRank.has(w) ? w : null);
const DER = new Set(FAM.der); const EXCL = new Set(FAM.excluded);
const pools = C.BANDS.map(([a, b]) => FAM.fam.filter(f => f[1] >= a && f[1] <= b).map(f => ({ w: f[0], rank: f[1] })));
const pop = V2.population(pools);
const v1pools = pop.bands.map(b => b.words);
const reps = FAM.fam.map(f => f[0]);
// 测评总体里的所有词（词库从这里取）
const popWords = d.rows.filter(r => r[0].length > 2 && !r[0].includes("-") && !["abbr", "int", "art"].includes(r[5]) && !EXCL.has(r[0]) && repOf(r[0])).map(r => ({ w: r[0], rank: r[4] }));
const sample = (arr, n, seed) => C.shuffle(arr.slice(), C.rng(seed)).slice(0, n);
const byRankAll = popWords.slice().sort((a, b) => a.rank - b.rank);
const cet = popWords.filter(e => tagOf.get(e.w) & (TAG("cet4") | TAG("cet6"))).map(e => e.w);
const B3 = cet.length > 5000 ? sample(cet, 5000, 3) : cet;
export const BOOKS = {
  B1: byRankAll.slice(0, 5000).map(e => e.w),
  B2: sample(byRankAll.filter(e => e.rank <= 15000).map(e => e.w), 5000, 2),
  B3,
  B4: popWords.filter(e => tagOf.get(e.w) & TAG("ielts")).map(e => e.w),
  B5: sample(B3, 2000, 5),
};
export const BOOK_NAME = { B1: "词频前5000", B2: "前1.5万随机5000", B3: "四六级5000", B4: "雅思", B5: "四六级2000" };
const SEG = 1000, segOf = r => Math.floor((r - 1) / SEG);
const sig = x => 1 / (1 + Math.exp(-x));
const nrm = ur => { let z = 0; for (let i = 0; i < 12; i++) z += ur(); return z - 6; };
const g1 = V50 => r => 1 / (1 + Math.exp((r - V50) / (0.25 * V50)));
const LEVELS_EDU = ["zk", "gk", "cet4", "cet6"].map(TAG);
const eduOf = w => { const t = tagOf.get(w) || 0; const i = LEVELS_EDU.findIndex(m => t & m); return i < 0 ? LEVELS_EDU.length : i; };
// 词族的考试级别：族里任何一个词有标签就取最低一级
const famEdu = new Map(); for (const e of popWords) { const rp = repOf(e.w); const l = eduOf(e.w); if (!famEdu.has(rp) || l < famEdu.get(rp)) famEdu.set(rp, l); }
const OFF6 = [4, 2, 0, -2, -2], OFF7 = [2, 1, 0, -1, -1]; // 没有考试标签的按六级（教研确认）
export const SLOPES = [1.3, 1.9, 2.5, 3.2, 4.7];
// 用户类型：w = 词族代表，r = 词族排名
export const GENS = {
  U1: (V50, ur, s) => (w, r) => sig(s * (Math.log(V50) - Math.log(r))),
  U2: (V50, ur, s) => (w, r) => sig(s * (Math.log(V50) - Math.log(r)) + nrm(ur)),
  U3: V50 => (w, r) => { const x = (Math.log(r) - Math.log(V50 / 3)) / (2 * Math.log(3)); return x <= 0 ? 0.97 : x >= 1 ? 0.02 : 0.97 - 0.95 * x; },
  U4: V50 => (w, r) => (r > 2000 && r <= 3000 ? Math.max(0, g1(V50)(r) - 0.3) : g1(V50)(r)),
  U5: (V50, ur) => { const lo = 9000 + Math.floor(ur() * 6) * 1000; return (w, r) => (r > lo && r <= lo + 2000 ? Math.max(0.85, g1(V50)(r)) : g1(V50)(r)); },
  U6: V50 => (w, r) => sig(2.5 * (Math.log(V50) - Math.log(r)) + OFF6[famEdu.get(w) ?? 4]),
  U7: V50 => (w, r) => sig(2.5 * (Math.log(V50) - Math.log(r)) + OFF7[famEdu.get(w) ?? 4]),
};
const hasSlope = g => g === "U1" || g === "U2";
// 作答者（补充二的表）：认识的词 kp 选了选项、kc 选了时答对、ku 选「不确定」；不认识的词 ug 去猜、uu 选「不确定」、gc 猜对率；其余选「不认识」。
// t = 作答时间对数正态的中位数（秒）；R6 每题 1～2 秒均匀
// 猜对率（教研 2026-12-13）：按遮词猜题实测，同句式干扰项下两组都答对 10.8% → 单次约 √0.108 ≈ 0.33；R7（干扰项差）0.5
const GC = +(process.env.V21_GC ?? 0.33);
// 易猜题（leak = 1）不认识时猜对的概率（教研 2026-12-16：按单次遮词结果 0.65；敏感性 0.5 / 0.8）。模型里用 OPT.leakGuess（固定 0.65）
const GCL = +(process.env.V21_GCL ?? 0.65);
export const RESP = {
  R1: { kp: 0.95, kc: 0.95, ku: 0.04, ug: 0.10, uu: 0.30, gc: GC, t: 7, name: "诚实" },
  R2: { kp: 0.97, kc: 0.95, ku: 0.02, ug: 0.40, uu: 0.20, gc: GC, t: 7, name: "爱猜" },
  R3: { kp: 0.99, kc: 0.95, ku: 0.01, ug: 0.90, uu: 0.05, gc: GC, t: 5, name: "全猜" },
  R4: { kp: 0.80, kc: 0.97, ku: 0.15, ug: 0.02, uu: 0.30, gc: GC, t: 7, name: "谨慎" },
  R6: { random: true, name: "乱点" },
  R7: { kp: 0.95, kc: 0.95, ku: 0.04, ug: 0.10, uu: 0.30, gc: +(process.env.V21_GC7 ?? 0.5), t: 7, name: "干扰项差" },
};
const TSIG = Math.log(12 / 7) / 1.645; // 约 90% 落在 4～12 秒
// 每题加了 VST 式短句（5～8 个词）：中位数加读句子的时间（默认 1.5 秒，待教研确认；乱点的 R6 不读）
const SENT_SEC = +(process.env.V21_SENT_SEC ?? 1.5);
export const THRESH = [0.6, 0.75, 0.9];
export const ADV_LEVELS = [20, 40, 60, 100];
export const BOOK_LEVELS = [100, 200, 300];
export const prodBudget = n => Math.max(100, Math.min(300, Math.round(n * 0.04)));
export const OPT = {
  lowAdv: +(process.env.V21_LOW_ADV ?? 0.65), lowEnd: +(process.env.V21_LOW_END ?? 0.65), // 估计的「不认识时去猜」比例门槛
  fastSec: +(process.env.V21_FAST_SEC ?? 2.5), fastShare: +(process.env.V21_FAST_SHARE ?? 0.3),
  mcap: +(process.env.V21_MCAP ?? 0.9), k0: +(process.env.V21_K0 ?? 6), derMiss: 0.05,
  advCap: +(process.env.V21_ADV_CAP ?? 150), sentSec: +(process.env.V21_SENT_SEC ?? 1.5), // T-31：可信度低时进阶测试一直加题，到这个题数还不行就提示重测
  selN: [50, 200],
};
const EOPT = { ...E.OPT, k0: OPT.k0, mcap: OPT.mcap, lowGuess: OPT.lowAdv, fastSec: OPT.fastSec, fastShare: OPT.fastShare, pickAll: +(process.env.V21_PICK_ALL ?? E.OPT.pickAll), wrongMin: +(process.env.V21_WRONG_MIN ?? E.OPT.wrongMin), wrongMax: +(process.env.V21_WRONG_MAX ?? E.OPT.wrongMax), basicShrink: +(process.env.V21_BASIC_SHRINK ?? E.OPT.basicShrink), basicStop: +(process.env.V21_BASIC_STOP ?? E.OPT.basicStop), basicRangeK: +(process.env.V21_BASIC_RANGE_K ?? E.OPT.basicRangeK), basicFloor: process.env.V21_BASIC_FLOOR != null ? +process.env.V21_BASIC_FLOOR : E.OPT.basicFloor };

function makeUser(gen, V50, s, seed) {
  const ur = C.rng(Math.imul(seed, 2654435761) >>> 0 || 7);
  const f = GENS[gen](V50, ur, s); const know = new Set();
  for (const rp of reps) if (ur() < f(rp, famRank.get(rp))) know.add(rp);
  const missDer = new Set(); for (const w of DER) if (know.has(repOf(w)) && ur() < OPT.derMiss) missDer.add(w);
  let oosKnown = 0; for (const [w, r] of OOS) if (ur() < f(w, r)) oosKnown++; // 用同一个随机流，放在最后，不改变题库词的认识情况
  return { know, oosKnown, knowsWord: w => know.has(repOf(w)) && !missDer.has(w) };
}
// 作答：返回 { o: 0 答对 / 1 答错 / 2 不确定 / 3 不认识, t: 秒 }
function respond(user, beh, rp, r, leak = 0) {
  if (beh.random) return { o: r() < GC ? 0 : 1, t: 1 + r() }; // 乱点不看选项，易猜题也一样
  const t = (beh.t + SENT_SEC) * Math.exp(TSIG * nrm(r)); const x = r();
  if (user.know.has(rp)) return { o: x < beh.kp ? (r() < beh.kc ? 0 : 1) : x < beh.kp + beh.ku ? 2 : 3, t };
  const gc = leak ? Math.max(beh.gc, GCL) : beh.gc;
  return { o: x < beh.ug ? (r() < gc ? 0 : 1) : x < beh.ug + beh.uu ? 2 : 3, t };
}
function calibrate(gen, book, target, s) {
  let lo = Math.log(100), hi = Math.log(300000);
  const frac = V50 => { let t = 0; for (let k = 0; k < 3; k++) { const u = makeUser(gen, V50, s, 77 + k); t += book.filter(u.knowsWord).length / book.length; } return t / 3; };
  for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (frac(Math.exp(m)) < target) lo = m; else hi = m; }
  return Math.round(Math.exp((lo + hi) / 2));
}

// ---------- 测评（App 用的同一个模块 wordgo/vocab-test-v21.js）----------
const BANK = E.makeBank(FAM.fam.map(f => ({ w: f[0], r: f[1], pos: f[5], sense: f[6], sent: f[7], frame: f[8], d: f[9] ? [f[9], f[10]] : null, leak: f[11] ? 1 : 0 })), FAM.levelN);
const itemOf = w => { const rp = repOf(w); return rp ? BANK.by.get(rp) || null : null; };
const eduGroup = w => famEdu.get(repOf(w)) ?? LEVELS_EDU.length;

export function oneRep(gen, resp, bookName, V50, s, seed) {
  const book = BOOKS[bookName], beh = RESP[resp];
  const user = makeUser(gen, V50, s, seed); const known = book.filter(user.knowsWord).length;
  const r = C.rng(seed * 31 + 5);
  const out = { known, n: book.length, trueFam: user.know.size, trueAll: user.know.size + user.oosKnown, m: {}, sel: {} };
  const tally = (rm, estOf) => { let ok = 0, bad = 0, es = 0; for (const w of rm) { if (user.knowsWord(w)) ok++; else bad++; if (estOf) es += estOf(w); } return [ok, bad, estOf && rm.size ? +(es / rm.size).toFixed(4) : null]; };
  // 和 App 一样：每题随机用 d1 或 d2 一组干扰项，两组都不合格的跳过
  const run = (T, onStep) => { let it; while ((it = E.next(BANK, T))) { if (!E.options(BANK, it, r)) { E.skip(T, it); continue; } const a = respond(user, beh, it.w, r, it.leak); E.answer(BANK, T, it, a.o, a.t); onStep?.(T); } return E.status(T); };
  const recOf = T => ({ ...E.result(BANK, T), log: T.log });
  const snapshot = (label, T) => {
    const rec = recOf(T); const S = E.scorer(rec, itemOf);
    for (const t of THRESH) { const rm = new Set(E.removable(rec, book, itemOf, t));
      let negBad = 0; for (const w of rm) if (S.isNeg(w)) negBad++; // 恒为 0：硬条件 2 的直接核对
      if (process.env.V21_DIAG) { const d = [0, 0, 0, 0]; for (const w of rm) { const k = DER.has(w) ? 2 : 0; d[k + (user.knowsWord(w) ? 0 : 1)]++; } (out.diag ||= {})[`${label}@${t}`] = d; }
      out.m[`${label}@${t}`] = { r: tally(rm, w => S.unitP(w)), items: T.n, unsure: T.unsure, sec: Math.round(T.sec), low: E.isLow(T) ? 1 : 0, g: +E.guessRate(T).toFixed(3), negBad }; }
    return rec;
  };
  // #75 选词验证（教研 #76 预注册补充四）：每档按词频取前 N 个（答错、不认识、不确定的词单独统计），记真实认识的个数
  const byRankB = book.slice().sort((x, y) => (itemOf(x)?.r ?? 1e9) - (itemOf(y)?.r ?? 1e9) || wordRank.get(x) - wordRank.get(y));
  const select = (label, rec, T) => {
    const S = E.scorer(rec, itemOf); const tiers = { 巩固: [], 适中: [], 挑战: [] }; const neg = [];
    for (const w of byRankB) { if (S.isNeg(w)) { neg.push(w); continue; } const p = S.wordP(w); if (p == null || p >= E.LEARN_TOP) continue;
      for (const [k, [lo, hi]] of Object.entries(E.LEARN_TIERS)) if (p >= lo && p < hi) tiers[k].push(w); }
    const o = { neg: [neg.length, neg.filter(user.knowsWord).length], low: E.isLow(T) ? 1 : 0 };
    for (const [k, ws] of Object.entries(tiers)) o[k] = OPT.selN.map(N => { const x = ws.slice(0, N); return [x.length, x.filter(user.knowsWord).length]; });
    out.sel[label] = o;
  };
  // --- 基础测试（单独做，不接后面的测试）---
  // V21_BASIC_TRACE：基础测试不提前停，做满上限，从最少题数起每题记一次（题数、按级外推估计、半宽、可信度低），给停止条件拟合用
  const TRACE = !!process.env.V21_BASIC_TRACE;
  const Tb = E.newTest(BANK, "basic", { seed, opt: TRACE ? { ...EOPT, basicStop: -1 } : EOPT }); const tr = [];
  const sb = run(Tb, TRACE ? T => { if (T.used >= E.KINDS.basic.min) { const { ex, vx } = E.widthNow(T); tr.push([T.used, Math.round(ex), Math.round(1.645 * vx), E.isLow(T) ? 1 : 0]); } } : null); const rb = E.result(BANK, Tb);
  if (TRACE) return { known, n: book.length, trueFam: user.know.size, trueAll: user.know.size + user.oosKnown, tr, basic: { est: rb.est, lo: rb.lo, hi: rb.hi, status: sb, items: Tb.used } };
  out.basic = { est: rb.est, lo: rb.lo, hi: rb.hi, a: rb.a, ext: rb.ext, items: Tb.used, sec: Math.round(Tb.sec), status: sb };
  if (process.env.V21_BASIC_ONLY) return { known, trueAll: out.trueAll, basic: out.basic, probe: Tb.pr?.path?.length * (E.KINDS.basic.probeN || 0), segs: process.env.V21_SEGS ? rb.segs.map((g, i) => [g.n, Math.round(g.p * g.F), BANK.segs[i].ws.filter(w => user.know.has(w)).length]) : undefined }; // 只跑基础测试（出题和停止规则实验用）
  out.ph = { 1: { items: Tb.used, sec: Tb.sec, unsure: Tb.unsure } };
  // --- 旧版 V1 + 旧规则（参照；自评「认识」= 会选选项；假词按「不认识的词去猜」）---
  { const r1 = C.rng(seed * 37 + 11); const T1 = C.newTest(v1pools, fakesAll, seed); let it1, n = 0, items = 0, sec = 0;
    while ((it1 = C.nextTestItem(T1, v1pools)) && n++ < 400) {
      if (it1.fake) { const y = beh.random ? true : r1() < beh.ug; C.answerTest(T1, it1, y); items++; sec += beh.t ?? 1.5; continue; }
      const a = respond(user, beh, it1.w, r1); items++; sec += a.t; const yes = a.o < 2; let ver; if (yes && r1() < C.TEST.verifyP) ver = a.o === 0; C.answerTest(T1, it1, yes, ver); }
    const e1 = C.estimate(T1); const no = new Set(T1.ans.filter(x => !x.fake && (!x.yes || x.ver === false)).map(x => x.w));
    const bp = rk => { const b = e1.bands?.find(x => rk >= x.a && rk <= x.b); return b ? b.p : 0; };
    const rm = new Set(book.filter(w => { const rk = wordRank.get(w); return !no.has(w) && (rk <= 250 || bp(rk) >= 0.8); }));
    out.m.V1 = { r: tally(rm, w => { const rk = wordRank.get(w); return rk <= 250 ? 1 : bp(rk); }), items, sec: Math.round(sec), unsure: 0, low: e1.quality === "unreliable" ? 1 : 0 }; }
  // --- 进阶测试（单独做；可信度低时一直加到上限，T-31）---
  const Ta = E.newTest(BANK, "adv", { seed: seed + 1, opt: EOPT });
  const sa = run(Ta, T => { if (ADV_LEVELS.includes(T.used)) snapshot("进阶" + T.used, T); });
  for (const x of ADV_LEVELS) if (!out.m[`进阶${x}@0.6`]) snapshot("进阶" + x, Ta);
  out.advItems = Ta.used; out.advStatus = sa; out.pickAdv = +(Ta.nopick / Ta.n).toFixed(3); out.wrongAdv = +(Ta.wrong / Ta.n).toFixed(3); out.lowAdv = sa === "ok" ? 0 : 1; out.gAdv = +E.guessRate(Ta).toFixed(3); out.fastAdv = +(Ta.fast / Ta.n).toFixed(3);
  const ra = snapshot("进阶产品", Ta); select("进阶产品", ra, Ta); out.est2 = ra.est; out.adv = { est: ra.est, lo: ra.lo, hi: ra.hi, a: ra.a, ext: ra.ext };
  out.ph[2] = { items: Ta.used, sec: Ta.sec, unsure: Ta.unsure };
  if (process.env.V21_ADV_ONLY) return { known, trueAll: out.trueAll, adv: { ...out.adv, items: Ta.used } }; // 只跑到进阶测试（偏差实验用）
  // --- 词库测试（接在进阶测试后面；两种分段）---
  const prod = prodBudget(E.bookCover(book, itemOf)); const snaps = [...new Set([...BOOK_LEVELS, prod])].sort((a, b) => a - b);
  for (const [name, groupOf] of [["词库", null], ["词库教育", eduGroup]]) {
    const Tk = E.newTest(BANK, "book", { seed: seed + (name === "词库" ? 2 : 3), book, itemOf, prev: Ta, opt: EOPT, groupOf });
    Tk.budget = snaps.at(-1); // 模拟里多跑到 300 题，产品题量那一刻另记
    run(Tk, T => { if (BOOK_LEVELS.includes(T.used)) snapshot(`进阶+${name}${T.used}`, T); if (T.used === prod) { const rec = snapshot(`进阶+${name}产品`, T); select(`进阶+${name}产品`, rec, T); out[name === "词库" ? "lowEnd" : "lowEndEdu"] = E.isLow(T) ? 1 : 0; if (name === "词库") out.ph[3] = { items: T.n, sec: T.sec, unsure: T.unsure }; } });
    for (const x of snaps) if (!out.m[`进阶+${name}${x === prod && !BOOK_LEVELS.includes(x) ? "产品" : x}@0.6`]) { const rec = snapshot(`进阶+${name}${x}`, Tk); if (x === prod) { snapshot(`进阶+${name}产品`, Tk); select(`进阶+${name}产品`, rec, Tk); } }
  }
  out.th = E.result(BANK, Ta).th;
  return out;
}

// ---------- 实验计划 ----------
// smoke 每格 4 次；dev30 每格 30 次；dev 每格 100 次；full：核心格 1000 次、其他 300 次。认识 50%、90% 只跑 R1/R2/R4 × B2/B3
const CORE = c => ["U1", "U2", "U6"].includes(c.g) && ["R1", "R2"].includes(c.rp) && ["B2", "B3"].includes(c.b) && c.share === 0.8;
export function plan(kind) {
  const cells = [];
  for (const g of Object.keys(GENS)) for (const rp of Object.keys(RESP)) for (const b of Object.keys(BOOKS)) for (const share of [0.8, 0.5, 0.9]) {
    if (share !== 0.8 && !(["R1", "R2", "R4"].includes(rp) && ["B2", "B3"].includes(b))) continue;
    const c = { g, rp, b, share }; c.key = `${g}·${rp}·${b}·${share * 100}`; c.core = CORE(c);
    c.reps = kind === "full" ? (c.core ? 1000 : 300) : kind === "smoke" ? 4 : kind === "dev30" ? 30 : 100; cells.push(c);
  }
  return cells;
}
const hash = s => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return (h >>> 0) % 50000; };
const arg = k => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : null; };
const isCli = isMainThread && process.argv[1] && new URL(import.meta.url).pathname.endsWith(process.argv[1].split("/").pop());
if (isCli) {
  const dir = arg("dir") || "/tmp/v21p", seedBase = +(arg("seedBase") || 1000), kind = arg("plan") || "dev", chunk = +(arg("chunk") || 20);
  const onlyRe = arg("only") ? new RegExp(arg("only")) : null;
  mkdirSync(dir + "/jobs", { recursive: true });
  const cells = plan(kind).filter(c => !onlyRe || onlyRe.test(c.key));
  const v50f = dir + "/v50.json"; const V50s = existsSync(v50f) ? JSON.parse(readFileSync(v50f)) : {};
  for (const c of cells) for (const s of hasSlope(c.g) ? SLOPES : [2.5]) { const k = `${c.g}·${c.b}·${c.share}·${s}`; if (V50s[k] == null) V50s[k] = calibrate(c.g, BOOKS[c.b], c.share, s); }
  writeFileSync(v50f, JSON.stringify(V50s));
  writeFileSync(dir + "/meta.json", JSON.stringify({ seedBase, kind, opt: OPT, gc: GC, gcl: GCL, leakGuess: E.OPT.leakGuess, leak: FAM.fam.filter(f => f[11]).length, famAll: FAM.levelN?.reduce((a, b) => a + b, 0), fam: FAM.fam.length, books: Object.fromEntries(Object.entries(BOOKS).map(([k, v]) => [k, v.length])), cells: cells.map(c => ({ key: c.key, reps: c.reps, core: c.core })) }));
  const done = new Set(readdirSync(dir + "/jobs"));
  const jobs = [];
  for (const c of cells) for (let i = 0; i < c.reps; i += chunk) { const f = `${c.key}__${seedBase}__${i}.json`; if (done.has(f)) continue; jobs.push({ f, c, from: i, to: Math.min(c.reps, i + chunk) }); }
  console.log(`格子 ${cells.length}，待跑块 ${jobs.length}（已有 ${done.size}）；词族 ${FAM.fam.length}；词库：` + Object.entries(BOOKS).map(([k, v]) => `${k} ${v.length}`).join("、"));
  const t0 = Date.now(); let fin = 0; const nw = Math.max(1, Math.min(cpus().length, 8)), total = jobs.length;
  await Promise.all(Array.from({ length: nw }, async () => { while (jobs.length) { const j = jobs.shift();
    await new Promise((res, rej) => { const w = new Worker(new URL(import.meta.url), { workerData: { j, V50s, seedBase } }); w.on("message", m => { writeFileSync(dir + "/jobs/" + j.f, JSON.stringify(m)); res(); }); w.on("error", rej); });
    fin++; if (fin % 10 === 0 || fin === total) console.log(`  ${fin}/${total} 块，${((Date.now() - t0) / 60000).toFixed(1)} 分钟`); } }));
  console.log(`完成，${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
} else if (!isMainThread) {
  const { j, V50s, seedBase } = workerData; const c = j.c; const rows = [];
  for (let i = j.from; i < j.to; i++) {
    const seed = seedBase + hash(c.key) * 2000 + i;
    const s = hasSlope(c.g) ? SLOPES[i % SLOPES.length] : 2.5;
    const o = oneRep(c.g, c.rp, c.b, V50s[`${c.g}·${c.b}·${c.share}·${s}`], s, seed); o.s = s; rows.push(o);
  }
  parentPort.postMessage({ key: c.key, cell: { g: c.g, rp: c.rp, b: c.b, share: c.share }, rows });
}

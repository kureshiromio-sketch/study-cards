// 单词go 个人词汇档案与按词库的熟词筛除（M2～M4 的纯逻辑；任务书第 6～9 节）
// 输入都是普通数据（wgv / wgk 记录、wgw 进度），不读写存储、不碰界面，方便测试。
//
// 记录（数据方案：/mnt/project-files/单词go/词汇量测评V2/M2-数据方案.md，架构统合已评审：M2-架构统合评审意见.md）
//   wgv  wgv_<语言>_<testId>   一次完成的 V2 测验，只写一次：
//        { v:2, testId, mode, alg, pop, seed, startedAt, completedAt, est, lo, hi, quality, reasons, stop,
//          bands:[{a,b,N,n,yes,p,pm,psd,lo,hi,skip}], skipGate, vMean, obs:"词\t码\n…" }
//        obs 码：0 自评不认识 / 1 认识（未抽查）/ 2 抽查答对 / 3 抽查答错或不确定 / 4 抽查出不了题 / 5 假词说不认识 / 6 假词说认识
//   wgk  wgk_<语言>_<bookId>   某个词库的智能筛除决定：
//        { status:"active"|"undone", op, testId, pop, bookHash, policy, units:[{ k: 段号×2+是否标签词, ans:[[词, 1|0]] }], swapped, excl:[词], at }
//        units = 逐段确认的答题（每组 m 题，最多 maxUnits 组）；swapped = 出不了四选一而换掉的词数
//        整条记录以最后一次操作为准（和其他 kind 一样按 updated_at 后写胜出；共用层不支持按字段守卫）：
//        离线设备上的操作联网后可能盖掉另一台设备更早的撤销或筛除，用户可在词库页再操作一次。
//        不存被筛除的词清单：由 (testId 对应的测验, 确认答题, 词库内容, 规则版本) 重算；词库内容或词库总体变了就不再生效（需要重新预览）
import { ALGORITHM_VERSION, BANDS, CONFIRM, confirmUnits, confirmDecision } from "./vocab-test-v2.js?v=1.05";

export const POLICY = "v2-confirm-1"; // 筛除规则版本：完整测验合格 + 段内随机一个词不认识的后验期望 ≤ 阈值（vocab-test-v2.js SKIP），只针对没有直接证据的词
export const KEEP_TESTS = 20;          // 每种语言每种模式保留最近几次测验（被筛除决定引用的不删）

// ---------- 测验记录 ----------
export function obsCode(a) {
  if (a.fake) return a.yes ? 6 : 5;
  if (!a.yes) return 0;
  return a.ver === "correct" ? 2 : a.ver === "wrong" || a.ver === "uncertain" ? 3 : a.ver === "unavailable" ? 4 : 1;
}
export function testRecord(T, res, meta) {
  return {
    v: 2, testId: meta.testId, mode: T.mode, alg: ALGORITHM_VERSION, pop: res.populationHash, seed: T.seed,
    startedAt: meta.startedAt, completedAt: meta.completedAt,
    est: res.est, lo: res.lo, hi: res.hi, quality: res.quality, reasons: res.qualityReasons, stop: res.stopReason,
    bands: res.bands.map(b => ({ a: b.a, b: b.b, N: b.N, n: b.n, yes: b.yes, p: b.p, pm: b.pm, psd: b.psd, lo: b.lo, hi: b.hi, skip: !!b.skip })),
    skipGate: !!res.skipGate, vMean: res.vMean,
    obs: T.ans.map(a => String(a.w).replace(/[\t\n]/g, " ") + "\t" + obsCode(a)).join("\n"),
  };
}
export function parseObs(rec) {
  const m = new Map(); let fakeYes = 0, fakeN = 0;
  for (const line of String(rec?.obs || "").split("\n")) {
    const i = line.lastIndexOf("\t"); if (i < 0) continue;
    const w = line.slice(0, i), c = +line.slice(i + 1);
    if (c >= 5) { fakeN++; if (c === 6) fakeYes++; continue; }
    m.set(w, c);
  }
  return { words: m, fakeYes, fakeN };
}
const validRec = r => r && r.v === 2 && (r.mode === "quick" || r.mode === "full") && Number.isFinite(r.est) && Array.isArray(r.bands) && r.bands.length === BANDS.length;
// 记录按完成时间从新到旧；同一时间按 testId，保证各设备排序一致
export function sortTests(recs) { return recs.filter(validRec).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0) || String(b.testId).localeCompare(String(a.testId))); }
export const latestTest = recs => sortTests(recs)[0] || null;
// 档案 = 最近一次完成的完整测验，且质量不为「低」、词库总体和现在一致（换了词库版本，旧结果不能用来推断）
export function pickProfile(recs, popHash) { return sortTests(recs).find(r => r.mode === "full" && r.quality !== "low" && (!popHash || r.pop === popHash)) || null; }
// 要删的旧测验：每种模式只留最近 KEEP_TESTS 次；被有效筛除决定引用的、当前档案（含其他词库版本下的档案）不删
export function prunable(recs, keepIds = new Set(), popHash) {
  const out = []; keepIds = new Set(keepIds);
  for (const p of [pickProfile(recs, popHash), pickProfile(recs)]) if (p) keepIds.add(p.testId);
  for (const mode of ["quick", "full"]) sortTests(recs).filter(r => r.mode === mode).slice(KEEP_TESTS).forEach(r => { if (!keepIds.has(r.testId)) out.push(r.testId); });
  return out;
}

// ---------- 单词知识 ----------
// 状态（任务书第 6 节）：LEARNING / CONFIRMED_KNOWN / CONFIRMED_UNKNOWN / SELF_REPORTED_KNOWN / INFERRED_KNOWN / UNCERTAIN
// 优先级：用户主动重学 > 手动标为掌握 > 近期忘记 > 正在学 > 复习间隔 ≥7 天 > 测验直接证据 > 段模型推断 > 无法判断
// prog = 该词的 wgw 进度（可空）；idx = indexProfile(档案)；rank = 词频排名（不在测评总体里传 null）
export function indexProfile(rec) { return rec ? { rec, obs: parseObs(rec).words } : null; }
function bandOf(rec, rank) { if (!rec || rank == null) return null; const i = BANDS.findIndex(([a, b]) => rank >= a && rank <= b); return i < 0 ? null : rec.bands[i]; }
export function wordKnowledge(w, { prog, idx, rank }) {
  const out = (state, source, extra = {}) => ({ state, source, p: null, skipEligible: false, ...extra });
  if (prog?.want) return out("LEARNING", "relearn");
  if (prog?.known) return out("CONFIRMED_KNOWN", "manual");
  if (prog && prog.lap && prog.iv < 7) return out("CONFIRMED_UNKNOWN", "forgot");
  if (prog && prog.iv >= 7) return out("CONFIRMED_KNOWN", "review");
  if (prog && prog.n) return out("LEARNING", "learning");
  const c = idx?.obs.get(w);
  if (c === 0 || c === 3) return out("CONFIRMED_UNKNOWN", c === 0 ? "test-no" : "test-verify-failed");
  if (c === 2) return out("CONFIRMED_KNOWN", "test-verified");
  if (c === 1 || c === 4) return out("SELF_REPORTED_KNOWN", "test-self-yes");
  const b = bandOf(idx?.rec, rank);
  if (!b) return out("UNCERTAIN", idx ? "outside-population" : "no-profile");
  const extra = { p: b.p, lo: b.lo, hi: b.hi };
  if (idx.rec.skipGate && b.skip) return out("INFERRED_KNOWN", "band-model", { ...extra, skipEligible: true });
  return out("UNCERTAIN", "band-model", extra);
}
// 例句里能不能当作「认识的词」用（M4）：直接负面证据优先；推断只看段认识率中位数（和旧版 80% 的用法一致，但来自平滑后的模型）
export const SENTENCE_P = 0.8;
export function usableInSentence(k) {
  if (k.state === "CONFIRMED_KNOWN" || k.state === "SELF_REPORTED_KNOWN" || k.state === "INFERRED_KNOWN") return true;
  if (k.state === "UNCERTAIN" && k.p != null) return k.p >= SENTENCE_P;
  return false;
}

// ---------- 按词库的智能筛除（M3） ----------
export function bookHash(words) { let h = 2166136261; for (const w of words) { for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619) >>> 0; h = Math.imul(h ^ 10, 16777619) >>> 0; } return h.toString(16) + ":" + words.length; }
// 预览：每个词只归入一类（互不重叠）
//   candidates 推测已掌握、可筛除 / direct 已有直接证据认识（本来就不用学或已掌握）/ learning 学习中或待复习 / negative 有负面证据 / uncertain 无法判断
export function skipPreview(words, ctx) {
  const P = { total: words.length, candidates: [], direct: [], learning: [], negative: [], uncertain: [] };
  for (const w of words) {
    const k = wordKnowledge(w, { prog: ctx.progOf(w), idx: ctx.idx, rank: ctx.rankOf(w) });
    if (k.state === "INFERRED_KNOWN" && k.skipEligible) P.candidates.push(w);
    else if (k.state === "CONFIRMED_KNOWN" || k.state === "SELF_REPORTED_KNOWN") P.direct.push(w);
    else if (k.state === "LEARNING") P.learning.push(w);
    else if (k.state === "CONFIRMED_UNKNOWN") P.negative.push(w);
    else P.uncertain.push(w);
  }
  return P;
}
// 预览令牌：绑定账号、语言、词库、词库内容、测验和规则版本；确认时重新计算，令牌不一致就要求重新预览
export function previewToken(owner, L, bookId, hash, testId) { return [owner, L, bookId, hash, testId, POLICY].join("|"); }

// ---------- 逐段确认（方案 B） ----------
// 词 → 所在段和是否标签词（来自测评总体）
function unitOf(pop) {
  if (pop._unit) return pop._unit;
  const m = new Map(); pop.bands.forEach((b, i) => { const sub = new Set(b.sub || []); for (const w of b.words) m.set(w, i * 2 + (sub.has(w) ? 1 : 0)); });
  Object.defineProperty(pop, "_unit", { value: m }); return m;
}
// 这个词库里可以确认的单位：只含「无法判断」的词（没有直接证据、没在学），每个单位在词库里至少 m 个词；
// 单位先验来自测验档案（rec 的段后验）。返回 [{ key, band, sub, words, sample }]，sample = 随机抽的 m 个确认词
export function confirmPlan(words, ctx, rec, pop, rand = Math.random, C = CONFIRM) {
  if (!rec || !rec.skipGate || !rec.bands.every(b => Number.isFinite(b.pm))) return []; // 缺段后验均值的记录（规则改版前）不能确认
  const idx = indexProfile(rec); if (!idx) return [];
  const unc = new Set(skipPreview(words, { ...ctx, idx }).uncertain);
  const um = unitOf(pop); const tested = new Set(idx.obs.keys());
  const units = confirmUnits({ skipGate: rec.skipGate, vMean: rec.vMean, bands: rec.bands }, pop, tested, { ...C, maxUnits: null });
  const out = [];
  for (const u of units) {
    const key = u.band * 2 + (u.sub ? 1 : 0);
    const ws = words.filter(w => unc.has(w) && um.get(w) === key);
    if (ws.length < C.m) continue;
    const pool = ws.slice(); for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    out.push({ key, band: u.band, sub: u.sub, words: ws, sample: pool.slice(0, C.m), spare: pool.slice(C.m), prior: u.prior });
  }
  return out.sort((x, y) => y.words.length - x.words.length || x.key - y.key).slice(0, C.maxUnits ?? Infinity);
}
// 单位的判定：ans = [[词, 1 选对 / 0 选错或不认识], …]
export function unitDecision(rec, key, ans, C = CONFIRM) {
  const b = rec.bands[key >> 1]; if (!b || !Number.isFinite(b.pm)) return { skip: false, mean: 0, err: ans.length };
  return confirmDecision({ pm: b.pm, psd: b.psd ?? 0.1 }, ans.map(a => a[1] === 1), C);
}
// 某个词库当前生效的筛除集合；不生效时返回 { active:false, reason }
// rec = wgk 记录 { status, testId, pop, bookHash, policy, units:[{ k: 单位, ans:[[词, 0|1]] }], excl }；tests = 该语言的 wgv 记录
// 生效的集合 = 通过确认的单位里、现在仍「无法判断」的词，去掉确认时答错的词和手动取消的词（之后学过、忘过的词自动回到队列）
export function activeSkip(rec, tests, words, ctx) {
  if (!rec || rec.status !== "active") return { active: false, reason: rec ? "undone" : "none", set: new Set() };
  if (rec.policy !== POLICY) return { active: false, reason: "policy-changed", set: new Set() };
  const t = tests.find(r => r.testId === rec.testId);
  if (!t) return { active: false, reason: "test-missing", set: new Set() };
  if (rec.bookHash !== bookHash(words)) return { active: false, reason: "book-changed", set: new Set() };
  if (ctx.popHash && rec.pop !== ctx.popHash) return { active: false, reason: "population-changed", set: new Set() };
  if (!ctx.pop) return { active: false, reason: "population-changed", set: new Set() };
  const idx = indexProfile(t); const excl = new Set(rec.excl || []);
  const unc = new Set(skipPreview(words, { ...ctx, idx }).uncertain); const um = unitOf(ctx.pop);
  const pass = new Set(), wrong = new Set();
  for (const u of rec.units || []) { if (!Array.isArray(u.ans)) continue; for (const [w, ok] of u.ans) if (ok !== 1) wrong.add(w); if (unitDecision(t, u.k, u.ans).skip) pass.add(u.k); }
  const set = new Set(words.filter(w => unc.has(w) && pass.has(um.get(w)) && !wrong.has(w) && !excl.has(w)));
  return { active: true, set, testId: rec.testId };
}

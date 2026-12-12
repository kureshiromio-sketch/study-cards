// 单词go 个人词汇档案（M2～M4 的纯逻辑；任务书第 6～9 节）
// 输入都是普通数据（wgv 记录、wgw 进度），不读写存储、不碰界面，方便测试。
//
// 记录（数据方案：/mnt/project-files/单词go/词汇量测评V2/M2-数据方案.md，架构统合已评审：M2-架构统合评审意见.md）
//   wgv  wgv_<语言>_<testId>   一次完成的 V2 测验，只写一次：
//        { v:2, testId, mode, alg, pop, seed, startedAt, completedAt, est, lo, hi, quality, reasons, stop,
//          bands:[{a,b,N,n,yes,p,pm,psd,lo,hi}], skipGate, vMean, obs:"词\t码\n…" }
//        obs 码：0 自评不认识 / 1 认识（未抽查）/ 2 抽查答对 / 3 抽查答错或不确定 / 4 抽查出不了题 / 5 假词说不认识 / 6 假词说认识
//   wgk  wgk_<语言>_<词库id>   用户按测验结果自己选择去除的词（不是推断筛除：每个词都是用户确认的，可以恢复）：
//        { v:1, words:[词], at }。整条记录以最后一次操作为准（和其他 kind 一样按 updated_at 后写胜出）。
//        去除的词不算已掌握、不进学习统计、不影响词汇量；不在词库里的词忽略。
//   模型不会自己去除任何词（教研 #76 退回方案 A）。
import { ALGORITHM_VERSION, BANDS } from "./vocab-test-v2.js?v=1.06";

export const KEEP_TESTS = 20; // 每种语言每种模式保留最近几次测验（当前档案不删）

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
    bands: res.bands.map(b => ({ a: b.a, b: b.b, N: b.N, n: b.n, yes: b.yes, p: b.p, pm: b.pm, psd: b.psd, lo: b.lo, hi: b.hi })),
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
// 要删的旧测验：每种模式只留最近 KEEP_TESTS 次；keepIds 里的、当前档案（含其他词库版本下的档案）不删
export function prunable(recs, keepIds = new Set(), popHash) {
  const out = []; keepIds = new Set(keepIds);
  for (const p of [pickProfile(recs, popHash), pickProfile(recs)]) if (p) keepIds.add(p.testId);
  for (const mode of ["quick", "full"]) sortTests(recs).filter(r => r.mode === mode).slice(KEEP_TESTS).forEach(r => { if (!keepIds.has(r.testId)) out.push(r.testId); });
  return out;
}

// ---------- 单词知识 ----------
// 状态（任务书第 6 节）：LEARNING / CONFIRMED_KNOWN / CONFIRMED_UNKNOWN / SELF_REPORTED_KNOWN / UNCERTAIN（INFERRED_KNOWN 本版不产生：推断不作为跳词依据）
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
  return out("UNCERTAIN", "band-model", extra);
}
// 例句里能不能当作「认识的词」用（M4）：直接负面证据优先；推断只看段认识率中位数（和旧版 80% 的用法一致，但来自平滑后的模型）
export const SENTENCE_P = 0.8;
export function usableInSentence(k) {
  if (k.state === "CONFIRMED_KNOWN" || k.state === "SELF_REPORTED_KNOWN" || k.state === "INFERRED_KNOWN") return true;
  if (k.state === "UNCERTAIN" && k.p != null) return k.p >= SENTENCE_P;
  return false;
}

// ---------- 按测验结果去除（用户自己勾选；教研 2026-12-12 的规则）----------
export const REMOVE_P = 0.8;        // 估计认识率 ≥80% 的段列出来，逐个勾（默认不勾）
export const REMOVE_ONE_TAP = 0.8;  // 段认识率的 90% 范围下限也 ≥80% 才给「去除这一段」
export const REMOVE_MAX_AGE = 30 * 86400000; // 测验超过 30 天提示先重测
export const removedWords = rec => new Set(Array.isArray(rec?.words) ? rec.words : []);
export function removeRecord(words) { return { v: 1, words: [...new Set(words)], at: Date.now() }; }
// 能不能按这次测验去除：返回 null = 可以，否则是原因（"none" 没测过 / "low" 可信度低 / "old" 超过 30 天 / "pop" 词库版本变了）
export function removeBlock(rec, popHash, now = Date.now()) {
  if (!rec) return "none";
  if (rec.quality === "low") return "low";
  if (popHash && rec.pop !== popHash) return "pop";
  if (now - (rec.completedAt || 0) > REMOVE_MAX_AGE) return "old";
  return null;
}
// 候选：words = 词库里的词（按顺序）；ctx = { progOf, rankOf, removed:Set, oneTap:boolean（日语 false）}
//   verified：测验里答「认识」且四选一答对的词（默认勾上）
//   bands：估计认识率 ≥80% 的段 [{ a, b, p, unsure, oneTap, words }]，unsure = 段内候选词数 ×（1 − 估计认识率）
//   答「不认识」或四选一答错的词、正在学或学过的词、已经去除的词都不列
export function removeCandidates(rec, words, ctx) {
  const obs = parseObs(rec).words, verified = [], byBand = new Map();
  for (const w of words) {
    if (ctx.removed?.has(w) || ctx.progOf(w)) continue;
    const c = obs.get(w);
    if (c === 0 || c === 3) continue;
    if (c === 2) { verified.push(w); continue; }
    const i = bandIndex(ctx.rankOf(w)); if (i < 0) continue;
    const b = rec.bands[i]; const p = Number.isFinite(b?.pm) ? b.pm : b?.p;
    if (!(p >= REMOVE_P)) continue;
    if (!byBand.has(i)) byBand.set(i, []);
    byBand.get(i).push(w);
  }
  const bands = [...byBand].sort((x, y) => x[0] - y[0]).map(([i, ws]) => {
    const b = rec.bands[i]; const p = Number.isFinite(b.pm) ? b.pm : b.p;
    return { a: b.a, b: b.b, p, unsure: Math.round(ws.length * (1 - p)), oneTap: !!ctx.oneTap && b.lo >= REMOVE_ONE_TAP, words: ws };
  });
  return { verified, bands };
}
function bandIndex(rank) { return rank == null ? -1 : BANDS.findIndex(([a, b]) => rank >= a && rank <= b); }


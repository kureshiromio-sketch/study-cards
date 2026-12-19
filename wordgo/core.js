// 单词go 的纯逻辑（不碰页面和数据库），浏览器和 node 测试共用：
// 切词、词形还原、例句校验、词汇量测验的出题和估计、间隔复习
import { $t } from "./t.js";
export const VALIDATOR_VERSION = 2;

// ---------- 随机数（测验可用固定种子复现）----------
export function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
export function shuffle(a, rand = Math.random) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---------- 切词 ----------
// 英语句子切词：[{t: 原文, i: 起点, end: 终点, base: 去掉缩写后的词, cap: 首字母大写}]
export function tokens(text) {
  const out = []; const re = /[A-Za-z]+(?:['’][A-Za-z]+)*/g; let m;
  while ((m = re.exec(text))) {
    const t = m[0]; let base = t;
    const low = t.toLowerCase().replace(/’/g, "'");
    if (/^(can't|cannot)$/.test(low)) base = "can"; else if (low === "won't") base = "will"; else if (low === "shan't") base = "shall";
    else if (low.endsWith("n't")) base = t.slice(0, -3);
    else base = t.replace(/['’](s|re|ve|ll|d|m)$/i, "");
    out.push({ t, i: m.index, end: m.index + t.length, base, cap: /^[A-Z]/.test(t) });
  }
  return out;
}

// 词形还原：返回按可信度排好的候选原形（第一个最可信）
// lex = { has(w), forms(w) → [原形…] }
export function lemmaCandidates(tok, lex) {
  const t = tok.toLowerCase().replace(/’/g, "'");
  const out = [];
  const add = s => { if (s && s.length > 1 && !out.includes(s) && lex.has(s)) out.push(s); };
  add(t);                                          // 本身就是词库里的词（词库按词形统计词频）
  for (const l of lex.forms(t)) add(l);           // 词库里记录的变形（ran→run, apples→apple）
  if (t.endsWith("ies")) add(t.slice(0, -3) + "y");
  if (t.endsWith("ied")) add(t.slice(0, -3) + "y");
  if (t.endsWith("es")) add(t.slice(0, -2));
  if (t.endsWith("s") && !t.endsWith("ss")) add(t.slice(0, -1));
  if (t.endsWith("ed")) { if (/(.)\1ed$/.test(t)) add(t.slice(0, -3)); add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith("ing")) { if (/(.)\1ing$/.test(t)) add(t.slice(0, -4)); add(t.slice(0, -3)); add(t.slice(0, -3) + "e"); }
  if (t.endsWith("ly")) add(t.slice(0, -2));
  if (t.endsWith("er")) { add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith("est")) { add(t.slice(0, -3)); add(t.slice(0, -2)); }
  return out;
}
// 某个词形能不能是 target 的变形（命中判断用宽松规则：任一候选是 target 即可）
const formOf = (tok, target, lex) => tok.toLowerCase().replace(/’/g, "'") === target || lemmaCandidates(tok, lex).includes(target);

// 目标词（可以是短语、连字符词）在句子里的位置：同一个结果既用来判断「有没有用到」，也用来加粗
export function targetSpans(text, target, lex, toks = tokens(text)) {
  const parts = target.toLowerCase().split(/[\s-]+/).filter(Boolean);
  const spans = [];
  for (let i = 0; i + parts.length <= toks.length; i++) {
    let ok = true;
    for (let j = 0; j < parts.length && ok; j++) {
      const k = toks[i + j];
      if (j > 0) { const gap = text.slice(toks[i + j - 1].end, k.i); if (!/^[\s-]{1,3}$/.test(gap)) { ok = false; break; } }
      // 短语最后一个词以外要求原样；单个词或最后一个词允许变形
      ok = j === parts.length - 1 || parts.length === 1 ? formOf(k.base, parts[j], lex) || k.t.toLowerCase() === parts[j] : k.t.toLowerCase() === parts[j] || formOf(k.base, parts[j], lex);
    }
    if (ok) { spans.push([toks[i].i, toks[i + parts.length - 1].end, i, i + parts.length]); i += parts.length - 1; }
  }
  return spans;
}

const NAME_OK = new Set("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december english chinese".split(" "));
// 例句校验：命中目标词？哪些词（原形）不在已掌握范围？
// known(l) 判断原形 l 算不算已掌握；返回 { hit, spans, unknown:[原形或原文], names:[专名] }
export function checkSentence(text, target, lex, known) {
  const toks = tokens(text);
  const spans = targetSpans(text, target, lex, toks);
  const inTarget = new Set(); for (const [, , a, b] of spans) for (let i = a; i < b; i++) inTarget.add(i);
  const unknown = [], names = [];
  toks.forEach((k, idx) => {
    if (inTarget.has(idx)) return;
    const low = k.base.toLowerCase();
    if (low === "a" || k.t === "I") return;
    if (low.length === 1) { if (!unknown.includes(low)) unknown.push(low); return; }
    const cands = lemmaCandidates(k.base, lex);
    if (!cands.length) {
      // 词库里没有：大写的当专名，也算一个生词（专名不自动当作已掌握），星期月份除外
      if (NAME_OK.has(low)) return;
      if (k.cap) { if (!names.includes(k.t)) names.push(k.t); return; }
      if (!unknown.includes(low)) unknown.push(low); return;
    }
    const l = cands[0]; // 用最可信的那个原形判断，不是「任一候选认识就通过」
    if (!known(l) && !unknown.includes(l)) unknown.push(l);
  });
  return { hit: spans.length > 0, spans, unknown, names, extra: unknown.length + names.length };
}

// ---------- 词汇量测验 ----------
export const BANDS = [[1, 500], [501, 1000], [1001, 2000], [2001, 3000], [3001, 4000], [4001, 5000], [5001, 6000], [6001, 8000], [8001, 10000], [10001, 12000], [12001, 15000], [15001, 20000], [20001, 25000], [25001, 30000]];
export const TEST = { perBand: 4, extra: 4, extraBands: 4, fakes: 8, verifyP: 0.35 };
// pools[b] = 这一段可抽的词（同一个总体：词库里该词频段的普通词，排除缩写、感叹词、冠词、两个字母以下的词）
// 测验状态是纯数据（可以存进 localStorage 续做）
export function newTest(pools, fakes, seed) {
  const rand = rng(seed);
  const fk = shuffle(fakes.slice(), rand).slice(0, TEST.fakes);
  const pos = new Set(); while (pos.size < fk.length) pos.add(2 + Math.floor(rand() * 40));
  return { seed, step: 0, band: 0, queue: [], used: [], ans: [], fakes: fk, fakePos: [...pos], stop: false, round2: false, sizes: pools.map(p => p.length) };
}
function draw(T, pools, b, n) {
  const rand = rng(T.seed * 31 + T.step * 7 + b);
  const used = new Set(T.used);
  const c = shuffle(pools[b].filter(w => !used.has(w)), rand).slice(0, n);
  T.used.push(...c); T.queue.push(...c.map(w => ({ w, band: b })));
}
export function bandStats(T) {
  return BANDS.map((_, b) => { const a = T.ans.filter(x => x.band === b); return { n: a.length, k: a.filter(x => x.yes).length }; });
}
// 取下一题；null 表示测完了
export function nextTestItem(T, pools) {
  T.step++;
  const fi = T.fakePos.indexOf(T.ans.length);
  if (fi >= 0 && T.fakes.length) { T.fakePos.splice(fi, 1); return { w: T.fakes.pop(), fake: true }; }
  if (!T.queue.length) {
    const st = bandStats(T);
    const last = T.band - 1;
    if (!T.round2 && last >= 1 && st[last].n >= TEST.perBand && st[last].k === 0 && st[last - 1].k === 0) T.stop = true;
    if (!T.round2 && !T.stop && T.band < BANDS.length) { draw(T, pools, T.band, TEST.perBand); T.band++; }
    else if (!T.round2) {
      T.round2 = true;
      // 第二轮：认识率区间太宽（结果不确定）的段再多测几个
      const wide = st.map((s, b) => ({ b, w: s.n ? betaInterval(s.k, s.n)[1] - betaInterval(s.k, s.n)[0] : 0 })).filter(x => x.w > 0.5).sort((x, y) => y.w - x.w).slice(0, TEST.extraBands);
      for (const x of wide) draw(T, pools, x.b, TEST.extra);
    }
  }
  if (T.queue.length) return T.queue.shift();
  if (T.fakes.length) return { w: T.fakes.pop(), fake: true }; // 假词保证都出完
  return null;
}
export function answerTest(T, item, selfYes, verified) {
  // verified: true 抽查答对 / false 抽查答错或选「不确定」/ undefined 没抽查
  T.ans.push(item.fake ? { w: item.w, fake: true, yes: selfYes } : { w: item.w, band: item.band, self: selfYes, verified, yes: selfYes && verified !== false });
}

// Jeffreys 区间（Beta(k+0.5, n-k+0.5) 的 5%–95% 分位，用正态近似 + 边界修正）
export function betaInterval(k, n, z = 1.645) {
  if (!n) return [0, 1];
  const a = k + 0.5, b = n - k + 0.5; const m = a / (a + b); const v = a * b / ((a + b) ** 2 * (a + b + 1));
  let lo = Math.max(0, m - z * Math.sqrt(v)), hi = Math.min(1, m + z * Math.sqrt(v));
  if (k === 0) lo = 0; if (k === n) hi = 1;
  return [lo, hi];
}
// 估计：
// - 每段认识率 r = k/n（自评认识且抽查没错才算认识）；按假词误报率 f 修正：p = (r - f)/(1 - f)
// - 词汇量 = Σ 段内实际可抽词数 N_b × p_b；90% 区间用各段 Beta 后验方差相加（正态近似）
// - 没测到的段（提前结束）：按 0 计入估计，区间上限另加这些段词数的 5%
// 这里估计的是「词库里按词形计的常用词中，你自评认识的数量」，不是严格的词族数
export function estimate(T) {
  const st = bandStats(T);
  const fk = T.ans.filter(a => a.fake); const fy = fk.filter(a => a.yes).length;
  const f = fk.length ? Math.min(0.5, fy / fk.length) : 0;
  let est = 0, varSum = 0, untested = 0;
  const bands = BANDS.map(([a, b], i) => {
    const N = T.sizes[i]; const { n, k } = st[i];
    if (!n) { untested += N; return { a, b, N, n, k, p: 0, lo: 0, hi: 0, tested: false }; }
    const adj = x => Math.max(0, Math.min(1, (x - f) / (1 - f)));
    const p = adj(k / n); const [l, h] = betaInterval(k, n);
    const aa = k + 0.5, bb = n - k + 0.5; const v = aa * bb / ((aa + bb) ** 2 * (aa + bb + 1)) / (1 - f) ** 2;
    est += N * p; varSum += N * N * v;
    return { a, b, N, n, k, p: +p.toFixed(3), lo: +adj(l).toFixed(3), hi: +adj(h).toFixed(3), tested: true };
  });
  const sd = Math.sqrt(varSum);
  const quality = fk.length < 6 ? "few-fakes" : f > 0.25 ? "unreliable" : "ok";
  return {
    est: Math.round(est / 10) * 10, lo: Math.max(0, Math.round((est - 1.645 * sd) / 10) * 10), hi: Math.round((est + 1.645 * sd + 0.05 * untested) / 10) * 10,
    bands, fake: { y: fy, n: fk.length, f: +f.toFixed(2) }, quality, answered: T.ans.length,
  };
}

// ---------- 间隔复习（简化 SM-2）----------
export const DAY = 86400000;
export const REV_NODES = [1, 2, 4, 7, 15, 30];
// 旧记录（按倍数算的间隔）换成节点：间隔落在哪一段就算到哪一节点
export const stageOf = iv => { for (let i = 1; i < REV_NODES.length; i++) if ((iv || 0) <= REV_NODES[i] - REV_NODES[i - 1]) return i; return REV_NODES.length - 1; };
export function nextProg(p0, g, now) { // g: 1 不会/答错  2 模糊  3 认识/答对
  const p = Object.assign({ n: 0, iv: 0, ef: 2.5, lap: 0, first: now }, p0 || {});
  delete p.want;
  // 连续答错 cw、连续答对 cr、累计答错 wr（单词本的分色和排序用；「模糊」两边都清零）
  if (g === 1) { p.cw = (p.cw || 0) + 1; p.cr = 0; p.wr = (p.wr || 0) + 1; } else if (g === 3) { p.cr = (p.cr || 0) + 1; p.cw = 0; } else { p.cw = 0; p.cr = 0; }
  if (g === 1) { if (p.n) p.lap++; p.n = 0; p.iv = 0; p.ef = Math.max(1.3, p.ef - 0.2); p.due = now + 10 * 60000; }
  else {
    // 复习节点（创始人 2026-12-18）：学会后第 1、2、4、7、15、30 天复习；第 30 天那次也答对 = 已掌握（ms），不再复习。「模糊」重复这一次的间隔
    if (p.n === 0) { p.st = 0; p.iv = 1; }
    else {
      if (p.st == null) p.st = stageOf(p.iv);
      if (g === 3) { if (p.st >= REV_NODES.length - 1) { p.ms = 1; p.iv = 3650; } else { p.st++; p.iv = REV_NODES[p.st] - REV_NODES[p.st - 1]; } }
      else p.iv = p.st ? REV_NODES[p.st] - REV_NODES[p.st - 1] : 1;
    }
    p.n++; p.due = now + p.iv * DAY - 2 * 3600000;
  }
  p.last = now;
  return p;
}

// ---------- 四选一的干扰项：和正确释义有重叠（同义、义项重合）的都不要 ----------
export const terms = s => String(s || "").replace(/^[a-z]+\.\s*/gm, "").split(/[，,；;、\n]+/).map(x => x.replace(/[的地得]$/, "").trim()).filter(x => x.length >= 1);
export function overlaps(a, b) {
  const A = terms(a), B = terms(b);
  for (const x of A) for (const y of B) { if (x === y) return true; if (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))) return true; }
  return false;
}
// ---------- 词性缩写：词库（ECDICT）里的 a. / ad. 等改成通用写法，全 App 统一 ----------
// （从这里到「词根词源指令结束」由 tools/build-word-notes.mjs 原样复制进云端函数 word-notes，两边用同一份）
export const POS_MAP = { a: "adj", ad: "adv", interj: "int", vbl: "v", na: "n" };
const POS_HEAD = /^((?:[a-z]+\.(?:\s+|$))+)/; // 词性后面必须有空格（释义里的 a.m. 之类不算）
export function normPos(mean) {
  return String(mean || "").split("\n").map(l => l.replace(POS_HEAD, h => h.replace(/([a-z]+)\./g, (m, t) => (POS_MAP[t] || t) + "."))).join("\n");
}
// 词根与词源（wgn）的 AI 指令：App 自己生成和云端函数 word-notes 生成全站共用的那份，用的是同一段文字（#146）
// items：[{ w: 词, mean: 词库释义（已经 normPos）}]；langName / learner：输出语言的英文全称、简称（shared/i18n.js 的 langName，现在是 Simplified Chinese、Chinese）
export const noteSys = (learner = "Chinese") => `You write concise vocabulary notes for ${learner} learners of English. Reply with JSON only.`;
export const noteMean = mean => String(mean || "").replace(/\.{3,}/g, "…").split("\n")[0];
export const notesMaxTokens = n => 300 + 260 * n;
export function notesPrompt(items, langName = "Simplified Chinese") {
  return `For each English word below, write in ${langName}:
- "root": breakdown into prefix / root / suffix with the meaning of each part, e.g. "in-（不）+ cred（相信）+ -ible（能…的）"; if it cannot be broken down, write how the word was formed instead, e.g. "拟声词", "外来词（法语）", "复合词 boom + town", "缩写词", "源自人名" — never leave it empty;
- "ety": its etymology — origin language and how the meaning developed (at most 60 characters);
- "sum": only when "root" breaks the word into two or more parts: one line showing how the parts make the meaning, in the form "part meaning + part meaning + … → literal meaning → current meaning", e.g. "不 + 相信 + 能…的 → 不能相信的 → 难以置信的", "朝着 + 转 + 人 → 转过身来对着你的人 → 对手"; one short meaning per part, in the same order as "root"; if the literal meaning is already the current meaning, write "part + part → current meaning"; no labels, no full stop; otherwise "".
Do not invent etymology; if it is unknown, use "".
Return {"items":[{"word":"...","root":"...","ety":"...","sum":"..."}]}

Words:
${items.map((it, i) => `${i + 1}. ${it.w}${it.mean ? ` — ${it.mean}` : ""}`).join("\n")}`;
}
// AI 返回的词根词源：按词取出，每项去空白、限 200 个字符。norm：词的归一写法（和 App 的 normWord 相同）
export function parseNotes(j, norm) {
  const got = new Map(), str = v => (typeof v === "string" ? Array.from(v.trim()).slice(0, 200).join("") : ""); // 按字符截（不切开 emoji、生僻字）；和表上「200 字」的限制同一种数法
  for (const it of Array.isArray(j?.items) ? j.items : []) if (it && typeof it.word === "string") got.set(norm(it.word), { root: str(it.root), ety: str(it.ety), sum: /→/.test(str(it.sum)) ? str(it.sum) : "" }); // sum 没有「→」的不算
  return got;
}
// ---------- 词根词源指令结束 ----------
export const posTag = line => { const m = String(line || "").match(/^([a-z]+)\.(?:\s|$)/); return m ? m[1] : ""; };
export const stripPos = line => String(line || "").replace(POS_HEAD, "").trim();
// 词性归组：vt. vi. v. 都算动词
export const posGroup = t => { t = String(t || "").toLowerCase().replace(/\.$/, ""); t = POS_MAP[t] || t; return /^v/.test(t) ? "v" : t; };
// 四选一的正确项：词典释义里和例句用法一致的一行（带词性）。
// 先在「本句词性」对应的行里找和「本句意思」重合的；找不到就用该词性的第一行。
// 不知道本句词性时：按「本句意思」找；仍对不上而词典有多种词性的，返回空（这一题不出四选一，免得给出和例句不符的答案）
export function rightLine(mean, ctxMeaning, ctxPos) {
  const lines = String(mean || "").split("\n").filter(Boolean);
  if (!lines.length) return "";
  const p = posGroup(ctxPos);
  const byPos = p ? lines.filter(l => posGroup(posTag(l)) === p) : [];
  if (p && !byPos.length && lines.some(l => posTag(l))) return "";
  const pool = byPos.length ? byPos : lines;
  if (ctxMeaning) { const hit = pool.find(l => overlaps(l, ctxMeaning)); if (hit) return hit; }
  if (byPos.length) return byPos[0];
  return new Set(lines.map(l => posGroup(posTag(l)))).size > 1 ? "" : lines[0];
}
// 四选一的干扰项：和正确项同一来源（词典释义的一行）、同一格式。
// 正确项带词性：干扰项都取同一词性组（vt. vi. v. 都算动词）的行，优先缩写完全相同的；凑不够就少给（这一题改出别的题型），不混入别的词性。
// 正确项不带词性：干扰项都去掉词性
export function choiceDistractors(right, rightMeanings, candMeans, n = 3) {
  const tag = posTag(right), grp = posGroup(tag);
  const exact = [], group = [], plain = [];
  for (const mean of candMeans) {
    const lines = String(mean || "").split("\n").filter(Boolean);
    if (!lines.length) continue;
    if (!tag) { plain.push(stripPos(lines[0])); continue; }
    const hit = lines.find(l => posTag(l) === tag) || lines.find(l => posGroup(posTag(l)) === grp);
    if (hit) (posTag(hit) === tag ? exact : group).push(hit);
  }
  if (!tag) return pickDistractors(rightMeanings, plain, n);
  const ds = pickDistractors(rightMeanings, exact, n);
  return ds.length >= n ? ds : pickDistractors(rightMeanings, [...exact, ...group], n);
}
export function pickDistractors(rightMeanings, candidates, n = 3) {
  const out = [];
  for (const m of candidates) {
    if (!m || rightMeanings.some(r => overlaps(r, m)) || out.some(o => overlaps(o, m))) continue;
    out.push(m); if (out.length === n) break;
  }
  return out;
}

// ---------- 流式返回（#42）：例句一句一句显示 ----------
// AI 还没写完的 JSON 里，取出已经写完整的例句对象 {"en":…,"m":…,"p":…}（按出现顺序）。
// 只认 "s"（或 "sentences"）数组里的对象；没写完的最后一个对象不算
export function partialSentences(text) {
  text = String(text || "");
  const out = [];
  const start = text.search(/"(?:s|sentences)"\s*:\s*\[/);
  if (start < 0) return out;
  let i = text.indexOf("[", start) + 1;
  while (i < text.length) {
    while (i < text.length && /[\s,]/.test(text[i])) i++;
    if (text[i] !== "{") break; // 数组结束（]）或者还没写到
    let depth = 0, inStr = false, esc = false, j = i;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true; else if (ch === "{") depth++; else if (ch === "}") { depth--; if (!depth) break; }
    }
    if (j >= text.length) break; // 这个对象还没写完
    try { const o = JSON.parse(text.slice(i, j + 1)); if (o && typeof (o.en ?? o.t) === "string" && (o.en ?? o.t).trim()) out.push(o); } catch {} // 日韩的句子字段是 t
    i = j + 1;
  }
  return out;
}
// 一次请求几个词时：按 "word" 分段，各段取出写完整的例句 → [{ word, s: [...] }]（"word" 要写在 "s" 前面，提示词里的格式就是这样）
export function partialItems(text) {
  text = String(text || "");
  const re = /"word"\s*:\s*"((?:[^"\\]|\\.)*)"/g; const marks = [];
  for (let m; (m = re.exec(text));) { try { marks.push({ word: JSON.parse(`"${m[1]}"`), at: m.index }); } catch {} }
  return marks.map((m, i) => ({ word: m.word, s: partialSentences(text.slice(m.at, i + 1 < marks.length ? marks[i + 1].at : text.length)) }));
}
// 服务器推送事件（text/event-stream）的一段文字 → 新增的正文。OpenAI 兼容接口：choices[0].delta.content；Claude：content_block_delta 的 delta.text
// （思考块的 thinking_delta 不算正文）；Claude 的结束原因在 message_delta 的 delta.stop_reason。
// buf 是上次没处理完的半行；返回 { text, buf, stop }
export function sseText(buf, chunk) {
  const lines = (buf + chunk).split(/\r?\n/); const rest = lines.pop();
  let text = "", stop = "", error = "", end = false;
  for (const l of lines) {
    const m = l.match(/^data:\s?(.*)$/); if (!m) continue;
    if (m[1] === "[DONE]") { end = true; continue; }
    try {
      const j = JSON.parse(m[1]);
      text += j.choices?.[0]?.delta?.content || (j.type === "content_block_delta" && j.delta?.type !== "thinking_delta" ? j.delta?.text || "" : "");
      if (j.type === "message_delta" && j.delta?.stop_reason) stop = j.delta.stop_reason;
      if (j.choices?.[0]?.finish_reason) stop = j.choices[0].finish_reason; // OpenAI 兼容接口的结束原因（length = 被截断）
      if (j.type === "message_stop" || j.choices?.[0]?.finish_reason) end = true;
      // 流式中途的错误事件（Claude：type=error，如高峰时的 overloaded_error；OpenAI 兼容：error 字段）
      if (j.type === "error" || (j.error && !j.choices)) error = j.error?.message || j.error?.type || $t("sseText.k1fcel");
    } catch {}
  }
  return { text, buf: rest, stop, error, end };
}


// ---------- 日语例句（#62）----------
// 句子生成时先用 kuromoji 分好词，存成 k = [[表层, 原形, 品词, 细分, 读音(片假名)], …]，读取、显示时同步用（分词库要下载约 18MB，只在生成时用）
export const kata2hira = s => String(s || "").replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
export const jaPack = toks => toks.map(t => [t.surface_form, !t.basic_form || t.basic_form === "*" ? t.surface_form : t.basic_form, t.pos || "", t.pos_detail_1 || "", t.reading || ""]);
// 不算生词的：助词、助动词、符号；数词；只有标点、数字、空白、拉丁字母的
const JA_FREE = new Set(["助詞", "助動詞", "記号", "フィラー"]);
const JA_PLAIN = /^[\s\p{P}\p{S}\p{N}A-Za-zＡ-Ｚａ-ｚ]+$/u;
// 句中每个词的字符位置
function jaOffsets(k) { const o = []; let p = 0; for (const t of k) { o.push(p); p += t[0].length; } o.push(p); return o; }
// 目标词的位置：一个词的原形（或表层）是目标的表记、读音或别的写法；或者连续几个词拼起来（前面取表层、最后一个取原形）等于它们，最多 4 个词
export function jaTargetSpans(k, target, forms = []) {
  const [head, rd] = String(target).split("|");
  const keys = new Set([head, rd, ...forms].filter(Boolean));
  const off = jaOffsets(k), out = [];
  for (let i = 0; i < k.length; i++) {
    if (JA_FREE.has(k[i][2]) && !keys.has(k[i][0])) continue;
    let pre = "";
    for (let j = i; j < Math.min(k.length, i + 4); j++) {
      if (keys.has(pre + k[j][1]) || keys.has(pre + k[j][0])) { out.push([off[i], off[j + 1], i, j + 1]); i = j; break; }
      pre += k[j][0];
    }
  }
  return out;
}
// lookup(原形, 这个词) → 词库里的候选词键（最可信的在前）；known(词键) → 是否掌握
export function checkJa(k, target, lookup, known, forms = []) {
  const spans = jaTargetSpans(k, target, forms);
  const inT = new Set(); for (const [, , a, b] of spans) for (let i = a; i < b; i++) inT.add(i);
  const unknown = [], names = [];
  k.forEach((t, idx) => {
    if (inT.has(idx)) return;
    const [sf, base, pos, p1] = t;
    if (JA_FREE.has(pos) || p1 === "数" || JA_PLAIN.test(sf)) return;
    if (p1 === "固有名詞") { if (!names.includes(sf)) names.push(sf); return; }
    const c = lookup(base, t);
    if (!c.length) { if (p1 === "非自立" || p1 === "接尾" || pos === "接頭詞") return; if (!unknown.includes(base)) unknown.push(base); return; }
    if (!known(c[0]) && !unknown.includes(c[0])) unknown.push(c[0]);
  });
  return { hit: spans.length > 0, spans, unknown, names, extra: unknown.length + names.length };
}

// ---------- 韩语例句（#63）：AI 在每句后列出句中实词的原形 w，这里按规则核对后再判断生词 ----------
// 韩语活用会改词干的最后一个音节（쓰다→써요、듣다→들어요、하다→해요），所以「在句中出现」按：词干除最后一个音节外原样出现，
// 紧接着的音节和词干最后一个音节的首辅音相同；只有一个音节的词干同样按首辅音比较
const isHangul = ch => !!ch && ch >= "가" && ch <= "힣";
// 可以接在词中间的补助用言（只有一个音节的词干）
const KO_AUX = new Set(["지", "보", "주", "두", "놓", "있", "싶", "않", "말", "하", "되", "오", "가", "내"]);
const cho = ch => Math.floor((ch.charCodeAt(0) - 0xac00) / 588);
export const koStemOf = lemma => { const h = String(lemma).replace(/#.*$/, ""); return h.length > 1 && h.endsWith("다") ? h.slice(0, -1) : h; };
// 返回词在句中所有可能的位置 [[起, 止], …]（没有就是空数组）
export function koFindAll(text, lemma) {
  const stem = koStemOf(lemma); if (!stem) return [];
  const out = [];
  for (let i = text.indexOf(stem); i >= 0; i = text.indexOf(stem, i + 1)) out.push([i, i + stem.length]);
  const last = stem[stem.length - 1]; if (!isHangul(last)) return out;
  const pre = stem.slice(0, -1);
  for (let i = 0; i + pre.length < text.length; i++) {
    if (pre && !text.startsWith(pre, i)) continue;
    if (!pre && i > 0 && isHangul(text[i - 1]) && !KO_AUX.has(stem)) continue; // 单音节词干只在一个词的开头找（补助动词 -어 주다、-어 보다、-어지다 等可以接在词中间）
    const ch = text[i + pre.length];
    if (isHangul(ch) && ch !== last && cho(ch) === cho(last)) out.push([i, i + pre.length + 1]);
  }
  // 르 不规则：모르다→몰라요、부르다→불러요（词干倒数第二个音节加收音 ㄹ）
  if (last === "르" && pre && isHangul(pre[pre.length - 1])) { const p2 = pre.slice(0, -1) + String.fromCharCode(pre.charCodeAt(pre.length - 1) + 8 * ((pre.charCodeAt(pre.length - 1) - 0xac00) % 28 === 0)); for (let i = text.indexOf(p2); i >= 0; i = text.indexOf(p2, i + 1)) out.push([i, i + p2.length]); }
  return out;
}
export const koFind = (text, lemma) => koFindAll(text, lemma)[0] || null;
// lemmas：AI 给的原形；lookup(原形) → 词键候选；known(词键)。
// 不合格（返回 hit=false）：目标词不在原形里或句中找不到；有原形在句中找不到（AI 写错原形）；有一个词（按空格分）没有任何原形对得上（可能漏报了生词）
export function checkKo(text, lemmas, target, lookup, known) {
  const bad = { hit: false, spans: [], unknown: [], names: [], extra: 0 };
  if (!Array.isArray(lemmas) || !lemmas.length) return bad;
  const th = String(target).replace(/#.*$/, "");
  const ls = [...new Set(lemmas.map(x => String(x || "").trim()).filter(Boolean))];
  // 이다（이에요、예요、입니다，在元音后常常整个省掉）不核对位置
  const found = ls.filter(l => l !== "이다").map(l => [l, koFindAll(text, l)]);
  if (found.some(([, f]) => !f.length)) return bad;
  const tg = found.find(([l]) => l === th); if (!tg) return bad;
  // 每个「词」（空格分开、去掉标点）至少有一个原形可能落在里面
  const cover = new Set(); for (const [, fs] of found) for (const [a, b] of fs) for (let i = a; i < b; i++) cover.add(i);
  for (const m of text.matchAll(/[가-힣]+/g)) { let ok = false; for (let i = m.index; i < m.index + m[0].length; i++) if (cover.has(i)) { ok = true; break; } if (!ok) return bad; }
  const unknown = [];
  for (const [l] of found) { if (l === th) continue; const c = lookup(l); if (!c.length) { if (!unknown.includes(l)) unknown.push(l); continue; } if (!known(c[0]) && !unknown.includes(c[0])) unknown.push(c[0]); }
  // 目标词的位置：词干原样出现的优先，其次在一个词开头的，最后是接在词中间的
  const stem = koStemOf(th), score = ([a, b]) => (text.slice(a, b) === stem ? 0 : a === 0 || !isHangul(text[a - 1]) ? 1 : 2);
  const best = tg[1].slice().sort((x, y) => score(x) - score(y) || x[0] - y[0])[0];
  return { hit: true, spans: [best], unknown, names: [], extra: unknown.length };
}

// ---------- 日语「选择读音」的干扰项（#101，教研建议）：用词里各个汉字的其他读音拼，送假名原样保留；不用外来语和带「ー」的读音 ----------
// row：ja-kanji.json 的一行 [音读, 训读, 简体]。训读去掉送假名部分（「.」后面）和接头接尾标记「-」
export function kanjiReadings(row) {
  if (!row) return [];
  const on = String(row[0] || "").split("、").map(kata2hira), kun = String(row[1] || "").split("、").map(x => x.replace(/-/g, "").split(".")[0]);
  return [...new Set([...on, ...kun].filter(x => x && /^[ぁ-ゖ]+$/.test(x)))];
}
// 汉字后面紧跟送假名时能用的读音：音读 + 带「.」的训读词干（なや.む → なや）。不带「.」的整词训读（なやみ、わび）后面再接送假名会重复（なやみむ）
export function kanjiStems(row) {
  if (!row) return [];
  const on = String(row[0] || "").split("、").map(kata2hira), kun = String(row[1] || "").split("、").filter(x => x.includes(".")).map(x => x.replace(/-/g, "").split(".")[0]);
  return [...new Set([...on, ...kun].filter(x => x && /^[ぁ-ゖ]+$/.test(x)))];
}
const DAKU = { か: "が", き: "ぎ", く: "ぐ", け: "げ", こ: "ご", さ: "ざ", し: "じ", す: "ず", せ: "ぜ", そ: "ぞ", た: "だ", ち: "ぢ", つ: "づ", て: "で", と: "ど", は: "ば", ひ: "び", ふ: "ぶ", へ: "べ", ほ: "ぼ" };
// 这一段读音是不是这个字的某个读音（允许连浊、促音化：学校 がっこう 的「がっ」）
const readingFits = (seg, rs) => rs.some(r => seg === r || (DAKU[r[0]] && seg === DAKU[r[0]] + r.slice(1)) || (/[つくちき]$/.test(r) && seg === r.slice(0, -1) + "っ"));
// 把写法和读音对齐：连续的汉字一段（逐字切分，尽量让每个字的读音对得上），假名原样对上假名。对不上返回 null
export function jaSplitReading(head, right, readingsOf) {
  const parts = []; for (const ch of head) { const k = /\p{Script=Han}|々/u.test(ch); const last = parts[parts.length - 1]; if (last && last.k === k) last.s += ch; else parts.push({ k, s: ch }); }
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = right.match(new RegExp("^" + parts.map(p => p.k ? "(.+?)" : esc(kata2hira(p.s))).join("") + "$"));
  if (!m) return null;
  const out = []; let gi = 0;
  for (const p of parts) {
    if (!p.k) { out.push({ t: kata2hira(p.s) }); continue; }
    const R = m[++gi], ks = [...p.s], n = ks.length;
    // 逐字切分：每个字至少一个假名，取对得上的字最多的切法
    let best = null;
    const go = (i, j, acc, sc) => { if (i === n) { if (j === R.length && (!best || sc > best.sc)) best = { acc, sc }; return; }
      for (let e = j + 1; e <= R.length - (n - i - 1); e++) { const seg = R.slice(j, e); go(i + 1, e, [...acc, { k: ks[i], cur: seg }], sc + (readingFits(seg, readingsOf(ks[i])) ? 1 : 0)); } };
    go(0, 0, [], 0);
    if (!best) return null;
    out.push(...best.acc.map(x => ({ ...x, fit: readingFits(x.cur, readingsOf(x.k)) })));
  }
  return out;
}
// 换掉对得上的字的读音，拼出几个像样的错误读音（不等于正确读音和 bad 里的任何一个）
// 只有一个汉字的词（空く、良い、皆）不拼：同一个字的另一个训读常常也是这个写法的正确读音（空く あく、良い いい），交给其他词的读音
// stemsOf(字)：汉字后面紧跟送假名时只用这些读音（音读和带「.」的训读词干），不传就用 readingsOf
export function jaReadingVariants(head, right, readingsOf, bad = new Set(), n = 3, rand = Math.random, stemsOf = null) {
  if ([...head].filter(ch => /\p{Script=Han}|々/u.test(ch)).length < 2) return [];
  const segs = jaSplitReading(head, right, readingsOf); if (!segs) return [];
  const slots = segs.map((s, i) => s.k && s.fit ? i : -1).filter(i => i >= 0);
  if (!slots.length) return [];
  const out = new Set();
  for (let t = 0; t < 300 && out.size < n * 4; t++) {
    const pick = segs.map((s, i) => {
      if (s.t != null) return s.t;
      if (!slots.includes(i) || rand() < 0.35) return s.cur;
      const okuri = stemsOf && segs[i + 1]?.t != null; // 后面紧跟送假名
      const alts = (okuri ? stemsOf(s.k) : readingsOf(s.k)).filter(r => r !== s.cur); return alts.length ? alts[Math.floor(rand() * alts.length)] : s.cur;
    }).join("");
    if (pick !== right && !bad.has(pick) && /^[ぁ-ゖ]+$/.test(pick)) out.add(pick);
  }
  return shuffle([...out], rand).slice(0, n);
}

// ---------- 英语例句：指令和词库（App 自己生成和云端函数 word-notes 生成全站共用的例句用同一份，#146） ----------
export const IRREG = { am: "be", are: "be", is: "be", was: "be", were: "be", been: "be", being: "be", has: "have", had: "have", does: "do", did: "do", done: "do",
  me: "i", my: "i", mine: "i", us: "we", our: "we", ours: "we", him: "he", his: "he", her: "she", hers: "she", them: "they", their: "they", theirs: "they", its: "it",
  an: "a", children: "child", men: "man", women: "woman", people: "person", feet: "foot", teeth: "tooth", mice: "mouse", better: "good", best: "good", worse: "bad", worst: "bad" };
// 词库行 [词, 音标, 释义, 标签, 词频排名, 词性, 变形] → 检查例句用的 lex（has / forms）和词频排名
export function lexFromRows(rows) {
  const byWord = new Map(), forms = new Map();
  for (const r of rows) {
    if (!Array.isArray(r) || typeof r[0] !== "string") continue;
    byWord.set(r[0], { mean: r[2], rank: Number(r[4]) || 1e6 });
    for (const fm of r[6] ? String(r[6]).split(" ") : []) { if (!forms.has(fm)) forms.set(fm, []); forms.get(fm).push(r[0]); }
  }
  for (const [fm, w] of Object.entries(IRREG)) { if (!forms.has(fm)) forms.set(fm, []); forms.get(fm).unshift(w); }
  return { has: w => byWord.has(w), forms: w => forms.get(w) || [], get: w => byWord.get(w), size: byWord.size };
}
// list：[{ w, mean, n, avoid?, old? }]；known：学习者认识的词数；level：只用最常见的多少个词；lang：学习者母语（英文简称）
export function sentPromptEn(list, { known, level, lang = "Chinese", zh = false }) { // zh：同时写出整句译文（App 里现场生成时用；云端函数不传，照旧不写）
  return `The learner knows about ${known} English words — roughly only the ${level} most frequent words.
For each target, write the number of different example sentences given in brackets:
- use the target (any inflected form is fine); cover its common meanings across the sentences, one clear meaning per sentence;
- 6 to 14 words, natural and everyday, concrete situations, each sentence in a different context;
- every other word must be a very common word the learner surely knows; avoid rare words, idioms, slang and names of people or places;
- "m": the short ${lang} meaning of the target in THIS sentence (2–8 characters).${zh ? `
- "zh": a natural ${lang} translation of the whole sentence.` : " Do not translate the sentence."}
- "p": the part of speech of the target in THIS sentence: n, v, adj, adv, prep, conj, pron, num or int.
Return {"items":[{"word":"...","s":[{"en":"...","m":"..."${zh ? ',"zh":"..."' : ""},"p":"..."}]}]}

Targets:
${list.map((x, i) => `${i + 1}. ${x.w}${x.mean ? ` — ${x.mean}` : ""} (write ${x.n} sentences)${x.avoid?.length ? ` (do NOT use these words, they are too hard: ${x.avoid.join(", ")})` : ""}${x.old?.length ? ` (must differ from these and preferably show a different meaning, usage or collocation: ${x.old.map(s => `"${s}"`).join("; ")})` : ""}`).join("\n")}`;
}
export const SENT_SYS_EN = lang => `You write example sentences for an English vocabulary app. The learner's native language is ${lang}. Reply with JSON only.`;
export const TR_SYS = langFull => `You translate sentences into natural ${langFull}. Reply with JSON only.`;
export const trPrompt = texts => `Translate each sentence below. Return {"t":["..."]} with one translation per sentence, in the same order.\n\n${texts.map((t, i) => `${i + 1}. ${t}`).join("\n")}`;
// ---------- 英语例句指令结束 ----------

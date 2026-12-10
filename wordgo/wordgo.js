// 单词go：先测词汇量 → 选单词本 → 看例句背单词（例句尽量只用你已掌握的词）
// 和刷题 App、书读、知万物共用同一个网站、同一个 Supabase 账号、同一张 items 表、同一个本地数据库（IndexedDB "study-cards"）。
// 新增的数据种类（items.kind，其他 App 也可以直接读写）：
//   wgt     词汇量测试结果  id wgt_<语言>        { est, lo, hi, bands:[{a,b,N,n,k,p,lo,hi,tested}], yes:[词], no:[词], verified:[词], fake:{y,n,f}, quality, at, hist:[{at,est}] }
//   wgw     单词学习进度    id wgw_<语言>_<词>   { n, iv, ef, due, lap, first, last, known?, knownPrev?, want? }（iv 天数；known=手动标为已掌握；want=要学）
//   wgs     例句            id wgs_<语言>_<词>   { s:[{ en, zh, m, v, src }], hidden:[换掉或退役的句子], u:{句子: 出现次数}, short?, shortMax?, at }（m=这句里的意思，v=校验规则版本）
//   wgc     自建单词本      id wgc_<id>          { name, lang, words:[原文], m:{原文: 释义}, at }
//   wgn     单词解析（AI）  id wgn_<语言>_<词>   { ety: 词源, root: 词根词缀, mem: 记忆方法, src, at }
//   wgconf  单词go 设置     id wgconf            { book, round, mode, dailyMax, qtypes:{choice,rate}, maxExtra, skipInferred }（round=每轮新词数；mode=fixed|low|mid|high；dailyMax=每日新词上限；旧字段 daily 作为 round 的初始值）
// 另外：刷题 App 的「单词本」（deck vocabulary-book，card id vocab_<词> {q:词, a:释义}）在这里也能当单词本背，也能往里加词。
// 版本号：上线一次最后一位数字加一（1.01 → 1.02），同一次上线前的测试版改字母（a → b）
import { createStore } from "../shared/store.js";
import { renderAccount } from "../shared/account.js";
import * as C from "./core.js?v=1.03b";
const VERSION = "1.03b";
const SUPABASE_ESM = "../vendor/supabase.js";
const LANG = "en"; // 第一版只做英语；数据和代码都按语言分开，以后加日语、韩语

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms); }
// 音效（与刷题 App 相同的合成音；音量 settings.soundVolume，0 为关闭）
let audioCtx = null;
const SFX = {
  click: [[720, 0, 0.04, 0.08]],
  correct: [[660, 0.05, 0.11, 0.12], [880, 0.18, 0.15, 0.12]],
  wrong: [[220, 0.05, 0.13, 0.11], [165, 0.2, 0.17, 0.11]],
  navigate: [[440, 0, 0.045, 0.045]],
  done: [[660, 0, 0.1, 0.08], [880, 0.12, 0.16, 0.08], [1040, 0.32, 0.22, 0.08]],
};
function sfx(kind) {
  try {
    const vol = (settings.soundVolume ?? 30) / 30;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!vol || !AC || !SFX[kind]) return;
    audioCtx ||= new AC();
    const run = () => {
      const now = audioCtx.currentTime;
      for (const [f, d, dur, v] of SFX[kind]) {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = "sine"; o.frequency.setValueAtTime(f, now + d);
        g.gain.setValueAtTime(0.0001, now + d);
        g.gain.exponentialRampToValueAtTime(v * vol, now + d + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, now + d + dur);
        o.connect(g); g.connect(audioCtx.destination); o.start(now + d); o.stop(now + d + dur + 0.01);
      }
      window.__sfx = (window.__sfx || []).concat(kind); // 测试用记录
    };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
const shuffle = a => C.shuffle(a);
const DAY = C.DAY;
const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const readLS = k => { try { return JSON.parse(localStorage.getItem(k) || "{}"); } catch { return {}; } };
const writeLS = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 打开中的确认框和菜单：换账号/退出时一律关掉并按「取消」返回 null（R3-01）；关闭时账号代次变了也返回 null
const openBoxes = new Set();
const closeBoxes = () => [...openBoxes].forEach(f => f(null));
const ctxNow = () => (typeof store === "undefined" ? null : store.ctx());
const sameCtx = (a, b) => !a || !b || (a.owner === b.owner && a.epoch === b.epoch);
function confirmBox(text, ok = "确定", cancel = "取消") {
  const c0 = ctxNow();
  return new Promise(res => {
    const m = document.createElement("div"); m.className = "menu";
    m.innerHTML = `<div class="box"><div class="confirm-text">${esc(text).replace(/\n/g, "<br>")}</div><button data-v="1">${esc(ok)}</button><button class="ghost" data-v="0">${esc(cancel)}</button></div>`;
    const done = v => { if (!m.isConnected) return; m.remove(); openBoxes.delete(done); res(v === null || !sameCtx(c0, ctxNow()) ? null : v); };
    openBoxes.add(done);
    m.onclick = e => { const v = e.target.closest("button")?.dataset.v; if (v != null) done(v === "1"); };
    document.body.appendChild(m);
  });
}
function menuPick(title, labels) {
  const c0 = ctxNow();
  return new Promise(res => {
    const m = document.createElement("div"); m.className = "menu";
    m.innerHTML = `<div class="box"><div class="muted">${esc(title)}</div>${labels.map((l, i) => `<button class="secondary" data-i="${i}">${esc(l)}</button>`).join("")}<button class="ghost" data-i="-1">取消</button></div>`;
    const done = v => { if (!m.isConnected) return; m.remove(); openBoxes.delete(done); res(v === null || !sameCtx(c0, ctxNow()) ? -1 : v); };
    openBoxes.add(done);
    m.onclick = e => { const i = e.target.closest("button")?.dataset.i; if (e.target === m || i != null) done(i == null ? -1 : +i); };
    document.body.appendChild(m);
  });
}

// ---------- 账号代次：换账号、退出、清库时加一，旧的后台任务结果一律丢弃 ----------
let epoch = 0;
let curOwner = null;      // 内存里这些数据属于哪个账号（null = 未登录时的本机数据）
let locked = false;       // 本机数据属于某个账号，但现在没登录：不显示也不读写
const aborters = new Set();
function bumpEpoch() { epoch++; for (const a of aborters) try { a.abort(); } catch {} aborters.clear(); gen.want = []; gen.busy.clear(); gen.failed.clear(); gen.err = ""; gen.noKey = false; notes.busy.clear(); notes.failed.clear(); sess = null; test = null; knownCache = null; wordsCache.clear(); }
const ownerKey = () => curOwner || "guest";

// ---------- 设置（每台设备各自保存：AI Key、朗读、用量）----------
const SET_KEY = "wg_settings";
const otherApps = () => [readLS("sd_settings"), readLS("sc_settings")]; // 书读、刷题 App（每次现读，别的页面改了也能拿到）
const APP_NAMES = ["书读", "刷题 App"];
const PROVIDERS = {
  openai: { name: "OpenAI", base: "https://api.openai.com/v1", keyHint: "sk-…", models: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"], json: true },
  claude: { name: "Anthropic Claude", keyHint: "sk-ant-…", models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] },
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com/v1", keyHint: "sk-…", models: ["deepseek-flash", "deepseek-v4-pro"], json: true },
  qwen: { name: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", keyHint: "sk-…", models: ["qwen-plus", "qwen-turbo", "qwen-max"], json: true },
  custom: { name: "自定义（OpenAI 兼容）", keyHint: "", models: [] },
};
// keyMode：inherit 先用自己的、没有就沿用书读/刷题 App 的；own 只用单词go 里填的；off 不用 AI
const settings = Object.assign({ provider: "openai", keys: {}, models: {}, customBase: "", keyMode: "inherit", rate: 0.9, soundVolume: 30, autoSay: true, showZh: true, showGloss: true, showPh: true, showPos: true, showMean: true, showRoot: true, showEty: true, showMem: true, showEx: true, fontScale: 1, fontFamily: "sans", theme: "auto", brightness: 100, prefetch: 3, dailyCap: 40 }, readLS(SET_KEY));
const saveSettings = () => writeLS(SET_KEY, settings);
// 1.03：自动朗读例句改为默认开启（以前保存过 autoSay:false 的也开启一次，之后按用户的选择）
if (!settings.autoSayV) { settings.autoSay = true; settings.autoSayV = 1; saveSettings(); }
// 单词卡片的各部分（「⋯」里可以分别开关）
const CARD_PARTS = [["Ph", "音标"], ["Pos", "词性"], ["Mean", "释义"], ["Root", "词根"], ["Ety", "词源"], ["Mem", "记忆方法"], ["Ex", "例句"]];
// 显示设置：主题、亮度、字号、字体、例句翻译和生词释义的显示
function applyDisplay() {
  const r = document.documentElement;
  if (settings.theme === "light" || settings.theme === "dark") r.dataset.theme = settings.theme; else delete r.dataset.theme;
  r.style.setProperty("--fs", String(settings.fontScale || 1));
  r.classList.toggle("serif", settings.fontFamily === "serif");
  r.classList.toggle("no-zh", settings.showZh === false);
  r.classList.toggle("no-gloss", settings.showGloss === false);
  for (const k of CARD_PARTS.map(x => x[0])) r.classList.toggle("no-" + k.toLowerCase(), settings["show" + k] === false);
  let dim = document.getElementById("dim");
  if (!dim) { dim = document.createElement("div"); dim.id = "dim"; document.body.appendChild(dim); }
  dim.style.opacity = String(Math.max(0, Math.min(0.6, (100 - (settings.brightness ?? 100)) / 100)));
}
applyDisplay();
function aiConf(p = settings.provider) {
  if (!PROVIDERS[p]) p = "openai";
  if (settings.keyMode === "off") return { off: true, p };
  const apps = settings.keyMode === "inherit" ? otherApps() : [];
  let key = settings.keys[p] || "", keyFrom = key ? "单词go" : "";
  if (!key) { const i = apps.findIndex(s => (s.keys || {})[p]); if (i >= 0) { key = apps[i].keys[p]; keyFrom = APP_NAMES[i]; } }
  let model = settings.models[p] || "", modelFrom = model ? "单词go" : "";
  if (!model) { const i = apps.findIndex(s => (s.models || {})[p]); if (i >= 0) { model = apps[i].models[p]; modelFrom = APP_NAMES[i]; } }
  if (!model) { model = PROVIDERS[p].models[0] || ""; modelFrom = "默认"; }
  const base = p === "custom" ? settings.customBase || apps.map(s => s.customBase).find(Boolean) || "" : PROVIDERS[p].base || "";
  return { p, key, keyFrom, model, modelFrom, base: base.replace(/\/+$/, "") };
}
// 用量（按账号、按天，存本机；服务商不提供余额查询接口，这里只记实际发生的请求和 token）
const usageKey = () => `wg_usage_${ownerKey()}`;
function usage() { const u = readLS(usageKey()); return u.day === dayKey() ? u : { day: dayKey(), req: 0, inTok: 0, outTok: 0, model: "" }; }
function addUsage(inTok, outTok, model) { const u = usage(); u.req++; u.inTok += inTok || 0; u.outTok += outTok || 0; u.model = model; writeLS(usageKey(), u); }

// ---------- local store + 账号 + 同步：统一走 shared/store.js（与另外三个 App 同一套）----------
const sbUrl = () => readLS("sc_settings").supabaseUrl || window.APP_CONFIG?.SUPABASE_URL || "";
const sbKey = () => readLS("sc_settings").supabaseKey || window.APP_CONFIG?.SUPABASE_ANON_KEY || "";
let sb = null, sbUser = null;
const setDot = s => { $("#sync-dot").className = s || ""; };
const store = createStore({
  app: "wordgo", supabaseEsm: SUPABASE_ESM, sbUrl, sbKey, toast, banner: false, settingsHash: "#/settings", accountHash: "#/settings/account",
  onSyncState: setDot,
  confirmClaim: n => confirmBox(`此设备上有 ${n} 条未同步的学习记录，是否归入当前账户？`, "归入", "暂不"),
  // 换账号、退出、别的页面清库：先作废所有后台任务，再换数据
  // 换账号、退出、别的标签换了账号：作废所有后台任务和背词/测试会话，离开背词页（R17-01）
  onCancel: () => {
    bumpEpoch(); closeBoxes();
    if (booted) { try { V().innerHTML = ""; } catch {} if (!/^#\/(settings)?$/.test(location.hash)) history.replaceState(null, "", location.pathname + "#/"); }
  },
  onAccount: () => { sbUser = store.user; curOwner = store.owner; locked = store.locked; knownCache = null; wordsCache.clear(); if (booted) route(); },
  onData: info => {
    if (!info) { knownCache = null; wordsCache.clear(); if (booted && ["home", "books", "book", "settings"].includes(view.name)) route(); return; }
    let changed = false;
    for (const it of info.items) { dirtyCaches(it.kind); if (/^wg/.test(it.kind) || it.kind === "card" || it.kind === "deck") changed = true; }
    if (changed && info.pulled && ["home", "books", "book"].includes(view.name)) route();
  },
});
const items = store.items;
const live = it => it && !it.deleted;
const all = kind => store.all(kind);
const get = id => store.get(id);
// ctx：异步操作（菜单、确认框）开始时的账号代次；在 inCtx(ctx, fn) 里同步调用的写入都用它，不重新取当前代次（R3-01）
let opCtx = null;
const inCtx = (c, fn) => { const prev = opCtx; opCtx = c; try { return fn(); } finally { opCtx = prev; } };
function put(kind, id, data, delay, ctx) {
  if (locked) return null;
  const it = store.put(kind, id, data, { delay, ctx: ctx || opCtx || undefined }); dirtyCaches(kind); return it;
}
function remove(ids) {
  if (locked) return;
  for (const it of store.removeMany(ids, { clear: true, ctx: opCtx || undefined })) dirtyCaches(it.kind);
}
async function reloadItems() { await store.reload(); knownCache = null; wordsCache.clear(); }
const syncNow = manual => store.syncNow(manual);
const scheduleSync = delay => store.schedule(delay);

// ---------- 跟账号走、会同步的设置 ----------
const conf = () => { const c = Object.assign({ book: "tag:cet4", daily: 10, mode: "fixed", dailyMax: 50, qtypes: { choice: true, rate: true }, maxExtra: 0, skipInferred: false }, get("wgconf")?.data || {}); c.round ??= c.daily; return c; };
// 自适应学习强度：一轮新词中「不认识」的比例达到该值就停止（「模糊」算半个），且至少 2 个不认识
const MODES = { fixed: "固定数量", low: "低", mid: "中", high: "高" };
const STOP_AT = { low: 0.2, mid: 0.3, high: 0.5 };
function roundVerdict(s) {
  const c = conf(); const nw = s.newWords || [];
  let miss = 0;
  for (const w of nw) { const f = s.first[w]; if (!f) continue; if (f.g === 1) miss += 1; else if (f.g === 2) miss += 0.5; }
  const ratio = nw.length ? miss / nw.length : 0;
  const capLeft = Math.max(0, c.dailyMax - todayCounts().fresh);
  const stop = c.mode !== "fixed" && STOP_AT[c.mode] != null && nw.length > 0 && miss >= 2 && ratio >= STOP_AT[c.mode];
  return { miss, ratio, n: nw.length, stop, capLeft };
}
const setConf = patch => put("wgconf", "wgconf", { ...conf(), ...patch });

// ---------- 词库 ----------
// data/en.json 来自 ECDICT（MIT）：每行 [词, 音标, 中文释义, 考试标签位, 词频排名, 词性, 变形]
const TAGS = [["zk", "中考"], ["gk", "高考"], ["cet4", "四级"], ["cet6", "六级"], ["ky", "考研"], ["toefl", "托福"], ["ielts", "雅思"], ["gre", "GRE"]];
const IRREG = { am: "be", are: "be", is: "be", was: "be", were: "be", been: "be", being: "be", has: "have", had: "have", does: "do", did: "do", done: "do",
  me: "i", my: "i", mine: "i", us: "we", our: "we", ours: "we", him: "he", his: "he", her: "she", hers: "she", them: "they", their: "they", theirs: "they", its: "it",
  an: "a", children: "child", men: "man", women: "woman", people: "person", feet: "foot", teeth: "tooth", mice: "mouse", better: "good", best: "good", worse: "bad", worst: "bad" };
const dict = { ready: false, byWord: new Map(), list: [], forms: new Map(), fakes: [], pools: null };
const lex = { has: w => dict.byWord.has(w), forms: w => dict.forms.get(w) || [] };
let dictPromise = null;
function loadDict() {
  return dictPromise ||= (async () => {
    const [d, f] = await Promise.all([fetch("data/en.json").then(r => { if (!r.ok) throw new Error("词库下载失败（" + r.status + "）"); return r.json(); }), fetch("data/en-fake.json").then(r => { if (!r.ok) throw new Error("词库下载失败"); return r.json(); })]);
    for (const [w, ph, mean, tags, rank, pos, forms] of d.rows) {
      const e = { w, ph, mean, tags, rank, pos, forms: forms ? forms.split(" ") : [] };
      dict.byWord.set(w, e); dict.list.push(e);
      for (const fm of e.forms) { if (!dict.forms.has(fm)) dict.forms.set(fm, []); dict.forms.get(fm).push(w); }
    }
    for (const [fm, w] of Object.entries(IRREG)) { if (!dict.forms.has(fm)) dict.forms.set(fm, []); dict.forms.get(fm).unshift(w); }
    dict.fakes = f;
    // 测验抽样的总体：每个词频段里的普通词（和计算词汇量时用的 N_b 是同一批词）
    dict.pools = C.BANDS.map(([a, b]) => dict.list.filter(e => e.rank >= a && e.rank <= b && e.w.length > 2 && !e.w.includes("-") && !["abbr", "int", "art"].includes(e.pos)).map(e => e.w));
    dict.ready = true;
  })().catch(e => { dictPromise = null; throw e; });
}
// 词库外的词、短语：用单词本里写的释义 / 刷题 App 单词本里的释义 / 例句里 AI 给的意思
function customMeaning(w) {
  for (const c of all("wgc")) { const m = c.data.m || {}; for (const k in m) if (normWord(k) === w && m[k]) return m[k]; }
  for (const c of all("card")) if (c.data.deckId === VOCAB_DECK_ID && normWord(c.data.q) === w && c.data.a) return String(c.data.a);
  const s = sentencesOf(w).find(s => s.m); return s ? s.m : "";
}
function entry(w) { return dict.byWord.get(w) || { w, ph: "", mean: customMeaning(w), tags: 0, rank: 1e6, pos: "other", forms: [], virtual: true }; }
const rankOf = w => dict.byWord.get(w)?.rank ?? 1e6;
const shortMean = e => (e?.mean || "").split("\n")[0];
const normWord = raw => String(raw ?? "").normalize("NFC").trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ");
// 单词本里的一条 → 学习用的词：能还原成词库里的原形就用原形，否则原样保留（词库外的词、短语）
function toWord(raw) {
  const t = normWord(raw);
  if (!t || !/\p{L}/u.test(t) || t.length > 60) return null;
  if (dict.byWord.has(t)) return t;
  if (/^[a-z]+$/.test(t)) { const c = C.lemmaCandidates(t, lex); if (c.length) return c[0]; }
  return t;
}

// ---------- 已掌握的词 ----------
// 分四级：确认认识（测试里自评认识、复习间隔 ≥7 天、手动标为掌握）> 确认不认识（测试里不认识、复习时忘过）> 推测认识（测试认识率 ≥80% 的词频段、最常用 250 词）> 未知
// 推测认识只用来排序和判断例句难度，默认不跳过（设置里可以打开「跳过推测已会的词」）
const ALWAYS_KNOWN = 250;
const KNOWN_P = 0.8;
let knownCache = null;
function dirtyCaches(kind) { if (kind === "wgt" || kind === "wgw") knownCache = null; if (kind === "wgc" || kind === "card") wordsCache.clear(); }
function knownInfo() {
  if (knownCache) return knownCache;
  const t = get("wgt_" + LANG)?.data;
  const yes = new Set(t?.yes || []), no = new Set(t?.no || []);
  const prog = new Map();
  const pre = `wgw_${LANG}_`;
  for (const it of all("wgw")) if (it.id.startsWith(pre)) prog.set(it.id.slice(pre.length), it.data);
  return (knownCache = { t, yes, no, prog, bands: t?.bands || [] });
}
function bandP(rank) { for (const b of knownInfo().bands) if (rank >= b.a && rank <= b.b) return b.tested === false ? 0 : b.p; return 0; }
function knownLevel(w) { // "known" | "no" | "inferred" | "unknown"
  const K = knownInfo(); const p = K.prog.get(w);
  if (p && (p.known || p.iv >= 7)) return "known";
  if (p && p.lap && p.iv < 7) return "no";
  if (K.no.has(w)) return "no";
  if (K.yes.has(w) && !p?.want) return "known";
  if (p && (p.n || p.want)) return "unknown"; // 正在学
  const e = dict.byWord.get(w); if (!e) return "unknown";
  if (e.rank <= ALWAYS_KNOWN || bandP(e.rank) >= KNOWN_P) return "inferred";
  return "unknown";
}
const usableInSentence = w => { const l = knownLevel(w); return l === "known" || l === "inferred"; };
function skipAsKnown(w) {
  const p = knownInfo().prog.get(w);
  if (p?.want) return false;
  if (p) return !!p.known;
  const l = knownLevel(w);
  return l === "known" || (l === "inferred" && conf().skipInferred);
}
const estimate = () => knownInfo().t?.est || 0;

// ---------- 例句校验（生成、重写、换句、读取缓存都用这一个）----------
const checkS = (text, w) => C.checkSentence(text, w, lex, usableInSentence);
function sentenceOk(s, w, maxExtra = conf().maxExtra) {
  if (!s || typeof s.en !== "string" || !s.en.trim() || typeof s.zh !== "string" || !s.zh.trim()) return null;
  const c = checkS(s.en, w);
  if (!c.hit || c.extra > maxExtra) return null;
  return c;
}
function boldTarget(text, target) {
  const spans = C.targetSpans(text, target, lex);
  let html = "", last = 0;
  for (const [a, b] of spans) { html += esc(text.slice(last, a)) + "<b>" + esc(text.slice(a, b)) + "</b>"; last = b; }
  return html + esc(text.slice(last));
}
const glossOf = l => { const e = dict.byWord.get(l); return [l, e ? shortMean(e).replace(/^[a-z]+\.\s*/, "").split("，").slice(0, 2).join("，") : "（无释义）"]; };
const sentencesOf = w => get(`wgs_${LANG}_${w}`)?.data.s || [];
// 读取时按当前掌握情况和难度设置重新校验：变难了的句子不再当作合格句显示（不会自动去重新生成整库）
function validSentences(w) {
  return sentencesOf(w).map(s => { const c = sentenceOk(s, w); return c ? { ...s, x: [...c.unknown.map(glossOf), ...c.names.map(n => [n, "专有名词"])] } : null; }).filter(Boolean);
}

// ---------- AI ----------
function extractJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  throw Object.assign(new Error("AI 返回格式错误"), { kind: "format" });
}
// 超时 60 秒；429、5xx、网络错误最多再试 2 次（每次都算进当天请求数）；换账号或离开页面会取消
async function callAI(system, user, maxTokens = 2500) {
  const A = aiConf();
  if (A.off) throw Object.assign(new Error("AI 未启用"), { noKey: true });
  if (!A.key) throw Object.assign(new Error("未设置 API 密钥"), { noKey: true });
  if (!A.model) throw new Error("未设置模型");
  if (A.p !== "claude" && !A.base) throw new Error("未设置接口地址");
  const ep = epoch;
  for (let attempt = 0; ; attempt++) {
    if (usage().req >= settings.dailyCap) throw Object.assign(new Error(`已达到每日请求上限（${settings.dailyCap} 次）`), { budget: true });
    const ac = new AbortController(); aborters.add(ac);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, 60000);
    let res, err;
    try {
      if (A.p === "claude") {
        res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: ac.signal,
          headers: { "content-type": "application/json", "x-api-key": A.key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
          body: JSON.stringify({ model: A.model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }) });
      } else {
        const tokenField = A.p === "openai" ? { max_completion_tokens: maxTokens * 4 } : { max_tokens: maxTokens };
        res = await fetch(A.base + "/chat/completions", { method: "POST", signal: ac.signal,
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + A.key },
          body: JSON.stringify({ model: A.model, ...tokenField, ...(PROVIDERS[A.p].json ? { response_format: { type: "json_object" } } : {}), messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
      }
    } catch (e) { err = e; }
    finally { clearTimeout(timer); aborters.delete(ac); }
    if (ep !== epoch || (err && err.name === "AbortError" && !timedOut)) throw Object.assign(new Error("已取消"), { cancelled: true });
    if (err) {
      addUsage(0, 0, A.model);
      if (attempt >= 2) throw Object.assign(new Error(timedOut ? "请求超时" : "无法连接 AI 服务"), { kind: timedOut ? "timeout" : "network" });
      await sleep(2000 * (attempt + 1)); continue;
    }
    if (!res.ok) {
      let msg = ""; try { const j = await res.json(); msg = j.error?.message || j.message || JSON.stringify(j); } catch {}
      addUsage(0, 0, A.model);
      if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep((res.status === 429 ? 5000 : 2000) * (attempt + 1)); continue; }
      const hint = res.status === 401 ? "（API 密钥无效）" : res.status === 404 ? "（模型不可用）" : res.status === 429 ? "（请求过于频繁或余额不足）" : res.status === 400 ? "（请求参数不受支持）" : "";
      throw Object.assign(new Error(`AI 服务错误 ${res.status}${hint}：${msg}`.trim()), { status: res.status });
    }
    let j; try { j = await res.json(); } catch { addUsage(0, 0, A.model); throw Object.assign(new Error("AI 返回格式错误"), { kind: "format" }); }
    const text = A.p === "claude" ? (j.content || []).filter(b => b.type === "text").map(b => b.text).join("") : j.choices?.[0]?.message?.content || "";
    const u = j.usage || {};
    addUsage(u.prompt_tokens ?? u.input_tokens ?? 0, u.completion_tokens ?? u.output_tokens ?? 0, A.model);
    if (!text) throw new Error("AI 未返回内容");
    return { text, model: A.model };
  }
}

// ---------- 例句：AI 写 → 逐词检查 → 不合格让 AI 重写（最多 2 轮），始终不超过设置的生词数 ----------
const SENT_SYS = "You write example sentences for an English vocabulary app. The learner's native language is Chinese. Reply with JSON only.";
const levelWords = () => { const e = estimate(); return e < 1500 ? 1000 : Math.round(e / 500) * 500; };
function sentPrompt(list, n) {
  return `The learner knows about ${estimate() || 2000} English words — roughly only the ${levelWords()} most frequent words.
For each target, write ${n} different example sentences:
- use the target (any inflected form is fine); cover its common meanings across the sentences, one clear meaning per sentence;
- 6 to 14 words, natural and everyday, concrete situations, each sentence in a different context;
- every other word must be a very common word the learner surely knows; avoid rare words, idioms, slang and names of people or places;
- "zh": a natural Simplified Chinese translation; "m": the short Chinese meaning of the target in THIS sentence (2–8 characters).
Return {"items":[{"word":"...","s":[{"en":"...","zh":"...","m":"..."}]}]}

Targets:
${list.map((x, i) => `${i + 1}. ${x.w}${shortMean(entry(x.w)) ? ` — ${shortMean(entry(x.w))}` : ""}${x.avoid?.length ? ` (do NOT use these words, they are too hard: ${x.avoid.join(", ")})` : ""}${x.old?.length ? ` (must differ from these and preferably show a different meaning, usage or collocation: ${x.old.map(s => `"${s}"`).join("; ")})` : ""}`).join("\n")}`;
}
async function aiSentences(list, n) {
  const { text, model } = await callAI(SENT_SYS, sentPrompt(list, n), 600 + 280 * n * list.length);
  const j = extractJSON(text);
  const out = new Map();
  for (const it of Array.isArray(j?.items) ? j.items : []) {
    if (!it || typeof it.word !== "string") continue;
    const ss = (Array.isArray(it.s) ? it.s : Array.isArray(it.sentences) ? it.sentences : [])
      .filter(s => s && typeof s.en === "string" && typeof s.zh === "string" && s.en.trim() && s.zh.trim())
      .map(s => ({ en: s.en.trim().slice(0, 300), zh: s.zh.trim().slice(0, 300), m: typeof s.m === "string" ? s.m.trim().slice(0, 20) : "", src: model }));
    out.set(normWord(it.word), ss);
  }
  return out;
}
const toStored = s => ({ en: s.en, zh: s.zh, ...(s.m ? { m: s.m } : {}), v: C.VALIDATOR_VERSION, src: s.src });
const wgsOf = w => get(`wgs_${LANG}_${w}`)?.data || {};
// 给一批词生成例句：每词留 3～4 句合格句；不够就少留，并记下原因
async function genFor(words) {
  const ep = epoch;
  const max = conf().maxExtra;
  const pool = new Map(words.map(w => [w, validSentences(w).map(s => ({ ...s, c: sentenceOk(s, w, max) }))]));
  const tooHard = new Map(words.map(w => [w, new Set()]));
  let todo = words.filter(w => pool.get(w).length < 3).map(w => ({ w, old: [...pool.get(w).map(s => s.en), ...(wgsOf(w).hidden || [])].slice(-8) }));
  for (let round = 0; round < 3 && todo.length; round++) {
    const got = await aiSentences(todo, round ? 4 : 5);
    if (ep !== epoch) return;
    const next = [];
    for (const x of todo) {
      const have = pool.get(x.w); const hidden = wgsOf(x.w).hidden || [];
      for (const s of got.get(x.w) || []) {
        if (have.some(h => h.en.toLowerCase() === s.en.toLowerCase()) || hidden.includes(s.en)) continue;
        const c = checkS(s.en, x.w);
        if (!c.hit) continue;
        if (c.extra <= max) have.push({ ...s, c }); else { c.unknown.forEach(u => tooHard.get(x.w).add(u)); c.names.forEach(u => tooHard.get(x.w).add(u)); }
      }
      if (have.length < 3) next.push({ w: x.w, avoid: [...tooHard.get(x.w)].slice(0, 15), old: have.map(s => s.en) });
    }
    todo = next;
  }
  if (ep !== epoch) return;
  for (const w of words) {
    const s = pool.get(w).sort((a, b) => a.c.extra - b.c.extra).slice(0, 4);
    const old = wgsOf(w);
    const data = { s: s.map(toStored), at: Date.now(), ...(old.hidden ? { hidden: old.hidden } : {}), ...(old.u ? { u: old.u } : {}) };
    if (s.length < 3) Object.assign(data, { short: "暂无符合难度要求的例句", shortMax: max });
    put("wgs", `wgs_${LANG}_${w}`, data, 8000);
  }
}
// 换掉一句不自然的（同样的难度规则）
const swapping = new Set();
async function replaceSentence(w, en) {
  if (swapping.has(w)) throw new Error("正在更换例句");
  swapping.add(w);
  const ep = epoch;
  try {
    const cur = validSentences(w);
    const hidden = [...(wgsOf(w).hidden || []), en];
    const got = await aiSentences([{ w, old: [...cur.map(s => s.en), ...hidden].slice(-10) }], 3);
    if (ep !== epoch) throw Object.assign(new Error("已取消"), { cancelled: true });
    const cands = (got.get(w) || []).filter(s => !hidden.includes(s.en) && !cur.some(c => c.en === s.en)).map(s => ({ s, c: sentenceOk(s, w) })).filter(x => x.c).sort((a, b) => a.c.extra - b.c.extra);
    const latest = wgsOf(w); // 用最新的缓存（可能刚被别处改过）
    const ns = (latest.s || []).filter(s => s.en !== en);
    if (cands.length) ns.push(toStored(cands[0].s));
    put("wgs", `wgs_${LANG}_${w}`, { ...latest, s: ns, hidden: hidden.slice(-20), at: Date.now() });
    if (!cands.length) throw new Error("未生成符合要求的例句");
  } finally { swapping.delete(w); }
}

// 单词解析（词源、词根、记忆方法）：AI 生成，按词缓存为 wgn；只在学习页、打开了其中任一项时请求
const NOTE_SYS = "You write concise vocabulary notes for Chinese learners of English. Reply with JSON only.";
const notesOf = w => get(`wgn_${LANG}_${w}`)?.data;
const notesWanted = () => settings.showEty !== false || settings.showRoot !== false || settings.showMem !== false;
const notes = { busy: new Set(), failed: new Map() };
async function genNotes(words) {
  words = words.filter(w => !notesOf(w) && !notes.busy.has(w) && !notes.failed.has(w)).slice(0, 4);
  if (!words.length || !notesWanted() || aiConf().off || !aiConf().key) return;
  const ep = epoch;
  words.forEach(w => notes.busy.add(w));
  try {
    const { text, model } = await callAI(NOTE_SYS, `For each English word below, write in Simplified Chinese:
- "ety": its etymology — origin language and how the meaning developed (at most 60 characters);
- "root": breakdown into prefix / root / suffix with the meaning of each part, e.g. "in-（不）+ cred（相信）+ -ible（能…的）"; if it cannot be broken down, write "单一词根" and the origin of the whole word;
- "mem": one practical memory tip based on the roots, sound or a vivid image (at most 50 characters).
Do not invent etymology; if it is unknown, use "".
Return {"items":[{"word":"...","ety":"...","root":"...","mem":"..."}]}

Words:
${words.map((w, i) => `${i + 1}. ${w}${shortMean(entry(w)) ? ` — ${shortMean(entry(w))}` : ""}`).join("\n")}`, 400 + 260 * words.length);
    if (ep !== epoch) return;
    const j = extractJSON(text); const got = new Map();
    for (const it of Array.isArray(j?.items) ? j.items : []) if (it && typeof it.word === "string") got.set(normWord(it.word), it);
    const str = v => typeof v === "string" ? v.trim().slice(0, 200) : "";
    for (const w of words) {
      const it = got.get(w);
      if (it) put("wgn", `wgn_${LANG}_${w}`, { ety: str(it.ety), root: str(it.root), mem: str(it.mem), src: model, at: Date.now() }, 8000);
      else notes.failed.set(w, "AI 未返回内容");
    }
  } catch (e) { if (!e.cancelled) { console.error(e); words.forEach(w => notes.failed.set(w, e.message)); } }
  finally { words.forEach(w => notes.busy.delete(w)); if (ep === epoch) refreshNotes(); }
}
function notesHTML(w) {
  const n = notesOf(w);
  const sec = (k, t, v) => `<div class="wsec ws-${k}"><span class="wsec-h">${t}</span>${v ? esc(v) : `<span class="muted">—</span>`}</div>`;
  if (n) return sec("root", "词根", n.root) + sec("ety", "词源", n.ety) + sec("mem", "记忆方法", n.mem);
  if (!notesWanted()) return "";
  const msg = aiConf().off || !aiConf().key ? "" : notes.busy.has(w) ? "正在生成…" : notes.failed.has(w) ? "生成失败：" + notes.failed.get(w) : "";
  return msg ? `<div class="wsec ws-notes muted">${esc(msg)}${notes.failed.has(w) ? ` <button class="ghost small" id="notes-retry">重试</button>` : ""}</div>` : "";
}
function refreshNotes() {
  const el = $("#wnotes"); if (!el) return;
  const w = el.dataset.w;
  if (!notesOf(w) && !notes.busy.has(w) && !notes.failed.has(w) && notesWanted()) { genNotes([w]); }
  el.innerHTML = notesHTML(w);
  $("#notes-retry", el)?.addEventListener("click", () => { notes.failed.delete(w); genNotes([w]); refreshNotes(); });
}

// 生成队列：只在「背单词」页面里、给当前词和设置数量的后续词准备；同一个词同时只生成一次（跨标签也去重）
const gen = { running: false, want: [], err: "", noKey: false, busy: new Set(), waiters: [], failed: new Set() }; // failed：这次打开 App 里生成失败过的词，不再自动重试（可以手动点「重试」）
const INFLIGHT = "wg_gen_inflight";
function claimInflight(words) {
  const m = readLS(INFLIGHT); const now = Date.now(); const mine = [];
  for (const k in m) if (m[k] < now) delete m[k];
  for (const w of words) if (!m[w]) { m[w] = now + 90000; mine.push(w); }
  writeLS(INFLIGHT, m); return mine;
}
function releaseInflight(words) { const m = readLS(INFLIGHT); for (const w of words) delete m[w]; writeLS(INFLIGHT, m); }
const needsGen = w => { const d = wgsOf(w); return validSentences(w).length < 3 && !(d.short && d.shortMax === conf().maxExtra); };
function wantSentences(words) {
  for (const w of words) if (needsGen(w) && !gen.want.includes(w) && !gen.failed.has(w)) gen.want.push(w);
  genLoop();
}
async function genLoop() {
  if (gen.running) return; gen.running = true;
  const ep = epoch;
  try {
    let waited = 0;
    while (gen.want.length && ep === epoch && !gen.noKey && view.name === "learn") {
      const batch = claimInflight(gen.want.filter(needsGen).slice(0, 4));
      gen.want = gen.want.filter(w => !batch.includes(w) && needsGen(w));
      if (!batch.length) { if (gen.want.length && waited++ < 30) { await sleep(3000); continue; } break; } // 别的标签在生成：等它写进来
      batch.forEach(w => gen.busy.add(w)); paintGen();
      try { await genFor(batch); gen.err = ""; }
      catch (e) { if (!e.cancelled) { console.error(e); gen.err = e.message; gen.noKey = !!e.noKey || !!e.budget; batch.forEach(w => gen.failed.add(w)); gen.want = []; } }
      finally { batch.forEach(w => gen.busy.delete(w)); releaseInflight(batch); }
      gen.waiters.splice(0).forEach(f => f()); paintGen();
    }
  } finally { gen.running = false; gen.waiters.splice(0).forEach(f => f()); paintGen(); }
}
const waitGen = () => new Promise(r => gen.waiters.push(r));
function stopGen() { gen.want = []; for (const a of aborters) try { a.abort(); } catch {} aborters.clear(); }
function paintGen() { const el = $("#gen-state"); if (el) el.textContent = gen.busy.size ? "正在生成例句…" : gen.err ? "例句生成失败：" + gen.err : ""; }

// ---------- 单词本 ----------
const VOCAB_DECK_ID = "vocabulary-book";
function books() {
  const out = TAGS.map(([t, name], i) => ({ id: "tag:" + t, name: name + "词汇", bit: 1 << i }));
  if (all("card").some(c => c.data.deckId === VOCAB_DECK_ID)) out.unshift({ id: "my", name: "我的单词本" });
  for (const c of all("wgc").sort((a, b) => (b.data.at || 0) - (a.data.at || 0))) out.push({ id: c.id, name: c.data.name, custom: true });
  return out;
}
const bookById = id => books().find(b => b.id === id) || books().find(b => b.id === "tag:cet4");
const wordsCache = new Map();
// 单词本的全部词（原样保留词库外的词和短语）：[{ w, raw, inDict }]
function bookEntries(id) {
  const b = bookById(id);
  if (wordsCache.has(b.id)) return wordsCache.get(b.id);
  let out;
  if (b.bit) out = dict.list.filter(e => e.tags & b.bit).map(e => ({ w: e.w, raw: e.w, inDict: true }));
  else {
    const raw = b.id === "my" ? all("card").filter(c => c.data.deckId === VOCAB_DECK_ID).map(c => String(c.data.q || "")) : get(b.id)?.data.words || [];
    const seen = new Set(); out = [];
    for (const r of raw) { const w = toWord(r); if (w && !seen.has(w)) { seen.add(w); out.push({ w, raw: r, inDict: dict.byWord.has(w) }); } }
    out.sort((x, y) => rankOf(x.w) - rankOf(y.w));
  }
  wordsCache.set(b.id, out); return out;
}
const bookWords = id => bookEntries(id).map(x => x.w);
function wordStatus(w) {
  const p = knownInfo().prog.get(w);
  if (p?.known) return "mastered";
  if (p?.want) return "new";
  if (p) return p.iv >= 21 ? "mastered" : (p.due || 0) <= Date.now() + 3600000 ? "due" : "learning";
  if (skipAsKnown(w)) return knownLevel(w) === "known" ? "known" : "inferred";
  return knownLevel(w) === "inferred" ? "new-inferred" : "new";
}
function bookStats(id) {
  const st = { total: 0, learning: 0, mastered: 0, skip: 0, left: 0 };
  for (const w of bookWords(id)) {
    st.total++; const s = wordStatus(w);
    if (s === "mastered") st.mastered++; else if (s === "learning" || s === "due") st.learning++; else if (s === "known" || s === "inferred") st.skip++; else st.left++;
  }
  return st;
}
function addToVocabBook(w) {
  const id = "vocab_" + encodeURIComponent(w);
  if (get(id)) return toast("已在单词本");
  if (!get(VOCAB_DECK_ID)) put("deck", VOCAB_DECK_ID, { name: "单词本", subject: "词汇", newPerDay: 20, sessionSize: 20 });
  put("card", id, { type: "flash", q: w, a: shortMean(entry(w)), deckId: VOCAB_DECK_ID, order: Date.now() });
  toast("已加入单词本");
}
// 解析自建单词本的输入：一行一条（可以是短语），「词 = 释义」「词<Tab>释义」「词：释义」都行；只有一行时按逗号、分号拆
function parseWordList(text) {
  let lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length === 1 && !/[=\t：:]/.test(lines[0])) lines = lines[0].split(/[,，;；、]+/).map(l => l.trim()).filter(Boolean);
  const words = [], m = {};
  for (const l of lines) {
    const mm = l.match(/^(.+?)\s*(?:\t|=|：|:)\s*(.+)$/);
    const w = (mm ? mm[1] : l).trim(); if (!w) continue;
    words.push(w); if (mm) m[w] = mm[2].trim();
  }
  return { words, m };
}

// ---------- 间隔复习 ----------
const progOf = w => get(`wgw_${LANG}_${w}`)?.data;
function gradeWord(w, g) { const p = C.nextProg(progOf(w), g, Date.now()); put("wgw", `wgw_${LANG}_${w}`, p); return p; }
function markKnown(w) {
  const old = progOf(w);
  const p = Object.assign({ n: 0, iv: 0, ef: 2.5, lap: 0, first: Date.now() }, old || {});
  p.knownPrev = old && !old.want ? { iv: old.iv, due: old.due, n: old.n } : null;
  p.known = true; delete p.want; p.markedAt = Date.now();
  put("wgw", `wgw_${LANG}_${w}`, p);
}
function relearn(w) { // 重新当新词学：保留忘记次数，测试里的「认识」不再让它被跳过
  const p = progOf(w);
  put("wgw", `wgw_${LANG}_${w}`, { n: 0, iv: 0, ef: p?.ef || 2.5, lap: p?.lap || 0, first: p?.first || Date.now(), want: true, due: 0 });
}
function unmarkKnown(w) {
  const p = progOf(w); if (!p) return;
  if (p.knownPrev) { const q = { ...p, ...p.knownPrev }; delete q.known; delete q.knownPrev; delete q.markedAt; put("wgw", `wgw_${LANG}_${w}`, q); }
  else relearn(w);
}
function todayCounts() {
  const today = dayKey(); let fresh = 0, due = 0; const now = Date.now();
  for (const [, p] of knownInfo().prog) { if (p.want) continue; if (dayKey(p.first) === today && !p.known) fresh++; if (!p.known && p.due <= now + 3600000) due++; }
  return { fresh, due };
}

// ---------- 题型（可插拔：以后在这里加新题型）----------
// render(ctx) 返回 false 表示这个词出不了这种题（比如找不到可靠的干扰项），会换别的题型
const QTYPES = {
  choice: {
    name: "释义选择",
    render(ctx) {
      const e = entry(ctx.w);
      const right = ctx.s?.m || shortMean(e);
      if (!right) return false;
      const rights = [right, ...(e.mean || "").split("\n")];
      const near = shuffle(bookWords(conf().book).filter(w => w !== ctx.w && dict.byWord.has(w) && (e.virtual || entry(w).pos === e.pos)).slice(0, 4000)).slice(0, 40);
      if (near.length < 20) near.push(...shuffle(dict.list.filter(x => x.w !== ctx.w && (e.virtual || x.pos === e.pos) && Math.abs(x.rank - Math.min(e.rank, 30000)) < 4000).map(x => x.w)).slice(0, 40));
      const ds = C.pickDistractors(rights, near.map(w => shortMean(entry(w))));
      if (ds.length < 3) return false;
      const opts = shuffle([right, ...ds]);
      ctx.el.innerHTML = `<div class="ask">选择加粗单词的释义</div><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}"><span class="n">${"ABCD"[i]}</span><span>${esc(o)}</span></button>`).join("")}</div>
        <div class="row qx"><button class="ghost small" data-x="dunno">不认识</button><button class="ghost small" data-x="skip">跳过</button></div>`;
      ctx.el.onclick = ev => {
        if (ctx.el.dataset.done) return;
        const x = ev.target.closest("[data-x]")?.dataset.x;
        if (x) { ctx.el.dataset.done = 1; $$("button", ctx.el).forEach(b => { b.disabled = true; if (opts[+b.dataset.i] === right) b.classList.add("right"); }); return x === "skip" ? ctx.skip() : ctx.done(1, true); }
        const btn = ev.target.closest(".opt"); if (!btn) return; ctx.el.dataset.done = 1;
        const ok = opts[+btn.dataset.i] === right;
        $$("button", ctx.el).forEach(b2 => { b2.disabled = true; if (opts[+b2.dataset.i] === right) b2.classList.add("right"); });
        if (!ok) btn.classList.add("wrong");
        ctx.done(ok ? 3 : 1, true);
      };
    },
  },
  rate: {
    name: "自我评估",
    render(ctx) {
      ctx.el.innerHTML = `<div class="ask">是否认识加粗的单词？</div><div class="rate3"><button data-g="3" class="ok">认识</button><button data-g="2" class="secondary">模糊</button><button data-g="1" class="danger">不认识</button></div>
        <div class="row qx"><button class="ghost small" data-x="skip">跳过</button></div>`;
      ctx.el.onclick = ev => {
        if (ctx.el.dataset.done) return;
        if (ev.target.closest("[data-x]")) { ctx.el.dataset.done = 1; return ctx.skip(); }
        const btn = ev.target.closest("button[data-g]"); if (!btn) return; ctx.el.dataset.done = 1;
        $$("button", ctx.el).forEach(b2 => { b2.disabled = b2 !== btn; });
        ctx.done(+btn.dataset.g, false);
      };
    },
  },
};
function qtypeOrder() {
  const on = Object.keys(QTYPES).filter(k => conf().qtypes?.[k] !== false);
  return shuffle(on.length ? on : ["rate"]).concat(Object.keys(QTYPES).filter(k => !on.includes(k)));
}

// ---------- 朗读 ----------
let curU = null;
function say(text, auto) {
  if (!("speechSynthesis" in window)) return auto ? undefined : toast("此浏览器不支持语音朗读");
  try { speechSynthesis.cancel(); } catch {}
  const u = new SpeechSynthesisUtterance(text); u.lang = "en-US"; u.rate = settings.rate || 0.9;
  const vs = speechSynthesis.getVoices(); const v = vs.find(v => v.lang === "en-US" && v.localService) || vs.find(v => v.lang?.startsWith("en"));
  if (v) u.voice = v;
  u.onerror = e => { if (e.error !== "interrupted" && e.error !== "canceled") toast("朗读失败：" + e.error); };
  curU = u; speechSynthesis.speak(u);
}

// ---------- 页面 ----------
const view = { name: "", gen: 0, filter: null };
function setBar(title, back) {
  $("#title").textContent = title;
  const b = $("#back"); b.style.visibility = back ? "visible" : "hidden"; b.onclick = back ? () => { location.hash = back; } : null;
  $("#opts-btn").hidden = true;
}
// 学习页右上角「⋯」：学习时常用的朗读和显示设置，改动立即生效
function openLearnOptions() {
  if ($(".opts-sheet")) return;
  const seg = (id, cur, list) => `<div class="seg" id="${id}">${list.map(([v, t]) => `<button data-v="${v}" class="${String(cur) === String(v) ? "on" : ""}">${t}</button>`).join("")}</div>`;
  const m = document.createElement("div"); m.className = "menu opts-sheet";
  m.innerHTML = `<div class="box">
    <label class="chk"><input type="checkbox" id="o-say" ${settings.autoSay ? "checked" : ""}> 自动朗读例句</label>
    <div class="kv"><span>语速</span><input type="range" id="o-rate" min="0.5" max="1.3" step="0.1" value="${settings.rate}"><b id="o-rate-v">${settings.rate}</b></div>
    <label class="chk"><input type="checkbox" id="o-zh" ${settings.showZh !== false ? "checked" : ""}> 显示例句翻译</label>
    <label class="chk"><input type="checkbox" id="o-gloss" ${settings.showGloss !== false ? "checked" : ""}> 显示生词释义</label>
    <label>单词卡片</label>
    <div class="chk-row">${CARD_PARTS.map(([k, t]) => `<label class="chk"><input type="checkbox" data-show="${k}" ${settings["show" + k] !== false ? "checked" : ""}> ${t}</label>`).join("")}</div>
    <label>字号</label>${seg("o-fs", settings.fontScale || 1, [[0.85, "小"], [1, "标准"], [1.2, "大"], [1.4, "特大"]])}
    <label>字体</label>${seg("o-ff", settings.fontFamily || "sans", [["sans", "无衬线"], ["serif", "衬线"]])}
    <label>主题</label>${seg("o-th", settings.theme || "auto", [["auto", "跟随系统"], ["light", "浅色"], ["dark", "深色"]])}
    <div class="kv"><span>亮度</span><input type="range" id="o-br" min="40" max="100" step="5" value="${settings.brightness ?? 100}"><b id="o-br-v">${settings.brightness ?? 100}%</b></div>
    <button id="o-close" class="secondary">完成</button>
  </div>`;
  document.body.appendChild(m);
  const set = patch => { Object.assign(settings, patch); saveSettings(); applyDisplay(); };
  const close = () => m.remove();
  m.onclick = e => { if (e.target === m) close(); };
  $("#o-close", m).onclick = close;
  $("#o-say", m).onchange = e => set({ autoSay: e.target.checked });
  $("#o-rate", m).oninput = e => { set({ rate: +e.target.value }); $("#o-rate-v", m).textContent = settings.rate; };
  $("#o-zh", m).onchange = e => set({ showZh: e.target.checked });
  $("#o-gloss", m).onchange = e => set({ showGloss: e.target.checked });
  $$("input[data-show]", m).forEach(i => i.onchange = () => { set({ ["show" + i.dataset.show]: i.checked }); if (i.checked && ["Root", "Ety", "Mem"].includes(i.dataset.show)) refreshNotes(); });
  $("#o-br", m).oninput = e => { set({ brightness: +e.target.value }); $("#o-br-v", m).textContent = settings.brightness + "%"; };
  for (const [id, key, num] of [["o-fs", "fontScale", true], ["o-ff", "fontFamily"], ["o-th", "theme"]]) {
    $("#" + id, m).onclick = e => { const b = e.target.closest("button[data-v]"); if (!b) return;
      $$("button", b.parentElement).forEach(x => x.classList.toggle("on", x === b)); set({ [key]: num ? +b.dataset.v : b.dataset.v }); };
  }
}
function setTab(t) { $$("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
const V = () => $("#view");
function loading(msg = "正在加载…") { V().innerHTML = `<div class="empty"><div class="spinner"></div><p>${esc(msg)}</p></div>`; }
async function needDict(g) {
  if (dict.ready) return true;
  loading("正在下载词库…");
  await loadDict();
  return g === view.gen;
}
function lockedView() {
  setBar("单词go"); setTab("home");
  V().innerHTML = `<div class="card hero"><h2>请先登录</h2><a class="btn" href="#/settings/account" style="display:block;text-align:center">登录</a><button id="anon" class="ghost" style="width:100%;margin-top:8px">不登录使用</button></div>`;
  $("#anon").onclick = () => store.enterAnon();
}

// 首页（只显示，不请求 AI）
async function homeView(g) {
  setBar("单词go"); setTab("home");
  if (!(await needDict(g))) return;
  const t = knownInfo().t;
  if (!t) {
    const saved = readLS(testKey()).T;
    V().innerHTML = `<div class="card hero"><h2>词汇量测试</h2>
      <button id="go-test" class="big">${saved ? "继续测试" : "开始测试"}</button></div>`;
    $("#go-test").onclick = () => { location.hash = "#/test"; };
    return;
  }
  const c = conf(); const b = bookById(c.book); const st = bookStats(b.id); const tc = todayCounts();
  const newLeft = Math.max(0, c.dailyMax - tc.fresh);
  const s = loadSess(b.id);
  V().innerHTML = `
    <div class="card"><div class="est"><span>词汇量</span><b>${t.est.toLocaleString()}</b><a href="#/test" class="muted small-link">重新测试</a></div>
      ${t.lo != null ? `<div class="muted small">估计区间 ${t.lo.toLocaleString()}–${t.hi.toLocaleString()}${t.quality && t.quality !== "ok" ? " · 可信度低" : ""}</div>` : ""}</div>
    <div class="card">
      <div class="book-head"><div class="grow"><div class="muted">当前单词本</div>
      <h3 class="book-name"><a href="#/book/${encodeURIComponent(b.id)}">${esc(b.name)}</a></h3></div><a href="#/plan" class="btn ghost small" id="edit-plan">编辑</a></div>
      <div class="progress"><div style="width:${st.total ? (st.mastered / st.total * 100).toFixed(1) : 0}%"></div><div class="lrn" style="width:${st.total ? (st.learning / st.total * 100).toFixed(1) : 0}%"></div></div>
      <div class="stats"><span>总数 <b>${st.total}</b></span><span>学习中 <b>${st.learning}</b></span><span>已掌握 <b>${st.mastered}</b></span>${st.skip ? `<span>已跳过 <b>${st.skip}</b></span>` : ""}<span>未学习 <b>${st.left}</b></span></div>
    </div>
    <div class="card">
      <div class="stats big-stats"><span class="due">待复习 <b>${tc.due}</b></span><span>今日新词 <b>${tc.fresh}</b> / ${c.dailyMax}</span><span>每轮 <b>${c.round}</b></span><span>${c.mode === "fixed" ? MODES.fixed : `自适应 · ${MODES[c.mode]}`}</span></div>
      <button id="go-learn" class="big" ${!s && !tc.due && (!newLeft || !st.left) ? "disabled" : ""}>${s ? `继续学习（剩余 ${s.q.length}）` : tc.due || (newLeft && st.left) ? "开始学习" : "今日新词已达每日上限"}</button>
      ${s ? `<button id="new-sess" class="ghost small" style="width:100%;margin-top:8px">放弃本轮</button>` : ""}
    </div>`;
  $("#go-learn").onclick = () => { location.hash = "#/learn"; };
  $("#new-sess")?.addEventListener("click", () => { saveSess(b.id, null); if (sess?.book === b.id) sess = null; homeView(view.gen); });
}

// ---------- 词汇量测试（状态存在本机，可以中途离开再继续）----------
const testKey = () => `wg_test_${ownerKey()}`;
let test = null;
async function testView(g) {
  setBar("词汇量测试", "#/"); setTab("home");
  if (!(await needDict(g))) return;
  document.body.classList.add("studying");
  if (!test) {
    const saved = readLS(testKey());
    if (saved.T && saved.T.sizes?.length === C.BANDS.length) {
      const k = testKey(); // 问之前就定下是哪个账号的进度
      const cont = await confirmBox(`是否继续上次的测试（已完成 ${saved.T.ans.length} 题）？`, "继续", "重新开始");
      if (cont === null || g !== view.gen) return; // 账号换了：确认框作废
      if (cont) test = saved; else writeLS(k, null);
    }
    if (!test) test = { T: C.newTest(dict.pools, dict.fakes, (Math.random() * 2 ** 31) | 0), cur: null };
  }
  showTestItem(test.cur || C.nextTestItem(test.T, dict.pools));
}
function testProgress() {
  const T = test.T; const doneBands = Math.min(T.band, C.BANDS.length);
  const p = T.stop || T.round2 ? 0.9 : doneBands / C.BANDS.length * 0.85;
  return Math.min(98, Math.round(Math.max(p, T.ans.length / 80) * 100));
}
function showTestItem(it) {
  if (!it) return finishTest();
  test.cur = it; writeLS(testKey(), test);
  V().innerHTML = `<div class="progress"><div style="width:${testProgress()}%"></div></div>
    <div class="card test-card"><div class="test-word">${esc(it.w)}</div><div id="test-ask"></div></div>`;
  const ask = $("#test-ask");
  ask.innerHTML = `<div class="rate2"><button data-y="1" class="ok">认识</button><button data-y="0" class="danger">不认识</button></div>`;
  ask.onclick = ev => {
    const b = ev.target.closest("button[data-y]"); if (!b) return;
    const yes = b.dataset.y === "1"; sfx("click");
    if (yes && !it.fake && Math.random() < C.TEST.verifyP && verifyTest(it)) return;
    record(it, yes);
  };
}
function verifyTest(it) {
  const e = entry(it.w); const right = shortMean(e);
  const cands = shuffle(dict.list.filter(x => x.pos === e.pos && Math.abs(x.rank - e.rank) < 4000 && x.w !== e.w).slice(0, 3000)).slice(0, 40).map(shortMean);
  const ds = C.pickDistractors((e.mean || "").split("\n"), cands);
  if (ds.length < 3) return false; // 找不到可靠的干扰项就不抽查
  const opts = shuffle([right, ...ds]); opts.push("不确定");
  $("#test-ask").innerHTML = `<div class="ask">请选择该单词的释义</div><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}">${esc(o)}</button>`).join("")}</div>`;
  $("#test-ask").onclick = ev => { const b = ev.target.closest(".opt"); if (!b) return; const ok = opts[+b.dataset.i] === right; sfx(ok ? "correct" : "wrong"); record(it, true, ok); };
  return true;
}
function record(it, yes, verified) {
  C.answerTest(test.T, it, yes, verified);
  test.cur = null;
  showTestItem(C.nextTestItem(test.T, dict.pools));
}
function finishTest() {
  sfx("done");
  const T = test.T; const r = C.estimate(T);
  const old = get("wgt_" + LANG)?.data;
  const data = {
    ...r, at: Date.now(),
    yes: T.ans.filter(a => !a.fake && a.yes).map(a => a.w), no: T.ans.filter(a => !a.fake && !a.yes).map(a => a.w),
    verified: T.ans.filter(a => a.verified === true).map(a => a.w),
    hist: [...(old?.hist || []), { at: Date.now(), est: r.est }].slice(-20),
  };
  put("wgt", "wgt_" + LANG, data);
  writeLS(testKey(), null); test = null;
  document.body.classList.remove("studying");
  const warn = r.quality !== "ok" ? `<p class="warn">结果可信度低，建议重新测试</p>` : "";
  V().innerHTML = `<div class="card hero center"><div class="muted">词汇量</div><div class="est-big">${r.est.toLocaleString()}</div>
      <div class="muted">估计区间 ${r.lo.toLocaleString()}–${r.hi.toLocaleString()}</div>${warn}</div>
    <div class="card"><div class="muted">各词频段认识率</div>${r.bands.map(b => `<div class="band"><span>${b.a.toLocaleString()}–${b.b.toLocaleString()}</span><div class="bar">${b.tested ? `<div style="width:${b.p * 100}%"></div>` : ""}</div><b>${b.tested ? Math.round(b.p * 100) + "%" : "未测试"}</b><i>${b.tested ? `(${b.k}/${b.n})` : ""}</i></div>`).join("")}</div>
    <button id="to-books" class="big">选择单词本</button>`;
  $("#to-books").onclick = () => { location.hash = "#/books"; };
}

// ---------- 选单词本 ----------
async function booksView(g) {
  setBar("单词本", knownInfo().t ? "#/" : null); setTab("books");
  if (!(await needDict(g))) return;
  const cur = conf().book;
  V().innerHTML = `${books().map(b => { const st = bookStats(b.id); return `<div class="card bookrow ${b.id === cur ? "cur" : ""}" data-id="${esc(b.id)}">
      <div class="grow"><h3>${esc(b.name)} ${b.id === cur ? `<span class="tag">当前</span>` : ""}</h3>
      <div class="stats"><span>总数 <b>${st.total}</b></span><span>学习中 <b>${st.learning}</b></span><span>已掌握 <b>${st.mastered}</b></span>${st.skip ? `<span>已跳过 <b>${st.skip}</b></span>` : ""}<span>未学习 <b>${st.left}</b></span></div></div>
      <a class="ghost small btn" href="#/book/${encodeURIComponent(b.id)}">详情</a></div>`; }).join("")}
    <div class="section-title">新建单词本</div>
    <div class="card"><label>名称</label><input id="cb-name">
      <label>单词</label><textarea id="cb-words" rows="5" placeholder="abandon&#10;give up = 放弃&#10;photosynthesis = 光合作用"></textarea>
      <button id="cb-add" style="width:100%;margin-top:10px">创建</button><p class="muted" id="cb-msg"></p></div>`;
  V().onclick = ev => {
    if (ev.target.closest("a")) return;
    const row = ev.target.closest(".bookrow"); if (!row) return;
    if (row.dataset.id !== conf().book) { setConf({ book: row.dataset.id }); toast("已切换"); }
    location.hash = "#/";
  };
  $("#cb-add").onclick = () => {
    const name = $("#cb-name").value.trim() || "我的单词本";
    const { words, m } = parseWordList($("#cb-words").value);
    if (!words.length) { $("#cb-msg").textContent = "请输入单词"; return; }
    const id = "wgc_" + uid();
    put("wgc", id, { name, lang: LANG, words, m, at: Date.now() });
    const outside = words.filter(w => !dict.byWord.has(toWord(w) || ""));
    setConf({ book: id });
    toast(`已创建（${words.length} 条）`);
    location.hash = "#/book/" + encodeURIComponent(id);
  };
}

// 单词本详情：浏览、筛选、撤销「已掌握」、把跳过的词找回来学
const STATUS_NAME = { new: "未学习", "new-inferred": "未学习", learning: "学习中", due: "待复习", mastered: "已掌握", known: "已跳过", inferred: "已跳过" };
const GROUPS = { all: "全部", new: "未学习", learning: "学习中", mastered: "已掌握", skip: "已跳过", outside: "词库外" };
const inGroup = (k, x) => k === "all" || (k === "new" && x.st.startsWith("new")) || (k === "learning" && (x.st === "learning" || x.st === "due")) || (k === "mastered" && x.st === "mastered") || (k === "skip" && (x.st === "known" || x.st === "inferred")) || (k === "outside" && !x.inDict);
async function bookView(g, id) {
  if (!(await needDict(g))) return;
  const b = bookById(id); setBar(b.name, "#/books"); setTab("books");
  const filt = view.filter || "all";
  const list = bookEntries(b.id).map(x => ({ ...x, st: wordStatus(x.w) }));
  const shown = list.filter(x => inGroup(filt, x));
  V().innerHTML = `<div class="chips">${Object.entries(GROUPS).map(([k, v]) => `<button class="chip ${k === filt ? "on" : ""}" data-f="${k}">${v} ${list.filter(x => inGroup(k, x)).length}</button>`).join("")}</div>
    <div class="card wl">${shown.slice(0, 300).map(x => `<div class="list-item" data-w="${esc(x.w)}"><div class="grow"><b>${esc(x.raw)}</b> <span class="muted">${esc(shortMean(entry(x.w))) || "（无释义）"}</span></div><span class="tag ${x.st === "mastered" ? "okt" : ""}">${STATUS_NAME[x.st]}</span></div>`).join("") || `<div class="empty">无</div>`}
    ${shown.length > 300 ? `<p class="muted center">仅显示前 300 条</p>` : ""}</div>
    ${b.custom ? `<button id="del-book" class="ghost small">删除单词本</button>` : ""}`;
  V().onclick = async ev => {
    const f = ev.target.closest("[data-f]"); if (f) { view.filter = f.dataset.f; bookView(view.gen, id); return; }
    const row = ev.target.closest("[data-w]"); if (!row) return;
    const w = row.dataset.w; const st = wordStatus(w);
    const acts = [];
    if (st === "mastered" && progOf(w)?.known) acts.push(["取消已掌握", () => unmarkKnown(w)]);
    if (st === "mastered" || st === "known" || st === "inferred") acts.push(["重新学习", () => relearn(w)]);
    if (st !== "mastered") acts.push(["标记为已掌握", () => markKnown(w)]);
    acts.push(["朗读", () => say(w)]);
    const c0 = store.ctx();
    const i = await menuPick(`${w}  ${shortMean(entry(w))}`, acts.map(a => a[0]));
    if (i >= 0) { inCtx(c0, () => acts[i][1]()); if (acts[i][0] !== "朗读") { toast("已更新"); bookView(view.gen, id); } }
  };
  $("#del-book")?.addEventListener("click", async () => {
    const c0 = store.ctx();
    if (!(await confirmBox("确定删除此单词本？", "删除"))) return;
    inCtx(c0, () => { remove([b.id]); saveSess(b.id, null); if (conf().book === b.id) setConf({ book: "tag:cet4" }); }); location.hash = "#/books";
  });
}

// ---------- 背单词 ----------
// 一轮绑定账号 + 单词本 + 日期，存在本机，关掉 App 再打开能接着背；每个词一轮里最多出 3 次（答错后再出 2 次）
const MAX_TRIES = 3;
const sessKey = book => `wg_sess_${ownerKey()}_${book}`;
function loadSess(book) {
  const s = readLS(sessKey(book));
  if (!s.q || s.owner !== ownerKey() || s.book !== book || s.day !== dayKey() || !s.q.length) return null;
  return s;
}
function saveSess(book, s) { writeLS(sessKey(book), s); }
function buildQueue(extraNew = 0) {
  const K = knownInfo(); const c = conf(); const now = Date.now();
  const due = [...K.prog].filter(([, p]) => !p.known && !p.want && p.due <= now + 3600000).sort((a, b) => a[1].due - b[1].due).map(([w]) => ({ w, isNew: false }));
  const newLeft = Math.min(c.round, Math.max(0, c.dailyMax - todayCounts().fresh)) + extraNew;
  const fresh = [], later = [];
  if (newLeft) {
    for (const [w, p] of K.prog) if (p.want) fresh.push({ w, isNew: true });
    for (const w of bookWords(c.book)) {
      if (fresh.length >= newLeft) break;
      if (K.prog.has(w) || skipAsKnown(w)) continue;
      (knownLevel(w) === "inferred" ? later : fresh).push({ w, isNew: true }); // 推测已会的排在后面
    }
    fresh.push(...later);
  }
  const fr = fresh.slice(0, newLeft);
  const out = []; let i = 0, j = 0;
  while (i < due.length || j < fr.length) { if (i < due.length) out.push(due[i++]); if (i < due.length) out.push(due[i++]); if (j < fr.length) out.push(fr[j++]); }
  return out.slice(0, 80);
}
function newSess(book, extra = 0) {
  const q = buildQueue(extra);
  return { owner: ownerKey(), book, day: dayKey(), created: Date.now(), q, words: [...new Set(q.map(x => x.w))], newWords: [...new Set(q.filter(x => x.isNew).map(x => x.w))], tries: {}, first: {}, res: {} };
}
let sess = null, cardGen = 0;
async function learnView(g) {
  setBar("学习", "#/"); setTab("home");
  const ob = $("#opts-btn"); ob.hidden = false; ob.onclick = openLearnOptions;
  if (!(await needDict(g))) return;
  if (!knownInfo().t) { location.hash = "#/test"; return; }
  document.body.classList.add("studying");
  const book = conf().book;
  if (!sess || sess.book !== book || sess.owner !== ownerKey()) sess = loadSess(book) || newSess(book);
  if (!sess.q.length && !Object.keys(sess.res).length) { sess = null; document.body.classList.remove("studying"); V().innerHTML = `<div class="card empty">暂无待学习的单词<br><a href="#/books">更换单词本</a></div>`; return; }
  saveSess(book, sess);
  showCard();
}
async function showCard() {
  if (view.name !== "learn" || !sess) return;
  const my = ++cardGen; const ep = epoch;
  const x = sess.q[0];
  if (!x) return finishSession();
  // 只给当前词和接下来设置数量的词准备例句
  wantSentences(sess.q.slice(0, 1 + (settings.prefetch | 0)).map(y => y.w));
  genNotes(sess.q.slice(0, 1 + (settings.prefetch | 0)).map(y => y.w));
  let ss = validSentences(x.w);
  if (!ss.length && needsGen(x.w) && (gen.busy.has(x.w) || gen.want.includes(x.w)) && !gen.err) {
    V().innerHTML = `<div class="empty"><div class="spinner"></div><p>正在生成例句…</p><button id="skip-wait" class="ghost small">跳过</button></div>`;
    let skipped = false;
    $("#skip-wait").onclick = () => { skipped = true; gen.waiters.splice(0).forEach(f => f()); };
    await waitGen();
    if (my !== cardGen || ep !== epoch || view.name !== "learn") return;
    if (!skipped) return showCard();
    ss = validSentences(x.w);
  }
  const p = progOf(x.w);
  // 例句轮换：先出出现次数最少的句子（次数相同按原顺序）
  const uses = wgsOf(x.w).u || {};
  const si = ss.length ? ss.reduce((bi, t, i) => ((uses[t.en] || 0) < (uses[ss[bi].en] || 0) ? i : bi), 0) : -1;
  const s = ss[si];
  const store = wgsOf(x.w);
  const why = gen.noKey ? (aiConf().off ? "AI 未启用" : gen.err || "未设置 API 密钥")
    : gen.err ? "例句生成失败：" + gen.err : store.short && store.shortMax === conf().maxExtra ? store.short : "暂无例句";
  const total = sess.words.length, done = Object.keys(sess.res).length;
  V().innerHTML = `<div class="progress"><div style="width:${total ? (done / total * 100).toFixed(1) : 0}%"></div></div>
    <div class="meta-row"><span class="tag ${x.isNew ? "" : "okt"}">${x.isNew ? "新词" : "复习"}${sess.tries[x.w] ? " · 重复" : ""}</span><span class="muted">${done} / ${total}${ss.length ? ` · 例句 ${si + 1}/${ss.length}` : ""}</span></div>
    <div class="card sent-card">
      ${s ? `<div class="sent-en">${boldTarget(s.en, x.w)}</div>${glossHTML(s)}`
          : `<div class="sent-en"><b>${esc(x.w)}</b></div><p class="muted">${esc(why)}</p>${gen.failed.has(x.w) && !gen.noKey ? `<button id="retry-gen" class="ghost small">重试</button>` : ""}`}
      <button class="icon-btn say-btn" id="say-s" aria-label="朗读">🔊</button>
    </div>
    <div class="card" id="qbox"></div>
    <div id="reveal"></div>`;
  $("#say-s").onclick = () => say(s ? s.en : x.w);
  $("#retry-gen")?.addEventListener("click", () => { gen.failed.delete(x.w); gen.err = ""; showCard(); });
  if (settings.autoSay) say(s ? s.en : x.w, true);
  const ctx = { w: x.w, s, el: $("#qbox"), done: (gr, objective) => answered(x, gr, objective, s, my), skip: () => skipWord(x, my) };
  for (const k of qtypeOrder()) { if (QTYPES[k].render(ctx) !== false) break; }
}
// 释义：每行开头的词性（n. v. adj. …）单独标出，可以隐藏
const meanHTML = mean => (mean || "（无释义）").split("\n").map(l => { const m = l.match(/^((?:[a-z]+\.\s*)+)(.*)$/); return m ? `<span class="pos">${esc(m[1].trim())}</span> ${esc(m[2])}` : esc(l); }).join("<br>");
const glossHTML = s => s.x?.length ? `<div class="gloss">${s.x.map(([w, m]) => `<span><i>${esc(w)}</i> ${esc(m)}</span>`).join("")}</div>` : "";
function skipWord(x, my) {
  if (my !== cardGen) return;
  sfx("navigate");
  sess.q.shift();
  if (!sess.q.some(y => y.w === x.w) && !sess.res[x.w]) sess.res[x.w] = "skip"; // 跳过：不评分，下次复习时间不变
  saveSess(sess.book, sess); showCard();
}
function answered(x, g, objective, s, my) {
  if (my !== cardGen) return;
  sfx(g === 3 ? "correct" : g === 1 ? "wrong" : "click");
  const e = entry(x.w);
  const p = gradeWord(x.w, g);
  if (s) useSentence(x.w, s.en);
  sess.q.shift();
  sess.tries[x.w] = (sess.tries[x.w] || 0) + 1;
  if (sess.first[x.w] == null) sess.first[x.w] = { g, obj: !!objective };
  if (g === 1 && sess.tries[x.w] < MAX_TRIES) sess.q.splice(Math.min(4, sess.q.length), 0, { w: x.w, isNew: false }); // 过几个再出一次
  else sess.res[x.w] = g === 1 ? "weak" : "ok";                                                                      // 出满 3 次还不会：留到下次复习
  saveSess(sess.book, sess);
  // 答题后一屏显示：收起题目，例句下方显示译文，单词卡紧凑排列，其他例句折叠，操作按钮固定在底部
  const qb = $("#qbox"); if (qb) qb.hidden = true;
  // 「标记为已掌握」「加入单词本」放在顶部例句卡片里，远离底部的「下一个」，避免误触
  $(".sent-card")?.insertAdjacentHTML("beforeend", `${s ? `<div class="sent-zh zh">${esc(s.zh)}</div>` : ""}
    <div class="word-acts"><button id="too-easy" class="act act-known">✓ 标记为已掌握</button><button id="to-vb" class="act act-vb">＋ 加入单词本</button></div>`);
  const nSents = validSentences(x.w).length;
  const result = objective ? (g === 3 ? `<span class="res ok">回答正确</span>` : `<span class="res bad">回答错误</span>`) : "";
  $("#reveal").innerHTML = `<div class="card word-card">
      <div class="wline"><b class="w">${esc(x.w)}</b>${e.ph ? `<span class="ph ws-ph">/${esc(e.ph)}/</span>` : ""}<button class="icon-btn" id="say-w" aria-label="朗读">🔊</button></div>
      <div class="wsec ws-mean">${s?.m ? `<div class="mean-cur"><span class="wsec-h">本句</span>${esc(s.m)}</div>` : ""}<div class="mean"><span class="wsec-h">释义</span><span>${meanHTML(e.mean)}</span></div></div>
      <div id="wnotes" data-w="${esc(x.w)}"></div>
      ${nSents ? `<div class="wsec ws-ex"><span class="wsec-h">例句</span><div class="all-sents"></div></div>` : ""}
    </div>
    <div class="next-bar">
      <div class="next-info">${result}<span class="muted">${g === 1 ? (sess.tries[x.w] < MAX_TRIES ? "稍后重复" : "已加入待复习") : `下次复习：${p.iv} 天后`}</span></div>
      <button id="next" class="big">下一个</button>
    </div>`;
  renderSentList(x.w, s?.en, my);
  refreshNotes();
  $("#say-w").onclick = () => say(x.w);
  $("#too-easy").onclick = () => {
    sfx("click"); markKnown(x.w); sess.q = sess.q.filter(y => y.w !== x.w); sess.res[x.w] = "known"; saveSess(sess.book, sess);
    toast("已标记为已掌握"); showCard();
  };
  $("#to-vb").onclick = () => { sfx("click"); addToVocabBook(x.w); };
  $("#next").onclick = () => { sfx("navigate"); showCard(); };
  window.scrollTo(0, 0);
}
// 例句出现满 RETIRE_AT 次就退役（移入 hidden，不再出现也不会再生成），合格句不足时在后台补新句，学习时不用等
const RETIRE_AT = 3;
function useSentence(w, en) {
  const d = wgsOf(w); if (!d.s) return;
  const u = { ...(d.u || {}) }; u[en] = (u[en] || 0) + 1;
  let ns = d.s, hidden = d.hidden || [];
  if (u[en] >= RETIRE_AT && validSentences(w).length > 1) { ns = d.s.filter(t => t.en !== en); hidden = [...hidden, en].slice(-20); delete u[en]; }
  for (const k of Object.keys(u)) if (!ns.some(t => t.en === k)) delete u[k];
  const data = { ...d, s: ns, hidden, u };
  if (ns.length !== d.s.length) { delete data.short; delete data.shortMax; } // 退役后重新允许补句
  put("wgs", `wgs_${LANG}_${w}`, data, 8000);
  if (ns.length !== d.s.length) wantSentences([w]);
}
// 例句列表：换句后用同一个函数重画，按钮都在；回调只更新同一个词、同一张卡
function renderSentList(w, curEn, my) {
  const box = $(".all-sents"); if (!box || my !== cardGen) return;
  const ss = validSentences(w);
  box.innerHTML = ss.map(s => `<div class="s ${s.en === curEn ? "cur" : ""}"><div>${boldTarget(s.en, w)} <button class="icon-btn mini say1">🔊</button></div><div class="muted sz"><span class="zh">${esc(s.zh)}</span>${s.m ? ` <span class="tag">${esc(s.m)}</span>` : ""} <button class="linkbtn swap">更换</button></div>
    ${glossHTML(s)}</div>`).join("") || `<p class="muted">暂无例句</p>`;
  $$(".s", box).forEach((el, i) => {
    const s = ss[i];
    $(".say1", el).onclick = () => say(s.en);
    $(".swap", el).onclick = async ev => {
      const b = ev.currentTarget; b.disabled = true; b.textContent = "正在更换…";
      try { await replaceSentence(w, s.en); if (my === cardGen) toast("已更换"); }
      catch (err) { if (!err.cancelled && my === cardGen) toast(err.message, 4000); }
      renderSentList(w, curEn, my);
    };
  });
}
function finishSession() {
  const s = sess; const v = roundVerdict(s); const c = conf();
  // 自适应：没到停止线、也没到每日上限，直接进入下一轮
  if (c.mode !== "fixed" && !v.stop && v.capLeft > 0 && v.n > 0) {
    const ns = newSess(s.book);
    if (ns.newWords.length) { sfx("navigate"); sess = ns; saveSess(ns.book, ns); toast(`进入下一轮（${ns.newWords.length} 个新词）`); showCard(); return; }
  }
  sfx("done");
  sess = null; saveSess(s.book, null); document.body.classList.remove("studying");
  const words = s.words; const first = s.first; const res = s.res;
  const objN = words.filter(w => first[w]?.obj).length, objOk = words.filter(w => first[w]?.obj && first[w].g === 3).length;
  const selfN = words.filter(w => first[w] && !first[w].obj).length;
  const cnt = v => words.filter(w => res[w] === v).length;
  const selfCnt = g => words.filter(w => first[w] && !first[w].obj && first[w].g === g).length;
  const head = v.capLeft <= 0 ? "今日新词已达每日上限" : v.stop ? "今日新词已达学习上限" : `本轮学习完成（${words.length} 个单词）`;
  V().innerHTML = `<div class="done-big">🎉</div><div class="card"><h3 class="center">${head}</h3>
      ${v.n ? `<div class="kv"><span>本轮新词不认识比例</span><b>${Math.round(v.ratio * 100)}%</b></div>` : ""}
      <div class="kv"><span>首次选择正确</span><b>${objN ? `${objOk} / ${objN}` : "—"}</b></div>
      <div class="kv"><span>首次自评（认识 / 模糊 / 不认识）</span><b>${selfN ? `${selfCnt(3)} / ${selfCnt(2)} / ${selfCnt(1)}` : "—"}</b></div>
      <div class="kv"><span>已记住</span><b>${cnt("ok")}</b></div>
      <div class="kv"><span>待复习</span><b>${cnt("weak")}</b></div>
      <div class="kv"><span>已跳过</span><b>${cnt("skip")}</b></div>
      <div class="kv"><span>已标记为已掌握</span><b>${cnt("known")}</b></div></div>
    <div class="row">${v.capLeft > 0 ? `<button id="more" class="secondary">继续学习</button>` : ""}<button id="home">返回首页</button></div>`;
  $("#more")?.addEventListener("click", () => { const ns = newSess(conf().book); if (!ns.q.length) return toast("此单词本已无新词"); sess = ns; saveSess(ns.book, ns); route(); });
  $("#home").onclick = () => { location.hash = "#/"; };
}

// ---------- 学习计划（首页「编辑」）：单词本、每轮新词数、学习强度、每日新词上限 ----------
const ROUND_OPTS = [5, 10, 20, 30];
async function planView(g) {
  setBar("学习计划", "#/"); setTab("home");
  if (!(await needDict(g))) return;
  const c = conf(); const custom = !ROUND_OPTS.includes(c.round);
  const adaptive = c.mode !== "fixed";
  V().innerHTML = `<div class="card plan">
      <label>单词本</label><select id="pl-book">${books().map(b => `<option value="${esc(b.id)}" ${b.id === c.book ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select>
      <label>每轮新词数</label>
      <div class="seg" id="pl-round">${ROUND_OPTS.map(n => `<button data-v="${n}" class="${!custom && c.round === n ? "on" : ""}">${n}</button>`).join("")}<button data-v="custom" class="${custom ? "on" : ""}">自定义</button></div>
      <input id="pl-round-n" type="number" min="5" max="50" step="1" value="${c.round}" ${custom ? "" : "hidden"}>
      <label>学习强度</label>
      <div class="seg" id="pl-mode"><button data-v="fixed" class="${!adaptive ? "on" : ""}">固定数量</button><button data-v="adaptive" class="${adaptive ? "on" : ""}">自适应</button></div>
      <div class="seg" id="pl-level" ${adaptive ? "" : "hidden"}>${["low", "mid", "high"].map(k => `<button data-v="${k}" class="${c.mode === k ? "on" : ""}">${MODES[k]}</button>`).join("")}</div>
      <label>每日新词上限</label>
      <input id="pl-max" type="number" min="5" max="300" step="5" value="${c.dailyMax}">
    </div>
    <a class="btn ghost" href="#/books" style="display:block;text-align:center">管理单词本</a>`;
  const pick = (box, b) => $$("button", box).forEach(x => x.classList.toggle("on", x === b));
  $("#pl-book").onchange = e => { setConf({ book: e.target.value }); sfx("click"); };
  $("#pl-round").onclick = e => {
    const b = e.target.closest("button[data-v]"); if (!b) return; pick($("#pl-round"), b); sfx("click");
    if (b.dataset.v === "custom") { $("#pl-round-n").hidden = false; $("#pl-round-n").focus(); return; }
    $("#pl-round-n").hidden = true; $("#pl-round-n").value = b.dataset.v; setConf({ round: +b.dataset.v });
  };
  $("#pl-round-n").onchange = e => { const n = Math.max(5, Math.min(50, Math.round(+e.target.value) || 10)); e.target.value = n; setConf({ round: n }); };
  $("#pl-mode").onclick = e => {
    const b = e.target.closest("button[data-v]"); if (!b) return; pick($("#pl-mode"), b); sfx("click");
    if (b.dataset.v === "fixed") { $("#pl-level").hidden = true; setConf({ mode: "fixed" }); }
    else { $("#pl-level").hidden = false; const cur = conf().mode; const lv = cur === "fixed" ? "mid" : cur; pick($("#pl-level"), $(`#pl-level button[data-v="${lv}"]`)); setConf({ mode: lv }); }
  };
  $("#pl-level").onclick = e => { const b = e.target.closest("button[data-v]"); if (!b) return; pick($("#pl-level"), b); sfx("click"); setConf({ mode: b.dataset.v }); };
  $("#pl-max").onchange = e => { const n = Math.max(5, Math.min(300, Math.round(+e.target.value) || 50)); e.target.value = n; setConf({ dailyMax: n }); };
}

// ---------- 设置：一级只放分类，具体选项在二级页面 ----------
const SETTING_PAGES = { study: "学习", speech: "声音", ai: "AI 服务", account: "账户与同步" };
async function settingsView(g, sub) {
  setTab("settings");
  if (!SETTING_PAGES[sub]) {
    setBar("设置");
    V().innerHTML = `<div class="card setlist">${Object.entries(SETTING_PAGES).map(([k, v]) => `<a class="list-item" href="#/settings/${k}"><span class="grow">${v}</span><span class="chev">›</span></a>`).join("")}</div>`;
    return;
  }
  setBar(SETTING_PAGES[sub], "#/settings");
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el[ev] = fn; };
  const c = conf();
  if (sub === "study") {
    V().innerHTML = `<div class="card">
      <a class="list-item plan-link" href="#/plan"><span class="grow">学习计划</span><span class="chev">›</span></a>
      <label>题型</label>
      ${Object.entries(QTYPES).map(([k, q]) => `<label class="chk"><input type="checkbox" data-q="${k}" ${c.qtypes?.[k] !== false ? "checked" : ""}> ${esc(q.name)}</label>`).join("")}
      <label>例句生词上限</label>
      <select id="maxextra">${[0, 1, 2].map(v => `<option value="${v}" ${c.maxExtra === v ? "selected" : ""}>${v}</option>`).join("")}</select>
      <label class="chk"><input type="checkbox" id="skipinf" ${c.skipInferred ? "checked" : ""}> 跳过推测已掌握的单词</label>
    </div>
    <button id="retest" class="ghost" style="width:100%">重新测试词汇量</button>`;
    $$("input[data-q]").forEach(i => i.onchange = () => {
      const q = {}; $$("input[data-q]").forEach(j => { q[j.dataset.q] = j.checked; });
      if (!Object.values(q).some(Boolean)) { toast("请至少选择一种题型"); i.checked = true; return; }
      setConf({ qtypes: q });
    });
    on("#maxextra", "onchange", e => setConf({ maxExtra: +e.target.value }));
    on("#skipinf", "onchange", e => setConf({ skipInferred: e.target.checked }));
    on("#retest", "onclick", () => { location.hash = "#/test"; });
  } else if (sub === "speech") {
    V().innerHTML = `<div class="card">
      <div class="kv"><span>音效音量</span><input type="range" id="sfxvol" min="0" max="100" step="5" value="${settings.soundVolume}"><b id="sfxvol-v">${settings.soundVolume}</b></div>
      <div class="kv"><span>语速</span><input type="range" id="rate" min="0.5" max="1.3" step="0.1" value="${settings.rate}"><b id="rate-v">${settings.rate}</b></div>
      <label class="chk"><input type="checkbox" id="autosay" ${settings.autoSay ? "checked" : ""}> 自动朗读例句</label>
    </div>`;
    on("#sfxvol", "oninput", e => { settings.soundVolume = +e.target.value; $("#sfxvol-v").textContent = settings.soundVolume; saveSettings(); });
    on("#sfxvol", "onchange", () => sfx("correct"));
    on("#rate", "oninput", e => { settings.rate = +e.target.value; $("#rate-v").textContent = settings.rate; saveSettings(); });
    on("#autosay", "onchange", e => { settings.autoSay = e.target.checked; saveSettings(); });
  } else if (sub === "ai") {
    const p = PROVIDERS[settings.provider] ? settings.provider : "openai"; const P = PROVIDERS[p];
    const A = aiConf(p); const u = usage(); const enabled = settings.keyMode !== "off";
    V().innerHTML = `<div class="card">
      <label class="chk"><input type="checkbox" id="ai-on" ${enabled ? "checked" : ""}> 启用 AI 例句</label>
      ${enabled ? `
      <label>服务商</label><select id="prov">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === p ? "selected" : ""}>${v.name}</option>`).join("")}</select>
      ${p === "custom" ? `<label>接口地址</label><input id="base" value="${esc(settings.customBase)}" placeholder="https://…/v1">` : ""}
      <label>API 密钥</label><input id="key" type="password" value="${esc(settings.keys[p] || "")}" placeholder="${A.key && !settings.keys[p] ? "••••••••" : esc(P.keyHint)}" autocomplete="off">
      <label class="chk"><input type="checkbox" id="share" ${settings.keyMode === "inherit" ? "checked" : ""}> 使用其他应用中的 API 密钥</label>
      <label>模型</label><input id="model" list="models" value="${esc(settings.models[p] || "")}" placeholder="${esc(A.model)}">
      <datalist id="models">${P.models.map(m => `<option value="${m}">`).join("")}</datalist>
      <div class="kv"><span>例句预加载数</span><input type="range" id="prefetch" min="0" max="10" value="${settings.prefetch}"><b id="prefetch-v">${settings.prefetch}</b></div>
      <div class="kv"><span>每日请求上限</span><input type="range" id="cap" min="5" max="200" step="5" value="${settings.dailyCap}"><b id="cap-v">${settings.dailyCap}</b></div>
      <div class="kv"><span>今日请求次数</span><b>${u.req}</b></div>
      <button id="ai-save" style="width:100%;margin-top:10px">保存</button>` : ""}
    </div>`;
    const save = () => {
      const k = $("#key")?.value.trim(); if (k) settings.keys[p] = k; else delete settings.keys[p];
      const m = $("#model")?.value.trim(); if (m) settings.models[p] = m; else delete settings.models[p];
      if ($("#base")) settings.customBase = $("#base").value.trim();
      saveSettings(); gen.err = ""; gen.noKey = false; gen.failed.clear();
    };
    on("#ai-on", "onchange", e => { settings.keyMode = e.target.checked ? "inherit" : "off"; saveSettings(); gen.err = ""; gen.noKey = false; gen.failed.clear(); settingsView(view.gen, "ai"); });
    on("#share", "onchange", e => { settings.keyMode = e.target.checked ? "inherit" : "own"; saveSettings(); gen.err = ""; gen.noKey = false; gen.failed.clear(); });
    on("#prov", "onchange", e => { save(); settings.provider = e.target.value; saveSettings(); settingsView(view.gen, "ai"); });
    on("#prefetch", "oninput", e => { settings.prefetch = +e.target.value; $("#prefetch-v").textContent = settings.prefetch; saveSettings(); });
    on("#cap", "oninput", e => { settings.dailyCap = +e.target.value; $("#cap-v").textContent = settings.dailyCap; saveSettings(); });
    on("#ai-save", "onclick", () => { save(); toast("已保存"); });
  } else if (sub === "account") {
    V().innerHTML = `<div class="card" id="acc"></div>`;
    renderAccount($("#acc"), store, {
      toast, sound: k => sfx(k === "success" ? "correct" : k === "error" ? "wrong" : "click"),
      onChange: () => { sbUser = store.user; if (view.name === "settings") settingsView(view.gen, "account"); },
      onSync: () => syncNow(true),
      onLogout: async () => {
        // 退出前先尽量上传；没传完的记录由共享模块按账号保管，不删除
        toast("正在同步…", 3000);
        const kept = await store.logout(); sbUser = store.user;
        toast(kept ? `已退出登录，${kept} 条未同步记录已保存在此设备` : "已退出登录", 4000);
        settingsView(view.gen, "account");
      },
    });
  }
}

// ---------- 路由（每次跳转加一个代次，旧页面的异步结果不再改界面）----------
let booted = false;
async function route() {
  const g = ++view.gen;
  const h = location.hash.replace(/^#\/?/, "");
  const [name, arg] = h.split("/");
  if (name !== "learn" && name !== "test") document.body.classList.remove("studying");
  if (view.name === "learn" && name !== "learn") { stopGen(); try { speechSynthesis.cancel(); } catch {} }
  if (view.name === "test" && name !== "test") test = null;
  if (view.name === "book" && name !== "book") view.filter = null;
  view.name = name || "home";
  V().onclick = null;
  window.scrollTo(0, 0);
  try {
    if (!booted) { loading(); return; }
    if (locked && !(view.name === "settings" && (!arg || arg === "account"))) { lockedView(); return; }
    switch (view.name) {
      case "test": await testView(g); break;
      case "books": await booksView(g); break;
      case "plan": await planView(g); break;
      case "book": await bookView(g, decodeURIComponent(arg || "")); break;
      case "learn": await learnView(g); break;
      case "settings": await settingsView(g, arg); break;
      default: view.name = "home"; await homeView(g);
    }
  } catch (e) {
    console.error(e);
    if (g === view.gen) V().innerHTML = `<div class="card empty">发生错误：${esc(e.message)}<br><button onclick="location.reload()" style="margin-top:12px">重新加载</button></div>`;
  }
}

(async function boot() {
  window.addEventListener("hashchange", route);
  route(); // 先只显示「正在加载」
  // 先确认这台设备上的数据属于谁，再读进内存、显示出来（shared/store.js）
  try { await store.start(); } catch (e) { console.error(e); toast("无法打开本地数据库：" + e.message, 5000); }
  sb = store.sb; sbUser = store.user; curOwner = store.owner; locked = store.locked;
  booted = true;
  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => {};
  route();
  if (sbUser && !locked) syncNow();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
})();

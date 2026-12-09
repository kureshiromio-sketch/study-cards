// 单词go：先测词汇量 → 选单词本 → 看例句背单词（例句尽量只用你已掌握的词）
// 和刷题 App、书读、知万物共用同一个网站、同一个 Supabase 账号、同一张 items 表、同一个本地数据库（IndexedDB "study-cards"）。
// 新增的数据种类（items.kind，其他 App 也可以直接读写）：
//   wgt     词汇量测试结果  id wgt_<语言>        { est, lo, hi, bands:[{a,b,N,n,k,p,lo,hi,tested}], yes:[词], no:[词], verified:[词], fake:{y,n,f}, quality, at, hist:[{at,est}] }
//   wgw     单词学习进度    id wgw_<语言>_<词>   { n, iv, ef, due, lap, first, last, known?, knownPrev?, want? }（iv 天数；known=手动标为已掌握；want=要学）
//   wgs     例句            id wgs_<语言>_<词>   { s:[{ en, zh, m, v, src }], hidden:[换掉的句子], short?, shortMax?, at }（m=这句里的意思，v=校验规则版本）
//   wgc     自建单词本      id wgc_<id>          { name, lang, words:[原文], m:{原文: 释义}, at }
//   wgconf  单词go 设置     id wgconf            { book, daily, qtypes:{choice,rate}, maxExtra, skipInferred }
// 另外：刷题 App 的「单词本」（deck vocabulary-book，card id vocab_<词> {q:词, a:释义}）在这里也能当单词本背，也能往里加词。
// 版本号：上线一次最后一位数字加一（1.01 → 1.02），同一次上线前的测试版改字母（a → b）
import { broadcast, onBroadcast, idbGetMany, withSyncLock, ensureOwner, wipeLocal, getOwner, syncItems, putIfOwner } from "../shared/db-guard.js";
import * as C from "./core.js?v=1.01b";
const VERSION = "1.01b";
const SUPABASE_ESM = "../vendor/supabase.js";
const LANG = "en"; // 第一版只做英语；数据和代码都按语言分开，以后加日语、韩语

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms); }
const shuffle = a => C.shuffle(a);
const DAY = C.DAY;
const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const readLS = k => { try { return JSON.parse(localStorage.getItem(k) || "{}"); } catch { return {}; } };
const writeLS = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function confirmBox(text, ok = "确定", cancel = "取消") {
  return new Promise(res => {
    const m = document.createElement("div"); m.className = "menu";
    m.innerHTML = `<div class="box"><div class="confirm-text">${esc(text).replace(/\n/g, "<br>")}</div><button data-v="1">${esc(ok)}</button><button class="ghost" data-v="0">${esc(cancel)}</button></div>`;
    m.onclick = e => { const v = e.target.closest("button")?.dataset.v; if (v != null) { m.remove(); res(v === "1"); } };
    document.body.appendChild(m);
  });
}
function menuPick(title, labels) {
  return new Promise(res => {
    const m = document.createElement("div"); m.className = "menu";
    m.innerHTML = `<div class="box"><div class="muted">${esc(title)}</div>${labels.map((l, i) => `<button class="secondary" data-i="${i}">${esc(l)}</button>`).join("")}<button class="ghost" data-i="-1">取消</button></div>`;
    m.onclick = e => { const i = e.target.closest("button")?.dataset.i; if (e.target === m || i != null) { m.remove(); res(i == null ? -1 : +i); } };
    document.body.appendChild(m);
  });
}

// ---------- 账号代次：换账号、退出、清库时加一，旧的后台任务结果一律丢弃 ----------
let epoch = 0;
let curOwner = null;      // 内存里这些数据属于哪个账号（null = 未登录时的本机数据）
let locked = false;       // 本机数据属于某个账号，但现在没登录：不显示也不读写
const aborters = new Set();
function bumpEpoch() { epoch++; for (const a of aborters) try { a.abort(); } catch {} aborters.clear(); gen.want = []; gen.busy.clear(); gen.failed.clear(); gen.err = ""; gen.noKey = false; sess = null; test = null; knownCache = null; wordsCache.clear(); }
const ownerKey = () => curOwner || "guest";

// ---------- 设置（每台设备各自保存：AI Key、朗读、用量）----------
const SET_KEY = "wg_settings";
const otherApps = () => [readLS("sd_settings"), readLS("sc_settings")]; // 书读、刷题 App（每次现读，别的页面改了也能拿到）
const APP_NAMES = ["书读", "刷题 App"];
const PROVIDERS = {
  openai: { name: "OpenAI（ChatGPT）", base: "https://api.openai.com/v1", keyHint: "sk-…", models: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"], json: true },
  claude: { name: "Claude（Anthropic）", keyHint: "sk-ant-…", models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] },
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com/v1", keyHint: "sk-…", models: ["deepseek-chat"], json: true },
  qwen: { name: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", keyHint: "sk-…", models: ["qwen-plus", "qwen-turbo", "qwen-max"], json: true },
  custom: { name: "其他（OpenAI 兼容接口）", keyHint: "API Key", models: [] },
};
// keyMode：inherit 先用自己的、没有就沿用书读/刷题 App 的；own 只用单词go 里填的；off 不用 AI
const settings = Object.assign({ provider: "openai", keys: {}, models: {}, customBase: "", keyMode: "inherit", rate: 0.9, autoSay: false, prefetch: 3, dailyCap: 40 }, readLS(SET_KEY));
const saveSettings = () => writeLS(SET_KEY, settings);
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

// ---------- local store（与刷题 App 共用 IndexedDB）----------
const items = new Map();
let idb;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("study-cards", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("items", { keyPath: "id" }); r.result.createObjectStore("meta"); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbPutMany(list) {
  if (!list.length || !idb) return;
  const ok = await putIfOwner(idb, curOwner, list); // 本机数据已经换了账号就不写
  if (ok) broadcast({ type: "items", ids: list.map(it => it.id) });
}
const idbAll = () => new Promise((res, rej) => { const r = idb.transaction("items").objectStore("items").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const live = it => it && !it.deleted;
function all(kind) { const out = []; for (const it of items.values()) if (it.kind === kind && live(it)) out.push(it); return out; }
function get(id) { const it = items.get(id); return live(it) ? it : null; }
function put(kind, id, data, delay) {
  if (locked) return null;
  const it = { id, kind, data, updated_at: Date.now(), deleted: false, dirty: true };
  items.set(id, it); idbPutMany([it]); scheduleSync(delay); dirtyCaches(kind); return it;
}
function remove(ids) {
  if (locked) return;
  const now = Date.now(); const its = [];
  for (const id of ids) { const old = items.get(id); if (!old || old.deleted) continue; const it = { ...old, data: {}, deleted: true, updated_at: now, dirty: true }; items.set(id, it); its.push(it); dirtyCaches(it.kind); }
  idbPutMany(its); scheduleSync();
}
async function reloadItems() { items.clear(); if (!locked && idb) for (const it of await idbAll()) items.set(it.id, it); knownCache = null; wordsCache.clear(); }

// 其他页面（刷题 App、书读、知万物或另一个标签）写了数据库 → 读进内存
onBroadcast(async msg => {
  if (!idb || !booted) return;
  if (msg.type === "wipe") { bumpEpoch(); await reloadOwner(); route(); return; }
  if (msg.type !== "items" || locked) return;
  for (const it of await idbGetMany(idb, msg.ids)) { const cur = items.get(it.id); if (!cur || it.updated_at >= cur.updated_at) { items.set(it.id, it); dirtyCaches(it.kind); } }
});

// ---------- 云同步（和刷题 App 相同的 items 表、同一个账号）----------
const sbUrl = () => readLS("sc_settings").supabaseUrl || window.APP_CONFIG?.SUPABASE_URL || "";
const sbKey = () => readLS("sc_settings").supabaseKey || window.APP_CONFIG?.SUPABASE_ANON_KEY || "";
let sb = null, sbUser = null, syncing = false, syncTimer = null, authP = null;
const setDot = s => { $("#sync-dot").className = s || ""; };
const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
async function initSupabase() {
  if (!sbUrl() || !sbKey()) return;
  try {
    const { createClient } = await import(SUPABASE_ESM);
    sb = createClient(sbUrl(), sbKey(), { auth: { persistSession: true, autoRefreshToken: true } });
    const { data } = await timeout(sb.auth.getSession(), 8000);
    sbUser = data.session?.user || null;
  } catch (e) { console.error(e); if (!sb) setDot("err"); }
  // 登录状态变了（本页或别的标签登录、退出、换账号）：统一走隔离流程
  sb?.auth.onAuthStateChange((e, session) => {
    const u = session?.user || null;
    if ((u?.id || null) !== (sbUser?.id || null)) { sbUser = u; if (booted) authP = onAuthChanged(); } else sbUser = u;
  });
}
// 确认本机数据归属：只有归属确认后才把数据读进内存、显示出来
async function reloadOwner() {
  const owner = await getOwner(idb);
  if (sbUser) {
    const changed = await ensureOwner(idb, sbUser.id, { confirmClaim: n => confirmBox(`这台设备上有 ${n} 条登录前（或旧版本）产生、还没上传的学习记录。\n要把它们归入现在登录的账号（${sbUser.email || ""}）吗？\n\n选「先不要」会继续单独保管，不会删除，下次登录时还会再问。`, "归入这个账号", "先不要") });
    if (changed) toast("本机数据已换成这个账号的", 3000);
    curOwner = sbUser.id; locked = false;
  } else if (owner) { curOwner = owner; locked = true; }   // 数据属于某个账号，但没登录：锁住
  else { curOwner = null; locked = false; }
  await reloadItems();
}
async function onAuthChanged() {
  bumpEpoch(); setDot("");
  await reloadOwner();
  route();
  if (sbUser) syncNow();
}
function scheduleSync(delay = 4000) { if (!sb || !sbUser || locked) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), delay); }
async function syncNow(manual = false) {
  if (!sb || !sbUser || locked) { if (manual) toast("请先登录"); return false; }
  if (syncing) { scheduleSync(); return false; }
  const r = await withSyncLock(() => doSync(manual));
  if (r === false && !syncing) { scheduleSync(8000); if (manual) toast("另一个页面正在同步，稍后会自动再试"); } // 拿不到锁：稍后重试
  return r;
}
async function doSync(manual) {
  syncing = true; setDot("busy");
  const ep = epoch, userId = sbUser.id;
  let changed = false;
  try {
    const r = await syncItems({ sb, idb, userId, memory: items, isCurrent: () => ep === epoch && sbUser?.id === userId,
      onPulled: list => { for (const it of list) { dirtyCaches(it.kind); if (/^wg/.test(it.kind) || it.kind === "card" || it.kind === "deck") changed = true; } } });
    if (r.stale) return true;
    if (r.left) scheduleSync(3000); // 上传期间又有新改动
    setDot("ok"); if (manual) toast("同步完成");
    if (changed && ["home", "books", "book"].includes(view.name)) route();
  } catch (e) { console.error(e); setDot("err"); if (manual) toast("同步失败：" + (e.message || e)); scheduleSync(30000); }
  finally { syncing = false; }
  return true;
}

// ---------- 跟账号走、会同步的设置 ----------
const conf = () => Object.assign({ book: "tag:cet4", daily: 10, qtypes: { choice: true, rate: true }, maxExtra: 0, skipInferred: false }, get("wgconf")?.data || {});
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
const glossOf = l => { const e = dict.byWord.get(l); return [l, e ? shortMean(e).replace(/^[a-z]+\.\s*/, "").split("，").slice(0, 2).join("，") : "（词库里没有）"]; };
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
  throw Object.assign(new Error("AI 返回的格式不对"), { kind: "format" });
}
// 超时 60 秒；429、5xx、网络错误最多再试 2 次（每次都算进当天请求数）；换账号或离开页面会取消
async function callAI(system, user, maxTokens = 2500) {
  const A = aiConf();
  if (A.off) throw Object.assign(new Error("AI 已在设置里关闭"), { noKey: true });
  if (!A.key) throw Object.assign(new Error(`还没有 ${PROVIDERS[A.p].name} 的 API Key（设置 → AI）`), { noKey: true });
  if (!A.model) throw new Error("请在设置里填写模型名称");
  if (A.p !== "claude" && !A.base) throw new Error("请在设置里填写接口地址（Base URL）");
  const ep = epoch;
  for (let attempt = 0; ; attempt++) {
    if (usage().req >= settings.dailyCap) throw Object.assign(new Error(`今天的 AI 请求已到上限 ${settings.dailyCap} 次（设置里可以改）`), { budget: true });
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
      if (attempt >= 2) throw Object.assign(new Error(timedOut ? "AI 接口超时（60 秒没有回应）" : "连不上 AI 接口（网络问题，或这个服务不允许网页直接调用）"), { kind: timedOut ? "timeout" : "network" });
      await sleep(2000 * (attempt + 1)); continue;
    }
    if (!res.ok) {
      let msg = ""; try { const j = await res.json(); msg = j.error?.message || j.message || JSON.stringify(j); } catch {}
      addUsage(0, 0, A.model);
      if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep((res.status === 429 ? 5000 : 2000) * (attempt + 1)); continue; }
      const hint = res.status === 401 ? "（Key 不对或已失效）" : res.status === 404 ? "（模型名不对，或这家不支持这个模型）" : res.status === 429 ? "（请求太多或余额不足）" : res.status === 400 ? "（参数不被这个接口支持）" : "";
      throw Object.assign(new Error(`AI 出错 ${res.status}${hint}：${msg}`.trim()), { status: res.status });
    }
    let j; try { j = await res.json(); } catch { addUsage(0, 0, A.model); throw Object.assign(new Error("AI 返回的不是 JSON"), { kind: "format" }); }
    const text = A.p === "claude" ? (j.content || []).filter(b => b.type === "text").map(b => b.text).join("") : j.choices?.[0]?.message?.content || "";
    const u = j.usage || {};
    addUsage(u.prompt_tokens ?? u.input_tokens ?? 0, u.completion_tokens ?? u.output_tokens ?? 0, A.model);
    if (!text) throw new Error("AI 没有返回内容");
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
${list.map((x, i) => `${i + 1}. ${x.w}${shortMean(entry(x.w)) ? ` — ${shortMean(entry(x.w))}` : ""}${x.avoid?.length ? ` (do NOT use these words, they are too hard: ${x.avoid.join(", ")})` : ""}${x.old?.length ? ` (must differ from: ${x.old.map(s => `"${s}"`).join("; ")})` : ""}`).join("\n")}`;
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
    const data = { s: s.map(toStored), at: Date.now(), ...(old.hidden ? { hidden: old.hidden } : {}) };
    if (s.length < 3) Object.assign(data, { short: `AI 试了 3 轮，只写出 ${s.length} 句符合「最多 ${max} 个生词」的例句`, shortMax: max });
    put("wgs", `wgs_${LANG}_${w}`, data, 8000);
  }
}
// 换掉一句不自然的（同样的难度规则）
const swapping = new Set();
async function replaceSentence(w, en) {
  if (swapping.has(w)) throw new Error("正在换另一句，请稍等");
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
    if (!cands.length) throw new Error("AI 没写出符合难度要求的新句子，原句已去掉");
  } finally { swapping.delete(w); }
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
function paintGen() { const el = $("#gen-state"); if (el) el.textContent = gen.busy.size ? `正在准备例句（${[...gen.busy].join(", ")}）…` : gen.err ? "例句生成失败：" + gen.err : ""; }

// ---------- 单词本 ----------
const VOCAB_DECK_ID = "vocabulary-book";
function books() {
  const out = TAGS.map(([t, name], i) => ({ id: "tag:" + t, name: name + "词汇", bit: 1 << i }));
  if (all("card").some(c => c.data.deckId === VOCAB_DECK_ID)) out.unshift({ id: "my", name: "我的单词本（和刷题 App 共用）" });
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
  toast("已加入单词本（刷题 App 里也能看到）");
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
    name: "释义四选一",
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
      ctx.el.innerHTML = `<div class="ask">加粗的词${ctx.s?.m ? "在这句里" : ""}是什么意思？</div><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}"><span class="n">${"ABCD"[i]}</span><span>${esc(o)}</span></button>`).join("")}</div>
        <div class="row qx"><button class="ghost small" data-x="dunno">不认识</button><button class="ghost small" data-x="skip">暂时跳过</button></div>`;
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
    name: "认识 / 模糊 / 不认识",
    render(ctx) {
      ctx.el.innerHTML = `<div class="ask">你认识加粗的词吗？</div><div class="rate3"><button data-g="3" class="ok">认识</button><button data-g="2" class="secondary">模糊</button><button data-g="1" class="danger">不认识</button></div>
        <div class="row qx"><button class="ghost small" data-x="skip">暂时跳过</button></div>`;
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
function say(text) {
  if (!("speechSynthesis" in window)) return toast("这个浏览器不支持朗读");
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
}
function setTab(t) { $$("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
const V = () => $("#view");
function loading(msg = "正在加载…") { V().innerHTML = `<div class="empty"><div class="spinner"></div><p>${esc(msg)}</p></div>`; }
async function needDict(g) {
  if (dict.ready) return true;
  loading("正在下载词库（第一次约 1.2 MB，之后离线也能用）…");
  await loadDict();
  return g === view.gen;
}
function lockedView() {
  setBar("单词go"); setTab("home");
  V().innerHTML = `<div class="card hero"><h2>请先登录</h2><p class="muted">这台设备上的学习记录属于一个已退出的账号。登录同一个账号后才会显示；换别的账号登录，那些记录也不会被删除或混进新账号。</p><a class="btn" href="#/settings" style="display:block;text-align:center">去登录</a></div>`;
}

// 首页（只显示，不请求 AI）
async function homeView(g) {
  setBar("单词go"); setTab("home");
  if (!(await needDict(g))) return;
  const t = knownInfo().t;
  if (!t) {
    const saved = readLS(testKey()).T;
    V().innerHTML = `<div class="card hero"><h2>先测一下词汇量</h2><p class="muted">大约 3～5 分钟。看到单词，认识就点「认识」，不认识就点「不认识」，不要猜。中间会抽查词义，也会混进几个假词。</p>
      <p class="muted">结果是估计值，用来安排学习顺序、判断例句难度；不会因为「推测你认识」就把词从单词本里拿掉。</p>
      <button id="go-test" class="big">${saved ? "继续上次没做完的测试" : "开始测试"}</button></div>`;
    $("#go-test").onclick = () => { location.hash = "#/test"; };
    return;
  }
  const c = conf(); const b = bookById(c.book); const st = bookStats(b.id); const tc = todayCounts();
  const newLeft = Math.max(0, c.daily - tc.fresh);
  const s = loadSess(b.id);
  V().innerHTML = `
    <div class="card"><div class="est"><span>词汇量约</span><b>${t.est.toLocaleString()}</b><a href="#/test" class="muted small-link">重新测</a></div>
      ${t.lo != null ? `<div class="muted small">可能范围 ${t.lo.toLocaleString()}～${t.hi.toLocaleString()}${t.quality && t.quality !== "ok" ? " · 这次结果不太可靠，建议重测" : ""}</div>` : `<div class="muted small">旧版测试结果，建议重测一次</div>`}</div>
    <div class="card">
      <div class="muted">当前单词本</div>
      <h3 class="book-name"><a href="#/book/${encodeURIComponent(b.id)}">${esc(b.name)}</a> <a href="#/books" class="small-link">换一本</a></h3>
      <div class="progress"><div style="width:${st.total ? (st.mastered / st.total * 100).toFixed(1) : 0}%"></div><div class="lrn" style="width:${st.total ? (st.learning / st.total * 100).toFixed(1) : 0}%"></div></div>
      <div class="stats"><span>共 <b>${st.total}</b></span><span>学习中 <b>${st.learning}</b></span><span>已掌握 <b>${st.mastered}</b></span>${st.skip ? `<span>已会跳过 <b>${st.skip}</b></span>` : ""}<span>待学 <b>${st.left}</b></span></div>
    </div>
    <div class="card">
      <div class="stats big-stats"><span class="due">待复习 <b>${tc.due}</b></span><span>今日新词 <b>${tc.fresh}</b> / ${c.daily}</span></div>
      ${s ? `<p class="muted small">有一轮没背完（还剩 ${s.q.length} 个），点下面继续。</p>` : ""}
      <button id="go-learn" class="big" ${!s && !tc.due && !newLeft && !st.left ? "disabled" : ""}>${s ? "继续背" : tc.due || newLeft ? "开始背单词" : "今天的任务完成了，再背 5 个"}</button>
      ${s ? `<button id="new-sess" class="ghost small" style="width:100%;margin-top:8px">放弃这一轮，重新开始</button>` : ""}
    </div>`;
  $("#go-learn").onclick = () => { if (!s && !tc.due && !newLeft) { sess = newSess(b.id, 5); saveSess(b.id, sess); } location.hash = "#/learn"; };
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
      const cont = await confirmBox(`上次的测试做到第 ${saved.T.ans.length} 题，要接着做吗？`, "接着做", "重新开始");
      if (g !== view.gen) return;
      if (cont) test = saved; else writeLS(testKey(), null);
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
    <div class="card test-card"><div class="test-word">${esc(it.w)}</div><div id="test-ask"></div></div>
    <p class="muted center">只点真的认识的；不确定就点「不认识」。已答 ${test.T.ans.length} 题，可以随时离开，下次接着做。</p>`;
  const ask = $("#test-ask");
  ask.innerHTML = `<div class="rate2"><button data-y="1" class="ok">认识</button><button data-y="0" class="danger">不认识</button></div>`;
  ask.onclick = ev => {
    const b = ev.target.closest("button[data-y]"); if (!b) return;
    const yes = b.dataset.y === "1";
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
  $("#test-ask").innerHTML = `<div class="ask">抽查：它是什么意思？</div><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}">${esc(o)}</button>`).join("")}</div>`;
  $("#test-ask").onclick = ev => { const b = ev.target.closest(".opt"); if (!b) return; record(it, true, opts[+b.dataset.i] === right); };
  return true;
}
function record(it, yes, verified) {
  C.answerTest(test.T, it, yes, verified);
  test.cur = null;
  showTestItem(C.nextTestItem(test.T, dict.pools));
}
function finishTest() {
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
  const warn = r.quality === "unreliable" ? `<p class="warn">有 ${r.fake.y} 个假词（共 ${r.fake.n} 个）你点了「认识」，这次结果不太可靠，建议过几天重测。</p>`
    : r.quality === "few-fakes" ? `<p class="warn">这次的假词太少，没法判断有没有乱点。</p>` : r.fake.y ? `<p class="muted">有 ${r.fake.y} 个假词点了「认识」，结果已按比例扣掉。</p>` : "";
  V().innerHTML = `<div class="card hero center"><div class="muted">你的英语词汇量大约</div><div class="est-big">${r.est.toLocaleString()}</div>
      <div class="muted">可能范围 ${r.lo.toLocaleString()}～${r.hi.toLocaleString()}（90%）</div>${warn}
      <p class="muted small">共答 ${r.answered} 题。这是按词频分段抽查得到的估计值，数的是常用词表里你认识的词（按词形），不是精确测量。</p></div>
    <div class="card"><div class="muted">各词频段的认识率（括号里是认识数/抽查数）</div>${r.bands.map(b => `<div class="band"><span>${b.a.toLocaleString()}–${b.b.toLocaleString()}</span><div class="bar">${b.tested ? `<div style="width:${b.p * 100}%"></div>` : ""}</div><b>${b.tested ? Math.round(b.p * 100) + "%" : "未测"}</b><i>${b.tested ? `(${b.k}/${b.n})` : ""}</i></div>`).join("")}
      <p class="muted small">「未测」：前面两段都不认识，后面就没再测，估计时按 0 算。认识率 ≥80% 的段里的词只当作「推测已会」：可以出现在例句里，但默认还会排在新词后面学，不会跳过。</p></div>
    <button id="to-books" class="big">选择单词本</button>`;
  $("#to-books").onclick = () => { location.hash = "#/books"; };
}

// ---------- 选单词本 ----------
async function booksView(g) {
  setBar("单词本", knownInfo().t ? "#/" : null); setTab("books");
  if (!(await needDict(g))) return;
  const cur = conf().book;
  V().innerHTML = `<div class="section-title">选择要背的单词本</div>
    ${books().map(b => { const st = bookStats(b.id); return `<div class="card bookrow ${b.id === cur ? "cur" : ""}" data-id="${esc(b.id)}">
      <div class="grow"><h3>${esc(b.name)} ${b.id === cur ? `<span class="tag">正在背</span>` : ""}</h3>
      <div class="stats"><span>共 <b>${st.total}</b></span><span>学习中 <b>${st.learning}</b></span><span>已掌握 <b>${st.mastered}</b></span>${st.skip ? `<span>已会跳过 <b>${st.skip}</b></span>` : ""}<span>待学 <b>${st.left}</b></span></div></div>
      <a class="ghost small btn" href="#/book/${encodeURIComponent(b.id)}">查看</a></div>`; }).join("")}
    <div class="section-title">自建单词本</div>
    <div class="card"><label>名称</label><input id="cb-name" placeholder="例如：第三单元">
      <label>单词（一行一个，可以是短语；想自己写释义就写成「词 = 释义」）</label><textarea id="cb-words" rows="5" placeholder="abandon&#10;give up = 放弃&#10;photosynthesis = 光合作用"></textarea>
      <button id="cb-add" style="width:100%;margin-top:10px">创建</button><p class="muted" id="cb-msg"></p></div>`;
  V().onclick = ev => {
    if (ev.target.closest("a")) return;
    const row = ev.target.closest(".bookrow"); if (!row) return;
    if (row.dataset.id !== conf().book) { setConf({ book: row.dataset.id }); toast("已切换（原来那本没背完的一轮会保留，换回去能接着背）", 3000); }
    location.hash = "#/";
  };
  $("#cb-add").onclick = () => {
    const name = $("#cb-name").value.trim() || "我的单词本";
    const { words, m } = parseWordList($("#cb-words").value);
    if (!words.length) { $("#cb-msg").textContent = "没有读到单词"; return; }
    const id = "wgc_" + uid();
    put("wgc", id, { name, lang: LANG, words, m, at: Date.now() });
    const outside = words.filter(w => !dict.byWord.has(toWord(w) || ""));
    setConf({ book: id });
    toast(`已创建，共 ${words.length} 条${outside.length ? `；其中 ${outside.length} 条不在词库里，已原样保留（释义用你写的，或例句里 AI 给的）` : ""}`, 4500);
    location.hash = "#/book/" + encodeURIComponent(id);
  };
}

// 单词本详情：浏览、筛选、撤销「已掌握」、把跳过的词找回来学
const STATUS_NAME = { new: "待学", "new-inferred": "待学·推测已会", learning: "学习中", due: "待复习", mastered: "已掌握", known: "测试认识·跳过", inferred: "推测已会·跳过" };
const GROUPS = { all: "全部", new: "待学", learning: "学习中", mastered: "已掌握", skip: "跳过的", outside: "词库外" };
const inGroup = (k, x) => k === "all" || (k === "new" && x.st.startsWith("new")) || (k === "learning" && (x.st === "learning" || x.st === "due")) || (k === "mastered" && x.st === "mastered") || (k === "skip" && (x.st === "known" || x.st === "inferred")) || (k === "outside" && !x.inDict);
async function bookView(g, id) {
  if (!(await needDict(g))) return;
  const b = bookById(id); setBar(b.name, "#/books"); setTab("books");
  const filt = view.filter || "all";
  const list = bookEntries(b.id).map(x => ({ ...x, st: wordStatus(x.w) }));
  const shown = list.filter(x => inGroup(filt, x));
  V().innerHTML = `<div class="chips">${Object.entries(GROUPS).map(([k, v]) => `<button class="chip ${k === filt ? "on" : ""}" data-f="${k}">${v} ${list.filter(x => inGroup(k, x)).length}</button>`).join("")}</div>
    <p class="muted small">点一个词可以：撤销「已掌握」、把跳过的词找回来学、标为已掌握。</p>
    <div class="card wl">${shown.slice(0, 300).map(x => `<div class="list-item" data-w="${esc(x.w)}"><div class="grow"><b>${esc(x.raw)}</b> <span class="muted">${esc(shortMean(entry(x.w))) || "（还没有释义）"}</span></div><span class="tag ${x.st === "mastered" ? "okt" : ""}">${STATUS_NAME[x.st]}</span></div>`).join("") || `<div class="empty">没有</div>`}
    ${shown.length > 300 ? `<p class="muted center">只显示前 300 个</p>` : ""}</div>
    ${b.custom ? `<button id="del-book" class="ghost small">删除这个单词本（已背的进度保留）</button>` : ""}`;
  V().onclick = async ev => {
    const f = ev.target.closest("[data-f]"); if (f) { view.filter = f.dataset.f; bookView(view.gen, id); return; }
    const row = ev.target.closest("[data-w]"); if (!row) return;
    const w = row.dataset.w; const st = wordStatus(w);
    const acts = [];
    if (st === "mastered" && progOf(w)?.known) acts.push(["撤销「已掌握」", () => unmarkKnown(w)]);
    if (st === "mastered" || st === "known" || st === "inferred") acts.push(["重新学这个词", () => relearn(w)]);
    if (st !== "mastered") acts.push(["标为已掌握，以后不背", () => markKnown(w)]);
    acts.push(["朗读", () => say(w)]);
    const i = await menuPick(`${w}  ${shortMean(entry(w))}`, acts.map(a => a[0]));
    if (i >= 0) { acts[i][1](); if (acts[i][0] !== "朗读") { toast("已更新"); bookView(view.gen, id); } }
  };
  $("#del-book")?.addEventListener("click", async () => {
    if (!(await confirmBox("删除这个单词本？已经背过的词的进度会保留。", "删除"))) return;
    remove([b.id]); saveSess(b.id, null); if (conf().book === b.id) setConf({ book: "tag:cet4" }); location.hash = "#/books";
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
  const newLeft = Math.max(0, c.daily - todayCounts().fresh) + extraNew;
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
  return { owner: ownerKey(), book, day: dayKey(), created: Date.now(), q, words: [...new Set(q.map(x => x.w))], tries: {}, first: {}, res: {} };
}
let sess = null, cardGen = 0;
async function learnView(g) {
  setBar("背单词", "#/"); setTab("home");
  if (!(await needDict(g))) return;
  if (!knownInfo().t) { location.hash = "#/test"; return; }
  document.body.classList.add("studying");
  const book = conf().book;
  if (!sess || sess.book !== book || sess.owner !== ownerKey()) sess = loadSess(book) || newSess(book);
  if (!sess.q.length && !Object.keys(sess.res).length) { sess = null; document.body.classList.remove("studying"); V().innerHTML = `<div class="card empty">今天没有要复习的词，这本也没有新词了。<br><a href="#/books">换一本</a></div>`; return; }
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
  let ss = validSentences(x.w);
  if (!ss.length && needsGen(x.w) && (gen.busy.has(x.w) || gen.want.includes(x.w)) && !gen.err) {
    V().innerHTML = `<div class="empty"><div class="spinner"></div><p>正在为 <b>${esc(x.w)}</b> 准备例句…</p><p class="muted">第一次会慢一点。</p><button id="skip-wait" class="ghost small">不等了，先看单词</button></div>`;
    let skipped = false;
    $("#skip-wait").onclick = () => { skipped = true; gen.waiters.splice(0).forEach(f => f()); };
    await waitGen();
    if (my !== cardGen || ep !== epoch || view.name !== "learn") return;
    if (!skipped) return showCard();
    ss = validSentences(x.w);
  }
  const p = progOf(x.w);
  const si = ss.length ? ((p?.n || 0) + (p?.lap || 0) + (sess.tries[x.w] || 0)) % ss.length : -1;
  const s = ss[si];
  const store = wgsOf(x.w);
  const why = gen.noKey ? (aiConf().off ? "AI 已关闭，只显示单词。" : gen.err || "还没有设置 AI Key，暂时只显示单词。到「设置」里填好 Key 就会出例句。")
    : gen.err ? "例句没生成出来：" + gen.err : store.short && store.shortMax === conf().maxExtra ? store.short + "，这次只显示单词。" : "暂时没有例句。";
  const total = sess.words.length, done = Object.keys(sess.res).length;
  V().innerHTML = `<div class="progress"><div style="width:${total ? (done / total * 100).toFixed(1) : 0}%"></div></div>
    <div class="meta-row"><span class="tag ${x.isNew ? "" : "okt"}">${x.isNew ? "新词" : "复习"}${sess.tries[x.w] ? " · 再来一次" : ""}</span><span class="muted">${done} / ${total}${ss.length ? ` · 例句 ${si + 1}/${ss.length}` : ""}</span></div>
    <div class="card sent-card">
      ${s ? `<div class="sent-en">${boldTarget(s.en, x.w)}</div>${glossHTML(s)}`
          : `<div class="sent-en"><b>${esc(x.w)}</b></div><p class="muted">${esc(why)}</p>${gen.failed.has(x.w) && !gen.noKey ? `<button id="retry-gen" class="ghost small">重试生成例句</button>` : ""}`}
      <button class="icon-btn say-btn" id="say-s" aria-label="朗读">🔊</button>
    </div>
    <div class="card" id="qbox"></div>
    <div id="reveal"></div>`;
  $("#say-s").onclick = () => say(s ? s.en : x.w);
  $("#retry-gen")?.addEventListener("click", () => { gen.failed.delete(x.w); gen.err = ""; showCard(); });
  if (settings.autoSay) say(s ? s.en : x.w);
  const ctx = { w: x.w, s, el: $("#qbox"), done: (gr, objective) => answered(x, gr, objective, s, my), skip: () => skipWord(x, my) };
  for (const k of qtypeOrder()) { if (QTYPES[k].render(ctx) !== false) break; }
}
const glossHTML = s => s.x?.length ? `<div class="gloss">${s.x.map(([w, m]) => `<span><i>${esc(w)}</i> ${esc(m)}</span>`).join("")}</div>` : "";
function skipWord(x, my) {
  if (my !== cardGen) return;
  sess.q.shift();
  if (!sess.q.some(y => y.w === x.w) && !sess.res[x.w]) sess.res[x.w] = "skip"; // 跳过：不评分，下次复习时间不变
  saveSess(sess.book, sess); showCard();
}
function answered(x, g, objective, s, my) {
  if (my !== cardGen) return;
  const e = entry(x.w);
  const p = gradeWord(x.w, g);
  sess.q.shift();
  sess.tries[x.w] = (sess.tries[x.w] || 0) + 1;
  if (sess.first[x.w] == null) sess.first[x.w] = { g, obj: !!objective };
  if (g === 1 && sess.tries[x.w] < MAX_TRIES) sess.q.splice(Math.min(4, sess.q.length), 0, { w: x.w, isNew: false }); // 过几个再出一次
  else sess.res[x.w] = g === 1 ? "weak" : "ok";                                                                      // 出满 3 次还不会：留到下次复习
  saveSess(sess.book, sess);
  $("#reveal").innerHTML = `<div class="card word-card">
      <div class="wline"><b class="w">${esc(x.w)}</b>${e.ph ? `<span class="ph">/${esc(e.ph)}/</span>` : ""}<button class="icon-btn" id="say-w">🔊</button></div>
      ${s?.m ? `<div class="mean"><span class="muted small">这句里：</span>${esc(s.m)}</div>` : ""}
      <div class="mean">${esc(e.mean || "（还没有释义）").replace(/\n/g, "<br>")}</div>
      ${s ? `<div class="muted">${esc(s.zh)}</div>` : ""}
      <div class="all-sents"></div>
      <p class="muted small">${g === 1 ? (sess.tries[x.w] < MAX_TRIES ? "过一会儿再出一次。" : "这一轮先到这里，10 分钟后会进待复习。") : `下次复习：${p.iv} 天后`}</p>
      <div class="row"><button class="ghost small" id="too-easy">太简单，以后不背</button><button class="ghost small" id="to-vb">加入单词本</button></div>
    </div>
    <button id="next" class="big">下一个</button>`;
  renderSentList(x.w, s?.en, my);
  $("#say-w").onclick = () => say(x.w);
  $("#too-easy").onclick = () => {
    markKnown(x.w); sess.q = sess.q.filter(y => y.w !== x.w); sess.res[x.w] = "known"; saveSess(sess.book, sess);
    toast("已标为掌握（单词本里可以撤销）", 3000); showCard();
  };
  $("#to-vb").onclick = () => addToVocabBook(x.w);
  $("#next").onclick = () => showCard();
  $("#reveal").scrollIntoView({ behavior: "smooth", block: "start" });
}
// 例句列表：换句后用同一个函数重画，按钮都在；回调只更新同一个词、同一张卡
function renderSentList(w, curEn, my) {
  const box = $(".all-sents"); if (!box || my !== cardGen) return;
  const ss = validSentences(w);
  box.innerHTML = ss.map(s => `<div class="s ${s.en === curEn ? "cur" : ""}"><div>${boldTarget(s.en, w)} <button class="icon-btn mini say1">🔊</button></div><div class="muted">${esc(s.zh)}${s.m ? ` <span class="tag">${esc(s.m)}</span>` : ""}</div>
    ${glossHTML(s)}<button class="ghost small swap">不自然，换一句</button></div>`).join("") || `<p class="muted">没有合格的例句</p>`;
  $$(".s", box).forEach((el, i) => {
    const s = ss[i];
    $(".say1", el).onclick = () => say(s.en);
    $(".swap", el).onclick = async ev => {
      const b = ev.currentTarget; b.disabled = true; b.textContent = "正在换…";
      try { await replaceSentence(w, s.en); if (my === cardGen) toast("已换成新句子"); }
      catch (err) { if (!err.cancelled && my === cardGen) toast(err.message, 4000); }
      renderSentList(w, curEn, my);
    };
  });
}
function finishSession() {
  const s = sess; sess = null; saveSess(s.book, null); document.body.classList.remove("studying");
  const words = s.words; const first = s.first; const res = s.res;
  const objN = words.filter(w => first[w]?.obj).length, objOk = words.filter(w => first[w]?.obj && first[w].g === 3).length;
  const selfN = words.filter(w => first[w] && !first[w].obj).length;
  const cnt = v => words.filter(w => res[w] === v).length;
  const selfCnt = g => words.filter(w => first[w] && !first[w].obj && first[w].g === g).length;
  V().innerHTML = `<div class="done-big">🎉</div><div class="card"><h3 class="center">这一轮完成了（${words.length} 个词）</h3>
      <div class="kv"><span>四选一第一次就答对</span><b>${objN ? `${objOk} / ${objN}` : "—"}</b></div>
      <div class="kv"><span>自评第一次：认识 / 模糊 / 不认识</span><b>${selfN ? `${selfCnt(3)} / ${selfCnt(2)} / ${selfCnt(1)}` : "—"}</b></div>
      <div class="kv"><span>最后记住了</span><b>${cnt("ok")}</b></div>
      <div class="kv"><span>还没记住（进待复习）</span><b>${cnt("weak")}</b></div>
      <div class="kv"><span>跳过</span><b>${cnt("skip")}</b></div>
      <div class="kv"><span>标为已掌握</span><b>${cnt("known")}</b></div>
      <p class="muted small">「第一次就答对」只算四选一（客观题）；「认识/模糊/不认识」是自己判断的，分开统计。</p></div>
    <div class="row"><button id="more" class="secondary">再背 5 个新词</button><button id="home">回首页</button></div>`;
  $("#more").onclick = () => { const ns = newSess(conf().book, 5); if (!ns.q.length) return toast("这本已经没有新词了"); sess = ns; saveSess(ns.book, ns); route(); };
  $("#home").onclick = () => { location.hash = "#/"; };
}

// ---------- 设置 ----------
async function settingsView(g) {
  setBar("设置"); setTab("settings");
  const p = PROVIDERS[settings.provider] ? settings.provider : "openai"; const P = PROVIDERS[p];
  const A = aiConf(p); const c = conf(); const u = usage();
  const offline = typeof caches !== "undefined" ? await caches.open("wordgo-data-v1").then(cc => cc.match(new URL("data/en.json", location.href).href, { ignoreSearch: true })).catch(() => null) : null;
  if (g != null && g !== view.gen) return;
  V().innerHTML = `
  ${locked ? `<div class="card warn-card">这台设备上的学习记录属于一个已退出的账号，登录后才显示。</div>` : ""}
  <div class="section-title">背单词</div>
  <div class="card">
    <div class="kv"><span>每天新词</span><input type="range" id="daily" min="5" max="50" step="5" value="${c.daily}"><b id="daily-v">${c.daily}</b></div>
    <label>出题方式（可多选，随机出；某个词出不了的题型会自动换）</label>
    ${Object.entries(QTYPES).map(([k, q]) => `<label class="chk"><input type="checkbox" data-q="${k}" ${c.qtypes?.[k] !== false ? "checked" : ""}> ${esc(q.name)}</label>`).join("")}
    <label>例句难度：除了要背的词，最多允许几个生词</label>
    <select id="maxextra">${[[0, "0 个（严格，默认）"], [1, "1 个（附释义）"], [2, "2 个（附释义）"]].map(([v, t]) => `<option value="${v}" ${c.maxExtra === v ? "selected" : ""}>${t}</option>`).join("")}</select>
    <p class="muted small">严格模式下 AI 有时凑不够 3 句，会少显示几句并说明原因，不会偷偷放宽。专有名词（人名、地名）也算生词。</p>
    <label class="chk"><input type="checkbox" id="skipinf" ${c.skipInferred ? "checked" : ""}> 跳过「推测已会」的词（测试里认识率 ≥80% 的词频段）</label>
    <div class="kv"><span>朗读速度</span><input type="range" id="rate" min="0.5" max="1.3" step="0.1" value="${settings.rate}"><b id="rate-v">${settings.rate}</b></div>
    <label class="chk"><input type="checkbox" id="autosay" ${settings.autoSay ? "checked" : ""}> 出例句时自动朗读</label>
    <button id="retest" class="ghost small" style="margin-top:8px">重新测词汇量</button>
  </div>
  <div class="section-title">AI（生成例句）</div>
  <div class="card">
    <label>Key 的来源</label><select id="keymode">${[["inherit", "先用单词go 里填的，没有就沿用书读 / 刷题 App 的"], ["own", "只用单词go 里填的"], ["off", "不用 AI（只看单词）"]].map(([v, t]) => `<option value="${v}" ${settings.keyMode === v ? "selected" : ""}>${t}</option>`).join("")}</select>
    ${settings.keyMode === "off" ? "" : `
    <label>用哪家</label><select id="prov">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === p ? "selected" : ""}>${v.name}</option>`).join("")}</select>
    ${p === "custom" ? `<label>接口地址（Base URL）</label><input id="base" value="${esc(settings.customBase)}" placeholder="https://…/v1">` : ""}
    <label>API Key</label><input id="key" type="password" value="${esc(settings.keys[p] || "")}" placeholder="${A.keyFrom && A.keyFrom !== "单词go" ? `（沿用${A.keyFrom}的 Key）` : esc(P.keyHint)}" autocomplete="off">
    <label>模型</label><input id="model" list="models" value="${esc(settings.models[p] || "")}" placeholder="${esc(A.model)}">
    <datalist id="models">${P.models.map(m => `<option value="${m}">`).join("")}</datalist>
    <p class="muted small" id="ai-now">现在实际使用：${esc(P.name)} · 模型 ${esc(A.model || "未设置")}（来自${esc(A.modelFrom || "")}）· Key ${A.key ? `来自${esc(A.keyFrom)}` : "没有"}</p>
    <div class="kv"><span>背单词时提前准备几个词</span><input type="range" id="prefetch" min="0" max="10" value="${settings.prefetch}"><b id="prefetch-v">${settings.prefetch}</b></div>
    <div class="kv"><span>每天最多请求</span><input type="range" id="cap" min="5" max="200" step="5" value="${settings.dailyCap}"><b id="cap-v">${settings.dailyCap}</b></div>
    <p class="muted small">今天已用：${u.req} 次请求，输入 ${u.inTok.toLocaleString()} / 输出 ${u.outTok.toLocaleString()} token${u.model ? `（${esc(u.model)}）` : ""}。只在「背单词」页面里才会请求，打开首页不会。服务商没有提供余额查询，这里不显示余额。</p>
    <div class="row" style="margin-top:10px"><button id="ai-save">保存</button><button id="ai-test" class="secondary">测试一下（用 1 次请求）</button></div>`}
    <p class="muted" id="ai-msg">Key 只存在这台设备的浏览器里，不会同步到云端。网页直接调用 AI，能用这台设备的人都能看到 Key。</p>
  </div>
  <div class="section-title">账号和云同步</div>
  <div class="card">${!sb ? `<p class="muted">云同步没有配置（或连不上）。</p>` : sbUser ? `<p>已登录：${esc(sbUser.email)}</p><div class="row"><button id="sync" class="secondary">立即同步</button><button id="logout" class="ghost">退出登录</button></div>` :
    `<p class="muted">用刷题 App 的同一个账号登录，单词本和进度在几个 App 里共用。</p><label>邮箱</label><input id="em" type="email" autocomplete="username"><label>密码</label><input id="pw" type="password" autocomplete="current-password"><button id="login" style="width:100%;margin-top:10px">登录</button>`}</div>
  <p class="muted center">单词go ${VERSION} · 词库${offline ? "已可离线使用" : "还没下载完（打开首页会下载）"} · 词库：ECDICT（MIT）<br><a href="../">刷题 App</a> · <a href="../reader/">书读</a> · <a href="../learn/">知万物</a></p>`;
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el[ev] = fn; };
  on("#daily", "oninput", e => { $("#daily-v").textContent = e.target.value; });
  on("#daily", "onchange", e => setConf({ daily: +e.target.value }));
  $$("input[data-q]").forEach(i => i.onchange = () => {
    const q = {}; $$("input[data-q]").forEach(j => { q[j.dataset.q] = j.checked; });
    if (!Object.values(q).some(Boolean)) { toast("至少留一种"); i.checked = true; return; }
    setConf({ qtypes: q });
  });
  on("#maxextra", "onchange", e => setConf({ maxExtra: +e.target.value }));
  on("#skipinf", "onchange", e => setConf({ skipInferred: e.target.checked }));
  on("#rate", "oninput", e => { settings.rate = +e.target.value; $("#rate-v").textContent = settings.rate; saveSettings(); });
  on("#autosay", "onchange", e => { settings.autoSay = e.target.checked; saveSettings(); });
  on("#retest", "onclick", () => { location.hash = "#/test"; });
  on("#keymode", "onchange", e => { settings.keyMode = e.target.value; saveSettings(); gen.err = ""; gen.noKey = false; settingsView(); });
  on("#prov", "onchange", e => { settings.provider = e.target.value; saveSettings(); settingsView(); });
  on("#prefetch", "oninput", e => { settings.prefetch = +e.target.value; $("#prefetch-v").textContent = settings.prefetch; saveSettings(); });
  on("#cap", "oninput", e => { settings.dailyCap = +e.target.value; $("#cap-v").textContent = settings.dailyCap; saveSettings(); });
  const save = () => {
    const k = $("#key")?.value.trim(); if (k) settings.keys[p] = k; else delete settings.keys[p];
    const m = $("#model")?.value.trim(); if (m) settings.models[p] = m; else delete settings.models[p];
    if ($("#base")) settings.customBase = $("#base").value.trim();
    saveSettings(); gen.err = ""; gen.noKey = false; gen.failed.clear();
  };
  on("#ai-save", "onclick", () => { save(); toast("已保存"); settingsView(); });
  on("#ai-test", "onclick", async () => {
    save(); const msg = $("#ai-msg"); msg.textContent = "测试中…";
    try { await loadDict(); const got = await aiSentences([{ w: "decide" }], 1); const s = got.get("decide")?.[0]; msg.textContent = s ? `可以用 ✓ ${s.en}` : "能连上，但返回的内容格式不对"; }
    catch (e) { msg.textContent = "失败：" + e.message; }
  });
  $("#sync")?.addEventListener("click", () => syncNow(true));
  $("#logout")?.addEventListener("click", async () => {
    // 退出前先尽量上传；没传完的记录由共享模块按账号保管，不删除
    toast("正在上传还没同步的记录…", 3000);
    try { await syncNow(); } catch {}
    bumpEpoch();
    sbUser = null; // 先清掉，登录状态回调看到「没变化」就不会重复处理
    try { await sb.auth.signOut(); } catch (e) { console.error(e); }
    const kept = await wipeLocal(idb);
    curOwner = null; locked = false; await reloadItems(); setDot("");
    toast(kept ? `已退出。还有 ${kept} 条没上传的记录已在这台设备上保管，下次登录这个账号会自动上传。` : "已退出", 5000);
    settingsView();
  });
  $("#login")?.addEventListener("click", async () => {
    const { data, error } = await sb.auth.signInWithPassword({ email: $("#em").value.trim(), password: $("#pw").value });
    if (error) return toast("登录失败：" + error.message, 4000);
    if (sbUser?.id !== data.session.user.id || curOwner !== data.session.user.id || locked) { sbUser = data.session.user; authP = onAuthChanged(); }
    await authP;
    toast("登录成功，正在同步…"); await syncNow(); if (view.name === "settings") settingsView();
  });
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
    if (locked && view.name !== "settings") { lockedView(); return; }
    switch (view.name) {
      case "test": await testView(g); break;
      case "books": await booksView(g); break;
      case "book": await bookView(g, decodeURIComponent(arg || "")); break;
      case "learn": await learnView(g); break;
      case "settings": await settingsView(g); break;
      default: view.name = "home"; await homeView(g);
    }
  } catch (e) {
    console.error(e);
    if (g === view.gen) V().innerHTML = `<div class="card empty">出错了：${esc(e.message)}<br><button onclick="location.reload()" style="margin-top:12px">重新加载</button></div>`;
  }
}

(async function boot() {
  window.addEventListener("hashchange", route);
  route(); // 先只显示「正在加载」
  try { idb = await openDB(); } catch (e) { console.error(e); toast("本地数据库打不开：" + e.message, 5000); }
  await initSupabase();
  // 先确认这台设备上的数据属于谁，再读进内存、显示出来
  if (idb) await reloadOwner();
  booted = true;
  window.addEventListener("online", () => syncNow());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(); });
  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => {};
  route();
  if (sbUser && !locked) syncNow();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
})();

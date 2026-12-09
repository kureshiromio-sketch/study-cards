// 单词go：先测词汇量 → 选单词本 → 看例句背单词（例句只用你已掌握的词）
// 和刷题 App、书读、知万物共用同一个网站、同一个 Supabase 账号、同一张 items 表、同一个本地数据库（IndexedDB "study-cards"）。
// 新增的数据种类（items.kind，其他 App 也可以直接读写）：
//   wgt     词汇量测试结果  id wgt_<语言>        { est, bands:[{a,b,p}], yes:[词], no:[词], fake:{y,n}, at, hist:[{at,est}] }
//   wgw     单词学习进度    id wgw_<语言>_<词>   { n, iv, ef, due, lap, first, last, known? }（iv 天数；known=手动标为已掌握）
//   wgs     例句            id wgs_<语言>_<词>   { s:[{ en, zh, x:[[生词, 释义]] }], at }
//   wgc     自建单词本      id wgc_<id>          { name, lang, words:[词], at }
//   wgconf  单词go 设置     id wgconf            { book, daily, qtypes:{choice,rate}, lang }
// 另外：刷题 App 的「单词本」（deck vocabulary-book，card id vocab_<词> {q:词, a:释义}）在这里也能当单词本背，也能往里加词。
// 版本号：上线一次最后一位数字加一（1.01 → 1.02），同一次上线前的测试版改字母（a → b）
import { broadcast, onBroadcast, idbGetMany, withSyncLock, ensureOwner, wipeLocal } from "../shared/db-guard.js";
const VERSION = "1.01a";
const SUPABASE_ESM = "../vendor/supabase.js";
const LANG = "en"; // 第一版只做英语；数据和代码都按语言分开，以后加日语、韩语

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms); }
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = a => a[Math.floor(Math.random() * a.length)];
const DAY = 86400000;
const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

// ---------- 设置（每台设备各自保存：AI Key、朗读）----------
const SET_KEY = "wg_settings";
const readLS = k => { try { return JSON.parse(localStorage.getItem(k) || "{}"); } catch { return {}; } };
const scSettings = readLS("sc_settings"), sdSettings = readLS("sd_settings");
const PROVIDERS = {
  openai: { name: "OpenAI（ChatGPT）", base: "https://api.openai.com/v1", keyHint: "sk-…", models: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"] },
  claude: { name: "Claude（Anthropic）", keyHint: "sk-ant-…", models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] },
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com/v1", keyHint: "sk-…", models: ["deepseek-chat"] },
  qwen: { name: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", keyHint: "sk-…", models: ["qwen-plus", "qwen-turbo", "qwen-max"] },
  custom: { name: "其他（OpenAI 兼容接口）", keyHint: "API Key", models: [] },
};
const settings = Object.assign({ provider: "openai", keys: {}, models: {}, customBase: "", rate: 0.9, autoSay: false }, readLS(SET_KEY));
if (!localStorage.getItem(SET_KEY)) {
  const has = ["openai", ...Object.keys(PROVIDERS)].find(p => (sdSettings.keys || {})[p] || (scSettings.keys || {})[p]);
  if (has) settings.provider = has;
}
const saveSettings = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(settings)); } catch {} };
// Key：单词go 里填的优先，没填就借用书读、刷题 App 里同一家的 Key
const aiKey = (p = settings.provider) => settings.keys[p] || (sdSettings.keys || {})[p] || (scSettings.keys || {})[p] || "";
const aiModel = (p = settings.provider) => settings.models[p] || PROVIDERS[p].models[0] || (scSettings.models || {})[p] || "";
const aiBase = (p = settings.provider) => (p === "custom" ? settings.customBase || sdSettings.customBase || scSettings.customBase || "" : PROVIDERS[p].base || "").replace(/\/+$/, "");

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
function idbPutMany(list) {
  if (!list.length || !idb) return Promise.resolve();
  return new Promise((res, rej) => {
    const tx = idb.transaction("items", "readwrite"); const st = tx.objectStore("items");
    for (const it of list) st.put(it);
    tx.oncomplete = () => { broadcast({ type: "items", ids: list.map(it => it.id) }); res(); }; tx.onerror = () => rej(tx.error);
  });
}
const idbAll = () => new Promise((res, rej) => { const r = idb.transaction("items").objectStore("items").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function meta(key, val) {
  return new Promise((res, rej) => {
    const tx = idb.transaction("meta", val === undefined ? "readonly" : "readwrite"); const st = tx.objectStore("meta");
    const r = val === undefined ? st.get(key) : st.put(val, key);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
const live = it => it && !it.deleted;
function all(kind) { const out = []; for (const it of items.values()) if (it.kind === kind && live(it)) out.push(it); return out; }
function get(id) { const it = items.get(id); return live(it) ? it : null; }
function put(kind, id, data, delay) {
  const it = { id, kind, data, updated_at: Date.now(), deleted: false, dirty: true };
  items.set(id, it); idbPutMany([it]); scheduleSync(delay); dirtyCaches(kind); return it;
}
function remove(ids) {
  const now = Date.now(); const its = [];
  for (const id of ids) { const old = items.get(id); if (!old || old.deleted) continue; const it = { ...old, data: {}, deleted: true, updated_at: now, dirty: true }; items.set(id, it); its.push(it); dirtyCaches(it.kind); }
  idbPutMany(its); scheduleSync();
}

// 其他页面（刷题 App、书读、知万物或另一个标签）写了数据库 → 读进内存
onBroadcast(async msg => {
  if (!idb) return;
  if (msg.type === "wipe") { items.clear(); knownCache = null; sess = null; route(); return; }
  if (msg.type !== "items") return;
  for (const it of await idbGetMany(idb, msg.ids)) { const cur = items.get(it.id); if (!cur || it.updated_at >= cur.updated_at) { items.set(it.id, it); dirtyCaches(it.kind); } }
});

// ---------- 云同步（和刷题 App 相同的 items 表、同一个账号）----------
const sbUrl = () => scSettings.supabaseUrl || window.APP_CONFIG?.SUPABASE_URL || "";
const sbKey = () => scSettings.supabaseKey || window.APP_CONFIG?.SUPABASE_ANON_KEY || "";
let sb = null, sbUser = null, syncing = false, syncTimer = null;
const setDot = s => { $("#sync-dot").className = s || ""; };
async function initSupabase() {
  if (!sbUrl() || !sbKey()) return;
  try {
    const { createClient } = await import(SUPABASE_ESM);
    sb = createClient(sbUrl(), sbKey(), { auth: { persistSession: true, autoRefreshToken: true } });
    const { data } = await sb.auth.getSession();
    sbUser = data.session?.user || null;
    sb.auth.onAuthStateChange((e, session) => { sbUser = session?.user || null; });
  } catch (e) { console.error(e); sb = null; setDot("err"); }
}
function scheduleSync(delay = 4000) { if (!sb || !sbUser) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), delay); }
async function reloadItems() { items.clear(); for (const it of await idbAll()) items.set(it.id, it); knownCache = null; }
// 登录的账号和本机数据的归属不一致 → 清空本机数据后重新从云端拉
async function checkOwner() { if (sbUser && await ensureOwner(idb, sbUser.id)) { await reloadItems(); sess = null; toast("已切换账号，本机数据已换成这个账号的", 3500); } }
async function syncNow(manual = false) {
  if (!sb || !sbUser) { if (manual) toast("请先登录"); return false; }
  if (syncing) { scheduleSync(); return false; }
  const r = await withSyncLock(() => doSync(manual));
  if (r === false && manual && !syncing) toast("另一个页面正在同步，稍后再试");
  return r;
}
async function doSync(manual) {
  syncing = true; setDot("busy");
  let changed = false;
  try {
    const metaKey = "lastPull_" + sbUser.id;
    let since = (await meta(metaKey)) || "1970-01-01T00:00:00Z";
    for (;;) {
      const { data, error } = await sb.from("items").select("id,kind,data,updated_at,deleted,server_ts").gt("server_ts", since).order("server_ts").limit(1000);
      if (error) throw error;
      const toSave = [];
      for (const r of data) {
        const cur = items.get(r.id); const ru = Number(r.updated_at);
        if (!cur || !cur.dirty || ru >= cur.updated_at) {
          const it = { id: r.id, kind: r.kind, data: r.data, updated_at: ru, deleted: r.deleted, dirty: false };
          items.set(r.id, it); toSave.push(it); dirtyCaches(r.kind);
          if (/^wg/.test(r.kind) || r.kind === "card" || r.kind === "deck") changed = true;
        }
        since = r.server_ts;
      }
      await idbPutMany(toSave);
      if (data.length < 1000) break;
    }
    await meta(metaKey, since);
    const dirty = [...items.values()].filter(it => it.dirty);
    for (let i = 0; i < dirty.length; i += 200) {
      const chunk = dirty.slice(i, i + 200);
      const rows = chunk.map(it => ({ user_id: sbUser.id, id: it.id, kind: it.kind, data: it.data, updated_at: it.updated_at, deleted: it.deleted }));
      const { error } = await sb.from("items").upsert(rows, { onConflict: "user_id,id" });
      if (error) throw error;
      const saved = [];
      for (const it of chunk) { const cur = items.get(it.id); if (cur && cur.updated_at === it.updated_at) { cur.dirty = false; saved.push(cur); } }
      await idbPutMany(saved);
    }
    setDot("ok"); if (manual) toast("同步完成");
    if (changed && ["home", "books", "book"].includes(view.name)) route();
  } catch (e) { console.error(e); setDot("err"); if (manual) toast("同步失败：" + (e.message || e)); }
  finally { syncing = false; }
  return changed;
}

// ---------- 设置（跟账号走、会同步的部分）----------
const conf = () => Object.assign({ book: "tag:cet4", daily: 10, qtypes: { choice: true, rate: true } }, get("wgconf")?.data || {});
const setConf = patch => put("wgconf", "wgconf", { ...conf(), ...patch });

// ---------- 词库 ----------
// data/en.json 来自 ECDICT（MIT）：每行 [词, 音标, 中文释义, 考试标签位, 词频排名, 词性, 变形]
const TAGS = [["zk", "中考"], ["gk", "高考"], ["cet4", "四级"], ["cet6", "六级"], ["ky", "考研"], ["toefl", "托福"], ["ielts", "雅思"], ["gre", "GRE"]];
const IRREG = { am: "be", are: "be", is: "be", was: "be", were: "be", been: "be", being: "be", "'m": "be", has: "have", had: "have", does: "do", did: "do", done: "do",
  me: "i", my: "i", mine: "i", us: "we", our: "we", ours: "we", him: "he", his: "he", her: "she", hers: "she", them: "they", their: "they", theirs: "they", its: "it",
  an: "a", children: "child", men: "man", women: "woman", people: "person", feet: "foot", teeth: "tooth", mice: "mouse", better: "good", best: "good", worse: "bad", worst: "bad" };
const dict = { ready: false, byWord: new Map(), list: [], forms: new Map(), fakes: [] };
let dictPromise = null;
function loadDict() {
  return dictPromise ||= (async () => {
    const [d, f] = await Promise.all([fetch("data/en.json").then(r => { if (!r.ok) throw new Error("词库下载失败"); return r.json(); }), fetch("data/en-fake.json").then(r => r.json())]);
    for (const [w, ph, mean, tags, rank, pos, forms] of d.rows) {
      const e = { w, ph, mean, tags, rank, pos, forms: forms ? forms.split(" ") : [] };
      dict.byWord.set(w, e); dict.list.push(e);
      for (const f of e.forms) { if (!dict.forms.has(f)) dict.forms.set(f, []); dict.forms.get(f).push(w); }
    }
    for (const [f, w] of Object.entries(IRREG)) { if (!dict.forms.has(f)) dict.forms.set(f, []); dict.forms.get(f).push(w); }
    dict.fakes = f; dict.ready = true;
  })().catch(e => { dictPromise = null; throw e; });
}
const entry = w => dict.byWord.get(w);
const shortMean = e => (e?.mean || "").split("\n")[0];
// 一个词形可能来自哪些原形
function lemmas(tok) {
  const t = tok.toLowerCase().replace(/’/g, "'");
  const out = new Set([t]);
  for (const l of dict.forms.get(t) || []) out.add(l);
  const add = s => { if (s.length > 1 && dict.byWord.has(s)) out.add(s); };
  if (t.endsWith("ies")) add(t.slice(0, -3) + "y");
  if (t.endsWith("ied")) add(t.slice(0, -3) + "y");
  if (t.endsWith("es")) add(t.slice(0, -2));
  if (t.endsWith("s")) add(t.slice(0, -1));
  if (t.endsWith("ed")) { add(t.slice(0, -2)); add(t.slice(0, -1)); if (/(.)\1ed$/.test(t)) add(t.slice(0, -3)); }
  if (t.endsWith("ing")) { add(t.slice(0, -3)); add(t.slice(0, -3) + "e"); if (/(.)\1ing$/.test(t)) add(t.slice(0, -4)); }
  if (t.endsWith("ly")) add(t.slice(0, -2));
  if (t.endsWith("er")) { add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith("est")) { add(t.slice(0, -3)); add(t.slice(0, -2)); }
  return [...out];
}
// 英语句子切词：[{t: 原文, i: 位置, base: 去掉缩写后的词}]
function tokens(text) {
  const out = []; const re = /[A-Za-z]+(?:['’][A-Za-z]+)*/g; let m;
  while ((m = re.exec(text))) {
    let t = m[0], base = t;
    const low = t.toLowerCase().replace(/’/g, "'");
    if (/^(can't|cannot)$/.test(low)) base = "can"; else if (low === "won't") base = "will"; else if (low === "shan't") base = "shall";
    else if (low.endsWith("n't")) base = t.slice(0, -3);
    else base = t.replace(/['’](s|re|ve|ll|d|m)$/i, "");
    out.push({ t, i: m.index, base });
  }
  return out;
}

// ---------- 已掌握的词 ----------
// 来源：词汇量测试（按词频段估计 + 测过的词）+ 背单词进度（复习间隔 ≥7 天或手动标「太简单」）
const ALWAYS_KNOWN = 250; // 最常用的 250 个词（the, be, and…）一律当会
const KNOWN_P = 0.8;      // 测试里某个词频段认识率 ≥ 80% 就当整段都会
let knownCache = null;
function dirtyCaches(kind) { if (kind === "wgt" || kind === "wgw") knownCache = null; }
function knownInfo() {
  if (knownCache) return knownCache;
  const t = get("wgt_" + LANG)?.data;
  const yes = new Set(t?.yes || []), no = new Set(t?.no || []);
  const prog = new Map();
  for (const it of all("wgw")) if (it.id.startsWith(`wgw_${LANG}_`)) prog.set(it.id.slice(5 + LANG.length), it.data);
  return (knownCache = { t, yes, no, prog, bands: t?.bands || [] });
}
function bandP(rank) { for (const b of knownInfo().bands) if (rank >= b.a && rank <= b.b) return b.p; return 0; }
function isKnownWord(w) {
  const K = knownInfo(); const p = K.prog.get(w);
  if (p && (p.known || p.iv >= 7)) return true;
  if (p && p.lap && p.iv < 7) return false;
  if (K.no.has(w)) return false;
  if (K.yes.has(w)) return true;
  const e = entry(w); if (!e) return false;
  if (e.rank <= ALWAYS_KNOWN) return true;
  return bandP(e.rank) >= KNOWN_P;
}
// 背词时是否跳过（测试判断已经会了）
function skipAsKnown(w) { const K = knownInfo(); if (K.prog.has(w)) return false; return isKnownWord(w); }
const estimate = () => knownInfo().t?.est || 0;

// 检查例句：目标词在不在、其他词是不是都认识
function checkSentence(text, target) {
  const toks = tokens(text); let hit = false; const unknown = [];
  toks.forEach((k, idx) => {
    const ls = lemmas(k.base);
    if (ls.includes(target) || k.t.toLowerCase() === target) { hit = true; return; }
    if (target.includes("-") && text.toLowerCase().includes(target)) hit = true;
    const cap = /^[A-Z]/.test(k.t) && k.t !== "I";
    if (cap && idx > 0) return; // 句中大写：人名、地名
    if (ls.some(l => dict.byWord.has(l) && isKnownWord(l))) return;
    if (cap && !ls.some(l => dict.byWord.has(l))) return;
    if (/^[a-z]$/i.test(k.base)) return;
    const l = ls.find(l => dict.byWord.has(l)) || k.base.toLowerCase();
    if (!unknown.includes(l)) unknown.push(l);
  });
  if (target.includes("-") && text.toLowerCase().includes(target)) hit = true;
  return { hit, unknown };
}
function boldTarget(text, target) {
  let html = "", last = 0;
  for (const k of tokens(text)) {
    if (lemmas(k.base).includes(target) || k.t.toLowerCase() === target) { html += esc(text.slice(last, k.i)) + "<b>" + esc(k.t) + "</b>"; last = k.i + k.t.length; }
  }
  html += esc(text.slice(last));
  if (target.includes("-")) html = html.replace(new RegExp(target.replace(/-/g, "\\-"), "i"), m => `<b>${m}</b>`);
  return html;
}

// ---------- AI ----------
function extractJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  throw new Error("AI 返回的格式不对");
}
async function callAI(system, user, maxTokens = 2500) {
  const p = PROVIDERS[settings.provider] ? settings.provider : "openai";
  const key = aiKey(p);
  if (!key) { const e = new Error(`还没有填写 ${PROVIDERS[p].name} 的 API Key（设置 → AI）`); e.noKey = true; throw e; }
  const model = aiModel(p); if (!model) throw new Error("请在设置里填写模型名称");
  let res;
  try {
    if (p === "claude") {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
        body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
      });
    } else {
      const base = aiBase(p); if (!base) throw new Error("请在设置里填写接口地址（Base URL）");
      const tokenField = p === "openai" ? { max_completion_tokens: maxTokens * 4 } : { max_tokens: maxTokens };
      res = await fetch(base + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ model, ...tokenField, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      });
    }
  } catch (e) { if (e.message?.startsWith("请在")) throw e; throw new Error("连不上 AI 接口（网络问题，或这个服务不允许网页直接调用）"); }
  if (!res.ok) {
    let msg = ""; try { const j = await res.json(); msg = j.error?.message || j.message || JSON.stringify(j); } catch {}
    const e = new Error(`AI 出错 ${res.status}：${msg}`.trim()); e.status = res.status; throw e;
  }
  const j = await res.json();
  const text = p === "claude" ? (j.content || []).filter(b => b.type === "text").map(b => b.text).join("") : j.choices?.[0]?.message?.content || "";
  if (!text) throw new Error("AI 没有返回内容");
  return text;
}

// ---------- 例句：AI 写 → 逐词检查 → 不合格让 AI 重写 ----------
const SENT_SYS = "You write example sentences for an English vocabulary app. The learner's native language is Chinese. Reply with JSON only.";
const levelWords = () => { const e = estimate(); return e < 1500 ? 1000 : Math.round(e / 500) * 500; };
function sentPrompt(list, n, extra = "") {
  return `The learner knows about ${estimate() || 2000} English words — roughly only the ${levelWords()} most frequent words.
For each target word, write ${n} different example sentences:
- use the target word (any inflected form is fine) with the meaning given;
- 6 to 14 words, natural and everyday, concrete situations, each sentence in a different context;
- every other word must be a very common word the learner surely knows; avoid rare words, idioms, slang and names of people or places;
- give a natural Simplified Chinese translation of each sentence.
${extra}
Return {"items":[{"word":"...","s":[{"en":"...","zh":"..."}]}]}

Targets:
${list.map((x, i) => `${i + 1}. ${x.w} — ${shortMean(entry(x.w)) || x.mean || ""}${x.avoid?.length ? ` (do NOT use these words, they are too hard: ${x.avoid.join(", ")})` : ""}${x.old?.length ? ` (must differ from: ${x.old.map(s => `"${s}"`).join("; ")})` : ""}`).join("\n")}`;
}
async function aiSentences(list, n) {
  const j = extractJSON(await callAI(SENT_SYS, sentPrompt(list, n), 600 + 260 * n * list.length));
  const out = new Map();
  for (const it of j.items || []) {
    const w = String(it.word || "").toLowerCase().trim();
    const ss = (it.s || it.sentences || []).map(s => ({ en: String(s.en || "").trim(), zh: String(s.zh || "").trim() })).filter(s => s.en);
    out.set(w, ss);
  }
  return out;
}
function grade0(s, w) { const c = checkSentence(s.en, w); return { ...s, ok: c.hit, unknown: c.unknown }; }
const glossOf = l => [l, shortMean(entry(l)).replace(/^[a-z]+\.\s*/, "").split("，").slice(0, 2).join("，")];
const finalize = s => ({ en: s.en, zh: s.zh, ...(s.unknown.length ? { x: s.unknown.map(glossOf) } : {}) });
// 给一批词生成例句（每词留 4 句，至少 3 句）
async function genFor(words) {
  const want = 4;
  const pool = new Map(words.map(w => [w, []]));
  let todo = words.map(w => ({ w }));
  for (let round = 0; round < 2 && todo.length; round++) {
    const got = await aiSentences(todo, round ? 4 : 5);
    const next = [];
    for (const x of todo) {
      const have = pool.get(x.w);
      for (const s of (got.get(x.w) || []).map(s => grade0(s, x.w))) if (s.ok && !have.some(h => h.en.toLowerCase() === s.en.toLowerCase())) have.push(s);
      const strict = pool.get(x.w).filter(s => !s.unknown.length);
      if (strict.length < 3) next.push({ w: x.w, avoid: [...new Set(pool.get(x.w).flatMap(s => s.unknown))].slice(0, 12), old: strict.map(s => s.en) });
    }
    todo = next;
  }
  for (const w of words) {
    const all0 = pool.get(w);
    const strict = all0.filter(s => !s.unknown.length);
    const one = all0.filter(s => s.unknown.length === 1);
    const rest = all0.filter(s => s.unknown.length > 1).sort((a, b) => a.unknown.length - b.unknown.length);
    let s = strict.slice(0, want);
    if (s.length < 3) s = s.concat(one.slice(0, 3 - s.length)); // 放宽：除目标词外最多 1 个生词，附释义
    if (s.length < 3) s = s.concat(rest.slice(0, 3 - s.length)); // 实在不够才用生词多的
    if (s.length) put("wgs", `wgs_${LANG}_${w}`, { s: s.map(finalize), at: Date.now() }, 8000);
  }
}
// 换掉一句不自然的
async function replaceSentence(w, idx) {
  const cur = sentencesOf(w);
  const got = await aiSentences([{ w, old: cur.map(s => s.en) }], 3);
  const cands = (got.get(w) || []).map(s => grade0(s, w)).filter(s => s.ok && !cur.some(c => c.en === s.en)).sort((a, b) => a.unknown.length - b.unknown.length);
  if (!cands.length) throw new Error("AI 没写出合格的句子，再试一次");
  const ns = cur.slice(); ns[idx] = finalize(cands[0]);
  put("wgs", `wgs_${LANG}_${w}`, { s: ns, at: Date.now() });
  return ns;
}
const sentencesOf = w => get(`wgs_${LANG}_${w}`)?.data.s || [];

// 后台预先生成：接下来要背的词先准备好例句
const gen = { running: false, want: [], err: "", noKey: false, busy: new Set(), waiters: [] };
function wantSentences(words) {
  for (const w of words) if (!sentencesOf(w).length && !gen.want.includes(w)) gen.want.push(w);
  genLoop();
}
async function genLoop() {
  if (gen.running) return; gen.running = true;
  try {
    while (gen.want.length) {
      const batch = gen.want.filter(w => !sentencesOf(w).length).slice(0, 5);
      gen.want = gen.want.filter(w => !batch.includes(w) && !sentencesOf(w).length);
      if (!batch.length) break;
      batch.forEach(w => gen.busy.add(w)); paintGen();
      try { await genFor(batch); gen.err = ""; gen.noKey = false; }
      catch (e) { console.error(e); gen.err = e.message; gen.noKey = !!e.noKey; gen.want = []; }
      finally { batch.forEach(w => gen.busy.delete(w)); }
      gen.waiters.splice(0).forEach(f => f()); paintGen();
    }
  } finally { gen.running = false; gen.waiters.splice(0).forEach(f => f()); paintGen(); }
}
const waitGen = () => new Promise(r => gen.waiters.push(r));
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
function bookWords(id) {
  const b = bookById(id);
  if (b.bit) {
    if (!wordsCache.has(id)) wordsCache.set(id, dict.list.filter(e => e.tags & b.bit).map(e => e.w));
    return wordsCache.get(id);
  }
  const raw = b.id === "my" ? all("card").filter(c => c.data.deckId === VOCAB_DECK_ID).map(c => String(c.data.q || "")) : get(b.id)?.data.words || [];
  const seen = new Set(), out = [];
  for (const r of raw) { const w = toLemma(r); if (w && !seen.has(w)) { seen.add(w); out.push(w); } }
  return out.sort((a, b2) => entry(a).rank - entry(b2).rank);
}
function toLemma(raw) {
  const t = String(raw).trim().toLowerCase().replace(/’/g, "'");
  if (!/^[a-z]+(-[a-z]+)?$/.test(t)) return null;
  if (dict.byWord.has(t)) return t;
  return lemmas(t).find(l => dict.byWord.has(l)) || null;
}
function bookStats(id) {
  const K = knownInfo(); const ws = bookWords(id); let learning = 0, mastered = 0, skip = 0;
  for (const w of ws) { const p = K.prog.get(w); if (p) { if (p.known || p.iv >= 21) mastered++; else learning++; } else if (skipAsKnown(w)) skip++; }
  return { total: ws.length, learning, mastered, skip, left: ws.length - learning - mastered - skip };
}
function addToVocabBook(w) {
  const id = "vocab_" + encodeURIComponent(w);
  if (get(id)) return toast("已在单词本");
  if (!get(VOCAB_DECK_ID)) put("deck", VOCAB_DECK_ID, { name: "单词本", subject: "词汇", newPerDay: 20, sessionSize: 20 });
  put("card", id, { type: "flash", q: w, a: shortMean(entry(w)), deckId: VOCAB_DECK_ID, order: Date.now() });
  toast("已加入单词本（刷题 App 里也能看到）");
}

// ---------- 间隔复习 ----------
const progOf = w => get(`wgw_${LANG}_${w}`)?.data;
function gradeWord(w, g) { // g: 1 不会/答错  2 模糊  3 认识/答对
  const now = Date.now();
  const p = Object.assign({ n: 0, iv: 0, ef: 2.5, lap: 0, first: now }, progOf(w) || {});
  if (g === 1) { if (p.n) p.lap++; p.n = 0; p.iv = 0; p.ef = Math.max(1.3, p.ef - 0.2); p.due = now + 10 * 60000; }
  else {
    if (g === 2) { p.iv = p.n ? Math.max(1, Math.round(p.iv * 1.2)) : 1; p.ef = Math.max(1.3, p.ef - 0.15); }
    else p.iv = p.n === 0 ? 1 : p.n === 1 ? 3 : Math.round(p.iv * p.ef);
    p.n++; p.due = now + p.iv * DAY - 2 * 3600000;
  }
  p.last = now;
  put("wgw", `wgw_${LANG}_${w}`, p);
  return p;
}
function markKnown(w) { const p = Object.assign({ n: 0, iv: 0, ef: 2.5, lap: 0, first: Date.now() }, progOf(w) || {}); p.known = true; p.iv = Math.max(p.iv, 60); p.due = Date.now() + 180 * DAY; put("wgw", `wgw_${LANG}_${w}`, p); }
function todayCounts() {
  const today = dayKey(); let fresh = 0, due = 0; const now = Date.now();
  for (const [, p] of knownInfo().prog) { if (dayKey(p.first) === today) fresh++; if (!p.known && p.due <= now + 3600000) due++; }
  return { fresh, due };
}

// ---------- 题型（可插拔：以后在这里加新题型）----------
const QTYPES = {
  choice: {
    name: "释义四选一",
    render(ctx) {
      const e = entry(ctx.w); const b = bookWords(conf().book);
      const right = shortMean(e);
      const pool = shuffle(b.filter(w => w !== ctx.w && entry(w).pos === e.pos).slice(0, 4000)).slice(0, 30);
      if (pool.length < 10) pool.push(...shuffle(dict.list.filter(x => x.pos === e.pos && Math.abs(x.rank - e.rank) < 3000).map(x => x.w)).slice(0, 30));
      const opts = [right];
      for (const w of pool) { const m = shortMean(entry(w)); if (m && !opts.some(o => o === m || o.split("，")[0] === m.split("，")[0])) opts.push(m); if (opts.length === 4) break; }
      shuffle(opts);
      ctx.el.innerHTML = `<div class="ask">加粗的词是什么意思？</div><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}"><span class="n">${"ABCD"[i]}</span><span>${esc(o)}</span></button>`).join("")}</div>`;
      ctx.el.onclick = ev => {
        const btn = ev.target.closest(".opt"); if (!btn || ctx.el.dataset.done) return; ctx.el.dataset.done = 1;
        const ok = opts[+btn.dataset.i] === right;
        $$(".opt", ctx.el).forEach(b2 => { b2.disabled = true; if (opts[+b2.dataset.i] === right) b2.classList.add("right"); });
        if (!ok) btn.classList.add("wrong");
        ctx.done(ok ? 3 : 1, ok ? "答对了" : "答错了");
      };
    },
  },
  rate: {
    name: "认识 / 模糊 / 不认识",
    render(ctx) {
      ctx.el.innerHTML = `<div class="ask">你认识加粗的词吗？</div><div class="rate3"><button data-g="3" class="ok">认识</button><button data-g="2" class="secondary">模糊</button><button data-g="1" class="danger">不认识</button></div>`;
      ctx.el.onclick = ev => {
        const btn = ev.target.closest("button[data-g]"); if (!btn || ctx.el.dataset.done) return; ctx.el.dataset.done = 1;
        $$("button", ctx.el).forEach(b2 => { b2.disabled = b2 !== btn; });
        ctx.done(+btn.dataset.g, "");
      };
    },
  },
};
function pickQType(isNew) {
  const on = Object.keys(QTYPES).filter(k => conf().qtypes?.[k] !== false);
  if (!on.length) return "choice";
  return pick(on);
}

// ---------- 朗读 ----------
let curU = null;
function say(text) {
  if (!("speechSynthesis" in window)) return toast("这个浏览器不支持朗读");
  try { speechSynthesis.cancel(); } catch {}
  const u = new SpeechSynthesisUtterance(text); u.lang = "en-US"; u.rate = settings.rate || 0.9;
  const vs = speechSynthesis.getVoices(); const v = vs.find(v => v.lang === "en-US" && v.localService) || vs.find(v => v.lang?.startsWith("en"));
  if (v) u.voice = v;
  curU = u; speechSynthesis.speak(u);
}

// ---------- 页面 ----------
const view = { name: "", id: null };
function setBar(title, back) {
  $("#title").textContent = title;
  const b = $("#back"); b.style.visibility = back ? "visible" : "hidden"; b.onclick = back ? () => { location.hash = back; } : null;
}
function setTab(t) { $$("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
const V = () => $("#view");
function loading(msg = "正在加载词库…") { V().innerHTML = `<div class="empty"><div class="spinner"></div><p>${esc(msg)}</p></div>`; }

// 首页
function homeView() {
  setBar("单词go"); setTab("home");
  const t = knownInfo().t;
  if (!t) {
    V().innerHTML = `<div class="card hero"><h2>先测一下词汇量</h2><p class="muted">大约 3～5 分钟。看到单词，认识就点「认识」，不认识就点「不认识」，不要猜。中间会抽查词义，也会混进几个假词。</p>
      <p class="muted">测出来的结果用来：跳过你已经会的词；保证例句里除了要背的词，其他词你都认识。</p>
      <button id="go-test" class="big">开始测试</button></div>`;
    $("#go-test").onclick = () => { location.hash = "#/test"; };
    return;
  }
  const c = conf(); const b = bookById(c.book); const st = bookStats(b.id); const tc = todayCounts();
  const newLeft = Math.max(0, c.daily - tc.fresh);
  V().innerHTML = `
    <div class="card"><div class="est"><span>词汇量</span><b>${t.est.toLocaleString()}</b><a href="#/test" class="muted small-link">重新测</a></div></div>
    <div class="card">
      <div class="muted">当前单词本</div>
      <h3 class="book-name">${esc(b.name)} <a href="#/books" class="small-link">换一本</a></h3>
      <div class="progress"><div style="width:${st.total ? ((st.mastered + st.skip) / st.total * 100).toFixed(1) : 0}%"></div><div class="lrn" style="width:${st.total ? (st.learning / st.total * 100).toFixed(1) : 0}%"></div></div>
      <div class="stats"><span>共 <b>${st.total}</b></span><span>学习中 <b>${st.learning}</b></span><span>已掌握 <b>${st.mastered}</b></span><span>测试判定已会 <b>${st.skip}</b></span></div>
    </div>
    <div class="card">
      <div class="stats big-stats"><span class="due">待复习 <b>${tc.due}</b></span><span>今日新词 <b>${tc.fresh}</b> / ${c.daily}</span></div>
      <button id="go-learn" class="big" ${!tc.due && !newLeft && !st.left ? "disabled" : ""}>${tc.due || newLeft ? "开始背单词" : "今天的任务完成了，再背 5 个"}</button>
      <p class="muted" id="gen-state"></p>
    </div>`;
  $("#go-learn").onclick = () => { location.hash = "#/learn"; };
  paintGen();
  // 提前准备前几个新词的例句
  const q = buildQueue(); wantSentences(q.slice(0, 8).map(x => x.w));
}

// ---------- 词汇量测试 ----------
const BANDS = [[1, 500], [501, 1000], [1001, 2000], [2001, 3000], [3001, 4000], [4001, 5000], [5001, 6000], [6001, 8000], [8001, 10000], [10001, 12000], [12001, 15000], [15001, 20000], [20001, 25000], [25001, 30000]];
const PER_BAND = 4, FAKE_N = 8, VERIFY_P = 0.35;
let test = null;
function testCandidates(bi, n, used) {
  const [a, b] = BANDS[bi];
  const pool = dict.list.filter(e => e.rank >= a && e.rank <= b && e.w.length > 2 && !["abbr", "int", "art"].includes(e.pos) && !used.has(e.w));
  return shuffle(pool).slice(0, n).map(e => ({ w: e.w, band: bi }));
}
function startTest() {
  const used = new Set();
  const fakes = shuffle(dict.fakes.slice()).slice(0, FAKE_N);
  test = { band: 0, queue: [], ans: [], used, fakes, fakePos: new Set(), stop: false, round2: false, verify: null, n: 0 };
  // 假词插在前 ~50 题里随机位置
  while (test.fakePos.size < FAKE_N) test.fakePos.add(2 + Math.floor(Math.random() * 48));
  nextBand();
}
function nextBand() {
  if (test.band >= BANDS.length || test.stop) return false;
  const c = testCandidates(test.band, PER_BAND, test.used); c.forEach(x => test.used.add(x.w)); test.queue.push(...c); test.band++;
  return true;
}
function bandScore(bi) {
  const a = test.ans.filter(x => x.band === bi); if (!a.length) return null;
  return a.filter(x => x.yes).length / a.length;
}
function nextTestItem() {
  if (test.fakePos.has(test.n) && test.fakes.length) { test.fakePos.delete(test.n); return { w: test.fakes.pop(), fake: true }; }
  if (!test.queue.length) {
    // 刚做完一个词频段：连续两段都不认识，就不用往下测了
    const last = test.band - 1;
    if (last >= 1 && bandScore(last) === 0 && bandScore(last - 1) === 0) test.stop = true;
    if (!nextBand()) {
      if (!test.round2) {
        test.round2 = true;
        // 第二轮：认识率在 25%～75% 之间的段（分界线附近）再多测几个
        const mid = BANDS.map((_, i) => i).filter(i => { const s = bandScore(i); return s != null && s >= 0.25 && s <= 0.75; }).slice(0, 3);
        for (const i of mid) { const c = testCandidates(i, PER_BAND, test.used); c.forEach(x => test.used.add(x.w)); test.queue.push(...c); }
      }
      if (!test.queue.length) return null;
    }
  }
  return test.queue.shift();
}
async function testView() {
  setBar("词汇量测试", "#/"); setTab("home"); document.body.classList.add("studying");
  loading(); await loadDict();
  if (!test) startTest();
  showTestItem(nextTestItem());
}
function testProgress() {
  const doneBands = Math.min(test.band, BANDS.length);
  const est = test.stop || test.round2 ? 0.9 : doneBands / BANDS.length * 0.85;
  return Math.min(98, Math.round(Math.max(est, test.n / 70) * 100));
}
function showTestItem(it) {
  if (!it) return finishTest();
  test.cur = it;
  V().innerHTML = `<div class="progress"><div style="width:${testProgress()}%"></div></div>
    <div class="card test-card"><div class="test-word">${esc(it.w)}</div><div id="test-ask"></div></div>
    <p class="muted center">只点真的认识的；不确定就点「不认识」。</p>`;
  const ask = $("#test-ask");
  ask.innerHTML = `<div class="rate2"><button data-y="1" class="ok">认识</button><button data-y="0" class="danger">不认识</button></div>`;
  ask.onclick = ev => {
    const b = ev.target.closest("button[data-y]"); if (!b) return;
    const yes = b.dataset.y === "1";
    if (yes && !it.fake && Math.random() < VERIFY_P) return verifyTest(it);
    record(it, yes);
  };
}
function verifyTest(it) {
  const e = entry(it.w); const right = shortMean(e);
  const opts = [right];
  for (const x of shuffle(dict.list.filter(x => x.pos === e.pos && Math.abs(x.rank - e.rank) < 4000 && x.w !== e.w).slice(0, 3000)).slice(0, 20)) {
    const m = shortMean(x); if (!opts.some(o => o.split("，")[0] === m.split("，")[0])) opts.push(m); if (opts.length === 4) break;
  }
  shuffle(opts); opts.push("不确定");
  $("#test-ask").innerHTML = `<div class="ask">抽查：它是什么意思？</div><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}">${esc(o)}</button>`).join("")}</div>`;
  $("#test-ask").onclick = ev => { const b = ev.target.closest(".opt"); if (!b) return; record(it, opts[+b.dataset.i] === right, true); };
}
function record(it, yes, verified) {
  test.n++;
  if (it.fake) test.ans.push({ w: it.w, fake: true, yes });
  else test.ans.push({ w: it.w, band: it.band, yes, verified });
  showTestItem(nextTestItem());
}
function finishTest() {
  const fk = test.ans.filter(a => a.fake); const fy = fk.filter(a => a.yes).length;
  const f = fk.length ? Math.min(0.5, fy / fk.length) : 0; // 假词点了「认识」的比例：用来扣掉乱点
  const bands = []; let est = 0, prev = 1;
  BANDS.forEach(([a, b], i) => {
    const s = bandScore(i);
    let p = s == null ? 0 : Math.max(0, (s - f) / (1 - f));
    p = Math.min(p, Math.max(prev, 0.15) + 0.25); // 高频段不认识、低频段反而全认识：多半是碰巧，压一下
    prev = p;
    bands.push({ a, b, p: +p.toFixed(2) });
    est += p * (b - a + 1);
  });
  est = Math.round(est / 10) * 10;
  const old = get("wgt_" + LANG)?.data;
  const data = {
    est, bands, at: Date.now(),
    yes: test.ans.filter(a => !a.fake && a.yes).map(a => a.w), no: test.ans.filter(a => !a.fake && !a.yes).map(a => a.w),
    fake: { y: fy, n: fk.length }, hist: [...(old?.hist || []), { at: Date.now(), est }].slice(-20),
  };
  put("wgt", "wgt_" + LANG, data);
  const t = test; test = null;
  V().innerHTML = `<div class="card hero center"><div class="muted">你的英语词汇量大约</div><div class="est-big">${est.toLocaleString()}</div>
      ${fy >= 2 ? `<p class="warn">有 ${fy} 个假词你点了「认识」，结果已经按比例扣掉了。下次只点真的认识的，会更准。</p>` : ""}
      <p class="muted">共答 ${t.n} 题。以后可以在首页「重新测」。</p></div>
    <div class="card"><div class="muted">各词频段的认识率</div>${bands.map(b => `<div class="band"><span>${b.a.toLocaleString()}–${b.b.toLocaleString()}</span><div class="bar"><div style="width:${b.p * 100}%"></div></div><b>${Math.round(b.p * 100)}%</b></div>`).join("")}</div>
    <button id="to-books" class="big">选择单词本</button>`;
  document.body.classList.remove("studying");
  $("#to-books").onclick = () => { location.hash = "#/books"; };
}

// ---------- 选单词本 ----------
async function booksView() {
  setBar("单词本", knownInfo().t ? "#/" : null); setTab("books");
  loading(); await loadDict();
  const cur = conf().book;
  V().innerHTML = `<div class="section-title">选择要背的单词本</div>
    ${books().map(b => { const st = bookStats(b.id); return `<div class="card bookrow ${b.id === cur ? "cur" : ""}" data-id="${esc(b.id)}">
      <div class="grow"><h3>${esc(b.name)} ${b.id === cur ? `<span class="tag">正在背</span>` : ""}</h3>
      <div class="stats"><span>共 <b>${st.total}</b></span><span>学习中 <b>${st.learning}</b></span><span>已掌握 <b>${st.mastered}</b></span><span>已会 <b>${st.skip}</b></span><span>待学 <b>${st.left}</b></span></div></div>
      ${b.custom ? `<button class="ghost small del" data-id="${esc(b.id)}">删除</button>` : ""}</div>`; }).join("")}
    <div class="section-title">自建单词本</div>
    <div class="card"><label>名称</label><input id="cb-name" placeholder="例如：第三单元">
      <label>单词（一行一个，或用空格、逗号隔开）</label><textarea id="cb-words" rows="5" placeholder="abandon&#10;ability&#10;…"></textarea>
      <button id="cb-add" style="width:100%;margin-top:10px">创建</button><p class="muted" id="cb-msg"></p></div>`;
  V().onclick = ev => {
    const del = ev.target.closest(".del");
    if (del) { ev.stopPropagation(); if (confirm("删除这个单词本？（已经背的进度保留）")) { remove([del.dataset.id]); if (conf().book === del.dataset.id) setConf({ book: "tag:cet4" }); booksView(); } return; }
    const row = ev.target.closest(".bookrow"); if (!row) return;
    setConf({ book: row.dataset.id }); toast("已切换"); location.hash = "#/";
  };
  $("#cb-add").onclick = () => {
    const name = $("#cb-name").value.trim() || "我的单词本";
    const raw = $("#cb-words").value.split(/[\s,，;；、]+/).filter(Boolean);
    const ok = [], bad = [];
    for (const r of raw) { const w = toLemma(r); if (w) { if (!ok.includes(w)) ok.push(w); } else bad.push(r); }
    if (!ok.length) { $("#cb-msg").textContent = "没有认出可用的英语单词"; return; }
    const id = "wgc_" + uid();
    put("wgc", id, { name, lang: LANG, words: ok, at: Date.now() });
    setConf({ book: id });
    toast(`已创建，共 ${ok.length} 个词${bad.length ? `；${bad.length} 个没认出：${bad.slice(0, 5).join(" ")}` : ""}`, 4000);
    location.hash = "#/";
  };
}

// ---------- 背单词 ----------
function buildQueue(extraNew = 0) {
  const K = knownInfo(); const c = conf(); const now = Date.now();
  const due = [...K.prog].filter(([, p]) => !p.known && p.due <= now + 3600000).sort((a, b) => a[1].due - b[1].due).map(([w]) => ({ w, isNew: false }));
  const newLeft = Math.max(0, c.daily - todayCounts().fresh) + extraNew;
  const fresh = [];
  if (newLeft) for (const w of bookWords(c.book)) { if (!K.prog.has(w) && !skipAsKnown(w)) { fresh.push({ w, isNew: true }); if (fresh.length >= newLeft) break; } }
  // 新词和复习穿插
  const out = []; let i = 0, j = 0;
  while (i < due.length || j < fresh.length) { if (i < due.length) out.push(due[i++]); if (i < due.length) out.push(due[i++]); if (j < fresh.length) out.push(fresh[j++]); }
  return out.slice(0, 80);
}
let sess = null;
async function learnView() {
  setBar("背单词", "#/"); setTab("home"); document.body.classList.add("studying");
  loading(); await loadDict();
  if (!knownInfo().t) { location.hash = "#/test"; return; }
  if (!sess) {
    let q = buildQueue();
    if (!q.length) q = buildQueue(5);
    sess = { q, i: 0, done: 0, right: 0, total: q.length, seen: new Map() };
  }
  wantSentences(sess.q.slice(0, 10).map(x => x.w));
  showCard();
}
async function showCard() {
  if (view.name !== "learn") return;
  const x = sess.q[0];
  if (!x) return finishSession();
  wantSentences(sess.q.slice(0, 10).map(y => y.w));
  let ss = sentencesOf(x.w);
  if (!ss.length && (gen.busy.has(x.w) || gen.want.includes(x.w)) && !gen.err) {
    V().innerHTML = `<div class="empty"><div class="spinner"></div><p>正在为 <b>${esc(x.w)}</b> 准备例句…</p><p class="muted">第一次会慢一点，之后会提前准备好。</p></div>`;
    await waitGen(); return showCard();
  }
  const e = entry(x.w);
  const p = progOf(x.w);
  const si = ss.length ? ((p?.n || 0) + (p?.lap || 0) + (sess.seen.get(x.w) || 0)) % ss.length : -1;
  const s = ss[si];
  const qt = pickQType(x.isNew);
  V().innerHTML = `<div class="progress"><div style="width:${sess.total ? (sess.done / (sess.done + sess.q.length) * 100).toFixed(1) : 0}%"></div></div>
    <div class="meta-row"><span class="tag ${x.isNew ? "" : "okt"}">${x.isNew ? "新词" : "复习"}</span><span class="muted">还剩 ${sess.q.length}</span></div>
    <div class="card sent-card">
      ${s ? `<div class="sent-en">${boldTarget(s.en, x.w)}</div>${s.x?.length ? `<div class="gloss">${s.x.map(([w, m]) => `<span><i>${esc(w)}</i> ${esc(m)}</span>`).join("")}</div>` : ""}`
          : `<div class="sent-en"><b>${esc(x.w)}</b></div><p class="muted">${gen.noKey ? "还没有设置 AI Key，暂时只显示单词。到「设置」里填好 Key 就会出例句。" : gen.err ? "例句没生成出来：" + esc(gen.err) : "暂时没有例句。"}</p>`}
      <button class="icon-btn say-btn" id="say-s" aria-label="朗读">🔊</button>
    </div>
    <div class="card" id="qbox"></div>
    <div id="reveal"></div>`;
  $("#say-s").onclick = () => say(s ? s.en : x.w);
  if (settings.autoSay) say(s ? s.en : x.w);
  QTYPES[qt].render({ w: x.w, s, el: $("#qbox"), done: (g, verdict) => answered(x, g, verdict, si) });
}
function answered(x, g, verdict, si) {
  const e = entry(x.w);
  const p = gradeWord(x.w, g);
  sess.q.shift(); sess.seen.set(x.w, (sess.seen.get(x.w) || 0) + 1);
  if (g === 1) sess.q.splice(Math.min(4, sess.q.length), 0, { w: x.w, isNew: false }); // 不会的过几个再出一次
  else { sess.done++; if (g === 3) sess.right++; }
  const ss = sentencesOf(x.w);
  $("#reveal").innerHTML = `<div class="card word-card">
      <div class="wline"><b class="w">${esc(x.w)}</b>${e.ph ? `<span class="ph">/${esc(e.ph)}/</span>` : ""}<button class="icon-btn" id="say-w">🔊</button></div>
      <div class="mean">${esc(e.mean).replace(/\n/g, "<br>")}</div>
      ${ss.length ? `<div class="all-sents">${ss.map((s, i) => `<div class="s ${i === si ? "cur" : ""}"><div>${boldTarget(s.en, x.w)}</div><div class="muted">${esc(s.zh)}</div>
        ${s.x?.length ? `<div class="gloss">${s.x.map(([w, m]) => `<span><i>${esc(w)}</i> ${esc(m)}</span>`).join("")}</div>` : ""}
        <button class="ghost small swap" data-i="${i}">不自然，换一句</button></div>`).join("")}</div>` : ""}
      <p class="muted small">${g === 1 ? "过一会儿再出一次。" : `下次复习：${p.iv} 天后`}</p>
      <div class="row"><button class="ghost small" id="too-easy">太简单，以后不背</button><button class="ghost small" id="to-vb">加入单词本</button></div>
    </div>
    <button id="next" class="big">下一个</button>`;
  $("#say-w").onclick = () => say(x.w);
  $("#too-easy").onclick = () => { markKnown(x.w); sess.q = sess.q.filter(y => y.w !== x.w); toast("已标为掌握"); showCard(); };
  $("#to-vb").onclick = () => addToVocabBook(x.w);
  $("#next").onclick = () => showCard();
  $$("#reveal .swap").forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = "正在换…";
    try { await replaceSentence(x.w, +b.dataset.i); toast("已换成新句子"); answeredRefresh(x, si); }
    catch (err) { toast(err.message, 4000); b.disabled = false; b.textContent = "不自然，换一句"; }
  });
  $("#reveal").scrollIntoView({ behavior: "smooth", block: "start" });
}
function answeredRefresh(x, si) {
  const ss = sentencesOf(x.w);
  const box = $(".all-sents"); if (!box) return;
  box.innerHTML = ss.map((s, i) => `<div class="s ${i === si ? "cur" : ""}"><div>${boldTarget(s.en, x.w)}</div><div class="muted">${esc(s.zh)}</div>
    ${s.x?.length ? `<div class="gloss">${s.x.map(([w, m]) => `<span><i>${esc(w)}</i> ${esc(m)}</span>`).join("")}</div>` : ""}</div>`).join("");
}
function finishSession() {
  const s = sess; sess = null; document.body.classList.remove("studying");
  V().innerHTML = `<div class="done-big">🎉</div><div class="card center"><h3>这一轮完成了</h3><p class="muted">共 ${s.done} 个词，一次就对 ${s.right} 个</p></div>
    <div class="row"><button id="more" class="secondary">再背 5 个新词</button><button id="home">回首页</button></div>`;
  $("#more").onclick = () => { sess = { q: buildQueue(5), i: 0, done: 0, right: 0, total: 0, seen: new Map() }; sess.total = sess.q.length; learnView(); };
  $("#home").onclick = () => { location.hash = "#/"; };
}

// ---------- 设置 ----------
function settingsView() {
  setBar("设置"); setTab("settings");
  const p = PROVIDERS[settings.provider] ? settings.provider : "openai"; const P = PROVIDERS[p];
  const borrowed = !settings.keys[p] && aiKey(p);
  const c = conf();
  V().innerHTML = `
  <div class="section-title">背单词</div>
  <div class="card">
    <div class="kv"><span>每天新词</span><input type="range" id="daily" min="5" max="50" step="5" value="${c.daily}"><b id="daily-v">${c.daily}</b></div>
    <label>出题方式（可多选，随机出）</label>
    ${Object.entries(QTYPES).map(([k, q]) => `<label class="chk"><input type="checkbox" data-q="${k}" ${c.qtypes?.[k] !== false ? "checked" : ""}> ${esc(q.name)}</label>`).join("")}
    <p class="muted small">以后会加更多题型。</p>
    <div class="kv"><span>朗读速度</span><input type="range" id="rate" min="0.5" max="1.3" step="0.1" value="${settings.rate}"><b id="rate-v">${settings.rate}</b></div>
    <label class="chk"><input type="checkbox" id="autosay" ${settings.autoSay ? "checked" : ""}> 出例句时自动朗读</label>
    <button id="retest" class="ghost small" style="margin-top:8px">重新测词汇量</button>
  </div>
  <div class="section-title">AI（生成例句）</div>
  <div class="card">
    <label>用哪家</label><select id="prov">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === p ? "selected" : ""}>${v.name}</option>`).join("")}</select>
    ${p === "custom" ? `<label>接口地址（Base URL）</label><input id="base" value="${esc(settings.customBase)}" placeholder="https://…/v1">` : ""}
    <label>API Key${borrowed ? "（已沿用书读 / 刷题 App 里的 Key）" : ""}</label><input id="key" type="password" value="${esc(settings.keys[p] || "")}" placeholder="${borrowed ? "（沿用其他 App 的 Key）" : esc(P.keyHint)}" autocomplete="off">
    <label>模型</label><input id="model" list="models" value="${esc(settings.models[p] || "")}" placeholder="${esc(aiModel(p))}">
    <datalist id="models">${P.models.map(m => `<option value="${m}">`).join("")}</datalist>
    <div class="row" style="margin-top:10px"><button id="ai-save">保存</button><button id="ai-test" class="secondary">测试一下</button></div>
    <p class="muted" id="ai-msg">Key 只存在这台设备上。</p>
  </div>
  <div class="section-title">账号和云同步</div>
  <div class="card">${!sb ? `<p class="muted">云同步没有配置。</p>` : sbUser ? `<p>已登录：${esc(sbUser.email)}</p><div class="row"><button id="sync" class="secondary">立即同步</button><button id="logout" class="ghost">退出登录</button></div>` :
    `<p class="muted">用刷题 App 的同一个账号登录，单词本和进度在几个 App 里共用。</p><label>邮箱</label><input id="em" type="email" autocomplete="username"><label>密码</label><input id="pw" type="password" autocomplete="current-password"><button id="login" style="width:100%;margin-top:10px">登录</button>`}</div>
  <p class="muted center">单词go ${VERSION} · 词库：ECDICT（MIT） · <a href="../">刷题 App</a> · <a href="../reader/">书读</a></p>`;
  $("#daily").oninput = e => { $("#daily-v").textContent = e.target.value; };
  $("#daily").onchange = e => setConf({ daily: +e.target.value });
  $$("input[data-q]").forEach(i => i.onchange = () => {
    const q = {}; $$("input[data-q]").forEach(j => { q[j.dataset.q] = j.checked; });
    if (!Object.values(q).some(Boolean)) { toast("至少留一种"); i.checked = true; return; }
    setConf({ qtypes: q });
  });
  $("#rate").oninput = e => { settings.rate = +e.target.value; $("#rate-v").textContent = settings.rate; saveSettings(); };
  $("#autosay").onchange = e => { settings.autoSay = e.target.checked; saveSettings(); };
  $("#retest").onclick = () => { location.hash = "#/test"; };
  $("#prov").onchange = e => { settings.provider = e.target.value; saveSettings(); settingsView(); };
  const save = () => {
    const k = $("#key").value.trim(); if (k) settings.keys[p] = k; else delete settings.keys[p];
    const m = $("#model").value.trim(); if (m) settings.models[p] = m; else delete settings.models[p];
    if ($("#base")) settings.customBase = $("#base").value.trim();
    saveSettings(); gen.err = ""; gen.noKey = false;
  };
  $("#ai-save").onclick = () => { save(); toast("已保存"); };
  $("#ai-test").onclick = async () => {
    save(); const msg = $("#ai-msg"); msg.textContent = "测试中…";
    try { await loadDict(); const got = await aiSentences([{ w: "decide" }], 1); const s = got.get("decide")?.[0]; msg.textContent = s ? `可以用 ✓ ${s.en}` : "可以连上，但返回格式不对"; }
    catch (e) { msg.textContent = "失败：" + e.message; }
  };
  $("#sync")?.addEventListener("click", () => syncNow(true));
  $("#logout")?.addEventListener("click", async () => { await sb.auth.signOut(); sbUser = null; await wipeLocal(idb); items.clear(); knownCache = null; sess = null; setDot(""); settingsView(); });
  $("#login")?.addEventListener("click", async () => {
    const { data, error } = await sb.auth.signInWithPassword({ email: $("#em").value.trim(), password: $("#pw").value });
    if (error) return toast("登录失败：" + error.message, 4000);
    sbUser = data.session.user; await checkOwner(); toast("登录成功，正在同步…"); await syncNow(); settingsView();
  });
}

// ---------- 路由 ----------
async function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name] = h.split("/");
  if (name !== "learn" && name !== "test") document.body.classList.remove("studying");
  if (view.name === "learn" && name !== "learn") { try { speechSynthesis.cancel(); } catch {} }
  if (view.name === "test" && name !== "test") test = null;
  view.name = name || "home";
  V().onclick = null;
  window.scrollTo(0, 0);
  try {
    switch (view.name) {
      case "test": await testView(); break;
      case "books": await booksView(); break;
      case "learn": await learnView(); break;
      case "settings": settingsView(); break;
      default: view.name = "home"; loading(); await loadDict(); if (view.name === "home") homeView();
    }
  } catch (e) { console.error(e); V().innerHTML = `<div class="card empty">出错了：${esc(e.message)}<br><button onclick="location.reload()" style="margin-top:12px">重新加载</button></div>`; }
}

(async function boot() {
  try {
    idb = await openDB();
    for (const it of await idbAll()) items.set(it.id, it);
  } catch (e) { console.error(e); toast("本地数据库打不开：" + e.message, 5000); }
  window.addEventListener("hashchange", route);
  window.addEventListener("online", () => syncNow());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(); });
  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => {};
  route();
  await initSupabase();
  if (sbUser) { await checkOwner(); await syncNow(); } else setDot("");
  if (view.name === "home" || view.name === "settings") route();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
})();

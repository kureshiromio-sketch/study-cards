// 书读：导入文章 → 分句分词 → 逐句阅读（点词出读音和释义、每句有译文、朗读）
// 和刷题 App、知万物共用同一个网站、同一个 Supabase 账号、同一个本地数据库（IndexedDB "study-cards"）。
// 数据种类（items.kind），每条都是独立记录，多台设备各自新增不会互相覆盖：
//   rb   书        id rb_<书>                     { title, lang, n, src, createdAt, openedAt, trMode, localOnly, budget?, usage:{in,out,req} }
//   rbt  正文      id rbt_<书>                    { s: [[句id, 文字, 段首?1:0], …], nx: 下一个句id, v: 编辑次数 }
//   rbx  译文      id rbx_<书>_<目标语言>_<句id>   { t: 译文, h: 原文指纹 }
//   rbg  查词      id rbg_<书>_<目标语言>_<句id>_<词开始位置>  { w, r, pos, base, def, note, h, ai }
//   rbp  阅读位置  id rbp_<书>                    { sid, idx, at }
// 单词本和刷题 App 共用：deck "vocabulary-book"，卡片 id "vocab_<词>"
import { broadcast, onBroadcast, idbGetMany, withSyncLock, ensureOwner, enterAnon } from "../shared/db-guard.js";
// 版本号：上线一次最后一位数字加一（1.01 → 1.02），同一次上线前的测试版改字母（a → b）
const VERSION = "1.01c";
const SUPABASE_ESM = "../vendor/supabase.js";

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms); }
const fmtDate = ts => { if (!ts) return ""; const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
const fmtN = n => Number(n || 0).toLocaleString("zh-CN");
const sleep = ms => new Promise(r => setTimeout(r, ms));
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("加载失败：" + src)); document.head.appendChild(s); });
}
const once = fn => { let p; return () => (p ||= fn().catch(e => { p = null; throw e; })); };
// 原文指纹：用来确认 AI 返回时句子没有被改过
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }

// ---------- 设置（每台设备各自保存）----------
const SET_KEY = "sd_settings";
const scSettings = (() => { try { return JSON.parse(localStorage.getItem("sc_settings") || "{}"); } catch { return {}; } })();
const PROVIDERS = {
  openai: { name: "OpenAI（ChatGPT）", base: "https://api.openai.com/v1", keyHint: "sk-…", models: ["gpt-6-luna", "gpt-6.2-sol", "gpt-5.4-mini"] },
  claude: { name: "Claude（Anthropic）", keyHint: "sk-ant-…", models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] },
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com/v1", keyHint: "sk-…", models: ["deepseek-chat", "deepseek-flash", "deepseek-v4-pro"] },
  qwen: { name: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", keyHint: "sk-…", models: ["qwen-plus", "qwen-turbo", "qwen-max"] },
  custom: { name: "其他（OpenAI 兼容接口）", keyHint: "API Key", models: [] },
};
const TR_MODES = {
  ondemand: ["按需翻译", "只翻译正在看的几句和后面一点（推荐，花费可控）"],
  full: ["全文翻译", "打开这篇时把整篇翻完（会先显示预计用量）"],
  manual: ["手动翻译", "点哪句的译文栏才翻译哪句"],
  none: ["只看原文", "不翻译，不发任何翻译请求"],
};
const settings = Object.assign({
  aiOn: true, provider: "openai", keys: {}, keySrc: {}, models: {}, customBase: "", target: "zh",
  trMode: "ondemand", budget: 200000, rate: 1, size: 20, showTr: true, follow: true, voices: {},
}, (() => { try { return JSON.parse(localStorage.getItem(SET_KEY) || "{}"); } catch { return {}; } })());
if (settings.autoTr === false) settings.trMode = "manual";
delete settings.autoTr;
// 第一次打开：没填 OpenAI 的 Key、刷题 App 里填过别家的 Key，就先用那家
if (!localStorage.getItem(SET_KEY)) {
  const has = Object.keys(scSettings.keys || {}).find(p => PROVIDERS[p] && scSettings.keys[p]);
  if (has) settings.provider = has;
}
const saveSettings = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(settings)); } catch {} };
const curProv = () => (PROVIDERS[settings.provider] ? settings.provider : "openai");
// Key 来源：own = 书读里自己填的；inherit = 沿用刷题 App 里同一家的 Key（模型也沿用，除非书读里另填）
const scKey = p => (scSettings.keys || {})[p] || "";
const keySrc = (p = curProv()) => settings.keySrc[p] || (settings.keys[p] ? "own" : scKey(p) ? "inherit" : "own");
const aiKey = (p = curProv()) => (keySrc(p) === "inherit" ? scKey(p) : settings.keys[p] || "");
const aiModel = (p = curProv()) => settings.models[p] || (keySrc(p) === "inherit" ? (scSettings.models || {})[p] : "") || PROVIDERS[p].models[0] || "";
const aiBase = (p = curProv()) => (p === "custom" ? (settings.customBase || (keySrc(p) === "inherit" ? scSettings.customBase || "" : "")) : PROVIDERS[p].base || "").replace(/\/+$/, "");
const maskKey = k => (k ? "…" + k.slice(-4) : "无");
const applySize = () => document.documentElement.style.setProperty("--r-size", (settings.size || 20) + "px");
applySize();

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
// 一次事务写入，写完通知其他同时打开的页面
function idbWrite(list) {
  if (!list.length) return Promise.resolve();
  return new Promise((res, rej) => {
    const tx = idb.transaction("items", "readwrite"); const st = tx.objectStore("items");
    for (const it of list) st.put(it);
    tx.oncomplete = () => { broadcast({ type: "items", ids: list.map(it => it.id) }); res(); };
    tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error("写入被中止"));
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
const mk = (kind, id, data) => ({ id, kind, data, updated_at: Date.now(), deleted: false, dirty: true });
function putMany(list, delay) {
  const its = list.map(x => mk(x.kind, x.id, x.data));
  its.forEach(it => items.set(it.id, it));
  idbWrite(its).catch(e => toast("保存失败：" + (e?.message || e), 4000));
  scheduleSync(delay); return its;
}
const put = (kind, id, data, delay) => putMany([{ kind, id, data }], delay)[0];
function remove(ids) {
  const now = Date.now(); const its = [];
  for (const id of ids) { const old = items.get(id); if (!old || old.deleted) continue; const it = { ...old, data: {}, deleted: true, updated_at: now, dirty: true }; items.set(id, it); its.push(it); }
  idbWrite(its).catch(e => toast("保存失败：" + (e?.message || e), 4000)); scheduleSync();
}
async function reloadItems() { items.clear(); for (const it of await idbAll()) items.set(it.id, it); }
// 别的页面（刷题 App、知万物、另一个书读）写了本地数据库 → 读进内存
onBroadcast(async msg => {
  if (!idb) return;
  if (msg.type === "wipe") { await reloadItems(); stopSpeech(); route(); return; }
  if (msg.type !== "items") return;
  const fresh = await idbGetMany(idb, msg.ids); let changed = false;
  for (const it of fresh) { const cur = items.get(it.id); if (!cur || it.updated_at >= cur.updated_at) { items.set(it.id, it); if (/^rb/.test(it.kind) && it.kind !== "rbp") changed = true; } }
  if (changed) dataChanged();
});

// ---------- 云同步（和刷题 App 相同的 items 表）----------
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
    sb.auth.onAuthStateChange((e, session) => { const was = sbUser?.id; sbUser = session?.user || null; if (sbUser && was && sbUser.id !== was) checkOwner().then(() => syncNow()); });
  } catch (e) { console.error(e); sb = null; setDot("err"); }
}
// 本机数据和登录的账号对不上 → 换成这个账号的（没上传的改动按账号暂存，不会丢）
async function checkOwner() {
  if (!sbUser || !idb) return;
  const changed = await ensureOwner(idb, sbUser.id, {
    confirmClaim: async () => !books().length || confirm(`这台设备上有未登录时导入的 ${books().length} 篇文章，要并入账号 ${sbUser.email || ""} 吗？\n选「取消」的话，它们会先收起来，退出登录后还能看到。`),
  });
  if (changed) { await reloadItems(); stopSpeech(); trCancel(); toast("已切换账号，本机数据已换成这个账号的", 3500); route(); }
}
function scheduleSync(delay = 4000) { if (!sb || !sbUser) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), delay); }
// 只存在这台设备的书（导入时勾选「不上传云端」）不参与同步
function localOnlyIds() { const s = new Set(); for (const b of all("rb")) if (b.data.localOnly) s.add(b.id.slice(3)); return s; }
const bookIdOf = id => { const m = /^rb[a-z]?_([0-9a-z]{12})/.exec(id); return m ? m[1] : null; };
async function syncNow(manual = false) {
  if (!sb || !sbUser) { if (manual) toast("请先登录"); return false; }
  if (syncing) { scheduleSync(); return false; }
  const r = await withSyncLock(() => doSync(manual));
  if (r === false && !syncing) { if (manual) toast("另一个页面正在同步，稍后再试"); else scheduleSync(); }
  return r;
}
async function doSync(manual) {
  syncing = true; setDot("busy");
  const user = sbUser; // 整次同步固定在这个账号上，中途换账号就作废
  let changed = false;
  const stillSame = () => { if (sbUser?.id !== user.id) throw new Error("账号已切换，本次同步作废"); };
  try {
    await checkOwner(); stillSame();
    if ((await meta("owner")) !== user.id) throw new Error("本机数据归属未确认");
    const metaKey = "lastPull_" + user.id;
    let since = (await meta(metaKey)) || "1970-01-01T00:00:00Z";
    for (;;) {
      const { data, error } = await sb.from("items").select("id,kind,data,updated_at,deleted,server_ts").gt("server_ts", since).order("server_ts").limit(1000);
      if (error) throw error; stillSame();
      const toSave = [];
      for (const r of data) {
        const cur = items.get(r.id); const ru = Number(r.updated_at);
        if (!cur || !cur.dirty || ru >= cur.updated_at) {
          const it = { id: r.id, kind: r.kind, data: r.data, updated_at: ru, deleted: r.deleted, dirty: false };
          items.set(r.id, it); toSave.push(it); if (/^rb/.test(r.kind) && r.kind !== "rbp") changed = true;
        }
        since = r.server_ts;
      }
      await idbWrite(toSave);
      if (data.length < 1000) break;
    }
    await meta(metaKey, since);
    const local = localOnlyIds();
    const dirty = [...items.values()].filter(it => it.dirty && !(it.kind.startsWith("rb") && local.has(bookIdOf(it.id))));
    // 按大小分批上传（单次请求约 1MB 以内）
    let chunk = [], size = 0;
    const flush = async () => {
      if (!chunk.length) return; stillSame();
      const rows = chunk.map(it => ({ user_id: user.id, id: it.id, kind: it.kind, data: it.data, updated_at: it.updated_at, deleted: it.deleted }));
      const { error } = await sb.from("items").upsert(rows, { onConflict: "user_id,id" });
      if (error) throw error;
      const saved = [];
      for (const it of chunk) { const cur = items.get(it.id); if (cur && cur.updated_at === it.updated_at) { cur.dirty = false; saved.push(cur); } }
      await idbWrite(saved); chunk = []; size = 0;
    };
    for (const it of dirty) {
      const n = JSON.stringify(it.data).length;
      if (chunk.length && (size + n > 1_000_000 || chunk.length >= 300)) await flush();
      chunk.push(it); size += n;
    }
    await flush();
    setDot("ok"); if (manual) toast("同步完成");
    if (changed) dataChanged();
  } catch (e) { console.error(e); setDot("err"); if (manual) toast("同步失败：" + (e.message || e)); }
  finally { syncing = false; }
  return changed;
}
function dataChanged() {
  if (view.name === "home") route();
  else if (view.name === "read") refreshReaderData();
}

// ---------- 数据 ----------
const LANGS = { ja: "日语", zh: "中文", en: "英语", ko: "韩语", fr: "法语", de: "德语", es: "西班牙语", ru: "俄语", other: "其他" };
const TARGETS = { zh: "简体中文", ja: "日语", en: "英语" };
const SPEECH_LANG = { ja: "ja-JP", zh: "zh-CN", en: "en-US", ko: "ko-KR", fr: "fr-FR", de: "de-DE", es: "es-ES", ru: "ru-RU" };
const books = () => all("rb").sort((a, b) => (b.data.openedAt || b.data.createdAt || 0) - (a.data.openedAt || a.data.createdAt || 0));
const textOf = id => get("rbt_" + id)?.data || { s: [], nx: 0, v: 0 };
const trId = (id, tgt, sid) => `rbx_${id}_${tgt}_${sid}`;
const glId = (id, tgt, sid, start) => `rbg_${id}_${tgt}_${sid}_${start}`;
const trOf = (id, sid, tgt = settings.target) => get(trId(id, tgt, sid))?.data.t;
const sameLang = (lang, tgt) => lang === tgt;
const trModeOf = b => b?.data.trMode || settings.trMode;
const needTr = (b, tgt = settings.target) => !sameLang(b.data.lang, tgt) && trModeOf(b) !== "none";
function trCount(id, tgt = settings.target) { let n = 0; for (const [sid] of textOf(id).s) if (trOf(id, sid, tgt) != null) n++; return n; }
// 这本书的所有记录 id（删书、清缓存用，不依赖当前句子列表）
function idsOfBook(id, prefixes = ["rb_", "rbt_", "rbp_", "rbx_", "rbg_"]) {
  const out = [];
  for (const [k, it] of items) if (live(it) && prefixes.some(p => k === p + id || k.startsWith(p + id + "_"))) out.push(k);
  return out;
}
function addUsage(bookId, u) {
  const b = get("rb_" + bookId); if (!b || !u) return;
  const us = { ...(b.data.usage || { in: 0, out: 0, req: 0 }) };
  us.in += u.in || 0; us.out += u.out || 0; us.req += 1;
  put("rb", b.id, { ...b.data, usage: us }, 15000);
}
const usedTokens = b => (b?.data.usage?.in || 0) + (b?.data.usage?.out || 0);
const budgetOf = b => b?.data.budget || settings.budget;

// 语言识别：看文字里假名、谚文、汉字、拉丁字母各占多少
function detectLang(text) {
  const s = text.slice(0, 5000);
  const count = re => (s.match(re) || []).length;
  const kana = count(/[぀-ヿ]/g), hangul = count(/[가-힯ᄀ-ᇿ]/g), han = count(/[一-鿿]/g), latin = count(/[a-zA-Z]/g), cyr = count(/[Ѐ-ӿ]/g);
  if (kana > 5 && kana >= han * 0.05) return "ja";
  if (hangul > 5 && hangul >= han) return "ko";
  if (han > 5 && han >= latin / 3) return "zh";
  if (cyr > latin) return "ru";
  if (/[éèêàçœ]/i.test(s) && / (le|la|les|des|est|et|une) /i.test(s)) return "fr";
  if (/[äöüß]/i.test(s) && / (der|die|das|und|ist) /i.test(s)) return "de";
  if (/[ñ¿¡]/i.test(s) || / (el|los|las|que|y|es) /.test(s) && /[áéíóú]/.test(s)) return "es";
  return latin ? "en" : han ? "zh" : "other";
}

// ---------- 分句 ----------
const OPEN = "「『（(“‘【《〈[", CLOSE = "」』）)”’】》〉]";
async function splitSentences(text, lang, onProgress) {
  const out = [];
  const seg = new Intl.Segmenter(lang === "other" ? undefined : lang, { granularity: "sentence" });
  const paras = text.replace(/\r\n?/g, "\n").split(/\n/).map(l => l.replace(/[　\s]+$/g, "")).filter(l => l.trim());
  let t0 = performance.now();
  for (let pi = 0; pi < paras.length; pi++) {
    const p = paras[pi];
    const pieces = [...seg.segment(p)].map(x => x.segment);
    // 引号里面有句号时，把整段引号合成一句
    const merged = []; let buf = "", depth = 0;
    for (const piece of pieces) {
      buf += piece;
      for (const ch of piece) { if (OPEN.includes(ch)) depth++; else if (CLOSE.includes(ch)) depth = Math.max(0, depth - 1); }
      if (depth === 0 || buf.length > 400) { merged.push(buf); buf = ""; depth = 0; }
    }
    if (buf) merged.push(buf);
    // 「…」と言った／Mr. Smith 这类：不在这里断开
    for (let i = merged.length - 2; i >= 0; i--) {
      const a = merged[i], b = merged[i + 1];
      if ((lang === "ja" && /[」』]\s*$/.test(a) && /^(と|って|という|との|とか)/.test(b)) ||
          /\b(Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc|No|Vol|e\.g|i\.e)\.\s*$/i.test(a)) merged.splice(i, 2, a + b);
    }
    // 只剩标点、引号的碎片并到前一句
    const clean = [];
    for (const m of merged) { if (clean.length && /^[\s\p{P}\p{S}]*$/u.test(m)) clean[clean.length - 1] += m; else clean.push(m); }
    clean.map(s => s.trim()).filter(Boolean).forEach((s, i) => out.push([s, i === 0 ? 1 : 0]));
    // 长文分段处理，不长时间卡住页面
    if (performance.now() - t0 > 30) { onProgress?.(pi / paras.length); await sleep(0); t0 = performance.now(); }
  }
  return out;
}

// ---------- 导入文件 ----------
const LIMITS = { file: 20 * 1024 * 1024, docxXml: 80 * 1024 * 1024, chars: 1_000_000, sents: 60_000 };
const ENCODINGS = { "utf-8": "UTF-8", shift_jis: "Shift_JIS（日文）", "euc-jp": "EUC-JP（日文）", gb18030: "GB18030 / GBK（简体中文）", big5: "Big5（繁体中文）", "euc-kr": "EUC-KR（韩文）", "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE" };
const getFflate = once(() => loadScript("vendor/fflate.js"));
// 读文件：返回 { kind: "docx"|"text", bytes, text, enc }
async function readFile(file) {
  if (!file.size) throw new Error("文件是空的");
  if (file.size > LIMITS.file) throw new Error(`文件太大（${(file.size / 1048576).toFixed(1)} MB），最大 20 MB`);
  const name = file.name.toLowerCase();
  if (name.endsWith(".doc")) throw new Error("老式 .doc 不支持：请在 Word 里「另存为」.docx 再导入");
  if (name.endsWith(".pdf") || name.endsWith(".epub")) throw new Error("PDF / EPUB 暂不支持：请把文字复制出来，用「粘贴文字」导入");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (name.endsWith(".docx") || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    await getFflate();
    let files;
    try {
      files = window.fflate.unzipSync(bytes, { filter: f => {
        if (f.name !== "word/document.xml") return false;
        if (f.originalSize > LIMITS.docxXml) throw new Error("这个 Word 文件解压后太大");
        return true;
      } });
    } catch (e) { throw new Error(/太大/.test(e.message) ? e.message : "文件损坏或不是 Word（.docx）文档"); }
    const xml = files["word/document.xml"]; if (!xml) throw new Error("这个文件不是 Word（.docx）文档");
    const text = docxText(window.fflate.strFromU8(xml));
    if (!text.trim()) throw new Error("Word 文件里没有读到文字（可能只有图片）");
    return { kind: "docx", bytes: null, text };
  }
  const enc = guessEncoding(bytes);
  return { kind: "text", bytes, enc, text: decodeAs(bytes, enc) };
}
function docxText(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("Word 文件内容损坏");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const out = [];
  for (const p of doc.getElementsByTagNameNS(W, "p")) {
    let line = "";
    const walk = n => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        const ln = c.localName;
        if (ln === "t") line += c.textContent;
        else if (ln === "tab") line += " ";
        else if (ln === "br" || ln === "cr") line += "\n";
        else if (ln === "rt" || ln === "instrText" || ln === "delText" || ln === "p") continue; // 跳过注音假名、域代码、已删除文字、嵌套段落
        else walk(c);
      }
    };
    walk(p);
    out.push(line);
  }
  return out.join("\n");
}
function decodeAs(bytes, enc) {
  let b = bytes;
  if (enc === "utf-8" && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  return new TextDecoder(enc).decode(b).replace(/^﻿/, "");
}
// 编码识别：能解码的候选里，挑"看起来最像正常文字"的；导入页有预览，可以手动换
const COMMON_HAN = "的一是不了人在有我他这這个個们們中来來上大为為和国國地到以说說时時要就出会會可也你对對生能而子那得于於着著下自之年过過发發后後作里裏用道行所然家种種事成方多经經么麼去法学學如都同现現当當没沒动動面起看定天分还還进進好小部其些主样樣理心她本前开開但因只从從想实實日";
function textScore(s) {
  let sc = 0; const n = Math.min(s.length, 20000);
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c === 0xfffd) sc -= 20;
    else if (c < 0x80) sc += (c >= 0x20 || c === 10 || c === 13 || c === 9) ? 1 : -5;
    else if (c < 0xa0) sc -= 10; // C1 控制字符
    else if (c < 0x250) sc -= 2;  // 拉丁扩展：CJK 文本被错误解码时常见
    else if (c >= 0x3040 && c <= 0x30ff) sc += 2; // 假名
    else if (c >= 0x3000 && c <= 0x303f) sc += 2; // 中日文标点
    else if (c >= 0xff61 && c <= 0xff9f) sc -= 4; // 半角片假名（GBK 当 Shift_JIS 读时常见）
    else if (c >= 0xff00 && c <= 0xffef) sc += 1;
    else if (c >= 0xac00 && c <= 0xd7a3) sc += 1.5;
    else if (c >= 0x3130 && c <= 0x318f) sc -= 3; // 谚文兼容字母
    else if (c >= 0x4e00 && c <= 0x9fff) sc += COMMON_HAN.includes(s[i]) ? 3 : 0.5;
    else if (c >= 0x3400 && c <= 0x4dbf) sc -= 4; // 生僻字扩展区
    else if (c >= 0xd800 && c <= 0xdfff) sc -= 3;
    else if (c >= 0xe000 && c <= 0xf8ff) sc -= 8; // 私用区
    else sc -= 0.5;
  }
  return sc / Math.max(1, n);
}
function guessEncoding(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  let sample = bytes.subarray(0, 200000);
  if (sample.length < bytes.length) { let e = sample.length; while (e > 0 && e > sample.length - 4 && (sample[e - 1] & 0xc0) === 0x80) e--; if (e > 0 && sample[e - 1] >= 0xc0) e--; sample = sample.subarray(0, e); }
  try { new TextDecoder("utf-8", { fatal: true }).decode(sample); return "utf-8"; } catch {}
  let best = "gb18030", bestSc = -Infinity;
  for (const enc of ["shift_jis", "euc-jp", "gb18030", "big5", "euc-kr"]) {
    let s; try { s = new TextDecoder(enc).decode(sample); } catch { continue; }
    const sc = textScore(s);
    if (sc > bestSc) { bestSc = sc; best = enc; }
  }
  return best;
}

async function createBook({ title, text, lang, src, trMode, localOnly }, onProgress) {
  if (text.length > LIMITS.chars) throw new Error(`文字太多（${fmtN(text.length)} 字），一篇最多 ${fmtN(LIMITS.chars)} 字，请分成几篇导入`);
  const sents = await splitSentences(text, lang, onProgress);
  if (!sents.length) throw new Error("没有读到文字");
  if (sents.length > LIMITS.sents) throw new Error(`句子太多（${fmtN(sents.length)} 句），一篇最多 ${fmtN(LIMITS.sents)} 句，请分成几篇导入`);
  const id = uid();
  const s = sents.map(([t, p], i) => [i, t, p]);
  const now = Date.now();
  const its = [
    mk("rbt", "rbt_" + id, { s, nx: s.length, v: 0 }),
    mk("rb", "rb_" + id, { title: title || s[0][1].slice(0, 20), lang, n: s.length, src, createdAt: now, openedAt: now, trMode, localOnly: !!localOnly, usage: { in: 0, out: 0, req: 0 } }),
  ];
  await idbWrite(its); // 正文和书在同一个事务里写入，失败就都不写
  its.forEach(it => items.set(it.id, it)); scheduleSync();
  return id;
}

// ---------- 分词 + 读音 ----------
const kata2hira = s => s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
const getKuromoji = once(async () => {
  await loadScript("vendor/kuromoji.js");
  return new Promise((res, rej) => window.kuromoji.builder({ dicPath: "vendor/dict/" }).build((err, t) => err ? rej(new Error("日语词典加载失败，请检查网络后重试")) : res(t)));
});
const getPinyin = once(() => loadScript("vendor/pinyin-pro.js").then(() => window.pinyinPro));
const getIPA = once(async () => {
  const r = await fetch("vendor/en_ipa.txt"); if (!r.ok) throw new Error("音标词典加载失败");
  const m = new Map();
  for (const line of (await r.text()).split("\n")) { const i = line.indexOf("\t"); if (i > 0) m.set(line.slice(0, i), line.slice(i + 1)); }
  return m;
});
function ipaOf(dict, w) {
  w = w.toLowerCase().replace(/[’]/g, "'");
  if (dict.has(w)) return dict.get(w);
  // 词典里没有时去掉常见词尾找原形，标明是原形的音标
  for (const [re, rep] of [[/'s$/, ""], [/ies$/, "y"], [/es$/, ""], [/s$/, ""], [/ied$/, "y"], [/ed$/, ""], [/ed$/, "e"], [/ing$/, ""], [/ing$/, "e"], [/ly$/, ""]]) {
    const b = w.replace(re, rep); if (b !== w && dict.has(b)) return `原形 ${b}：${dict.get(b)}`;
  }
  return "";
}
// 韩语：谚文转罗马字（简化转写，不处理连音、鼻音化等音变）
const KO_I = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const KO_V = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const KO_F = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];
function romanizeKo(s) {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) { out += ch; continue; }
    out += KO_I[Math.floor(c / 588)] + KO_V[Math.floor((c % 588) / 28)] + KO_F[c % 28];
  }
  return out;
}
// 把一句话切成 [{ t: 文字, w: 是不是词, r: 读音, base, pos, start }]
async function tokenize(text, lang) {
  if (lang === "ja") {
    const tk = await getKuromoji();
    return tk.tokenize(text).map(x => {
      const w = !/^(記号|空白)/.test(x.pos) || /^[\p{L}\p{N}]/u.test(x.surface_form);
      const hasKana = x.reading && x.reading !== "*" && /[゠-ヿ]/.test(x.reading);
      return { t: x.surface_form, w, r: hasKana ? kata2hira(x.reading) : "", base: x.basic_form && x.basic_form !== "*" ? x.basic_form : "", pos: x.pos, start: x.word_position - 1 };
    });
  }
  const seg = new Intl.Segmenter(lang === "other" ? undefined : lang, { granularity: "word" });
  const toks = [...seg.segment(text)].map(x => ({ t: x.segment, w: !!x.isWordLike, r: "", start: x.index }));
  if (lang === "zh") {
    const py = await getPinyin();
    const chars = py.pinyin(text, { type: "all" }); // 按上下文判断多音字
    const perIndex = []; let idx = 0;
    for (const c of chars) { perIndex[idx] = c; idx += c.origin.length; }
    for (const t of toks) {
      if (!t.w) continue;
      const ps = []; for (let i = t.start; i < t.start + t.t.length; i++) if (perIndex[i]?.isZh) ps.push(perIndex[i].pinyin);
      t.r = ps.join(" ");
    }
  } else if (lang === "en") {
    const dict = await getIPA().catch(() => null);
    if (dict) for (const t of toks) if (t.w) t.r = ipaOf(dict, t.t);
  } else if (lang === "ko") {
    for (const t of toks) if (t.w) t.r = romanizeKo(t.t) + "（简化转写）";
  }
  return toks;
}

// ---------- AI ----------
function extractJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  const e = new Error("AI 返回的格式不对"); e.retry = true; throw e;
}
function aiReady() {
  if (!settings.aiOn) return "AI 已关闭（设置 → AI）";
  const p = curProv();
  if (!aiKey(p)) return `还没有填写 ${PROVIDERS[p].name} 的 API Key（设置 → AI）`;
  if (p === "custom") { const b = aiBase(p); if (!b) return "请在设置里填写接口地址（Base URL）"; if (!/^https:\/\//.test(b) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(b)) return "接口地址必须是 https:// 开头"; }
  return "";
}
// 返回 { text, usage:{in,out} }
async function callAI(system, user, { maxTokens = 1500, signal, timeout = 60000 } = {}) {
  const why = aiReady(); if (why) { const e = new Error(why); e.noKey = true; throw e; }
  const p = curProv(); const key = aiKey(p); const model = aiModel(p);
  const ctrl = new AbortController(); let reason = "";
  const t = setTimeout(() => { reason = "timeout"; ctrl.abort(); }, timeout);
  const onAbort = () => { reason = "cancel"; ctrl.abort(); };
  if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort);
  let res;
  try {
    if (p === "claude") {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
        body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
      });
    } else {
      const tokenField = p === "openai" ? { max_completion_tokens: maxTokens * 4 } : { max_tokens: maxTokens };
      res = await fetch(aiBase(p) + "/chat/completions", {
        method: "POST", signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ model, ...tokenField, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      });
    }
  } catch (e) {
    const err = new Error(reason === "timeout" ? "AI 接口超时" : reason === "cancel" ? "已取消" : "连不上 AI 接口（网络问题，或这个服务不允许网页直接调用）");
    err.cancelled = reason === "cancel"; err.retry = !err.cancelled; throw err;
  } finally { clearTimeout(t); signal?.removeEventListener("abort", onAbort); }
  if (!res.ok) {
    let msg = ""; try { const j = await res.json(); msg = j.error?.message || j.message || JSON.stringify(j); } catch {}
    const hint = res.status === 401 || res.status === 403 ? "（Key 不对或没有权限）" : res.status === 429 ? "（请求太频繁或额度用完）" : res.status === 404 ? "（模型名可能不对）" : "";
    const e = new Error(`AI 出错 ${res.status}${hint}：${msg}`.trim()); e.status = res.status; e.retry = res.status === 429 || res.status >= 500; throw e;
  }
  let j; try { j = await res.json(); } catch { const e = new Error("AI 返回的内容读不了"); e.retry = true; throw e; }
  const text = p === "claude" ? (j.content || []).filter(b => b.type === "text").map(b => b.text).join("") : j.choices?.[0]?.message?.content || "";
  const u = j.usage || {};
  const usage = { in: u.input_tokens ?? u.prompt_tokens ?? 0, out: u.output_tokens ?? u.completion_tokens ?? 0 };
  if (!text) { const e = new Error("AI 没有返回内容"); e.retry = true; e.usage = usage; throw e; }
  return { text, usage };
}
const SYS = "你是外语阅读助手，用户是中文母语者，正在逐句精读外语文章。严格按要求只输出 JSON，不要任何其他文字。";
const READING_HINT = { ja: "平假名", zh: "汉语拼音（带声调）", en: "IPA 音标", ko: "罗马字" };
async function aiGloss(lang, sentence, tok, tgt, signal) {
  const user = `语言：${LANGS[lang] || lang}\n句子：${sentence}\n要查的词：「${tok.t}」${tok.base && tok.base !== tok.t ? `（词典形：${tok.base}）` : ""}\n\n` +
    `输出 JSON：{"reading":"这个词在这句里的读音，用${READING_HINT[lang] || "该语言通用的注音"}","pos":"词性（用${TARGETS[tgt]}）","base":"词典形/原形","def":"这个词在这句话里的${TARGETS[tgt]}意思，简洁","note":"如果是活用形、助词、语法或固定搭配，用一句${TARGETS[tgt]}说明；否则空字符串"}`;
  const r = await callAI(SYS, user, { maxTokens: 600, signal });
  return { g: extractJSON(r.text), usage: r.usage };
}
async function aiTranslate(lang, list, tgt, signal) {
  const user = `把下面的${LANGS[lang] || "外语"}句子逐句翻译成${TARGETS[tgt]}，要自然通顺，按前后文理解。输入是 JSON 数组 [[编号, 原文], …]。\n` +
    `输出 JSON 对象 {"编号": "译文", …}，每个编号都要有。\n\n${JSON.stringify(list)}`;
  const r = await callAI(SYS, user, { maxTokens: 4000, signal, timeout: 120000 });
  try { return { out: extractJSON(r.text), usage: r.usage }; } catch (e) { e.usage = r.usage; throw e; }
}
// 粗估用量：中日韩每字约 1 token，其他语言每 4 个字母约 1 token；输出按同样长度算，再加每批的提示词
function estimateTokens(sents, lang) {
  const chars = sents.reduce((n, s) => n + s.length, 0);
  const perChar = ["ja", "zh", "ko"].includes(lang) ? 1 : 0.3;
  return Math.round(chars * perChar * 2.2 + Math.ceil(sents.length / 20) * 150);
}

// ---------- 翻译任务 ----------
// 只翻译正在读的这一本；按这本书的翻译方式决定翻哪些句子。
// gen：删书、重译、编辑句子、换目标语言、暂停、离开时加一，旧请求返回后发现 gen 变了就丢弃。
const tr = { running: false, gen: 0, ctrl: null, state: "idle", err: "", inflight: new Set(), manual: new Set(), fails: 0 };
function trCancel(state) {
  tr.gen++; tr.ctrl?.abort(); tr.ctrl = null; tr.inflight.clear(); tr.fails = 0;
  if (state) tr.state = state;
  paintAllTr();
}
function trCandidates(b) {
  const id = b.id.slice(3), tgt = settings.target, mode = trModeOf(b);
  if (!needTr(b, tgt)) return [];
  const t = textOf(id); const todo = s => trOf(id, s[0], tgt) == null && !tr.inflight.has(s[0]);
  if (mode === "full") {
    // 从读到的地方往后，再回头翻前面
    const start = Math.max(0, reader.idxOf(reader.topSid));
    return t.s.slice(start).concat(t.s.slice(0, start)).filter(todo);
  }
  if (mode === "manual") return t.s.filter(s => tr.manual.has(s[0]) && todo(s));
  // 按需：屏幕上的句子 + 后面 15 句
  const vis = [...reader.visible].map(sid => reader.idxOf(sid)).filter(i => i >= 0);
  if (!vis.length) return [];
  const a = Math.min(...vis), z = Math.max(...vis) + 15;
  return t.s.slice(a, z + 1).filter(todo);
}
async function translateLoop() {
  if (tr.running) return; tr.running = true;
  try {
    for (;;) {
      if (view.name !== "read") { tr.state = "idle"; break; }
      if (["paused", "error", "budget", "nokey"].includes(tr.state)) break;
      const b = get("rb_" + reader.id); if (!b) break;
      const list = trCandidates(b);
      if (!list.length) { tr.state = "idle"; break; }
      const why = aiReady(); if (why) { tr.state = "nokey"; tr.err = why; break; }
      if (!navigator.onLine) { tr.state = "offline"; break; }
      if (usedTokens(b) >= budgetOf(b)) { tr.state = "budget"; tr.err = `这本书的 AI 用量已到上限（${fmtN(budgetOf(b))} tokens）`; break; }
      // 一次最多 20 句、约 2000 字
      const batch = []; let len = 0;
      for (const [sid, txt] of list) { if (batch.length && (batch.length >= 20 || len + txt.length > 2000)) break; batch.push([sid, txt]); len += txt.length; }
      const gen = tr.gen, id = reader.id, tgt = settings.target, lang = b.data.lang;
      batch.forEach(([sid]) => tr.inflight.add(sid));
      if (tr.state !== "retry") tr.state = "running";
      paintAllTr();
      tr.ctrl = new AbortController();
      try {
        const { out, usage } = await aiTranslate(lang, batch, tgt, tr.ctrl.signal);
        addUsage(id, usage); // 作废的请求也已经花了，照样记用量
        if (gen !== tr.gen || !get("rb_" + id)) continue;
        // 只写仍然存在、原文没变的句子
        const cur = new Map(textOf(id).s.map(s => [s[0], s[1]]));
        const rows = [];
        for (const [sid, txt] of batch) {
          const v = out[sid] ?? out[String(sid)];
          if (typeof v === "string" && cur.get(sid) === txt) rows.push({ kind: "rbx", id: trId(id, tgt, sid), data: { t: v, h: hash(txt) } });
        }
        if (!rows.length) throw Object.assign(new Error("AI 没有返回译文"), { retry: true });
        putMany(rows, 8000); tr.fails = 0; tr.state = "running";
        batch.forEach(([sid]) => tr.manual.delete(sid));
      } catch (e) {
        if (e.usage) addUsage(id, e.usage);
        if (e.cancelled || gen !== tr.gen) continue;
        console.error(e);
        tr.fails++;
        if (e.noKey) { tr.state = "nokey"; tr.err = e.message; break; }
        if (e.retry && tr.fails <= 2 && navigator.onLine) {
          tr.state = "retry"; tr.err = e.message; paintAllTr();
          await sleep(2000 * 3 ** (tr.fails - 1)); // 2 秒、6 秒后各重试一次
          if (gen !== tr.gen) continue;
          batch.forEach(([sid]) => tr.inflight.delete(sid)); continue;
        }
        tr.state = !navigator.onLine ? "offline" : "error"; tr.err = e.message; break;
      } finally { if (gen === tr.gen) batch.forEach(([sid]) => tr.inflight.delete(sid)); }
    }
  } finally { tr.running = false; tr.ctrl = null; paintAllTr(); if (view.name === "home") paintShelfProgress(); }
}
let trTimer = null;
const kickTranslate = (ms = 600) => { clearTimeout(trTimer); trTimer = setTimeout(translateLoop, ms); };
function trResume() { tr.state = "idle"; tr.err = ""; tr.fails = 0; kickTranslate(0); paintAllTr(); }

// ---------- 朗读 ----------
const speech = { on: false, idx: 0, bookId: null, u: null, loop: null, warned: {} };
function voiceFor(lang) {
  const tag = SPEECH_LANG[lang]; if (!tag || !("speechSynthesis" in window)) return null;
  const vs = speechSynthesis.getVoices();
  const norm = v => (v.lang || "").replace("_", "-");
  const chosen = settings.voices[lang] && vs.find(v => v.voiceURI === settings.voices[lang]);
  return chosen || vs.find(v => norm(v) === tag && v.localService) || vs.find(v => norm(v) === tag) || vs.find(v => norm(v).startsWith(lang)) || null;
}
// onDone(ok, err)：ok=true 正常读完；ok=false 出错（err 是原因）；被取消时不回调
function say(text, lang, onDone) {
  if (!("speechSynthesis" in window)) { onDone?.(false, "这个浏览器不支持朗读"); return; }
  const vs = speechSynthesis.getVoices();
  if (vs.length && !voiceFor(lang) && !speech.warned[lang]) { speech.warned[lang] = 1; toast(`这台设备好像没有${LANGS[lang] || ""}的语音，可能读不出来。可在系统设置里下载语音包。`, 4500); }
  const u = new SpeechSynthesisUtterance(text);
  if (SPEECH_LANG[lang]) u.lang = SPEECH_LANG[lang];
  const v = voiceFor(lang); if (v) u.voice = v;
  u.rate = settings.rate || 1;
  u.onend = () => { if (speech.u === u) { speech.u = null; onDone?.(true); } };
  u.onerror = e => { if (speech.u !== u) return; speech.u = null; if (e.error === "interrupted" || e.error === "canceled") return; onDone?.(false, e.error || "未知错误"); };
  speech.u = u; // 留着引用，防止安卓 Chrome 中途回收导致没有 onend
  speechSynthesis.speak(u);
}
function setPlayBtn() {
  const b = $("#play"); if (!b) return;
  b.textContent = speech.on ? "⏸ 暂停" : speech.idx > 0 && speech.bookId === reader.id ? "▶ 继续" : "▶ 全文朗读";
}
function stopSpeech(keepPos) {
  speech.on = false; speech.loop = null; speech.u = null; try { speechSynthesis.cancel(); } catch {}
  $$(".sent.playing").forEach(e => e.classList.remove("playing"));
  if (!keepPos) { speech.idx = 0; speech.bookId = null; }
  setPlayBtn();
}
function speakOne(sid, loop) {
  stopSpeech();
  const s = reader.sent.get(sid); if (!s) return;
  const el = rowEl(sid); el?.classList.add("playing");
  if (loop) speech.loop = sid;
  const go = () => say(s[1], reader.lang, (ok, err) => {
    if (ok && speech.loop === sid) return setTimeout(() => { if (speech.loop === sid) go(); }, 400);
    el?.classList.remove("playing"); speech.loop = null;
    if (!ok) toast("朗读出错：" + err, 3500);
  });
  go();
}
function playFrom(idx) {
  stopSpeech(true); speech.on = true; speech.bookId = reader.id; speech.idx = Math.max(0, idx);
  setPlayBtn();
  const id = reader.id;
  const next = () => {
    if (!speech.on || reader.id !== id || view.name !== "read") return;
    $$(".sent.playing").forEach(e => e.classList.remove("playing"));
    if (speech.idx >= reader.order.length) { stopSpeech(); toast("读完了"); return; }
    const sid = reader.order[speech.idx];
    ensureRendered(speech.idx);
    const el = rowEl(sid);
    if (el) { el.classList.add("playing"); if (settings.follow) el.scrollIntoView({ block: "center", behavior: "smooth" }); }
    say(reader.sent.get(sid)[1], reader.lang, (ok, err) => {
      if (!speech.on) return;
      if (!ok) { speech.on = false; setPlayBtn(); $$(".sent.playing").forEach(e => e.classList.remove("playing")); toast(`朗读出错（${err}），已暂停。点 ▶ 继续重试`, 4000); return; }
      speech.idx++; next();
    });
  };
  next();
}

// ---------- 页面 ----------
const view = { name: "", id: null };
function setBar(title, back) {
  $("#title").textContent = title;
  const b = $("#back"); b.style.visibility = back ? "visible" : "hidden"; b.onclick = back ? () => { location.hash = back; } : null;
  document.documentElement.style.setProperty("--bar-h", $("#bar").offsetHeight + "px");
}
function setTab(t) { $$("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
function menu(title, buttons) {
  const m = document.createElement("div"); m.className = "menu";
  m.innerHTML = `<div class="box">${title ? `<div class="muted">${esc(title)}</div>` : ""}${buttons.map((b, i) => `<button class="${b.cls || "secondary"}" data-i="${i}">${esc(b.label)}</button>`).join("")}<button class="ghost" data-i="-1">取消</button></div>`;
  m.onclick = e => { const i = e.target.closest("button")?.dataset.i; if (e.target === m || i != null) { m.remove(); if (i != null && i >= 0) buttons[i].fn(); } };
  document.body.appendChild(m);
}

// 书架
function readPct(id) {
  const p = get("rbp_" + id)?.data; const s = textOf(id).s; const n = s.length; if (!p || n <= 1) return 0;
  const i = s.findIndex(x => x[0] === p.sid);
  const idx = i >= 0 ? i : Math.min(p.idx ?? 0, n - 1);
  return Math.round(idx / (n - 1) * 100);
}
function homeView() {
  setBar("书读"); setTab("home");
  const list = books();
  $("#view").innerHTML = (list.length ? list.map(b => {
    const id = b.id.slice(3); const d = b.data;
    return `<div class="card book-row" data-id="${id}"><a class="book" href="#/read/${id}"><h3><span class="lang">${esc(LANGS[d.lang] || d.lang)}</span>${esc(d.title)}${d.localOnly ? `<span class="lang" title="只存在这台设备">本机</span>` : ""}</h3>
      <div class="muted">${fmtN(d.n)} 句 · 读到 <b class="rp"></b> · <span class="trp"></span>${d.openedAt ? " · " + fmtDate(d.openedAt) : ""}</div><div class="bar-mini" title="读到的位置（不代表已掌握）"><div></div></div></a>
      <button class="more-btn" aria-label="更多">⋯</button></div>`;
  }).join("") : `<div class="empty">书架是空的<br><br><a class="btn" href="#/import">导入文章</a></div>`) +
    (!sbUser && sb ? `<p class="muted" style="text-align:center">没有登录，文章只存在这台设备。<a href="#/settings">登录</a>后和其他设备同步。</p>` : "");
  $$(".book-row .more-btn").forEach(btn => btn.onclick = () => bookMenu(btn.closest(".book-row").dataset.id));
  paintShelfProgress();
}
function bookMenu(id) {
  const b = get("rb_" + id); if (!b) return;
  const tgt = settings.target;
  menu(`${b.data.title} · 已用 AI ${fmtN(usedTokens(b))} tokens（${fmtN(b.data.usage?.req || 0)} 次请求，用量上限 ${fmtN(budgetOf(b))}）`, [
    { label: "改名", fn: () => { const t = prompt("新名字", b.data.title); if (t?.trim()) { put("rb", b.id, { ...get(b.id).data, title: t.trim() }); homeView(); } } },
    { label: `翻译方式：${TR_MODES[trModeOf(b)][0]}（点此更改）`, fn: () => pickTrMode(id) },
    { label: `清除${TARGETS[tgt]}译文和查词记录`, fn: () => {
      if (!confirm("清除后再翻译会再次消耗 AI 额度，确定？")) return;
      trCancel(); remove(idsOfBook(id, ["rbx_", "rbg_"]).filter(k => k.startsWith(`rbx_${id}_${tgt}_`) || k.startsWith(`rbg_${id}_${tgt}_`)));
      toast("已清除"); homeView();
    } },
    { label: "删除", cls: "danger", fn: () => { if (!confirm(`删除「${b.data.title}」和它的译文、查词记录？`)) return; trCancel(); remove(idsOfBook(id)); homeView(); } },
  ]);
}
function pickTrMode(id) {
  const b = get("rb_" + id); if (!b) return;
  menu("翻译方式", Object.entries(TR_MODES).map(([k, [name, desc]]) => ({ label: `${k === trModeOf(b) ? "✓ " : ""}${name}：${desc}`, fn: () => {
    if (k === "full" && !confirmFull(id)) return;
    put("rb", b.id, { ...get(b.id).data, trMode: k }); trCancel("idle");
    if (view.name === "read") { paintAllTr(); kickTranslate(); } else homeView();
  } })));
}
function confirmFull(id) {
  const b = get("rb_" + id); const tgt = settings.target;
  const left = textOf(id).s.filter(s => trOf(id, s[0], tgt) == null).map(s => s[1]);
  if (!left.length) return true;
  return confirm(fullMsg(left, b.data.lang, budgetOf(b)));
}
const fullMsg = (sents, lang, budget) => `全文翻译：还有 ${fmtN(sents.length)} 句要翻译。\n预计用量约 ${fmtN(estimateTokens(sents, lang))} tokens（粗略估计，实际以服务商返回的用量和账单为准）。\n模型：${PROVIDERS[curProv()].name} · ${aiModel()}。书读不知道这个模型的单价，费用请按服务商价格计算。\n每本书用量上限 ${fmtN(budget)} tokens，到了会自动停。\n\n确定开始？`;
function paintShelfProgress() {
  if (view.name !== "home") return;
  for (const row of $$(".book-row")) {
    const id = row.dataset.id; const b = get("rb_" + id); if (!b) continue;
    const n = textOf(id).s.length || b.data.n; const pct = readPct(id);
    $(".rp", row).textContent = pct + "%";
    $(".bar-mini div", row).style.width = pct + "%";
    const mode = trModeOf(b);
    $(".trp", row).textContent = sameLang(b.data.lang, settings.target) ? "无需翻译" : mode === "none" ? "只看原文" : `译文 ${fmtN(trCount(id))}/${fmtN(n)}（${TR_MODES[mode][0]}）`;
  }
}

// 导入
function importView() {
  setBar("导入文章", "#/"); setTab("import");
  $("#view").innerHTML = `<div class="card importbox">
    <label>选文件（.txt / .docx / .md，最大 20 MB）</label>
    <input type="file" id="file" accept=".txt,.text,.md,.docx,.csv,.srt,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document">
    <div id="encrow" style="display:none"><label>文字编码（预览是乱码就换一个）</label><select id="enc">${Object.entries(ENCODINGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
    <label>或者直接粘贴文字</label>
    <textarea id="paste" placeholder="把文章粘贴到这里" style="font-family:inherit;font-size:15px"></textarea>
    <div id="pvbox" style="display:none"><label>预览（开头部分）</label><div id="pv" class="preview"></div></div>
    <label>标题</label><input id="ttl" placeholder="不填就用第一句">
    <label>语言</label>
    <select id="lang"><option value="auto">自动识别</option>${Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
    <p class="muted" id="det"></p>
    <label>翻译方式</label>
    <select id="trmode">${Object.entries(TR_MODES).map(([k, [n, d]]) => `<option value="${k}" ${k === settings.trMode ? "selected" : ""}>${n}：${d}</option>`).join("")}</select>
    <label class="chk" style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" id="localonly" style="width:auto"> 只保存在这台设备（不上传到云端）</label>
    <button id="go" style="width:100%;margin-top:12px">导入并开始阅读</button>
  </div>
  <p class="muted">老式 .doc 请先在 Word 里另存为 .docx；PDF 请复制文字后粘贴。<br>文章默认会同步到你的云端账号（只有你能看到）。用 AI 释义和翻译时，用到的句子会发给你在设置里选的 AI 服务商。</p>`;
  let file = null; // { kind, bytes, enc, text, name }
  const curText = () => file ? file.text : $("#paste").value;
  const refresh = () => {
    const t = curText();
    $("#det").textContent = t.trim() ? `识别为：${LANGS[detectLang(t)]}，约 ${fmtN(t.length)} 字` : "";
    $("#pvbox").style.display = file ? "" : "none";
    if (file) $("#pv").textContent = t.slice(0, 400) + (t.length > 400 ? "…" : "");
  };
  $("#file").onchange = async e => {
    const f = e.target.files[0]; file = null; $("#encrow").style.display = "none"; if (!f) return refresh();
    $("#det").textContent = "读取中…";
    try {
      file = { ...(await readFile(f)), name: f.name.replace(/\.[^.]+$/, "") };
      if (file.kind === "text") { $("#encrow").style.display = ""; $("#enc").value = file.enc; }
      if (!$("#ttl").value) $("#ttl").value = file.name;
      $("#paste").value = "";
    } catch (err) { file = null; toast(err.message, 4500); e.target.value = ""; }
    refresh();
  };
  $("#enc").onchange = e => { if (!file?.bytes) return; try { file.text = decodeAs(file.bytes, e.target.value); file.enc = e.target.value; } catch { toast("这个编码读不了"); } refresh(); };
  $("#paste").oninput = () => { file = null; $("#file").value = ""; $("#encrow").style.display = "none"; refresh(); };
  $("#go").onclick = async () => {
    const btn = $("#go"); if (btn.disabled) return;
    const text = curText();
    if (!text.trim()) return toast("先选文件或粘贴文字");
    const sel = $("#lang").value; const lang = sel === "auto" ? detectLang(text) : sel;
    let trMode = $("#trmode").value;
    btn.disabled = true; btn.textContent = "处理中…";
    try {
      if (trMode === "full" && lang !== settings.target) {
        const sents = (await splitSentences(text, lang)).map(s => s[0]);
        if (!confirm(fullMsg(sents, lang, settings.budget) + "\n（选「取消」改为按需翻译）")) trMode = "ondemand";
      }
      const id = await createBook({ title: $("#ttl").value.trim(), text, lang, src: file ? file.kind : "paste", trMode, localOnly: $("#localonly").checked },
        p => { btn.textContent = `处理中… ${Math.round(p * 100)}%`; });
      toast("导入完成"); location.hash = "#/read/" + id;
    } catch (err) { console.error(err); toast("导入失败：" + (err.message || err), 4500); btn.disabled = false; btn.textContent = "导入并开始阅读"; }
  };
}

// 阅读（分段渲染：只保留当前位置附近最多 400 句的 DOM）
const WIN = { first: 120, step: 100, max: 400 };
const reader = {
  id: null, lang: "", sent: new Map(), order: [], pos: new Map(), toks: new Map(), io: null, sio: null, topSid: null, selSid: null, sel: null,
  visible: new Set(), a: 0, b: 0, posTimer: null, v: 0,
  idxOf(sid) { return sid == null ? -1 : this.pos.get(sid) ?? -1; },
};
const rowEl = sid => $(`.sent[data-sid="${sid}"]`);
function readView(id) {
  const b = get("rb_" + id);
  if (!b) { $("#view").innerHTML = `<div class="empty">找不到这篇文章（可能还在同步）</div>`; setBar("书读", "#/"); return; }
  document.body.classList.add("reading");
  setBar(b.data.title, "#/");
  put("rb", b.id, { ...b.data, openedAt: Date.now() }, 15000);
  clearTimeout(reader.posTimer);
  Object.assign(reader, { id, lang: b.data.lang, toks: new Map(), sel: null, selSid: null, topSid: null, visible: new Set() });
  tr.manual.clear(); trCancel("idle"); tr.err = "";
  if (speech.bookId !== id) stopSpeech();
  $("#view").innerHTML = `<div class="rtools">
      <button id="play">▶ 全文朗读</button>
      <button id="close" class="secondary">收起</button>
      <button id="trtoggle" class="ghost small" title="显示/隐藏译文">译</button>
      <span class="grow" id="rstat"></span>
    </div><div id="sents" class="${settings.showTr ? "" : "hide-tr"}"></div>`;
  $("#play").onclick = () => {
    if (speech.on) { stopSpeech(true); return; }
    const from = speech.bookId === reader.id && speech.idx > 0 ? speech.idx : Math.max(0, reader.idxOf(reader.selSid ?? reader.topSid));
    playFrom(from);
  };
  $("#close").onclick = () => { location.hash = "#/"; };
  $("#trtoggle").onclick = () => { settings.showTr = !settings.showTr; saveSettings(); $("#sents").classList.toggle("hide-tr", !settings.showTr); };
  loadText();
  const p = get("rbp_" + id)?.data;
  let start = 0;
  if (p) { const i = reader.idxOf(p.sid); start = i >= 0 ? i : Math.max(0, Math.min(p.idx ?? 0, reader.order.length - 1)); }
  renderWindow(start);
  rowEl(reader.order[start])?.scrollIntoView({ block: "start" });
  reader.topSid = reader.order[start];
  setPlayBtn(); paintStatus();
  kickTranslate(300);
}
function loadText() {
  const t = textOf(reader.id);
  reader.sent = new Map(t.s.map(x => [x[0], x])); reader.order = t.s.map(x => x[0]);
  reader.pos = new Map(reader.order.map((sid, i) => [sid, i])); reader.v = t.v || 0;
}
function rowHTML(sid) {
  const [, txt, p] = reader.sent.get(sid);
  return `<div class="sent${p ? " para" : ""}" data-sid="${sid}">
      <div class="ops"><button class="say" aria-label="朗读这句">🔊</button><button class="smore" aria-label="更多">⋯</button></div>
      <div class="rd"></div><div class="src">${esc(txt)}</div><div class="gl"></div><div class="tr"></div></div>`;
}
function renderWindow(center) {
  const n = reader.order.length;
  reader.a = Math.max(0, Math.min(center - 20, n - WIN.first)); reader.b = Math.min(n, reader.a + WIN.first);
  reader.toks = new Map(); reader.visible = new Set();
  const box = $("#sents");
  box.innerHTML = `<div id="top-sent" class="sentinel"></div>${reader.order.slice(reader.a, reader.b).map(rowHTML).join("")}<div id="bot-sent" class="sentinel"></div>`;
  reader.io?.disconnect(); reader.sio?.disconnect();
  // 被顶部工具栏挡住的部分不算"看得到"，这样记下的位置和恢复的位置一致
  const headH = ($("#bar")?.offsetHeight || 52) + ($(".rtools")?.offsetHeight || 54) + 8;
  document.documentElement.style.setProperty("--head-h", headH + "px");
  reader.io = new IntersectionObserver(ents => {
    for (const e of ents) { const sid = Number(e.target.dataset.sid); if (e.isIntersecting) { reader.visible.add(sid); tokenizeRow(sid); } else reader.visible.delete(sid); }
    onVisibleChange();
  }, { rootMargin: `-${headH}px 0px 0px 0px` });
  reader.sio = new IntersectionObserver(ents => { for (const e of ents) if (e.isIntersecting) { if (e.target.id === "bot-sent") growDown(); else growUp(); } }, { rootMargin: "1200px 0px" });
  $$(".sent", box).forEach(el => { reader.io.observe(el); paintTr(Number(el.dataset.sid)); });
  reader.sio.observe($("#top-sent")); reader.sio.observe($("#bot-sent"));
  box.onclick = onSentClick;
}
function addRows(from, to, where) {
  const frag = document.createElement("div"); frag.innerHTML = reader.order.slice(from, to).map(rowHTML).join("");
  const els = [...frag.children];
  if (where === "end") $("#bot-sent").before(...els); else $("#top-sent").after(...els);
  els.forEach(el => { reader.io.observe(el); paintTr(Number(el.dataset.sid)); });
}
function dropRow(el) { const sid = Number(el.dataset.sid); reader.io.unobserve(el); reader.visible.delete(sid); reader.toks.delete(sid); el.remove(); }
// 在上面加/删 DOM 时，按住屏幕上的一句不让画面跳
function keepAnchor(fn) {
  const anchor = [...reader.visible].map(s => rowEl(s)).find(Boolean) || $(".sent", $("#sents"));
  const before = anchor?.getBoundingClientRect().top;
  fn();
  if (anchor?.isConnected) window.scrollBy(0, anchor.getBoundingClientRect().top - before);
}
function growDown() {
  const n = reader.order.length; if (reader.b >= n) return;
  const nb = Math.min(n, reader.b + WIN.step); addRows(reader.b, nb, "end"); reader.b = nb;
  if (reader.b - reader.a > WIN.max) keepAnchor(() => { const cut = reader.b - reader.a - WIN.max; $$(".sent", $("#sents")).slice(0, cut).forEach(dropRow); reader.a += cut; });
}
function growUp() {
  if (reader.a <= 0) return;
  const na = Math.max(0, reader.a - WIN.step);
  keepAnchor(() => { addRows(na, reader.a, "start"); reader.a = na; });
  if (reader.b - reader.a > WIN.max) { const els = $$(".sent", $("#sents")).slice(WIN.max); els.forEach(dropRow); reader.b -= els.length; }
}
function ensureRendered(idx) {
  if (idx >= reader.a && idx < reader.b) return;
  renderWindow(idx); rowEl(reader.order[idx])?.scrollIntoView({ block: "center" });
}
function refreshReaderData() {
  if (view.name !== "read") return;
  if (!get("rb_" + reader.id)) { location.hash = "#/"; return; }
  const t = textOf(reader.id);
  if ((t.v || 0) !== reader.v || t.s.length !== reader.order.length) {
    const keep = Math.max(0, reader.idxOf(reader.topSid)); trCancel("idle"); stopSpeech(); reader.sel = null; loadText();
    const i = Math.min(keep, reader.order.length - 1); renderWindow(i); rowEl(reader.order[i])?.scrollIntoView({ block: "start" });
  } else paintAllTr();
  paintStatus(); kickTranslate();
}
// 每句译文栏的状态：有译文 / 翻译中 / 重试中 / 排队 / 点此翻译 / 暂停 / 出错 / 离线 / 没有 Key / 到达上限 / 不需要
function trPlaceholder(sid) {
  const b = get("rb_" + reader.id); if (!b || !needTr(b)) return "";
  const mode = trModeOf(b);
  if (tr.inflight.has(sid)) return tr.state === "retry" ? "翻译失败，正在重试…" : "翻译中…";
  if (tr.state === "nokey") return "（" + (tr.err || "需要 AI Key") + "）";
  if (tr.state === "offline") return "（离线，联网后继续翻译）";
  if (tr.state === "budget") return "（这本书的 AI 用量已到上限，点此处理）";
  if (tr.state === "error") return "（翻译出错，点此重试）";
  if (tr.state === "paused") return "（翻译已暂停，点此继续）";
  if (mode === "manual") return tr.manual.has(sid) ? "排队中…" : "（点此翻译这句）";
  return reader.visible.has(sid) || tr.state === "running" ? "等待翻译…" : "";
}
function paintTr(sid) {
  const el = rowEl(sid); if (!el) return;
  const box = $(".tr", el); const v = trOf(reader.id, sid);
  if (v != null) { box.textContent = v; box.classList.remove("wait"); }
  else { box.textContent = trPlaceholder(sid); box.classList.add("wait"); }
}
function paintAllTr() { if (view.name !== "read") return; $$(".sent").forEach(el => paintTr(Number(el.dataset.sid))); paintStatus(); }
function paintStatus() {
  const el = $("#rstat"); if (!el) return;
  const b = get("rb_" + reader.id); if (!b) return;
  const n = reader.order.length; const pos = reader.idxOf(reader.topSid) + 1;
  let s = `${fmtN(Math.max(pos, 1))}/${fmtN(n)} 句`;
  if (needTr(b)) {
    const st = { running: "翻译中", retry: "重试中", paused: "已暂停", error: "出错", offline: "离线", nokey: "没有 Key", budget: "已到上限" }[tr.state] || TR_MODES[trModeOf(b)][0];
    s += ` · 译 ${fmtN(trCount(reader.id))} · <a href="#" id="trctl">${st}</a>`;
  }
  el.innerHTML = s; el.title = tr.err || "";
  const c = $("#trctl");
  if (c) c.onclick = e => { e.preventDefault(); trControl(); };
}
function trControl() {
  const b = get("rb_" + reader.id); if (!b) return;
  const btns = [];
  if (tr.state === "running" || tr.state === "retry") btns.push({ label: "暂停翻译", fn: () => trCancel("paused") });
  if (["paused", "error", "offline"].includes(tr.state)) btns.push({ label: "继续翻译", fn: trResume });
  if (tr.state === "budget") btns.push({ label: `把这本书的上限提高到 ${fmtN(budgetOf(b) * 2)} tokens 并继续`, fn: () => { put("rb", b.id, { ...get(b.id).data, budget: budgetOf(b) * 2 }); trResume(); } });
  if (tr.state === "nokey") btns.push({ label: "去设置填 Key", fn: () => { location.hash = "#/settings"; } });
  btns.push({ label: `翻译方式：${TR_MODES[trModeOf(b)][0]}（更改）`, fn: () => pickTrMode(reader.id) });
  menu((tr.err ? tr.err + " · " : "") + `这本书已用 AI ${fmtN(usedTokens(b))} / ${fmtN(budgetOf(b))} tokens`, btns);
}
let tokQueue = Promise.resolve();
function tokenizeRow(sid) {
  if (reader.toks.has(sid)) return;
  const s = reader.sent.get(sid); if (!s) return;
  reader.toks.set(sid, null);
  const id = reader.id, lang = reader.lang;
  // 一句一句排队分词，不同时开很多个
  tokQueue = tokQueue.then(async () => {
    if (reader.id !== id || reader.sent.get(sid) !== s || !rowEl(sid)) { if (reader.toks.get(sid) === null) reader.toks.delete(sid); return; }
    try {
      const toks = await tokenize(s[1], lang);
      if (reader.id !== id || reader.sent.get(sid) !== s) return;
      const el = rowEl(sid); if (!el) { reader.toks.delete(sid); return; }
      reader.toks.set(sid, toks);
      $(".src", el).innerHTML = toks.map((t, i) => t.w ? `<span class="t" data-i="${i}">${esc(t.t)}</span>` : esc(t.t)).join("");
      if (reader.sel?.sid === sid) markSel();
    } catch (e) { console.error(e); reader.toks.delete(sid); toast(e.message || "分词失败", 3000); }
  });
}
function markSel() {
  $$(".t.on").forEach(e => e.classList.remove("on"));
  if (!reader.sel) return;
  $(`.t[data-i="${reader.sel.i}"]`, rowEl(reader.sel.sid))?.classList.add("on");
}
function onSentClick(e) {
  const row = e.target.closest(".sent"); if (!row) return;
  const sid = Number(row.dataset.sid);
  reader.selSid = sid;
  if (e.target.closest(".say")) return speakOne(sid);
  if (e.target.closest(".smore")) return sentMenu(sid);
  if (e.target.closest(".addv")) {
    const sel = reader.sel; if (!sel || sel.sid !== sid) return;
    const tok = reader.toks.get(sid)?.[sel.i]; if (!tok) return;
    return addVocab(tok, get(glId(reader.id, settings.target, sid, tok.start))?.data, reader.sent.get(sid)[1], e.target.closest(".addv"));
  }
  if (e.target.closest(".tr.wait")) return trTap(sid);
  const tEl = e.target.closest(".t");
  if (!tEl) { if (e.target.closest(".src,.tr,.rd")) speakOne(sid); return; }
  const i = Number(tEl.dataset.i); const tok = reader.toks.get(sid)?.[i]; if (!tok) return;
  reader.sel = { sid, i }; markSel();
  showGloss(sid, tok);
}
// 点了还没有译文的译文栏
function trTap(sid) {
  const b = get("rb_" + reader.id); if (!b || !needTr(b)) return speakOne(sid);
  if (tr.state === "nokey") { location.hash = "#/settings"; return; }
  if (["paused", "error", "offline"].includes(tr.state)) return trResume();
  if (tr.state === "budget") return trControl();
  if (trModeOf(b) === "manual") { tr.manual.add(sid); paintTr(sid); kickTranslate(0); }
}
// 加入单词本：和刷题 App 的「单词本」是同一个题库（deck vocabulary-book，卡片 id vocab_<词>）
const VOCAB_DECK_ID = "vocabulary-book";
const vocabTerm = (tok, g) => String(g?.base || tok.base || tok.t).normalize("NFC").replace(/\s+/g, " ").trim();
function addVocab(tok, g, sentence, btn) {
  const term = vocabTerm(tok, g);
  if (!term || term.length > 120) return toast("这个词不能加入");
  const id = "vocab_" + encodeURIComponent(term);
  if (get(id)) { toast("已在单词本"); return; }
  const list = [];
  if (!get(VOCAB_DECK_ID)) list.push({ kind: "deck", id: VOCAB_DECK_ID, data: { name: "单词本", subject: "词汇", newPerDay: 20, sessionSize: 20 } });
  const r = g?.r || tok.r || "";
  list.push({ kind: "card", id, data: { type: "flash", q: term, a: [r, g?.pos ? `【${g.pos}】` : "", g?.def || ""].filter(Boolean).join(" "), note: sentence, deckId: VOCAB_DECK_ID, order: Date.now(), from: "书读" } });
  putMany(list);
  if (btn) { btn.textContent = "已在单词本"; btn.disabled = true; }
  toast("已加入单词本（刷题 App 里可以背）");
}
function glossHTML(tok, g, loading) {
  const inBook = !!get("vocab_" + encodeURIComponent(vocabTerm(tok, g)));
  return `<button class="addv small ghost" ${inBook ? "disabled" : ""}>${inBook ? "已在单词本" : "＋单词本"}</button><span class="w">${esc(g?.base && g.base !== tok.t ? `${tok.t}（${g.base}）` : tok.t)}</span>` +
    (g?.pos ? `<span class="pos">${esc(g.pos)}</span>` : !g && tok.pos ? `<span class="pos">${esc(tok.pos.split(",")[0])}</span>` : "") +
    (loading ? `<span class="muted"> 查询中…</span>` : esc(g?.def || "")) + (g?.note ? `<span class="gnote">${esc(g.note)}</span>` : "") +
    (g?.ai ? `<span class="gnote ai-mark">AI 生成，可能不准确</span>` : "");
}
const glossInflight = new Map(); // 同一个词同时只发一个请求
async function showGloss(sid, tok) {
  // 发请求时就把书、句、词位置、原文、目标语言固定下来
  const id = reader.id, tgt = settings.target, s = reader.sent.get(sid), lang = reader.lang;
  const key = glId(id, tgt, sid, tok.start);
  const row = rowEl(sid); if (!row) return;
  const rd = $(".rd", row), gl = $(".gl", row);
  const cached = get(key)?.data;
  rd.textContent = tok.r || cached?.r || "";
  if (cached && cached.h === hash(s[1])) { gl.innerHTML = glossHTML(tok, cached); return; }
  gl.innerHTML = glossHTML(tok, null, true);
  const stillHere = () => view.name === "read" && reader.id === id && reader.sel?.sid === sid && reader.toks.get(sid)?.[reader.sel.i]?.start === tok.start && settings.target === tgt;
  try {
    let p = glossInflight.get(key);
    if (!p) {
      p = (async () => {
        const { g, usage } = await aiGloss(lang, s[1], tok, tgt);
        addUsage(id, usage);
        // 书还在、这句原文没变，才保存
        if (!get("rb_" + id) || textOf(id).s.find(x => x[0] === sid)?.[1] !== s[1]) return null;
        const rec = { w: tok.t, r: tok.r || String(g.reading || ""), pos: String(g.pos || ""), base: String(g.base || ""), def: String(g.def || ""), note: String(g.note || ""), h: hash(s[1]), ai: 1 };
        put("rbg", key, rec, 8000);
        return rec;
      })().finally(() => glossInflight.delete(key));
      glossInflight.set(key, p);
    }
    const rec = await p;
    if (rec && stillHere()) { const r2 = rowEl(sid); if (r2) { $(".rd", r2).textContent = rec.r; $(".gl", r2).innerHTML = glossHTML(tok, rec); } }
  } catch (err) {
    if (!stillHere()) return;
    const r2 = rowEl(sid); if (!r2) return;
    $(".gl", r2).innerHTML = `<span class="w">${esc(tok.t)}</span> <span class="muted">${err.noKey ? `<a href="#/settings">${esc(err.message)}</a>` : esc(err.message) + "（再点一次重试）"}</span>`;
  }
}
// 句子菜单：朗读 / 翻译 / 合并 / 拆开
function sentMenu(sid) {
  const idx = reader.idxOf(sid); const s = reader.sent.get(sid);
  const btns = [{ label: "朗读这句", fn: () => speakOne(sid) }, { label: "循环朗读这句（点别的句子或 🔊 停止）", fn: () => speakOne(sid, true) }, { label: "从这句开始全文朗读", fn: () => playFrom(idx) }];
  const b = get("rb_" + reader.id);
  if (b && needTr(b) && trOf(reader.id, sid) == null) btns.push({ label: "翻译这句", fn: () => { tr.manual.add(sid); if (["paused", "error"].includes(tr.state)) trResume(); else kickTranslate(0); paintTr(sid); } });
  if (idx < reader.order.length - 1) btns.push({ label: "和下一句合并", fn: () => mergeNext(sid) });
  if (reader.sel?.sid === sid && reader.sel.i > 0) btns.push({ label: `在「${reader.toks.get(sid)[reader.sel.i].t}」前拆成两句`, fn: () => splitAt(sid, reader.toks.get(sid)[reader.sel.i].start) });
  else btns.push({ label: "拆成两句（先点要断开处后面的词）", fn: () => toast("先点一下第二句开头的那个词，再点 ⋯") });
  menu(s[1].slice(0, 40), btns);
}
// 编辑句子：新句子用新 id；删掉旧句子的译文和查词记录；作废在途翻译
function editText(fn) {
  const id = reader.id; const t = textOf(id); const s = t.s.map(x => x.slice()); let nx = t.nx ?? s.length;
  const before = new Set(s.map(x => x[0]));
  let keepSid = null;
  fn(s, () => nx++, k => { keepSid = k; });
  const after = new Set(s.map(x => x[0]));
  const gone = new Set([...before].filter(x => !after.has(x)).map(String));
  if (!gone.size) return;
  trCancel("idle"); stopSpeech(); reader.sel = null;
  putMany([{ kind: "rbt", id: "rbt_" + id, data: { s, nx, v: (t.v || 0) + 1 } }, { kind: "rb", id: "rb_" + id, data: { ...get("rb_" + id).data, n: s.length } }]);
  // rbx_<书>_<语言>_<句> / rbg_<书>_<语言>_<句>_<位置>：第 4 段是句 id
  remove(idsOfBook(id, ["rbx_", "rbg_"]).filter(k => gone.has(k.split("_")[3])));
  loadText();
  const i = Math.max(0, reader.idxOf(keepSid));
  renderWindow(i); rowEl(reader.order[i])?.scrollIntoView({ block: "start" });
  reader.topSid = reader.order[i]; savePos();
  paintStatus(); kickTranslate();
}
function mergeNext(sid) {
  editText((s, newId, keep) => {
    const i = s.findIndex(x => x[0] === sid); if (i < 0 || i >= s.length - 1) return;
    const sep = /[a-z0-9,.;:!?"')]$/i.test(s[i][1]) && ["en", "fr", "de", "es", "ru", "ko", "other"].includes(reader.lang) ? " " : "";
    const id = newId(); keep(id);
    s.splice(i, 2, [id, s[i][1] + sep + s[i + 1][1], s[i][2]]);
  });
}
function splitAt(sid, pos) {
  editText((s, newId, keep) => {
    const i = s.findIndex(x => x[0] === sid); if (i < 0) return;
    const a = s[i][1].slice(0, pos).trim(), b = s[i][1].slice(pos).trim(); if (!a || !b) return;
    const id1 = newId(), id2 = newId(); keep(id1);
    s.splice(i, 1, [id1, a, s[i][2]], [id2, b, 0]);
  });
}
// 记住读到哪里（用屏幕上最靠上的那句）
function onVisibleChange() {
  if (view.name !== "read") return;
  let best = -1; for (const sid of reader.visible) { const i = reader.idxOf(sid); if (i >= 0 && (best < 0 || i < best)) best = i; }
  if (best < 0) return;
  if (tr.state === "idle" || tr.state === "running") kickTranslate(400);
  const sid = reader.order[best];
  if (sid === reader.topSid) return;
  reader.topSid = sid; paintStatus();
  clearTimeout(reader.posTimer); const id = reader.id;
  reader.posTimer = setTimeout(() => savePos(id), 800);
}
function savePos(id = reader.id) {
  clearTimeout(reader.posTimer);
  if (id !== reader.id || reader.topSid == null || !get("rb_" + id)) return;
  const idx = reader.idxOf(reader.topSid);
  const cur = get("rbp_" + id)?.data; if (cur?.sid === reader.topSid && cur?.idx === idx) return;
  put("rbp", "rbp_" + id, { sid: reader.topSid, idx, at: Date.now() }, 20000);
}

// 设置
function settingsView() {
  setBar("设置"); setTab("settings");
  const p = curProv(); const P = PROVIDERS[p]; const src = keySrc(p); const hasSc = !!scKey(p);
  $("#view").innerHTML = `
  <div class="section-title">AI（释义和译文）</div>
  <div class="card">
    <label class="chk" style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" id="aion" style="width:auto" ${settings.aiOn ? "checked" : ""}> 使用 AI（关掉后不会发任何 AI 请求）</label>
    <label>用哪家</label><select id="prov">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === p ? "selected" : ""}>${v.name}</option>`).join("")}</select>
    ${hasSc ? `<label>Key 来源</label><select id="ksrc"><option value="own" ${src === "own" ? "selected" : ""}>自己填</option><option value="inherit" ${src === "inherit" ? "selected" : ""}>沿用刷题 App 里的 Key（${maskKey(scKey(p))}）</option></select>` : ""}
    ${p === "custom" ? `<label>接口地址（Base URL，必须 https）</label><input id="base" value="${esc(settings.customBase)}" placeholder="https://…/v1">` : ""}
    <div id="ownkey" style="${src === "inherit" && hasSc ? "display:none" : ""}"><label>API Key</label><input id="key" type="password" value="${esc(settings.keys[p] || "")}" placeholder="${esc(P.keyHint)}" autocomplete="off"></div>
    <label>模型</label><input id="model" list="models" value="${esc(settings.models[p] || "")}" placeholder="${esc(aiModel(p))}">
    <datalist id="models">${P.models.map(m => `<option value="${m}">`).join("")}</datalist>
    <label>译文和释义用什么语言</label><select id="target">${Object.entries(TARGETS).map(([k, v]) => `<option value="${k}" ${k === settings.target ? "selected" : ""}>${v}</option>`).join("")}</select>
    <label>新导入文章的默认翻译方式</label><select id="trmode">${Object.entries(TR_MODES).map(([k, [n]]) => `<option value="${k}" ${k === settings.trMode ? "selected" : ""}>${n}</option>`).join("")}</select>
    <label>每本书 AI 用量上限（tokens，到了自动停）</label><input id="budget" type="number" min="1000" step="10000" value="${settings.budget}">
    <div class="row" style="margin-top:10px"><button id="ai-save">保存</button><button id="ai-test" class="secondary">测试一下</button></div>
    <p class="muted" id="ai-eff"></p>
    <p class="muted" id="ai-msg">Key 只存在这台设备的浏览器里。「测试一下」只发一个很小的请求。</p>
  </div>
  <div class="section-title">阅读和朗读</div>
  <div class="card">
    <div class="kv"><span>文字大小</span><input type="range" id="size" min="14" max="30" value="${settings.size}"><b id="size-v">${settings.size}</b></div>
    <div class="kv"><span>朗读速度</span><input type="range" id="rate" min="0.5" max="1.5" step="0.1" value="${settings.rate}"><b id="rate-v">${settings.rate}</b></div>
    <label class="chk" style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" id="follow" style="width:auto" ${settings.follow ? "checked" : ""}> 全文朗读时自动滚到正在读的句子</label>
    <div id="voices"></div>
    <button id="test-say" class="secondary small" style="margin-top:8px">试听</button>
  </div>
  <div class="section-title">云同步</div>
  <div class="card">${!sb ? `<p class="muted">云同步没有配置。</p>` : sbUser ? `<p>已登录：${esc(sbUser.email)}</p><div class="row"><button id="sync" class="secondary">立即同步</button><button id="logout" class="ghost">退出登录</button></div>` :
    `<p class="muted">用刷题 App 的同一个账号登录。</p><label>邮箱</label><input id="em" type="email" autocomplete="username"><label>密码</label><input id="pw" type="password" autocomplete="current-password"><button id="login" style="width:100%;margin-top:10px">登录</button>`}
    <p class="muted">换账号登录时，这台设备上的数据会换成新账号的；上一个账号还没上传的改动会先收好，那个账号再登录时放回去。</p></div>
  <p class="muted" style="text-align:center">书读 ${VERSION} · 和刷题 App 共用账号和数据 · <a href="../">打开刷题 App</a></p>`;
  const showEff = () => {
    const why = aiReady();
    $("#ai-eff").textContent = `当前生效：${PROVIDERS[curProv()].name} · 模型 ${aiModel() || "（未填）"} · Key ${keySrc() === "inherit" ? "沿用刷题 App" : "书读自己的"}（${maskKey(aiKey())}）${why ? " · ⚠ " + why : ""}`;
  };
  showEff();
  $("#prov").onchange = e => { settings.provider = e.target.value; saveSettings(); settingsView(); };
  $("#ksrc")?.addEventListener("change", e => { $("#ownkey").style.display = e.target.value === "inherit" ? "none" : ""; });
  const save = () => {
    if ($("#base")) {
      const b = $("#base").value.trim();
      if (b && !/^https:\/\//.test(b) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(b)) { toast("接口地址必须是 https:// 开头，没有保存", 3500); return false; }
      settings.customBase = b;
    }
    settings.aiOn = $("#aion").checked;
    settings.keySrc[p] = $("#ksrc") ? $("#ksrc").value : "own";
    const k = $("#key").value.trim(); if (k) settings.keys[p] = k; else delete settings.keys[p];
    const m = $("#model").value.trim(); if (m) settings.models[p] = m; else delete settings.models[p];
    const tgt = $("#target").value; const tgtChanged = tgt !== settings.target; settings.target = tgt;
    settings.trMode = $("#trmode").value;
    settings.budget = Math.max(1000, Number($("#budget").value) || 200000);
    saveSettings(); showEff();
    if (tgtChanged) { trCancel("idle"); toast(`之后显示${TARGETS[tgt]}的译文和释义；其他语言的已有结果保留，切回去还能用`, 4000); }
    else if (["nokey", "error"].includes(tr.state)) tr.state = "idle";
    return true;
  };
  $("#ai-save").onclick = () => { if (save()) toast("已保存"); };
  $("#ai-test").onclick = async () => {
    if (!save()) return; const msg = $("#ai-msg"); msg.textContent = "测试中…";
    try { const { g } = await aiGloss("ja", "今日はいい天気ですね。", { t: "天気", base: "天気" }, settings.target); msg.textContent = `可以用 ✓ 「天気」→ ${g.reading || ""} ${g.def || ""}`; }
    catch (e) { msg.textContent = "失败：" + e.message; }
  };
  $("#size").oninput = e => { settings.size = +e.target.value; $("#size-v").textContent = settings.size; applySize(); saveSettings(); };
  $("#rate").oninput = e => { settings.rate = +e.target.value; $("#rate-v").textContent = settings.rate; saveSettings(); };
  $("#follow").onchange = e => { settings.follow = e.target.checked; saveSettings(); };
  const paintVoices = () => {
    if (!("speechSynthesis" in window)) { $("#voices").innerHTML = `<p class="muted">这个浏览器不支持朗读。</p>`; return; }
    const vs = speechSynthesis.getVoices();
    $("#voices").innerHTML = ["ja", "zh", "en", "ko"].map(l => {
      const list = vs.filter(v => (v.lang || "").replace("_", "-").startsWith(l));
      return `<label>${LANGS[l]}的声音</label><select data-l="${l}">${list.length ? `<option value="">自动</option>` + list.map(v => `<option value="${esc(v.voiceURI)}" ${settings.voices[l] === v.voiceURI ? "selected" : ""}>${esc(v.name)}</option>`).join("") : `<option value="">（这台设备没有${LANGS[l]}语音）</option>`}</select>`;
    }).join("");
    $$("#voices select").forEach(s => s.onchange = () => { settings.voices[s.dataset.l] = s.value; saveSettings(); });
  };
  paintVoices(); if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => { if (view.name === "settings") paintVoices(); };
  $("#test-say").onclick = () => { const b = books()[0]; say(b ? textOf(b.id.slice(3)).s[0]?.[1] || "こんにちは" : "こんにちは。今日はいい天気ですね。", b?.data.lang || "ja", (ok, err) => { if (!ok) toast("朗读出错：" + err); }); };
  $("#sync")?.addEventListener("click", () => syncNow(true));
  $("#logout")?.addEventListener("click", async () => {
    await syncNow(); // 退出前先把能上传的上传；上传不了的会暂存给这个账号
    await sb.auth.signOut(); sbUser = null; await enterAnon(idb); await reloadItems(); setDot(""); settingsView();
  });
  $("#login")?.addEventListener("click", async () => {
    const { data, error } = await sb.auth.signInWithPassword({ email: $("#em").value.trim(), password: $("#pw").value });
    if (error) return toast("登录失败：" + error.message, 4000);
    sbUser = data.session.user; await checkOwner(); toast("登录成功，正在同步…"); await syncNow(); settingsView();
  });
}

// ---------- 路由 ----------
function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name, id] = h.split("/");
  if (view.name === "read" && !(name === "read" && id === view.id)) {
    savePos(view.id); stopSpeech(); trCancel("idle"); reader.io?.disconnect(); reader.sio?.disconnect(); document.body.classList.remove("reading");
  }
  view.name = name || "home"; view.id = id || null;
  window.scrollTo(0, 0);
  switch (view.name) {
    case "read": readView(id); break;
    case "import": importView(); break;
    case "settings": settingsView(); break;
    default: view.name = "home"; homeView();
  }
}

(async function boot() {
  try {
    idb = await openDB();
    await reloadItems();
  } catch (e) { console.error(e); toast("本地数据库打不开：" + e.message, 5000); }
  window.addEventListener("hashchange", route);
  window.addEventListener("online", () => { syncNow(); if (tr.state === "offline") trResume(); });
  window.addEventListener("pagehide", () => { if (view.name === "read") savePos(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && view.name === "read") savePos(); if (document.visibilityState === "visible") syncNow(); });
  route();
  await initSupabase();
  await checkOwner();
  if (sbUser) { await syncNow(); } else setDot("");
  if (view.name === "home" || view.name === "settings") route();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
})();
// 测试用：只在本机调试时暴露内部状态
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) window.__shudu = { items, tr, reader, speech, settings, idbAll: () => idbAll() };

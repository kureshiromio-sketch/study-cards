// 书读：导入文章 → 分句分词 → 逐句阅读（点词出读音和释义、每句有译文、朗读）
// 和刷题 App、知万物共用同一个网站、同一个 Supabase 账号、同一个本地数据库（IndexedDB "study-cards"）。
// 新增的数据种类（items.kind）：
//   rb   书        id rb_<书id>        { title, lang, n, src, createdAt, openedAt }
//   rbt  正文      id rbt_<书id>       { s: [[句id, 文字, 段首?1:0], …], nx: 下一个句id }
//   rbx  译文      id rbx_<书id>_<k>   { tr: { 句id: 译文 } }   句id 每 100 个一组（k = floor(句id/100)）
//   rbg  查词记录  id rbg_<书id>       { g: { "句id|开始位置": { w, r, pos, base, def, note } } }
//   rbp  阅读位置  id rbp_<书id>       { sid, at }
// 版本号：上线一次最后一位数字加一（1.01 → 1.02），同一次上线前的测试版改字母（a → b）
const VERSION = "1.01b";
const SUPABASE_ESM = "../vendor/supabase.js";

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms); }
const fmtDate = ts => { if (!ts) return ""; const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("加载失败：" + src)); document.head.appendChild(s); });
}
const once = fn => { let p; return () => (p ||= fn().catch(e => { p = null; throw e; })); };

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
const settings = Object.assign({ provider: "openai", keys: {}, models: {}, customBase: "", target: "zh", autoTr: true, rate: 1, size: 20, showTr: true }, (() => { try { return JSON.parse(localStorage.getItem(SET_KEY) || "{}"); } catch { return {}; } })());
// 第一次打开：没填 OpenAI 的 Key、刷题 App 里填过别家的 Key，就先用那家
if (!localStorage.getItem(SET_KEY)) {
  const has = Object.keys(scSettings.keys || {}).find(p => PROVIDERS[p] && scSettings.keys[p]);
  if (has) settings.provider = has;
}
const saveSettings = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(settings)); } catch {} };
// Key：书读里填的优先，没填就借用刷题 App 里同一家的 Key
const aiKey = (p = settings.provider) => settings.keys[p] || (scSettings.keys || {})[p] || "";
const aiModel = (p = settings.provider) => settings.models[p] || PROVIDERS[p].models[0] || (scSettings.models || {})[p] || "";
const aiBase = (p = settings.provider) => (p === "custom" ? settings.customBase || scSettings.customBase || "" : PROVIDERS[p].base || "").replace(/\/+$/, "");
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
function idbPutMany(list) {
  if (!list.length) return Promise.resolve();
  return new Promise((res, rej) => {
    const tx = idb.transaction("items", "readwrite"); const st = tx.objectStore("items");
    for (const it of list) st.put(it);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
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
  items.set(id, it); idbPutMany([it]); scheduleSync(delay); return it;
}
function remove(ids) {
  const now = Date.now(); const its = [];
  for (const id of ids) { const old = items.get(id); if (!old || old.deleted) continue; const it = { ...old, data: {}, deleted: true, updated_at: now, dirty: true }; items.set(id, it); its.push(it); }
  idbPutMany(its); scheduleSync();
}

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
    sb.auth.onAuthStateChange((e, session) => { sbUser = session?.user || null; });
  } catch (e) { console.error(e); sb = null; setDot("err"); }
}
function scheduleSync(delay = 4000) { if (!sb || !sbUser) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), delay); }
async function syncNow(manual = false) {
  if (!sb || !sbUser) { if (manual) toast("请先登录"); return false; }
  if (syncing) { scheduleSync(); return false; }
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
          items.set(r.id, it); toSave.push(it); if (/^rb/.test(r.kind) && r.kind !== "rbp") changed = true;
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
    if (changed) { if (view.name === "home") route(); else if (view.name === "read") refreshReaderData(); kickTranslate(); }
  } catch (e) { console.error(e); setDot("err"); if (manual) toast("同步失败：" + (e.message || e)); }
  finally { syncing = false; }
  return changed;
}

// ---------- 数据 ----------
const LANGS = { ja: "日语", zh: "中文", en: "英语", ko: "韩语", fr: "法语", de: "德语", es: "西班牙语", ru: "俄语", other: "其他" };
const TARGETS = { zh: "简体中文", ja: "日语", en: "英语" };
const SPEECH_LANG = { ja: "ja-JP", zh: "zh-CN", en: "en-US", ko: "ko-KR", fr: "fr-FR", de: "de-DE", es: "es-ES", ru: "ru-RU" };
const books = () => all("rb").sort((a, b) => (b.data.openedAt || b.data.createdAt || 0) - (a.data.openedAt || a.data.createdAt || 0));
const textOf = id => get("rbt_" + id)?.data || { s: [], nx: 0 };
const trKey = (id, sid) => `rbx_${id}_${Math.floor(sid / 100)}`;
const trOf = (id, sid) => get(trKey(id, sid))?.data.tr?.[sid];
const glossesOf = id => get("rbg_" + id)?.data.g || {};
const needTr = b => b.data.lang !== settings.target && !(b.data.lang === "zh" && settings.target === "zh");
function trCount(id) {
  const t = textOf(id); let n = 0;
  for (const [sid] of t.s) if (trOf(id, sid) != null) n++;
  return n;
}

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
function splitSentences(text, lang) {
  const out = [];
  const seg = new Intl.Segmenter(lang === "other" ? undefined : lang, { granularity: "sentence" });
  const paras = text.replace(/\r\n?/g, "\n").split(/\n/).map(l => l.replace(/[　\s]+$/g, "")).filter(l => l.trim());
  for (const p of paras) {
    let pieces = [...seg.segment(p)].map(x => x.segment);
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
    for (const m of merged) {
      if (clean.length && /^[\s\p{P}\p{S}]*$/u.test(m)) clean[clean.length - 1] += m; else clean.push(m);
    }
    clean.map(s => s.trim()).filter(Boolean).forEach((s, i) => out.push([s, i === 0 ? 1 : 0]));
  }
  return out;
}

// ---------- 导入文件 ----------
const getFflate = once(() => loadScript("vendor/fflate.js"));
async function fileToText(file) {
  const name = file.name.toLowerCase();
  const buf = new Uint8Array(await file.arrayBuffer());
  if (name.endsWith(".docx") || (buf[0] === 0x50 && buf[1] === 0x4b)) {
    await getFflate();
    const files = window.fflate.unzipSync(buf, { filter: f => f.name === "word/document.xml" });
    const xml = files["word/document.xml"]; if (!xml) throw new Error("这个文件不是 Word（.docx）文档");
    return docxText(window.fflate.strFromU8(xml));
  }
  if (name.endsWith(".doc")) throw new Error("老式 .doc 不支持：请在 Word 里「另存为」.docx 再导入");
  if (name.endsWith(".pdf")) throw new Error("PDF 暂不支持：请把文字复制出来，用「粘贴文本」导入");
  return decodeText(buf);
}
function docxText(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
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
function decodeText(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder("utf-8").decode(buf.subarray(3));
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch {}
  // 不是 UTF-8：在 Shift_JIS、GB18030、EUC-KR 里挑乱码最少的
  let best = null, bestBad = Infinity;
  for (const enc of ["shift_jis", "gb18030", "euc-kr", "big5"]) {
    let s; try { s = new TextDecoder(enc).decode(buf); } catch { continue; }
    const bad = (s.match(/�/g) || []).length * 10 + (s.match(/[\u0080-ÿ]/g) || []).length;
    const kana = (s.match(/[぀-ヿ]/g) || []).length;
    const score = bad - (enc === "shift_jis" ? kana * 0.5 : 0);
    if (score < bestBad) { best = s; bestBad = score; }
  }
  return best ?? new TextDecoder("utf-8").decode(buf);
}
function createBook({ title, text, lang, src }) {
  const id = uid();
  const sents = splitSentences(text, lang);
  if (!sents.length) throw new Error("没有读到文字");
  const s = sents.map(([t, p], i) => [i, t, p]);
  put("rbt", "rbt_" + id, { s, nx: s.length });
  put("rb", "rb_" + id, { title: title || s[0][1].slice(0, 20), lang, n: s.length, src, createdAt: Date.now(), openedAt: Date.now() });
  return id;
}

// ---------- 分词 + 读音 ----------
const kata2hira = s => s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
const getKuromoji = once(async () => {
  await loadScript("vendor/kuromoji.js");
  return new Promise((res, rej) => window.kuromoji.builder({ dicPath: "vendor/dict/" }).build((err, t) => err ? rej(new Error("日语词典加载失败")) : res(t)));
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
  // 词典里没有时去掉常见词尾再找（只作参考）
  for (const [re, rep] of [[/'s$/, ""], [/ies$/, "y"], [/es$/, ""], [/s$/, ""], [/ied$/, "y"], [/ed$/, ""], [/ed$/, "e"], [/ing$/, ""], [/ing$/, "e"], [/ly$/, ""]]) {
    const b = w.replace(re, rep); if (b !== w && dict.has(b)) return dict.get(b) + "（" + b + "）";
  }
  return "";
}
// 韩语：谚文转罗马字（简化的国语罗马字，不处理音变）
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
    // pinyin-pro 按字返回（代理对算一个字）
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
    for (const t of toks) if (t.w) t.r = romanizeKo(t.t);
  }
  return toks;
}

// ---------- AI ----------
function extractJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  throw new Error("AI 返回的格式不对");
}
async function callAI(system, user, maxTokens = 1500) {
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
        body: JSON.stringify({ model, ...tokenField, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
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
const SYS = "你是外语阅读助手，用户是中文母语者，正在逐句精读外语文章。严格按要求只输出 JSON，不要任何其他文字。";
const READING_HINT = { ja: "平假名", zh: "汉语拼音（带声调）", en: "IPA 音标", ko: "罗马字" };
async function aiGloss(lang, sentence, tok) {
  const user = `语言：${LANGS[lang] || lang}\n句子：${sentence}\n要查的词：「${tok.t}」${tok.base && tok.base !== tok.t ? `（词典形：${tok.base}）` : ""}\n\n` +
    `输出 JSON：{"reading":"这个词在这句里的读音，用${READING_HINT[lang] || "该语言通用的注音"}","pos":"词性（中文，如 名词、动词、助词）","base":"词典形/原形","def":"这个词在这句话里的${TARGETS[settings.target]}意思，简洁","note":"如果是活用形、助词、语法或固定搭配，用一句${TARGETS[settings.target]}说明；否则空字符串"}`;
  return extractJSON(await callAI(SYS, user, 600));
}
async function aiTranslate(lang, list) {
  const user = `把下面的${LANGS[lang] || "外语"}句子逐句翻译成${TARGETS[settings.target]}，要自然通顺，按前后文理解。输入是 JSON 数组 [[编号, 原文], …]。\n` +
    `输出 JSON 对象 {"编号": "译文", …}，每个编号都要有。\n\n${JSON.stringify(list)}`;
  return extractJSON(await callAI(SYS, user, 4000));
}

// ---------- 后台翻译 ----------
const trState = { running: false, bookId: null, err: "", noKey: false };
function untranslated(id) { return textOf(id).s.filter(([sid]) => trOf(id, sid) == null); }
async function translateLoop() {
  if (trState.running) return; trState.running = true; trState.err = ""; trState.noKey = false;
  try {
    for (;;) {
      if (!settings.autoTr || !navigator.onLine) break;
      // 正在读的书优先，从读到的地方往后翻
      const list = books().filter(b => needTr(b) && untranslated(b.id.slice(3)).length);
      if (!list.length) break;
      const cur = view.name === "read" ? list.find(b => b.id === "rb_" + view.id) : null;
      const b = cur || list[0]; const id = b.id.slice(3);
      trState.bookId = id;
      let todo = untranslated(id);
      if (cur && reader.topSid != null) { const i = todo.findIndex(([sid]) => sid >= reader.topSid); if (i > 0) todo = todo.slice(i).concat(todo.slice(0, i)); }
      // 一次最多 25 句、约 2500 字
      const batch = []; let len = 0;
      for (const [sid, t] of todo) { if (batch.length && (batch.length >= 25 || len + t.length > 2500)) break; batch.push([sid, t]); len += t.length; }
      const out = await aiTranslate(b.data.lang, batch);
      const groups = new Map();
      for (const [sid] of batch) {
        const v = out[sid] ?? out[String(sid)]; if (typeof v !== "string") continue;
        const k = trKey(id, sid); if (!groups.has(k)) groups.set(k, { ...(get(k)?.data.tr || {}) });
        groups.get(k)[sid] = v;
      }
      if (!groups.size) throw new Error("AI 没有返回译文");
      for (const [k, tr] of groups) put("rbx", k, { tr }, 8000);
      if (view.name === "read" && view.id === id) for (const [sid] of batch) paintTr(sid);
      if (view.name === "home") paintShelfProgress();
    }
  } catch (e) {
    console.error(e); trState.err = e.message || String(e); trState.noKey = !!e.noKey;
    if (view.name === "read") paintReadStatus();
  } finally { trState.running = false; trState.bookId = null; if (view.name === "home") paintShelfProgress(); if (view.name === "read") paintReadStatus(); }
}
let trTimer = null;
const kickTranslate = (ms = 800) => { clearTimeout(trTimer); trTimer = setTimeout(translateLoop, ms); };

// ---------- 朗读 ----------
const speech = { on: false, queue: [], u: null };
function voiceFor(lang) {
  const tag = SPEECH_LANG[lang]; if (!tag) return null;
  const vs = speechSynthesis.getVoices();
  return vs.find(v => v.lang === tag && v.localService) || vs.find(v => v.lang === tag) || vs.find(v => v.lang?.startsWith(lang)) || null;
}
function say(text, lang, onend) {
  if (!("speechSynthesis" in window)) { toast("这个浏览器不支持朗读"); return; }
  const u = new SpeechSynthesisUtterance(text);
  if (SPEECH_LANG[lang]) u.lang = SPEECH_LANG[lang];
  const v = voiceFor(lang); if (v) u.voice = v;
  u.rate = settings.rate || 1;
  u.onend = () => { if (speech.u === u) onend?.(); };
  u.onerror = e => { if (speech.u === u && e.error !== "interrupted" && e.error !== "canceled") onend?.(); };
  speech.u = u; // 留着引用，防止安卓 Chrome 中途回收导致没有 onend
  speechSynthesis.speak(u);
}
function stopSpeech() {
  speech.on = false; speech.u = null; try { speechSynthesis.cancel(); } catch {}
  $$(".sent.playing").forEach(e => e.classList.remove("playing"));
  const b = $("#play"); if (b) b.textContent = "▶ 全文朗读";
}
function speakOne(sid) {
  stopSpeech();
  const s = reader.sent.get(sid); if (!s) return;
  const el = rowEl(sid); el?.classList.add("playing");
  say(s[1], reader.lang, () => el?.classList.remove("playing"));
}
function playFrom(sid) {
  stopSpeech(); speech.on = true;
  const b = $("#play"); if (b) b.textContent = "⏸ 停止";
  const order = reader.order; let i = Math.max(0, order.indexOf(sid));
  const next = () => {
    if (!speech.on) return;
    $$(".sent.playing").forEach(e => e.classList.remove("playing"));
    if (i >= order.length) { stopSpeech(); toast("读完了"); return; }
    const id = order[i++]; const el = rowEl(id);
    if (el) { el.classList.add("playing"); el.scrollIntoView({ block: "center", behavior: "smooth" }); }
    say(reader.sent.get(id)[1], reader.lang, next);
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
function homeView() {
  setBar("书读"); setTab("home");
  const list = books();
  $("#view").innerHTML = (list.length ? list.map(b => {
    const id = b.id.slice(3); const d = b.data;
    return `<div class="card book-row" data-id="${id}"><a class="book" href="#/read/${id}"><h3><span class="lang">${esc(LANGS[d.lang] || d.lang)}</span>${esc(d.title)}</h3>
      <div class="muted">${d.n} 句 · <span class="trp"></span>${d.openedAt ? " · " + fmtDate(d.openedAt) : ""}</div><div class="bar-mini"><div></div></div></a>
      <button class="more-btn" aria-label="更多">⋯</button></div>`;
  }).join("") : `<div class="empty">书架是空的<br><br><a class="btn" href="#/import">导入文章</a></div>`) +
    (!sbUser && sb ? `<p class="muted" style="text-align:center">没有登录，文章只存在这台设备。<a href="#/settings">登录</a>后和其他设备同步。</p>` : "");
  $$(".book-row .more-btn").forEach(btn => btn.onclick = () => {
    const id = btn.closest(".book-row").dataset.id; const b = get("rb_" + id);
    menu(b.data.title, [
      { label: "改名", fn: () => { const t = prompt("新名字", b.data.title); if (t?.trim()) { put("rb", b.id, { ...b.data, title: t.trim() }); homeView(); } } },
      { label: "重新翻译整篇", fn: () => { const ks = new Set(textOf(id).s.map(([sid]) => trKey(id, sid))); remove([...ks]); toast("已清除译文，正在重新翻译"); homeView(); kickTranslate(); } },
      { label: "删除", cls: "danger", fn: () => { if (!confirm(`删除「${b.data.title}」？`)) return; const ks = new Set(textOf(id).s.map(([sid]) => trKey(id, sid))); remove([b.id, "rbt_" + id, "rbg_" + id, "rbp_" + id, ...ks]); homeView(); } },
    ]);
  });
  paintShelfProgress();
}
function paintShelfProgress() {
  if (view.name !== "home") return;
  for (const row of $$(".book-row")) {
    const id = row.dataset.id; const b = get("rb_" + id); if (!b) continue;
    const n = textOf(id).s.length || b.data.n; const done = needTr(b) ? trCount(id) : n;
    $(".trp", row).textContent = !needTr(b) ? "不需翻译" : done >= n ? "译文完成" : trState.bookId === id ? `正在翻译 ${done}/${n}` : `译文 ${done}/${n}`;
    $(".bar-mini div", row).style.width = (n ? done / n * 100 : 0) + "%";
  }
}

// 导入
function importView() {
  setBar("导入文章", "#/"); setTab("import");
  $("#view").innerHTML = `<div class="card importbox">
    <label>选文件（.txt / .docx / .md）</label>
    <input type="file" id="file" accept=".txt,.text,.md,.docx,.csv,.srt,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document">
    <label>或者直接粘贴文字</label>
    <textarea id="paste" placeholder="把文章粘贴到这里" style="font-family:inherit;font-size:15px"></textarea>
    <label>标题</label><input id="ttl" placeholder="不填就用第一句">
    <label>语言</label>
    <select id="lang"><option value="auto">自动识别</option>${Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
    <p class="muted" id="det"></p>
    <button id="go" style="width:100%">导入并开始阅读</button>
  </div>
  <p class="muted">老式 .doc 请先在 Word 里另存为 .docx；PDF 请复制文字后粘贴。导入后会在后台自动逐句翻译（需要在设置里填 AI 的 Key）。</p>`;
  let fileText = null, fileName = "";
  const showDet = () => { const t = fileText ?? $("#paste").value; $("#det").textContent = t.trim() ? `识别为：${LANGS[detectLang(t)]}，约 ${t.length} 字` : ""; };
  $("#file").onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { fileText = await fileToText(f); fileName = f.name.replace(/\.[^.]+$/, ""); if (!$("#ttl").value) $("#ttl").value = fileName; showDet(); }
    catch (err) { fileText = null; toast(err.message, 4000); e.target.value = ""; }
  };
  $("#paste").oninput = () => { fileText = null; $("#file").value = ""; showDet(); };
  $("#go").onclick = () => {
    const text = fileText ?? $("#paste").value;
    if (!text.trim()) return toast("先选文件或粘贴文字");
    const sel = $("#lang").value; const lang = sel === "auto" ? detectLang(text) : sel;
    try {
      const id = createBook({ title: $("#ttl").value.trim(), text, lang, src: fileText != null ? (fileName ? "file" : "file") : "paste" });
      toast("导入完成"); kickTranslate(300); location.hash = "#/read/" + id;
    } catch (err) { toast(err.message, 4000); }
  };
}

// 阅读
const reader = { id: null, lang: "", sent: new Map(), order: [], toks: new Map(), io: null, topSid: null, sel: null };
const rowEl = sid => $(`.sent[data-sid="${sid}"]`);
function readView(id) {
  const b = get("rb_" + id);
  if (!b) { $("#view").innerHTML = `<div class="empty">找不到这篇文章（可能还在同步）</div>`; setBar("书读", "#/"); return; }
  document.body.classList.add("reading");
  setBar(b.data.title, "#/");
  put("rb", b.id, { ...b.data, openedAt: Date.now() }, 15000);
  Object.assign(reader, { id, lang: b.data.lang, toks: new Map(), sel: null });
  $("#view").innerHTML = `<div class="rtools">
      <button id="play">▶ 全文朗读</button>
      <button id="close" class="secondary">收起</button>
      <button id="trtoggle" class="ghost small" title="显示/隐藏译文">译</button>
      <span class="grow" id="rstat"></span>
    </div><div id="sents" class="${settings.showTr ? "" : "hide-tr"}"></div>`;
  $("#play").onclick = () => { if (speech.on) stopSpeech(); else playFrom(reader.selSid ?? reader.topSid ?? reader.order[0]); };
  $("#close").onclick = () => { stopSpeech(); location.hash = "#/"; };
  $("#trtoggle").onclick = () => { settings.showTr = !settings.showTr; saveSettings(); $("#sents").classList.toggle("hide-tr", !settings.showTr); };
  renderSentences();
  const pos = get("rbp_" + id)?.data;
  if (pos?.sid != null) { const el = rowEl(pos.sid) || rowEl(reader.order.find(s => s >= pos.sid)); el?.scrollIntoView({ block: "start" }); }
  paintReadStatus();
  kickTranslate(300);
}
function renderSentences() {
  const t = textOf(reader.id);
  reader.sent = new Map(t.s.map(x => [x[0], x])); reader.order = t.s.map(x => x[0]);
  const box = $("#sents");
  box.innerHTML = t.s.map(([sid, txt, p]) => `<div class="sent${p ? " para" : ""}" data-sid="${sid}">
      <div class="ops"><button class="say" aria-label="朗读这句">🔊</button><button class="smore" aria-label="更多">⋯</button></div>
      <div class="rd"></div><div class="src">${esc(txt)}</div><div class="gl"></div><div class="tr"></div></div>`).join("");
  for (const [sid] of t.s) paintTr(sid);
  reader.io?.disconnect();
  reader.io = new IntersectionObserver(ents => { for (const e of ents) if (e.isIntersecting) tokenizeRow(Number(e.target.dataset.sid)); }, { rootMargin: "400px 0px" });
  $$(".sent", box).forEach(el => reader.io.observe(el));
  box.onclick = onSentClick;
}
function refreshReaderData() {
  if (view.name !== "read") return;
  const t = textOf(reader.id);
  const same = t.s.length === reader.order.length && t.s.every((x, i) => x[0] === reader.order[i]);
  if (!same) { const keep = reader.topSid; renderSentences(); rowEl(keep)?.scrollIntoView({ block: "start" }); }
  else for (const [sid] of t.s) paintTr(sid);
  paintReadStatus();
}
function paintTr(sid) {
  const el = rowEl(sid); if (!el) return;
  const tr = $(".tr", el); const v = trOf(reader.id, sid); const b = get("rb_" + reader.id);
  if (v != null) { tr.textContent = v; tr.classList.remove("wait"); }
  else { tr.textContent = b && needTr(b) ? (settings.autoTr ? "译文生成中…" : "（自动翻译已关闭）") : ""; tr.classList.add("wait"); }
}
function paintReadStatus() {
  const el = $("#rstat"); if (!el) return;
  const b = get("rb_" + reader.id); if (!b) return;
  const n = reader.order.length; const done = trCount(reader.id);
  if (!needTr(b)) el.textContent = `${n} 句`;
  else if (trState.noKey) el.innerHTML = `<a href="#/settings">填 AI Key 后自动翻译</a>`;
  else if (trState.err && done < n) { el.innerHTML = `翻译暂停 <a href="#" id="retry">重试</a>`; $("#retry").onclick = e => { e.preventDefault(); trState.err = ""; kickTranslate(0); paintReadStatus(); }; }
  else el.textContent = done >= n ? `${n} 句` : `译文 ${done}/${n}`;
  if (trState.err && !trState.noKey) el.title = trState.err;
  $$(".tr.wait").forEach(t => { if (!needTr(b)) t.textContent = ""; else t.textContent = !settings.autoTr ? "（自动翻译已关闭）" : trState.noKey ? "（填 AI Key 后显示译文）" : trState.err ? "（翻译暂停）" : "译文生成中…"; });
}
async function tokenizeRow(sid) {
  if (reader.toks.has(sid)) return;
  const s = reader.sent.get(sid); if (!s) return;
  reader.toks.set(sid, null);
  const lang = reader.lang;
  try {
    const toks = await tokenize(s[1], lang);
    if (reader.lang !== lang || reader.sent.get(sid) !== s) return;
    reader.toks.set(sid, toks);
    const el = rowEl(sid); if (!el) return;
    $(".src", el).innerHTML = toks.map((t, i) => t.w ? `<span class="t" data-i="${i}">${esc(t.t)}</span>` : esc(t.t)).join("");
    if (reader.sel?.sid === sid) markSel();
  } catch (e) { console.error(e); reader.toks.delete(sid); toast(e.message || "分词失败", 3000); }
}
function markSel() {
  $$(".t.on").forEach(e => e.classList.remove("on"));
  if (!reader.sel) return;
  $(`.t[data-i="${reader.sel.i}"]`, rowEl(reader.sel.sid))?.classList.add("on");
}
async function onSentClick(e) {
  const row = e.target.closest(".sent"); if (!row) return;
  const sid = Number(row.dataset.sid);
  reader.selSid = sid;
  if (e.target.closest(".say")) return speakOne(sid);
  if (e.target.closest(".smore")) return sentMenu(sid);
  if (e.target.closest(".addv")) {
    const sel = reader.sel; if (!sel || sel.sid !== sid) return;
    const tok = reader.toks.get(sid)?.[sel.i]; if (!tok) return;
    return addVocab(tok, glossesOf(reader.id)[`${sid}|${tok.start}`], reader.sent.get(sid)[1]);
  }
  const tEl = e.target.closest(".t");
  if (!tEl) { if (e.target.closest(".src,.tr,.rd")) speakOne(sid); return; }
  const i = Number(tEl.dataset.i); const tok = reader.toks.get(sid)?.[i]; if (!tok) return;
  reader.sel = { sid, i }; markSel();
  showGloss(sid, tok);
}
// 加入单词本：和刷题 App 的「单词本」是同一个题库（deck vocabulary-book，卡片 id vocab_<词>）
const VOCAB_DECK_ID = "vocabulary-book";
function addVocab(tok, g, sentence) {
  const term = String(g?.base || tok.base || tok.t).normalize("NFC").replace(/\s+/g, " ").trim();
  if (!term || term.length > 120) return toast("这个词不能加入");
  const id = "vocab_" + encodeURIComponent(term);
  if (get(id)) return toast("已在单词本");
  if (!get(VOCAB_DECK_ID)) put("deck", VOCAB_DECK_ID, { name: "单词本", subject: "词汇", newPerDay: 20, sessionSize: 20 });
  const r = g?.r || tok.r || "";
  put("card", id, { type: "flash", q: term, a: [r, g?.pos ? `【${g.pos}】` : "", g?.def || ""].filter(Boolean).join(" "), note: sentence, deckId: VOCAB_DECK_ID, order: Date.now(), from: "书读" });
  toast("已加入单词本（刷题 App 里可以背）");
}
function glossHTML(tok, g) {
  return `<button class="addv small ghost">＋单词本</button><span class="w">${esc(g?.base && g.base !== tok.t ? `${tok.t}（${g.base}）` : tok.t)}</span>${g?.pos ? `<span class="pos">${esc(g.pos)}</span>` : ""}${esc(g?.def || "")}${g?.note ? `<span class="gnote">${esc(g.note)}</span>` : ""}`;
}
async function showGloss(sid, tok) {
  const row = rowEl(sid); const rd = $(".rd", row), gl = $(".gl", row);
  const key = `${sid}|${tok.start}`; const cached = glossesOf(reader.id)[key];
  rd.textContent = tok.r || cached?.r || "";
  if (cached) { gl.innerHTML = glossHTML(tok, cached); return; }
  gl.innerHTML = `<button class="addv small ghost">＋单词本</button><span class="w">${esc(tok.t)}</span>${tok.pos ? `<span class="pos">${esc(tok.pos.split(",")[0])}</span>` : ""}<span class="muted"> 查询中…</span>`;
  try {
    const s = reader.sent.get(sid);
    const g = await aiGloss(reader.lang, s[1], tok);
    const rec = { w: tok.t, r: tok.r || String(g.reading || ""), pos: String(g.pos || ""), base: String(g.base || ""), def: String(g.def || ""), note: String(g.note || "") };
    const all = { ...glossesOf(reader.id), [key]: rec };
    put("rbg", "rbg_" + reader.id, { g: all }, 8000);
    if (reader.sel?.sid === sid && reader.toks.get(sid)?.[reader.sel.i] === tok) { rd.textContent = rec.r; gl.innerHTML = glossHTML(tok, rec); }
  } catch (err) {
    if (reader.sel?.sid !== sid) return;
    gl.innerHTML = `<span class="w">${esc(tok.t)}</span> <span class="muted">${err.noKey ? `<a href="#/settings">在设置里填 AI Key</a> 后可查释义` : esc(err.message)}</span>`;
  }
}
// 句子菜单：合并 / 拆开
function sentMenu(sid) {
  const idx = reader.order.indexOf(sid); const s = reader.sent.get(sid);
  const btns = [{ label: "朗读这句", fn: () => speakOne(sid) }, { label: "从这句开始全文朗读", fn: () => playFrom(sid) }];
  if (idx < reader.order.length - 1) btns.push({ label: "和下一句合并", fn: () => mergeNext(sid) });
  if (reader.sel?.sid === sid && reader.sel.i > 0) btns.push({ label: `在「${reader.toks.get(sid)[reader.sel.i].t}」前拆成两句`, fn: () => splitAt(sid, reader.toks.get(sid)[reader.sel.i].start) });
  else btns.push({ label: "拆成两句（先点要断开处后面的词）", fn: () => toast("先点一下第二句开头的那个词，再点 ⋯") });
  menu(s[1].slice(0, 40), btns);
}
function editText(fn) {
  const t = textOf(reader.id); const s = t.s.map(x => x.slice()); let nx = t.nx ?? s.length;
  fn(s, () => nx++);
  put("rbt", "rbt_" + reader.id, { s, nx });
  put("rb", "rb_" + reader.id, { ...get("rb_" + reader.id).data, n: s.length });
  const keep = reader.topSid; renderSentences(); (rowEl(keep) || rowEl(reader.order[0]))?.scrollIntoView({ block: "start" });
  kickTranslate();
}
function mergeNext(sid) {
  editText((s, newId) => {
    const i = s.findIndex(x => x[0] === sid); if (i < 0 || i >= s.length - 1) return;
    const sep = /[a-z0-9,.;:!?"')]$/i.test(s[i][1]) && ["en", "fr", "de", "es", "ru", "ko", "other"].includes(reader.lang) ? " " : "";
    const id = newId(); reader.topSid = id;
    s.splice(i, 2, [id, s[i][1] + sep + s[i + 1][1], s[i][2]]);
  });
}
function splitAt(sid, pos) {
  editText((s, newId) => {
    const i = s.findIndex(x => x[0] === sid); if (i < 0) return;
    const a = s[i][1].slice(0, pos).trim(), b = s[i][1].slice(pos).trim(); if (!a || !b) return;
    const id1 = newId(), id2 = newId(); reader.topSid = id1;
    s.splice(i, 1, [id1, a, s[i][2]], [id2, b, 0]);
  });
  reader.sel = null;
}
// 记住读到哪里
let posTimer = null;
function onScroll() {
  if (view.name !== "read") return;
  clearTimeout(posTimer);
  posTimer = setTimeout(() => {
    const top = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar-h")) || 52) + 60;
    const el = $$(".sent").find(e => e.getBoundingClientRect().bottom > top);
    if (!el) return;
    const sid = Number(el.dataset.sid); if (sid === reader.topSid) return;
    reader.topSid = sid;
    put("rbp", "rbp_" + reader.id, { sid, at: Date.now() }, 20000);
  }, 600);
}

// 设置
function settingsView() {
  setBar("设置"); setTab("settings");
  const p = PROVIDERS[settings.provider] ? settings.provider : "openai"; const P = PROVIDERS[p];
  const borrowed = !settings.keys[p] && aiKey(p);
  $("#view").innerHTML = `
  <div class="section-title">AI（释义和译文）</div>
  <div class="card">
    <label>用哪家</label><select id="prov">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === p ? "selected" : ""}>${v.name}</option>`).join("")}</select>
    ${p === "custom" ? `<label>接口地址（Base URL）</label><input id="base" value="${esc(settings.customBase)}" placeholder="https://…/v1">` : ""}
    <label>API Key${borrowed ? "（已沿用刷题 App 里的 Key）" : ""}</label><input id="key" type="password" value="${esc(settings.keys[p] || "")}" placeholder="${borrowed ? "（沿用刷题 App）" : esc(P.keyHint)}" autocomplete="off">
    <label>模型</label><input id="model" list="models" value="${esc(settings.models[p] || "")}" placeholder="${esc(aiModel(p))}">
    <datalist id="models">${P.models.map(m => `<option value="${m}">`).join("")}</datalist>
    <label>译文和释义用什么语言</label><select id="target">${Object.entries(TARGETS).map(([k, v]) => `<option value="${k}" ${k === settings.target ? "selected" : ""}>${v}</option>`).join("")}</select>
    <label class="chk" style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" id="autotr" style="width:auto" ${settings.autoTr ? "checked" : ""}> 导入后自动逐句翻译</label>
    <div class="row" style="margin-top:10px"><button id="ai-save">保存</button><button id="ai-test" class="secondary">测试一下</button></div>
    <p class="muted" id="ai-msg">Key 只存在这台设备上。</p>
  </div>
  <div class="section-title">阅读</div>
  <div class="card">
    <div class="kv"><span>文字大小</span><input type="range" id="size" min="14" max="30" value="${settings.size}"><b id="size-v">${settings.size}</b></div>
    <div class="kv"><span>朗读速度</span><input type="range" id="rate" min="0.5" max="1.5" step="0.1" value="${settings.rate}"><b id="rate-v">${settings.rate}</b></div>
    <button id="test-say" class="secondary small" style="margin-top:8px">试听</button>
  </div>
  <div class="section-title">云同步</div>
  <div class="card">${!sb ? `<p class="muted">云同步没有配置。</p>` : sbUser ? `<p>已登录：${esc(sbUser.email)}</p><div class="row"><button id="sync" class="secondary">立即同步</button><button id="logout" class="ghost">退出登录</button></div>` :
    `<p class="muted">用刷题 App 的同一个账号登录。</p><label>邮箱</label><input id="em" type="email" autocomplete="username"><label>密码</label><input id="pw" type="password" autocomplete="current-password"><button id="login" style="width:100%;margin-top:10px">登录</button>`}</div>
  <p class="muted" style="text-align:center">书读 ${VERSION} · 和刷题 App 共用账号和数据 · <a href="../">打开刷题 App</a></p>`;
  $("#prov").onchange = e => { settings.provider = e.target.value; saveSettings(); settingsView(); };
  const save = () => {
    const k = $("#key").value.trim(); if (k) settings.keys[p] = k; else delete settings.keys[p];
    const m = $("#model").value.trim(); if (m) settings.models[p] = m; else delete settings.models[p];
    if ($("#base")) settings.customBase = $("#base").value.trim();
    const tgt = $("#target").value; const tgtChanged = tgt !== settings.target; settings.target = tgt;
    settings.autoTr = $("#autotr").checked; saveSettings();
    trState.err = ""; trState.noKey = false; kickTranslate(300);
    if (tgtChanged) toast("以后的新译文会用新语言；已有的译文可以在书架 ⋯ 里「重新翻译整篇」", 4000);
  };
  $("#ai-save").onclick = () => { save(); toast("已保存"); };
  $("#ai-test").onclick = async () => {
    save(); const msg = $("#ai-msg"); msg.textContent = "测试中…";
    try { const g = await aiGloss("ja", "今日はいい天気ですね。", { t: "天気", base: "天気" }); msg.textContent = `可以用 ✓ 「天気」→ ${g.reading || ""} ${g.def || ""}`; }
    catch (e) { msg.textContent = "失败：" + e.message; }
  };
  $("#size").oninput = e => { settings.size = +e.target.value; $("#size-v").textContent = settings.size; applySize(); saveSettings(); };
  $("#rate").oninput = e => { settings.rate = +e.target.value; $("#rate-v").textContent = settings.rate; saveSettings(); };
  $("#test-say").onclick = () => say(books()[0] ? textOf(books()[0].id.slice(3)).s[0]?.[1] || "こんにちは" : "こんにちは。今日はいい天気ですね。", books()[0]?.data.lang || "ja");
  $("#sync")?.addEventListener("click", () => syncNow(true));
  $("#logout")?.addEventListener("click", async () => { await sb.auth.signOut(); sbUser = null; setDot(""); settingsView(); });
  $("#login")?.addEventListener("click", async () => {
    const { data, error } = await sb.auth.signInWithPassword({ email: $("#em").value.trim(), password: $("#pw").value });
    if (error) return toast("登录失败：" + error.message, 4000);
    sbUser = data.session.user; toast("登录成功，正在同步…"); await syncNow(); settingsView();
  });
}

// ---------- 路由 ----------
function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name, id] = h.split("/");
  if (view.name === "read" && !(name === "read" && id === view.id)) { stopSpeech(); reader.io?.disconnect(); document.body.classList.remove("reading"); }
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
    for (const it of await idbAll()) items.set(it.id, it);
  } catch (e) { console.error(e); toast("本地数据库打不开：" + e.message, 5000); }
  window.addEventListener("hashchange", route);
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("online", () => { syncNow(); kickTranslate(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { syncNow(); kickTranslate(); } });
  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => {};
  route();
  await initSupabase();
  if (sbUser) { await syncNow(); } else setDot("");
  if (view.name === "home" || view.name === "settings") route();
  kickTranslate(1500);
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
})();

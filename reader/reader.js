// 书读：导入文章 → 分句分词 → 逐句阅读（点词出读音和释义、每句有译文、朗读）
// 和刷题 App、知万物共用同一个网站、同一个 Supabase 账号、同一个本地数据库（IndexedDB "study-cards"）。
// 数据种类（items.kind），每条都是独立记录，多台设备各自新增不会互相覆盖：
//   rb   书        id rb_<书>                     { title, lang, n, src, createdAt, openedAt, trMode, localOnly, budget?, usage:{in,out,req} }
//   rbt  正文      id rbt_<书>                    { s: [[句id, 文字, 段首?1:0], …], nx: 下一个句id, v: 编辑次数 }
//   rbx  译文      id rbx_<书>_<目标语言>_<句id>   { t: 译文, h: 原文指纹 }
//   rbg  查词      id rbg_<书>_<目标语言>_<句id>_<词开始位置>  { w, r, pos, base, def, note, h, ai }
//   rbp  阅读位置  id rbp_<书>                    { sid, idx, at }
// 单词本和刷题 App、单词go 共用：deck "vocabulary-book"，卡片 id "vocab_<词>"；日语书进 vocabulary-book-ja（vocab_ja_<词>），韩语书进 vocabulary-book-ko（vocab_ko_<词>）
import { createStore } from "../shared/store.js";
import { loadKuromoji } from "../shared/kuromoji.js";
import { installPress, pressedRecently } from "../shared/press.js";
import { openMenu as openUIMenu, closeAllLayers, subTopHTML, bindSubTop, settingsHomeHTML, displayHTML, bindDisplay, segHTML, bindSeg, sliderHTML, bindSlider, setBrightness, applyDark, syncNotice, replaceNav, trackNav, openSheet, layerOpen } from "../shared/ui.js";
import { renderAccount } from "../shared/account.js";
import { createAI, PROVIDERS as AI_PROVIDERS, aiError, stripAI, saveAppSettings } from "../shared/ai.js";
import { aiRequest, aiResult, aiStopError } from "../shared/ai-call.js";
import { contentLang, langName } from "../shared/i18n.js";
import { $t } from "./t.js";
import { applyI18n } from "../shared/i18n.js";
applyI18n($t); // index.html 里写死的文字（底部标签、菜单按钮）换成文字表里的，和 HTML 原文相同（#144）
// 版本号：上线一次最后一位数字加一（1.01 → 1.02），同一次上线前的测试版改字母（a → b）
const VERSION = "0.01";
const SUPABASE_ESM = "../vendor/supabase.js";

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
// 音效（设计走查 4）：用单词go 已定的声音（成功 = 答对「欢快三连跳」、失败 = 答错「纸感」、完成 = 「水晶」），
// 和单词go 一样先按手机外放响度统一（系数 GAIN），再乘设置音量（settings.soundVolume，0–100，默认 30），最后经输出限幅（-6dB）到扬声器。主体都在 400Hz 以上
let audioCtx, sndLim = null;
function sOsc(c, out, type, f, at, dur, peak, att = 0.003, f2 = f, slide = 0.8) { const t = c.currentTime + 0.01 + at, v = c.createOscillator(), g = c.createGain(); v.type = type; v.frequency.setValueAtTime(f, t); if (f2 !== f) v.frequency.exponentialRampToValueAtTime(f2, t + dur * slide); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); v.connect(g); g.connect(out); v.start(t); v.stop(t + dur + 0.02); }
function sNz(c, out, ft, f, q, at, dur, peak) { const t = c.currentTime + 0.01 + at, len = Math.ceil(c.sampleRate * (dur + 0.02)), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const n = c.createBufferSource(); n.buffer = b; const fl = c.createBiquadFilter(); fl.type = ft; fl.Q.value = q; fl.frequency.setValueAtTime(f, t);
  const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); n.connect(fl); fl.connect(g); g.connect(out); n.start(t); n.stop(t + dur + 0.02); }
const sBell = (c, o, f, at, dur, peak) => { sOsc(c, o, "sine", f, at, dur, peak, 0.002); sOsc(c, o, "sine", f * 2.76, at, dur * 0.45, peak * 0.4, 0.001); sOsc(c, o, "sine", f * 5.4, at, dur * 0.2, peak * 0.18, 0.001); };
const SOUNDS = {
  success: (c, o) => { [[0, 784, 0.09, 0.2], [0.08, 988, 0.09, 0.2], [0.16, 1175, 0.09, 0.2], [0.24, 1568, 0.32, 0.22]].forEach(([at, f, dur, pk]) => sOsc(c, o, "triangle", f, at, dur, pk, 0.008)); },
  error: (c, o) => { sOsc(c, o, "triangle", 622, 0, 0.18, 0.22, 0.004); sOsc(c, o, "triangle", 466, 0.14, 0.26, 0.22, 0.004); sNz(c, o, "bandpass", 900, 1.4, 0, 0.05, 0.2); },
  done: (c, o) => { [1568, 1976, 2349, 3136].forEach((f, i) => sBell(c, o, f, i * 0.1, i === 3 ? 1.2 : 0.5, 0.2)); },
};
const GAIN = { success: 1, error: 1.38, done: 0.84 }; // 同单词go：答对 1（原样）、答错 1.38、完成 0.84
// fromPress：按下反馈（shared/press.js）自己出的声；其他地方的「click」在 press 刚出过声后跳过，免得一次点击响两声
// 只在有结果时出声（#128）：按钮、开关、导航、选中这些不响，用动效代替
const SILENT = new Set(["click", "tap", "on", "off", "navigate", "select"]);
function playSound(kind, fromPress = false) {
  if (SILENT.has(kind)) return;
  try {
    if (!fromPress && kind === "click" && pressedRecently()) return;
    const vol = (settings.soundVolume ?? 30) / 30; if (!vol || !SOUNDS[kind]) return;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    audioCtx ||= new AC();
    const run = () => {
      if (!sndLim) { sndLim = audioCtx.createDynamicsCompressor(); sndLim.threshold.value = -6; sndLim.knee.value = 6; sndLim.ratio.value = 12; sndLim.attack.value = 0.002; sndLim.release.value = 0.12; sndLim.connect(audioCtx.destination); }
      const out = audioCtx.createGain(); out.gain.value = GAIN[kind] * vol; out.connect(sndLim); SOUNDS[kind](audioCtx, out);
      window.__sndLog = (window.__sndLog || []).concat([{ kind, gain: GAIN[kind] * vol }]); // 测试用记录
    };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
function toast(msg, ms = 2200, onTap = null) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); t.classList.toggle("tap", !!onTap); t.onclick = onTap ? () => { t.classList.remove("show", "tap"); t.onclick = null; onTap(); } : null; clearTimeout(toast.t); toast.t = setTimeout(() => { t.classList.remove("show", "tap"); t.onclick = null; }, ms); }
const fmtDate = ts => { if (!ts) return ""; const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
const fmtN = n => Number(n || 0).toLocaleString("zh-CN");
const sleep = ms => new Promise(r => setTimeout(r, ms));
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error($t("onerror.k09g5l") + src)); document.head.appendChild(s); });
}
const once = fn => { let p; return () => (p ||= fn().catch(e => { p = null; throw e; })); };
// 原文指纹：用来确认 AI 返回时句子没有被改过
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }

// ---------- 设置（每台设备各自保存）----------
const SET_KEY = "sd_settings";
const scSettings = (() => { try { return JSON.parse(localStorage.getItem("sc_settings") || "{}"); } catch { return {}; } })();
// AI：密钥只存在服务器（只写不读），请求经云端函数代发；服务商、模型、每日上限是账号的 AI 偏好（shared/ai.js）
const PROVIDERS = AI_PROVIDERS;
const TR_MODES = {
  ondemand: $t("TR_MODES.k0nn9o"),
  full: $t("TR_MODES.k1hhcz"),
  manual: $t("TR_MODES.k03mbn"),
  none: $t("TR_MODES.k1m203"),
};
const settings = Object.assign({
  aiOn: true, target: "zh",
  trMode: "ondemand", budget: 200000, rate: 1, size: 20, showTr: true, follow: true, voices: {}, soundVolume: 30,
  font: "sans", theme: "system", brightness: 100,
}, (() => { try { return JSON.parse(localStorage.getItem(SET_KEY) || "{}"); } catch { return {}; } })());
if (settings.autoTr === false) settings.trMode = "manual";
delete settings.autoTr;
stripAI(settings); // 旧版的服务商、密钥等字段：等待上传，书读自己不再读写
const saveSettings = () => saveAppSettings(SET_KEY, settings);
const curProv = () => ai.provider();
const aiModel = (p = curProv()) => ai.model(p);
const applySize = () => document.documentElement.style.setProperty("--r-size", (settings.size || 20) + "px");
applySize(); applyDisplay();

// ---------- local store + 账号 + 同步：统一走 shared/store.js（与另外三个 App 同一套）----------
// 「只存在这台设备」的书：由共享层按书 id 给书和它的正文、译文、查词、位置打 local 标记，任何 App 同步都不会上传。
const sbUrl = () => scSettings.supabaseUrl || window.APP_CONFIG?.SUPABASE_URL || "";
const sbKey = () => scSettings.supabaseKey || window.APP_CONFIG?.SUPABASE_ANON_KEY || "";
let sb = null, sbUser = null, booted = false, importGen = 0;
// 不显示同步状态点；同步失败时提示一次，恢复正常后再失败才会再提示
let syncState = "";
// 点按重试：重新允许提示，再次失败时同样显示可点按的提示（不用共享层的手动同步提示）
// 同步失败提示用共用的 syncNotice（#45）：同一次失败只提示一次；点按重试是新的一次，再失败会再提示
const retrySync = () => { syncState = ""; syncReport("idle"); store.syncNow(false).then(r => { if (r?.ok) toast($t("retrySync.k0qjn2")); }).catch(() => {}); };
const syncReport = syncNotice({ toast: (t, ms, onTap) => toast(t, ms, onTap), retry: () => retrySync() });
const setDot = s => { syncReport(s); if (s !== "busy") syncState = s || ""; };
const store = createStore({
  app: "reader", supabaseEsm: SUPABASE_ESM, sbUrl, sbKey, toast, settingsHash: "#/settings", accountHash: "#/settings/account",
  onSyncState: setDot,
  confirmClaim: n => ask($t("confirmClaim.k1wxvn", { n, p: store.user?.email || "" }), $t("confirmClaim.k1fc0p")),
  // 换账号、退出、别的标签换了账号：停止朗读和翻译，作废进行中的导入，离开阅读/导入页（R17-01、R17-03）
  onCancel: () => {
    importGen++;
    try { closeMenus(); closeAllLayers(); } catch {}
    try { stopSpeech(); trCancel("idle"); } catch {}
    if (booted) {
      clearTimeout(reader.posTimer);
      if (view.name === "read") { reader.io?.disconnect(); reader.sio?.disconnect(); document.body.classList.remove("reading"); }
      reader.id = null; view.name = "home";
      const v = document.querySelector("#view"); if (v) v.innerHTML = "";
      if (!/^#\/(settings)?$/.test(location.hash)) history.replaceState(null, "", location.pathname + "#/");
    }
  },
  onAccount: () => { sbUser = store.user; if (booted) { route(); refreshAI(); } },
  onData: info => {
    if (!booted) return;
    if (!info) { route(); return; }
    if (info.items.some(it => /^rb/.test(it.kind) && it.kind !== "rbp")) dataChanged();
  },
});
const items = store.items;
const live = it => it && !it.deleted;
const all = kind => store.all(kind);
const get = id => store.get(id);
const mk = (kind, id, data) => ({ id, kind, data, updated_at: Date.now(), deleted: false, dirty: true });
// ctx：AI 等延迟任务开始时的 store.ctx()，账号换过就写不进去
// opCtx：菜单按钮等用户操作开始时的账号和代次（inCtx 设定）；没有单独给 ctx 的写入都用它，账号换过就写不进去（R4-01）
let opCtx = null;
const inCtx = (c, fn) => { const prev = opCtx; opCtx = c; try { return fn(); } finally { opCtx = prev; } };
const sameCtx = c => !!c && c.owner === store.owner && c.epoch === store.epoch;
function putMany(list, delay, ctx) { const its = store.putMany(list, { delay, ctx: ctx || opCtx || undefined }); return its; }
const put = (kind, id, data, delay, ctx) => putMany([{ kind, id, data }], delay, ctx)[0];
function remove(ids, ctx) { store.removeMany(ids, { clear: true, ctx: ctx || opCtx || undefined }); }
const reloadItems = () => store.reload();
const syncNow = manual => store.syncNow(manual);
const scheduleSync = delay => store.schedule(delay);
function dataChanged() {
  if (view.name === "home") route();
  else if (view.name === "read") refreshReaderData();
}

// ---------- 数据 ----------
const LANGS = { ja: $t("LANGS.k189kr"), zh: $t("LANGS.k0mj2c"), en: $t("LANGS.k1ahhu"), ko: $t("LANGS.k0n66h"), fr: $t("LANGS.k1cqe6"), de: $t("LANGS.k0hs8u"), es: $t("LANGS.k14q7m"), ru: $t("LANGS.k0s2dk"), other: $t("LANGS.k0dcd4") };
const TARGETS = { zh: $t("TARGETS.k0ubce"), ja: $t("TARGETS.k189kr"), en: $t("TARGETS.k1ahhu") };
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
function addUsage(bookId, u, ctx) {
  const b = get("rb_" + bookId); if (!b || !u) return;
  if (ctx && (ctx.owner !== store.owner || ctx.epoch !== store.epoch)) return;
  const us = { ...(b.data.usage || { in: 0, out: 0, req: 0 }) };
  us.in += u.in || 0; us.out += u.out || 0; us.req += 1;
  put("rb", b.id, { ...b.data, usage: us }, 15000, ctx);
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
  return latin ? "en" : han ? "zh" : hangul ? "ko" : kana ? "ja" : "other"; // 很短的韩文、日文（5 个字以内）也认得出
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
const ENCODINGS = { "utf-8": "UTF-8", shift_jis: $t("ENCODINGS.k0z5h6"), "euc-jp": $t("ENCODINGS.k1mba2"), gb18030: $t("ENCODINGS.k14sgb"), big5: $t("ENCODINGS.k17aqo"), "euc-kr": $t("ENCODINGS.k06bhl"), "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE" };
const getFflate = once(() => loadScript("vendor/fflate.js"));
// 读文件：返回 { kind: "docx"|"text", bytes, text, enc }
async function readFile(file) {
  if (!file.size) throw new Error($t("readFile.k01yxy"));
  if (file.size > LIMITS.file) throw new Error($t("readFile.k19l3t"));
  const name = file.name.toLowerCase();
  if (name.endsWith(".doc")) throw new Error($t("readFile.k0v9a8"));
  if (name.endsWith(".pdf") || name.endsWith(".epub")) throw new Error($t("readFile.k1sx3x"));
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (name.endsWith(".docx") || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    await getFflate();
    let files;
    try {
      files = window.fflate.unzipSync(bytes, { filter: f => {
        if (f.name !== "word/document.xml") return false;
        if (f.originalSize > LIMITS.docxXml) throw new Error($t("filter.k1qhz1"));
        return true;
      } });
    } catch (e) { throw new Error(/过大/.test(e.message) ? e.message : $t("readFile.k11tdl")); }
    const xml = files["word/document.xml"]; if (!xml) throw new Error($t("readFile.k1k8k6"));
    const text = docxText(window.fflate.strFromU8(xml));
    if (!text.trim()) throw new Error($t("readFile.k17vpz"));
    return { kind: "docx", bytes: null, text };
  }
  const enc = guessEncoding(bytes);
  return { kind: "text", bytes, enc, text: decodeAs(bytes, enc) };
}
function docxText(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error($t("docxText.k1m843"));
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

// ctx：用户点「导入」时的账号代次；gen：当时的 importGen。换过账号就作废，结果不写进别的账号（R17-03）
async function createBook({ title, text, lang, src, trMode, localOnly, ctx, gen }, onProgress) {
  const alive = () => gen === undefined || gen === importGen;
  if (text.length > LIMITS.chars) throw new Error($t("createBook.k14q4j", { chars: fmtN(LIMITS.chars) }));
  const sents = await splitSentences(text, lang, onProgress);
  if (!alive()) throw Object.assign(new Error($t("createBook.k1u3sz")), { cancelled: true });
  if (!sents.length) throw new Error($t("createBook.k1c1qo"));
  if (sents.length > LIMITS.sents) throw new Error($t("createBook.k18mly", { sents: fmtN(LIMITS.sents) }));
  const id = uid();
  const s = sents.map(([t, p], i) => [i, t, p]);
  const now = Date.now();
  const its = [
    mk("rbt", "rbt_" + id, { s, nx: s.length, v: 0 }),
    mk("rb", "rb_" + id, { title: title || s[0][1].slice(0, 20), lang, n: s.length, src, createdAt: now, openedAt: now, trMode, localOnly: !!localOnly, usage: { in: 0, out: 0, req: 0 } }),
  ];
  // 正文和书在同一个事务里写入，失败就都不写；只存本机的书由共享层打上 local 标记
  if (!alive() || !(await store.write(its, { ctx }))) throw Object.assign(new Error($t("createBook.k0i6x6")), { cancelled: true });
  return id;
}

// ---------- 分词 + 读音 ----------
const kata2hira = s => s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
const getKuromoji = loadKuromoji; // 日语分词库在共用位置 vendor/kuromoji/（和单词go 共用一份），加载入口在 shared/kuromoji.js
const getPinyin = once(() => loadScript("vendor/pinyin-pro.js").then(() => window.pinyinPro));
const getIPA = once(async () => {
  const r = await fetch("vendor/en_ipa.txt"); if (!r.ok) throw new Error($t("getIPA.k1bb25"));
  const m = new Map();
  for (const line of (await r.text()).split("\n")) { const i = line.indexOf("\t"); if (i > 0) m.set(line.slice(0, i), line.slice(i + 1)); }
  return m;
});
function ipaOf(dict, w) {
  w = w.toLowerCase().replace(/[’]/g, "'");
  if (dict.has(w)) return dict.get(w);
  // 词典里没有时去掉常见词尾找原形，标明是原形的音标
  for (const [re, rep] of [[/'s$/, ""], [/ies$/, "y"], [/es$/, ""], [/s$/, ""], [/ied$/, "y"], [/ed$/, ""], [/ed$/, "e"], [/ing$/, ""], [/ing$/, "e"], [/ly$/, ""]]) {
    const b = w.replace(re, rep); if (b !== w && dict.has(b)) return $t("ipaOf.k0wjpb", { b, b2: dict.get(b) });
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
  const e = new Error($t("e.k1y48v")); e.retry = true; throw e;
}
// AI 关着时去「翻译」打开；没有密钥等去「账号与同步」的 AI 服务区（#30）
const noKeyHref = () => (settings.aiOn ? "#/settings/account" : "#/settings/translate");
// 没登录时显示不了的地方写明缺的是什么，整行点了打开账号页登录，返回回到原页（#122）
const LOGIN_WHY = "请先登录";
const loggedOut = m => m === LOGIN_WHY;
const loginText = what => $t("loginText.k1dsc4", { what });
function aiReady() {
  if (!settings.aiOn) return $t("aiReady.k06doj");
  return ai.ready();
}
// 请求组装和响应读取用共用的 shared/ai-call.js（#54）：思考型号放大额度、Claude 下拉型号设 effort low、统一结束原因和提示用语
// 返回 { text, usage:{in,out} }
async function callAI(system, user, { maxTokens = 1500, signal, timeout = 60000 } = {}) {
  const why = aiReady(); if (why) { const e = new Error(why); e.noKey = true; throw e; }
  const p = curProv(); const model = aiModel(p);
  let r = await callOnce(p, { model, system, user, maxTokens }, signal, timeout);
  // 撞到长度上限（没有正文，或正文被截断）：额度加倍重试一次；两次的用量都要记，第二次失败也一样
  if (r.stop === "truncated") {
    const add = u => ({ in: r.usage.in + (u?.in || 0), out: r.usage.out + (u?.out || 0) });
    let r2; try { r2 = await callOnce(p, { model, system, user, maxTokens, boost: 2 }, signal, timeout); }
    catch (e) { e.usage = add(e.usage); throw e; }
    r2.usage = add(r2.usage); r = r2;
  }
  const e = aiStopError(r);
  if (e) { e.retry = e.kind === "empty"; e.usage = r.usage; throw e; } // 已加大上限重试过、或被拒绝：不再重试
  return { text: r.text, usage: r.usage };
}
// 发一次请求，返回 { text, usage, stop }（正文为空、被截断不抛错，由 callAI 判断）
async function callOnce(p, opts, signal, timeout) {
  let auth; try { auth = await ai.headers(); } catch (e) { e.noKey = true; throw e; }
  const ctrl = new AbortController(); let reason = "";
  const t = setTimeout(() => { reason = "timeout"; ctrl.abort(); }, timeout);
  const onAbort = () => { reason = "cancel"; ctrl.abort(); };
  if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort);
  let res;
  try {
    const q = aiRequest(p, opts);
    res = await fetch(ai.url(p) + q.path, {
      method: "POST", signal: ctrl.signal,
      headers: { "content-type": "application/json", ...q.headers, ...auth },
      body: JSON.stringify(q.body),
    });
  } catch (e) {
    const err = new Error(reason === "timeout" ? $t("err.k18k20") : reason === "cancel" ? $t("err.k1d8x3") : $t("err.k0lgfh"));
    err.cancelled = reason === "cancel"; err.retry = !err.cancelled; throw err;
  } finally { clearTimeout(t); signal?.removeEventListener("abort", onAbort); }
  if (!res.ok) throw await aiError(res);
  let j; try { j = await res.json(); } catch { const e = new Error($t("e.k0ey0g")); e.retry = true; throw e; }
  return aiResult(p, j);
}
// 用户母语取「内容语言」（#145，现在固定简体中文，文字和以前一样）；译文、释义用的语言是设置里的目标语言（译文记录按目标语言分开存）
const SYS = `你是外语阅读助手，用户是${langName(contentLang(), "zhShort")}母语者，正在逐句精读外语文章。严格按要求只输出 JSON，不要任何其他文字。`;
const READING_HINT = { ja: "平假名", zh: "汉语拼音（带声调）", en: "IPA 音标", ko: "罗马字" };
async function aiGloss(lang, sentence, tok, tgt, signal) {
  const user = `语言：${LANGS[lang] || lang}\n句子：${sentence}\n要查的词：「${tok.t}」${tok.base && tok.base !== tok.t ? `（词典形：${tok.base}）` : ""}\n\n` +
    `输出 JSON：{"reading":"这个词在这句里的读音，用${READING_HINT[lang] || "该语言通用的注音"}","pos":"词性（用${TARGETS[tgt]}）","base":"词典形/原形","def":"这个词在这句话里的${TARGETS[tgt]}意思，简洁","note":"如果是活用形、助词、语法或固定搭配，用一句${TARGETS[tgt]}说明；否则空字符串"}`;
  const r = await callAI(SYS, user, { maxTokens: 600, signal });
  try { return { g: extractJSON(r.text), usage: r.usage }; } catch (e) { e.usage = r.usage; throw e; }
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
      if (usedTokens(b) >= budgetOf(b)) { tr.state = "budget"; tr.err = $t("translateLoop.k1j0cx", { p: fmtN(budgetOf(b)) }); break; }
      // 一次最多 20 句、约 2000 字
      const batch = []; let len = 0;
      for (const [sid, txt] of list) { if (batch.length && (batch.length >= 20 || len + txt.length > 2000)) break; batch.push([sid, txt]); len += txt.length; }
      const gen = tr.gen, id = reader.id, tgt = settings.target, lang = b.data.lang, ctx = store.ctx();
      batch.forEach(([sid]) => tr.inflight.add(sid));
      if (tr.state !== "retry") tr.state = "running";
      paintAllTr();
      tr.ctrl = new AbortController();
      try {
        const { out, usage } = await aiTranslate(lang, batch, tgt, tr.ctrl.signal);
        addUsage(id, usage, ctx); // 作废的请求也已经花了，照样记用量（账号换过就不记）
        if (gen !== tr.gen || !get("rb_" + id)) continue;
        // 只写仍然存在、原文没变的句子
        const cur = new Map(textOf(id).s.map(s => [s[0], s[1]]));
        const rows = [];
        for (const [sid, txt] of batch) {
          const v = out[sid] ?? out[String(sid)];
          if (typeof v === "string" && cur.get(sid) === txt) rows.push({ kind: "rbx", id: trId(id, tgt, sid), data: { t: v, h: hash(txt) } });
        }
        if (!rows.length) throw Object.assign(new Error($t("translateLoop.k0q3sd")), { retry: true });
        putMany(rows, 8000, ctx); tr.fails = 0; tr.state = "running";
        batch.forEach(([sid]) => tr.manual.delete(sid));
      } catch (e) {
        if (e.usage) addUsage(id, e.usage, ctx);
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
  if (!("speechSynthesis" in window)) { onDone?.(false, $t("say.k1j6j6")); return; }
  const vs = speechSynthesis.getVoices();
  if (vs.length && !voiceFor(lang) && !speech.warned[lang]) { speech.warned[lang] = 1; toast($t("say.k1relw", { p: LANGS[lang] || "" }), 4500); }
  const u = new SpeechSynthesisUtterance(text);
  if (SPEECH_LANG[lang]) u.lang = SPEECH_LANG[lang];
  const v = voiceFor(lang); if (v) u.voice = v;
  u.rate = settings.rate || 1;
  u.onend = () => { if (speech.u === u) { speech.u = null; onDone?.(true); } };
  u.onerror = e => { if (speech.u !== u) return; speech.u = null; if (e.error === "interrupted" || e.error === "canceled") return; onDone?.(false, e.error || $t("onerror.k1m4f5")); };
  speech.u = u; // 留着引用，防止安卓 Chrome 中途回收导致没有 onend
  speechSynthesis.speak(u);
}
// 线条图标（设计走查 8，规格见设计走查效果图-8-9-10/说明.md）
const ICON = {
  play: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="6.5" y="5.5" width="3.6" height="13" rx="1" fill="currentColor"/><rect x="13.9" y="5.5" width="3.6" height="13" rx="1" fill="currentColor"/></svg>',
  more: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  // 句首播放点：22px 实心圆 + 白三角，朗读这句时换成暂停
  pdot: '<svg class="pd-play" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="currentColor"/><path d="M9.5 7.5v9l7-4.5z" fill="#fff"/></svg><svg class="pd-pause" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="currentColor"/><rect x="8.3" y="7.5" width="2.6" height="9" rx=".6" fill="#fff"/><rect x="13.1" y="7.5" width="2.6" height="9" rx=".6" fill="#fff"/></svg>',
  book: '<svg viewBox="0 0 120 96" width="120" height="96" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M60 26c-10-8-26-11-44-10v58c18-1 34 2 44 10 10-8 26-11 44-10V16c-18-1-34 2-44 10z"/><path d="M60 26v58"/><path d="M28 34c8 0 15 1.5 21 4M28 46c8 0 15 1.5 21 4M28 58c8 0 15 1.5 21 4M92 34c-8 0-15 1.5-21 4M92 46c-8 0-15 1.5-21 4M92 58c-8 0-15 1.5-21 4" opacity=".45"/></svg>',
};
function setPlayBtn() {
  const b = $("#play"); if (!b) return;
  b.innerHTML = speech.on ? ICON.pause + `<span>${$t("setPlayBtn.k072ka")}</span>` : ICON.play + `<span>${speech.idx > 0 && speech.bookId === reader.id ? $t("setPlayBtn.k0vcbb") : $t("setPlayBtn.k1g89t")}</span>`;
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
    if (!ok) toast($t("go.k1so3n") + err, 3500);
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
    if (speech.idx >= reader.order.length) { stopSpeech(); playSound("done"); toast($t("next.k0i44j")); return; }
    const sid = reader.order[speech.idx];
    ensureRendered(speech.idx);
    const el = rowEl(sid);
    if (el) { el.classList.add("playing"); if (settings.follow) el.scrollIntoView({ block: "center", behavior: "smooth" }); }
    say(reader.sent.get(sid)[1], reader.lang, (ok, err) => {
      if (!speech.on) return;
      if (!ok) { speech.on = false; setPlayBtn(); $$(".sent.playing").forEach(e => e.classList.remove("playing")); toast($t("next.k0bvzt", { err }), 4000); return; }
      speech.idx++; next();
    });
  };
  next();
}

// ---------- 页面 ----------
const view = { name: "", id: null };
// 没有标题栏：二级页面在左上角显示返回图标（阅读页有「收起」，不再重复）
function setBar(title, back) { document.body.classList.toggle("sub", !!back && view.name !== "read"); }
// 二级页（#45）：共用的二级页顶部（左上角返回 + 页名，右上角留给 ☰），返回回到来的地方，没有来源时去 back
function subPage(title, html, back = "#/settings") {
  setBar(title, back);
  $("#view").innerHTML = subTopHTML(title) + html;
  bindSubTop($("#view"), back);
}
// 字号四档（#45）；旧版本存的任意字号按最近的一档显示
const SIZES = [[16, $t("SIZES.k02uky")], [20, $t("SIZES.k1dq89")], [24, $t("SIZES.k09ii1")], [28, $t("SIZES.k0s4b2")]];
const sizeStep = v => SIZES.reduce((a, b) => (Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a))[0];
function darkOf() { return settings.theme === "system" ? "auto" : settings.theme; }
// 右上角 ☰：阅读与朗读的常用选项，改动立即生效
// ☰ 菜单用共用外壳（shared/ui.js，#43、#108）：从 ☰ 展开、点遮罩或系统返回收起；里面的选项还是书读自己的
let quick = null;
function closeQuick() { if (quick) { const q = quick; quick = null; q.close(); } }
function openQuick() {
  if (quick) return closeQuick();
  // ☰ 是快捷入口：每一项在设置里都有（字号在「显示」，语速、自动滚动、音量在「朗读与声音」，译文在阅读页工具条）
  const html = `<div class="ui-field"><div class="ui-field-label">${$t("html.k0d9xd")}</div>${segHTML("q-size", sizeStep(settings.size), SIZES, $t("html.k0d9xd"))}</div>` +
    sliderHTML({ id: "q-rate", label: $t("html.k0r3x2"), min: 50, max: 150, step: 10, value: Math.round(settings.rate * 100) }) +
    chk("q-tr", settings.showTr, $t("html.k0oqx7")) + chk("q-follow", settings.follow, $t("html.k1myo9")) +
    sliderHTML({ id: "q-snd", label: $t("html.k11p82"), value: settings.soundVolume ?? 30 });
  const L = openUIMenu({ anchor: $("#qbtn"), content: html, label: $t("L.k1yyx3"), onClose: () => { if (quick === L) quick = null; } });
  if (!L) return;
  quick = L; L.el.id = "qmenu"; L.el.classList.add("qmenu-body");
  // 设置页上同一项同时显示时一起更新（R27-15）
  const mirror = (id, v, label = v) => { const el = $("#" + id); if (!el) return; if (el.type === "checkbox") el.checked = v; else el.value = v; const t = $("#" + id + "-v"); if (t) t.textContent = label; };
  const mirrorSeg = (id, v) => $$(`#${id} button[data-v]`).forEach(b => { const on = b.dataset.v === String(v); b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
  bindSeg($("#q-size"), v => { settings.size = +v; applySize(); saveSettings(); mirrorSeg("ui-d-size", settings.size); });
  bindSlider(L.el, "q-rate", v => { settings.rate = v / 100; saveSettings(); mirror("rate", v, v + "%"); });
  bindSlider(L.el, "q-snd", v => { settings.soundVolume = v; saveSettings(); mirror("sndvol", v, v + "%"); });
  $("#q-snd").onchange = () => playSound("success"); // 试听
  $("#q-tr").onchange = e => { settings.showTr = e.target.checked; saveSettings(); $("#sents")?.classList.toggle("hide-tr", !settings.showTr); };
  $("#q-follow").onchange = e => { settings.follow = e.target.checked; saveSettings(); mirror("follow", settings.follow); };
}
// 显示：字体、主题、亮度
// 手机状态栏颜色跟页面顶部一致（设计走查 5）：浅色 #f5f5f7，深色 #000000；跟随系统时系统一切换也跟着变
function paintStatusBar() { const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = document.documentElement.dataset.theme === "dark" ? "#000000" : "#f5f5f7"; }
new MutationObserver(paintStatusBar).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
function applyDisplay() {
  applyDark(darkOf()); // 共用：深色模式（跟随系统时随系统切换）
  paintStatusBar();
  document.body.classList.toggle("font-serif", settings.font === "serif");
  setBrightness(settings.brightness); // 共用：亮度遮罩（☰、底部标签、弹出层、提示条不变暗）
}
function setTab(t) { $$("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
// 应用内菜单（书籍 ⋯、翻译方式、翻译控制、句子菜单）。第四轮 R4-01：
//   打开时记下账号和代次 c0；换账号、退出、别的标签换了账号（onCancel）时全部关闭（不再显示旧账号的书名）；
//   点按钮时账号已经变了：只关闭、不执行；执行时整个按钮动作（包括其中的原生确认框/输入框之后的写入）都绑定 c0，
//   确认框弹出期间换了账号，写入在数据库事务里核对归属被拒绝。
function closeMenus() { closeAllLayers(); }
// 底部弹层用共用的 openSheet（设计走查 1、16～19）：可以下滑关闭，返回键先关弹层，层级在底栏、☰、返回之上，换页时自动关闭；
// 已经有弹层开着时不再开新的（走查 19）。选了按钮先关弹层再执行，所以按钮里可以再开下一层（如「翻译模式」）。
function sheet(title, html, bind) {
  if (layerOpen()) return null;
  const c0 = opCtx || store.ctx();
  const L = openSheet({ content: `<div class="rd-box">${title ? `<div class="muted rd-title">${esc(title)}</div>` : ""}${html}</div>`, label: title || $t("L.k1yyx3"), cls: "rd-menu" });
  [...L.el.querySelectorAll(".rd-box > *")].forEach((el, k) => el.style.setProperty("--i", k));
  const run = fn => { L.close(); if (!sameCtx(c0)) { toast($t("run.k1qcdd")); return; } inCtx(c0, fn); };
  bind?.(L, run);
  return L;
}
function menu(title, buttons) {
  sheet(title, buttons.map((b, i) => `<button class="${b.cls || "secondary"}" data-i="${i}">${esc(b.label)}</button>`).join("") + `<button class="ghost" data-i="-1">${$t("menu.k1589w")}</button>`, (L, run) => {
    L.el.addEventListener("click", e => { const i = e.target.closest("button[data-i]")?.dataset.i; if (i == null) return; if (+i < 0) return L.close(); run(() => buttons[+i].fn()); });
  });
}
// 代替系统确认框（走查 2）：文字 + 主按钮 + 取消，结果用 Promise 返回；弹层被下滑、返回键、换页关掉都算取消
function ask(msg, okLabel = $t("ask.k0r7xf"), { danger = false } = {}) {
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    const L = sheet("", `<div class="rd-msg">${esc(msg).replace(/\n/g, "<br>")}</div><button class="${danger ? "danger" : ""}" data-ok>${esc(okLabel)}</button><button class="ghost" data-no>${$t("L.k1589w")}</button>`, (L) => {
      L.el.querySelector("[data-ok]").onclick = () => { fin(true); L.close(); };
      L.el.querySelector("[data-no]").onclick = () => { fin(false); L.close(); };
    });
    if (!L) return fin(false);
    const t = setInterval(() => { if (!L.mask.isConnected) { clearInterval(t); fin(false); } }, 300);
  });
}
// 代替系统输入框（走查 2，重命名用）
function askText(title, value, okLabel = $t("askText.k1c3ma")) {
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    const L = sheet(title, `<input class="rd-input" value="${esc(value)}" autocomplete="off"><button data-ok>${esc(okLabel)}</button><button class="ghost" data-no>${$t("L.k1589w")}</button>`, (L) => {
      const inp = L.el.querySelector(".rd-input");
      const ok = () => { fin(inp.value); L.close(); };
      L.el.querySelector("[data-ok]").onclick = ok; inp.onkeydown = e => { if (e.key === "Enter") ok(); };
      L.el.querySelector("[data-no]").onclick = () => { fin(null); L.close(); };
      setTimeout(() => { inp.focus(); inp.select(); }, 350);
    });
    if (!L) return fin(null);
    const t = setInterval(() => { if (!L.mask.isConnected) { clearInterval(t); fin(null); } }, 300);
  });
}

// 书架
function readPct(id) {
  const p = get("rbp_" + id)?.data; const s = textOf(id).s; const n = s.length; if (!p || n <= 1) return 0;
  const i = s.findIndex(x => x[0] === p.sid);
  const idx = i >= 0 ? i : Math.min(p.idx ?? 0, n - 1);
  return Math.round(idx / (n - 1) * 100);
}
function homeView() {
  setBar($t("homeView.k0ni0s")); setTab("home");
  const list = books();
  $("#view").innerHTML = (list.length ? list.map(b => {
    const id = b.id.slice(3); const d = b.data;
    return `<div class="card book-row" data-id="${id}"><a class="book" href="#/read/${id}"><h3><span class="lang">${esc(LANGS[d.lang] || d.lang)}</span>${esc(d.title)}${d.localOnly ? `<span class="lang" title="${$t("homeView.k1nwyd")}">${$t("homeView.k1bmj1")}</span>` : ""}</h3>\n      <div class="muted">${$t("homeView.k0dkju", { n: fmtN(d.n) })} <b class="rp"></b> · <span class="trp"></span>${d.openedAt ? " · " + fmtDate(d.openedAt) : ""}</div><div class="bar-mini" title="${$t("homeView.k0magb")}"><div></div></div></a>\n      <button class="more-btn" aria-label="${$t("homeView.k06a5c")}">${ICON.more}</button></div>`;
  }).join("") : `<div class="empty2">${ICON.book}<h2>${$t("homeView.k0gt94")}</h2><a class="btn" href="#/import">${$t("homeView.k1m1mu")}</a></div>`) +
    "";
  $$(".book-row .more-btn").forEach(btn => btn.onclick = () => bookMenu(btn.closest(".book-row").dataset.id));
  paintShelfProgress();
}
function bookMenu(id) {
  const b = get("rb_" + id); if (!b) return;
  const tgt = settings.target;
  menu(b.data.title, [ // 书菜单顶部只写书名（走查 14）
    { label: $t("bookMenu.k1myiu"), fn: async () => { const c0 = store.ctx(); const t = await askText($t("t.k1myiu"), b.data.title); if (t?.trim() && sameCtx(c0) && get(b.id)) inCtx(c0, () => { put("rb", b.id, { ...get(b.id).data, title: t.trim() }); homeView(); }); } },
    { label: $t("bookMenu.k0om3e", { p: TR_MODES[trModeOf(b)] }), fn: () => pickTrMode(id) },
    { label: $t("bookMenu.k0wlrz", { p: TARGETS[tgt] }), fn: async () => {
      const c0 = store.ctx();
      if (!(await ask($t("fn.k0w444"), $t("fn.k0380a"), { danger: true })) || !sameCtx(c0)) return;
      trCancel(); remove(idsOfBook(id, ["rbx_", "rbg_"]).filter(k => k.startsWith(`rbx_${id}_${tgt}_`) || k.startsWith(`rbg_${id}_${tgt}_`)));
      toast($t("fn.k0ksmr")); homeView();
    } },
    { label: $t("bookMenu.k1t2vi"), cls: "danger", fn: async () => { const c0 = store.ctx(); if (!(await ask($t("fn.k1w36r", { title: b.data.title }), $t("fn.k1t2vi"), { danger: true })) || !sameCtx(c0)) return; trCancel(); remove(idsOfBook(id)); homeView(); } },
  ]);
}
function pickTrMode(id) {
  const b = get("rb_" + id); if (!b) return;
  menu($t("pickTrMode.k0io13"), Object.entries(TR_MODES).map(([k, name]) => ({ label: `${k === trModeOf(b) ? "✓ " : ""}${name}`, fn: async () => {
    const c0 = store.ctx();
    if (k === "full" && (!(await confirmFull(id)) || !sameCtx(c0) || !get(b.id))) return;
    put("rb", b.id, { ...get(b.id).data, trMode: k }); trCancel("idle");
    if (view.name === "read") { paintAllTr(); kickTranslate(); } else homeView();
  } })));
}
async function confirmFull(id) {
  const b = get("rb_" + id); const tgt = settings.target;
  const left = textOf(id).s.filter(s => trOf(id, s[0], tgt) == null).map(s => s[1]);
  if (!left.length) return true;
  return ask(fullMsg(left, b.data.lang, budgetOf(b)), $t("confirmFull.k0vcbb"));
}
const fullMsg = (sents, lang, budget) => $t("fullMsg.k1hang", { length: fmtN(sents.length), p: fmtN(estimateTokens(sents, lang)), name: PROVIDERS[curProv()].name, p2: aiModel(), budget: fmtN(budget) });
function paintShelfProgress() {
  if (view.name !== "home") return;
  for (const row of $$(".book-row")) {
    const id = row.dataset.id; const b = get("rb_" + id); if (!b) continue;
    const n = textOf(id).s.length || b.data.n; const pct = readPct(id);
    $(".rp", row).textContent = pct + "%";
    $(".bar-mini div", row).style.width = pct + "%";
    const mode = trModeOf(b);
    $(".trp", row).textContent = sameLang(b.data.lang, settings.target) ? $t("paintShelfProgress.k1g7tb") : mode === "none" ? $t("paintShelfProgress.k1m203") : $t("paintShelfProgress.k00quy", { p: fmtN(trCount(id)), n: fmtN(n) });
  }
}

// 导入
function importView() {
  setBar($t("importView.k1m1mu")); setTab("import");
  $("#view").innerHTML = `<div class="card importbox">\n    <label>${$t("importView.k1aybo")}</label>\n    <div class="filepick"><label for="file" class="btn secondary">${$t("importView.k1brux")}</label><span id="fname" class="muted"></span></div>\n    <input type="file" id="file" class="vh" accept=".txt,.text,.md,.docx,.csv,.srt,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document">\n    <div id="encrow" style="display:none"><label>${$t("importView.k0pa3t")}</label><select id="enc">${Object.entries(ENCODINGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>\n    <label>${$t("importView.k0hs3v")}</label>\n    <textarea id="paste" style="font-family:inherit;font-size:15px"></textarea>\n    <div id="pvbox" style="display:none"><label>${$t("importView.k0k2jp")}</label><div id="pv" class="preview"></div></div>\n    <label>${$t("importView.k04okt")}</label><input id="ttl">\n    <label>${$t("importView.k0vtd2")}</label>\n    <select id="lang"><option value="auto">${$t("importView.k13lq1")}</option>${Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>\n    <label>${$t("importView.k0io13")}</label>\n    <select id="trmode">${Object.entries(TR_MODES).map(([k, n]) => `<option value="${k}" ${k === settings.trMode ? "selected" : ""}>${n}</option>`).join("")}</select>\n    <label class="chk" data-press="switch"><span>${$t("importView.k1nwyd")}</span><input type="checkbox" role="switch" id="localonly"></label>\n    ${store.locked ? `<a class="login-link imp-login" href="#/settings/account">${loginText($t("importView.k1m1mu"))}</a>` : ""}\n    <button id="go" style="width:100%;margin-top:12px">${$t("importView.k1m1mu")}</button>\n  </div>`; // 没登录时在导入按钮上方写明（设计走查 11，同 #122）
  let file = null; // { kind, bytes, enc, text, name }
  const curText = () => file ? file.text : $("#paste").value;
  const refresh = () => {
    const t = curText();
    $("#lang").options[0].textContent = t.trim() ? $t("refresh.k17pnh", { p: LANGS[detectLang(t)] }) : $t("refresh.k13lq1");
    $("#pvbox").style.display = file ? "" : "none";
    if (file) $("#pv").textContent = t.slice(0, 400) + (t.length > 400 ? "…" : "");
  };
  $("#file").onchange = async e => {
    const f = e.target.files[0]; file = null; $("#encrow").style.display = "none"; if (!f) return refresh();
    try {
      file = { ...(await readFile(f)), name: f.name.replace(/\.[^.]+$/, "") };
      if (file.kind === "text") { $("#encrow").style.display = ""; $("#enc").value = file.enc; }
      if (!$("#ttl").value) $("#ttl").value = file.name;
      $("#fname").textContent = f.name;
      $("#paste").value = "";
    } catch (err) { file = null; playSound("error"); toast(err.message, 4500); e.target.value = ""; $("#fname").textContent = ""; }
    refresh();
  };
  $("#enc").onchange = e => { if (!file?.bytes) return; try { file.text = decodeAs(file.bytes, e.target.value); file.enc = e.target.value; } catch { toast($t("onchange.k02pv1")); } refresh(); };
  $("#paste").oninput = () => { file = null; $("#file").value = ""; $("#fname").textContent = ""; $("#encrow").style.display = "none"; refresh(); };
  $("#go").onclick = async () => {
    const btn = $("#go"); if (btn.disabled) return;
    const text = curText();
    if (!text.trim()) return toast($t("onclick.k0eawy"));
    const sel = $("#lang").value; const lang = sel === "auto" ? detectLang(text) : sel;
    let trMode = $("#trmode").value;
    // 导入从这里开始绑定当前账号：读文件、分句、确认、写入都用这个 ctx；中途换账号就作废
    const ctx = store.ctx(), gen = importGen;
    if (store.locked) return toast($t("onclick.k1iawd"));
    btn.disabled = true; btn.textContent = $t("onclick.k1gr26");
    try {
      if (trMode === "full" && lang !== settings.target) {
        const sents = (await splitSentences(text, lang)).map(s => s[0]);
        if (gen !== importGen) throw Object.assign(new Error($t("onclick.k1u3sz")), { cancelled: true });
        if (!(await ask(fullMsg(sents, lang, settings.budget), $t("onclick.k0vcbb")))) trMode = "ondemand";
      }
      const id = await createBook({ title: $("#ttl").value.trim(), text, lang, src: file ? file.kind : "paste", trMode, localOnly: $("#localonly").checked, ctx, gen },
        p => { if (gen === importGen) btn.textContent = $t("id.k0on9o", { p: Math.round(p * 100) }); });
      playSound("done"); toast($t("onclick.k0xa5d")); location.hash = "#/read/" + id;
    } catch (err) { console.error(err); playSound("error"); toast((err.cancelled ? "" : $t("onclick.k02dv9")) + (err.message || err), 4500); if (gen === importGen) { btn.disabled = false; btn.textContent = $t("onclick.k1m1mu"); } }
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
  if (!b) { $("#view").innerHTML = `<div class="empty">${$t("readView.k1p2km")}</div>`; setBar($t("readView.k0ni0s"), "#/"); return; }
  document.body.classList.add("reading");
  setBar(b.data.title, "#/");
  put("rb", b.id, { ...b.data, openedAt: Date.now() }, 15000);
  clearTimeout(reader.posTimer);
  Object.assign(reader, { id, lang: b.data.lang, toks: new Map(), sel: null, selSid: null, topSid: null, visible: new Set() });
  tr.manual.clear(); trCancel("idle"); tr.err = "";
  if (speech.bookId !== id) stopSpeech();
  $("#view").innerHTML = `<div class="rtools">\n      <button type="button" class="ui-back" id="close" data-press="icon" aria-label="${$t("readView.k0omyt")}"><span aria-hidden="true">‹</span></button>\n      <button id="play" data-press="secondary">${ICON.play}<span>${$t("readView.k1g89t")}</span></button>\n      <span class="grow" id="rstat"></span>\n    </div><div id="sents" class="${settings.showTr ? "" : "hide-tr"}"></div>`;
  $("#play").onclick = () => {
    if (speech.on) { stopSpeech(true); return; }
    const from = speech.bookId === reader.id && speech.idx > 0 ? speech.idx : Math.max(0, reader.idxOf(reader.selSid ?? reader.topSid));
    playFrom(from);
  };
  $("#close").onclick = () => { location.hash = "#/"; };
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
  return `<div class="sent${p ? " para" : ""}" data-sid="${sid}">\n      <div class="ops"><button class="smore" aria-label="${$t("rowHTML.k06a5c")}">${ICON.more}</button></div>\n      <div class="rd"></div><div class="src"><button class="say pdot" aria-label="${$t("rowHTML.k0qkkr")}">${ICON.pdot}</button><span class="stx">${esc(txt)}</span></div><div class="gl"></div><div class="tr"></div></div>`;
}
function renderWindow(center) {
  const n = reader.order.length;
  reader.a = Math.max(0, Math.min(center - 20, n - WIN.first)); reader.b = Math.min(n, reader.a + WIN.first);
  reader.toks = new Map(); reader.visible = new Set();
  const box = $("#sents");
  box.innerHTML = `<div id="top-sent" class="sentinel"></div>${reader.order.slice(reader.a, reader.b).map(rowHTML).join("")}<div id="bot-sent" class="sentinel"></div>`;
  reader.io?.disconnect(); reader.sio?.disconnect();
  // 被顶部工具栏挡住的部分不算"看得到"，这样记下的位置和恢复的位置一致
  const rt = $(".rtools"); const headH = (rt ? parseFloat(getComputedStyle(rt).top) || 0 : 0) + (rt?.offsetHeight || 54) + 8;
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
  if (tr.inflight.has(sid)) return tr.state === "retry" ? $t("trPlaceholder.k0k8en") : $t("trPlaceholder.k0e70f");
  if (tr.state === "nokey") return loggedOut(tr.err) ? loginText($t("trPlaceholder.k0oqx7")) : (tr.err || $t("trPlaceholder.k0x0ia"));
  if (tr.state === "offline") return $t("trPlaceholder.k1hsp9");
  if (tr.state === "budget") return $t("trPlaceholder.k14z0s");
  if (tr.state === "error") return $t("trPlaceholder.k1hm9d");
  if (tr.state === "paused") return $t("trPlaceholder.k0srra");
  if (mode === "manual") return tr.manual.has(sid) ? $t("trPlaceholder.k0j5jg") : $t("trPlaceholder.k109lo");
  return reader.visible.has(sid) || tr.state === "running" ? $t("trPlaceholder.k0j5jg") : "";
}
function paintTr(sid) {
  const el = rowEl(sid); if (!el) return;
  const box = $(".tr", el); const v = trOf(reader.id, sid);
  if (v != null) { box.textContent = v; box.classList.remove("wait", "login-link"); delete box.dataset.press; }
  else { box.textContent = trPlaceholder(sid); box.classList.add("wait"); const lg = tr.state === "nokey" && loggedOut(tr.err); box.classList.toggle("login-link", lg); if (lg) box.dataset.press = "row"; else delete box.dataset.press; }
}
function paintAllTr() { if (view.name !== "read") return; $$(".sent").forEach(el => paintTr(Number(el.dataset.sid))); paintStatus(); }
function paintStatus() {
  const el = $("#rstat"); if (!el) return;
  const b = get("rb_" + reader.id); if (!b) return;
  const n = reader.order.length; const pos = reader.idxOf(reader.topSid) + 1;
  // 翻译入口放在最前面，窄屏截断时只截掉后面的句数
  let s = $t("s.k0dwv1", { p: fmtN(Math.max(pos, 1)), n: fmtN(n) });
  if (needTr(b)) {
    const st = { running: $t("st.k023ds"), retry: $t("st.k1l0p4"), paused: $t("st.k0lsqc"), error: $t("st.k12db3"), offline: $t("st.k1hsp9"), nokey: loggedOut(tr.err) ? loginText($t("st.k0rgjh")) : $t("st.k0j2yo"), budget: $t("st.k1w5zy") }[tr.state] || TR_MODES[trModeOf(b)];
    s = `<a href="#" id="trctl">${st}</a><span class="cnt">${$t("paintStatus.k1mzpt", { s, p: fmtN(trCount(reader.id)) })}</span>`;
  }
  el.innerHTML = s; el.title = tr.err || "";
  const c = $("#trctl");
  if (c) {
    c.classList.toggle("login-link", tr.state === "nokey" && loggedOut(tr.err));
    c.onclick = e => { e.preventDefault(); if (tr.state === "nokey" && loggedOut(tr.err)) { location.hash = "#/settings/account"; return; } trControl(); };
  }
}
function trControl() {
  const b = get("rb_" + reader.id); if (!b) return;
  const btns = [];
  if (tr.state === "running" || tr.state === "retry") btns.push({ label: $t("trControl.k0qntv"), fn: () => trCancel("paused") });
  if (["paused", "error", "offline"].includes(tr.state)) btns.push({ label: $t("trControl.k0nod9"), fn: trResume });
  if (tr.state === "budget") btns.push({ label: $t("trControl.k10hl5", { p: fmtN(budgetOf(b) * 2) }), fn: () => { put("rb", b.id, { ...get(b.id).data, budget: budgetOf(b) * 2 }); trResume(); } });
  if (tr.state === "nokey") btns.push({ label: $t("trControl.k1cns5"), fn: () => { location.hash = noKeyHref(); } });
  btns.push({ label: $t("trControl.k0om3e", { p: TR_MODES[trModeOf(b)] }), fn: () => pickTrMode(reader.id) });
  menu((tr.err ? tr.err + " · " : "") + $t("trControl.k0yiom", { p: fmtN(usedTokens(b)), p2: fmtN(budgetOf(b)) }), btns);
}
// 每种语言各排一队：日语词典还在下载时，打开英语书不用等它
const tokQueues = {};
// 分词失败（如日语词典下载失败）后：屏幕上还没分词的句子重新排队。失败后 3 秒自动重试一次，之后点提示或恢复联网时再试
let tokRetry = { id: "", n: 0, t: 0 };
function retryVisibleToks() { clearTimeout(tokRetry.t); for (const sid of reader.visible) tokenizeRow(sid); }
function onTokFail(id, e) {
  if (reader.id !== id || view.name !== "read") return;
  if (tokRetry.id !== id) tokRetry = { id, n: 0, t: 0 };
  clearTimeout(tokRetry.t);
  if (tokRetry.n++ < 1) { tokRetry.t = setTimeout(() => { if (reader.id === id && view.name === "read") retryVisibleToks(); }, 3000); return; }
  toast($t("onTokFail.k1qjz9") + (e.message || e) + $t("onTokFail.k1khxj"), 8000, retryVisibleToks);
}
addEventListener("online", () => { if (view.name === "read" && reader.visible?.size) retryVisibleToks(); });
function tokenizeRow(sid) {
  if (reader.toks.has(sid)) return;
  const s = reader.sent.get(sid); if (!s) return;
  reader.toks.set(sid, null);
  const id = reader.id, lang = reader.lang;
  // 一句一句排队分词，不同时开很多个
  tokQueues[lang] = (tokQueues[lang] || Promise.resolve()).then(async () => {
    if (reader.id !== id || reader.sent.get(sid) !== s || !rowEl(sid)) { if (reader.toks.get(sid) === null) reader.toks.delete(sid); return; }
    try {
      const toks = await tokenize(s[1], lang);
      if (reader.id !== id || reader.sent.get(sid) !== s) return;
      const el = rowEl(sid); if (!el) { reader.toks.delete(sid); return; }
      reader.toks.set(sid, toks);
      $(".stx", el).innerHTML = toks.map((t, i) => t.w ? `<span class="t" data-i="${i}">${esc(t.t)}</span>` : esc(t.t)).join("");
      if (reader.sel?.sid === sid) markSel();
      if (tokRetry.id === id) tokRetry.n = 0;
    } catch (e) { console.error(e); reader.toks.delete(sid); onTokFail(id, e); }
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
  if (e.target.closest(".say")) { if (rowEl(sid)?.classList.contains("playing")) return stopSpeech(true); return speakOne(sid); } // 朗读这句时点暂停 = 停下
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
  if (tr.state === "nokey") { location.hash = noKeyHref(); return; }
  if (["paused", "error", "offline"].includes(tr.state)) return trResume();
  if (tr.state === "budget") return trControl();
  if (trModeOf(b) === "manual") { tr.manual.add(sid); paintTr(sid); kickTranslate(0); }
}
// 加入单词本：和刷题 App、单词go 的单词本是同一个题库。按书的语言分开（和单词go #65 约定一致）：
// 日语 → vocabulary-book-ja / vocab_ja_<写法>，韩语 → vocabulary-book-ko / vocab_ko_<写法>，其他语言 → vocabulary-book / vocab_<词>
const VOCAB_BOOKS = { ja: { deck: "vocabulary-book-ja", pre: "vocab_ja_", name: $t("VOCAB_BOOKS.k0w7hn") }, ko: { deck: "vocabulary-book-ko", pre: "vocab_ko_", name: $t("VOCAB_BOOKS.k0yt9d") } };
const VOCAB_DEFAULT = { deck: "vocabulary-book", pre: "vocab_", name: $t("VOCAB_DEFAULT.k0d9f3") };
const vocabBook = lang => VOCAB_BOOKS[lang] || VOCAB_DEFAULT;
// 写法：日语用 kuromoji 的原形（不随 AI 回答变化，id 稳定）；韩语用 AI 给的谚文原形（去掉同形号）；其他语言照旧（AI 原形优先）
function vocabTerm(tok, g, lang = reader.lang) {
  const clean = v => String(v || "").normalize("NFC").replace(/\s+/g, " ").trim();
  if (lang === "ja") return clean(tok.base || g?.base || tok.t);
  if (lang === "ko") return clean(String(g?.base || "").replace(/(?:[#＃]\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+|(?<=[\uAC00-\uD7A3])\d{1,2})$/, "")) || clean(tok.t);
  return clean(g?.base || tok.base || tok.t);
}
const vocabId = (tok, g, lang = reader.lang) => vocabBook(lang).pre + encodeURIComponent(vocabTerm(tok, g, lang));
function addVocab(tok, g, sentence, btn) {
  const term = vocabTerm(tok, g), B = vocabBook(reader.lang);
  if (!term || term.length > 120) return toast($t("addVocab.k1vk8b"));
  const id = B.pre + encodeURIComponent(term);
  if (get(id)) { toast($t("addVocab.k0hl2x")); return; }
  const list = [];
  if (!get(B.deck)) list.push({ kind: "deck", id: B.deck, data: { name: B.name, subject: $t("addVocab.k1xf8m"), newPerDay: 20, sessionSize: 20 } });
  const r = g?.r || tok.r || "";
  // 单词本会同步到云端；「只存在这台设备」的书里的原句不放进去（只放词和释义）
  const bk = items.get("rb_" + reader.id); const priv = !!(bk && (bk.local || bk.data?.localOnly));
  list.push({ kind: "card", id, data: { type: "flash", q: term, a: [r, g?.pos ? `【${g.pos}】` : "", g?.def || ""].filter(Boolean).join(" "), ...(priv ? {} : { note: sentence }), deckId: B.deck, order: Date.now(), from: $t("addVocab.k0ni0s") } });
  putMany(list);
  if (btn) { btn.textContent = $t("addVocab.k1gdwg"); btn.disabled = true; }
  toast($t("addVocab.k155jm"));
}
function glossHTML(tok, g, loading) {
  const inBook = !!get(vocabId(tok, g));
  // 查询中先不让加：AI 回答前加进去的是原样写法、没有释义，回答后又会算出原形，多出一张卡（R98-2）
  return `<button class="addv small ghost" ${inBook || loading ? "disabled" : ""}>${inBook ? $t("glossHTML.k1gdwg") : $t("glossHTML.k0bfj8")}</button><span class="w">${esc(g?.base && g.base !== tok.t ? `${tok.t}（${g.base}）` : tok.t)}</span>` +
    (g?.pos ? `<span class="pos">${esc(g.pos)}</span>` : !g && tok.pos ? `<span class="pos">${esc(tok.pos.split(",")[0])}</span>` : "") +
    (loading ? `<span class="muted"> ${$t("glossHTML.k02k6b")}</span>` : esc(g?.def || "")) + (g?.note ? `<span class="gnote">${esc(g.note)}</span>` : "");
}
const glossInflight = new Map(); // 同一个词同时只发一个请求
async function showGloss(sid, tok) {
  // 发请求时就把书、句、词位置、原文、目标语言固定下来
  const id = reader.id, tgt = settings.target, s = reader.sent.get(sid), lang = reader.lang, ctx = store.ctx();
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
        let g, usage;
        try { ({ g, usage } = await aiGloss(lang, s[1], tok, tgt)); }
        catch (e) { if (e.usage) addUsage(id, e.usage, ctx); throw e; } // 失败的请求也花了用量，照样记
        addUsage(id, usage, ctx);
        // 书还在、这句原文没变、账号没换，才保存
        if (!get("rb_" + id) || textOf(id).s.find(x => x[0] === sid)?.[1] !== s[1]) return null;
        const rec = { w: tok.t, r: tok.r || String(g.reading || ""), pos: String(g.pos || ""), base: String(g.base || ""), def: String(g.def || ""), note: String(g.note || ""), h: hash(s[1]), ai: 1 };
        put("rbg", key, rec, 8000, ctx);
        return rec;
      })().finally(() => glossInflight.delete(key));
      glossInflight.set(key, p);
    }
    const rec = await p;
    if (rec && stillHere()) { const r2 = rowEl(sid); if (r2) { $(".rd", r2).textContent = rec.r; $(".gl", r2).innerHTML = glossHTML(tok, rec); } }
  } catch (err) {
    if (!stillHere()) return;
    const r2 = rowEl(sid); if (!r2) return;
    $(".gl", r2).innerHTML = `<span class="w">${esc(tok.t)}</span> ${loggedOut(err.message) ? `<a class="login-link" href="#/settings/account">${loginText($t("showGloss.k0inpi"))}</a>` : `<span class="muted">${err.noKey ? `<a href="${noKeyHref()}">${esc(err.message)}</a>` : esc(err.message) + $t("showGloss.k1khxj")}</span>`}`;
  }
}
// 句子菜单：朗读 / 翻译 / 合并 / 拆开
function sentMenu(sid) {
  const idx = reader.idxOf(sid); const s = reader.sent.get(sid);
  const btns = [{ label: $t("btns.k1g89t"), fn: () => speakOne(sid) }, { label: $t("btns.k0z3ol"), fn: () => speakOne(sid, true) }, { label: $t("btns.k1jc8w"), fn: () => playFrom(idx) }];
  const b = get("rb_" + reader.id);
  if (b && needTr(b) && trOf(reader.id, sid) == null) btns.push({ label: $t("sentMenu.k04kce"), fn: () => { tr.manual.add(sid); if (["paused", "error"].includes(tr.state)) trResume(); else kickTranslate(0); paintTr(sid); } });
  if (idx < reader.order.length - 1) btns.push({ label: $t("sentMenu.k1cnp3"), fn: () => mergeNext(sid) });
  if (reader.sel?.sid === sid && reader.sel.i > 0) btns.push({ label: $t("sentMenu.k0m1ix", { t: reader.toks.get(sid)[reader.sel.i].t }), fn: () => splitAt(sid, reader.toks.get(sid)[reader.sel.i].start) });
  else btns.push({ label: $t("sentMenu.k1rrwd"), fn: () => toast($t("fn.k1en4q")) });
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

// 设置：首页只放分类入口，具体选项在二级页面
const chk = (id, on, label) => `<label class="chk" data-press="switch"><span>${label}</span><input type="checkbox" role="switch" id="${id}" ${on ? "checked" : ""}></label>`; // 开关整行（#91）
function settingsView(sub) {
  if (sub === "translate") return aiSettingsView();
  if (sub === "ai") { replaceNav("#/settings/translate"); return; } // 旧地址（AI 服务商和密钥已移到「账号与同步」，#30）
  if (sub === "reading") { replaceNav("#/settings/sound"); return; } // 旧地址
  if (sub === "sound") return readingSettingsView();
  if (sub === "account") return accountSettingsView();
  if (sub === "display") return displaySettingsView();
  setBar($t("settingsView.k1vmub")); setTab("settings");
  // 共用的设置首页（#45）：本 App 专有分类 → 显示 → 声音 → 账号与同步；AI 服务在账号页里（#30）
  $("#view").innerHTML = settingsHomeHTML([
    { href: "#/settings/translate", label: $t("settingsView.k0rgjh"), kind: "app" },
    { href: "#/settings/display", label: $t("settingsView.k1x51k"), kind: "display" },
    { href: "#/settings/sound", label: $t("settingsView.k0t39s"), kind: "sound" },
    { href: "#/settings/account", label: $t("settingsView.k1f14y"), kind: "account" },
  ]);
  // Demo 版才有：清掉 Demo 的本地数据、缓存、登录，回到刚安装的样子（#123）。正式版没有 window.__DEMO_ENV__，不显示
  if (window.__DEMO_ENV__?.reset) {
    $("#view").insertAdjacentHTML("beforeend", `<div class="ui-setlist" style="margin-top:12px"><a class="ui-setrow" data-press="row" href="#" id="demo-reset"><span class="ui-grow">${$t("settingsView.k06jjw")}</span></a></div>`);
    $("#demo-reset").onclick = e => { e.preventDefault(); ask($t("onclick.k1qo06"), $t("onclick.k1dpej"), { danger: true }).then(ok => { if (ok) window.__DEMO_ENV__.reset(); }); };
  }
}
function aiSettingsView() {
  setTab("settings");
  // 书读专有的翻译选项；服务商、密钥、模型、用量上限在「账号与同步」的 AI 服务区（#30）
  subPage($t("aiSettingsView.k0rgjh"), `<div class="card">${chk("aion", settings.aiOn, $t("aiSettingsView.k1jal7"))}</div>\n  <div class="card">\n    <label>${$t("aiSettingsView.k1n7q2")}</label><select id="target">${Object.entries(TARGETS).map(([k, v]) => `<option value="${k}" ${k === settings.target ? "selected" : ""}>${v}</option>`).join("")}</select>\n    <label>${$t("aiSettingsView.k0fx7v")}</label><select id="trmode">${Object.entries(TR_MODES).map(([k, n]) => `<option value="${k}" ${k === settings.trMode ? "selected" : ""}>${n}</option>`).join("")}</select>\n    <label>${$t("aiSettingsView.k0ooxq")}</label><input id="budget" type="number" min="1000" step="10000" value="${settings.budget}">\n    <button id="ai-test" class="secondary" style="width:100%;margin-top:14px">${$t("aiSettingsView.k1fmxs")}</button>\n  </div>`);
  $("#aion").onchange = e => { settings.aiOn = e.target.checked; saveSettings(); if (!settings.aiOn) trCancel("idle"); else if (["nokey", "error"].includes(tr.state)) tr.state = "idle"; };
  const save = () => {
    const tgt = $("#target").value; const tgtChanged = tgt !== settings.target; settings.target = tgt;
    settings.trMode = $("#trmode").value;
    settings.budget = Math.max(1000, Number($("#budget").value) || 200000);
    saveSettings();
    if (tgtChanged) trCancel("idle");
    else if (["nokey", "error"].includes(tr.state)) tr.state = "idle";
    return true;
  };
  // 改了立即生效，不用点「保存」（设计走查 13）
  ["target", "trmode"].forEach(k => { $("#" + k).onchange = save; }); $("#budget").onchange = () => { save(); $("#budget").value = settings.budget; };
  $("#ai-test").onclick = async () => {
    if (!save()) return; toast($t("onclick.k0vtx1"), 10000);
    try { await aiGloss("ja", "今日はいい天気ですね。", { t: "天気", base: "天気" }, settings.target); playSound("success"); toast($t("onclick.k0d9iv")); }
    catch (e) { playSound("error"); if (loggedOut(e.message)) toast(loginText($t("onclick.k1fmxs")), 5000, () => { location.hash = "#/settings/account"; }); else toast($t("onclick.k0t7e2") + e.message, 4000); }
  };
}
function readingSettingsView() {
  setTab("settings");
  subPage($t("readingSettingsView.k0t39s"), `<div class="card">\n    ${sliderHTML({ id: "sndvol", label: $t("readingSettingsView.k11p82"), value: settings.soundVolume ?? 30 })}\n    ${sliderHTML({ id: "rate", label: $t("readingSettingsView.k0r3x2"), min: 50, max: 150, step: 10, value: Math.round(settings.rate * 100) })}\n    ${chk("follow", settings.follow, $t("readingSettingsView.k1myo9"))}\n  </div>\n  <div class="card"><div id="voices"></div><button id="test-say" class="secondary small" style="margin-top:12px">${$t("readingSettingsView.k1lkfw")}</button></div>`);
  bindSlider($("#view"), "rate", v => { settings.rate = v / 100; saveSettings(); });
  $("#follow").onchange = e => { settings.follow = e.target.checked; saveSettings(); };
  bindSlider($("#view"), "sndvol", v => { settings.soundVolume = v; saveSettings(); });
  $("#sndvol").onchange = () => playSound("success"); // 试听
  const paintVoices = () => {
    if (!("speechSynthesis" in window)) { $("#voices").innerHTML = `<p class="muted">${$t("paintVoices.k1j6j6")}</p>`; return; }
    const vs = speechSynthesis.getVoices();
    // 没有可用语音的语言不显示下拉框；全都没有时只写一行（设计走查 12）
    const rows = ["ja", "zh", "en", "ko"].map(l => {
      const list = vs.filter(v => (v.lang || "").replace("_", "-").startsWith(l));
      return list.length ? `<label>${$t("rows.k1rb1r", { p: LANGS[l] })}</label><select data-l="${l}"><option value="">${$t("rows.k1ybnn")}</option>${list.map(v => `<option value="${esc(v.voiceURI)}" ${settings.voices[l] === v.voiceURI ? "selected" : ""}>${esc(v.name)}</option>`).join("")}</select>` : "";
    }).join("");
    $("#voices").innerHTML = rows || `<p class="muted">${$t("paintVoices.k0yuio")}</p>`;
    $$("#voices select").forEach(s => s.onchange = () => { settings.voices[s.dataset.l] = s.value; saveSettings(); });
  };
  paintVoices(); if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => { if (view.name === "settings" && view.id === "sound") paintVoices(); };
  $("#test-say").onclick = () => { const b = books()[0]; say(b ? textOf(b.id.slice(3)).s[0]?.[1] || "こんにちは" : "こんにちは。今日はいい天気ですね。", b?.data.lang || "ja", (ok, err) => { if (!ok) toast($t("onclick.k1so3n") + err); }); };
}
function displaySettingsView() {
  setTab("settings");
  // 共用的「显示」页（#45）：字号四档、字体、深色模式、亮度
  subPage($t("displaySettingsView.k1x51k"), `<div class="card">${displayHTML({ sizes: SIZES, size: sizeStep(settings.size), fonts: [["sans", $t("displaySettingsView.k1iwp6")], ["serif", $t("displaySettingsView.k0s98k")]], font: settings.font, dark: darkOf(), brightness: settings.brightness })}</div>`);
  bindDisplay($("#view"), c => {
    if ("size" in c) { settings.size = c.size; applySize(); }
    if ("font" in c) settings.font = c.font;
    if ("dark" in c) settings.theme = c.dark === "auto" ? "system" : c.dark;
    if ("brightness" in c) settings.brightness = c.brightness;
    saveSettings(); applyDisplay();
  });
}
function accountSettingsView() {
  setTab("settings");
  subPage($t("accountSettingsView.k1f14y"), `<div class="card" id="acc"></div>`);
  // AI 服务区（服务商、密钥、模型、用量上限）和刷题、单词go 共用（#30）
  renderAccount($("#acc"), store, {
    toast, sound: playSound,
    ai, onAISaved: () => refreshAI(),
    onChange: () => { sbUser = store.user; accountSettingsView(); },
    onSync: () => syncNow(true),
    onLogout: async () => {
      // 退出前先把能上传的上传；上传不了的、只存本机的书，都按这个账号保管在这台设备上
      const kept = await store.logout(); sbUser = store.user;
      toast(kept ? $t("onLogout.k1sauc", { kept }) : $t("onLogout.k0vlo1"), 5000);
      accountSettingsView();
    },
  });
}

// ---------- 路由 ----------
function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name, id] = h.split("/");
  if (view.name === "read" && !(name === "read" && id === view.id)) {
    savePos(view.id); stopSpeech(); trCancel("idle"); reader.io?.disconnect(); reader.sio?.disconnect(); document.body.classList.remove("reading");
  }
  view.name = name || "home"; view.id = id || null; closeQuick();
  // 新页面淡入（#128 ⑥）：进下一级从右边进，返回上一级从左边进（设计走查 3）；同一级（底部标签之间）照旧从右边进
  const depth = (view.name === "read" || (view.name === "settings" && view.id)) ? 1 : 0;
  const v = $("#view"); v.classList.remove("view-in", "view-back"); void v.offsetWidth; v.classList.add("view-in"); if (depth < (route.depth ?? 0)) v.classList.add("view-back");
  route.depth = depth;
  window.scrollTo(0, 0);
  switch (view.name) {
    case "read": readView(id); break;
    case "import": importView(); break;
    case "settings": settingsView(id); break;
    default: view.name = "home"; homeView();
  }
}

const ai = createAI(store, { sbUrl, sbKey, toast, sound: k => playSound(k), confirm: m => ask(m, $t("confirm.k0e4ia")) });
function refreshAI() {
  ai.refresh().then(() => { if (["nokey", "error"].includes(tr.state)) tr.state = "idle"; return ai.offerLegacy(); })
    .catch(e => console.warn("AI 设置读取失败", e?.message || e));
}

(async function boot() {
  trackNav(); // 记下 App 内的跳转：二级页左上角返回回到来的页面（如从阅读页点「未登录」去登录，返回回到阅读页，#122）
  // 先确认这台设备上的数据属于谁（会话 + 本机归属），再读进内存、显示出来
  try { await store.start(); } catch (e) { console.error(e); toast($t("boot.k1htak") + e.message, 5000); }
  sb = store.sb; sbUser = store.user; booted = true;
  refreshAI();
  window.addEventListener("hashchange", route);
  $("#qbtn").onclick = e => { e.stopPropagation(); openQuick(); };
  // 开关切换轻震（#128 ③；iOS 不支持就只有动效）
  document.addEventListener("change", e => { if (e.target.matches?.('input[role="switch"]')) try { navigator.vibrate?.(6); } catch {} }, true);
  // 按钮按下反馈（#91，规格 D）：按选择器给现有按钮加类型，不改各处模板；开关整行在 chk() 里
  installPress({
    sound: k => playSound(k, true),
    map: {
      primary: 'button:not([class]), button[class=""]',
      secondary: "button.secondary, button.ghost, button.danger, a.btn, label.btn, .addv",
      icon: ".icon-btn, .more-btn, .say, .smore, #qbtn",
      row: "#tabs a, details > summary, .login-link", // 设置分类、底部标签、账号页「修改密码」展开（T-48）
      card: "a.book",
    },
    quiet: ".addv, #rd-save, .ui-back, #close", // 这些按钮 App 自己放成功音或翻页音，按下时不再放点击音（免得响两声，R100-1）
  });
  window.addEventListener("online", () => { if (tr.state === "offline") trResume(); });
  window.addEventListener("pagehide", () => { if (view.name === "read") savePos(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && view.name === "read") savePos(); });
  route();
  if (sbUser && !store.locked) syncNow();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
})();
// 测试用：只在本机调试时暴露内部状态
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) window.__shudu = { items, tr, reader, speech, settings, store, setDot, idbAll: () => store.G.idbAll(store.idb), addVocab: (...a) => addVocab(...a), playSound };

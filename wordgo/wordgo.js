// 单词go：先测词汇量 → 选单词本 → 看例句背单词（例句尽量只用你已掌握的词）
// 和刷题 App、书读、知万物共用同一个网站、同一个 Supabase 账号、同一张 items 表、同一个本地数据库（IndexedDB "study-cards"）。
// 新增的数据种类（items.kind，其他 App 也可以直接读写）：
//   wgt     词汇量测试结果  id wgt_<语言>        { est, lo, hi, bands:[{a,b,N,n,k,p,lo,hi,tested}], yes:[词], no:[词], verified:[词], fake:{y,n,f}, quality, at, hist:[{at,est}] }
//   wgw     单词学习进度    id wgw_<语言>_<词>   { n, iv, ef, due, lap, first, last, cw, cr, wr, known?, knownPrev?, want? }（iv 天数；cw/cr=连续答错/答对次数，wr=累计答错；known=手动标为已掌握；want=要学）
//   wgs     例句            id wgs_<语言>_<词>   { s:[{ en, zh?, m, p?, v, src }], hidden:[换掉或退役的句子], u:{句子: 出现次数}, st:[学习段展示过的句子], short?, shortMax?, at }（zh=译文，显示时才翻译；m=这句里的意思，p=这句里的词性，v=校验规则版本）
//   wgc     自建单词本      id wgc_<id>          { name, lang, words:[原文], m:{原文: 释义}, at }
//   wgn     单词解析（AI）  id wgn_<语言>_<词>   { ety: 词源, root: 词根词缀, src, at }（旧记录可能还有 mem，不再显示）
//   wgv     词汇量测评 V2  id wgv_<语言>_<testId> 一次完成的测验（快速或完整），只写一次；字段见 vocab-profile.js（旧的 wgt 不再写，保留为历史）
//   wgk     按测验结果去除  id wgk_<语言>_<词库id> 用户自己选择去除的词 { v:1, words:[词], at }；不算已掌握、可以恢复；字段见 vocab-profile.js
//   wgb     单词本（收藏）  id wgb_<语言>_<词>   { w, at }：只用来收藏和翻看，不安排学习；和「学习中」（刷题 App 的单词本 deck）分开（创始人 2026-12-19）
//   wgconf  单词go 设置     id wgconf            { book, round, mode, dailyMax, qtypes:{choice,rate}, maxExtra, skipInferred }（round=每轮新词数；mode=fixed|low|mid|high；dailyMax=旧版的每日新词上限（1.05 起不再使用，保留给旧版本读）；dailyCap=每日新词上限，空 = 不限；旧字段 daily 作为 round 的初始值）
//                           id wgconf_<语言>     日语、韩语的学习计划 { book, round, mode, dailyCap, maxExtra, skipInferred }；题型 qtypes 各语言共用，只存在 wgconf
// 语言：英语 en / 日语 ja / 韩语 ko。英语的记录 id 和本机键与 1.05 及以前完全相同
// 另外：刷题 App 的「单词本」（deck vocabulary-book，card id vocab_<词> {q:词, a:释义}）在这里也能当单词本背，也能往里加词。
// 版本号：上线一次最后一位数字加一（1.01 → 1.02），同一次上线前的测试版改字母（a → b）
import { createStore } from "../shared/store.js";
import { renderAccount } from "../shared/account.js";
import { createAI, PROVIDERS as AI_PROVIDERS, aiError, stripAI, saveAppSettings } from "../shared/ai.js";
import { aiRequest, aiResult, aiStopError, stopKind } from "../shared/ai-call.js";
import * as C from "./core.js?v=0.02";
import * as V2 from "./vocab-test-v2.js?v=0.02";
import * as VP from "./vocab-profile.js?v=0.02";
import * as V21 from "./vocab-test-v21.js?v=0.02";
import * as GA from "./go-algo.js?v=0.02";
import { loadKuromoji } from "../shared/kuromoji.js";
import { contentLang, langName, hlOf } from "../shared/i18n.js";
import { installPress, pressedRecently } from "../shared/press.js";
import { openMenu as openUIMenu, openSheet as openUISheet, closeAllLayers, settingsHomeHTML, SETTINGS_LABELS, displayHTML, bindDisplay, segHTML, bindSeg, sliderHTML, bindSlider, syncNotice } from "../shared/ui.js";
import { $t } from "./t.js";
import { applyI18n, uiLang } from "../shared/i18n.js";
import * as LVL from "./lv-local.js?v=0.02";
applyI18n($t); // index.html 里写死的文字（底部标签、返回和菜单按钮）换成文字表里的，和 HTML 原文相同（#144）
const VERSION = "0.02";
const SUPABASE_ESM = "../vendor/supabase.js";
// 当前语言存在本机单独的键 wg_lang（不放进 wg_settings：别的标签整体保存设置时会把它写回旧值），只在 switchLang 里改，不跟随别的标签
const LANGS = { en: $t("LANGS.k1ahhu"), ja: $t("LANGS.k189kr"), ko: $t("LANGS.k0n66h") };
const LANG_KEY = "wg_lang";
let curLang = (() => { try { const v = localStorage.getItem(LANG_KEY); return v && Object.hasOwn(LANGS, v) ? v : "en"; } catch { return "en"; } })();
// 按语言的记录 id（wgt_en、wgw_en_<词>…）；后台请求在开始时定下语言 L，之后读写都用 L，切换语言后晚到的结果不会写进另一种语言
// 词键拼进 id 前统一成 NFC（韩文组合型 / 分解型、日文浊音两种写法算同一个词，和词库生成时一致）
const idOf = (kind, L, w) => (w == null ? `${kind}_${L}` : `${kind}_${L}_${String(w).normalize("NFC")}`);
// 本机键：英语沿用旧键，日语、韩语在前缀后加语言（账号 id 是 UUID 或 guest，不会和语言撞）
const lsKey = (base, L, rest) => (L === "en" ? `${base}_${rest}` : `${base}_${L}_${rest}`);

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
function toast(msg, ms = 2200, onTap = null) {
  const t = $("#toast"); t.classList.remove("act"); t.textContent = msg; t.classList.add("show"); t.classList.toggle("tap", !!onTap);
  t.onclick = onTap ? () => { clearTimeout(toast.t); t.classList.remove("show", "tap"); t.onclick = null; onTap(); } : null;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.classList.remove("show", "tap"); t.onclick = null; }, ms);
}
// 音效（与刷题 App 相同的合成音；音量 settings.soundVolume，0 为关闭）
let audioCtx = null;
// App 切到后台、锁屏：停掉正在响的音效和朗读，回到前台再恢复音效（创始人 2026-12-18：退到后台还会出声）
function bgQuiet() { if (!document.hidden) return; try { speechSynthesis.cancel(); } catch {} try { audioCtx?.suspend(); } catch {} }
document.addEventListener("visibilitychange", bgQuiet); addEventListener("pagehide", () => { try { speechSynthesis.cancel(); } catch {} try { audioCtx?.suspend(); } catch {} });
// 每个音：[波形, 开始秒, 起频, 终频, 时长秒, 峰值音量, 做法]；峰值音量是音量设置为默认 30 时的值，再乘设置比例，0 = 静音
// 做法 b（按钮互动，#109，同按钮互动试玩页）：一开始就是峰值，频率在时长内指数滑到终频，音量指数降到 0.001（时长 + 0.04 秒），时长 + 0.05 秒停
// 做法 a（答对音，同答对反馈试玩页）：8ms 升到峰值，频率在时长的 80% 处滑到终频，时长处降到 0.001，时长 + 0.02 秒停
const SFX = {
  on: [["sine", 0, 660, 990, 0.09, 0.16, "b"]],                           // 开关打开
  off: [["sine", 0, 880, 560, 0.09, 0.14, "b"]],                          // 开关关闭
  correct: [["triangle", 0, 784, 784, 0.09, 0.2, "a"], ["triangle", 0.08, 988, 988, 0.09, 0.2, "a"], ["triangle", 0.16, 1175, 1175, 0.09, 0.2, "a"], ["triangle", 0.24, 1568, 1568, 0.32, 0.22, "a"]], // 候选 A 欢快三连跳
};
// 音效改版（创始人 2026-12-16 选定，设计规格/音效改版/音效定稿.js）：click/tap = 纸感，navigate = 木质，wrong = 纸感，done = 水晶；on/off/correct 用上面的表不变
// 每种：乘系数 SYN_GAIN → 乘设置音量 → 输出限幅（-6dB）→ 扬声器。主体都在 400Hz 以上（手机外放），click 的 220Hz 只是补充
const SYN_GAIN = { wkOpen: 1, wkClose: 1, click: 1.45, tap: 5.0, navigate: 1.3, wrong: 1.38, done: 0.84, brushKnown: 0.82, brushUnsure: 0.79, brushUnknown: 0.76 };
let sfxLim = null;
function synOsc(c, out, type, f, at, dur, peak, att = 0.003) { const t = c.currentTime + 0.01 + at, v = c.createOscillator(), g = c.createGain(); v.type = type; v.frequency.setValueAtTime(f, t); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); v.connect(g); g.connect(out); v.start(t); v.stop(t + dur + 0.02); }
function synNz(c, out, ft, f, q, at, dur, peak, f2) { const t = c.currentTime + 0.01 + at, len = Math.ceil(c.sampleRate * (dur + 0.02)), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const n = c.createBufferSource(); n.buffer = b; const fl = c.createBiquadFilter(); fl.type = ft; fl.Q.value = q; fl.frequency.setValueAtTime(f, t); if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); n.connect(fl); fl.connect(g); g.connect(out); n.start(t); n.stop(t + dur + 0.02); }
const synWood = (c, o, f, at, peak) => { synOsc(c, o, "sine", f, at, 0.05, peak, 0.001); synOsc(c, o, "sine", f * 1.58, at, 0.03, peak * 0.5, 0.001); synNz(c, o, "bandpass", f * 1.2, 4, at, 0.012, peak * 0.4); };
const synBell = (c, o, f, at, dur, peak) => { synOsc(c, o, "sine", f, at, dur, peak, 0.002); synOsc(c, o, "sine", f * 2.76, at, dur * 0.45, peak * 0.4, 0.001); synOsc(c, o, "sine", f * 5.4, at, dur * 0.2, peak * 0.18, 0.001); };
// 随身听弹层打开、关上（#155，他 12-19 17:22 定 B 木质轻点）：基频 f 音量 1 + f×2.76 音量 0.25 两个正弦，4ms 升到 0.09×音量、50ms 降回、60ms 停，过 450Hz 高通
function synTick(c, o, f) { const t = c.currentTime + 0.01, hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 450; hp.connect(o);
  for (const [fr, v] of [[f, 1], [f * 2.76, 0.25]]) { const os = c.createOscillator(), g = c.createGain(); os.type = "sine"; os.frequency.value = fr;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.09 * v, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    os.connect(g); g.connect(hp); os.start(t); os.stop(t + 0.06); } }
const SYN = {
  wkOpen: (c, o) => synTick(c, o, 1100),
  wkClose: (c, o) => synTick(c, o, 880),
  click: (c, o) => { synNz(c, o, "bandpass", 900, 1, 0, 0.07, 0.5); synOsc(c, o, "triangle", 600, 0, 0.09, 0.22, 0.004); synOsc(c, o, "sine", 1200, 0, 0.04, 0.05, 0.002); synOsc(c, o, "sine", 220, 0, 0.08, 0.12, 0.004); }, // 主按钮、次按钮：纸感（合上厚书）
  tap: (c, o) => { synNz(c, o, "bandpass", 4200, 1.4, 0, 0.022, 0.4); },                                                       // 图标按钮、长按查词弹出：纸感（轻点纸面）
  navigate: (c, o) => { synWood(c, o, 1100, 0, 0.25); synNz(c, o, "bandpass", 2200, 1.4, 0, 0.08, 0.12, 3600); },           // 翻页、下一个：木质
  wrong: (c, o) => { synOsc(c, o, "triangle", 622, 0, 0.18, 0.22, 0.004); synOsc(c, o, "triangle", 466, 0.14, 0.26, 0.22, 0.004); synNz(c, o, "bandpass", 900, 1.4, 0, 0.05, 0.2); }, // 答错：纸感
  done: (c, o) => { [1568, 1976, 2349, 3136].forEach((f, i) => synBell(c, o, f, i * 0.1, i === 3 ? 1.2 : 0.5, 0.2)); },     // 一轮完成：水晶
  // 刷词三键轻音（创始人 2026-12-17 08:41 定，「只在学习结果处出声」的例外；规格 设计规格/刷词三键轻音/）
  brushKnown: (c, o) => { synOsc(c, o, "sine", 1320, 0, 0.045, 0.3, 0.001); synOsc(c, o, "sine", 1980, 0, 0.025, 0.1, 0.001); synNz(c, o, "bandpass", 2600, 3, 0, 0.012, 0.08); }, // 刷词「认识」：木质轻点（高）
  brushUnsure: (c, o) => { synOsc(c, o, "sine", 1100, 0, 0.045, 0.3, 0.001); synOsc(c, o, "sine", 1650, 0, 0.025, 0.1, 0.001); synNz(c, o, "bandpass", 2200, 3, 0, 0.012, 0.08); }, // 「不确定」（中）
  brushUnknown: (c, o) => { synOsc(c, o, "sine", 880, 0, 0.045, 0.3, 0.001); synOsc(c, o, "sine", 1320, 0, 0.025, 0.1, 0.001); synNz(c, o, "bandpass", 1800, 3, 0, 0.012, 0.08); }, // 「不认识」（低）
};
// fromPress：按下反馈（shared/press.js）自己出的声；App 里其他地方的「click」在 press 刚出过声后跳过，免得一次点击响两声
// 只在学习结果处出声（创始人 2026-12-16，#128）：答对、答错、一轮完成（音量试听用答对音）；按钮、图标、开关、翻页不再出声，改用动效。欢迎页的声音另算（helloSnd）
const SFX_ON = new Set(["correct", "wrong", "done", "brushKnown", "brushUnsure", "brushUnknown", "wkOpen", "wkClose"]); // 随身听弹层开关音：她定「有动画就配音效」
function sfx(kind, fromPress = false) {
  try {
    if (!SFX_ON.has(kind) || document.hidden) return; // 切到后台、锁屏时不出声（创始人 2026-12-18）
    if (!fromPress && kind === "click" && pressedRecently()) return;
    const vol = (settings.soundVolume ?? 30) / 30;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!vol || !AC || !(SFX[kind] || SYN[kind])) return;
    audioCtx ||= new AC();
    const run = () => {
      if (SYN[kind]) {
        if (!sfxLim) { sfxLim = audioCtx.createDynamicsCompressor(); sfxLim.threshold.value = -6; sfxLim.knee.value = 6; sfxLim.ratio.value = 12; sfxLim.attack.value = 0.002; sfxLim.release.value = 0.12; sfxLim.connect(audioCtx.destination); }
        const out = audioCtx.createGain(); out.gain.value = SYN_GAIN[kind] * vol; out.connect(sfxLim); SYN[kind](audioCtx, out);
        window.__sfx = (window.__sfx || []).concat(kind); window.__sfxLog = (window.__sfxLog || []).concat([{ kind, vol, gain: SYN_GAIN[kind] * vol }]);
        return;
      }
      const now = audioCtx.currentTime + 0.01;
      for (const [w, d, f1, f2, dur, v, mode] of SFX[kind]) {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = now + d, peak = v * vol;
        o.type = w; o.frequency.setValueAtTime(f1, t);
        if (mode === "b") {
          if (f2 !== f1) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
          g.gain.setValueAtTime(peak, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur + 0.04);
          o.start(t); o.stop(t + dur + 0.05);
        } else if (mode === "a") {
          if (f2 !== f1) o.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.8);
          g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.008); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
          o.start(t); o.stop(t + dur + 0.02);
        } else {
          g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
          o.start(t); o.stop(t + dur + 0.01);
        }
        o.connect(g); g.connect(audioCtx.destination);
      }
      window.__sfx = (window.__sfx || []).concat(kind); // 测试用记录
      window.__sfxLog = (window.__sfxLog || []).concat([{ kind, vol, tones: SFX[kind] }]);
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
function confirmBox(text, ok = $t("confirmBox.k0r7xf"), cancel = $t("confirmBox.k1589w")) {
  const c0 = ctxNow();
  return new Promise(res => {
    const m = document.createElement("div"); m.className = "menu";
    m.innerHTML = `<div class="box"><div class="confirm-text">${esc(text).replace(/\n/g, "<br>")}</div><button data-v="1">${esc(ok)}</button><button class="ghost" data-v="0">${esc(cancel)}</button></div>`;
    let rel = null;
    const done = (v, popped) => { if (!m.isConnected || m.classList.contains("menu-out")) return; fadeOutMenu(m); openBoxes.delete(done);
      const r = v === null || !sameCtx(c0, ctxNow()) ? null : v; (popped || !rel ? Promise.resolve() : rel()).then(() => res(r)); };
    openBoxes.add(done);
    m.onclick = e => { const v = e.target.closest("button")?.dataset.v; if (v != null) done(v === "1"); };
    document.body.appendChild(m);
    rel = trackSheet(() => done(false, true)); swipeClose($(".box", m), null, () => done(false));
  });
}
function menuPick(title, labels) {
  const c0 = ctxNow();
  return new Promise(res => {
    const m = document.createElement("div"); m.className = "menu";
    m.innerHTML = `<div class="box"><div class="muted">${esc(title)}</div>${labels.map((l, i) => `<button class="secondary" data-i="${i}">${esc(l)}</button>`).join("")}<button class="ghost" data-i="-1">${$t("menuPick.k1589w")}</button></div>`;
    let rel = null;
    const done = (v, popped) => { if (!m.isConnected || m.classList.contains("menu-out")) return; fadeOutMenu(m); openBoxes.delete(done);
      const r = v === null || !sameCtx(c0, ctxNow()) ? -1 : v; (popped || !rel ? Promise.resolve() : rel()).then(() => res(r)); };
    openBoxes.add(done);
    m.onclick = e => { const i = e.target.closest("button")?.dataset.i; if (e.target === m || i != null) done(i == null ? -1 : +i); };
    document.body.appendChild(m);
    rel = trackSheet(() => done(-1, true)); swipeClose($(".box", m), null, () => done(-1));
  });
}

// ---------- 账号代次：换账号、退出、清库时加一，旧的后台任务结果一律丢弃 ----------
let epoch = 0;
let curOwner = null;      // 内存里这些数据属于哪个账号（null = 未登录时的本机数据）
let locked = false;       // 本机数据属于某个账号，但现在没登录：不显示也不读写
const aborters = new Set();
function bumpEpoch() { epoch++; for (const a of aborters) try { a.abort(); } catch {} aborters.clear(); gen.want = []; gen.busy.clear(); gen.failed.clear(); gen.err = ""; gen.noKey = false; notes.busy.clear(); notes.failed.clear(); zh.queue.clear(); zh.busy.clear(); zh.failed.clear(); zh.mem.clear(); sess = null; test = null; knownCache = null; wordsCache.clear(); }
const ownerKey = () => curOwner || "guest";

// ---------- 设置（每台设备各自保存：AI Key、朗读、用量）----------
const SET_KEY = "wg_settings";
// AI：密钥只存在服务器（只写不读），请求经云端函数代发；服务商、模型、每日上限是账号的 AI 偏好（shared/ai.js）。
// keyMode 只剩 off（不用 AI）和其他（启用）；旧版的服务商、密钥等字段等待上传，单词go 自己不再读写
const PROVIDERS = AI_PROVIDERS;
const settings = Object.assign({ keyMode: "inherit", rate: 0.9, soundVolume: 30, autoSay: true, showZh: true, showGloss: false, showPh: true, showMean: true, showEty: true, showEx: true, etyOpen: false, meanOpen: false, fontScale: 1, fontFamily: "sans", skin: "gull", theme: "auto", brightness: 100 }, readLS(SET_KEY));
// 1.04：词性并入释义、词根并入词源，记忆方法取消；例句预加载数和本机每日请求上限取消（上限只在云端）
for (const k of ["showPos", "showRoot", "showMem", "prefetch", "dailyCap"]) delete settings[k];
stripAI(settings);
const saveSettings = () => saveAppSettings(SET_KEY, settings);
if (settings.brightness < 60) settings.brightness = 60; // 1.04：亮度下限从 40% 改为 60%
// 1.03：自动朗读例句改为默认开启（以前保存过 autoSay:false 的也开启一次，之后按用户的选择）
if (!settings.autoSayV) { settings.autoSay = true; settings.autoSayV = 1; saveSettings(); }
// 例句下的生词释义（如「candy 糖果，冰糖」）改为默认关闭（创始人 2026-12-19）：以前保存过开启的也关一次，之后按用户的选择
if (!settings.glossV) { settings.showGloss = false; settings.glossV = 1; saveSettings(); }
// 单词卡片的各部分（右上角菜单里可以分别开关）
const CARD_PARTS = [["Ph", $t("CARD_PARTS.k0ud1r")], ["Mean", $t("CARD_PARTS.k0nu1u")], ["Ety", $t("CARD_PARTS.k0pnc5")], ["Ex", $t("CARD_PARTS.k0lwqy")]];
// 显示设置：主题（海鸥 / 小狗）、深色模式、亮度、字号、字体、例句翻译和生词释义的显示
// 主题切换时配色、样式、App 内图标、favicon、manifest 图标一起换（manifest 只影响下次添加到主屏幕）
// #138：小狗主题暂停维护，选项先去掉（代码和图片留着，恢复时把 dog: "小狗" 加回来）；用小狗的人打开后自动换成海鸥
const SKINS = { gull: $t("SKINS.k1sq0q") };
if (settings.skin && !SKINS[settings.skin]) { settings.skin = "gull"; writeLS(SET_KEY, settings); }
const skin = () => (SKINS[settings.skin] ? settings.skin : "gull");
const darkQuery = window.matchMedia ? matchMedia("(prefers-color-scheme: dark)") : null;
const isDark = () => settings.theme === "dark" || (settings.theme !== "light" && !!darkQuery?.matches);
const mascot = (cls = "") => `<img class="mascot ${cls}" src="icons/${skin()}/icon.svg" alt="">`;
let helloBg = null; // 欢迎页当前页的 [背景上, 下]：状态栏、页面底色跟着换，上下不露别的颜色（#121）
function applyChrome() { // 浏览器状态栏颜色：跟当前页面顶部的颜色一致
  const m = document.querySelector('meta[name="theme-color"]'), hb = document.body.dataset.page === "hello" && helloBg;
  document.documentElement.style.backgroundColor = hb ? hb[1] : ""; // 纯色：渐变会在画布上重复，底部露出顶部颜色
  if (!m) return;
  if (hb) { m.content = hb[0]; return; }
  m.content = isDark() ? "#001A4A" : skin() === "dog" ? "#EAF4FF" : document.body.dataset.page === "home" ? "#0F52BA" : "#F4F9FF";
}
function applyDisplay() {
  const r = document.documentElement;
  r.dataset.theme = isDark() ? "dark" : "light";
  r.dataset.skin = skin();
  const set = (sel, href) => { const el = document.querySelector(sel); if (el && el.getAttribute("href") !== href) el.setAttribute("href", href); };
  set('link[rel="icon"]', `icons/${skin()}/icon-192.png`);
  set('link[rel="apple-touch-icon"]', `icons/${skin()}/icon-180.png`);
  set('link[rel="manifest"]', skin() === "dog" ? "manifest-dog.webmanifest" : "manifest.webmanifest");
  applyChrome();
  r.style.setProperty("--fs", String(settings.fontScale || 1));
  r.classList.toggle("serif", settings.fontFamily === "serif");
  r.classList.toggle("no-zh", settings.showZh === false);
  r.classList.toggle("no-gloss", settings.showGloss === false);
  for (const k of CARD_PARTS.map(x => x[0])) r.classList.toggle("no-" + k.toLowerCase(), settings["show" + k] === false);
  let dim = document.getElementById("dim");
  if (!dim) { dim = document.createElement("div"); dim.id = "dim"; document.body.appendChild(dim); }
  dim.style.opacity = String(Math.max(0, Math.min(0.4, (100 - (settings.brightness ?? 100)) / 100)));
}
applyDisplay();
darkQuery?.addEventListener?.("change", () => applyDisplay());
function aiConf(p = ai.provider()) {
  if (settings.keyMode === "off") return { off: true, p };
  return { p, model: ai.model(p), why: ai.ready(p) };
}

// ---------- local store + 账号 + 同步：统一走 shared/store.js（与另外三个 App 同一套）----------
const sbUrl = () => readLS("sc_settings").supabaseUrl || window.APP_CONFIG?.SUPABASE_URL || "";
const sbKey = () => readLS("sc_settings").supabaseKey || window.APP_CONFIG?.SUPABASE_ANON_KEY || "";
let sb = null, sbUser = null;
// 不显示同步状态；同步失败时提示一次「同步失败，点按重试」，恢复正常后下次失败再提示（共用 syncNotice，#46）
// 启动超过 10 秒还没完成（本地数据库被其他页面占住、网络慢等，原因这里无法确定）：给出「加载超时」和重试按钮；具体原因由共用层的提示说明
let stallTimer = 0, asking = 0;
function armStall() {
  clearTimeout(stallTimer);
  stallTimer = setTimeout(() => { if (!booted && !asking && !document.querySelector('[data-kind="stall"]')) V().innerHTML = `<div class="card empty stall"><p>${$t("armStall.k0mnx3")}</p><button onclick="location.reload()">${$t("armStall.k0lswd")}</button></div>`; }, 10000);
}
const setDot = syncNotice({ toast, retry: () => syncNow(true) });
const store = createStore({
  app: "wordgo", supabaseEsm: SUPABASE_ESM, sbUrl, sbKey, toast, banner: false, settingsHash: "#/settings", accountHash: "#/settings/account",
  onSyncState: setDot,
  // 等用户回答期间暂停「加载超时」计时，回答后重新计时（#41）
  confirmClaim: async n => {
    asking++; clearTimeout(stallTimer);
    try { return await confirmBox($t("confirmClaim.k1htsx", { n }), $t("confirmClaim.k1dq3r"), $t("confirmClaim.k0k5vy")); }
    finally { asking--; if (!booted && !asking) armStall(); }
  },
  // 换账号、退出、别的页面清库：先作废所有后台任务，再换数据
  // 换账号、退出、别的标签换了账号：作废所有后台任务和背词/测试会话，离开背词页（R17-01）
  onCancel: () => {
    bumpEpoch(); closeBoxes(); closeAllLayers();
    if (booted) { try { V().innerHTML = ""; } catch {} if (!/^#\/(settings)?$/.test(location.hash)) { history.replaceState({ i: 0 }, "", location.pathname + "#/"); navIdx = 0; } }
  },
  onAccount: () => { sbUser = store.user; curOwner = store.owner; locked = store.locked; knownCache = null; wordsCache.clear(); if (booted) { route(); refreshAI(); } },
  onData: info => {
    if (!info) { knownCache = null; wordsCache.clear(); if (booted && ["home", "books", "book", "lex", "word", "settings"].includes(view.name)) route(); return; }
    let changed = false;
    for (const it of info.items) { dirtyCaches(it.kind); if (/^wg/.test(it.kind) || it.kind === "card" || it.kind === "deck") changed = true; }
    if (changed && info.pulled && ["home", "books", "book", "lex"].includes(view.name)) route();
  },
});
// 按钮按下反馈（#91，规格 D）：按选择器给现有按钮加类型，不改各处模板；开关整行在模板里写 data-press="switch"
installPress({
  sound: k => sfx(k, true),
  map: {
    primary: "button.big:not(#go-review):not(#go-brush), #st-next, #next, #cb-add, #home, #hello-start",
    secondary: "#go-review, #go-brush, #acc-google, .lg-guest, button.secondary, button.ghost, button.danger, button.ok, button.act, .seg button, button.chip, .lang-btn, a.btn",
    icon: ".icon-btn, .nav-fab, button.eye, .vb-mark, #book-more, #back, #tabs a, .bk-more, .tab-ic",
    row: ".list-item, .bookrow, .vb-row, .sheet-more, .rl-row, .rm-sheet .ui-setrow",
    card: "button.opt, .stat-btn, .ht-box[data-list], .book-name a, .bk2 .bk-cover, .bks-row, #bk-none, .onb-opt",
  },
  // 点了之后 App 自己会放结果音（翻页、答对答错）的按钮：只要按下反馈，不再加点击音，一次操作只响一声（R100-1）
  quiet: "#st-next, #st-prev, #next, .rate3 button, .qx button, #vi-prev, #vi-next", // 测试介绍的上一页、下一页只出翻页音（#120）
});
const ai = createAI(store, { sbUrl, sbKey, toast, sound: k => sfx(k === "success" ? "correct" : k === "error" ? "wrong" : "click"), confirm: m => confirmBox(m, $t("confirm.k0e4ia"), $t("confirm.k0cots")) });
function refreshAI() {
  ai.refresh().then(() => { gen.err = ""; gen.noKey = false; gen.failed.clear(); topUp(); retryShown(); if (view.name === "settings" && location.hash === "#/settings/account") settingsView(view.gen, "account"); return ai.offerLegacy(); })
    .catch(e => console.warn("AI 设置读取失败", e?.message || e));
}
// 设置读到之前先发的请求可能失败（新设备上还不知道服务商，按默认服务商请求 → 「未设置 API 密钥」）：读到后正在显示的失败卡片自动重试一次（R55-4）
function retryShown() {
  if (!aiUsable()) return;
  const b = $(".all-sents .retry-gen") || (!$("#qbox")?.dataset.done && $("#retry-gen"));
  b?.click();
}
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
// 学习计划按语言分开：英语仍是 wgconf（旧版本照常读写），日语、韩语是 wgconf_<语言>；题型 qtypes 所有语言共用，只存在 wgconf
const DEF_BOOK = { en: "tag:cet4", ja: "tag:n5", ko: "tag:beg" };
const LANG_FIELDS = ["book", "daily", "round", "mode", "dailyMax", "dailyCap", "maxExtra", "skipInferred", "onb", "rmLast", "goDaily", "goCap", "goDays", "goGrp", "r7", "goWl"];
const confId = L => (L === "en" ? "wgconf" : "wgconf_" + L);
function conf(L = curLang) {
  const shared = get("wgconf")?.data || {};
  const own = L === "en" ? shared : Object.fromEntries(LANG_FIELDS.filter(k => k in (get(confId(L))?.data || {})).map(k => [k, get(confId(L)).data[k]]));
  const c = Object.assign({ book: DEF_BOOK[L] || "", daily: 10, mode: "fixed", dailyMax: 50, dailyCap: null, qtypes: { choice: true, rate: true }, maxExtra: 0, skipInferred: false }, own);
  if (shared.qtypes) c.qtypes = shared.qtypes;
  c.round ??= 7; return c; // 默认 7（#153）
}
// 每日新词上限（#73）：默认不限。新字段 dailyCap（空 = 不限），旧字段 dailyMax 不再读，这样已有用户也都变成不限，旧版本照常读 dailyMax
const dayCap = c => (c.dailyCap > 0 ? c.dailyCap : Infinity);
// 每日新词数（创始人 2026-12-18）：单词go 一天里做错、新加进学习中的词到这个数就停，之后去精准学习
const goDaily = (c = conf()) => { const ch = chActive(); return ch ? chQuota(ch) + (chIdx(ch) === 1 ? (ch.pre || []).length : 0) : goDaily0(c); }; // 单词挑战期间固定成挑战的数
const goDaily0 = (c) => c.goDaily == null ? 20 : c.goDaily < 0 ? Infinity : c.goDaily; // 0 = 暂时休息，存 -1 = 不设上限
// 英语词频标准（创始人 2026-12-17）：英国（BNC）/ 美国（COCA）/ 英美平均。只有英语有；存在 wgconf.freq，跟账号同步。
// 选哪种就读哪一套数据：学习词典的名次 en-rank.json 的那一列，题库 en-families.<f>.json、en-families-oos.<f>.json，词频表 en-fam.<f>.json（数据线程生成）
const FREQS = ["uk", "us", "avg"], FREQ_DEF = "avg";
const FREQ_NAME = { uk: $t("FREQ_NAME.uk"), us: $t("FREQ_NAME.us"), avg: $t("FREQ_NAME.avg") }; // 设置页的分段按钮
const FREQ_ONB = { uk: [$t("FREQ_ONB.uk"), "BNC"], us: [$t("FREQ_ONB.us"), "COCA"], avg: [$t("FREQ_ONB.avg"), "BNC + COCA"] }; // 新语言引导的选项
const freqNow = () => (FREQS.includes(conf("en").freq) ? conf("en").freq : FREQ_DEF);
// 自适应学习强度：一轮新词中「不认识」的比例达到该值就停止（「模糊」算半个），且至少 2 个不认识
const MODES = { low: $t("MODES.k1kffm"), mid: $t("MODES.k0b7cu"), high: $t("MODES.k0pk6g") };
const STOP_AT = { low: 0.2, mid: 0.3, high: 0.5 };
function roundVerdict(s) {
  const c = conf(); const nw = s.newWords || [];
  let miss = 0;
  for (const w of nw) { const f = s.first[w]; if (!f) continue; if (f.g === 1) miss += 1; else if (f.g === 2) miss += 0.5; }
  const ratio = nw.length ? miss / nw.length : 0;
  const capLeft = Math.max(0, dayCap(c) - todayCounts().fresh);
  const stop = c.mode !== "fixed" && STOP_AT[c.mode] != null && nw.length > 0 && miss >= 2 && ratio >= STOP_AT[c.mode];
  return { miss, ratio, n: nw.length, stop, capLeft };
}
// 日语、韩语第一次进入时不写默认值，用户改设置时才写 wgconf_<语言>
function setConf(patch, L = curLang) {
  if (L === "en") return put("wgconf", "wgconf", { ...conf("en"), ...patch });
  const own = {}, shared = {};
  for (const k in patch) (LANG_FIELDS.includes(k) ? own : shared)[k] = patch[k];
  if (Object.keys(shared).length) put("wgconf", "wgconf", { ...(get("wgconf")?.data || {}), ...shared });
  if (Object.keys(own).length) put("wgconf", confId(L), { ...(get(confId(L))?.data || {}), ...own });
}

// ---------- 词库 ----------
// data/en.json 来自 ECDICT（MIT）：每行 [词, 音标, 中文释义, 考试标签位, 词频排名, 词性, 变形]
const TAGS = [["zk", $t("TAGS.k1kk26")], ["gk", $t("TAGS.k1b52r")], ["cet4", $t("TAGS.k07g0q")], ["cet6", $t("TAGS.k1834r")], ["ky", $t("TAGS.k1u0jq")], ["toefl", $t("TAGS.k157cn")], ["ielts", $t("TAGS.k10rzh")], ["gre", "GRE"]];
const IRREG = C.IRREG; // 不规则变形：移到 core.js，云端函数 word-notes 检查例句时用同一份（#146）
// 各语言的词库各下载一次，切换回来不重新下载；dict 指向当前语言的词库（只在 switchLang 里换）
// 词库文件 data/<语言>.json 和 data/<语言>-fake.json；还没有词库的语言（服务器返回 404）记为 missing，首页显示「暂无词库」
const newDict = () => ({ ready: false, missing: false, byWord: new Map(), list: [], forms: new Map(), fakes: [], pools: null, pop: null, byHead: new Map(), fam: null });
const dicts = { [curLang]: newDict() };
let dict = dicts[curLang];
const lex = { has: w => dict.byWord.has(w), forms: w => dict.forms.get(w) || [] };
const dictPromises = {};
function loadDict(L = curLang) {
  const dict = dicts[L] ||= newDict();
  return dictPromises[L] ||= (async () => {
    const F = L === "en" ? (dict.freq = freqNow()) : null;
    const get404 = r => { if (r.status === 404) return null; if (!r.ok) throw new Error($t("get404.k1xsl7") + r.status + "）"); return r.json(); };
    const [d, f, fm] = await Promise.all([fetch(`data/${L}.json`).then(get404), fetch(`data/${L}-fake.json`).then(get404), L === "en" ? fetch(`data/en-fam.${F}.json`).then(get404).catch(() => null) : null]);
    const rk = L === "en" && d ? await fetch("data/en-rank.json").then(get404) : null; // 三种词频的名次，行顺序同 en.json
    if (!d) { Object.assign(dict, { missing: true, ready: true, pools: C.BANDS.map(() => []), pop: V2.population(C.BANDS.map(() => [])) }); return; }
    const rc = rk ? rk.cols.indexOf(F) : -1; if (rk && (rc < 0 || rk.rows.length !== d.rows.length)) throw new Error($t("loadDict.rank"));
    for (const [i, [w, ph, mean, tags, rank0, pos, forms, hz]] of d.rows.entries()) {
      const rank = rk ? rk.rows[i][rc] || rank0 : rank0;
      const e = { w, ph, mean: C.normPos(mean).replace(/\.{3,}/g, "…"), tags, rank, pos, forms: forms ? forms.split(" ") : [], hz: hz || "" };
      dict.byWord.set(w, e); dict.list.push(e);
      for (const fm of e.forms) { if (!dict.forms.has(fm)) dict.forms.set(fm, []); dict.forms.get(fm).push(w); }
    }
    for (const [fm, w] of Object.entries(IRREG)) { if (!dict.forms.has(fm)) dict.forms.set(fm, []); dict.forms.get(fm).unshift(w); }
    // 日韩：词头（和别的写法、日语的假名读音）→ 词键，例句分词后查词用；按词频排在前
    if (L !== "en") {
      const add = (k, w) => { if (!k) return; const a = dict.byHead.get(k); if (!a) dict.byHead.set(k, [w]); else if (!a.includes(w)) a.push(w); };
      const head = w => w.slice(0, Math.max(0, w.search(L === "ja" ? /\|/ : /#/)) || w.length);
      for (const e of dict.list) { add(head(e.w), e.w); for (const fm of e.forms) add(fm, e.w); }
      if (L === "ja") for (const e of dict.list) add(e.ph, e.w);
    }
    dict.fakes = f || [];
    if (fm) loadFam(dict, fm);
    // 测验抽样的总体：每个词频段里的普通词（和计算词汇量时用的 N_b 是同一批词）
    const pe = C.BANDS.map(([a, b]) => dict.list.filter(e => e.rank >= a && e.rank <= b && e.w.length > 2 && !e.w.includes("-") && !["abbr", "int", "art"].includes(e.pos)));
    dict.pools = pe.map(p => p.map(e => e.w));
    dict.pop = V2.population(pe.map(p => p.map(e => ({ w: e.w, rank: e.rank })))); // V2 测评总体（N_b、代表排名、指纹）
    dict.ready = true;
  })().catch(e => { delete dictPromises[L]; throw e; });
}
// 换了词频（本机设置里改的，或别的设备同步来的）：英语词库、题库按新词频重新读
function freqReset() {
  delete dictPromises.en; delete bankPromises.en; delete banks.en;
  dicts.en = newDict(); if (curLang === "en") dict = dicts.en;
  knownCache = null; wordsCache.clear();
}
const freqStale = () => !!dicts.en?.freq && dicts.en.freq !== freqNow();
// 词库外的词、短语：用单词本里写的释义 / 刷题 App 单词本里的释义 / 例句里 AI 给的意思
function customMeaning(w) {
  for (const c of wgcList()) { const m = c.data.m || {}; for (const k in m) if (normWord(k) === w && m[k]) return m[k]; }
  if (vbOn()) for (const c of all("card")) if (c.data.deckId === vbOf().deck && c.data.a && (curLang === "en" ? normWord(c.data.q) === w : cardWord(c) === w)) return String(c.data.a);
  const s = sentencesOf(w).find(s => s.m); return s ? s.m : "";
}
function entry(w) { return dict.byWord.get(w) || { w, ph: "", mean: customMeaning(w), tags: 0, rank: 1e6, pos: "other", forms: [], virtual: true }; }
const rankOf = w => dict.byWord.get(w)?.rank ?? 1e6;
const shortMean = e => (e?.mean || "").split("\n")[0];
const normWord = raw => String(raw ?? "").normalize("NFC").trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ");
// 词键 → 显示用的词头：日语「表记|读音」取表记，韩语「词#同形号」取词
const headOf = w => { const t = String(w ?? ""); const i = curLang === "ja" ? t.indexOf("|") : curLang === "ko" ? t.indexOf("#") : -1; return i > 0 ? t.slice(0, i) : t; };
// 小字注在词上方（ruby）：去掉两边相同的部分只注中间（食べる / たべる → 食[た]べる；존경하다 / 尊敬하다 → 존경[尊敬]하다）
function rubyHTML(base, top) {
  if (!top || top === base) return esc(base);
  let a = 0; while (a < base.length && a < top.length && base[a] === top[a]) a++;
  let z = 0; while (z < base.length - a && z < top.length - a && base[base.length - 1 - z] === top[top.length - 1 - z]) z++;
  const mid = base.slice(a, base.length - z), rt = top.slice(a, top.length - z);
  if (!mid || !rt) return esc(base);
  return `${esc(base.slice(0, a))}<ruby>${esc(mid)}<rt>${esc(rt)}</rt></ruby>${esc(base.slice(base.length - z))}`;
}
const HAN = /\p{Script=Han}/u;
// 词头的显示：英语原样；日语有汉字时注假名读音，习惯写假名的词（hz）把汉字注在假名上；韩语把原语汉字注在谚文上（创始人定）
function headHTML(w) {
  if (curLang === "en") return esc(w);
  const e = dict.byWord.get(w), h = headOf(w);
  if (!e) return esc(h);
  if (e.hz === "-" && curLang === "ja") return esc(e.ph || h); // 只写假名的词（だけ、など）：词库 hz="-"，只显示假名，不注汉字
  if (e.hz && curLang === "ja") return rubyHTML(e.ph || h, e.hz.split(" ")[0].trim()); // 习惯写假名的词：正文写假名，汉字小字注在上面（ある 上注 有る）
  if (e.hz) return rubyHTML(h, e.hz.split("/")[0].trim());
  if (curLang === "ja" && e.ph && HAN.test(h)) return rubyHTML(h, e.ph);
  return esc(h);
}
// 单词本里的一条 → 学习用的词：能还原成词库里的原形就用原形，否则原样保留（词库外的词、短语）
function toWord(raw) {
  const t = normWord(raw);
  if (!t || !/\p{L}/u.test(t) || t.length > 60) return null;
  if (dict.byWord.has(t)) return t;
  if (curLang !== "en") { const c = dict.byHead.get(t); if (c?.length) return c[0]; } // 日韩：写词头（日语也可以写假名读音）就找回词键，同形词取最常用的
  if (/^[a-z]+$/.test(t)) { const c = C.lemmaCandidates(t, lex); if (c.length) return c[0]; }
  return t;
}

// 查单词（主页搜索栏）：先列完全一致的词（日韩含词头、假名读音，英语含变形还原），再列开头一致的词，按词频排；最多 n 条
function findWords(raw, n = 8) {
  const t = normWord(raw); if (!t || !/\p{L}/u.test(t) || t.length > 60) return [];
  const out = [], seen = new Set(); const put = w => { if (w && !seen.has(w) && dict.byWord.has(w)) { seen.add(w); out.push(w); } };
  const qs = [t]; if (curLang === "ja" && /[\u30a1-\u30f6]/.test(t)) qs.push(t.replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))); // 片假名也按平假名读音找
  for (const q of qs) {
    put(q);
    if (curLang === "en") { for (const w of dict.forms.get(q) || []) put(w); if (/^[a-z]+$/.test(q)) for (const w of C.lemmaCandidates(q, lex)) put(w); }
    else for (const w of dict.byHead.get(q) || []) put(w);
  }
  if (out.length >= n) return out.slice(0, n);
  const pre = [];
  if (curLang === "en") { for (const e of dict.list) if (e.w.startsWith(t) && !seen.has(e.w)) pre.push(e); }
  else { const got = new Set(seen); for (const [k, ws] of dict.byHead) if (qs.some(q => k.startsWith(q))) for (const w of ws) { const e = dict.byWord.get(w); if (e && !got.has(w)) { got.add(w); pre.push(e); } } }
  pre.sort((a, b) => a.rank - b.rank || a.w.length - b.w.length);
  for (const e of pre) { if (out.length >= n) break; put(e.w); }
  return out;
}
const ICON_SEARCH = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>`;
// 主页搜索栏只是入口（设计规格 查单词搜索栏/）：点了打开全屏搜索层再弹键盘，主页不被键盘顶乱
const searchBarHTML = () => `<div class="ht-search" id="ht-search" role="button" tabindex="0" aria-label="${$t("searchBarHTML.k1uf40")}">${ICON_SEARCH}<span>${$t("searchBarHTML.k1uf40")}</span></div>`;
function bindSearchBar() {
  const el = $("#ht-search"); if (!el) return;
  htPress(el);
  el.onclick = () => openSearch();
  el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSearch(); } };
}
const searchMean = w => { const b = curLang === "en" ? enBrief?.[w] : ""; return b ? b.replace(/\*\*/g, "") : shortMean(dict.byWord.get(w)); };
function openSearch() {
  if ($(".wsl")) return;
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => { if (hits.length && !$(".wsl-closing", list)) paint(); });
  const m = document.createElement("div"); m.className = "wsl";
  m.innerHTML = `<div class="wsl-top"><button class="wsl-back" type="button" aria-label="${$t("openSearch.k0omyt")}">‹</button><label class="wsl-box">${ICON_SEARCH}<input id="wsl-q" type="search" placeholder="${$t("openSearch.k1uf40")}" aria-label="${$t("openSearch.k1uf40")}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"><button class="wsl-x" type="button" aria-label="${$t("openSearch.k0380a")}" hidden>×</button></label></div><div class="wsl-list" role="listbox"></div>`;
  const inp = $("#wsl-q", m), list = $(".wsl-list", m), x = $(".wsl-x", m);
  // 候选：展开的那一条是完整单词卡（同 #/word 页，含例句、词根词源），其余一行一行；一次只展开一条（创始人 2026-12-19）
  // 第一条在停止输入 0.4 秒后才展开，免得边打字边给每个中间结果生成例句
  let hits = [], openW = null, tmr = 0, cg = 0;
  const rowHTML = w => `<div class="wsl-row" role="option" tabindex="0" data-press="row" data-k="${esc(w)}"><b class="wsl-w">${headHTML(w)}${famTag(w)}</b><span class="wsl-m">${esc(searchMean(w))}</span></div>`;
  const cardHTML = w => `<div class="wsl-card word-card study-card" data-k="${esc(w)}">${wordCardHTML(w, knownBtnHTML(w, "wsl-known"), { vbId: "wsl-vb", vb2: true })}</div>`;
  // 列表顺序始终不变：展开的那条单独一张卡，把候选列表在它前后断开（设计师 2026-12-19）
  function paint(an) {
    if (!m.isConnected) return;
    const my = ++cg; let html = "", grp = [];
    const flush = () => { if (grp.length) html += `<div class="wsl-grp">${grp.join("")}</div>`; grp = []; };
    for (const w of hits) {
      if (w === openW) { flush(); html += cardHTML(w); }
      else if (an && w === an.from) { flush(); html += `<div class="wsl-card word-card study-card wsl-closing"></div>`; }
      else grp.push(rowHTML(w));
    }
    flush();
    list.className = hits.length ? "wsl-list wsl-has" : "wsl-list";
    list.innerHTML = hits.length ? html : `<div class="wsl-none">${$t("draw.k13zv8")}</div>`;
    const w = openW, card = w && $(".wsl-card:not(.wsl-closing)", list);
    if (card) {
      const alive = () => my === cg && m.isConnected && openW === w;
      if (validSentences(w).length < 3) urgentSentences(w);
      { const sw = $(".say-w", card); if (sw) sw.onclick = () => say(w, false, sw); }
      $("#wsl-known", card).onclick = () => { sfx("click"); buzz(); if (progOf(w)?.known) { unmarkKnown(w); toast($t("onclick.k0smvw")); } else { const back = knownSnap(w); markKnown(w); knownUndo(() => { back(); if (m.isConnected) paint(); }); } paint(); $("#wsl-known", list)?.classList.add("pop"); };
      bindVbBtn(w, "wsl-vb");
      renderSentList(w, null, alive, true);
      refreshNotes();
    }
    if (!an) return;
    // 动效 260ms：旧卡收到一行高、内容前 120ms 淡出；新卡从那一行的高度展开、内容后 160ms 淡入；减少动态效果时直接切换
    const cl = $(".wsl-closing", list);
    if (cl && an.node) { an.node.querySelectorAll("[id]").forEach(e => e.removeAttribute("id")); an.node.querySelectorAll(".all-sents").forEach(e => e.classList.replace("all-sents", "all-sents-old")); cl.append(...an.node.childNodes); }
    const E = "260ms cubic-bezier(.2,.8,.2,1)";
    const grow = (el, h0, h1, inner) => { el.style.height = h0 + "px"; el.style.overflow = "hidden"; inner(); el.offsetHeight; el.style.transition = `height ${E}, margin ${E}`; el.style.height = h1 + "px"; };
    if (!reduceMotion()) {
      if (card) { const h1 = card.offsetHeight; const kids = [...card.children]; grow(card, an.rowH, h1, () => kids.forEach(k => { k.style.opacity = "0"; k.style.transition = "opacity 160ms ease-out 100ms"; }));
        requestAnimationFrame(() => kids.forEach(k => k.style.opacity = "1")); setTimeout(() => { if (!card.isConnected) return; card.style.cssText = ""; kids.forEach(k => k.style.cssText = ""); }, 300); }
      if (cl) { const kids = [...cl.children]; grow(cl, an.fromH, ROW_H, () => kids.forEach(k => { k.style.transition = "opacity 120ms ease-out"; })); requestAnimationFrame(() => kids.forEach(k => k.style.opacity = "0")); }
    }
    if (cl) { if (reduceMotion()) paint(); else setTimeout(() => { if (my === cg) paint(); }, 270); } // 收完换回普通一行，前后两张列表卡合起来
    if (card && an.scroll) { // 卡片顶部不在可见区域：平滑滚到卡顶停在搜索框下面 8px；看得见就不滚
      const topB = $(".wsl-top", m).getBoundingClientRect().bottom, shrink = cl && cl.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING ? an.fromH - ROW_H : 0;
      const y = card.getBoundingClientRect().top - shrink;
      if (y < topB || y > innerHeight - 80) m.scrollTo({ top: Math.max(0, m.scrollTop + y - topB - 8), behavior: reduceMotion() ? "auto" : "smooth" });
    }
  }
  function draw() {
    if (!m.isConnected) return;
    const q = inp.value; x.hidden = !q; clearTimeout(tmr); openW = null;
    hits = q.trim() ? findWords(q) : [];
    if (!q.trim()) { ++cg; list.innerHTML = ""; list.className = "wsl-list"; return; }
    paint();
    if (hits.length) tmr = setTimeout(() => expand(hits[0]), 400);
  }
  const ROW_H = 56;
  const expand = (w, row) => {
    clearTimeout(tmr); if (!m.isConnected || openW === w) return;
    const old = openW && $(".wsl-card:not(.wsl-closing)", list);
    const an = row ? { rowH: row.offsetHeight, scroll: true, from: old ? openW : null, fromH: old ? old.offsetHeight : 0, node: old ? old.cloneNode(true) : null } : null;
    openW = w; paint(an);
  };
  inp.addEventListener("input", draw);
  inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); inp.blur(); if (hits[0]) expand(hits[0]); } });
  list.addEventListener("click", e => { const r = e.target.closest(".wsl-row"); if (r) { inp.blur(); expand(r.dataset.k, r); } });
  list.addEventListener("keydown", e => { const r = e.target.closest(".wsl-row"); if (r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); expand(r.dataset.k, r); } });
  x.addEventListener("pointerdown", e => e.preventDefault()); // 清除时键盘不收起
  x.onclick = () => { inp.value = ""; draw(); inp.focus(); };
  let rel = null;
  const close = popped => { if (!m.isConnected || m.classList.contains("wsl-out")) return; removeEventListener("hashchange", onNav); m.classList.add("wsl-out"); inp.blur(); if (reduceMotion()) m.remove(); else setTimeout(() => m.remove(), 200); if (popped !== true) rel?.(); };
  const onNav = () => close(true); // 从单词卡去了完整卡片页等：搜索层一起关掉
  addEventListener("hashchange", onNav);
  $(".wsl-back", m).onclick = () => close();
  document.body.appendChild(m);
  rel = trackSheet(() => close(true));
  inp.focus();
}

// ---------- 已掌握的词 ----------
// 有合格的 V2 完整测验（个人档案）时按 vocab-profile.js 的证据等级判断；没有时沿用旧版（wgt）的规则：
//   确认认识（测试里自评认识、复习间隔 ≥7 天、手动标为掌握）> 确认不认识（测试里不认识、复习时忘过）> 推测认识（测试认识率 ≥80% 的词频段、最常用 250 词）> 未知
// 推测认识用来排序和判断例句难度。有 V2 档案时只按直接证据跳词（手动标为掌握、学习记录），不按推测跳过（教研 #76）；旧版仍按设置里的开关
const ALWAYS_KNOWN = 250;
const KNOWN_P = 0.8;
let knownCache = null;
function dirtyCaches(kind) { if (kind === "wgt" || kind === "wgw" || kind === "wgv" || kind === "wgk") knownCache = null; if (kind === "wgc" || kind === "card") wordsCache.clear(); }
const v2Tests = (L = curLang) => { const pre = idOf("wgv", L, ""); return VP.sortTests(all("wgv").filter(it => it.id.startsWith(pre)).map(it => it.data)); };
function knownInfo() {
  if (knownCache && knownCache.popHash === dict.pop?.hash) return knownCache; // 词库加载完成前后的总体不同：重算
  const t = get(idOf("wgt", curLang))?.data;
  const yes = new Set(t?.yes || []), no = new Set(t?.no || []);
  const prog = new Map();
  const pre = idOf("wgw", curLang, "");
  for (const it of all("wgw")) if (it.id.startsWith(pre)) prog.set(it.id.slice(pre.length), it.data);
  const tests = v2Tests(); const prof = VP.pickProfile(tests, dict.pop?.hash);
  // V2.1：最近一次进阶或词库测试是学习用的档案（v3）；首页显示最近一次任何测试
  const t3 = v3Tests(); const v3 = t3.find(r => r.kind !== "basic") || null;
  return (knownCache = { popHash: dict.pop?.hash, t, yes, no, prog, bands: t?.bands || [], tests, last: t3[0] || tests[0] || null, prof: v3 ? null : prof, idx: v3 ? null : VP.indexProfile(prof), v3, t3, removed: new Map(), sc: null, scBank: null });
}
// 用户按测验结果去除的词（按词库；只在当前语言）
function removedFor(bookId) {
  const K = knownInfo();
  if (String(bookId).startsWith(MIX) && !K.removed.has(bookId)) { const b = bookById(bookId); if (b?.mix) { const u = new Set(); for (const m of b.mix) for (const w of removedFor(m.id)) u.add(w); K.removed.set(bookId, u); } } // 几本合学：任何一本去除的词都算去除
  if (!K.removed.has(bookId)) K.removed.set(bookId, VP.removedWords(get(idOf("wgk", curLang, bookId))?.data));
  return K.removed.get(bookId);
}
// 做过测验（旧版或 V2，任一模式）
const hasTest = () => { const K = knownInfo(); return !!(K.t || K.last); };
function bandP(rank) { for (const b of knownInfo().bands) if (rank >= b.a && rank <= b.b) return b.tested === false ? 0 : b.p; return 0; }
// V2.1 档案的打分器（题库下载好之后才有；题库或档案变了就重建）
function v3Scorer() {
  const K = knownInfo(); const bank = bankNow(); if (!K.v3 || !bank) return null;
  if (K.scBank !== bank) { K.scBank = bank; K.sc = null; const f = K.v3.kind === "book" ? basisFor(K.v3.book) || recFull({ ...K.v3, kind: "adv", units: null }) : recFull(K.v3, true); if (f) K.sc = V21.scorer(f, bank.itemOf); } // 题库更新后旧题库的作答照样算（创始人 2026-12-18 14:09 卡片「算，不再出」）
  return K.sc;
}
function knowledge(w) {
  const K = knownInfo(); const e = dict.byWord.get(w);
  if (K.v3) {
    const k = VP.wordKnowledge(w, { prog: K.prog.get(w), idx: null, rank: null }); if (k.source !== "no-profile") return k;
    const S = v3Scorer(); const it = S && bankNow().itemOf(w);
    const out = (state, source, extra = {}) => ({ state, source, p: null, skipEligible: false, ...extra });
    if (!S) return out("UNCERTAIN", "no-profile");
    if (!it) return out("UNCERTAIN", "outside-population");
    if (S.neg.has(it.w)) return out("CONFIRMED_UNKNOWN", "test-wrong");
    if (S.pos.has(it.w)) return out("CONFIRMED_KNOWN", "test-correct");
    return out("UNCERTAIN", "band-model", { p: S.wordP(w) });
  }
  return VP.wordKnowledge(w, { prog: K.prog.get(w), idx: K.idx, rank: e ? e.rank : null });
}
function knownLevel(w) { // "known" | "no" | "inferred" | "unknown"
  const K = knownInfo(); const p = K.prog.get(w);
  if (K.idx || K.v3) {
    const k = knowledge(w); const e = dict.byWord.get(w);
    if (k.state === "CONFIRMED_KNOWN" || k.state === "SELF_REPORTED_KNOWN") return "known";
    if (k.state === "CONFIRMED_UNKNOWN") return "no";
    if (k.state === "LEARNING") return "unknown";
    if (e && e.rank <= ALWAYS_KNOWN) return "inferred";
    return VP.usableInSentence(k) ? "inferred" : "unknown";
  }
  if (p && (p.known || p.iv >= 7)) return "known";
  if (p && p.lap && p.iv < 7) return "no";
  if (K.no.has(w)) return "no";
  if (K.yes.has(w) && !p?.want) return "known";
  if (p && (p.n || p.want)) return "unknown"; // 正在学
  const e = dict.byWord.get(w); if (!e) return "unknown";
  if (e.rank <= ALWAYS_KNOWN || bandP(e.rank) >= KNOWN_P) return "inferred";
  return "unknown";
}
// 例句里无条件可用的最常用词（创始人 2026-12-17 定前 1,000 个；原来只有 ALWAYS_KNOWN 250 个，初学者和测试记录用不上时例句几乎写不出来）：
// 答错过、点过不认识（"no"）和正在学的词除外
const SENT_ALWAYS = 1000;
const usableInSentence = w => { const l = knownLevel(w); if (l === "known" || l === "inferred") return true; if (l === "no") return false; const e = dict.byWord.get(w); return !!e && e.rank <= SENT_ALWAYS && !knownInfo().prog.get(w); };
function skipAsKnown(w, bookId = conf().book) {
  const p = knownInfo().prog.get(w);
  if (p?.want) return false;
  if (p) return !!p.known;
  if (removedFor(bookId).has(w)) return true; // 用户自己去除的
  if (knownInfo().idx || knownInfo().v3) return false; // V2 / V2.1：测验结果和推测都不作为跳词依据（只排顺序；去除要用户自己点）
  const l = knownLevel(w);
  return l === "known" || (l === "inferred" && conf().skipInferred);
}
// 例句难度用的词汇量：合格的完整测验；没有就用旧版结果（快速测验只用于首页显示）
const estimate = () => { const K = knownInfo(); return K.v3?.est || K.prof?.est || K.t?.est || 0; };

// ---------- 例句校验（生成、重写、换句、读取缓存都用这一个）----------
// 日语：用句子里存的分词结果 k 查词（原形 → 词键；原形就是词头时按读音挑）；没有 k 的句子不算合格
function jaLookup(base, t) {
  const c = (dict.byHead.get(base) || []).slice(); if (c.length < 2) return c;
  const rd = t[0] === t[1] ? C.kata2hira(t[4]) : "";
  return c.sort((x, y) => (rd ? (entry(y).ph === rd) - (entry(x).ph === rd) : 0) || rankOf(x) - rankOf(y));
}
// 韩语（#63）：AI 在每句后列出句中实词的原形 b，按规则核对后查词库判断生词（验证见项目文件 63-韩语原形核对验证.md）
const koLookup = l => dict.byHead.get(l) || [];
const NO_CHECK = { hit: false, spans: [], unknown: [], names: [], extra: 0 };
function checkS(s, w) {
  if (curLang === "ja") return s.k && (s.en.match(/[A-Za-zＡ-Ｚａ-ｚ]/g) || []).length <= 3 ? C.checkJa(s.k, w, jaLookup, usableInSentence, entry(w).forms) : NO_CHECK; // 拉丁字母超过 3 个（英语句子、夹英文）不算合格日语句子
  if (curLang === "ko") return C.checkKo(s.en, s.b, w, koLookup, usableInSentence);
  return C.checkSentence(s.en, w, lex, usableInSentence);
}
function sentenceOk(s, w, maxExtra = conf().maxExtra) {
  if (!s || typeof s.en !== "string" || !s.en.trim()) return null;
  const c = checkS(s, w);
  if (!c.hit || c.extra > maxExtra) return null;
  return c;
}
// 日语句子：按分词结果显示，有汉字的词上方注假名（ruby），每个实词包成 .tk（长按查词，data-k 是查到的词键）；目标词加粗（连同后面的助动词：食べました）
function jaSentHTML(s, target) {
  const k = s.k; if (!k) return esc(s.en);
  const spans = C.jaTargetSpans(k, target, entry(target).forms);
  const bold = new Set(); for (const [, , a, b] of spans) { let e = b; while (e < k.length && k[e][2] === "助動詞") e++; for (let i = a; i < e; i++) bold.add(i); }
  let html = "";
  k.forEach((t, i) => {
    const [sf, base, pos] = t;
    let h = HAN.test(sf) && t[4] ? rubyHTML(sf, C.kata2hira(t[4])) : esc(sf);
    if (!["助詞", "助動詞", "記号"].includes(pos)) { const key = jaLookup(base, t)[0] || ""; h = `<span class="tk" data-k="${esc(key)}" data-b="${esc(base)}">${h}</span>`; }
    html += bold.has(i) && !bold.has(i - 1) ? "<b>" + h : h;
    if (bold.has(i) && !bold.has(i + 1)) html += "</b>";
  });
  return html;
}
// 韩语句子：每个词（连续的谚文）包成 .tk，data-k 是落在这个词里的原形（取最长的）查到的词键，长按查词；目标词所在的词加粗
function koSentHTML(s, target) {
  const text = s.en, c = checkS(s, target);
  const tspan = c.hit ? c.spans[0] : null;
  const marks = (s.b || []).flatMap(l => C.koFindAll(text, l).map(([a, b]) => [a, b, l]));
  return text.split(/([가-힣]+)/).reduce((acc, part, i) => {
    const at = acc.pos; acc.pos += part.length;
    if (!(i % 2)) { acc.html += esc(part); return acc; }
    const end = at + part.length;
    const l = marks.filter(([a, b]) => a >= at && b <= end).sort((x, y) => y[2].length - x[2].length)[0]?.[2];
    const key = l ? koLookup(l)[0] || "" : "";
    const h = `<span class="tk" data-k="${esc(key)}" data-b="${esc(l || part)}">${esc(part)}</span>`;
    acc.html += tspan && tspan[0] >= at && tspan[1] <= end ? `<b>${h}</b>` : h; return acc;
  }, { html: "", pos: 0 }).html;
}
function boldTarget(text, target, s) {
  if (curLang === "ja") return jaSentHTML(s || { en: text }, target);
  if (curLang === "ko" && s) return koSentHTML(s, target);
  // 韩语：加粗目标词所在的整个词（连同词尾、助词）
  const spans = curLang === "ko" ? checkS(s || { en: text }, target).spans.map(([a, b]) => { while (a > 0 && /[가-힣]/.test(text[a - 1])) a--; while (b < text.length && /[가-힣]/.test(text[b])) b++; return [a, b]; }) : C.targetSpans(text, target, lex);
  let html = "", last = 0;
  for (const [a, b] of spans) { html += esc(text.slice(last, a)) + "<b>" + esc(text.slice(a, b)) + "</b>"; last = b; }
  return html + esc(text.slice(last));
}
const glossOf = l => { const e = dict.byWord.get(l); return [l, e ? shortMean(e).replace(/^(?:[a-z]+\.\s*)+/, "").split("，").slice(0, 2).join("，") : $t("glossOf.k0aj4g")]; };
// 英语例句全站共用（迁移 006，创始人 2026-12-18 定）：共用表 word_sents 里读到的句子存在本机 wgp（local，不上传成个人记录）。
// 个人记录 wgs 照旧存自己的句子和每个人的状态（出现次数 u、学习段展示过的 st、退役的 hidden、多要的 more）；
// 显示用的句子 = 自己的 + 共用的（去掉退役的、和自己重复的）。共用的句子也照自己的设置重新校验（validSentences）
const sharedOf = (w, L = curLang) => { if (L !== "en") return null; const p = get(idOf("wgp", L, w))?.data; return p && p.hl === contentLang() && Array.isArray(p.s) ? p : null; };
const sentencesOf = (w, L = curLang) => {
  const d = wgsOf(w, L), own = d.s || [], p = sharedOf(w, L);
  if (!p) return own;
  const hidden = new Set(d.hidden || []), mine = new Set(own.map(t => t.en.toLowerCase()));
  return [...own, ...p.s.filter(t => t && typeof t.en === "string" && !hidden.has(t.en) && !mine.has(t.en.toLowerCase())).map(t => ({ ...t, sh: true }))];
};
// 读取时按当前掌握情况和难度设置重新校验：变难了的句子不再当作合格句显示（不会自动去重新生成整库）
function validSentences(w, L = curLang) {
  return sentencesOf(w, L).map(s => { const c = sentenceOk(s, w, conf(L).maxExtra); return c ? { ...s, x: [...c.unknown.map(glossOf), ...c.names.map(n => [n, $t("validSentences.k0q9dw")])] } : null; }).filter(Boolean);
}

// ---------- AI ----------
function extractJSON(s) {
  s = String(s || "").replace(/^```(?:json)?\s*|\s*```\s*$/g, "").trim();
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  throw Object.assign(new Error($t("extractJSON.k1y48v")), { kind: "format" });
}
// 超时 45 秒；超时、网络错误、429、5xx 自动重试一次；换账号会取消。请求次数上限只在云端代理（超限返回 limit，不重试）
// onText(全文)：有它时用流式返回，每收到一段就回调一次（例句逐句显示，#42）；服务商或代理不支持流式时照常整段返回
async function callAI(system, user, maxTokens = 2500, onText) {
  const A = aiConf();
  if (A.off) throw Object.assign(new Error($t("callAI.k1y3e7")), { noKey: true });
  if (A.why) throw Object.assign(new Error(A.why), { noKey: true });
  if (!A.model) throw new Error($t("callAI.k0xn40"));
  let auth; try { auth = await ai.headers(); } catch (e) { throw Object.assign(e, { noKey: true }); }
  const ep = epoch;
  // 请求组装和响应读取用共用的 shared/ai-call.js（#54）：思考型号放大额度、Claude 下拉型号设 effort low、统一结束原因和提示用语
  let boost = 1; // 输出被截断时额度翻倍重试一次
  for (let attempt = 0; ; attempt++) {
    const ac = new AbortController(); aborters.add(ac);
    let timedOut = false, timer = 0, stop = "";
    if (onText && attempt) onText(""); // 重新请求：从头接收
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ac.abort(); }, 45000); }; // 流式时按「多久没收到新内容」计时
    arm();
    let res, err, text = "";
    try {
      const q = aiRequest(A.p, { model: A.model, system, user, maxTokens, json: !!PROVIDERS[A.p]?.json, stream: !!onText, boost });
      res = await fetch(ai.url(A.p) + q.path, { method: "POST", signal: ac.signal,
        headers: { "content-type": "application/json", ...q.headers, ...auth }, body: JSON.stringify(q.body) });
      if (res.ok && onText && /event-stream/.test(res.headers.get("content-type") || "")) {
        const rd = res.body.getReader(); const dec = new TextDecoder(); let buf = "", ended = false;
        for (;;) {
          const { value, done } = await rd.read();
          if (ep !== epoch) { try { ac.abort(); } catch {} break; }
          arm();
          const r = C.sseText(buf, done ? dec.decode() + "\n" : dec.decode(value, { stream: true })); buf = r.buf;
          if (r.stop) stop = stopKind(A.p, r.stop);
          if (r.text) { text += r.text; onText(text); }
          if (r.end) ended = true;
          // 中途的错误事件、没有结束标记就断开：和断网一样处理（已显示的句子保留，自动再请求一次补缺的），不当作格式错误（R55-1）
          if (r.error) { try { ac.abort(); } catch {} throw Object.assign(new Error($t("callAI.k0p3up") + r.error), { kind: "stream" }); }
          if (done) { if (!ended && ep === epoch) throw Object.assign(new Error($t("callAI.k13lxk")), { kind: "stream" }); break; }
        }
        res = { ok: true, streamed: true };
      }
    } catch (e) { err = e; }
    finally { clearTimeout(timer); aborters.delete(ac); }
    if (ep !== epoch || (err && err.name === "AbortError" && !timedOut)) throw Object.assign(new Error($t("callAI.k1d8x3")), { cancelled: true });
    if (err) {
      // 已经收到一部分（例句已经显示出来）：不整段重来，由调用方只补缺的句子
      if (attempt >= 1 || text) throw Object.assign(new Error(err.kind === "stream" ? err.message : timedOut ? $t("callAI.k18k20") : $t("callAI.k0lgfh")), { kind: err.kind === "stream" ? "stream" : timedOut ? "timeout" : "network", partial: text });
      await sleep(2000 * (attempt + 1)); continue;
    }
    if (!res.ok) {
      const e = await aiError(res); // 代理的「请先登录 / 未设置密钥 / 超过上限」不重试
      if (e.retry && attempt < 1) { await sleep((res.status === 429 ? 5000 : 2000) * (attempt + 1)); continue; }
      throw e;
    }
    if (!res.streamed) {
      let j; try { j = await res.json(); } catch { throw Object.assign(new Error($t("callAI.k1y48v")), { kind: "format" }); }
      const r = aiResult(A.p, j); text = r.text; stop = r.stop;
      if (text && onText) onText(text);
    }
    // 没写完（多半是思考用掉了额度）：JSON 不完整，加大额度重试一次（已经显示的句子会当作重复跳过）；被拒绝不重试
    if (stop === "truncated" && boost === 1) { boost = 2; continue; }
    const se = aiStopError({ text, stop }); if (se) throw se;
    return { text, model: A.model };
  }
}

// ---------- 例句：AI 只写英文 → 逐词检查 → 只补不合格的句数（最多 3 轮），始终不超过设置的生词数 ----------
// 指令里的语言（学习者母语、释义和译文用的语言）都取「内容语言」（#145，现在固定简体中文，文字和以前一样）
const SENT_SYS = () => C.SENT_SYS_EN(langName(contentLang(), "enShort")); // 文字在 core.js，云端函数共用
const levelWords = () => { const e = estimate(); return e < 1500 ? 1000 : Math.round(e / 500) * 500; };
// 日语、韩语（#62/#63）：句子字段 t；目标词用词键标出，回答里的 word 照抄词键
const SENT_SYS_L = L => `You write example sentences for a ${L === "ja" ? "Japanese" : "Korean"} vocabulary app. The learner's native language is ${langName(contentLang(), "enShort")}. Reply with JSON only.`;
function sentPromptL(list, L) {
  const lang = L === "ja" ? "Japanese" : "Korean";
  const style = L === "ja"
    ? `- natural everyday Japanese, です/ます or plain form, 8 to 30 characters; write words in kanji or kana the way an ordinary adult normally would;
- every other word must be a very common word the learner surely knows (roughly JLPT N5–N4 unless the learner knows more); avoid rare kanji, idioms, slang and names of people or places;`
    : `- natural everyday Korean (해요체 or 합니다체), 4 to 12 words, with normal spacing;
- every other word must be a very common word the learner surely knows (roughly TOPIK 1–2 unless the learner knows more); avoid rare words, idioms, slang and names of people or places;`;
  return `The learner knows about ${estimate() || 1000} ${lang} words — roughly only the ${levelWords()} most frequent words.
For each target, write the number of different example sentences given in brackets:
- use the target (any conjugated form is fine); cover its common meanings across the sentences, one clear meaning per sentence; each sentence in a different context;
${style}
- "t": the ${lang} sentence; "m": the short ${langName(contentLang(), "enShort")} meaning of the target in THIS sentence (2–8 characters).
- "zh": a natural ${langName(contentLang(), "enShort")} translation of the whole sentence.
- "p": the part of speech of the target in THIS sentence: n, v, adj, adv, prep, conj, pron, num or int.
- "word": copy the target's id exactly as given in [id: …].${L === "ko" ? `
- "w": the dictionary (base) forms of EVERY content word in the sentence, in order (nouns, verbs and adjectives ending in 다, adverbs, determiners, pronouns, numbers); leave out particles and endings. Example: "저는 어제 친구를 만났어요." → ["저", "어제", "친구", "만나다"].` : ""}
Return {"items":[{"word":"...","s":[{"t":"...","m":"...","zh":"...","p":"..."${L === "ko" ? ',"w":["..."]' : ""}}]}]}

Targets:
${list.map((x, i) => { const e = entry(x.w); const rd = L === "ja" && e.ph && e.ph !== headOf(x.w) ? `（${e.ph}）` : ""; return `${i + 1}. ${headOf(x.w)}${rd}${shortMean(e) ? ` — ${shortMean(e)}` : ""} [id: ${x.w}] (write ${x.n} sentences)${x.avoid?.length ? ` (do NOT use these words, they are too hard: ${x.avoid.map(headOf).join("、")})` : ""}${x.old?.length ? ` (must differ from these and preferably show a different meaning or usage: ${x.old.map(s => `"${s}"`).join("; ")})` : ""}`; }).join("\n")}`;
}
function sentPrompt(list) {
  return C.sentPromptEn(list.map(x => ({ ...x, mean: shortMean(entry(x.w)) })), { known: estimate() || 2000, level: levelWords(), lang: langName(contentLang(), "enShort"), zh: true }); // 整句译文同一次写出（创始人 12-19：点开译文不用再等）
}
// 日语句子收下时就分好词（分词库在 genFor 开始前已载入）
let jaTok = null, jaTokWait = false;
const refreshWaits = () => $$(".gen-wait").forEach(el => { el.textContent = genWaitText(); });
const cleanSent = (s, model) => ({ en: String(s.en ?? s.t).trim().slice(0, 300), ...(curLang === "ja" && jaTok ? { k: C.jaPack(jaTok.tokenize(String(s.en ?? s.t).trim().slice(0, 300))) } : {}), ...(curLang === "ko" && Array.isArray(s.w) ? { b: s.w.filter(x => typeof x === "string").map(x => x.trim().slice(0, 30)).filter(Boolean).slice(0, 30) } : {}), m: typeof s.m === "string" ? s.m.trim().slice(0, 20) : "", ...(typeof s.zh === "string" && s.zh.trim() ? { zh: s.zh.trim().slice(0, 300) } : {}), p: typeof s.p === "string" ? C.posGroup(s.p.trim()).slice(0, 6) : "", src: model, hl: contentLang() }); // hl：m（和以后补的译文）用的语言，#145
// 回答里的 word → 请求里的词键：英语原样；日韩照抄了词键就用它，只写了词头（或读音）就按词头找回
function sentWord(raw, list) {
  const w = normWord(raw); if (curLang === "en" || list.some(x => x.w === w)) return w;
  const h = w.replace(/[（(].*$/, "").trim();
  return (list.find(x => headOf(x.w) === h || entry(x.w).ph === h) || { w }).w;
}
// onSentence(词, 句子)：有它时用流式请求，每写完一句就回调一次（#42）。中途断开时抛错，已回调过的句子由调用方保留
async function aiSentences(list, onSentence) {
  const seen = new Map(); let last = 0;
  const onText = onSentence ? t => {
    if (t.length < last) seen.clear(); // 重新请求，从头接收
    last = t.length;
    for (const it of C.partialItems(t)) {
      const w = sentWord(it.word, list); let n = seen.get(w) || 0;
      for (; n < it.s.length; n++) onSentence(w, cleanSent(it.s[n], aiConf().model));
      seen.set(w, n);
    }
  } : undefined;
  const L = curLang;
  const { text, model } = await callAI(L === "en" ? SENT_SYS() : SENT_SYS_L(L), L === "en" ? sentPrompt(list) : sentPromptL(list, L), (L === "en" ? 400 : 600) + (L === "en" ? 150 : 200) * list.reduce((a, x) => a + x.n, 0), onText);
  const j = extractJSON(text);
  const out = new Map();
  for (const it of Array.isArray(j?.items) ? j.items : []) {
    if (!it || typeof it.word !== "string") continue;
    const ss = (Array.isArray(it.s) ? it.s : Array.isArray(it.sentences) ? it.sentences : [])
      .filter(s => s && typeof (s.en ?? s.t) === "string" && (s.en ?? s.t).trim())
      .map(s => cleanSent(s, model));
    out.set(sentWord(it.word, list), ss);
  }
  return out;
}
// 存储：英语句子字段 en；日韩是 t（日语另存分词结果 k，韩语另存 AI 给的原形 b）。读出来一律换成 en，程序里只用 en
const toStored = (s, L = curLang) => ({ ...(L === "en" ? { en: s.en } : { t: s.en, ...(s.k ? { k: s.k } : {}), ...(s.b ? { b: s.b } : {}) }), ...(s.zh ? { zh: s.zh } : {}), ...(s.m ? { m: s.m } : {}), ...(s.p ? { p: s.p } : {}), ...(s.hl ? { hl: s.hl } : {}), v: C.VALIDATOR_VERSION, src: s.src });
const fromStored = s => (s && s.en == null && typeof s.t === "string" ? (({ t, ...r }) => ({ ...r, en: t }))(s) : s);
const wgsOf = (w, L = curLang) => { const d = get(idOf("wgs", L, w))?.data; return !d ? {} : L === "en" || !d.s ? d : { ...d, s: d.s.map(fromStored) }; };
// 写回例句记录：日韩把句子换回存储格式
const putWgs = (L, w, data, delay) => put("wgs", idOf("wgs", L, w), L === "en" || !data.s ? data : { ...data, s: data.s.map(x => toStored(x, L)) }, delay);
// 每个词要备好的合格句数：没学过的新词 4 句（学习段 3 句 + 刷题用的 1 句新句）；学过的词 3 句，且至少 1 句没在学习段出现过
const KEEP_MAX = 5;
// wgs.more：这个词要多备的句数（「展开更多例句」时已有的句子不够才加，见 moreSentences）
const moreOf = (w, L = curLang) => wgsOf(w, L).more || 0;
function sentTarget(w, L = curLang) {
  const st = wgsOf(w, L).st || [];
  const mo = moreOf(w, L);
  if (!st.length) { const p = progOf(w, L); return (p && (p.n || p.last) && !p.want ? 3 : 4) + mo; }
  const v = validSentences(w, L);
  return (v.some(s => !st.includes(s.en)) ? 3 : Math.min(KEEP_MAX, Math.max(3, v.length + 1))) + mo;
}
// 给一批词生成例句；不够就少留，并记下原因。
// 流式请求：每收到一句合格的就存下并通知界面显示（#42）；中途失败时已显示的句子保留，下次只补缺的
async function genFor(words) {
  const ep = epoch, L = curLang;
  if (L === "ja" && !jaTok) {
    jaTokWait = true; refreshWaits();
    try { jaTok = await loadKuromoji(); } finally { jaTokWait = false; }
    if (ep !== epoch) return;
  } // 日语：先载入分词库（第一次约 18MB），失败时抛出「日语词典加载失败」，可重试
  const max = conf(L).maxExtra;
  if (L === "en") { await sharedSentences(words, L, ep); if (ep !== epoch) return; words = words.filter(w => validSentences(w, L).length < sentTarget(w, L)); if (!words.length) return; }
  const pool = new Map(words.map(w => [w, validSentences(w, L).map(s => ({ ...s, c: sentenceOk(s, w, max) }))]));
  const target = new Map(words.map(w => [w, sentTarget(w, L)]));
  const tooHard = new Map(words.map(w => [w, new Set()]));
  // 收下一句：重复的、退役的、不含目标词的不要；太难的记下生词，下一轮请 AI 避开
  const take = (w, s) => {
    const have = pool.get(w); const hidden = wgsOf(w, L).hidden || [];
    if (have.some(h => h.en.toLowerCase() === s.en.toLowerCase()) || hidden.includes(s.en)) return false;
    const c = checkS(s, w);
    if (!c.hit) return false;
    if (c.extra <= max) { have.push({ ...s, c }); return true; }
    c.unknown.forEach(u => tooHard.get(w).add(u)); c.names.forEach(u => tooHard.get(w).add(u)); return false;
  };
  // 存下：用最新的缓存（生成期间可能刚记了出现次数、退役了句子、填了译文、记了学习段展示过的句子）。
  // 超过上限时留最容易的几句，但保持原来的先后顺序（已经显示的句子不换位置）
  const save = (w, final) => {
    const old = wgsOf(w, L);
    const zhNow = new Map((old.s || []).filter(t => t.zh).map(t => [t.en, t.zh]));
    const list = pool.get(w).filter(t => !t.sh && !(old.hidden || []).includes(t.en)); // 共用的句子不存进个人记录
    const keep = new Set([...list].sort((a, b) => a.c.extra - b.c.extra).slice(0, KEEP_MAX + (old.more || 0)));
    const s = list.filter(t => keep.has(t)).map(t => (zhNow.has(t.en) ? { ...t, zh: zhNow.get(t.en) } : t));
    const data = { s: s.map(t => toStored(t, L)), at: Date.now(), ...(old.hidden ? { hidden: old.hidden } : {}), ...(old.u ? { u: old.u } : {}), ...(old.st ? { st: old.st } : {}), ...(old.more ? { more: old.more } : {}) };
    if (final && s.length + pool.get(w).filter(t => t.sh).length < target.get(w)) Object.assign(data, { short: $t("save.k0r0ll"), shortMax: max });
    put("wgs", idOf("wgs", L, w), data, 8000); // 已经是存储格式
  };
  const live = (w, s) => { if (ep === epoch && pool.has(w) && take(w, s)) { save(w, false); genProgress(); } };
  let todo = words.filter(w => pool.get(w).length < target.get(w)).map(w => ({ w, n: target.get(w) - pool.get(w).length + 1, old: [...pool.get(w).map(s => s.en), ...(wgsOf(w, L).hidden || [])].slice(-8) }));
  let resumed = false;
  for (let round = 0; round < 3 && todo.length; round++) {
    let got;
    try { got = await aiSentences(todo, live); }
    catch (e) { // 流式中途断开或超时：已收到的句子已经存下；自动再请求一次，只补缺的
      if (!e.partial || resumed || ep !== epoch) throw e;
      resumed = true; got = new Map();
    }
    if (ep !== epoch) return;
    const next = [];
    for (const x of todo) {
      for (const s of got.get(x.w) || []) take(x.w, s); // 流式时已经收过的会当作重复跳过；这里补上逐句解析漏掉的
      const have = pool.get(x.w); const hidden = wgsOf(x.w, L).hidden || [];
      if (have.length < target.get(x.w)) next.push({ w: x.w, n: target.get(x.w) - have.length + 1, avoid: [...tooHard.get(x.w)].slice(0, 15), old: [...have.map(s => s.en), ...hidden].slice(-8) });
    }
    todo = next;
  }
  if (ep !== epoch) return;
  for (const w of words) save(w, true);
}

// ---------- 例句译文：和生成分开，显示时才翻译（开着「例句翻译」时自动，关着时不请求）；结果写回 wgs 并同步 ----------
// 云端代理提供机器翻译接口（ai.translate）时用它；还没有时退回用 AI 翻译
const TR_SYS = () => C.TR_SYS(langName(contentLang()));
const zh = { queue: new Map(), busy: new Set(), failed: new Map(), mem: new Map(), timer: 0 }; // queue: 句子 → 词
// 云端机器翻译不可用（云端函数没有 /translate，或服务器没配翻译密钥）时是否改用 AI 翻译。创始人已定（R25-7）：先上线，译文用 AI 翻译
const TR_AI_FALLBACK = true;
let trUnavailable = false; // 本次打开 App 期间已确认机器翻译不可用：不再每批都去试
async function machineTranslate(texts) {
  const out = [];
  for (let i = 0; i < texts.length;) { // 接口限制：单次最多 100 条、5000 个字符
    let j = i, chars = 0;
    while (j < texts.length && j - i < 100 && chars + texts[j].length <= 5000) chars += texts[j++].length;
    if (j === i) j++;
    out.push(...await ai.translate(texts.slice(i, j), contentLang())); i = j;
  }
  return out;
}
async function translateTexts(texts) {
  if (typeof ai.translate === "function" && !trUnavailable) {
    try { return await machineTranslate(texts); }
    catch (e) {
      if (e?.code !== "unavailable" || !TR_AI_FALLBACK) throw e;
      trUnavailable = true; // 其他错误（额度、登录、网络）照常显示，不改用 AI
    }
  }
  const { text } = await callAI(TR_SYS(), C.trPrompt(texts), 200 + 80 * texts.length);
  const j = extractJSON(text);
  return Array.isArray(j?.t) ? j.t : [];
}
function wantZh(w, en) {
  if (zh.busy.has(en) || zh.queue.has(en) || zh.failed.has(en)) return;
  zh.queue.set(en, w);
  clearTimeout(zh.timer); zh.timer = setTimeout(flushZh, 60);
}
async function flushZh() {
  const batch = [...zh.queue].slice(0, 40); if (!batch.length) return;
  for (const [en] of batch) { zh.queue.delete(en); zh.busy.add(en); }
  const ep = epoch, L = curLang;
  // 共用句子：先交云端函数翻译一次存进共用表（所有人共用这份译文）；不能共用的（自定义接口等）和失败的照旧自己翻译
  const done = new Map(); let err = null;
  try { for (const [en, t] of await sharedZh(batch, L, ep)) done.set(en, t); } catch (e) { err = e; }
  if (ep !== epoch) return;
  const rest = err ? [] : batch.filter(([en]) => !done.has(en));
  let got = [];
  if (rest.length) { try { got = await translateTexts(rest.map(b => b[0])); } catch (e) { err = e; } }
  if (ep !== epoch) return;
  rest.forEach(([en], i) => { const t = typeof got[i] === "string" ? got[i].trim().slice(0, 300) : ""; if (t) done.set(en, t); });
  const byWord = new Map();
  batch.forEach(([en, w]) => {
    zh.busy.delete(en);
    const t = done.get(en) || "";
    if (t) { zh.mem.set(en, t); if (!byWord.has(w)) byWord.set(w, new Map()); byWord.get(w).set(en, t); }
    else if (!err?.cancelled) zh.failed.set(en, err ? errText(err) : $t("flushZh.k0k7ud"));
  });
  for (const [w, m] of byWord) {
    const d = wgsOf(w, L);
    if (d.s?.some(s => m.has(s.en) && !s.zh)) putWgs(L, w, { ...d, s: d.s.map(s => (m.has(s.en) && !s.zh ? { ...s, zh: m.get(s.en) } : s)) }, 8000);
    const p = sharedOf(w, L); // 共用句子自己翻译的译文只存在本机
    if (p?.s.some(s => m.has(s.en) && !s.zh)) saveShared(L, w, p.s.map(s => (m.has(s.en) && !s.zh ? { ...s, zh: m.get(s.en) } : s)));
  }
  if (err && !err.cancelled) console.error(err);
  fillZh();
  if (zh.queue.size) flushZh();
}
// 译文的位置：有译文直接显示；没有的留空位，fillZh 负责请求和填入
const zhHTML = (w, s, tag = "span", cls = "") => s.zh ? `<${tag} class="zh ${cls}">${esc(s.zh)}</${tag}>` : `<${tag} class="zh zh-wait ${cls}" data-w="${esc(w)}" data-en="${esc(s.en)}"></${tag}>`;
// 本机缓存的共用句子缺译文：先重新读一次共用表（别人或补译文的程序可能已经补上了），读到就存回本机；表里也没有才走翻译（12-19）
// 每个词这次打开 App 只重读一次；没设 AI 的登录用户也能这样看到表里的译文
const zhRe = new Map(); let zhReT = 0;
function rereadZh(w) {
  zhRe.set(w, "busy"); clearTimeout(zhReT);
  zhReT = setTimeout(async () => {
    const batch = [...zhRe].filter(([, v]) => v === "busy").map(([k]) => k), ep = epoch, L = curLang;
    try { if (sharedOn(L)) await readShared(batch, L, ep); } finally { batch.forEach(k => zhRe.set(k, "done")); if (ep === epoch) fillZh(); }
  }, 50);
}
// 后台先翻译要满足的条件：和显示译文时一样（开着例句翻译、已登录、AI 可用）
const zhAuto = () => settings.showZh !== false && !needLogin() && !aiConf().off && !aiConf().why;
// 下一张单词卡的句子也先翻好（只预取下一张，不翻整组，省 AI 额度）
function prefetchZh(w) { if (!w || !zhAuto()) return; for (const s of studySents(w)) if (!s.zh && !zh.mem.has(s.en)) wantZh(w, s.en); }
function fillZh() {
  for (const el of $$(".zh-wait")) {
    const w = el.dataset.w, en = el.dataset.en;
    const s = sentencesOf(w).find(t => t.en === en);
    const z = s?.zh || zh.mem.get(en); // mem：刚翻译完、但这句已退役不在记录里（答题后本题句可能刚出满次数），不再重复请求
    if (z) { el.textContent = z; el.classList.remove("zh-wait", "zh-fail"); continue; }
    if (zhRe.get(w) !== "done" && sharedOn(curLang) && sharedOf(w)?.s.some(t => t.en === en && !t.zh)) { if (!zhRe.has(w)) rereadZh(w); continue; } // 先等重读共用表
    // 例句栏收起时不改显示；正在看的单词卡上的句子照样在后台先翻好（创始人 12-19：点开译文不用等），别处收起的不请求
    if (el.closest("[hidden]")) { const card = el.closest("#view .word-card"); if (card && !card.querySelector(".gen-wait") && zhAuto()) wantZh(w, en); continue; } // 句子还在一句句生成时先不请求，生成完一起翻（一次请求）
    const force = el.classList.contains("zh-force");
    if (zh.failed.has(en)) { el.textContent = force ? $t("fillZh.k0pshj") : $t("fillZh.k1p6iu") + zh.failed.get(en); if (force) el.title = zh.failed.get(en); el.classList.add("zh-fail"); el.onclick = () => { zh.failed.clear(); $$(".zh-fail").forEach(x => { x.onclick = null; x.classList.remove("zh-fail"); }); fillZh(); }; continue; }
    if (settings.showZh === false && !force) continue;
    if (needLogin()) { if (!el.querySelector(".login-row")) el.innerHTML = loginRow($t("fillZh.k11ml0")); continue; }
    if (aiConf().off || aiConf().why) continue;
    el.textContent = force ? $t("fillZh.k0e70f") : $t("fillZh.k14e2t"); wantZh(w, en);
  }
}

// 单词解析（词根与词源）：AI 生成，按词缓存为 wgn；打开「词根与词源」时才请求
// 全站共用（#146）：登录后先读共用表 word_notes（一个词全站只生成一次）；没有的词交给云端函数 word-notes 生成并写进共用表。
// 共用表里读到的只存在本机（local，不上传成个人记录）。自定义接口、设置里没有的型号、词库外的词：照旧自己请 AI，存成个人记录。
// 个人记录优先：已经有 wgn 记录的词不再读共用表。云端函数没部署、出错、网络不通时退回自己请 AI（额度用完、没密钥、没登录照常报错）
const notesOf = (w, L = curLang) => get(idOf("wgn", L, w))?.data;
const notesWanted = () => settings.showEty !== false;
const notes = { busy: new Set(), failed: new Map(), miss: new Set() }; // miss：共用表里查过没有、自己又不能请 AI 的词（「语言:词」），不反复查
const nfc = w => String(w).normalize("NFC");
const notesShareable = A => A.p !== "custom" && (AI_PROVIDERS[A.p]?.models || []).some(m => m[0] === A.model);
function saveSharedNote(L, r) {
  if (locked) return;
  store.put("wgn", idOf("wgn", L, r.word), { ety: String(r.ety || ""), root: String(r.root || ""), sum: String(r.sum || ""), src: String(r.model || ""), at: Date.now(), v: 3, hl: contentLang(), shared: true }, { local: true, ctx: opCtx || undefined });
  dirtyCaches("wgn");
}
// 云端函数 word-notes：返回 { items, personal, failed }；没部署（404）、服务器出错、网络不通时返回 null（调用方退回自己请 AI）
async function notesFn(L, words, A) {
  const auth = await ai.headers();
  const ac = new AbortController(); aborters.add(ac);
  const timer = setTimeout(() => { ac.timedOut = true; ac.abort(); }, 90000);
  let res;
  try { res = await fetch(sbUrl().replace(/\/+$/, "") + "/functions/v1/word-notes", { method: "POST", signal: ac.signal, headers: { "content-type": "application/json", ...auth }, body: JSON.stringify({ lang: L, hl: contentLang(), provider: A.p, model: A.model, words }) }); }
  catch (e) { if (ac.signal.aborted && !ac.timedOut) throw Object.assign(new Error($t("notesFn.k1d8x3")), { cancelled: true }); return null; }
  finally { clearTimeout(timer); aborters.delete(ac); }
  if (res.status === 400 || res.status === 401 || res.status === 429) throw await aiError(res);
  if (!res.ok) return null;
  try { const j = await res.json(); return Array.isArray(j?.items) ? j : null; } catch { return null; }
}
async function genNotes(words) {
  words = words.filter(w => notesStale(w) && !notes.busy.has(w) && !notes.failed.has(w)).slice(0, 4);
  if (!words.length || !notesWanted()) return;
  const ep = epoch, L = curLang;
  let A = aiConf();
  const canAI = () => !A.off && !A.why;
  if (!canAI()) words = words.filter(w => !notes.miss.has(L + ":" + w));
  if (!words.length || (!sbUser && !canAI())) return;
  words.forEach(w => notes.busy.add(w));
  try {
    let rest = words;
    // 1. 共用表（登录用户可读）
    if (sb && sbUser) {
      try {
        const { data, error } = await sb.from("word_notes").select("word,root,ety,sum,model").eq("lang", L).eq("hl", contentLang()).in("word", rest.map(nfc));
        if (ep !== epoch) return;
        if (!error && Array.isArray(data)) { const got = new Set(); for (const r of data) { saveSharedNote(L, r); got.add(r.word); } rest = rest.filter(w => !got.has(nfc(w))); }
      } catch (e) { console.error(e); }
    }
    A = aiConf();
    if (!rest.length) return;
    if (!canAI()) { rest.forEach(w => notes.miss.add(L + ":" + w)); return; }
    // 2. 云端函数生成并写进共用表（只收词库里的词、设置里列出的服务商和型号）
    const inDict = w => !!dicts[L]?.byWord.has(w);
    if (sbUser && notesShareable(A) && rest.some(inDict)) {
      const r = await notesFn(L, rest.filter(inDict).map(nfc), A);
      if (ep !== epoch) return;
      if (r) {
        const got = new Set();
        for (const it of r.items) if (it && typeof it.word === "string") { saveSharedNote(L, it); got.add(it.word); }
        for (const f of Array.isArray(r.failed) ? r.failed : []) if (f && typeof f.word === "string") { notes.failed.set(f.word, String(f.msg || $t("genNotes.k1g8wr"))); got.add(f.word); }
        const personal = new Set(Array.isArray(r.personal) ? r.personal : []);
        rest = rest.filter(w => !got.has(nfc(w)) && (!inDict(w) || personal.has(nfc(w))));
      }
    }
    if (rest.length) await genPersonalNotes(rest, L, ep);
  } catch (e) { if (!e.cancelled) { console.error(e); words.forEach(w => { if (!notesOf(w, L)) notes.failed.set(w, errText(e)); }); } }
  finally { words.forEach(w => notes.busy.delete(w)); if (ep === epoch) refreshNotes(); }
}
// 自己请 AI，存成个人记录（和共用以前的做法相同）
async function genPersonalNotes(words, L, ep) {
  const { text, model } = await callAI(C.noteSys(langName(contentLang(), "enShort")), C.notesPrompt(words.map(w => ({ w, mean: shortMean(entry(w)) })), langName(contentLang())), C.notesMaxTokens(words.length));
  if (ep !== epoch) return;
  const got = C.parseNotes(extractJSON(text), normWord);
  for (const w of words) {
    const it = got.get(w);
    if (it) put("wgn", idOf("wgn", L, w), { ety: it.ety, root: it.root, sum: it.sum, src: model, at: Date.now(), v: 3, hl: contentLang() }, 8000);
    else notes.failed.set(w, $t("genPersonalNotes.k1g8wr"));
  }
}
// 词根词源一栏：首行词根拆分（加粗），下面是词源；没有词根可拆时只写词源；两样都没有时整栏不显示
const NO_ROOT = /^(?:单一词根|无法拆分|不可拆分|无词根|—|-)?$/;
// 1.05 以前生成的解析里，拆不出词根时 root 是空的；卡片 v3 首行要写构词类型，这样的记录重新生成一次（v: 3 之后不再重来）
// 内容语言变了（记录的 hl 和现在的不同；旧记录没有 hl，按简体中文）也重新生成
// 共用表读到的旧缓存没有 sum（词根块下面那一行，2026-12-19 加）：重新读一次共用表（不请 AI）
const notesStale = w => { const n = notesOf(w); return !n || (n.shared && !("sum" in n)) || (n.v !== 3 && NO_ROOT.test((n.root || "").trim()) && !!(n.ety || "").trim()) || hlOf(n) !== contentLang(); };
function notesHTML(w) {
  const n = notesOf(w);
  if (n) {
    const root = NO_ROOT.test((n.root || "").trim()) ? "" : n.root.trim(), ety = (n.ety || "").trim();
    if (!root && !ety) return "";
    if (!root) return `<div class="wsec ws-ety"><div class="ety-txt">${esc(ety)}</div></div>`; // 词根拆不开：直接写词源，不放眼睛
    const open = !!settings.etyOpen;
    const ch = etyChipsHTML(root, w), sum = ch ? String(n.sum || "").trim() : ""; // 块下面一行整体解释（data.sum，词源缓存线程生成；没有就不显示） // 拆得开就改成一块块（词根白底线框、词缀浅蓝底，点了出词根卡/词缀卡；#156）
    return `<div class="wsec ws-ety"><div class="ety-row"><div class="ety-root${ch ? " ety-chips" : ""}">${ch || esc(root)}</div>${ety ? `<button class="icon-btn s-btn ety-eye" aria-label="${open ? $t("notesHTML.k19a20") : $t("notesHTML.k1k2gq")}" aria-expanded="${open}">${open ? ICON.eyeOn : ICON.eyeOff}</button>` : ""}</div>${sum ? `<div class="ety-sum">${esc(sum)}</div>` : ""}${ety ? `<div class="ety-txt"${open ? "" : " hidden"}>${esc(ety)}</div>` : ""}</div>`;
  }
  if (!notesWanted()) return "";
  if (needLogin()) return `<div class="wsec ws-ety ws-notes"><div class="wbody">${loginRow($t("notesHTML.k0pnc5"))}</div></div>`;
  const msg = aiConf().off || aiConf().why ? "" : notes.busy.has(w) ? $t("msg.k0q5u1") : notes.failed.has(w) ? $t("msg.k1qv1o") + notes.failed.get(w) : "";
  return msg ? `<div class="wsec ws-ety ws-notes"><div class="wbody muted">${esc(msg)}${notes.failed.has(w) ? ` <button class="ghost small notes-retry">${$t("notesHTML.k0lswd")}</button>` : ""}</div></div>` : "";
}
function refreshNotes() {
  for (const el of $$(".wnotes")) {
    const w = el.dataset.w;
    if (notesStale(w) && !notes.busy.has(w) && !notes.failed.has(w) && notesWanted()) genNotes([w]);
    el.innerHTML = notesHTML(w);
    $(".notes-retry", el)?.addEventListener("click", () => { notes.failed.delete(w); genNotes([w]); refreshNotes(); });
    // 词源的眼睛是全局开关：存进设置，之后所有卡片（翻页、下次打开）都保持
    $(".ety-eye", el)?.addEventListener("click", () => { settings.etyOpen = !settings.etyOpen; saveSettings(); sfx("click"); refreshNotes(); });
  }
}


// ---------- 英语例句全站共用（迁移 006）----------
// 登录后：①先读共用表 word_sents（所有登录用户可读，没设 AI 也能看到表里已有的）；②还不够的词交给云端函数 word-notes（kind "sents"）
// 生成，写进共用表（每词最多 8 句，统一难度：除目标词外都在最常用 2,000 词里、每句最多 1 个生词）；③还不够的（表满了、照自己设置太难、
// 自定义接口、函数出错）照旧自己请 AI，存进个人记录。没登录不读表（照旧提示登录）
const shp = { busy: new Set(), seen: new Map(), asked: new Set(), q: new Set(), timer: 0, waiters: [] }; // seen：查过表的词 → 时间；asked：这次打开 App 已请函数生成过的词
const SHARED_TTL = 600000; // 10 分钟内查过的词不再查（别人可能刚补了句子）
function saveShared(L, w, sents) {
  if (locked) return;
  store.put("wgp", idOf("wgp", L, w), { s: sents.filter(t => t && typeof t.en === "string" && t.en.trim()), hl: contentLang(), at: Date.now() }, { local: true, ctx: opCtx || undefined });
}
const sharedOn = L => L === "en" && !!sb && !!sbUser;
// 读共用表（一次最多 100 词）；读到的存本机。返回读到了的词
async function readShared(words, L, ep) {
  const got = new Set();
  for (let i = 0; i < words.length; i += 100) {
    const part = words.slice(i, i + 100);
    try {
      const { data, error } = await sb.from("word_sents").select("word,sents").eq("lang", L).eq("hl", contentLang()).in("word", part.map(nfc));
      if (ep !== epoch) return got;
      if (error || !Array.isArray(data)) continue;
      const now = Date.now(); part.forEach(w => shp.seen.set(L + ":" + w, now));
      for (const r of data) if (r && typeof r.word === "string" && Array.isArray(r.sents)) { const old = sharedOf(r.word, L)?.s || []; saveShared(L, r.word, r.sents.map(t => (t && !t.zh && old.find(o => o.en === t.en)?.zh ? { ...t, zh: old.find(o => o.en === t.en).zh } : t))); got.add(r.word); } // 本机已有的译文（自己翻的）表里没有时保留
    } catch (e) { console.error(e); }
  }
  return got;
}
const sharedFresh = (w, L) => (shp.seen.get(L + ":" + w) || 0) > Date.now() - SHARED_TTL;
// 只读表（不生成）：缓冲区、没设 AI 的登录用户用。合并成一批，查完叫醒等着的界面
function prefetchShared(words) {
  const L = curLang; if (!sharedOn(L)) return;
  for (const w of words) if (!sharedFresh(w, L) && !shp.busy.has(w) && validSentences(w).length < sentTarget(w)) { shp.q.add(w); shp.busy.add(w); }
  if (!shp.q.size) return;
  clearTimeout(shp.timer);
  shp.timer = setTimeout(async () => {
    const batch = [...shp.q]; shp.q.clear(); const ep = epoch;
    try { await readShared(batch, L, ep); }
    finally { batch.forEach(w => shp.busy.delete(w)); if (ep === epoch) genProgress(); } // 叫醒等着的例句栏
  }, 50);
}
// 云端函数 word-notes：没部署、服务器出错、网络不通时返回 null（调用方退回自己请 AI）；额度、登录、格式错误照常报错
async function sentsFn(body, A) {
  const auth = await ai.headers();
  const ac = new AbortController(); aborters.add(ac);
  const timer = setTimeout(() => { ac.timedOut = true; ac.abort(); }, 120000);
  let res;
  try { res = await fetch(sbUrl().replace(/\/+$/, "") + "/functions/v1/word-notes", { method: "POST", signal: ac.signal, headers: { "content-type": "application/json", ...auth }, body: JSON.stringify({ ...body, lang: "en", hl: contentLang(), provider: A.p, model: A.model }) }); }
  catch (e) { if (ac.signal.aborted && !ac.timedOut) throw Object.assign(new Error($t("notesFn.k1d8x3")), { cancelled: true }); return null; }
  finally { clearTimeout(timer); aborters.delete(ac); }
  if (res.status === 400 || res.status === 401 || res.status === 429) throw await aiError(res);
  if (!res.ok) return null;
  try { const j = await res.json(); return Array.isArray(j?.items) ? j : null; } catch { return null; }
}
// genFor 的第一步：读表，不够的交函数生成（每批最多 4 词，每词 n = 还差几句，最多 4）。之后 genFor 用自己的 AI 补剩下的
async function sharedSentences(words, L, ep) {
  if (!sharedOn(L)) return;
  const stale = words.filter(w => !sharedFresh(w, L));
  if (stale.length) { await readShared(stale, L, ep); if (ep !== epoch) return; }
  const A = aiConf();
  if (A.off || A.why || !notesShareable(A)) return;
  const need = words.filter(w => !shp.asked.has(L + ":" + w) && dict.byWord.has(w) && (sharedOf(w, L)?.s.length || 0) < 8).map(w => ({ w: nfc(w), n: Math.min(4, sentTarget(w, L) - validSentences(w, L).length) })).filter(x => x.n > 0);
  if (!need.length) return;
  const ask = need.slice(0, 4); ask.forEach(x => shp.asked.add(L + ":" + x.w));
  const r = await sentsFn({ kind: "sents", words: ask }, A);
  if (ep !== epoch || !r) return;
  for (const it of r.items) if (it && typeof it.word === "string" && Array.isArray(it.sents)) { saveShared(L, it.word, it.sents); shp.seen.set(L + ":" + it.word, Date.now()); }
}
// 共用句子的译文：交函数翻译并存进共用表。返回 Map(句子 → 译文)；不能共用、没登录时返回空（调用方自己翻译）
async function sharedZh(batch, L, ep) {
  const out = new Map();
  const A = aiConf();
  if (!sharedOn(L) || A.off || A.why || !notesShareable(A)) return out;
  const byWord = new Map();
  for (const [en, w] of batch) if (sharedOf(w, L)?.s.some(t => t.en === en)) { if (!byWord.has(w)) byWord.set(w, []); if (byWord.get(w).length < 8) byWord.get(w).push(en); }
  const items = [...byWord].map(([word, ens]) => ({ word: nfc(word), ens }));
  for (let i = 0; i < items.length; i += 10) {
    const r = await sentsFn({ kind: "zh", items: items.slice(i, i + 10) }, A);
    if (ep !== epoch || !r || r.personal) return out;
    for (const it of r.items) {
      if (!it || typeof it.word !== "string" || !Array.isArray(it.sents)) continue;
      const old = sharedOf(it.word, L)?.s || [];
      saveShared(L, it.word, it.sents.map(t => (t && !t.zh ? { ...t, zh: old.find(o => o.en === t.en)?.zh } : t)));
      for (const t of it.sents) if (t?.zh && byWord.get(it.word)?.includes(t.en)) out.set(t.en, String(t.zh));
    }
  }
  return out;
}

// ---------- 例句缓冲区 ----------
// 永远为接下来要学的新词备好例句：备量 = max(10, 每轮词数)；备好的少于一半时补满；当天到期的复习词也提前备好。
// 后台最多同时两路请求：一路按批（每批最多 4 个词）补缓冲区，一路只管正在看的那个词（单独请求，不排队）。同一个词同时只生成一次（跨标签也去重）
const gen = { running: false, want: [], err: "", noKey: false, busy: new Set(), waiters: [], failed: new Map() }; // failed：生成失败的词 → { at, msg }，5 分钟内不自动重试（可以手动点「重试」）
const INFLIGHT = "wg_gen_inflight";
// 键：英语是词本身（和旧版相同），日语、韩语是「语言:词」
const inflightKey = (L, w) => (L === "en" ? w : `${L}:${w}`);
function claimInflight(words, L) {
  const m = readLS(INFLIGHT); const now = Date.now(); const mine = [];
  for (const k in m) if (m[k] < now) delete m[k];
  for (const w of words) { const k = inflightKey(L, w); if (!m[k]) { m[k] = now + 90000; mine.push(w); } }
  writeLS(INFLIGHT, m); return mine;
}
function releaseInflight(words, L) { const m = readLS(INFLIGHT); for (const w of words) delete m[inflightKey(L, w)]; writeLS(INFLIGHT, m); }
// SHORT_SINCE 之前记下的「暂无符合难度要求的例句」不算数：2026-12-17 例句可用词从前 250 个放宽到前 1,000 个（SENT_ALWAYS），之前判过「暂无」的词重新生成
const SHORT_SINCE = Date.UTC(2026, 11, 17, 13, 0);
const needsGen = w => { const d = wgsOf(w); return validSentences(w).length < sentTarget(w) && !(d.short && d.shortMax === conf().maxExtra && (d.at || 0) >= SHORT_SINCE); };
// 给用户看的错误：去掉服务商返回的英文原文（如「AI 服务错误 429（请求过于频繁或额度不足）：rate limited」只留前半句）
const errText = e => String(e?.message || e || "").replace(/^(AI 服务错误 \d+(?:（[^）]*）)?)：.*$/s, "$1");
const genFailed = w => (gen.failed.get(w)?.at || 0) > Date.now() - 300000;
const aiUsable = () => { const A = aiConf(); return !A.off && !A.why && !gen.noKey; };
const genPending = w => gen.busy.has(w) || gen.want.includes(w) || shp.busy.has(w);
function wantSentences(words, first = false) {
  if (!aiUsable()) { prefetchShared(words); return; } // 没设 AI 的登录用户：只读共用表
  if (first) { // 插到队首，按给的顺序（刷词：这一组先备好，2026-12-17）
    const add = words.filter(w => needsGen(w) && !gen.busy.has(w) && !genFailed(w));
    gen.want = [...add, ...gen.want.filter(w => !add.includes(w))];
  } else for (const w of words) if (needsGen(w) && !genPending(w) && !genFailed(w)) gen.want.push(w);
  genLoop();
}
async function runBatch(batch, L) {
  batch.forEach(w => gen.busy.add(w)); paintGen();
  try { await genFor(batch); gen.err = ""; }
  catch (e) { if (!e.cancelled) { console.error(e); const msg = errText(e); gen.err = msg; gen.noKey = !!e.noKey || !!e.budget; batch.forEach(w => gen.failed.set(w, { at: Date.now(), msg })); gen.want = []; } }
  finally { batch.forEach(w => gen.busy.delete(w)); releaseInflight(batch, L); gen.waiters.splice(0).forEach(f => f()); paintGen(); }
}
const GEN_PAR = 3;
async function genLoop() {
  if (gen.running) return; gen.running = true;
  const ep = epoch, L = curLang;
  try {
    // 同时最多 GEN_PAR 个请求（每个 4 词），按队列顺序取（2026-12-17：刷词一组要尽快备齐）
    let waited = 0; const live = new Set();
    while ((gen.want.length || live.size) && ep === epoch && !gen.noKey) {
      if (live.size >= GEN_PAR || !gen.want.length) { await Promise.race(live); continue; }
      const batch = claimInflight(gen.want.filter(w => needsGen(w) && !gen.busy.has(w)).slice(0, 4), L);
      gen.want = gen.want.filter(w => !batch.includes(w) && needsGen(w) && !gen.busy.has(w));
      if (!batch.length) { if (live.size) { await Promise.race(live); continue; } if (gen.want.length && waited++ < 30) { await sleep(3000); continue; } break; } // 别的标签在生成：等它写进来
      const pr = runBatch(batch, L).finally(() => live.delete(pr)); live.add(pr);
    }
  } finally { gen.running = false; gen.waiters.splice(0).forEach(f => f()); paintGen(); }
}
// 正在看的词：不排队，单独请求
function urgentSentences(w) {
  if (!aiUsable()) { prefetchShared([w]); return; }
  if (!needsGen(w) || gen.busy.has(w) || genFailed(w)) return;
  gen.want = gen.want.filter(x => x !== w);
  const mine = claimInflight([w]);
  if (mine.length) runBatch(mine); else wantSentences([w]);
}
const waitGen = () => new Promise(r => gen.waiters.push(r));
// 流式生成中每多一句：叫醒等着的界面（它们重画后如果还缺句子会再等）
const genProgress = () => gen.waiters.splice(0).forEach(f => f());
function paintGen() { const el = $("#gen-state"); if (el) el.textContent = gen.busy.size ? $t("paintGen.k09gda") : gen.err ? $t("paintGen.k0ytef") + gen.err : ""; }
const BRUSH_PRE = 12;
const BUFFER = () => Math.max(10, Math.min(50, conf().round < 0 ? 50 : conf().round | 0));
function topUp() {
  if (!booted || !dict.ready || locked || !testReady() || (!aiUsable() && !sharedOn(curLang))) return;
  const B = BUFFER();
  const cur = sess ? sess.q.map(x => x.w) : [];
  const next = [...new Set([...cur, ...freshWords(B)])].slice(0, Math.max(B, cur.length));
  const ready = next.filter(w => !needsGen(w)).length;
  const want = ready < B / 2 || cur.some(needsGen) ? next.filter(needsGen) : [];
  want.push(...dueWords().slice(0, 30).filter(needsGen));
  // 刷词：主页「刷词」可用时提前给下一组前 BRUSH_PRE 个词备好（刷完一组接着备下一组）
  if (!brush) { const bk = bookById(conf().book); if (bk) want.push(...brushPool(bk.id, BRUSH_PRE).filter(needsGen)); }
  if (want.length) wantSentences(want);
}

// ---------- 词库（学习用的词表）和单词本（用户自己的生词，和刷题 App 共用 deck vocabulary-book）----------
// 单词本按语言分开（#65，与书读 #66 同一套）：英语仍是原来的 vocabulary-book（卡片 vocab_<词>，不改名、不迁移）；
// 日语 vocabulary-book-ja（vocab_ja_<词>）、韩语 vocabulary-book-ko（vocab_ko_<词>）。<词> = 看到的写法（日语：有汉字写汉字，
// 通常只写假名的词写假名；韩语：谚文，不带同形号），NFC。单词go 加的卡另存词键 k，查回同形词里的那一个
const VB = { en: { deck: "vocabulary-book", pre: "vocab_", name: $t("VB.k0d9f3") }, ja: { deck: "vocabulary-book-ja", pre: "vocab_ja_", name: $t("VB.k0w7hn") }, ko: { deck: "vocabulary-book-ko", pre: "vocab_ko_", name: $t("VB.k0yt9d") } };
const vbOf = (L = curLang) => VB[L] || VB.en;
const vbOn = () => !!VB[curLang];
const vbTerm = w => curLang === "en" ? w : String(curLang === "ja" && entry(w).hz && entry(w).ph ? entry(w).ph : headOf(w)).normalize("NFC");
const cardWord = c => (c.data.k && dict.byWord.has(c.data.k) ? c.data.k : toWord(c.data.q));
// 自建词库按语言筛选（没写语言的旧记录算英语）
const wgcList = () => all("wgc").filter(c => (c.data.lang || "en") === curLang);
// 考试标签词库只有英语有（ECDICT 的考试标签）；日语、韩语的词库以后加在这里
// 各语言的分级词库：英语按考试，日语按 JLPT（tanos 词表），韩语按韩国语基础词典的初中高级；日韩另有按词频分的「常用 N 词」（创始人定：两种分级方式都给，用户自选）
const TAGS_JA = [["n5", "JLPT N5"], ["n4", "JLPT N4"], ["n3", "JLPT N3"], ["n2", "JLPT N2"], ["n1", "JLPT N1"]];
const TAGS_KO = [["beg", $t("TAGS_KO.k01vd2")], ["mid", $t("TAGS_KO.k0dmqq")], ["adv", $t("TAGS_KO.k01gmd")]];
const tagsOf = L => (L === "en" ? TAGS : L === "ja" ? TAGS_JA : L === "ko" ? TAGS_KO : []);
const FREQ_BOOKS = [1000, 3000, 5000, 10000];
const NO_RANK = 100000; // 日韩词库里 rank ≥ 100000 = 没有词频数据
// 英语考试词库去掉更基础的考试已有的词（创始人 2026-12-16）：考研、托福、雅思、GRE 去掉中考、高考词；六级再去掉四级词。中考、高考、四级不变。只改词库里有哪些词，学习进度不动
const EN_EXCL = { cet6: 0b111, ky: 0b11, toefl: 0b11, ielts: 0b11, gre: 0b11 };
// 词频背单词（#130）：BNC/COCA 词族表 1～14 级（data/en-fam.json，wordgo/tools/build-fam-books.mjs 生成），一个词族一张卡（词头），按级别、词频排。
// 四个阶段 13 册：基础 1～3 级 2 册、进阶 4～6 级 4 册、高阶 7～10 级 5 册、超高手 11～14 级 2 册；同一阶段里的词族平均分到各册。
// 词头不在 en.json 的（friday、north 等）用题库的释义补进 byWord（不进 dict.list，不改变词汇量测试的总体）
// 第 1 项是词库名的字母（A1、B2…，创始人 2026-12-17），第 5 项是阶段名（分组标题，保留基础 / 进阶 / 高阶 / 超高手）
const FAM_STAGES = [["A", 1, 3, 4, $t("FAM_STAGES.k1oty7")], ["B", 4, 6, 4, $t("FAM_STAGES.k1gwn8")], ["C", 7, 10, 5, $t("FAM_STAGES.k15ufc")], ["D", 11, 14, 2, $t("FAM_STAGES.k02nk1")], ["E", 15, 25, 3, $t("FAM_STAGES.k1ybwx")]]; // 母语者：14,000 名以后的词族（创始人 2026-12-18 13:39，分 3 本）
// A 阶段拆成 A1上、A1下、A2上、A2下 四本（创始人 2026-12-18：一本约 1,500 词对初学者太多）。书 id 不变的照旧：B 起仍是 fam:3…；A 的四本是 fam:1a/1b/2a/2b，旧的 fam:1、fam:2 指到各自的「上」
const FAM_HALF = { A: 2 };
const FAM_BOOKS = []; { let k = 0; for (const [st, a, b, n] of FAM_STAGES) { const per = (b - a + 1) * 1000 / n, hf = FAM_HALF[st]; for (let i = 0; i < n; i++) { const id = hf ? `fam:${Math.floor(i / hf) + 1 + k}${"ab"[i % hf]}` : "fam:" + (k + i + 1); FAM_BOOKS.push({ id, name: hf ? $t("top.k127k4", { st, p: Math.floor(i / hf) + 1 }) + [$t("top.k049mr"), $t("top.k03zn6")][i % hf] : n > 1 ? $t("top.k127k4", { st, p: i + 1 }) : $t("top.k1kdh6", { st }), fam: { a, b, n, i }, range: $t("top.k1qfrr", { p: Math.round((a - 1) * 1000 + i * per + 1).toLocaleString(), p2: Math.round((a - 1) * 1000 + (i + 1) * per).toLocaleString() }) }); } k += hf ? n / hf : n; } }
function loadFam(d, fm) {
  const rows = [], members = new Map();
  for (const [w, lv, fam, ph, mean, pos, rank] of fm.rows) {
    rows.push({ w, lv });
    if (fam) members.set(w, fam.split(" "));
    if (!d.byWord.has(w) && mean) d.byWord.set(w, { w, ph: ph || "", mean: C.normPos(mean), tags: 0, rank: rank || 1e6, pos: pos || "other", forms: [], hz: "", fam: true });
  }
  d.fam = { rows, members };
}
const famRows = b => { const { a, b: z, n, i } = b.fam; const all = dict.fam?.rows.filter(r => r.lv >= a && r.lv <= z) || []; const per = Math.ceil(all.length / n); return all.slice(i * per, (i + 1) * per).map(r => r.w); };
const famMembers = w => dict.fam?.members.get(w) || [];
// 词属于「词频背单词」的哪一本（A1～D2，按当前所选词频）；一组做完页错词后面的小标签用（创始人 2026-12-18）
function famBookOf(w) { if (!dict.fam) return ""; if (!dict.fam.book) { const m = new Map(); for (const bk of FAM_BOOKS) for (const h of famRows(bk)) { if (!m.has(h)) m.set(h, bk.name); for (const x of famMembers(h)) if (!m.has(x)) m.set(x, bk.name); } dict.fam.book = m; } return dict.fam.book.get(w) || ""; }
const famTag = w => { const n = curLang === "en" ? famBookOf(w) : ""; return n ? `<span class="fq">${esc(n)}</span>` : ""; };
const isFamBook = id => String(id || "").startsWith("fam:");
function books() {
  const out = tagsOf(curLang).map(([t, name], i) => ({ id: "tag:" + t, name: curLang === "ja" ? name : name + $t("out.k1xf8m"), bit: 1 << i, excl: curLang === "en" ? EN_EXCL[t] || 0 : 0 }));
  if (curLang !== "en") for (const n of FREQ_BOOKS) out.push({ id: "freq:" + n, name: $t("books.k1x8xa", { p: n.toLocaleString() }), top: n });
  if (curLang === "en" && dict.fam) out.push(...FAM_BOOKS);
  if (vbOn() && vocabCards().length) out.unshift({ id: "my", name: $t("books.k09abj") });
  for (const c of wgcList().sort((a, b) => (b.data.at || 0) - (a.data.at || 0))) out.push({ id: c.id, name: c.data.name, custom: true });
  return out;
}
// 设置里的词库不存在、已删除或不属于当前语言：退回当前语言的默认词库（不改写设置）；一个词库都没有时返回 null
// 同时学几本词库（#151，创始人 2026-12-18）：设置里存「mix:<id>|<id>…」，合成一个词池（去重、按词频排）；成员里已不存在的跳过，只剩一本就当单本
const MIX = "mix:";
const NONE = "none"; // 当前词库全部移出后（创始人 2026-12-18）：不自动塞回默认词库
const bookById = id => { const bs = books(); id = String(id || ""); if (id === NONE) return null;
  if (id.startsWith(MIX)) { const ms = [...new Set(id.slice(MIX.length).split("|"))].map(x => bs.find(b => b.id === (/^fam:[12]$/.test(x) ? x + "a" : x))).filter(Boolean);
    if (ms.length > 1) return { id: MIX + ms.map(b => b.id).join("|"), name: ms.map(b => b.name).join(" + "), mix: ms };
    if (ms.length) return ms[0]; id = ""; }
  if (/^fam:[12]$/.test(id)) id += "a"; return bs.find(b => b.id === id) || bs.find(b => b.id === DEF_BOOK[curLang]) || bs[0] || null; };
const curBookIds = () => { const b = bookById(conf().book); return b ? (b.mix ? b.mix.map(x => x.id) : [b.id]) : []; };
const setBooks = ids => setConf({ book: ids.length > 1 ? MIX + ids.join("|") : ids[0] || NONE });
const wordsCache = new Map();
// 单词本的全部词（原样保留词库外的词和短语）：[{ w, raw, inDict }]
function bookEntries(id) {
  const b = bookById(id);
  if (!b) return [];
  if (wordsCache.has(b.id)) return wordsCache.get(b.id);
  let out;
  if (b.mix) { const seen = new Set(); out = []; for (const m of b.mix) for (const x of bookEntries(m.id)) if (!seen.has(x.w)) { seen.add(x.w); out.push(x); } out.sort((x, y) => rankOf(x.w) - rankOf(y.w)); }
  else if (b.bit) out = dict.list.filter(e => (e.tags & b.bit) && !(e.tags & b.excl)).map(e => ({ w: e.w, raw: e.w, inDict: true }));
  else if (b.fam) out = famRows(b).map(w => ({ w, raw: w, inDict: true }));
  else if (b.top) out = dict.list.filter(e => e.rank <= b.top && e.rank < NO_RANK).sort((x, y) => x.rank - y.rank).map(e => ({ w: e.w, raw: e.w, inDict: true }));
  else {
    const raw = b.id === "my" ? vocabCards().map(c => [String(c.data.q || ""), cardWord(c)]) : (get(b.id)?.data.words || []).map(r => [r, toWord(r)]);
    const seen = new Set(); out = [];
    for (const [r, w] of raw) { if (w && !seen.has(w)) { seen.add(w); out.push({ w, raw: r, inDict: dict.byWord.has(w) }); } }
    out.sort((x, y) => rankOf(x.w) - rankOf(y.w));
  }
  wordsCache.set(b.id, out); return out;
}
const bookWords = id => bookEntries(id).map(x => x.w);
function wordStatus(w, bookId = conf().book) {
  const p = knownInfo().prog.get(w);
  if (!p && removedFor(bookId).has(w)) return "removed";
  if (p?.known || p?.ms) return "mastered";
  if (p?.want) return "new";
  if (p) return p.iv >= 21 ? "mastered" : (p.due || 0) <= Date.now() + 3600000 ? "due" : "learning";
  if (skipAsKnown(w, bookId)) return knownLevel(w) === "known" ? "known" : "inferred";
  return knownLevel(w) === "inferred" ? "new-inferred" : "new";
}
function bookStats(id) {
  const st = { total: 0, learning: 0, mastered: 0, skip: 0, left: 0, removed: 0 };
  for (const w of bookWords(id)) {
    st.total++; const s = wordStatus(w, id);
    if (s === "removed") st.removed++; else if (s === "mastered") st.mastered++; else if (s === "learning" || s === "due") st.learning++; else if (s === "known" || s === "inferred") st.skip++; else st.left++;
  }
  return st;
}
const vocabId = w => vbOf().pre + encodeURIComponent(vbTerm(w));
const vocabCards = () => (vbOn() ? all("card").filter(c => c.data.deckId === vbOf().deck) : []);
// 本语言单词本里这个词的卡（id 按写法：日韩同形词共用一张）
const ownCard = w => { const c = get(vocabId(w)); return c && c.data.deckId === vbOf().deck ? c : null; };
const vocabCardOf = w => ownCard(w) || vocabCards().find(c => cardWord(c) === w);
// 同一个词可能有几张卡（刷题 App 用不同写法加过）：移出时都移出，否则词还留在单词本里（R55-D2，与单词本多选移出一致）
const vocabCardsOf = w => { const own = ownCard(w); return [...new Set([...(own ? [own] : []), ...vocabCards().filter(c => cardWord(c) === w)])]; };
function addToVocabBook(w, auto, quiet) {
  if (!vbOn()) return;
  if (vocabCardOf(w)) return auto ? undefined : toast($t("addToVocabBook.k1wtxu"));
  const B = vbOf();
  if (!get(B.deck)) put("deck", B.deck, { name: B.name, subject: $t("addToVocabBook.k1xf8m"), newPerDay: 20, sessionSize: 20 });
  put("card", vocabId(w), { type: "flash", q: curLang === "en" ? w : vbTerm(w), a: shortMean(entry(w)), deckId: B.deck, order: Date.now(), ...(curLang === "en" ? {} : { k: w }) });
  if (!quiet) toast(auto ? $t("addToVocabBook.k1q7or") : $t("addToVocabBook.k155jm"));
}
// 「加入单词本 / 移出单词本」书签按钮（单词行右上角）：按当前状态显示，点了就切换
const vbBtn = (w, id = "to-vb") => { if (!vbOn()) return ""; const on = !!vocabCardOf(w); return `<button id="${id}" class="vb-mark${on ? " on" : ""}" aria-label="${on ? $t("vbBtn.k1sx1p") : $t("vbBtn.k0bfj8")}">${on ? ICON.bmOn : ICON.bmAdd}</button>`; };
// 单词卡右上两个按钮（设计定稿 C，2026-12-19）：「学习中」文字钮（会安排学习）+「单词本」书签圆钮（wgb 收藏，不安排学习），互不影响
const IC2 = {
  plus: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  check: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  nbAdd: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg>`,
  nbOn: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
};
const vb2Inner = w => { const v = !!vocabCardOf(w), n = bookmarked(w);
  return `<button class="b-nb${n ? " on" : ""}" aria-label="${n ? $t("vb2Inner.k1sx1p") : $t("vb2Inner.k0bfj8")}"><span class="ic">${n ? IC2.nbOn : IC2.nbAdd}</span></button><button class="b-vb${v ? " on" : ""}" aria-label="${v ? $t("vb2Inner.k0xc1d") : $t("vb2Inner.k0pwxo")}"><span class="ic">${v ? IC2.check : IC2.plus}</span>${v ? $t("vb2Inner.k1emap") : $t("vb2Inner.k0pwxo")}</button>`; };
const vb2HTML = (w, id = "to-vb") => vbOn() ? `<span class="vb2 vC" id="${id}">${vb2Inner(w)}</span>` : "";
const buzz = (n = 10) => { try { navigator.vibrate?.(n); } catch {} };
function bindVb2(w, g) {
  g.onclick = e => { const b = e.target.closest(".b-vb, .b-nb"); if (!b) return; e.stopPropagation(); sfx("click"); buzz();
    let on;
    if (b.classList.contains("b-vb")) { if (vocabCardOf(w)) { remove(vocabCardsOf(w).map(c => c.id)); on = false; } else { addToVocabBook(w, true, true); on = !!vocabCardOf(w); } toast(on ? $t("onclick.k0giui") : $t("onclick.k0fvec")); }
    else { if (bookmarked(w)) { removeBookmarks([w]); on = false; } else { addBookmark(w); on = true; } toast(on ? $t("onclick.k155jm") : $t("onclick.k101dan")); }
    g.innerHTML = vb2Inner(w);
    if (on) $(b.classList.contains("b-vb") ? ".b-vb" : ".b-nb", g)?.classList.add("pop"); };
}
// 「标记为已掌握」（在词频那一行右边）：按下缩小、松手回弹、轻震（设计定稿 2026-12-19）
// 「✓ 认识」（卡片右上角上排小按钮，#156；点了和原来的「标记为已掌握」一样）
const knownBtnHTML = (w, id, on = !!progOf(w)?.known) => `<button id="${id}" class="act act-known b-kn${on ? " is-on" : ""}" aria-label="${on ? $t("knownBtnHTML.k13u5j") : $t("knownBtnHTML.k0u4ee")}" aria-pressed="${on}"><span class="ic">${IC2.check}</span>${$t("knownBtnHTML.k1amja")}</button>`;
// 标为熟词后底部「已标为熟词　撤回」停 4 秒（创始人 2026-12-19）；已是熟词再点 = 取消，不出撤回
const knownUndo = undo => toastUndo($t("knownUndo.k002mh"), undo, 4000);
// 标熟词前的进度记录拍一份，撤回时原样放回（原来没有记录就删掉），不走「取消已掌握」那条路（那条会变成重新学习）
function knownSnap(w) { const p0 = progOf(w), c0 = store.ctx(), id = idOf("wgw", curLang, w); return () => inCtx(c0, () => { if (p0) put("wgw", id, { ...p0 }); else remove([id]); }); }
function bindVbBtn(w, id = "to-vb") {
  const b = document.getElementById(id); if (!b) return;
  if (b.classList.contains("vb2")) return bindVb2(w, b);
  b.onclick = () => {
    sfx("click");
    if (vocabCardOf(w)) { remove(vocabCardsOf(w).map(c => c.id)); toast($t("onclick.k101da")); } else addToVocabBook(w);
    const on = !!vocabCardOf(w);
    b.classList.toggle("on", on); b.innerHTML = on ? ICON.bmOn : ICON.bmAdd; b.setAttribute("aria-label", on ? $t("onclick.k1sx1p") : $t("onclick.k0bfj8"));
  };
}
// 单词本列表：红 = 连续答错 ≥3，绿 = 连续答对 ≥3，黄 = 其他；顺序 红 → 黄 → 绿，组内按累计答错次数从多到少
const VB_AUTO = 3;
// 单词本里显示的写法：日韩词库里的词按词头显示（带读音小字），其他照写入时的原样
const vbHead = x => (curLang !== "en" && dict.byWord.has(x.w) ? headHTML(x.w) : esc(x.raw));
function vocabList() {
  const seen = new Set(), out = [];
  for (const c of vocabCards().sort((a, b) => (a.data.order || 0) - (b.data.order || 0))) {
    const w = cardWord(c); if (!w || seen.has(w)) continue; seen.add(w);
    const p = progOf(w) || {};
    out.push({ w, raw: String(c.data.q), id: c.id, mean: shortMean(entry(w)) || String(c.data.a || ""), color: (p.cw || 0) >= VB_AUTO ? "red" : (p.cr || 0) >= 3 ? "green" : "yellow", wr: p.wr || 0 });
  }
  const rank = { red: 0, yellow: 1, green: 2 };
  return out.sort((a, b) => rank[a.color] - rank[b.color] || b.wr - a.wr);
}
// 单词本（收藏，kind wgb）：和学习中分开，现有学习中的词不搬过来（创始人 2026-12-19 卡片定）
const bmId = (w, L = curLang) => idOf("wgb", L, w);
const bookmarked = w => !!get(bmId(w));
function bookmarkList() {
  const pre = idOf("wgb", curLang, "");
  return all("wgb").filter(it => it.id.startsWith(pre) && it.data?.w).sort((a, b) => (b.data.at || 0) - (a.data.at || 0)).map(it => {
    const w = it.data.w, p = progOf(w) || {};
    return { w, raw: curLang === "en" ? w : headOf(w), id: it.id, mean: shortMean(entry(w)), color: (p.cw || 0) >= VB_AUTO ? "red" : (p.cr || 0) >= 3 ? "green" : "yellow" };
  });
}
function addBookmark(w) { if (!w || bookmarked(w)) return; put("wgb", bmId(w), { w, at: Date.now() }); }
function removeBookmarks(ws) { remove(ws.map(w => bmId(w)).filter(id => get(id))); }
// 解析自建单词本的输入：一行一条（可以是短语），「词 = 释义」「词<Tab>释义」「词：释义」都行；只有一行时按逗号、分号拆
function parseWordList(text) {
  let lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length === 1 && !/[=\t：:]/.test(lines[0])) lines = lines[0].split(/[,，;；、]+/).map(l => l.trim()).filter(Boolean);
  const words = [], m = {};
  for (const l of lines) {
    const mm = l.match(/^(.+?)\s*(?:\t|=|：|:)\s*(.+)$/);
    const w = (mm ? mm[1] : l).replace(/[\\"]/g, "").trim(); if (!w) continue; // 词键不能含反斜杠和双引号（同步游标的限制）
    words.push(w); if (mm) m[w] = mm[2].trim();
  }
  return { words, m };
}

// ---------- 间隔复习 ----------
const progOf = (w, L = curLang) => get(idOf("wgw", L, w))?.data;
function gradeWord(w, g) {
  const p = C.nextProg(progOf(w), g, Date.now()); put("wgw", idOf("wgw", curLang, w), p);
  if (p.cw === VB_AUTO) addToVocabBook(w, true); // 连续答错 3 次：自动加入单词本
  return p;
}
// 移出过学习中、按间隔复习的词（创始人 2026-12-18）：某天复习答错 1 次 → 这次不算成功，第二天再出；同一天答错 2 次 → 放回学习中。
// 第二天补对后，下一次还是隔这一次的间隔（不往上乘）；再答对才照常往下走。答错的当天再答对也不算成功
function gradRev(w, g) {
  const p0 = progOf(w); if (!p0?.grad || (vbOn() && vocabCardOf(w))) return null;
  const now = Date.now(), d = dayKey(), today = p0.rf?.d === d;
  if (g === 1) {
    const k = (today ? p0.rf.k : 0) + 1;
    if (k >= 2) { put("wgw", idOf("wgw", curLang, w), { ...p0, rep: 0, rf: null }); return null; } // 同一天第二次答错：照原来的做法，放回学习中（answered 里）
    const p = { ...p0, cw: (p0.cw || 0) + 1, cr: 0, wr: (p0.wr || 0) + 1, rf: { d, k }, rep: 1, due: now + C.DAY - 2 * 3600000, last: now };
    put("wgw", idOf("wgw", curLang, w), p); return p;
  }
  if (today) { const p = { ...p0, last: now }; put("wgw", idOf("wgw", curLang, w), p); return p; } // 答错的当天：不算成功，明天照样出
  if (p0.rep && g === 3) { const p = { ...p0, cr: (p0.cr || 0) + 1, cw: 0, rep: 0, rf: null, n: (p0.n || 0) + 1, due: now + (p0.iv || 1) * C.DAY - 2 * 3600000, last: now }; put("wgw", idOf("wgw", curLang, w), p); return p; } // 补对：重复这一次的间隔
  return null;
}
function markKnown(w) {
  const old = progOf(w);
  const p = Object.assign({ n: 0, iv: 0, ef: 2.5, lap: 0, first: Date.now() }, old || {});
  p.knownPrev = old && !old.want ? { iv: old.iv, due: old.due, n: old.n } : null;
  p.known = true; delete p.want; p.markedAt = Date.now();
  put("wgw", idOf("wgw", curLang, w), p);
}
function relearn(w) { // 重新当新词学：保留忘记次数，测试里的「认识」不再让它被跳过
  const p = progOf(w);
  put("wgw", idOf("wgw", curLang, w), { n: 0, iv: 0, ef: p?.ef || 2.5, lap: p?.lap || 0, first: p?.first || Date.now(), want: true, due: 0 });
}
function unmarkKnown(w) {
  const p = progOf(w); if (!p) return;
  if (p.knownPrev) { const q = { ...p, ...p.knownPrev }; delete q.known; delete q.knownPrev; delete q.markedAt; put("wgw", idOf("wgw", curLang, w), q); }
  else relearn(w);
}
// 到期要复习的词（按到期时间）；接下来要学的新词（重新学习的在前，然后按单词本顺序，推测已会的排在后面）
function dueWords() {
  const now = Date.now();
  return [...knownInfo().prog].filter(([, p]) => !p.known && !p.want && p.due <= now + 3600000).sort((a, b) => a[1].due - b[1].due).map(([w]) => w);
}
// 选词顺序（不删词）：V2 测验里答「认识」的词、按测验估计多半认识的词排在后面，先学多半不认识的。
// 有合格的完整测验按完整测验；只有快速测验时，用最近一次可信度正常的快速测验的段认识率排序（只影响顺序，不跳词、不影响例句）
function likelyKnown(w) {
  const K = knownInfo();
  if (K.idx) { const l = knownLevel(w); return l === "known" || l === "inferred"; }
  const q = K.tests.find(r => r.mode === "quick" && r.quality !== "low" && r.pop === dict.pop?.hash);
  if (q) { const e = dict.byWord.get(w); const b = e && q.bands.find(b => e.rank >= b.a && e.rank <= b.b); return !!b && b.p >= VP.SENTENCE_P; }
  return knownLevel(w) === "inferred";
}
function freshWords(n) {
  if (n <= 0) return [];
  const K = knownInfo(); const fresh = [], later = [];
  const unsure = []; // 刷词「不确定」的词（#134）：排在「不认识」的词之后、其他新词之前
  for (const [w, p] of K.prog) if (p.want) (p.unsure ? unsure : fresh).push(w);
  fresh.push(...unsure);
  // V2.1（#75）：答错、不确定、不认识的词最先，然后是所选难度档里的词，估计多半认识（≥85%）的最后；同组按词频。不删词、不标已掌握
  const S = K.v3 && v3Scorer();
  if (S) {
    const cands = bookWords(conf().book).filter(w => !K.prog.has(w) && !skipAsKnown(w));
    const f = K.v3.kind === "book" ? basisFor(K.v3.book) || recFull({ ...K.v3, kind: "adv", units: null }) : recFull(K.v3);
    if (f) return [...fresh, ...V21.learnOrder(f, cands, bankNow().itemOf, conf().learnTier || "适中")].slice(0, n);
  }
  if (K.v3 && !bankNow()) loadBank().catch(() => {}); // 题库还没下载：这次先按词频，下次就按测试结果排
  for (const w of bookWords(conf().book)) {
    if (fresh.length >= n) break;
    if (K.prog.has(w) || skipAsKnown(w)) continue;
    (likelyKnown(w) ? later : fresh).push(w);
  }
  return [...fresh, ...later].slice(0, n);
}
function todayCounts() {
  const today = dayKey(); let fresh = 0, due = 0; const now = Date.now();
  for (const [, p] of knownInfo().prog) { if (p.want) continue; if (dayKey(p.first) === today && !p.known) fresh++; if (!p.known && p.due <= now + 3600000) due++; }
  return { fresh, due };
}

// ---------- 题型（可插拔：以后在这里加新题型）----------
// 日语词的读音（平假名）：词库的 ph，没有就取词键「写法|读音」的读音部分
const jaReadingOf = w => { const e = dict.byWord.get(w); const i = String(w).indexOf("|"); return C.kata2hira(e?.ph || (i > 0 ? w.slice(i + 1) : "")); };
// 干扰项：词库里其他词的读音，长度接近、首音相同的优先；不能和正确读音相同，同一写法的其他读音（也是正确读音）不能用
function jaReadingDistractors(w, right) {
  const head = headOf(w), e = entry(w);
  const bad = new Set([right, ...(dict.byHead.get(head) || []).map(jaReadingOf)]);
  // 只有一个汉字的词（空く すく）：这个字的每个读音套进写法都可能是正确读音（あく），别的词的读音里出现了也不用
  const ks = [...head].filter(ch => /\p{Script=Han}|々/u.test(ch));
  if (ks.length === 1 && jaKanji) for (const r of [...C.kanjiReadings(jaKanji[ks[0]]), ...C.kanjiStems(jaKanji[ks[0]])]) bad.add(C.kata2hira(head.replace(ks[0], r)));
  // 先用词里各个汉字的其他读音拼（送假名原样保留，如 生活 → しょうかつ）；汉字读音表还没下载完或拼不够时，才用其他词的读音补
  const out = jaKanji ? C.jaReadingVariants(head, right, k => C.kanjiReadings(jaKanji[k]), bad, 3, Math.random, k => C.kanjiStems(jaKanji[k])) : (loadJaKanji(), []);
  if (out.length >= 3) return out;
  // 补：同样送假名结尾（載る 只配「…る」）、长短相近的其他词的读音；不用外来语和带「ー」的读音
  const tail = (head.match(/[ぁ-ゖ]+$/u) || [""])[0];
  const pool = shuffle(dict.list.filter(x => x.w !== w && Math.abs(x.rank - Math.min(e.rank, 30000)) < 6000).map(x => jaReadingOf(x.w)).filter(r => r && !bad.has(r) && !out.includes(r) && r.endsWith(tail) && r.length > tail.length && Math.abs(r.length - right.length) <= 1 && /^[ぁ-ゖ]+$/.test(r)));
  const score = r => (r[0] === right[0] ? 0 : 2) + Math.abs(r.length - right.length);
  for (const r of pool.slice(0, 400).sort((a, b) => score(a) - score(b))) { if (!out.includes(r)) out.push(r); if (out.length === 3) break; }
  return out;
}
// render(ctx) 返回 false 表示这个词出不了这种题（比如找不到可靠的干扰项），会换别的题型
// 选择题作答反馈（#128 ⑤，照试玩页）：从手指点的位置铺开颜色（答对 #1FA971 / 答错 #C2333D，340ms），120ms 后文字变白，其他选项变淡（答错时正确项不变淡）；
// 答对：白色勾号描线（220ms 后 260ms）+ 轻轻放大回弹；答错：横晃一下，300ms 后正确项绿色边框 + 光圈闪两次。减少动态效果时只变色
function optFeedback(box, btn, ok, ev) {
  const rm = reduceMotion(), col = ok ? "#1FA971" : "#C2333D";
  btn.classList.add(ok ? "ok-pick" : "wrong");
  $$(".opt", box).forEach(o => { if (o !== btn && !(o.classList.contains("right") && !ok)) o.classList.add("dim2"); });
  const r = btn.getBoundingClientRect();
  const x = ev?.clientX ? ev.clientX - r.left : r.width / 2, y = ev?.clientY ? ev.clientY - r.top : r.height / 2;
  const R = Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
  const f = document.createElement("i"); f.className = "fill"; f.style.cssText = `left:${x - R}px;top:${y - R}px;width:${R * 2}px;height:${R * 2}px;background:${col}`; btn.prepend(f);
  if (rm) { f.style.transform = "none"; btn.classList.add(ok ? "okw" : "badw"); }
  else { f.animate?.([{ transform: "scale(0)" }, { transform: "scale(1)" }], { duration: 340, easing: "cubic-bezier(.2,.8,.3,1)", fill: "forwards" }); setTimeout(() => btn.classList.add(ok ? "okw" : "badw"), 120); }
  if (ok) {
    btn.insertAdjacentHTML("beforeend", `<svg class="ck mk" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`);
    const pth = $(".ck path", btn);
    if (rm) pth.style.strokeDashoffset = 0;
    else { pth.animate?.([{ strokeDashoffset: 30 }, { strokeDashoffset: 0 }], { duration: 260, delay: 220, easing: "ease-out", fill: "forwards" }); btn.animate?.([{ transform: "scale(1)" }, { transform: "scale(1.03)", offset: 0.5 }, { transform: "scale(1)" }], { duration: 360, delay: 80, easing: "ease-out" }); }
  } else {
    if (!rm) btn.animate?.([{ transform: "translateX(0)" }, { transform: "translateX(-4px)" }, { transform: "translateX(3px)" }, { transform: "translateX(0)" }], { duration: 260 });
    setTimeout(() => $(".opt.right", box)?.classList.add("hint"), rm ? 0 : 300);
  }
}
const QTYPES = {
  choice: {
    name: $t("QTYPES.k01j4x"),
    render(ctx) {
      const e = entry(ctx.w);
      // 英语：四个选项都用浓缩释义（创始人 2026-12-18）的一个意思（briefLines 拆成「词性 意思」一行一个，和词典释义同一格式）；
      // 浓缩释义还没下载完、没有这个词或对不上例句的意思时，这一题整题照旧用词典释义，不混用两种来源
      if (curLang === "en" && !e.virtual && !enBrief) loadEnBrief();
      const br = curLang === "en" && !e.virtual && enBrief ? briefLines(enBrief[e.w]) : "";
      const rb = br ? C.rightLine(br, ctx.s?.m, ctx.s?.p) : "";
      const src = rb ? (x => briefLines(enBrief[x.w])) : (x => x.mean || "");
      // 四个选项都取同一来源的一行（同一格式、都带词性）；正确项要和例句里的词性、意思一致，对不上就不出这种题
      const right = rb || C.rightLine(e.mean, ctx.s?.m, ctx.s?.p);
      if (!right) return false;
      const rights = [right, ctx.s?.m || "", ...br.split("\n"), ...(e.mean || "").split("\n")].filter(Boolean);
      // 候选：释义里有和正确项同一词性组的行的词（例句里 book 是动词时，就从有动词义的词里找）
      const grp = C.posGroup(C.posTag(right));
      const fits = x => x.w !== ctx.w && !!src(x) && (!grp || src(x).split("\n").some(l => C.posGroup(C.posTag(l)) === grp));
      const near = shuffle(bookWords(conf().book).map(w => dict.byWord.get(w)).filter(x => x && fits(x)).slice(0, 4000)).slice(0, 40).map(x => x.w);
      if (near.length < 20) near.push(...shuffle(dict.list.filter(x => fits(x) && Math.abs(x.rank - Math.min(e.rank, 30000)) < 4000).map(x => x.w)).slice(0, 40));
      // 选项只显示中文意思、不带词性（创始人 2026-12-16）：去掉词性后和正确项或别的选项一样的干扰项不用，换下一个
      const seen = new Set([C.stripPos(right)]), ds = [];
      for (const d of C.choiceDistractors(right, rights, near.map(w => src(entry(w))), 8)) { const t = C.stripPos(d); if (!t || seen.has(t)) continue; seen.add(t); ds.push(d); if (ds.length === 3) break; }
      if (ds.length < 3) return false;
      const opts = shuffle([right, ...ds]);
      ctx.el.innerHTML = `<div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}" data-pos="${esc(C.posTag(o))}"><span class="n">${"ABCD"[i]}</span><span>${esc(C.stripPos(o))}</span></button>`).join("")}</div>\n        <div class="row qx"><button class="ghost small" data-x="dunno">${$t("render.k046iw")}</button><button class="ghost small" data-x="skip">${$t("render.k0gce9")}</button></div>`;
      ctx.el.onclick = ev => {
        if (ctx.el.dataset.done) return;
        const x = ev.target.closest("[data-x]")?.dataset.x;
        if (x) { ctx.el.dataset.done = 1; $$("button", ctx.el).forEach(b => { b.disabled = true; if (opts[+b.dataset.i] === right) b.classList.add("right"); }); return x === "skip" ? ctx.skip() : ctx.done(1, true, { right, ans: right }); }
        const btn = ev.target.closest(".opt"); if (!btn) return; ctx.el.dataset.done = 1;
        const ok = opts[+btn.dataset.i] === right;
        $$("button", ctx.el).forEach(b2 => { b2.disabled = true; if (opts[+b2.dataset.i] === right) b2.classList.add("right"); });
        optFeedback(ctx.el, btn, ok, ev);
        ctx.done(ok ? 3 : 1, true, { right, ans: right, picked: ok ? "" : opts[+btn.dataset.i] });
      };
    },
  },
  // 日语「选读音」（#96）：看写法（汉字）选读音；只给写法含汉字、且写法和读音不同的词；作答前题目里不显示这个词的假名注音
  reading: {
    name: $t("QTYPES.k1t7ie"),
    langs: ["ja"],
    render(ctx) {
      if (curLang !== "ja") return false;
      const right = jaReadingOf(ctx.w), head = headOf(ctx.w);
      if (!right || !HAN.test(head) || right === head || dict.byWord.get(ctx.w)?.hz) return false; // 习惯写假名的词（正文显示假名）也不出
      const ds = jaReadingDistractors(ctx.w, right);
      if (ds.length < 3) return false;
      const card = $(".sent-card"); card?.classList.add("hide-rt");
      const opts = shuffle([right, ...ds]);
      ctx.el.innerHTML = `<div class="q-prompt"><b class="q-head">${$t("render.k0e4vs", { head: esc(head) })}</div><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}"><span class="n">${"ABCD"[i]}</span><span>${esc(o)}</span></button>`).join("")}</div>\n        <div class="row qx"><button class="ghost small" data-x="dunno">${$t("render.k046iw")}</button><button class="ghost small" data-x="skip">${$t("render.k0gce9")}</button></div>`;
      ctx.noSay = true; // 作答前不朗读（读出来就是答案），作答后再按设置自动朗读
      const fin = () => { ctx.el.dataset.done = 1; card?.classList.remove("hide-rt"); if (settings.autoSay) say(ctx.s ? ctx.s.en : ctx.w, true); };
      ctx.el.onclick = ev => {
        if (ctx.el.dataset.done) return;
        const x = ev.target.closest("[data-x]")?.dataset.x;
        if (x) { fin(); $$("button", ctx.el).forEach(b => { b.disabled = true; if (opts[+b.dataset.i] === right) b.classList.add("right"); }); return x === "skip" ? ctx.skip() : ctx.done(1, true, { ans: right }); }
        const btn = ev.target.closest(".opt"); if (!btn) return; fin();
        const ok = opts[+btn.dataset.i] === right;
        $$("button", ctx.el).forEach(b2 => { b2.disabled = true; if (opts[+b2.dataset.i] === right) b2.classList.add("right"); });
        optFeedback(ctx.el, btn, ok, ev);
        ctx.done(ok ? 3 : 1, true, { ans: right, picked: ok ? "" : opts[+btn.dataset.i] });
      };
    },
  },
  rate: {
    off: true, // 「认识 / 模糊 / 不认识」自评题暂停（创始人 2026-12-17），只出四选一；代码留着
    name: $t("QTYPES.k1yqt3"),
    render(ctx) {
      ctx.el.innerHTML = `<div class="rate3"><button data-g="3" class="ok">${$t("render.k1bws9")}</button><button data-g="2" class="secondary">${$t("render.k1img9")}</button><button data-g="1" class="danger">${$t("render.k046iw")}</button></div>\n        <div class="row qx"><button class="ghost small" data-x="skip">${$t("render.k0gce9")}</button></div>`;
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
// 题型可以只给某些语言（langs）；不属于当前语言的不出、设置里也不列
const qtypeKeys = () => Object.keys(QTYPES).filter(k => !QTYPES[k].off && (!QTYPES[k].langs || QTYPES[k].langs.includes(curLang)));
function qtypeOrder() {
  const keys = qtypeKeys(), on = keys.filter(k => conf().qtypes?.[k] !== false);
  return shuffle(on.length ? on : keys).concat(keys.filter(k => !on.includes(k)));
}

// ---------- 朗读 ----------
let curU = null;
// el：正在读的单词或句子，朗读期间加 speaking（底色变浅），读完恢复
const SPEECH_LANG = { en: "en-US", ja: "ja-JP", ko: "ko-KR" };
function say(text, auto, el) {
  if (document.hidden) return; // 后台不朗读
  // 正在读的这一句再点一次：停止（卡片 v3）
  if (el && !auto && el.classList.contains("speaking")) { try { speechSynthesis.cancel(); } catch {} el.classList.remove("speaking"); $$(".tk.rd", el).forEach(x => x.classList.remove("rd")); return; }
  $$(".speaking").forEach(x => x.classList.remove("speaking")); $$(".tk.rd").forEach(x => x.classList.remove("rd"));
  if (!("speechSynthesis" in window)) return auto ? undefined : toast($t("say.k0fkul"));
  try { speechSynthesis.cancel(); } catch {}
  // 日韩：词库里的词读词头（日语有读音时读假名，避免读错音），句子原样读
  if (curLang !== "en" && dict.byWord.has(text)) text = (curLang === "ja" && entry(text).ph) || headOf(text);
  const lang = SPEECH_LANG[curLang] || "en-US", pre = lang.slice(0, 2);
  const u = new SpeechSynthesisUtterance(text); u.lang = lang; u.rate = settings.rate || 0.9;
  const vs = speechSynthesis.getVoices(); const v = vs.find(v => v.lang?.replace("_", "-") === lang && v.localService) || vs.find(v => v.lang?.startsWith(pre));
  if (v) u.voice = v;
  else if (vs.length && pre !== "en") { if (!auto) toast($t("say.k0v85v", { p: LANGS[curLang] })); return; } // 设备装有语音但没有这种语言的：不朗读（语音列表还没载入时照常交给系统）
  const off = () => { if (el && curU === u) { el.classList.remove("speaking"); $$(".tk.rd", el).forEach(x => x.classList.remove("rd")); } };
  if (el) el.classList.add("speaking");
  // 逐词跟读：浏览器报告读到哪个词（boundary 事件）时，亮这个词；报告不了就只亮整句，不做假的计时
  const tks = el ? (() => { let at = 0; return $$(".tk", el).map(t => { const i = u.text.indexOf(t.textContent, at); if (i < 0) return null; at = i + t.textContent.length; return [i, at, t]; }).filter(Boolean); })() : [];
  if (tks.length) u.onboundary = e => { if (e.name && e.name !== "word") return; const hit = tks.find(([a, b]) => e.charIndex >= a && e.charIndex < b); tks.forEach(([, , t]) => t.classList.toggle("rd", !!hit && t === hit[2])); };
  u.onend = off;
  u.onerror = e => { off(); if (!auto && e.error !== "interrupted" && e.error !== "canceled") toast($t("onerror.k1so3n") + e.error); };
  curU = u; speechSynthesis.speak(u);
}

// ---------- 页面 ----------
// 没有标题栏：右上角固定「☰」菜单；二级页面左上角有小返回图标（系统返回手势同样有效）
const view = { name: "", gen: 0, filter: null, vb: { all: false, open: new Set() }, vbEdit: null };
// 二级页顶部：左上返回图标 + 页名 + 右上 ☰（#46）。返回仍走单词go 自己的浏览记录（goBack），不用共用的 navBack
function setTop(back, title = "") {
  const b = $("#back"); b.hidden = !back; b.onclick = back ? () => goBack(back) : null;
  const t = $("#page-title"); t.textContent = back ? title : ""; t.hidden = !(back && title);
  document.body.classList.toggle("has-back", !!back);
  document.body.classList.toggle("has-title", !!(back && title));
}
// 「☰」菜单：音效音量、字号、朗读、显示、单词卡片各部分；改动立即生效
// 外壳用共用的 ☰ 菜单（shared/ui.js，#43、#108）：从 ☰ 展开、点遮罩收起；里面的选项还是单词go 自己的。
// 浏览记录仍由单词go 自己的弹层层级管（trackSheet），共用菜单不进浏览记录（history: false），侧滑返回先关菜单
let closeOpts = null;
const pct = r => Math.round(r * 100) + "%"; // 语速 0.9 → 90%
const FONT_SIZES = [[0.85, $t("FONT_SIZES.k02uky")], [1, $t("FONT_SIZES.k1dq89")], [1.2, $t("FONT_SIZES.k09ii1")], [1.4, $t("FONT_SIZES.k0s4b2")]];
function openMenu() {
  if (closeOpts) return closeOpts();
  const sw = (attr, label, on) => `<label class="chk" data-press="switch"><span class="grow">${label}</span><input type="checkbox" role="switch" ${attr} ${on ? "checked" : ""}></label>`;
  const html = `<div class="box">\n    <div class="kv"><span>${$t("html.k11p82")}</span><input type="range" id="o-vol" min="0" max="100" step="5" value="${settings.soundVolume}"><b id="o-vol-v">${settings.soundVolume}%</b></div>\n    <div class="kv"><span>${$t("html.k0d9xd")}</span><div class="seg" id="o-fs">${FONT_SIZES.map(([v, t]) => `<button data-v="${v}" class="${String(settings.fontScale || 1) === String(v) ? "on" : ""}">${t}</button>`).join("")}</div></div>\n    <div class="grp">${$t("html.k1g89t")}</div>\n    ${sw(`id="o-say"`, $t("html.k0315e"), settings.autoSay)}\n    <div class="kv"><span>${$t("html.k0r3x2")}</span><input type="range" id="o-rate" min="0.5" max="1.3" step="0.1" value="${settings.rate}"><b id="o-rate-v">${pct(settings.rate)}</b></div>\n    <div class="grp">${$t("html.k1x51k")}</div>\n    ${sw(`id="o-zh"`, $t("html.k11ml0"), settings.showZh !== false)}\n    ${sw(`id="o-gloss"`, $t("html.k1wm6z"), settings.showGloss !== false)}\n    <div class="grp">${$t("html.k091cj")}</div>\n    ${CARD_PARTS.map(([k, t]) => sw(`data-show="${k}"`, t, settings["show" + k] !== false)).join("")}\n  </div>`;
  let rel = null, popped = false, changed = false; const h0 = location.hash;
  // 设置页开着时在 ☰ 里改了设置：关菜单后按新值重画这一页（R116-1），不然页面上的旧值再被碰一下会盖掉刚改的
  const refresh = () => { const sub = (h0.match(/^#\/settings\/(study|display|sound)$/) || [])[1]; if (changed && sub && location.hash === h0 && view.name === "settings") settingsView(view.gen, sub); };
  const L = openUIMenu({ anchor: $("#menu-btn"), content: html, label: $t("L.k1yyx3"), history: false, onClose: () => { if (closeOpts === done) closeOpts = null; if (!popped) rel?.(); setTimeout(refresh, 0); } });
  if (!L) return;
  const done = () => { L.close(); };
  closeOpts = done; rel = trackSheet(() => { popped = true; L.close(); });
  L.mask.classList.add("opts-sheet"); L.el.classList.add("opts-box"); const m = L.el;
  const set = patch => { changed = true; Object.assign(settings, patch); saveSettings(); applyDisplay(); };
  $("#o-vol", m).oninput = e => { set({ soundVolume: +e.target.value }); $("#o-vol-v", m).textContent = settings.soundVolume + "%"; };
  $("#o-vol", m).onchange = () => sfx("correct");
  $("#o-fs", m).onclick = e => { const b = e.target.closest("button[data-v]"); if (!b) return; $$("button", b.parentElement).forEach(x => x.classList.toggle("on", x === b)); set({ fontScale: +b.dataset.v }); };
  $("#o-say", m).onchange = e => set({ autoSay: e.target.checked });
  $("#o-rate", m).oninput = e => { set({ rate: +e.target.value }); $("#o-rate-v", m).textContent = pct(settings.rate); };
  $("#o-zh", m).onchange = e => { set({ showZh: e.target.checked }); if (e.target.checked) fillZh(); };
  $("#o-gloss", m).onchange = e => set({ showGloss: e.target.checked });
  $$("input[data-show]", m).forEach(i => i.onchange = () => { set({ ["show" + i.dataset.show]: i.checked }); if (i.checked && i.dataset.show === "Ety") refreshNotes(); });
}
function setTab(t) { $$("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
const V = () => $("#view");
function loading(msg = $t("loading.k0zw67")) { V().innerHTML = `<div class="empty"><div class="spinner"></div><p>${esc(msg)}</p></div>`; }
async function needDict(g) {
  if (dict.ready) return true;
  loading($t("needDict.k1qkor"));
  await loadDict();
  return g === view.gen;
}
function lockedView() {
  setTop(null); setTab("home");
  V().innerHTML = `<div class="card hero center">${mascot()}<h2>请先登录</h2><a class="btn" href="#/settings/account" style="display:block;text-align:center">${$t("lockedView.k1yggx")}</a><button id="anon" class="ghost" style="width:100%;margin-top:8px">${$t("lockedView.k0jqov")}</button></div>`;
  $("#anon").onclick = () => store.enterAnon();
}

// 首页
// 首页最上方的当前语言：点击弹出列表切换
const langBtn = () => `<button id="lang-btn" class="lang-btn" aria-haspopup="true">${LANGS[curLang]}<span aria-hidden="true">▾</span></button>`;
// 主页顶部（创始人 2026-12-17 选方案二）：语言圆钮（白圆里欢迎页大字，名字在旁边）+ 半透明词汇量卡 + 竖排「重新测试」；按下缩 94% 变亮（不挂共用 press）
const HT_GLYPH = { en: "Aa", ja: "あ", ko: "한" };
const HT_RE = `<svg class="ht-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>`;
const langBtnTop = () => `<button id="lang-btn" class="ht-lang" aria-haspopup="true" aria-label="${$t("langBtnTop.k0ioqi", { p: LANGS[curLang] })}"><span class="ht-circ"><span class="ht-glyph ${curLang}">${HT_GLYPH[curLang]}</span></span><span class="ht-lname">${LANGS[curLang]}</span></button>`;
function htPress(el) {
  if (!el) return;
  const off = () => el.classList.remove("is-pressed");
  el.addEventListener("pointerdown", () => el.classList.add("is-pressed"));
  ["pointerup", "pointercancel", "pointerleave"].forEach(k => el.addEventListener(k, off));
}
function bindLangBtn() {
  const el = $("#lang-btn"); if (!el) return;
  el.onclick = () => { sfx("click"); location.hash = "#/hello/pick"; }; // 回到三页欢迎页，左右滑选语言（#121）
}
// 切换语言：先作废这一语言所有的后台请求和会话（bumpEpoch），再同步地换语言（中间不能有 await，否则晚到的结果可能在代次已变、语言未变的空档里通过检查），最后载入新语言的词库
function switchLang(L) {
  if (!Object.hasOwn(LANGS, L) || L === curLang) return;
  bumpEpoch(); closeBoxes();
  curLang = L; dict = dicts[L] ||= newDict();
  try { localStorage.setItem(LANG_KEY, L); } catch {}
  knownCache = null; wordsCache.clear();
  if (location.hash === "#/" || location.hash === "") route(); else replaceHash("#/");
}
const ICON_PEN = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/></svg>`;
const ICON_DOWN = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>`;
const ICON_BOOK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6c3-1.6 6-1.6 9 0v13c-3-1.6-6-1.6-9 0z"/><path d="M21 6c-3-1.6-6-1.6-9 0v13c3-1.6 6-1.6 9 0z"/></svg>`;
// 书封面（主页词库卡、已选择的词库弹层）：和选择词库页同一套叠层卡片，只写简称；on = 在用的书（黄色）
function bkCoverHTML(b, cls = "") { const short = String(b.name).replace(/词汇$/, ""), half = b.fam && /^([A-D]\d)(.)$/.exec(short), cjk = !half && /[\u3040-\u9fff\uac00-\ud7af]/.test(short);
  return `<div class="bk-cover${cjk ? " cjk" : ""}${cls}"><span class="bg"></span><span class="fg"><b>${half ? `${esc(half[1])}<span class="hl">${esc(half[2])}</span>` : esc(short)}</b></span></div>`; }
// 主页词库卡头部：1～3 本排开；4 本以上排前两本，第三格模糊封面 +「+剩下本数」（创始人 2026-12-18）
function bkCoversHTML(b) { const ms = b.mix || [b]; const cv = (x, c = " on") => bkCoverHTML(x, c).replace('<div class="bk-cover', `<div role="button" tabindex="0" aria-label="${esc(x.name)}" class="bk-cover`);
  return `<span class="bk-cvs">${ms.length <= 3 ? ms.map(x => cv(x)).join("") : ms.slice(0, 2).map(x => cv(x)).join("") + cv(ms[2], " on more").replace(/<\/div>$/, `<i>+${ms.length - 2}</i></div>`)}</span>`; }
// 已选择的词库（多本时点封面）：每本封面、全名、未学 / 总数；最下面「更换词库」
function openBooksBox(b) {
  const m = document.createElement("div"); m.className = "menu";
  m.innerHTML = `<div class="box bks-box"><h3>${$t("openBooksBox.k11c1v")}</h3><div class="bks-list">${b.mix.map(x => { const st = bookStats(x.id); return `<div class="bks-row" role="button" tabindex="0" data-id="${esc(x.id)}">${bkCoverHTML(x, " on")}<span class="t"><b>${esc(x.name)}</b><span>${$t("openBooksBox.k0rrsz", { p: st.mastered + st.removed, total: st.total })}</span></span></div>`; }).join("")}</div><button class="ghost bks-chg">${$t("openBooksBox.k0t3v0")}</button></div>`;
  let rel = null, shut = false;
  const done = (go, popped) => { if (shut) return; shut = true; fadeOutMenu(m); (popped || !rel ? Promise.resolve() : rel()).then(() => { if (go === true) location.hash = "#/lex"; else if (go) openListSheet("book", go); }); };
  m.onclick = e => { const row = e.target.closest(".bks-row"); if (row) done(row.dataset.id); else if (e.target.closest(".bks-chg")) done(true); else if (e.target === m) done(false); }; // 点一本：打开这本的单词清单（原来点词库名的功能）
  document.body.appendChild(m);
  rel = trackSheet(() => done(false, true)); swipeClose($(".box", m), null, () => done(false));
}
// 主页词汇量右边的「今日新词」圆环（创始人 2026-12-18 定稿，设计稿 主页圆环和精准学习-2026-12-18/规格.md）：不到一半红、一半以上黄、全部完成才绿；∞ 彩色旋转光环；0 = 休息
const GR_C = 2 * Math.PI * 33;
const goCelKey = () => lsKey("wg_gocel", curLang, ownerKey());
function goRingHTML() {
  const ch = chActive(); if (ch) return chRingHTML(ch); // 单词挑战期间：双环
  const n = goLearnedToday().length, d = goDaily(), inf = d === Infinity, rst = d === 0, f = inf ? 0 : rst ? 0 : Math.min(1, n / d);
  const col = n >= d ? "#2BD18A" : n * 2 < d ? "#FF6B6B" : "#FFC531";
  const cel = !inf && !rst && n >= d && readLS(goCelKey()).d !== goDayKey(); // 今天第一次达标：放一次完成动画
  return `<div data-press="ring" class="go-ring${inf ? " inf" : ""}${rst ? " rst" : ""}${!inf && !rst && n >= d ? " done" : ""}" role="button" tabindex="0" aria-label="${$t("goRingHTML.k1b9fz")}" data-cel="${cel ? 1 : ""}"><div class="c"><span class="infr"></span><span class="gl"></span><span class="rip"></span><svg viewBox="0 0 76 76" aria-hidden="true"><circle class="tr" cx="38" cy="38" r="33"/><circle class="pg" cx="38" cy="38" r="33" style="stroke-dasharray:${GR_C.toFixed(1)};stroke-dashoffset:${(GR_C * (1 - (cel ? Math.max(0, (n - 1) / d) : f))).toFixed(1)};stroke:${cel ? "#FFC531" : col}${n || inf ? "" : ";opacity:0"}"/></svg><div class="n">${rst ? $t("goRingHTML.k1rn0z") : inf ? n : `${Math.min(n, d)}<small>/${d}</small>`}</div></div><div class="lb">${$t("goRingHTML.k1bhrd")}</div></div>`;
}
// 主页顶区正中的「学习计划」胶囊（他 12-19 18:31 试玩页定）：和左边语言圆钮上下居中对齐
const IC_CAL = '<svg class="hp-ic" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>';
function planPillHTML() {
  if (curLang !== "en") return "";
  const c = chActive(), D = c && chDef(c.id), i = c ? Math.min(chIdx(c), D.d) : 0;
  return `<button class="ht-plan${c ? "" : " off"}" id="ht-plan" type="button" aria-label="${c ? $t("planPillHTML.aOn", { i, d: D.d }) : $t("planPillHTML.aOff")}">${IC_CAL}${c ? `<span class="hp-t">${$t("planPillHTML.on", { i, d: D.d })}</span>` : ""}<svg class="hp-chev" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>`;
}
function planPillBind() {
  const b = $("#ht-plan"); if (!b) return;
  b.onclick = () => { try { navigator.vibrate?.(8); } catch {} location.hash = chActive() ? "#/chal" : "#/chal/start/d7"; };
  const place = () => { const l = $("#lang-btn"), card = b.offsetParent; if (!l || !card || !b.isConnected) return; const k = card.offsetWidth / (card.getBoundingClientRect().width || 1) || 1;
    card.style.setProperty("--hp-top", Math.round((l.getBoundingClientRect().top - card.getBoundingClientRect().top + (l.offsetHeight - 32) / 2) * k) + "px"); };
  place(); requestAnimationFrame(place); document.fonts?.ready.then(place);
}
addEventListener("resize", () => { const b = $("#ht-plan"); if (b) planPillBind(); });
function goRingBind() {
  const r = $(".go-ring"); if (!r) return;
  const open = e => { e.stopPropagation(); if (r.dataset.ch) location.hash = "#/chal"; else goDailySheet(); };
  r.onclick = open; r.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(e); } };
  if (!r.dataset.cel) return;
  writeLS(goCelKey(), { d: goDayKey() });
  const pg = $(".pg", r);
  requestAnimationFrame(() => requestAnimationFrame(() => { pg.style.strokeDashoffset = "0"; pg.style.stroke = "#2BD18A"; r.classList.add("done"); }));
  if (reduceMotion()) return;
  setTimeout(() => { if (!r.isConnected) return; const c = $(".c", r); r.classList.remove("pop"); void r.offsetWidth; r.classList.add("pop");
    const CF = ["#FFC531", "#2BD18A", "#7CBCFF", "#FFFFFF", "#FFC531", "#2BD18A"];
    for (let i = 0; i < 14; i++) { const e = document.createElement("i"); e.className = "cf"; e.style.background = CF[i % 6]; const a = i / 14 * 2 * Math.PI + Math.random() * .3, d = 46 + Math.random() * 22; c.appendChild(e);
      const an = e.animate?.([{ transform: "translate(0,0) rotate(0) scale(.6)", opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px,${Math.sin(a) * d}px) rotate(${200 + Math.random() * 200}deg) scale(1)`, opacity: 1, offset: .6 }, { transform: `translate(${Math.cos(a) * d * 1.15}px,${Math.sin(a) * d * 1.15 + 14}px) rotate(400deg) scale(.8)`, opacity: 0 }], { duration: 1000, delay: 180, easing: "cubic-bezier(.2,.7,.3,1)", fill: "forwards" });
      if (an) an.onfinish = () => e.remove(); else e.remove(); }
    try { navigator.vibrate?.([12, 60, 18]); } catch {} }, 1150);
}
// 点圆环：底部弹层「每日新词目标」，三列联动滚轮（目标天数 / 每日新词 / 目标生词量，创始人 2026-12-18 定稿）。
// 拖完一列，另外两列里最早改过的那一列按 天数 × 每日 = 总量 重算并闪一下；每日 0 = 暂时休息、∞ = 不设上限；点「确定」才生效
const GW_H = 56;
const GW_DAILY = [0, ...Array.from({ length: 40 }, (_, i) => (i + 1) * 5), Infinity];
const GW_DAYS = [...Array.from({ length: 52 }, (_, i) => (i + 1) * 7), 365];
const gwRng = (a, b, st) => Array.from({ length: Math.round((b - a) / st) + 1 }, (_, i) => a + i * st);
const GW_TOT = [...gwRng(300, 1000, 50), ...gwRng(1100, 3000, 100), ...gwRng(3200, 5000, 200), ...gwRng(5500, 10000, 500), Infinity];
function goDailySheet() {
  const lab = (v, days) => days && v === 365 ? $t("lab.k0oj8u") : v === 0 ? $t("lab.k04gr6") : v === Infinity ? "∞" : String(v);
  const m = document.createElement("div"); m.className = "gd-mask";
  m.innerHTML = `<div class="gd-sheet gd-one" role="dialog" aria-label="${$t("goDailySheet.k1b9fz")}"><div class="gd-bar"></div><div class="gd-h"><span>${$t("goDailySheet.k0cj6a")}</span></div><div class="gd-w gd-w3"><div class="gd-band"></div><div class="gd-col" data-k="days"></div><div class="gd-col" data-k="daily"></div><div class="gd-col" data-k="total"></div></div><button class="gd-ok">${$t("goDailySheet.k0r7xf")}</button></div>`;
  document.body.appendChild(m);
  const near = (vals, x) => { let b = 0; vals.forEach((v, i) => { if (Math.abs(v - x) < Math.abs(vals[b] - x)) b = i; }); return b; };
  const nearT = x => x > 10000 ? GW_TOT.length - 1 : near(GW_TOT.slice(0, -1), x);
  const WH = {}, mod = { days: 1, total: 0, daily: 2 }; let clk = 3;
  const wheel = (el, vals, onUser) => {
    el.innerHTML = '<div class="pad"></div>' + vals.map(v => `<div class="${v === 0 || (vals === GW_DAYS && v === 365) ? "rest" : v === Infinity ? "infi" : ""}">${lab(v, vals === GW_DAYS)}</div>`).join("") + '<div class="pad"></div>';
    const its = $$(":scope > div:not(.pad)", el), w = { el, vals, i: -1, user: false }; let t;
    w.mark = i => { if (i === w.i) return; if (w.i >= 0) its[w.i].classList.remove("cur"); its[i].classList.add("cur"); w.i = i; };
    w.set = (i, flash) => { w.user = false; el.scrollTop = i * GW_H; w.mark(i); if (flash) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); } };
    const touch = () => { w.user = true; }; ["pointerdown", "touchstart", "wheel"].forEach(e => el.addEventListener(e, touch, { passive: true }));
    el.addEventListener("scroll", () => { const i = Math.max(0, Math.min(vals.length - 1, Math.round(el.scrollTop / GW_H))); if (i !== w.i) { w.mark(i); if (w.user) { try { navigator.vibrate?.(3); } catch {} } } clearTimeout(t); t = setTimeout(() => { if (w.user) { w.user = false; onUser(w); } }, 140); }, { passive: true });
    its.forEach((d, j) => { d.onclick = () => { w.user = true; el.scrollTo({ top: j * GW_H, behavior: "smooth" }); }; });
    return w;
  };
  const dim = () => { const d = GW_DAILY[WH.daily.i], sp = d === 0 || d === Infinity; WH.days.el.classList.toggle("off", sp); WH.total.el.classList.toggle("off", d === 0); };
  const changed = k => { mod[k] = clk++; const d = GW_DAILY[WH.daily.i], tt = GW_TOT[WH.total.i], dy = GW_DAYS[WH.days.i];
    if (k === "daily" && d === Infinity) { WH.total.set(GW_TOT.length - 1, true); return dim(); }
    if (k === "total" && tt === Infinity) { WH.daily.set(GW_DAILY.length - 1, true); return dim(); }
    if (d === 0) return dim();
    const others = ["days", "daily", "total"].filter(x => x !== k), tgt = mod[others[0]] < mod[others[1]] ? others[0] : others[1];
    if (d === Infinity && tgt !== "daily") return dim();
    if (tt === Infinity) { WH.total.set(nearT(dy * d), true); return dim(); }
    if (tgt === "total") WH.total.set(nearT(dy * d), true);
    else if (tgt === "days") WH.days.set(near(GW_DAYS, tt / d), true);
    else { const v = Math.max(5, Math.min(200, Math.round(tt / dy / 5) * 5)); WH.daily.set(GW_DAILY.indexOf(v), true); }
    dim(); };
  const col = k => $(`.gd-col[data-k="${k}"]`, m);
  WH.days = wheel(col("days"), GW_DAYS, () => changed("days"));
  WH.daily = wheel(col("daily"), GW_DAILY, () => changed("daily"));
  WH.total = wheel(col("total"), GW_TOT, () => changed("total"));
  const c0 = conf(), goal = goDaily(c0), gDays = c0.goDays > 0 ? c0.goDays : 28;
  const k0 = GW_DAILY.indexOf(goal);
  WH.daily.set(k0 < 0 ? near(GW_DAILY.slice(0, -1), goal) : k0); WH.days.set(near(GW_DAYS, gDays));
  WH.total.set(goal === Infinity ? GW_TOT.length - 1 : goal === 0 ? 0 : nearT(gDays * goal)); dim();
  requestAnimationFrame(() => m.classList.add("on"));
  let rel = null, shut = false;
  const close = (v, popped) => { if (shut) return; shut = true; m.classList.remove("on"); setTimeout(() => m.remove(), 280); if (!popped) rel?.();
    if (v) { setConf(v); if (view.name === "home") homeView(view.gen); } };
  rel = trackSheet(() => close(null, true));
  m.onclick = e => { if (e.target === m) close(null); };
  $(".gd-ok", m).onclick = () => { sfx("click"); const d = GW_DAILY[WH.daily.i]; close({ goDaily: d === Infinity ? -1 : d, goDays: GW_DAYS[WH.days.i] }); };
}
// 「学新词」横条左边的设置图标：底部弹层「刷题模式设置」（学习强度、学新词难度，和学习计划页同样的设置）
function goSetSheet() {
  const c = conf(), adaptive = c.mode !== "fixed";
  const m = document.createElement("div"); m.className = "gd-mask";
  m.innerHTML = `<div class="gd-sheet" role="dialog" aria-label="${$t("goSetSheet.k1dof0")}"><div class="gd-bar"></div><div class="gd-t">${$t("goSetSheet.k1dof0")}</div>\n    <div class="gd-l">${$t("planView.k0ud91")}</div><div class="seg gd-seg" id="gs-mode"><button data-v="fixed" class="${!adaptive ? "on" : ""}">${$t("planView.k0b0yi")}</button><button data-v="adaptive" class="${adaptive ? "on" : ""}">${$t("planView.k07w26")}</button></div>\n    <div class="seg gd-seg" id="gs-level" ${adaptive ? "" : "hidden"}>${["low", "mid", "high"].map(k => `<button data-v="${k}" class="${c.mode === k ? "on" : ""}">${MODES[k]}</button>`).join("")}</div>\n    ${knownInfo().v3 ? `<div class="gd-l">${$t("planView.k1jwj7")}</div><div class="seg gd-seg" id="gs-tier">${Object.keys(V21.LEARN_TIERS).map(k => `<button data-v="${k}" class="${(c.learnTier || "适中") === k ? "on" : ""}">${k}</button>`).join("")}</div>` : ""}</div>`;
  const gN = c.goGrp === -1 || GO_GRPS.includes(c.goGrp) ? c.goGrp : GO_GRP;
  $(".gd-sheet", m).insertAdjacentHTML("beforeend", `<div class="gd-l">${$t("goSetSheet.k1bzjw")}</div><div class="seg gd-seg" id="gs-grp">${[...GO_GRPS, -1].map(v => `<button data-v="${v}" class="${v === gN ? "on" : ""}" data-press="secondary"${v < 0 ? ` ${$t("goSetSheet.k0dgiy")}` : ""}>${v < 0 ? "∞" : v}</button>`).join("")}</div>`);
  document.body.appendChild(m); requestAnimationFrame(() => m.classList.add("on"));
  const pick = (box, b) => $$("button", box).forEach(x => x.classList.toggle("on", x === b));
  $("#gs-grp", m).onclick = e => { const b = e.target.closest("button[data-v]"); if (!b) return; pick($("#gs-grp", m), b); sfx("click"); try { navigator.vibrate?.(10); } catch {} setConf({ goGrp: +b.dataset.v }); };
  $("#gs-mode", m).onclick = e => { const b = e.target.closest("button[data-v]"); if (!b) return; pick($("#gs-mode", m), b); sfx("click");
    if (b.dataset.v === "fixed") { $("#gs-level", m).hidden = true; setConf({ mode: "fixed" }); }
    else { $("#gs-level", m).hidden = false; const cur = conf().mode; const lv = cur === "fixed" ? "mid" : cur; pick($("#gs-level", m), $(`#gs-level button[data-v="${lv}"]`, m)); setConf({ mode: lv }); } };
  $("#gs-level", m).onclick = e => { const b = e.target.closest("button[data-v]"); if (!b) return; pick($("#gs-level", m), b); sfx("click"); setConf({ mode: b.dataset.v }); };
  $("#gs-tier", m)?.addEventListener("click", e => { const x = e.target.closest("button[data-v]"); if (!x) return; pick($("#gs-tier", m), x); sfx("click"); setConf({ learnTier: x.dataset.v }); });
  let rel = null, shut = false;
  const close = popped => { if (shut) return; shut = true; m.classList.remove("on"); setTimeout(() => m.remove(), 280); if (!popped) rel?.(); };
  rel = trackSheet(() => close(true));
  m.onclick = e => { if (e.target === m) close(); };
}
// ---------- 单词挑战（#152，创始人 2026-12-18 定；界面规格 设计规格/单词挑战/规格.md）----------
// 每日新词的一种特殊形式：选了挑战，每日新词数和天数固定成挑战的数。先只做英语。进度存本机（按账号 + 语言），不同步。
// 学新词期间照单词go 现行做法出词（新词进学习中）；复习日不出新词，做到期复习 + 挑战抽查（倒计时四选一，抽挑战词的一半，每词只算第一次作答）。
// min = 每天大约几分钟（设计师试玩页的估计），漏学卡按「每天约 N 分钟」显示补完后的时间
const CH_LIST = [
  { id: "d7", n: $t("CH_LIST.k1sc0l"), w: 300, d: 7, learn: 6, rvEnd: 7, daily: 50, min: 63, poem: [$t("CH_LIST.k1hqtg"), $t("CH_LIST.k0mtwz")] },
  { id: "m1", n: $t("CH_LIST.k03gp1"), w: 1000, d: 30, learn: 25, rvEnd: 30, daily: 40, min: 61, poem: [$t("CH_LIST.k0fk2p"), $t("CH_LIST.k0ktzk")] },
  { id: "d100", n: $t("CH_LIST.k0qber"), w: 3000, d: 100, learn: 86, rvEnd: 99, daily: 35, min: 62, poem: [$t("CH_LIST.k1ds71"), $t("CH_LIST.k1ucgw")] },
  { id: "y1", n: $t("CH_LIST.k0dqh7"), w: 10000, d: 365, learn: 334, rvEnd: 364, daily: 30, min: 57, poem: [$t("CH_LIST.k0dqh7"), $t("CH_LIST.k0ovyi")] },
];
// 每天分钟数（他 12-19 18:22 定）：当天新词 × 60 秒 + 当天要复习的词 × 10 秒（学会后第 1、2、4、7、15、30 天，复习日再加抽查数），取整个计划每天的平均；显示时取整到 5（chMin）
// 算法脚本 设计规格/学习计划入口/每天分钟数算法.py。其他档位的计划名先写「1,000 词 30 天」（他还没定）
const chMk = (lv, id, w, d, learn, daily, min) => { const h = CH_LIST.find(x => x.d === d); return { id, lv, n: $t("chMk.n", { w: w.toLocaleString(), d }), w, d, learn, rvEnd: h.rvEnd, daily, min, poem: h.poem }; };
CH_LIST.forEach(x => x.lv = "hi");
const CH_LV = () => [["xlo", $t("CH_LV.xlo"), 10], ["lo", $t("CH_LV.lo"), 20], ["mid", $t("CH_LV.mid"), 40], ["hi", $t("CH_LV.hi"), 60], ["xhi", $t("CH_LV.xhi"), 120], ["xxhi", $t("CH_LV.xxhi"), 210]];
const CH_PLANS = {
  xlo: [chMk("xlo", "xl7", 50, 7, 6, 9, 11), chMk("xlo", "xl30", 150, 30, 25, 6, 9), chMk("xlo", "xl100", 500, 100, 86, 6, 10), chMk("xlo", "xl365", 1500, 365, 334, 5, 9)],
  lo: [chMk("lo", "lo7", 100, 7, 6, 17, 21), chMk("lo", "lo30", 300, 30, 25, 12, 18), chMk("lo", "lo100", 1000, 100, 86, 12, 21), chMk("lo", "lo365", 3000, 365, 334, 9, 17)],
  mid: [chMk("mid", "mi7", 200, 7, 6, 34, 42), chMk("mid", "mi30", 650, 30, 25, 26, 40), chMk("mid", "mi100", 2000, 100, 86, 24, 41), chMk("mid", "mi365", 6000, 365, 334, 18, 34)],
  hi: CH_LIST,
  xhi: [chMk("xhi", "xh7", 600, 7, 6, 100, 126), chMk("xhi", "xh30", 2000, 30, 25, 80, 122)],
  xxhi: [chMk("xxhi", "xx7", 1000, 7, 6, 167, 210), chMk("xxhi", "xx30", 3500, 30, 25, 140, 214)],
};
const CH_ALL = Object.values(CH_PLANS).flat();
const chMin = m => Math.max(5, Math.round(m / 5) * 5);
const chDef = id => CH_ALL.find(x => x.id === id);
const chKey = () => lsKey("wg_chal", curLang, ownerKey());
const chDayN = k => { const [y, m, d] = String(k).split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
function chLoad() { if (curLang !== "en") return null; const c = readLS(chKey()); return c.id && chDef(c.id) ? c : null; }
const chActive = () => { const c = chLoad(); return c && !c.fin ? c : null; };
const chSave = c => writeLS(chKey(), c);
const chIdx = c => chDayN(goDayKey()) - chDayN(c.s) + 1; // 第几天（凌晨 5 点换天，同每日新词）
const chWords = c => [...new Set(Object.values(c.dw || {}).flat())]; // 挑战里学的词 = 各学新词日学会的词
// 今天的新词目标：每天固定数 + 漏学摊过来的；最后一个学新词日补齐到总词数
function chQuota(c, i = chIdx(c)) {
  const D = chDef(c.id); if (i > D.learn || i < 1) return 0;
  let before = 0; for (const k in c.dw || {}) if (+k < i) before += c.dw[k].length;
  const left = Math.max(0, D.w - before);
  return i === D.learn ? left : Math.min(left, D.daily + (c.ex?.[i] || 0));
}
function chStart(id) {
  writeLS(chKey(), { id, s: goDayKey(), at: Date.now(), pre: [...goTodayWords()], preL: goLearnedToday().length, dw: {}, ex: {}, seen: 1, miss: 0, sec: 0, act: [] });
}
// 单词挑战每天记下的「这天学的词」= 这天学会的词（同一天连对 3 次，goLearnedToday；她 12-19 卡片定，原来是这天新加进学习中的词）；第 1 天不算开始挑战前已经学会的
function chSnap() {
  const c = chActive(); if (!c) return;
  const i = chIdx(c); if (i > chDef(c.id).learn) return;
  const L = goLearnedToday(), ws = i === 1 ? L.slice(c.preL || 0) : L;
  if (JSON.stringify(c.dw?.[i] || []) === JSON.stringify(ws)) return;
  (c.dw ||= {})[i] = [...ws]; chSave(c);
}
// 换天时算前几天没学完的新词（不弹窗，主页上让用户选摊到几天）；复习日的抽查按剩下的天数重新分
function chTick(c) {
  const D = chDef(c.id), i = chIdx(c);
  if ((c.seen || 1) < i) {
    let sh = 0; for (let k = c.seen || 1; k < i && k < D.learn; k++) sh += Math.max(0, chQuota(c, k) - (c.dw?.[k]?.length || 0));
    c.miss = i <= D.learn ? (c.miss || 0) + sh : 0; c.seen = i; chSave(c);
  }
  if (i > D.learn) chBatch(c);
  chFinCheck(c);
}
function chSpread(c, n) {
  const D = chDef(c.id), i = chIdx(c), last = Math.min(D.learn, i + n - 1), k = last - i + 1; let m = c.miss || 0;
  c.ex ||= {}; for (let j = i; j <= last; j++) { const part = Math.ceil(m / (last - j + 1)); c.ex[j] = (c.ex[j] || 0) + part; m -= part; }
  c.miss = 0; chSave(c); return k;
}
// 今天的抽查：挑战词一半（第一个复习日抽好），平均分到剩下的复习日；前一天没做完的、错两次的放到今天先出
function chBatch(c) {
  const D = chDef(c.id), i = chIdx(c), today = goDayKey();
  if (i <= D.learn) return null;
  if (!c.cl) { const ws = shuffle(chWords(c)); c.cl = ws.slice(0, Math.ceil(ws.length / 2)); c.ck = {}; }
  if (c.cq?.d !== today) {
    const carry = [...new Set([...(c.redo || []), ...(c.cq?.q || [])])].filter(w => c.cl.includes(w));
    const fresh = c.cl.filter(w => !(w in c.ck) && !carry.includes(w)), R = Math.max(1, D.rvEnd - i + 1);
    c.redo = []; c.cq = { d: today, q: [...carry, ...fresh.slice(0, Math.ceil(fresh.length / R))], t: {}, done: 0 }; c.cq.tot = c.cq.q.length; chSave(c);
  }
  return c.cq;
}
const chPct = c => { const v = Object.values(c.ck || {}); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 100) : 0; };
function chFinCheck(c) {
  const D = chDef(c.id); if (c.fin || chIdx(c) < D.d || !c.cl || !c.cl.every(w => w in (c.ck || {})) || c.cq?.q?.length) return false;
  c.fin = { pct: chPct(c), n: chWords(c).length, at: Date.now() }; chSave(c); return true;
}
// 累计用时：挑战期间在做题、学习、抽查页面、App 在前台时，每 15 秒记一次
setInterval(() => {
  if (document.hidden || !["go", "learn", "chalq", "vbcards"].includes(view.name)) return;
  const c = chActive(); if (!c) return; const i = chIdx(c);
  c.sec = (c.sec || 0) + 15; if (!(c.act ||= []).includes(i)) c.act.push(i); chSave(c);
}, 15000);
// 主页双环：内环今日新词（复习日 = 今天的抽查），外环今天的复习进度；下面「第 N / M 天」
function chRingHTML(c) {
  chTick(c);
  const D = chDef(c.id), i = chIdx(c), q = i > D.learn ? chBatch(c) : null;
  const n = q ? q.done : Math.max(0, goLearnedToday().length - (i === 1 ? c.preL || 0 : 0)), dn = q ? q.tot : chQuota(c), f = dn ? Math.min(1, n / dn) : 1;
  const col = n >= dn ? "#2BD18A" : n * 2 < dn ? "#FF6B6B" : "#FFC531";
  const left = dueWords().length + (q ? q.q.length : 0), today = goDayKey();
  if (c.rv?.d !== today) c.rv = { d: today, tot: left }; else c.rv.tot = Math.max(c.rv.tot, left);
  chSave(c);
  const pr = c.rv.tot ? 1 - left / c.rv.tot : 0; // 今天没有要复习的：外环只留底色
  const ri = 28, Ci = 2 * Math.PI * ri, ro = 37, Co = 2 * Math.PI * ro;
  return `<div data-press="ring" class="go-ring ch-ring${n >= dn ? " td" : ""}" role="button" tabindex="0" aria-label="${chDef(c.id).n}" data-ch="1"><div class="c"><svg viewBox="0 0 80 80" aria-hidden="true"><circle class="otr" cx="40" cy="40" r="${ro}"/><circle class="opg" cx="40" cy="40" r="${ro}" style="stroke-dasharray:${Co.toFixed(1)};stroke-dashoffset:${(Co * (1 - pr)).toFixed(1)}${pr ? "" : ";opacity:0"}"/><circle class="tr" cx="40" cy="40" r="${ri}"/><circle class="ipg" cx="40" cy="40" r="${ri}" style="stroke:${col};stroke-dasharray:${Ci.toFixed(1)};stroke-dashoffset:${(Ci * (1 - f)).toFixed(1)}${n ? "" : ";opacity:0"}"/></svg><div class="n">${Math.min(n, dn)}<small>/${dn}</small></div></div><div class="lb">${$t("chRingHTML.k01llt", { i: Math.min(i, D.d), d: D.d })}</div></div>`;
}
// 主页：漏学卡（选摊到几天）、复习日「学新词」横条换成「挑战抽查」；抽查都做完了第一次回主页进结果页
function chHome() {
  const c0 = chLoad(); if (!c0) return false;
  if (c0.fin) { if (!c0.rs) { replaceHash("#/chal/result"); return true; } return false; }
  const c = c0, D = chDef(c.id), i = chIdx(c), bar = $("#go-go");
  if (i > D.learn && bar) {
    const q = chBatch(c), has = q && q.q.length;
    $(".go-tx", bar).textContent = $t("chHome.k1751l"); bar.classList.toggle("off", !has); bar.setAttribute("aria-disabled", String(!has));
    bar.onclick = e => { if (e.target.closest("#go-set")) { e.stopPropagation(); if (goProbing()) return; sfx("click"); goSetSheet(); return; } if (has) location.hash = "#/chalq"; };
    bar.onkeydown = e => { if ((e.key === "Enter" || e.key === " ") && e.target.id === "go-go") { e.preventDefault(); if (has) location.hash = "#/chalq"; } };
  }
  if (c.miss > 0 && i <= D.learn && bar) {
    const el = document.createElement("div"); el.className = "card ch-miss";
    el.innerHTML = `<div class="t">${$t("chHome.k12ysi", { n: c.miss })}</div><div class="mo">${[1, 3, 7].filter(n => n === 1 || n <= D.learn - i + 1).map(n => `<button data-n="${n}"${n === 3 ? ' class="rec"' : ""}><b>${n === 1 ? $t("chHome.k1aoxk") : $t("chHome.k0939s", { n })}</b><span>${$t("chHome.k16ddb", { m: chMin(D.min * (D.daily + Math.ceil(c.miss / Math.max(1, Math.min(n, D.learn - i + 1)))) / D.daily) })}</span></button>`).join("")}</div>`;
    bar.after(el);
    el.onclick = e => { const b = e.target.closest("button[data-n]"); if (!b) return; try { navigator.vibrate?.(10); } catch {} const k = chSpread(chLoad(), +b.dataset.n); el.classList.add("gone"); toast(k === 1 ? $t("onclick.k1d5vw") : $t("onclick.k0niil", { k })); setTimeout(() => { if (view.name === "home") homeView(view.gen); }, 380); };
  }
  return false;
}
// 每日新词目标弹层里的入口：四种挑战，点一下确认就开始（开始前的说明页设计师另出）
function chEntryHTML() {
  if (curLang !== "en" || chLoad()) return "";
  return `<div class="gd-l ch-l">${$t("chEntryHTML.k08fmt")}</div><div class="ch-list">${CH_LIST.map(x => `<button class="ch-it" data-ch="${x.id}"><b>${x.n}</b><span>${$t("chEntryHTML.k1i9ys", { w: x.w.toLocaleString(), d: x.d })}</span></button>`).join("")}</div>`;
}
function chEntryBind(m, close) {
  $$(".ch-it", m).forEach(b => b.onclick = () => { sfx("click"); const D = chDef(b.dataset.ch); close(null);
    if (curLang === "en") { location.hash = "#/chal/start/" + D.id; return; } // 开始前说明页（设计规格 单词挑战/规格.md 第 6 节，创始人 2026-12-18 14:05），取代原来的确认框
    chDialog({ st: "", t: $t("onclick.k17dif", { n: D.n }), p: $t("onclick.k13x85", { w: D.w.toLocaleString(), d: D.d, l: D.learn, k: D.daily }), k: $t("onclick.k1vqgy"), q: $t("onclick.k1589w"),
      onK: () => { chStart(D.id); toast($t("onK.k06ff5")); if (view.name === "home") homeView(view.gen); } }); });
}
// 居中弹框（放弃挑战确认、开始确认）：k = 主按钮，q = 下面的红字（cd = 倒计时秒数，到 0 才能点）
function chDialog(o) {
  const m = document.createElement("div"); m.className = "ch-dm";
  m.innerHTML = `<div class="dlg" role="dialog"><div class="st">${esc(o.st || "")}</div><b>${esc(o.t)}</b><p>${esc(o.p)}</p><button class="k">${esc(o.k)}</button>${o.q ? `<button class="q${o.qPlain ? " plain" : ""}">${esc(o.q)}</button>` : ""}</div>`;
  document.body.appendChild(m); requestAnimationFrame(() => m.classList.add("on"));
  let tm = 0, rel = null, shut = false;
  const close = popped => { if (shut) return; shut = true; clearInterval(tm); m.classList.remove("on"); setTimeout(() => m.remove(), 200); if (!popped) rel?.(); };
  rel = trackSheet(() => close(true));
  const qb = $(".q", m);
  if (qb && o.cd) { let k = o.cd; qb.disabled = true; qb.textContent = `${o.q}（${k}）`; tm = setInterval(() => { k--; if (k > 0) qb.textContent = `${o.q}（${k}）`; else { clearInterval(tm); qb.disabled = false; qb.textContent = o.q; } }, 1000); }
  $(".k", m).onclick = () => { close(); o.onK?.(); };
  if (qb) qb.onclick = () => { close(); setTimeout(() => o.onQ?.(), 0); };
  m.onclick = e => { if (e.target === m) close(); };
  try { navigator.vibrate?.(10); } catch {}
}
// 开始前说明：四张挑战卡（词数、横条、每天一个点的点阵）+ 选中挑战的时间线 +「开始挑战」（设计规格 单词挑战/规格.md 第 6 节）
function chDots(c, on) { // 每个点 = 一天：学新词蓝、复习日黄、最后一天绿；132×46 的格子里排，天数越多点越密
  const n = c.d, W = 132, H = 46; let cols = 1, rows = 1;
  if (n <= 10) { cols = n; rows = 1; } else for (let r = 1; r <= 12; r++) { const k = Math.ceil(n / r); if (k / r <= W / H * 1.15 || r === 12) { cols = k; rows = r; break; } }
  const g = Math.min(W / cols, H / rows, 16), d = g * .72, ox = (W - g * cols) / 2, oy = (H - g * rows) / 2; let h = "";
  for (let i = 0; i < n; i++) { const x = ox + (i % cols) * g + g / 2, y = oy + Math.floor(i / cols) * g + g / 2, col = i < c.learn ? "#7CBCFF" : i < n - 1 ? "#FFC531" : "#2BD18A";
    h += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(d / 2).toFixed(2)}" fill="${on ? col : "var(--st-off)"}"${on ? ` style="animation-delay:${Math.round(i / n * 700)}ms"` : ""}/>`; }
  return `<svg class="dg${on ? " on" : ""}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${h}</svg>`;
}
// 介绍页换卡音（他 12-19 20:01 改：纸页轻刷，照试玩页 A）：0.07 秒噪声平方衰减，带通 Q 1.4 从 2600 扫到 1600Hz，音量 0.13，先过 450Hz 高通；音量跟设置，后台不出声
function chCardSnd() {
  try {
    if (document.hidden) return; const vol = (settings.soundVolume ?? 30) / 30, AC = window.AudioContext || window.webkitAudioContext; if (!vol || !AC) return;
    audioCtx ||= new AC();
    const run = () => { const c = audioCtx, t = c.currentTime, out = c.createGain(), hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 450; out.gain.value = vol; hp.connect(out); out.connect(c.destination);
      const len = 0.07, buf = c.createBuffer(1, Math.ceil(c.sampleRate * len), c.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2);
      const n = c.createBufferSource(), bp = c.createBiquadFilter(); n.buffer = buf; bp.type = "bandpass"; bp.Q.value = 1.4; bp.frequency.setValueAtTime(2600, t); bp.frequency.exponentialRampToValueAtTime(1600, t + len); out.gain.value = 0.13 * vol; n.connect(bp); bp.connect(hp); n.start(t); };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
function chStartView(id) {
  setTop("#/", $t("chStartView.k08fmt")); setTab("home");
  if (curLang !== "en" || chActive()) { replaceHash("#/"); return; }
  document.body.classList.add("studying"); // 和设计稿一样不显示底部页签
  const d0 = chDef(id); let lv = d0?.lv || "hi", L = CH_PLANS[lv], cur = Math.max(0, L.findIndex(x => x.id === id));
  const draw = (roll, menu) => {
    const D = L[cur], LVS = CH_LV(), lt = LVS.find(x => x[0] === lv);
    V().innerHTML = `<div class="ch-det ch-st"><div class="int-row"><button class="int-btn" id="int-btn" type="button" data-press="secondary" aria-haspopup="listbox" aria-expanded="${menu ? "true" : "false"}"><span class="int-k">${$t("chStartView.lvK")}</span><span class="int-v">${esc(lt[1])}</span><svg class="int-cv" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><div class="int-menu${menu ? " open" : ""}" id="int-menu" role="listbox"${menu ? "" : " hidden"}>${LVS.map(([k, t, m]) => `<button type="button" role="option" data-lv="${k}" aria-selected="${k === lv}"><b>${esc(t)}</b><span>${$t("chHome.k16ddb", { m })}</span><i class="int-ok" aria-hidden="true">✓</i></button>`).join("")}</div></div><div class="ich">${L.map((x, i) => `<div class="icd${i === cur ? " on" : ""}" role="button" tabindex="0" data-i="${i}"><div class="iw"><span class="wn" data-n="${x.w}">${(roll && i === cur && !reduceMotion() ? 0 : x.w).toLocaleString()}</span><span class="wu">${$t("draw.k0jrbz")}</span></div><div class="wb"><i style="width:${Math.max(4, x.w / 100)}%"></i></div>${chDots(x, i === cur)}<div class="idl"><span>${$t("draw.k0iunu", { d: x.d })}</span>${$t("draw.k0ipcu", { min: chMin(x.min) })}</div></div>`).join("")}</div>\n      <div class="card tl it"><div class="itl"><div class="ist" style="--c:#7CBCFF">${$t("draw.k0im5h")}<span>${$t("draw.k1yeuq", { p: D.learn === 1 ? $t("draw.k0oqzw") : $t("draw.k1pi44", { learn: D.learn }), daily: D.daily })}</span></div><div class="ist" style="--c:#FFC531">${$t("draw.k0hu34")}<span>${D.d - D.learn > 1 ? $t("draw.rvMany", { p: $t("draw.k1ofj0", { p: D.learn + 1, d: D.d }), n: Math.ceil(D.w / 2 / (D.d - D.learn)) }) : $t("draw.rvOne", { p: D.learn + 1 === D.d ? $t("draw.k02u9h", { d: D.d }) : $t("draw.k1ofj0", { p: D.learn + 1, d: D.d }), n: Math.ceil(D.w / 2).toLocaleString() })}</span></div><div class="ist" style="--c:#2BD18A">${$t("draw.k0ogul")}<span>${$t("draw.k0zzsp", { d: D.d })}</span></div></div></div>\n      <div class="ib"><button class="big" id="ch-go">${$t("draw.k1vqgy")}</button></div></div>`;
    $$(".icd").forEach(e => { e.onclick = () => { const i = +e.dataset.i; if (i === cur) return; cur = i; try { navigator.vibrate?.(8); } catch {} chCardSnd(); draw(true); }; e.onkeydown = ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); e.click(); } }; });
    $("#ch-go").onclick = () => { sfx("click"); chStart(L[cur].id); toast($t("onK.k06ff5")); goHome(); };
    // 学习强度下拉：点按钮展开 / 收起，点一档换卡片数字（只有两张卡的档位，原来选第 3、4 张的改选最后一张），点别处收起
    const btn = $("#int-btn"), mn = $("#int-menu");
    const shut = () => { if (mn.hidden) return; mn.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); setTimeout(() => { if (!mn.classList.contains("open")) mn.hidden = true; }, 180); };
    btn.onclick = e => { e.stopPropagation(); if (!mn.hidden && mn.classList.contains("open")) return shut(); mn.hidden = false; void mn.offsetWidth; mn.classList.add("open"); btn.setAttribute("aria-expanded", "true"); };
    mn.onclick = e => { const b = e.target.closest("button[data-lv]"); if (!b) return; e.stopPropagation(); if (b.dataset.lv === lv) return shut();
      try { navigator.vibrate?.(8); } catch {} chCardSnd(); lv = b.dataset.lv; L = CH_PLANS[lv]; if (cur >= L.length) cur = L.length - 1; draw(true); };
    V().onclick = e => { if (!e.target.closest(".int-row")) shut(); };
    const el = $(".icd.on .wn");
    if (roll && el && !reduceMotion()) { const n = +el.dataset.n, t0 = performance.now(), f = t => { if (!el.isConnected) return; const k = Math.min(1, (t - t0) / 700); el.textContent = Math.round(n * (1 - Math.pow(1 - k, 3))).toLocaleString(); if (k < 1) requestAnimationFrame(f); }; requestAnimationFrame(f); }
  };
  draw(false);
}
// 挑战详情：天数大圆环、时间线、四格数字、学过的词掌握情况、放弃挑战
async function chDetailView(g) {
  setTop("#/", $t("chDetailView.k08fmt")); setTab("home");
  if (!(await needDict(g))) return;
  const c = chActive(); if (!c) { replaceHash(chLoad()?.fin ? "#/chal/result" : "#/"); return; }
  chTick(c);
  const D = chDef(c.id), i = Math.min(chIdx(c), D.d), r = 46, C2 = 2 * Math.PI * r, ws = chWords(c);
  const vb = new Set(vbLearnWords()), P = knownInfo().prog; let ln = 0, ms = 0;
  for (const w of ws) { const p = P.get(w); if (vb.has(w)) ln++; else if (p?.ms || p?.known) ms++; }
  const nowP = (i - 0.5) / D.d * 100, nowPos = nowP < 6 ? " l" : nowP > 94 ? " r" : "";
  const rv = ws.length - ln - ms, mins = Math.round((c.sec || 0) / 60), h = Math.floor(mins / 60);
  document.body.classList.add("ch-fix"); // 这一页固定一屏、不能上下滑（创始人 2026-12-18，设计规格 挑战详情-一屏）；离开时 route 去掉
  V().innerHTML = `<div class="ch-det v2">
    <div class="dhero"><div class="hr"><svg viewBox="0 0 104 104" aria-hidden="true"><defs><linearGradient id="ch-gd" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFE08A"/><stop offset="1" stop-color="#FFB020"/></linearGradient></defs><circle class="tr" cx="52" cy="52" r="${r}"/><circle class="pv" cx="52" cy="52" r="${r}" style="stroke-dasharray:${C2.toFixed(1)};stroke-dashoffset:${(C2 * (1 - i / D.d)).toFixed(1)}"/></svg><div class="n"><small>${$t("chDetailView.k0biig")}</small><b>${i}</b><i>${$t("chDetailView.k07idr", { d: D.d })}</i></div></div><div class="info"><b>${$t("chEntryHTML.k1i9ys", { w: D.w.toLocaleString(), d: D.d })}</b><span>${$t("chDetailView.k1vy1x", { n: D.d - i })}</span></div></div>
    <div class="card tl"><div class="hd"><div class="t">${$t("chDetailView.k12axw")}</div><div class="tll"><span><i style="background:#7CBCFF"></i>${$t("chDetailView.k0obf3")}</span><span><i style="background:#FFC531"></i>${$t("chDetailView.k0xab2")}</span><span><i style="background:#2BD18A"></i>${$t("chDetailView.k0jz3a")}</span></div></div><div class="tlb"><div class="a" style="width:calc(${(D.learn / D.d * 100).toFixed(2)}% - 5px)"></div><div class="r" style="width:calc(${((D.d - D.learn) / D.d * 100).toFixed(2)}% - 5px)"></div><div class="e"></div><div class="now${nowPos}" data-l="${$t("chDetailView.k1aoxk")}" style="left:${nowP.toFixed(2)}%"></div></div></div>
    <div class="card sg2"><div class="c"><span>${$t("chDetailView.k0bvgj")}</span><b>${new Set([...(c.act || []), ...Object.keys(c.dw || {}).filter(k => c.dw[k].length).map(Number)]).size}<small>${$t("chDetailView.k0cae2")}</small></b></div><div class="c"><span>${$t("chDetailView.k1w74m")}</span><b>${h ? `${h}<small>${$t("chDetailView.k0e8tt")}</small>` : ""}${mins % 60}<small>${$t("chDetailView.k00xio")}</small></b></div><div class="c"><span>${$t("chDetailView.k16jed")}</span><b>${ws.length.toLocaleString()}<small>${$t("chDetailView.k0d5a1")}</small></b></div><div class="c"><span>${$t("chDetailView.k07u6m")}</span><b>${D.d - i}<small>${$t("chDetailView.k0cae2")}</small></b></div></div>
    <div class="card ms"><div class="t">${$t("chDetailView.k1weco")}</div><div class="msb">${ws.length ? `<i style="flex:${ln};background:#FF9F6B"></i><i style="flex:${rv};background:#7CBCFF"></i><i style="flex:${ms};background:#2BD18A"></i>` : ""}</div><div class="msr"><span><i style="background:#FF9F6B"></i>${$t("chDetailView.k1emap")}<b>${ln.toLocaleString()}</b></span><span><i style="background:#7CBCFF"></i>${$t("chDetailView.k1cvci")}<b>${rv.toLocaleString()}</b></span><span><i style="background:#2BD18A"></i>${$t("chDetailView.k1mc8y")}<b>${ms.toLocaleString()}</b></span></div></div>
    <button class="quit" id="ch-quit">${$t("chDetailView.k1io76")}</button></div>`;
  const QS = [["1 / 3", $t("QS.k1vqg9"), $t("QS.k0mev8", { n: i }), $t("QS.k1io76")], ["2 / 3", $t("QS.k1bu2j"), $t("QS.k0wl4l"), $t("QS.k0mto1")], ["3 / 3", $t("QS.k0au4k"), $t("QS.k1smh7"), $t("QS.k0q6rw")]];
  const ask = k => chDialog({ st: QS[k][0], t: QS[k][1], p: QS[k][2], k: $t("ask.k1dnal"), q: QS[k][3], cd: k === 2 ? 5 : 0,
    onQ: () => { if (k < 2) return ask(k + 1); writeLS(chKey(), null); toast($t("onQ.k07kcg")); replaceHash("#/"); } });
  $("#ch-quit").onclick = () => ask(0);
}
// 挑战抽查：和词汇量测试一样倒计时四选一；只有每个词第一次作答算正确率，错一次稍后再出，错两次第二天再出，不放回学习中
async function chQuizView(g) {
  setTop("#/"); setTab("home");
  if (!(await needDict(g))) return;
  if (!banks[curLang]) { loading($t("testView.k1ay89")); try { await loadBank(); } catch {} if (g !== view.gen) return; }
  const c = chActive(), q = c && chBatch(c);
  if (!q || !q.q.length) { replaceHash(c && chFinCheck(c) ? "#/chal/result" : "#/"); return; }
  document.body.classList.add("studying");
  V().innerHTML = "";
  const m = document.createElement("div"); m.className = "ch-qm";
  m.innerHTML = `<div class="qd"><div class="qi"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/></svg></div><b>${$t("chQuizView.k07o4r")}</b><button class="big" id="chq-go">${$t("chQuizView.k09jqa")}</button></div>`;
  V().appendChild(m);
  $("#chq-go").onclick = () => { sfx("click"); m.classList.add("off"); setTimeout(() => { m.remove(); chShowItem(); }, 250); };
}
function chShowItem() {
  if (view.name !== "chalq") return;
  const c = chActive(), q = c && chBatch(c), bank = bankNow();
  if (!q || !bank) return replaceHash("#/");
  let w, it, o;
  for (;;) {
    w = q.q[0];
    if (!w) { sfx("done"); return replaceHash(chFinCheck(c) ? "#/chal/result" : "#/"); }
    it = bank.by?.get(w); o = it && V21.options(bank, it, Math.random, "sense");
    if (o) break;
    q.q.shift(); q.tot = Math.max(q.done, q.tot - 1); c.cl = c.cl.filter(x => x !== w); chSave(c); // 出不了题的词不抽
  }
  V().innerHTML = `<div class="meta-row"><span class="tag">${$t("chShowItem.k1751l")}</span><span class="muted">${Math.min(q.done + 1, q.tot)} / ${q.tot}</span></div><div class="progress"><div style="width:${(q.done / Math.max(1, q.tot) * 100).toFixed(1)}%"></div></div>
    <div class="card test-card"><div class="test-word">${esc(it.w)}</div><svg class="t-timer" viewBox="0 0 36 36" aria-hidden="true"><circle class="tt-rip" cx="18" cy="18" r="15"/><circle class="tt-bg" cx="18" cy="18" r="15"/><circle class="tt-fg" cx="18" cy="18" r="15" pathLength="100"/></svg>${it.sent ? `<div class="test-sent">${sentHTML(it.sent, it.w)}</div>` : ""}
      <div class="opts">${o.opts.map((x, k) => `<button class="opt" data-i="${k}"><span>${esc(x)}</span></button>`).join("")}</div>
      <div class="rate2"><button data-o="2" class="ghost">${$t("showTestItem.k11xa5")}</button><button data-o="3" class="ghost">${$t("showTestItem.k046iw")}</button></div></div>`;
  const card = $(".test-card"), fg = $(".tt-fg", card), tm = { left: TEST_LIMIT * 1000, last: performance.now(), raf: 0 };
  fg.style.stroke = ttColAt(0);
  const tick = () => {
    if (card.dataset.done || !card.isConnected) return;
    const now = performance.now(), d = now - tm.last; tm.last = now; if (!document.hidden && d < 250) tm.left -= d;
    const f = 1 - Math.max(0, tm.left) / (TEST_LIMIT * 1000); fg.style.strokeDashoffset = String(100 * (1 - f)); fg.style.stroke = ttColAt(f);
    if (tm.left <= 0) return answer(3, null, null, true);
    tm.raf = requestAnimationFrame(tick);
  };
  const answer = (a, b, ev, timeout = false) => {
    if (card.dataset.done) return; card.dataset.done = 1; cancelAnimationFrame(tm.raf); card.classList.toggle("t-out", timeout);
    const c2 = chActive(), q2 = c2 && chBatch(c2); if (!q2 || q2.q[0] !== w) return replaceHash("#/");
    const ok = a === 0;
    if (!(w in (c2.ck ||= {}))) c2.ck[w] = ok ? 1 : 0; // 只有第一次作答算正确率
    q2.q.shift();
    if (ok) q2.done++;
    else { const t = (q2.t[w] = (q2.t[w] || 0) + 1); if (t >= 2) { (c2.redo ||= []).includes(w) || c2.redo.push(w); q2.done++; } else q2.q.splice(Math.min(3, q2.q.length), 0, w); }
    chSave(c2);
    $$("button", card).forEach(x => { x.disabled = true; if (x.dataset.i != null && o.opts[+x.dataset.i] === o.right) x.classList.add("right"); });
    if (a <= 1) { optFeedback(card, b, ok, ev); sfx(ok ? "correct" : "wrong"); }
    else { $$(".opt", card).forEach(x => { if (!x.classList.contains("right")) x.classList.add("dim2"); }); $(".opt.right", card)?.classList.add("hint"); }
    let went = false;
    const adv = () => { if (went) return; went = true; document.removeEventListener("pointerdown", tapGo, true); if (view.name === "chalq") { chShowItem(); guardTaps(); } };
    const tapGo = e => { if (e.target.closest?.("#menu-btn, #back, .menu")) return; e.preventDefault(); e.stopPropagation(); adv(); };
    setTimeout(() => { if (!went) document.addEventListener("pointerdown", tapGo, true); }, 0);
    setTimeout(adv, ok ? 800 : 1500);
  };
  card.onclick = ev => { const b = ev.target.closest("button[data-i],button[data-o]"); if (!b) return; answer(b.dataset.o ? +b.dataset.o : o.opts[+b.dataset.i] === o.right ? 0 : 1, b, ev); };
  tm.raf = requestAnimationFrame(tick);
}
// 结果在挑战最后一天出（七日计划第 7 天、千词挑战第 30 天抽查做完时；百日誓师第 100 天、一年万词第 365 天打开就出，前一天学完留一天，创始人定）
// 结果页：四档（天才 / 太棒了 / 你，过关 / 再接再厉），时间照试玩页
const CH_TIER = [[90, "ex", $t("CH_TIER.k0zrff"), "#FFF1C8", "linear-gradient(135deg,#FFD866,#FFA41B)", "#E08A00"], [80, "gd", $t("CH_TIER.k1cikr"), "#DCEEFF", "linear-gradient(135deg,#7CBCFF,#1E90FF)", "#1E78E0"], [60, "ps", $t("CH_TIER.k1qyqr"), "#D8F7E8", "linear-gradient(135deg,#6BE3A8,#1FB574)", "#16A066"], [0, "lo", $t("CH_TIER.k0r8xw"), "#EAF4FF", "linear-gradient(135deg,#9CC9FF,#5A9BEA)", "#1E78E0"]];
const CH_STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/></svg>', CH_SPROUT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 21v-7.2C6.5 13.6 4 11 4 6.5c4.2 0 6.6 2 7.2 5.1C12 8 14.6 5.5 20 5.5c0 5-3 8-7.6 8.3V21z"/></svg>';
function chResultView() {
  setTop(null); setTab("home");
  const c = chLoad(); if (!c?.fin) { replaceHash("#/"); return; }
  if (!c.rs) { c.rs = 1; chSave(c); }
  document.body.classList.add("studying");
  const D = chDef(c.id), p = c.fin.pct, T = CH_TIER.find(x => p >= x[0]), low = T[1] === "lo", N = c.fin.n;
  const poem = `<div class="poem">${D.poem.map(x => `<span>${esc(x)}</span>`).join("")}</div>`, tail = `<div class="l4">${$t("tail.k10nco")}</div><div class="rb"><button class="big" id="chr-again">${$t("tail.k01hr2")}</button><button class="ghost" id="chr-back">${$t("tail.k0omyt")}</button></div>`;
  V().innerHTML = `<div class="ch-rs ${low ? "low" : "hi"}" style="--c1:${T[3]};--bc:${T[4]};--pc:${T[5]}"><div class="badge">${low ? CH_SPROUT : CH_STAR}</div><div class="rt">${T[2]}</div>` +
    (low ? `<div class="l2">${$t("chResultView.k05yfp")} <b>${p}%</b></div>${poem}<div class="big2"><span class="p">${$t("chResultView.k0pav6")} <span class="em d" data-n="${D.d}">0</span> ${$t("chResultView.k0fl6v")}</span><span class="em w" data-n="${N}">0</span><span class="p">${$t("chResultView.k0co8t")}</span></div>${tail}`
      : `<div class="pct"><span data-n="${p}">0</span><small>%</small></div><div class="l2">${$t("chResultView.k05yfp")}</div>${poem}<div class="ph2">${$t("chResultView.k0pav6")} <span class="em d2">${D.d}</span> ${$t("chResultView.k0fl6v")} <span class="em d2">${N.toLocaleString()}</span> ${$t("chResultView.k0co8t")}</div>${tail}`) + `</div>`;
  const rs = $(".ch-rs"), red = reduceMotion(); requestAnimationFrame(() => rs.classList.add("go"));
  rs.querySelectorAll("[data-n]").forEach(e => { const n = +e.dataset.n, d = e.classList.contains("d"), dl = low ? (d ? 2150 : 2400) : 619, dur = low ? (d ? 700 : 1100) : 1125; if (red) { e.textContent = n.toLocaleString(); return; }
    setTimeout(() => { const t0 = performance.now(); const f = t => { const k = Math.min(1, (t - t0) / dur); e.textContent = Math.round(n * (1 - Math.pow(1 - k, 3))).toLocaleString(); if (k < 1) requestAnimationFrame(f); }; requestAnimationFrame(f); }, dl); });
  setTimeout(() => { if (!rs.isConnected) return; sfx("done"); try { navigator.vibrate?.(low ? [12] : [12, 60, 18]); } catch {} }, low ? 3500 : 1013);
  if (!low && !red) setTimeout(() => { if (!rs.isConnected) return; const CF = ["#FFC531", "#2BD18A", "#7CBCFF", "#FF7AA8", "#1E90FF", "#FFB020"], ox = rs.clientWidth / 2;
    for (let k = 0; k < 46; k++) { const e = document.createElement("i"); e.className = "cf"; e.style.background = CF[k % 6]; e.style.left = ox + "px"; e.style.top = "200px"; rs.appendChild(e);
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.5, dd = 120 + Math.random() * 170, dx = Math.cos(a) * dd, dy = Math.sin(a) * dd;
      const an = e.animate?.([{ transform: "translate(0,0) rotate(0) scale(.5)", opacity: 1 }, { transform: `translate(${dx}px,${dy}px) rotate(${300 + Math.random() * 300}deg) scale(1)`, opacity: 1, offset: 0.45 }, { transform: `translate(${dx * 1.1}px,${dy + 260}px) rotate(720deg) scale(.9)`, opacity: 0 }], { duration: 2200 + Math.random() * 600, easing: "cubic-bezier(.2,.7,.4,1)", fill: "forwards" });
      if (an) an.onfinish = () => e.remove(); else e.remove(); } }, 1013);
  $("#chr-again").onclick = () => { sfx("click"); chStart(c.id); toast($t("onclick.k06ff5")); replaceHash("#/"); };
  $("#chr-back").onclick = () => { sfx("click"); writeLS(chKey(), null); replaceHash("#/"); };
}
// 已学生词（创始人 2026-12-18）：开始用 App 起学过的生词都算（学词库、学习中学过的，加上单词go 做错的），不减
function learnedCount() {
  const set = new Set();
  for (const [w, p] of knownInfo().prog) if (p.first && !p.known) set.add(w);
  const G = go && go.owner === ownerKey() && go.lang === curLang ? go : readLS(goKey());
  for (const r of [...(G?.alog0 || []), ...(G?.alog || [])]) if (r[1] !== 0) set.add(r[0]); // alog0 = 「从头测」时留底的作答
  return set.size;
}
// ---------- 主页随身听（#155，创始人 2026-12-19 定；规格 设计规格/主页随身听/规格.md，照试玩页）----------
// 主页右上角 ☰ 换成耳机（播放中变三条跳动的音柱），跟着主页一起滚走；其他页面仍是 ☰。点开底部弹层：今天到期复习的词在前、学习中的词在后，
// 每个词 读单词 → 停 350ms → 例句（每句 1～3 遍，遍间停 300ms）→ 中文译文（只英语时不读）→ 停 900ms → 下一个。关弹层不停。
const WK_HP = `<span class="wk-hpw"><svg class="wk-hp" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><path d="M4 15a2 2 0 0 1 2-2h1v7H6a2 2 0 0 1-2-2z"/><path d="M20 15a2 2 0 0 0-2-2h-1v7h1a2 2 0 0 0 2-2z"/></svg></span><span class="wk-mp" aria-hidden="true"><span class="wk-mb" role="button" data-a="prev" aria-label="${$t("WK_HP.k13k7k")}"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg></span><span class="wk-mb" role="button" data-a="pause" aria-label="${$t("WK_HP.k072ka")}"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg></span><span class="wk-mb" role="button" data-a="next" aria-label="${$t("WK_HP.k0keuq")}"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg></span></span>`; // 播放中（弹层关着）右上角展开成播放条 ⏮ ⏸ ⏭（第二版，他 12-19 21:15 定；原来的音柱不用了）
const wk = { opt: { lang: "enzh", acc: "auto", rep: 1, rate: 1, end: "stop" }, list: [], idx: 0, playing: false, run: 0, L: null, rel: null, menu: null, optOpen: false, long: false }; // optOpen：播放设置展开着（只在这次打开 App 期间记住）
function wkSync() { // 每次换页：主页显示耳机（播放中音柱），其他页面换回 ☰；离开主页时停下、关掉弹层
  const b = $("#menu-btn"); if (!b) return;
  if (!wk.menu) wk.menu = [b.innerHTML, b.getAttribute("aria-label")];
  const home = document.body.dataset.page === "home";
  if (!home) { if (wk.playing) wkPlay(false); wk.rel = null; wk.L?.close(); } // 换页时关弹层不再后退（这一步就是换页本身）
  if (home !== b.classList.contains("wk-btn")) { b.innerHTML = home ? WK_HP : wk.menu[0]; b.classList.toggle("wk-btn", home); }
  b.classList.toggle("on", home && wk.playing);
  const mp = home && wk.playing && !wk.L; b.classList.toggle("mp", mp); $(".wk-mp", b)?.setAttribute("aria-hidden", String(!mp));
  b.setAttribute("aria-label", !home ? wk.menu[1] : wk.playing ? $t("wkSync.k0mgz0") : $t("wkSync.k0m5ed"));
}
function wkWords() {
  const rv = dueWords(), seen = new Set(rv), ln = (vbOn() ? vbLearnWords() : []).filter(w => !seen.has(w));
  return [...rv.map(w => ({ w, k: "rv" })), ...ln.map(w => ({ w, k: "ln" }))];
}
function wkItem(x) {
  const e = entry(x.w) || {}, st = studySents(x.w)[0] || validSentences(x.w)[0], tr = st ? st.zh || zh.mem.get(st.en) || "" : "";
  const ph = e.ph && curLang !== "ja" ? (curLang === "ko" ? `[${e.ph}]` : `/${e.ph}/`) : "";
  return { ...x, head: headOf(x.w), ph, mean: searchMean(x.w), en: st?.en || "", tr };
}
const wkWait = ms => new Promise(r => setTimeout(r, ms));
// 预生成真人音（Google Chirp 3 HD，只有 Demo 库有；他 12-19 21:30 定：美音 Aoede、英音 Puck，口音默认跟词频，英国词频读英音，美国/平均读美音）
// 地址 = <SUPABASE_URL>/storage/v1/object/public/tts/<音色>/<h 前两位>/<h>.mp3，h = SHA-1(句子 NFC + 去首尾空格)。没生成的（400/404）记下，这次打开 App 期间改用手机自带语音
const WK_VOICE = { us: "en-US-Chirp3-HD-Aoede", uk: "en-GB-Chirp3-HD-Puck" };
const wkAcc = () => wk.opt.acc === "us" || wk.opt.acc === "uk" ? wk.opt.acc : freqNow() === "uk" ? "uk" : "us";
const wkMiss = new Set();
async function wkUrl(text) { // 返回 [地址, 记缺用的键]；不是英语、没有云端地址时返回空
  if (curLang !== "en" || !text || !sbUrl() || !crypto?.subtle) return [];
  const t = text.normalize("NFC").trim(), v = WK_VOICE[wkAcc()], k = v + "|" + t; if (wkMiss.has(k)) return [];
  const b = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(t))), h = [...b].map(x => x.toString(16).padStart(2, "0")).join("");
  return [`${sbUrl().replace(/\/+$/, "")}/storage/v1/object/public/tts/${v}/${h.slice(0, 2)}/${h}.mp3`, k];
}
let wkAu = null; // 同一个 audio 元素反复用（手机上第一次播放要在点按里开始，之后换地址照样能播）
function wkStop() { try { speechSynthesis.cancel(); } catch {} if (wkAu) { wkAu.onended = wkAu.onerror = null; try { wkAu.pause(); } catch {} wkAu._fin?.(); } }
async function wkSay(text, lang) { // 先放预生成的真人音；没有就用浏览器朗读
  const my = wk.run, [url, key] = lang.startsWith("zh") || document.hidden ? [] : await wkUrl(text).catch(() => []);
  if (my !== wk.run) return;
  if (url) {
    const ok = await new Promise(res => {
      const a = wkAu ||= new Audio(); a.preload = "auto";
      let done = false; const fin = v => { if (!done) { done = true; a._fin = null; clearTimeout(tm); res(v); } };
      a._fin = () => fin(true);
      a.onended = () => fin(true); a.onerror = () => { wkMiss.add(key); fin(false); };
      const tm = setTimeout(() => { if (a.paused || !a.currentTime) { wkMiss.add(key); try { a.pause(); } catch {} fin(false); } }, 6000); // 6 秒还没开始：当作没有
      a.src = url; a.playbackRate = wk.opt.rate; a.preservesPitch = true;
      a.play().catch(err => { if (err?.name !== "AbortError") wkMiss.add(key); fin(false); });
    });
    if (ok || my !== wk.run) return;
  }
  return wkTts(text, lang);
}
function wkTts(text, lang) { // 浏览器朗读；读完（或出错、或有的浏览器不报读完）再往下
  return new Promise(res => {
    const est = Math.max(700, text.length * (lang.startsWith("zh") ? 230 : 75) / wk.opt.rate);
    if (!text || document.hidden || !("speechSynthesis" in window)) return setTimeout(res, text ? est : 0);
    const u = new SpeechSynthesisUtterance(text); u.lang = lang; u.rate = wk.opt.rate;
    const vs = speechSynthesis.getVoices(), pre = lang.slice(0, 2), v = vs.find(v => v.lang?.replace("_", "-") === lang && v.localService) || vs.find(v => v.lang?.startsWith(pre)); if (v) u.voice = v;
    let done = false; const fin = () => { if (!done) { done = true; res(); } };
    u.onend = fin; u.onerror = fin; setTimeout(fin, est + 2500);
    speechSynthesis.speak(u);
  });
}
function wkHl(el) { const m = wk.L?.el; if (!m) return; $$(".say", m).forEach(x => x.classList.remove("say")); if (el) el.classList.add("say"); }
function wkPaint(anim) {
  const m = wk.L?.el; if (!m || !wk.list.length) return;
  const x = wkItem(wk.list[wk.idx]), n = wk.list.length;
  $("#wk-w", m).textContent = x.head; $("#wk-ph", m).textContent = [x.ph, x.mean].filter(Boolean).join(" · ");
  $("#wk-en", m).innerHTML = x.en ? listSentHTML(x.en, x.w) : ""; $("#wk-zh", m).textContent = x.tr; $("#wk-zh", m).classList.toggle("dim", wk.opt.lang === "en");
  const tg = $("#wk-tag", m); tg.textContent = x.k === "rv" ? $t("wkPaint.k1ibdn") : $t("wkPaint.k1emap"); tg.classList.toggle("lrn", x.k === "ln");
  $("#wk-pos", m).textContent = `${wk.idx + 1} / ${n}`; $("#wk-prog", m).style.width = (wk.idx + 1) / n * 100 + "%";
  wkHl(null);
  const now = $(".wk-now", m); if (anim) { now.classList.remove("nx"); void now.offsetWidth; now.classList.add("nx"); now.onanimationend = () => now.classList.remove("nx"); } // 放完去掉：入场动画停在不透明会盖掉「只英语」时译文变淡
}
async function wkLoop(my) {
  const lang = SPEECH_LANG[curLang] || "en-US";
  while (wk.playing && my === wk.run) {
    const x = wkItem(wk.list[wk.idx]), m = wk.L?.el, el = s => m && $(s, m);
    wkHl(el("#wk-w")); await wkSay(curLang === "ja" && entry(x.w)?.ph || x.head, lang); if (my !== wk.run) return; await wkWait(350); if (my !== wk.run) return;
    if (x.en) for (let r = 0; r < wk.opt.rep; r++) { wkHl(el("#wk-en")); await wkSay(x.en, lang); if (my !== wk.run) return; await wkWait(300); if (my !== wk.run) return; }
    if (wk.opt.lang === "enzh" && x.tr) { wkHl(el("#wk-zh")); await wkSay(x.tr, "zh-CN"); if (my !== wk.run) return; }
    wkHl(null); await wkWait(900); if (my !== wk.run) return;
    if (wk.idx === wk.list.length - 1 && wk.opt.end === "stop") { wkPlay(false); wk.idx = 0; wkPaint(true); return; }
    wk.idx = (wk.idx + 1) % wk.list.length; wkPaint(true);
  }
}
function wkPlay(on) {
  if (on && !wk.list.length) return;
  wk.playing = on; wk.run++; wkStop();
  const p = wk.L && $("#wk-play", wk.L.el); if (p) { p.classList.toggle("on", on); p.setAttribute("aria-label", on ? $t("wkPlay.k072ka") : $t("wkPlay.k1w0he")); }
  wkSync();
  if (on) wkLoop(wk.run); else wkHl(null);
}
function wkJump(d, sw) { if (!wk.list.length) return; wk.idx = (wk.idx + d + wk.list.length) % wk.list.length; wkPaint(!sw); buzz(6); if (wk.playing) { wk.run++; wkStop(); wkLoop(wk.run); } }
document.addEventListener("visibilitychange", () => { if (document.hidden && wk.playing) wkPlay(false); }); // 后台不出声（bgQuiet）：切到后台就停下
// 播放设置默认收起：点「播放设置」一行展开 / 收起，260ms 高度动画，箭头转 180°；轻震 6ms，不出声
function wkOptBind(m) {
  const ot = $("#wk-ot", m), ob = $("#wk-ob", m), inn = ob && $(".wk-oin", ob); if (!ot || !ob) return;
  ot.onclick = () => {
    const open = wk.optOpen = !wk.optOpen; buzz(6); ot.setAttribute("aria-expanded", String(open));
    clearTimeout(ob._t);
    if (reduceMotion()) { ob.hidden = !open; ob.style.height = ""; return; }
    if (open) { ob.hidden = false; const h = inn.offsetHeight; ob.style.height = "0px"; void ob.offsetHeight; ob.style.height = h + "px"; }
    else { ob.style.height = ob.offsetHeight + "px"; void ob.offsetHeight; ob.style.height = "0px"; }
    ob._t = setTimeout(() => { ob.style.height = ""; if (!wk.optOpen) ob.hidden = true; }, 280);
  };
}
// 当前词卡片左右滑换词（左滑下一个、右滑上一个）：手感同学习卡片 B（横向 >8px 且 >1.3 倍纵向才跟手；拖过卡宽 25%，或拖过 30px 且松手前约 100ms 速度 ≥0.5 px/ms 就换，否则弹回）
// 换词：旧卡复制一份飞出（flyCard），原卡换成新词浮上（wg-float）；轻震 6ms，不出声；播放中从新词开头接着播
function wkSwipe(m) {
  const c = $(".wk-now", m); if (!c || c.classList.contains("wk-none")) return;
  let t = null, eat = 0;
  const back = () => { c.style.transition = "transform 320ms cubic-bezier(.3,1.5,.5,1)"; c.style.transform = ""; };
  c.addEventListener("touchstart", e => { if (e.touches.length !== 1) { t = null; return; } const p = e.touches[0]; t = { x: p.clientX, y: p.clientY, h: false, dx: 0, pts: [[e.timeStamp, p.clientX]] }; }, { passive: true });
  c.addEventListener("touchmove", e => {
    if (!t) return; const p = e.touches[0], dx = p.clientX - t.x, dy = p.clientY - t.y;
    t.pts.push([e.timeStamp, p.clientX]); while (t.pts.length > 2 && e.timeStamp - t.pts[0][0] > 100) t.pts.shift();
    if (!t.h) { if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.3) t.h = true; else if (Math.abs(dy) > 10) { t = null; return; } else return; }
    e.preventDefault(); e.stopPropagation(); t.dx = dx; c.style.transition = "none"; c.style.transform = `translateX(${dx}px) rotate(${dx * 0.03}deg)`;
  }, { passive: false });
  c.addEventListener("touchend", e => {
    if (!t) return; const s = t; t = null; if (!s.h) return; e.stopPropagation(); eat = performance.now() + 60;
    const W = c.offsetWidth, p0 = s.pts[0], p1 = s.pts[s.pts.length - 1], v = (p1[1] - p0[1]) / Math.max(1, p1[0] - p0[0]), dx = s.dx;
    const far = wk.list.length > 1 && (Math.abs(dx) >= W * 0.25 || (Math.abs(dx) >= 30 && Math.abs(v) >= 0.5 && Math.sign(v) === Math.sign(dx)));
    if (!far) return back();
    const d = dx < 0 ? 1 : -1, dur = Math.round(Math.max(170, Math.min(300, (W * 1.15 - Math.abs(dx)) / Math.max(Math.abs(v), 1))));
    if (!reduceMotion()) { c.style.transition = "none"; c.style.transform = ""; flyCard(c, d, dx, dur, 55); } else c.style.transform = "";
    wkJump(d, true);
    if (!reduceMotion()) { c.classList.remove("nx", "wk-float"); void c.offsetWidth; c.classList.add("wk-float"); setTimeout(() => c.classList.remove("wk-float"), 520); }
  });
  c.addEventListener("touchcancel", () => { if (t?.h) back(); t = null; }, { passive: true });
  c.addEventListener("click", e => { if (performance.now() < eat) { e.stopPropagation(); e.preventDefault(); } }, true);
}
function openWalk() {
  if (wk.L) return;
  if (!wk.playing) { wk.list = wkWords(); wk.idx = Math.min(wk.idx, Math.max(0, wk.list.length - 1)); }
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => wkPaint(false)).catch(() => {});
  const n = wk.list.length, O = wk.opt, seg = (k, opts) => `<div class="seg wk-seg" data-o="${k}">${opts.map(([v, t]) => `<button data-v="${v}"${String(O[k]) === String(v) ? ` class="on"` : ""}>${t}</button>`).join("")}</div>`;
  const html = `<div class="wk-hd">${$t("html.k0ag1v")}<span class="wk-scope">${$t("html.k1mobz", { n })}</span></div>\n    ${n ? `<div class="wk-now"><div class="wk-meta"><span class="wk-tag" id="wk-tag"></span><span class="wk-pos" id="wk-pos"></span></div><div class="wk-w" id="wk-w"></div><div class="wk-ph" id="wk-ph"></div><div class="wk-en" id="wk-en"></div><div class="wk-zh" id="wk-zh"></div><div class="wk-bar"><i id="wk-prog"></i></div></div>`
      : `<div class="wk-now wk-none">${$t("html.k176i6")}</div>`}\n    <div class="wk-ctl"><button class="wk-c" id="wk-prev" aria-label="${$t("html.k1i8rj")}"${n ? "" : " disabled"}><svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg></button>\n    <button class="wk-c wk-play${wk.playing ? " on" : ""}" id="wk-play" aria-label="${wk.playing ? $t("html.k072ka") : $t("html.k1w0he")}"${n ? "" : " disabled"}><svg class="i-play" viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><svg class="i-pause" viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg></button>\n    <button class="wk-c" id="wk-next" aria-label="${$t("html.k145q7")}"${n ? "" : " disabled"}><svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg></button></div>\n    <div class="wk-opts"><button class="wk-ot" id="wk-ot" type="button" aria-expanded="${wk.optOpen}" aria-controls="wk-ob">${$t("html.k1s7ts")}<svg class="wk-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button><div class="wk-ob" id="wk-ob"${wk.optOpen ? "" : " hidden"}><div class="wk-oin">\n    <div class="wk-row"><span>${$t("html.k0zjn8")}</span>${seg("lang", [["enzh", $t("html.k14p8l")], ["en", $t("html.k1da0h")]])}</div>\n    <div class="wk-row"><span>${$t("html.k1j4z2")}</span>${seg("rep", [[1, $t("html.k0pvcn")], [2, $t("html.k1188o")], [3, $t("html.k1opzn")]])}</div>\n    <div class="wk-row"><span>${$t("html.k0r3x2")}</span>${seg("rate", [[0.8, $t("html.k1s9pd")], [1, $t("html.k0tt5v")], [1.2, $t("html.k0ulh7")]])}</div>\n    <div class="wk-row"><span>${$t("html.k1962l")}</span>${seg("end", [["stop", $t("html.k1pnni")], ["loop", $t("html.k1yfff")]])}</div>${curLang === "en" ? `<div class="wk-row"><span>${$t("html.k0h3qc")}</span>${seg("acc", [["auto", $t("html.k1dk8t")], ["us", $t("html.k0vccv")], ["uk", $t("html.k19ws3")]])}</div>` : ""}</div></div></div>`;
  const L = openUISheet({ content: html, cls: "wk-sheet", label: $t("L.k0m5ed"), history: false, onClose: () => { wk.L = null; sfx("wkClose"); const r = wk.rel; wk.rel = null; r?.(); wkSync(); } });
  if (!L) return;
  wk.L = L; wk.rel = trackSheet(() => { wk.rel = null; L.close(); });
  sfx("wkOpen"); buzz(8); wkPaint(false); wkSync();
  const m = L.el;
  wkSwipe(m); wkOptBind(m);
  $("#wk-play", m).onclick = () => { buzz(8); wkPlay(!wk.playing); };
  $("#wk-prev", m).onclick = () => wkJump(-1);
  $("#wk-next", m).onclick = () => wkJump(1);
  $$(".wk-seg", m).forEach(sg => sg.onclick = e => {
    const b = e.target.closest("button"); if (!b) return; $$("button", sg).forEach(x => x.classList.toggle("on", x === b));
    const k = sg.dataset.o, v = b.dataset.v; O[k] = k === "rep" || k === "rate" ? +v : v; buzz(6);
    if (k === "lang") $("#wk-zh", m)?.classList.toggle("dim", v === "en");
    if (wk.playing && (k === "rate" || k === "lang" || k === "acc")) { wk.run++; wkStop(); wkLoop(wk.run); } // 播放中改语速或内容：从当前词重新读
  });
}
async function homeView(g) {
  setTop(null); setTab("home");
  if (!(await needDict(g))) return;
  if (dict.missing) {
    V().innerHTML = `<div class="card hero center">${langBtn()}${mascot()}<h2>${$t("homeView.k0yt5v")}</h2></div>`;
    bindLangBtn(); return;
  }
  if (needOnboard()) { replaceHash("#/hello"); return; } // 第一次进入这门语言：先欢迎和几个问题（#104）
  if (onb.a) { onb.a = null; onb.step = 0; } // 欢迎页选了已经设置过的语言：直接到它的主页
  if (!conf().r7) setConf({ round: 7, r7: 1 }); // #153：这次更新所有人的「每轮」统一先改成 7 一次（原来的数字从没管过「开始学习」）
  if (!testReady()) {
    V().innerHTML = `<div class="card hero center">${langBtn()}${mascot()}<h2>${$t("homeView.k1caht")}</h2>\n      <button id="go-test" class="big">${$t("homeView.k00hgp")}</button><button id="no-test" class="ghost">${$t("homeView.k0gce9")}</button></div>`;
    $("#go-test").onclick = () => { location.hash = "#/test"; };
    $("#no-test").onclick = () => { sfx("click"); writeLS(noTestKey(), { at: Date.now() }); location.hash = "#/lex"; };
    bindLangBtn(); return;
  }
  if (goStale()) { if (!bankNow()) { try { await loadBank(); } catch {} if (g !== view.gen) return; } goRecalc(); } // 单词go：「从头测」的清零、摸完底后用新算法算词汇量，都先做完再画主页
  // 首页显示最近一次测验（标明快速 / 完整 / 旧版）；没测过显示「未测试」
  const K = knownInfo(); const t = K.last || K.t;
  const c = conf(); const none = c.book === NONE && books().length > 0, b = none ? null : bookById(c.book); const tc = todayCounts();
  if (!b && !none) {
    V().innerHTML = `<div class="card hero center">${langBtn()}${mascot()}<h2>${$t("homeView.k0yt5v")}</h2><a class="btn" href="#/lex" style="display:block;text-align:center">${$t("homeView.k0kkaz")}</a></div>`;
    bindLangBtn(); return;
  }
  const st = none ? { total: 0, left: 0, skip: 0, mastered: 0, learning: 0, removed: 0 } : bookStats(b.id);
  const newLeft = Math.max(0, dayCap(c) - tc.fresh);
  const sV = loadSess(VBK);
  const vbN = vbOn() ? vbLearnWords().length : 0;
  const canNew = newLeft > 0 && st.left > 0;
  V().innerHTML = `\n    <div class="card est-card ht2">${langBtnTop()}${planPillHTML()}<img class="est-mascot" src="icons/dog/mascot.svg" alt="">${searchBarHTML()}\n      <div class="ht-box${t?.bands?.length || t?.v === 3 ? `" role="button" tabindex="0" data-list="vocab` : ""}"><div class="ht-l"><div class="est"><span>${$t("homeView.k191z2")}</span>${t?.bands?.length || t?.v === 3 ? "<b>" : !t ? `<b class="est-none">` : "<b>"}${!t ? $t("homeView.k1gtge") : rangeOnly(t) && t.lo != null ? `${t.lo.toLocaleString()}–${t.hi.toLocaleString()}` : t.est.toLocaleString()}</b></div>\n      <div class="small ht-meta ht-lrn">${$t("homeView.k0ioe8", { p: learnedCount().toLocaleString() })}</div></div>${goRingHTML()}\n</div></div>\n    <div id="go-go" class="go-main${goStop() ? " off" : ""}" role="button" tabindex="0" aria-disabled="${goStop()}"><span class="go-set${goProbing() ? " gs-off" : ""}" id="go-set" role="button" tabindex="0" aria-disabled="${goProbing()}" aria-label="${$t("homeView.k1dof0")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg></span><span class="go-tx">${$t("homeView.k0obf3")}</span><span class="go-ic">GO</span></div>\n    <div class="card go-card vb-card">\n      <div class="stats big-stats"><span class="stat-btn due" role="button" tabindex="0" data-list="due">${$t("homeView.k0bvtx", { due: reviewingWords().length })}</span><span class="stat-btn" role="button" tabindex="0" id="vb-open" data-list="vb">${$t("homeView.k1yzy1", { vbN })}</span></div>\n      <div class="stats big-stats round-line"><span class="rd-lbl">${$t("homeView.k0gy2z")}</span><button id="round-edit" class="rd-chip" aria-label="${$t("homeView.k0mc19", { round: roundLabel(c.round) })}">${roundLabel(c.round)}${ICON_PEN}</button></div>\n      <button id="go-learn" class="big" ${sV || tc.due || vbN ? "" : "disabled"}>${$t("homeView.k0p447")}</button>\n    </div>${none ? `\n    <div class="card book-card bk-none" role="button" tabindex="0" id="bk-none"><span>${$t("homeView.k0m2bg")}</span>${ICON_DOWN}</div>` : `\n    <div class="card book-card">\n      <div class="book-head bk2">${bkCoversHTML(b)}<button class="bk-down" id="bk-change" aria-label="${$t("homeView.k0t3v0")}">${ICON_DOWN}</button><span class="grow"></span><button class="bk-learn2" id="bk-learn">${ICON_BOOK}${$t("homeView.k1tbv7")}</button></div>\n      <div class="progress"><div style="width:${st.total ? (st.mastered / st.total * 100).toFixed(1) : 0}%"></div><div class="lrn" style="width:${st.total ? (st.learning / st.total * 100).toFixed(1) : 0}%"></div></div>\n      <div class="stats"><span class="stat-btn" role="button" tabindex="0" data-list="total">${$t("homeView.k15d0j", { total: st.total })}</span><span class="stat-btn" role="button" tabindex="0" data-list="learning">${$t("homeView.k04c2m", { learning: st.learning })}</span><span class="stat-btn" role="button" tabindex="0" data-list="mastered">${$t("homeView.k0yfeo", { mastered: st.mastered })}</span><span class="stat-btn" role="button" tabindex="0" data-list="left">${$t("homeView.k0mct1", { p: st.left + st.skip })}</span>${st.removed ? `<span>${$t("homeView.k06559", { removed: st.removed })}</span>` : ""}</div>\n    </div>`}`;
  $("#go-learn").onclick = () => { location.hash = "#/learn/vb"; }; // 学习中卡：学「学习中」里的词（单词go 做错的词等）+ 到期复习
  if (none) { const el = $("#bk-none"); el.onclick = () => { location.hash = "#/lex"; }; el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.onclick(); } }; }
  else $("#bk-learn").onclick = () => { location.hash = "#/learn"; };       // 词库卡：和原来的「继续学习」一样，从词库学
  bindLangBtn(); htPress($("#lang-btn"));
  $("#go-go").onclick = e => { if (e.target.closest("#go-set")) { e.stopPropagation(); if (goProbing()) return; sfx("click"); goSetSheet(); return; } if (goStop()) return; location.hash = "#/go"; };
  $("#go-go").onkeydown = e => { if ((e.key === "Enter" || e.key === " ") && e.target.id === "go-go") { e.preventDefault(); if (!goStop()) location.hash = "#/go"; } };
  goRingBind(); bindSearchBar(); planPillBind();
  if (chHome()) return;
  { const tx = $("#go-go .go-tx"); if (tx && !pbDoneHome()) tx.textContent = $t("homeView.k03o5u"); } // 第一次摸底做完前横条叫「摸底测试」（创始人 2026-12-18 10:39）
  homeIntroCheck();
  if (!none) $("#bk-change").onclick = () => { location.hash = "#/lex"; };
  // #95：主页数字点开对应清单（底部弹层，不跳转）；「每轮 N」直接改
  const open = el => { if (el.id === "round-edit") return editRound(); openListSheet(el.dataset.list, b?.id); };
  $$(".bk2 .bk-cover", V()).forEach(el => el.onclick = () => { if (b?.mix) openBooksBox(b); else location.hash = "#/lex"; }); // 封面：单本去更换词库（同箭头，创始人 2026-12-18 定），多本弹出已选择的词库
  $$(".stat-btn, .ht-box[data-list], #round-edit", V()).forEach(el => { el.onclick = () => open(el); el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(el); } }; });
  if (K.v3 && !bankNow()) loadBank().then(() => { knownCache = null; }).catch(() => {}); // 学新词顺序要用题库（#75）
  topUp(); // 空闲时为接下来要学的词备好例句
}

// ---------- 浏览记录（#105）：返回 = 回到来的地方；弹层开着时侧滑返回只关弹层 ----------
// 每条 App 内的记录在 history.state 里记一个序号 i（第一页 0，往后每进一页 +1）；弹层打开时在同一网址再记一条 sheet 记录。
// 返回按钮：序号 > 0 就后退一步（和系统侧滑同一套记录，不会来回打转）；没有来源（直接打开的页面）才去写死的上级页面。
// 改浏览记录的操作排成一队（histQ），免得「关弹层的后退」和紧接着的跳转、开下一个弹层互相吃掉
let navIdx = 0, pendingIdx = null, histQ = Promise.resolve();
const hq = f => (histQ = histQ.then(f, f));
function stampNav() {
  const st = history.state || {};
  if (st.i == null) { const i = pendingIdx ?? (view.at != null ? navIdx + 1 : 0); history.replaceState({ ...st, i }, "", location.href); navIdx = i; }
  else navIdx = st.i;
  pendingIdx = null;
}
// 换掉当前这一页（不新增记录）：跳转、纠正网址用
function replaceHash(h) { return hq(() => { pendingIdx = navIdx; location.replace(h); }); }
// 回到主页并退掉中间的记录（#126：选完词库直接回主页，返回键不再回到学习计划页、选择词库页）：后退到第一条记录，那条不是主页就换成主页
function goHome() {
  return hq(() => new Promise(res => {
    const toHome = () => { if (!/^#?\/?$/.test(location.hash)) { pendingIdx = 0; location.replace("#/"); } res(); };
    const i = history.state?.i ?? 0;
    if (i > 0 && navIdx > 0) { const t = setTimeout(toHome, 500); addEventListener("popstate", () => { clearTimeout(t); setTimeout(toHome, 0); }, { once: true }); history.go(-i); }
    else { pendingIdx = navIdx; location.replace("#/"); res(); }
  }));
}
function goBack(fallback) { return hq(() => { if (navIdx > 0 && (history.state?.i ?? 0) > 0) history.back(); else { pendingIdx = navIdx; location.replace(fallback); } }); }
// 从弹层里跳到别的页面：用新页面换掉弹层那条记录，返回时直接回到打开弹层的页面
function sheetNav(h) { return hq(() => { pendingIdx = navIdx + 1; location.replace(h); }); }
// 弹层的浏览记录：打开时记一条；侧滑返回（回到更早的记录）就调用 close()；用界面关掉时调用返回的 release()，把这条记录退掉
function trackSheet(close) {
  let lvl = 0, live = true;
  const onPop = () => { if (live && lvl && (history.state?.sheet || 0) < lvl) { live = false; removeEventListener("popstate", onPop); close(); } };
  hq(() => { if (!live) return; const st = history.state || {}; lvl = (st.sheet || 0) + 1; history.pushState({ ...st, sheet: lvl }, "", location.href); addEventListener("popstate", onPop); });
  return () => {
    if (!live) return histQ; live = false; removeEventListener("popstate", onPop);
    return hq(() => {
      if (!lvl || (history.state?.sheet || 0) !== lvl) return;
      return new Promise(res => { const t = setTimeout(res, 400); addEventListener("popstate", () => { clearTimeout(t); res(); }, { once: true }); history.back(); });
    });
  };
}
// 底部弹层统一动效：遮罩 200ms 淡入、弹层 320ms 滑入（轻微回弹，CSS）；关闭 200ms 滑出；减少动态效果时直接显示、直接去掉
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function fadeOutMenu(m) { m.classList.add("menu-out"); m.onclick = null; if (reduceMotion()) m.remove(); else setTimeout(() => m.remove(), 260); }
// 下滑关闭：内容已在最顶上（或从把手处拉）时跟手下移，松手超过 80px 关闭，否则弹回
function swipeClose(sh, scroller, done) {
  let sy = null, dy = 0;
  sh.addEventListener("touchstart", e => { sy = !scroller || scroller.scrollTop <= 0 || !scroller.contains(e.target) ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  sh.addEventListener("touchmove", e => { if (sy == null) return; dy = e.touches[0].clientY - sy; if (dy > 0) { e.preventDefault(); sh.style.transition = "none"; sh.style.transform = `translateY(${dy}px)`; } else if (dy < -8) sy = null; }, { passive: false });
  sh.addEventListener("touchend", () => { if (sy == null) return; sy = null; sh.style.transition = "transform 200ms ease-out"; if (dy > 80) done(); else sh.style.transform = ""; }, { passive: true });
}

// ---------- 主页清单弹层（#95）：从底部拉出，向下滑或点遮罩关闭；只看，不改学习状态 ----------
const LIST_TITLE = { due: $t("LIST_TITLE.k0y3xx"), fresh: $t("LIST_TITLE.k1bhrd"), total: $t("LIST_TITLE.k0jc8l"), learning: $t("LIST_TITLE.k1emap"), mastered: $t("LIST_TITLE.k1mc8y"), left: $t("LIST_TITLE.k15y4i"), vocab: $t("LIST_TITLE.k191z2"), vb: $t("LIST_TITLE.vb") };
// 复习中（创始人 2026-12-18）：学会后按间隔复习、还没掌握的词，先到期的在前
// 主页「待复习」：只算今天要复习的词（到期时间在今天结束之前，凌晨 5 点换天，同每日新词；他 12-19 21:36 定）
function reviewingWords() {
  const K = knownInfo(), out = [], d = new Date(Date.now() - 5 * 3600000); d.setHours(0, 0, 0, 0); const end = d.getTime() + 29 * 3600000;
  for (const [w, p] of K.prog) if (p.n > 0 && !p.want && !p.known && !p.ms && !(p.iv >= 21 && p.st == null) && !(vbOn() && vocabCardOf(w)) && (p.due || 0) < end) out.push(w);
  return out.sort((a, x) => (K.prog.get(a).due || 0) - (K.prog.get(x).due || 0));
}
function homeListWords(kind, bookId) {
  if (kind === "vb") return vbLearnWords(); // 主页「学习中 N」：和待复习一样从下面拉上来的清单（创始人 2026-12-18）
  const K = knownInfo(), now = Date.now(), today = dayKey();
  if (kind === "due") return reviewingWords();
  if (kind === "due" || kind === "fresh") {
    const out = [];
    for (const [w, p] of K.prog) { if (p.want || p.known) continue; if (kind === "due" ? p.due <= now + 3600000 : dayKey(p.first) === today) out.push(w); }
    return kind === "due" ? out.sort((a, x) => (K.prog.get(a).due || 0) - (K.prog.get(x).due || 0)) : out;
  }
  const ok = { learning: s => s === "learning" || s === "due", mastered: s => s === "mastered", left: s => ["new", "new-inferred", "known", "inferred"].includes(s) }[kind];
  return bookWords(bookId).filter(w => kind === "total" || ok(wordStatus(w, bookId)));
}
// 清单一行：词头下面一行小字词频名次；释义用浓缩释义（listMean，英语，创始人 2026-12-19），没有时用最常用释义
const rankLine = w => { const r = dict.byWord.get(w)?.rank; return Number.isFinite(r) && r > 0 && r < 1e6 ? `<span class="vb-rk">${famTag(w)}${$t("rankHTML.k1fcw6", { p: r.toLocaleString("en-US") })}</span>` : ""; };
const listRowHTML = w => `<div class="vb-row lrow" data-w="${esc(w)}"><button class="eye" aria-label="${$t("listRowHTML.k0inpi")}" aria-pressed="false">${EYE}</button><span class="vb-wc"><b class="vb-w">${vbHead({ w, raw: w })}</b>${rankLine(w)}</span><span class="vb-m"><span>${esc(listMean(w)) || $t("listRowHTML.k0aj4g")}</span></span></div>`;
// 学习中清单（创始人 2026-12-19）：去掉「⋯」，点单词本身读音，左滑移出学习中（保险栓左滑，同一组做完的错词）
const vbSwRowHTML = w => listRowHTML(w).replace('class="vb-row lrow"', 'class="vb-row lrow go-sw"').replace(/<\/div>$/, `<button class="go-x" aria-label="${$t("goSummary.k0xc1d")}"><span class="go-xb">${ICON.goX}</span></button></div>`);
// 第 a～b 个词族（按 1,000 一级）在各级的折算：每级认识率 × 落在范围内的份额；没出过题的级是推算
function famBandSum(segs, a, b) {
  let k = 0, tot = 0, est = false;
  segs.forEach(([N, p, , F, n], i) => {
    const lo = i * 1000 + 1, hi = (i + 1) * 1000, ov = Math.min(b, hi) - Math.max(a, lo) + 1; if (!N || ov <= 0) return;
    const w = (F ?? N) * ov / 1000; tot += w; k += w * (p || 0); if (n === 0) est = true;
  });
  return { k, p: tot ? k / tot : 0, est, tot };
}
function famBandRows(segs) {
  const rows = FAM_BOOKS.map(bk => { const { a, b, n, i } = bk.fam, per = (b - a + 1) * 1000 / n, lo = (a - 1) * 1000 + i * per + 1;
    return { id: bk.id, name: bk.name, range: bk.range, ...famBandSum(segs, lo, lo + per - 1) }; });
  const top = FAM_STAGES[FAM_STAGES.length - 1][2] * 1000, rest = famBandSum(segs, top + 1, segs.length * 1000);
  if (rest.tot) rows.push({ name: $t("famBandRows.k1ea1z", { p: top.toLocaleString() }), range: $t("famBandRows.k0jx27", { p: (top + 1).toLocaleString() }), ...rest });
  return rows.filter(r => r.tot);
}
// 按测验结果推荐词库（#135，英语）：最近一次进阶测试（没有就用基础），按 13 册顺序第一个估计认识率 < 60% 的册；都 ≥60% 推超高手阶段 2
const REC_P = 0.6;
function famRec() {
  if (curLang !== "en") return null;
  const ts = v3Tests("en"), t = ts.find(r => r.kind === "adv") || ts.find(r => r.kind === "basic"); if (!t?.segs) return null;
  const rows = famBandRows(t.segs).filter(r => r.id);
  const r = rows.find(x => x.p < REC_P) || rows[rows.length - 1]; if (!r) return null;
  return { ...r, unknown: Math.round(r.tot * (1 - r.p) / 10) * 10, cur: conf().book === r.id };
}
// 换成这一册并直接开始学习；今日新词已到上限（又没有没学完的这一轮）就回主页
function startBook(id, nav = h => { location.hash = h; }) {
  if (conf().book !== id) { setConf({ book: id }); toast($t("startBook.k1lbuw")); topUp(); }
  const c = conf(), canNew = Math.max(0, dayCap(c) - todayCounts().fresh) > 0 && bookStats(id).left > 0;
  if (loadSess(id) || canNew) nav("#/learn"); else { toast($t("startBook.k0nfb8")); goHome(); }
}
function openRecBox() {
  const r = famRec(); if (!r) { location.hash = "#/go"; return; }
  const m = document.createElement("div"); m.className = "menu";
  m.innerHTML = `<div class="box rec-box"><div class="muted">${$t("openRecBox.k0wa64")}</div><h3>${r.cur ? $t("openRecBox.k0yawu") : $t("openRecBox.k024r9", { name: esc(r.name) })}</h3>\n    <div class="muted">${$t("openRecBox.k1lpgu", { range: esc(r.range), p: Math.round(r.p * 100) })}</div><div class="rec-n">${$t("openRecBox.k199e8", { p: r.unknown.toLocaleString() })}</div>\n    ${r.cur ? `<button class="ghost" data-v="0">${$t("openRecBox.k0g0fa")}</button>` : `<button data-v="1">${$t("openRecBox.k1pn74")}</button><button class="ghost" data-v="0">${$t("openRecBox.k1589w")}</button>`}</div>`;
  let rel = null, shut = false;
  const done = (v, popped) => { if (shut) return; shut = true; fadeOutMenu(m); (popped || !rel ? Promise.resolve() : rel()).then(() => { if (v) { setConf({ book: r.id }); toast($t("done.k1lbuw")); topUp(); goHome(); } }); };
  m.onclick = e => { const b = e.target.closest("button[data-v]"); if (b) done(b.dataset.v === "1"); else if (e.target === m) done(false); };
  document.body.appendChild(m);
  rel = trackSheet(() => done(false, true)); swipeClose($(".box", m), null, () => done(false));
}
document.addEventListener("click", ev => { const a = ev.target.closest?.(".ls-lv .lv-more"); if (!a) return; ev.stopPropagation(); openLevels(+a.closest(".ls-lv").dataset.v); }, true);
document.addEventListener("click", ev => { const a = ev.target.closest?.(".ans-link"); if (!a) return; ev.stopPropagation(); sheetNav(`#/test/done/${encodeURIComponent(a.dataset.t)}`); }, true);
document.addEventListener("click", ev => { const g = ev.target.closest?.(".b-go"); if (!g) return; ev.stopPropagation(); startBook(g.dataset.book, h => sheetNav(h)); }, true);
// 词汇量：按词频分段，每段一行（名次段、估计认识率、约多少个），不展开单词（创始人：展开没用）
function vocabBandsHTML() {
  const K = knownInfo(); const t = K.last || K.t; const pct = p => Math.round((p || 0) * 100);
  if (t && lowQ(t)) return `<div class="empty muted">${$t("vocabBandsHTML.k0snsd")}</div>`; // 可信度低只给范围，不列分段（R100-5）
  const famT = t?.v === 3 && curLang === "en"; // 英语：按「词频背单词」的分册分组（#132），名称和范围用 FAM_BOOKS
  const rows = famT ? famBandRows(t.segs).map(r => `<div class="band-row band-fam"><span class="b-rng"><b>${esc(r.name)}</b><small class="muted">${esc(r.range)}</small></span><span class="b-p">${pct(r.p)}%${r.est ? ` <span class="muted">${$t("rows.k0p6bb")}</span>` : ""}</span><span class="b-n muted">${$t("rows.k14965", { p: Math.round(r.k).toLocaleString() })}</span>${r.id ? `<button class="ghost small b-go" data-book="${r.id}">${conf().book === r.id ? $t("rows.k1emap") : $t("rows.k1kdo4")}</button>` : "<span></span>"}</div>`).join("") : t?.v === 3 ? t.segs.map(([N, p, , F, n], i) => N ? `<div class="band-row"><span class="b-rng">${curLang === "en" ? $t("rows.k11p6q", { p: i + 1 }) : `${(i * V21.SEG + 1).toLocaleString()}–${((i + 1) * V21.SEG).toLocaleString()}`}</span><span class="b-p">${pct(p)}%${n === 0 ? ` <span class="muted">${$t("rows.k0p6bb")}</span>` : ""}</span><span class="b-n muted">${$t("rows.k14965", { p: Math.round((F ?? N) * (p || 0)).toLocaleString() })}</span></div>` : "").join("") : (t?.bands || []).map(x => {
    const p = Number.isFinite(x.pm) ? x.pm : x.p; const n = x.N || (x.b - x.a + 1);
    return `<div class="band-row"><span class="b-rng">${x.a.toLocaleString()}–${x.b.toLocaleString()}</span>${x.tested === false ? `<span class="b-p muted">${$t("rows.k0dxx0")}</span><span></span>` : `<span class="b-p">${pct(p)}%</span><span class="b-n muted">${$t("rows.k14965", { p: Math.round(n * (p || 0)).toLocaleString() })}</span>`}</div>`;
  }).join("");
  const ansLink = t?.v === 3 && t.obs && t.testId ? `<button class="ghost ans-link" data-t="${esc(t.testId)}">${$t("ansLink.k14aa1")}</button>` : "";
  const lvc = t && !lowQ(t) && (t.est != null || t.lo != null) ? lvCardHTML(t) : ""; // 词汇量清单顶上放本人那一档的水平介绍（同结果页，创始人 2026-12-19 定）
  return rows ? `${lvc ? `<div class="ls-lv" data-v="${lvVal(t)}">${lvc}</div>` : ""}${ansLink}<div class="band-table"><div class="band-row band-th muted"><span>${famT ? $t("vocabBandsHTML.k1go7f") : $t("vocabBandsHTML.k0rawj")}</span><span>${$t("vocabBandsHTML.k04z2j")}</span><span></span>${famT ? "<span></span>" : ""}</div>${rows}</div>` : "";
}
// 长清单分批画（每次 200 行，滑到底再画下一批），几千个词也不卡
function fillRows(box, words, scroller, rowFn = listRowHTML) {
  box.innerHTML = ""; if (scroller._more) scroller.removeEventListener("scroll", scroller._more);
  let i = 0; const more = () => { if (i >= words.length) return; box.insertAdjacentHTML("beforeend", words.slice(i, i + 200).map(rowFn).join("")); i += 200; };
  scroller._more = () => { if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 600) more(); };
  more(); scroller.addEventListener("scroll", scroller._more, { passive: true });
}
// 词库清单（主页点词库名，T-34）：全部 / 未学习 / 学习中 / 已掌握，和「按测验结果去除」入口
// 「已去除」「词库外」有词时才显示（#126：原来词库详情页的功能搬到这里）
const BOOK_GROUPS = ["all", "new", "learning", "mastered", "removed", "outside"];
function bookListData(bookId) {
  const list = bookEntries(bookId).map(x => ({ ...x, st: wordStatus(x.w, bookId) }));
  const ing = (k, x) => (k === "all" ? x.st !== "removed" : inGroup(k, x));
  return { list, cnt: k => list.filter(x => ing(k, x)).length, words: k => list.filter(x => ing(k, x)).map(x => x.w) };
}
// 单个词的操作（#126）：恢复 / 取消已掌握 / 重新学习 / 标记为已掌握 / 朗读
function wordActs(w, bookId) {
  const st = wordStatus(w, bookId), acts = [];
  if (st === "removed") acts.push([$t("wordActs.k13bnw"), () => restoreWords(bookId, [w])]);
  if (st === "mastered" && progOf(w)?.known) acts.push([$t("wordActs.k19e9g"), () => unmarkKnown(w)]);
  if (st === "mastered" || st === "known" || st === "inferred") acts.push([$t("wordActs.k1h71p"), () => relearn(w)]);
  if (st !== "mastered" && st !== "removed") acts.push([$t("wordActs.k16goz"), () => markKnown(w)]);
  acts.push([$t("wordActs.k1g89t"), () => say(w)]);
  return acts;
}
function openListSheet(kind, bookId) {
  closeBoxes(); // 列表行类控件按规格不出声（#91）
  const isVocab = kind === "vocab", isBook = kind === "book";
  let bd = isBook ? bookListData(bookId) : null, filt = "all";
  const words = isVocab ? [] : isBook ? bd.words(filt) : homeListWords(kind, bookId);
  const title = isBook ? bookById(bookId)?.name || "" : LIST_TITLE[kind];
  // 已去除的词：按词频段整段恢复、全部恢复
  const remBands = () => C.BANDS.map(([a, z], i) => ({ i, a, z, ws: bd.words("removed").filter(w => { const r = dict.byWord.get(w)?.rank; return r >= a && r <= z; }) })).filter(x => x.ws.length);
  const restHTML = () => filt !== "removed" || !bd.cnt("removed") ? "" : `<div class="ls-rest"><button class="ghost small" id="ls-rest-all">${$t("restHTML.k058ci")}</button>${remBands().map(x => `<button class="chip" data-rb="${x.i}">${$t("restHTML.k18d4j", { p: x.a.toLocaleString(), p2: x.z.toLocaleString(), length: x.ws.length })}</button>`).join("")}</div>`;
  const chipsHTML = () => `<div class="chips ls-chips">${BOOK_GROUPS.filter(k => !["removed", "outside"].includes(k) || bd.cnt(k) || filt === k).map(k => `<button class="chip ${k === filt ? "on" : ""}" data-f="${k}">${GROUPS[k]} ${bd.cnt(k)}</button>`).join("")}</div>${knownInfo().last ? `<button id="ls-remove" class="ghost small ls-remove">${$t("chipsHTML.k0yb97")}</button>` : ""}`;
  const m = document.createElement("div"); m.className = "wsheet-mask list-mask";
  m.innerHTML = `<div class="wsheet lsheet" role="dialog" aria-label="${esc(title)}"><div class="wsheet-bar"></div>
    <div class="vb-head">${isVocab ? "" : `<button class="eye" id="ls-all" aria-label="${$t("openListSheet.k0s0ym")}" aria-pressed="false">${EYE}</button>`}<b>${esc(title)}</b><span class="muted" id="ls-n">${isVocab ? "" : $t("openListSheet.k08ean", { length: words.length })}</span></div>
    ${isBook ? `<div class="ls-tools">${chipsHTML()}</div>` : ""}
    <div class="ls-body">${isVocab ? vocabBandsHTML() || `<div class="empty muted">${$t("openListSheet.k04ckw")}</div>` : words.length || isBook ? `<div class="vb ls-list"></div>` : `<div class="empty muted">${$t("openListSheet.k1tue3")}</div>`}</div></div>`;
  const sh = $(".lsheet", m), body = $(".ls-body", m);
  let rel = null;
  const done = popped => { if (!m.isConnected || m.classList.contains("wsheet-mask-out")) return;
    m.className = "wsheet-mask-out list-mask"; sh.className = "wsheet-out lsheet"; m.onclick = null;
    if (reduceMotion()) m.remove(); else setTimeout(() => m.remove(), 260);
    openBoxes.delete(done); if (closeSheet === done) closeSheet = null; if (popped !== true) rel?.(); };
  openBoxes.add(done); closeSheet = done;
  document.body.appendChild(m);
  rel = trackSheet(() => done(true));
  const rowFn = w => listRowHTML(w).replace(/<\/div>$/, `<button class="icon-btn ls-act" aria-label="${$t("rowFn.k0501w")}">⋯</button></div>`);
  const isVb = kind === "vb";
  const fill = ws => { const box = $(".ls-list", m); fillRows(box, ws, body, isVocab ? listRowHTML : isVb ? vbSwRowHTML : rowFn); if (isVb) { box.classList.add("go-list"); bindSw(); } if (!ws.length) box.innerHTML = `<div class="empty muted">${$t("fill.k1tue3")}</div>`; $("#ls-n", m).textContent = $t("fill.k08ean", { length: ws.length }); };
  // 学习中：左滑移出（先 260ms 匀速滑出，再 240ms 收起，同一组做完）；往下滚动加载的行也绑上
  const swRows = () => $$(".ls-list .go-sw", m);
  const dropVb = r => { const w = r.dataset.w; inCtx(store.ctx(), () => remove(vocabCardsOf(w).map(c => c.id)));
    r.style.transition = "transform 260ms linear"; r.style.transform = "translateX(-100%)";
    // 收起：先写死高度、去掉最小高度（.vb-row 有 min-height），回流后 240ms 收高度、下边线和透明度（设计师 2026-12-19）
    setTimeout(() => { Object.assign(r.style, { transition: "none", height: r.offsetHeight + "px", minHeight: "0", overflow: "clip" }); r.offsetHeight; Object.assign(r.style, { transition: "height 240ms ease, border-bottom-width 240ms ease, opacity 240ms ease", height: "0px", borderBottomWidth: "0px", opacity: "0" }); }, 260);
    setTimeout(() => { r.remove(); const n = swRows().length; $("#ls-n", m).textContent = $t("fill.k08ean", { length: n }); if (!n) $(".ls-list", m).innerHTML = `<div class="empty muted">${$t("fill.k1tue3")}</div>`; }, 520); };
  let disarmSw = () => {};
  const bindSw = () => { disarmSw = swipeRows(swRows, dropVb, ".vb-m"); };
  if (isVb) body.addEventListener("scroll", () => requestAnimationFrame(bindSw), { passive: true });
  if (!isVocab && (words.length || isBook)) fill(words);
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => { if (m.isConnected) $$(".lrow", m).forEach(r => { const t = $(".vb-m > span", r); if (t && dict.byWord.has(r.dataset.w)) t.textContent = listMean(r.dataset.w); }); }); // 浓缩释义下载完换上
  let all = false;
  const setOpen = (r, on) => { r.classList.toggle("open", on); const y = $(".eye", r); y.classList.toggle("on", on); y.setAttribute("aria-pressed", on); };
  m.onclick = e => {
    if (e.target === m) return done();
    const f = e.target.closest("[data-f]");
    if (f) { filt = f.dataset.f; $(".ls-tools", m).innerHTML = chipsHTML() + restHTML(); fill(bd.words(filt)); body.scrollTop = 0; if (all) requestAnimationFrame(() => $$(".lrow", m).forEach(r => setOpen(r, true))); return; }
    if (e.target.closest("#ls-remove")) return sheetNav(`#/book/${encodeURIComponent(bookId)}/remove`);
    if (e.target.closest("#ls-all")) { all = !all; const b = $("#ls-all", m); b.classList.toggle("on", all); b.setAttribute("aria-pressed", all); sh.classList.toggle("all-open", all); $$(".lrow", m).forEach(r => setOpen(r, all)); return; }
    const redraw = () => { if (isBook) { bd = bookListData(bookId); $(".ls-tools", m).innerHTML = chipsHTML() + restHTML(); fill(bd.words(filt)); } else fill(homeListWords(kind, bookId)); };
    if (e.target.closest("#ls-rest-all")) { const c0 = store.ctx(); inCtx(c0, () => restoreWords(bookId, bd.words("removed"))); toast($t("onclick.k0ur91")); redraw(); return; }
    const rb = e.target.closest("[data-rb]"); if (rb) { const x = remBands().find(y => y.i === +rb.dataset.rb); if (x) { const c0 = store.ctx(); inCtx(c0, () => restoreWords(bookId, x.ws)); toast($t("onclick.k0ur91")); redraw(); } return; }
    if (isVb) { if (e.target.closest(".go-x")) return; // × 的点按在 pointerup 里处理
      disarmSw(); const r = e.target.closest(".lrow"); if (!r || r.dataset.swiped) return;
    }
    // 学习中、复习中：点单词开底部单词卡，叠在清单上，关掉回清单（创始人 2026-12-19）
    if ((isVb || kind === "due") && e.target.closest(".vb-wc")) { const r = e.target.closest(".lrow"), w = r.dataset.w;
      const tk = document.createElement("span"); tk.dataset.k = w; tk.textContent = w;
      openWordSheet(tk, null, { stack: true, onClose: () => { if (m.isConnected && !m.classList.contains("wsheet-mask-out") && !homeListWords(kind, bookId).includes(w)) redraw(); } }); return; } // 卡上移出了学习中就重画
    const act = e.target.closest(".ls-act");
    if (act) { const w = act.closest(".lrow").dataset.w, acts = wordActs(w, bookId), c0 = store.ctx();
      menuPick(`${w}  ${shortMean(entry(w))}`, acts.map(a => a[0])).then(i => { if (i < 0 || !m.isConnected) return; inCtx(c0, () => acts[i][1]()); if (acts[i][0] !== $t("wordActs.k1g89t")) { toast($t("onclick.k0smvw")); redraw(); } });
      return; }
    const row = e.target.closest(".lrow"); if (row) setOpen(row, !row.classList.contains("open"));
  };
  m.onkeydown = e => { if (e.key === "Escape") done(); };
  swipeClose(sh, body, done); // 向下滑关闭
}
// 每轮数量（创始人 2026-12-18 定稿）：底部弹层 5 / 10 / 20 / 30 / 自定义（5～50）
// 每轮数量（#153 定稿，设计规格 153-每轮和每组题数/）：上下滚轮 5～20，最后一格 ∞（存 -1），点「确定」才生效
const RD_VALS = [...Array.from({ length: 16 }, (_, i) => i + 5), -1];
const roundN = (c = conf()) => c.round < 0 ? Infinity : c.round || 7;
const roundLabel = v => v < 0 ? "∞" : String(v);
function editRound() {
  const c = conf();
  const m = document.createElement("div"); m.className = "menu";
  m.innerHTML = `<div class="box rd-box"><h3>${$t("editRound.k0ztmo")}</h3><div class="rd-w gd-w"><div class="gd-band"></div><div class="gd-col" id="rd-col"><div class="pad"></div>${RD_VALS.map(v => `<div class="${v < 0 ? "infi" : ""}">${roundLabel(v)}</div>`).join("")}<div class="pad"></div></div></div><button class="big" id="rd-ok">${$t("editRound.k0r7xf")}</button></div>`;
  let rel = null, shut = false;
  const done = (v, popped) => { if (shut) return; shut = true; fadeOutMenu(m); (popped || !rel ? Promise.resolve() : rel()).then(() => { if (v) { setConf({ round: v }); if (view.name === "home") homeView(view.gen); } }); };
  document.body.appendChild(m);
  const col = $("#rd-col", m), its = $$(":scope > div:not(.pad)", col); let cur = -1, user = false;
  const mark = i => { if (i === cur) return; if (cur >= 0) its[cur].classList.remove("cur"); its[i].classList.add("cur"); cur = i; };
  ["pointerdown", "touchstart", "wheel"].forEach(e => col.addEventListener(e, () => { user = true; }, { passive: true }));
  col.addEventListener("scroll", () => { const i = Math.max(0, Math.min(RD_VALS.length - 1, Math.round(col.scrollTop / GW_H))); if (i !== cur) { mark(i); if (user) { try { navigator.vibrate?.(3); } catch {} } } }, { passive: true });
  its.forEach((d, j) => { d.onclick = () => { user = true; col.scrollTo({ top: j * GW_H, behavior: "smooth" }); }; });
  const i0 = RD_VALS.indexOf(c.round); const k0 = i0 >= 0 ? i0 : RD_VALS.findIndex(v => v > 0 && v >= Math.min(20, c.round || 7));
  col.scrollTop = Math.max(0, k0) * GW_H; mark(Math.max(0, k0));
  m.onclick = e => {
    if (e.target.closest("#rd-ok")) { try { navigator.vibrate?.(10); } catch {} return done(RD_VALS[cur]); }
    if (e.target === m) done(0);
  };
  rel = trackSheet(() => done(0, true)); swipeClose($(".box", m), null, () => done(0));
}

// ---------- 新语言首次进入（#104）：欢迎页 → 4 个问题 → 主页（不直接测试）----------
// 每种语言只出现一次；答案存在这门语言的学习设置里（wgconf / wgconf_<语言> 的 onb），按语言分开、跟账号同步
const HELLO = { en: ["Hello, English", "你好，英语"], ja: ["こんにちは、日本語", "你好，日语"], ko: ["안녕, 한국어", "你好，韩语"] };
const LANG_ZH = { en: $t("LANG_ZH.k1ahhu"), ja: $t("LANG_ZH.k189kr"), ko: $t("LANG_ZH.k0n66h") };
const ONB_LEVELS = [[$t("ONB_LEVELS.k0z4i3"), $t("ONB_LEVELS.k0q8g8")], [$t("ONB_LEVELS.k0ddrs"), { en: $t("ONB_LEVELS.k1f0it"), ja: $t("ONB_LEVELS.k0chhd"), ko: $t("ONB_LEVELS.k1haa5") }], [$t("ONB_LEVELS.k01vd2"), $t("ONB_LEVELS.k0jh3c")], [$t("ONB_LEVELS.k0dmqq"), $t("ONB_LEVELS.k1a5ef")], [$t("ONB_LEVELS.k01gmd"), $t("ONB_LEVELS.k12lg7")]];
const ONB_LEVEL_BOOK = { en: ["zk", "zk", "gk", "cet4", "cet6"], ja: ["n5", "n5", "n4", "n2", "n1"], ko: ["beg", "beg", "beg", "mid", "adv"] };
const ONB_EXAMS = { en: [["zk", $t("ONB_EXAMS.k1kk26")], ["gk", $t("ONB_EXAMS.k1b52r")], ["cet4", $t("ONB_EXAMS.k07g0q")], ["cet6", $t("ONB_EXAMS.k1834r")], ["ky", $t("ONB_EXAMS.k1u0jq")], ["ielts", $t("ONB_EXAMS.k10rzh")], ["toefl", $t("ONB_EXAMS.k157cn")]],
  ja: [["n5", "JLPT N5"], ["n4", "JLPT N4"], ["n3", "JLPT N3"], ["n2", "JLPT N2"], ["n1", "JLPT N1"], ["n3", "J.TEST", "jtest"], ["n3", $t("ONB_EXAMS.k09zjo"), "gkja"]],
  ko: [["beg", $t("ONB_EXAMS.k1hvwz")], ["mid", $t("ONB_EXAMS.k0pmuv")], ["adv", $t("ONB_EXAMS.k0zilk")]] };
const ONB_GOALS = [["exam", $t("ONB_GOALS.k1ce9o")], ["travel", $t("ONB_GOALS.k1yz7c")], ["work", $t("ONB_GOALS.k1igja")], ["fun", $t("ONB_GOALS.k1tcfa"), $t("ONB_GOALS.k0tid1")], ["abroad", $t("ONB_GOALS.k0emos")]]; // 「其他」由「以后再说」取代（创始人 2026-12-16）
const ONB_TIME = [[5, $t("ONB_TIME.k0psg9"), $t("ONB_TIME.k0ccy9")], [10, $t("ONB_TIME.k0w7cm"), $t("ONB_TIME.k0l59x")], [20, $t("ONB_TIME.k0wj8m"), $t("ONB_TIME.k0d6ac")], [30, $t("ONB_TIME.k1du65"), $t("ONB_TIME.k1s9f8")]];
const ONB_STAGE = [$t("ONB_STAGE.k0arz3"), $t("ONB_STAGE.k13u1o"), $t("ONB_STAGE.k0znw9"), $t("ONB_STAGE.k1dd26"), $t("ONB_STAGE.k0dcd4")];
const ONB_DEFAULT_BOOK = { en: "zk", ja: "n5", ko: "beg" };
// 已经在用这门语言的老用户（测过、选过跳过、学过词、改过学习设置）不出引导
function needOnboard(L = curLang) {
  if (conf(L).onb) return false;
  if (hasTest() || readLS(noTestKey()).at) return false;
  const pre = idOf("wgw", L, ""); if (all("wgw").some(it => it.id.startsWith(pre))) return false;
  if (get(L === "en" ? "wgconf" : confId(L))?.data?.book) return false;
  return true;
}
const onb = { step: 0, a: null, stop: null };
const onbSteps = L => (L === "en" ? 5 : 4);
// 考试选项的编号：不用显示文字拼（显示文字随界面语言变，存下的回答会对不上）；日语三个 N3 靠第 3 项区分，其余日语编号本来就不随语言变
const exId = (L, x) => x[2] || (L === "ja" ? x[0] + x[1] : x[0]);
// 日语界面不出中国的考试（创始人 2026-12-17 卡片定）
const CN_EXAMS = new Set(["zk", "gk", "cet4", "cet6", "ky", "gkja"]);
const onbExams = L => ONB_EXAMS[L].filter(x => uiLang() !== "ja" || !CN_EXAMS.has(exId(L, x)));
function onbExamId(k) { const ex = ONB_EXAMS[curLang].find(x => exId(curLang, x) === k); return ex ? ex[0] : null; }
// 欢迎页三页（#121，设计规格 新语言欢迎页）：英语 / 日语 / 韩语左右滑，停在哪页点 Start 就学哪种语言；打开时停在当前语言页
const HELLO_PG = [
  { k: "en", name: "ENGLISH", glyph: "Aa", font: 'Georgia,"Times New Roman",serif', pat: "lines", gp: "right:-8%;bottom:14%;font-size:300px" },
  { k: "ja", name: "日本語", glyph: "あ", font: '"Noto Sans JP","Hiragino Sans",sans-serif', pat: "waves", gp: "left:-10%;top:10%;font-size:340px" },
  { k: "ko", name: "한국어", glyph: "한", font: '"Noto Sans KR","Apple SD Gothic Neo",sans-serif', pat: "grid", gp: "right:-6%;top:8%;font-size:320px" }];
// [背景渐变上, 下, 文字, 大字色, Start 字色]
const HELLO_PAL = {
  gull: { light: { en: ["#1E90FF", "#0F52BA", "#fff", "rgba(255,255,255,.14)", "#0F52BA"], ja: ["#0B2A6B", "#04143A", "#fff", "rgba(255,197,49,.16)", "#0B2A6B"], ko: ["#12A3B8", "#0A6E8F", "#fff", "rgba(255,255,255,.16)", "#0A6E8F"] },
    dark: { en: ["#0F3F8F", "#001A4A", "#EAF4FF", "rgba(108,182,255,.14)", "#0F3F8F"], ja: ["#06173F", "#000A24", "#EAF4FF", "rgba(255,197,49,.12)", "#06173F"], ko: ["#0B5D70", "#032B3D", "#EAF4FF", "rgba(120,230,240,.12)", "#0B5D70"] } },
  dog: { light: { en: ["#DCEBFF", "#BFDDFF", "#002366", "rgba(15,82,186,.10)", "#0F52BA"], ja: ["#FFF3D6", "#FFE2A8", "#4A3300", "rgba(166,106,0,.12)", "#8A5A00"], ko: ["#DDF5EA", "#BDEBD6", "#0B4A36", "rgba(11,122,83,.12)", "#0B7A53"] },
    dark: { en: ["#0B2D6B", "#001A4A", "#EAF4FF", "rgba(108,182,255,.12)", "#0B2D6B"], ja: ["#3A2A08", "#1E1504", "#FFE9B8", "rgba(255,197,49,.12)", "#3A2A08"], ko: ["#0D3D33", "#04201B", "#D6F5E8", "rgba(94,224,168,.12)", "#0D3D33"] } } };
const HELLO_PAT = {
  lines: id => `<svg width="100%" height="100%" aria-hidden="true"><defs><pattern id="${id}" width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(-30)"><line x1="0" y1="0" x2="0" y2="28" stroke="currentColor" stroke-width="2"/></pattern></defs><rect width="100%" height="100%" fill="url(#${id})"/></svg>`,
  waves: id => `<svg width="100%" height="100%" aria-hidden="true"><defs><pattern id="${id}" width="48" height="24" patternUnits="userSpaceOnUse"><path d="M0 24a24 24 0 0 1 48 0M8 24a16 16 0 0 1 32 0M16 24a8 8 0 0 1 16 0M-24 12a24 24 0 0 1 48 0M24 12a24 24 0 0 1 48 0" fill="none" stroke="currentColor" stroke-width="1.6"/></pattern></defs><rect width="100%" height="100%" fill="url(#${id})"/></svg>`,
  grid: id => `<svg width="100%" height="100%" aria-hidden="true"><defs><pattern id="${id}" width="36" height="36" patternUnits="userSpaceOnUse"><rect x="6" y="6" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="18" cy="18" r="4" fill="none" stroke="currentColor" stroke-width="1.6"/></pattern></defs><rect width="100%" height="100%" fill="url(#${id})"/></svg>` };
// 欢迎页音效（#121 定稿，创始人 2026-12-16 09:30）：开始翻页「呼」+ 震动 18ms；落定（真的换了页）「轻敲」；欢迎词从第二句起每次淡入「风铃」
// 音量按手机外放响度统一：每个音效整段乘系数（呼 2.77、轻敲 3.14、风铃 1.19），输出经限幅（阈值 −6dB、knee 6、比 12），再乘 App 音效音量
let helloLim = null;
// 欢迎页 Start 的登录弹层（规格 设计规格/登录加游客/）：内容是账号页的登录区（共用 renderAccount），最下面「以游客身份使用」
// 登录成功、游客都调 next；Google 登录会跳走再回来，先记下要进哪种语言（HELLO_LOGIN），回到欢迎页时接着往下走
const HELLO_LOGIN = "wg_hello_login";
function helloLogin(L, next) {
  if ($(".lg-mask")) return;
  const m = document.createElement("div"); m.className = "lg-mask";
  m.innerHTML = `<div class="lg-sheet" role="dialog" aria-label="${$t("helloLogin.k1yggx")}"><div class="wsheet-bar"></div><h3>${$t("helloLogin.k1yggx")}</h3><div class="lg-acc"></div><button class="lg-guest">${$t("helloLogin.k11ifj")}</button></div>`;
  document.body.appendChild(m); requestAnimationFrame(() => m.classList.add("on"));
  let shut = false, rel = null;
  const close = (popped) => { if (shut) return Promise.resolve(); shut = true; m.classList.remove("on"); setTimeout(() => m.remove(), 300); return popped || !rel ? Promise.resolve() : rel(); };
  const go = () => close().then(() => { writeLS(HELLO_LOGIN, null); next(); });
  rel = trackSheet(() => close(true));
  const t0 = Date.now(); // Start 是松手就触发的：同一次触摸随后补发的 click 会落在遮罩上，开头 500ms 不算点遮罩（安卓上弹层一出来就收回）
  m.onclick = e => { if (e.target === m && Date.now() - t0 > 500) close(); };
  // 同一次触摸补发的 click 也可能落在正在升起的弹层按钮上（如「登录」→ 没填邮箱 → 答错音）：开头 500ms 弹层里的点击一律不算
  m.addEventListener("click", e => { if (Date.now() - t0 <= 500) { e.stopPropagation(); e.preventDefault(); } }, true);
  const sh = $(".lg-sheet", m); let y0 = null, dy = 0;
  sh.addEventListener("touchstart", e => { if (e.target.closest("input,button,a")) return; y0 = e.touches[0].clientY; dy = 0; sh.style.transition = "none"; }, { passive: true });
  sh.addEventListener("touchmove", e => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); sh.style.transform = `translateY(${dy}px)`; }, { passive: true });
  sh.addEventListener("touchend", () => { if (y0 == null) return; sh.style.transition = ""; sh.style.transform = ""; y0 = null; if (dy > 90) close(); });
  const acc = $(".lg-acc", m);
  // 点 Google 登录前记下语言（页面会跳走）；邮箱登录也记，免得登录后整页重画把这一步吃掉
  acc.addEventListener("click", e => { if (e.target.closest("#acc-google, #login, #acc-signup")) writeLS(HELLO_LOGIN, { L, at: Date.now() }); }, true);
  renderAccount(acc, store, { toast, sound: k => sfx(k === "success" ? "correct" : k === "error" ? "wrong" : "click"),
    onChange: () => { sbUser = store.user; if (!store.user) return; close(); // 登录后整页可能会重画：重画的欢迎页按 HELLO_LOGIN 接着走；没重画就在这里接着走
      setTimeout(() => { if (readLS(HELLO_LOGIN).at) next(); }, 600); } });
  $(".lg-guest", m).onclick = go;
}
function helloSnd(kind, zh = false) {
  try {
    if (document.hidden) return;
    window.__sfx = (window.__sfx || []).concat("hello-" + kind);
    if (kind === "page" && navigator.vibrate) try { navigator.vibrate(18); } catch {}
    const vol = (settings.soundVolume ?? 30) / 30, AC = window.AudioContext || window.webkitAudioContext;
    if (!vol || !AC) return;
    audioCtx ||= new AC();
    const run = () => {
      const a = audioCtx, t0 = a.currentTime + 0.005;
      if (!helloLim || helloLim.context !== a) { helloLim = a.createDynamicsCompressor(); helloLim.threshold.value = -6; helloLim.knee.value = 6; helloLim.ratio.value = 12; helloLim.attack.value = 0.002; helloLim.release.value = 0.12; helloLim.connect(a.destination); }
      const out = a.createGain(); out.gain.value = vol * ({ page: 2.77, chime: 1.19 }[kind]); out.connect(helloLim);
      const tone = (type, f0, f1, at, dur, peak, att) => { const t = t0 + at, o = a.createOscillator(), g = a.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.02); };
      const noise = (type, f0, f1, q, att, dur, peak) => { const len = Math.ceil(a.sampleRate * dur), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        const n = a.createBufferSource(); n.buffer = buf; const f = a.createBiquadFilter(); f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t0); f.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
        const g = a.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(peak, t0 + att); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur); n.connect(f); f.connect(g); g.connect(out); n.start(t0); n.stop(t0 + dur + 0.02); };
      if (kind === "page") noise("lowpass", 1800, 260, 0.8, 0.08, 0.32, 0.16);
      else { const [f1, f2] = zh ? [1760, 2637] : [1568, 2349]; tone("sine", f1, f1, 0, 0.7, 0.045, 0.012); tone("sine", f2, f2, 0.02, 0.55, 0.025, 0.012); }
    };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
function helloView(g) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const keys = HELLO_PG.map(x => x.k); let idx = Math.max(0, keys.indexOf(curLang)), cur = idx, anim = 0, ht = [];
  const pal = () => HELLO_PAL[skin()][isDark() ? "dark" : "light"];
  V().innerHTML = `<div class="hello"><div class="hl-vp">${HELLO_PG.map((l, i) => `<section class="hl-pg" data-l="${l.k}"><div class="hl-bg"></div><div class="hl-pat">${HELLO_PAT[l.pat]("hlp" + i)}</div><div class="hl-glyph" style="font-family:${esc(l.font)};${l.gp}" aria-hidden="true">${l.glyph}</div><div class="hello-txt"></div><div class="hl-name" lang="${l.k}">${esc(l.name)}</div></section>`).join("")}</div>\n    <button id="hello-start" class="hello-btn">Start</button><div class="hello-dots" aria-hidden="true"><div class="hl-dtrack"><i></i><i></i><i></i><b class="hl-pill"></b><b class="hl-pill"></b></div></div><div class="hl-hint">${$t("helloView.k130a3")}</div></div>`;
  const root = $(".hello"), vp = $(".hl-vp"), pgs = $$(".hl-pg"), dots = $$(".hello-dots i"), pills = $$(".hl-pill"), sb = $("#hello-start");
  const W = () => vp.clientWidth || innerWidth;
  const paint = () => {
    const P = pal();
    pgs.forEach((p, i) => { const c = P[keys[i]]; p.querySelector(".hl-bg").style.background = `linear-gradient(165deg,${c[0]},${c[1]})`; p.style.color = c[2]; p.querySelector(".hl-glyph").style.color = c[3]; });
    sb.style.color = P[keys[idx]][4]; chrome(cur);
    root.classList.toggle("lightpg", skin() === "dog" && !isDark());
  };
  // 三页循环（创始人 2026-12-16）：韩语页再往左回到英语页；位置连续不设边界，页距取 (-1.5, 1.5] 内最近的值
  const M = n => ((n % 3) + 3) % 3, WR = x => M(x + 1.5) - 1.5;
  // 翻页「原地模糊淡入」（#121，创始人 2026-12-16 23:45 定方案二，取代层叠推入）：只有旧页 from、新页 to 可见；k = 从 from 到 to 的进度
  let xf = { from: cur, to: cur };
  const layout = pos => {
    const w = W(), f = M(Math.round(xf.from)), t = M(Math.round(xf.to)), span = xf.to - xf.from;
    const k = span ? Math.min(1, Math.max(0, (pos - xf.from) / span)) : 0, dir = Math.sign(span) || 1;
    pgs.forEach((p, i) => {
      if (reduce) { p.style.transform = "none"; p.style.filter = "none"; p.style.opacity = 1; p.style.zIndex = i === idx ? 20 : 10; p.style.visibility = i === idx ? "visible" : "hidden"; return; }
      let op = 0, bl = 0, sc = 1, tx = 0, z = 5;
      if (span && i === t) { op = k; bl = 16 * (1 - k); sc = 1.04 - 0.04 * k; tx = dir * w * 0.08 * (1 - k); z = 20; }
      if (i === f) { op = span ? 1 - k : 1; bl = span ? 10 * k : 0; tx = span ? -dir * w * 0.08 * k : 0; z = 15; }
      p.style.transform = `translateX(${tx}px) scale(${sc})`; p.style.filter = bl > 0.05 ? `blur(${bl.toFixed(2)}px)` : "none";
      p.style.opacity = op; p.style.zIndex = z; p.style.visibility = op > 0.001 ? "visible" : "hidden";
      p.querySelector(".hl-glyph").style.transform = "none"; p.querySelector(".hl-pat").style.transform = "none"; p.querySelector(".hello-txt").style.opacity = 1;
    });
    // 页码长条：过半时切到新页（240ms 滑过去）
    const q = reduce ? idx : k > 0.5 ? t : f;
    dots.forEach((x, i) => x.classList.toggle("on", i === q));
    pills[0].style.transition = "transform 240ms cubic-bezier(.2,.8,.3,1)"; pills[0].style.transform = `translateX(${q * 32 + 2}px)`; pills[1].style.transform = `translateX(${(q - 3) * 32 + 2}px)`;
    chrome(pos);
  };
  // 状态栏、页面底色随滑动连续过渡：当前页和下一页颜色按滑动比例混合（#121 09:17 补充）
  const hx = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), mix = (a, b, f) => "#" + hx(a).map((v, i) => Math.round(v + (hx(b)[i] - v) * f).toString(16).padStart(2, "0")).join("");
  const chrome = pos => {
    if (!root.isConnected) return;
    const P = pal(), f0 = Math.floor(pos), f = pos - f0, a = P[keys[M(f0)]], b = P[keys[M(f0 + 1)]];
    helloBg = [mix(a[0], b[0], f), mix(a[1], b[1], f)]; applyChrome();
  };
  // 欢迎词：该语言 ↔ 中文 每 2.6 秒轮换，只播当前页
  const startHello = () => {
    ht.forEach(clearTimeout); ht = []; pgs.forEach(p => { p.querySelector(".hello-txt").innerHTML = ""; });
    const [l1, l2] = HELLO[keys[idx]], box = pgs[idx].querySelector(".hello-txt");
    box.innerHTML = `<span class="h-l on" lang="${keys[idx]}">${esc(l1)}</span><span class="h-l" lang="zh">${esc(l2)}</span>`;
    const ls = box.querySelectorAll(".h-l");
    if (reduce) { ls.forEach(x => x.classList.add("on", "still")); return; }
    let i = 0, held = false; const stp = () => { // 登录弹层开着：问候语停住、不响风铃；关掉后重新等一轮再照常切换
    if (!root.isConnected) return; if ($(".lg-mask")) { held = true; ht.push(setTimeout(stp, 300)); return; } if (held) { held = false; ht.push(setTimeout(stp, 2600)); return; } ls[i].classList.remove("on"); i = 1 - i; ls[i].classList.add("on"); helloSnd("chime", i === 1); ht.push(setTimeout(stp, 2600)); }; // 第一句不响（和翻页音重叠），第二句起每次淡入响风铃
    ht.push(setTimeout(stp, 2600));
  };
  onb.stop = () => { ht.forEach(clearTimeout); cancelAnimationFrame(anim); };
  const goTo = (i, dur = 520) => {
    cancelAnimationFrame(anim);
    const ch = M(i) !== idx; if (ch) { idx = M(i); helloSnd("page"); startHello(); paint(); }
    if (reduce) { // 减少动态：只做 200ms 交叉淡入
      cur = i; xf = { from: i, to: i }; const p = pgs[idx]; layout(cur); p.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200 }); return;
    }
    if (!dragFade) xf = { from: cur, to: i };
    const from = cur, t0 = performance.now(), ease = t => 1 - Math.pow(1 - t, 3);
    const step = now => { if (!root.isConnected) return; const t = Math.min(1, (now - t0) / dur); cur = from + (i - from) * ease(t); layout(cur); if (t < 1) anim = requestAnimationFrame(step); else { cur = i; xf = { from: i, to: i }; layout(cur); } };
    anim = requestAnimationFrame(step);
  };
  // 不翻页：240ms 退回原页
  const animBack = () => { const s0 = cur, t0 = performance.now(); const step = now => { if (!root.isConnected) return; const t = Math.min(1, (now - t0) / 240); cur = s0 + (base - s0) * (1 - Math.pow(1 - t, 3)); layout(cur); if (t < 1) anim = requestAnimationFrame(step); else { cur = base; xf = { from: base, to: base }; layout(cur); } }; anim = requestAnimationFrame(step); };
  let dragFade = false;
  // 跟手：方向锁 8px；三页循环，没有尽头；拖过 20% 宽或 30px 以上快甩（>0.5px/ms）翻页，否则 300ms 回弹
  let sx = null, sy = 0, lx = 0, lock = null, st = 0, base = 0, pid = null;
  vp.addEventListener("dragstart", e => e.preventDefault());
  vp.addEventListener("pointerdown", e => { if (pid != null) return; pid = e.pointerId; sx = lx = e.clientX; sy = e.clientY; lock = null; st = performance.now(); cancelAnimationFrame(anim); cur = Math.round(cur); base = cur; xf = { from: base, to: base }; try { vp.setPointerCapture(pid); } catch {} });
  vp.addEventListener("pointermove", e => {
    if (sx == null || e.pointerId !== pid) return; lx = e.clientX; const x = e.clientX - sx, y = e.clientY - sy;
    if (lock == null && (Math.abs(x) > 8 || Math.abs(y) > 8)) lock = Math.abs(x) > Math.abs(y) ? "x" : "y";
    if (lock !== "x" || reduce) return;
    const tgt = x < 0 ? base + 1 : base - 1; xf = { from: base, to: tgt }; dragFade = true; cur = base + (tgt - base) * Math.min(1, Math.abs(x) / W() * 0.6); layout(cur);
  });
  const end = e => {
    if (sx == null || e.pointerId !== pid) return; pid = null;
    const x = (e.type === "pointercancel" ? lx : e.clientX) - sx, dt = Math.max(1, performance.now() - st); sx = null;
    if (lock !== "x" || e.type === "pointercancel") { dragFade = false; if (!reduce && cur !== base) animBack(); return; } // 被浏览器接管（取消）：回到原页，不翻页
    const v = Math.abs(x) / dt, w = W(); let to = base;
    if (x < -w * 0.2 || (x < -30 && v > 0.5)) to = base + 1; else if (x > w * 0.2 || (x > 30 && v > 0.5)) to = base - 1;
    if (to === base) { dragFade = false; if (cur !== base) animBack(); return; }
    goTo(to, Math.max(300, 520 * (1 - Math.abs(cur - base)))); dragFade = false;
  };
  vp.addEventListener("pointerup", end); vp.addEventListener("pointercancel", end);
  // 刚翻完页、动画还没停稳时点 Start，浏览器有时不发 click（第一下无效）→ 手指在按钮上按下又抬起就直接进入，click 只作补充（键盘等），只进一次
  let started = false, sbDown = null;
  sb.addEventListener("pointerdown", e => { sbDown = { id: e.pointerId, x: e.clientX, y: e.clientY }; });
  sb.addEventListener("pointerup", e => { const d = sbDown; sbDown = null; if (!d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12) return; const r = sb.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return; start(); });
  sb.addEventListener("pointercancel", () => { sbDown = null; });
  sb.onclick = () => start();
  // 没登录：先从底部弹出登录弹层（加「以游客身份使用」），游客或登录后再往下走（创始人 2026-12-18）
  const start = (skipLogin = false) => {
    if (started) return;
    if (!skipLogin && store.sb && !store.user) { helloLogin(keys[idx], () => { if (g === view.gen) start(true); }); return; }
    started = true;
    onb.stop(); const L = keys[idx];
    const go = () => {
      if (g !== view.gen) return; // 登录后整页重画了：重画的欢迎页会按 HELLO_LOGIN 再走一次
      writeLS(HELLO_LOGIN, null);
      const pick = onb.pick; onb.pick = false;
      if (L === curLang) { if (!pick || needOnboard()) { onb.step = 1; onbView(g); } else goBack("#/"); return; }
      // 别的语言：先换语言；还没设置过 → 直接进它的问题，已设置过 → 它的主页
      onb.a = { lang: L, level: null, goals: [], exams: [], time: null, stage: null }; onb.step = 1;
      if (pick) goBack("#/").then(() => switchLang(L)); else switchLang(L);
    };
    root.classList.add("out"); setTimeout(go, reduce ? 0 : 320);
  };
  { const f = readLS(HELLO_LOGIN); if (f.at > Date.now() - 600000 && store.user) { const i = keys.indexOf(f.L); if (i >= 0) idx = i; setTimeout(() => start(true), 0); } }
  // 欢迎词一律单行：六句按最宽的一句统一算字号（默认 38px，可用宽 = 屏宽 − 48px），所有语言同一字号（#121）
  const fit = () => {
    const probe = document.createElement("span"); probe.className = "h-l-probe"; root.append(probe);
    let mw = 0; for (const k of keys) for (const t of HELLO[k]) { probe.lang = k; probe.textContent = t; mw = Math.max(mw, probe.getBoundingClientRect().width); }
    probe.remove(); const fs = mw ? Math.min(38, Math.floor(38 * (Math.min(W(), 480) - 48) / mw)) : 38;
    root.style.setProperty("--hello-fs", fs + "px");
  };
  fit(); document.fonts?.ready.then(() => { if (root.isConnected) fit(); }); addEventListener("resize", () => { if (root.isConnected) { fit(); layout(cur); } });
  paint(); layout(cur); startHello();
}
// ---------- #154 英语新语言引导（定稿：设计规格/154-新语言引导定词频上限/，源 设计稿/新语言引导-考试和目标分数-2026-12-19/）----------
// 5 步：词频 → 地区（再细分）→ 学习阶段 → 考试（四组折叠，单选）→ 目标分数（滚轮）→ 词汇量目标页「GO」。所有页一次画好，换页只切显示（缩放 C）
const OE_LET = "ABCDEFGHIJ";
const OE_GR = () => [["cn", $t("OE_GR.k16gno"), [["zk", $t("OE_GR.k1kk26")], ["gk", $t("OE_GR.k1b52r")], ["cet4", $t("OE_GR.k07g0q")], ["cet6", $t("OE_GR.k1834r")], ["ky", $t("OE_GR.k1u0jq")]]], ["ab", $t("OE_GR.k1tlq5"), [["ielts", $t("OE_GR.k10rzh")], ["toefl", $t("OE_GR.k157cn")], ["gre", "GRE"]]], ["ovs", $t("OE_GR.k1f7o7"), [["sat", "SAT"], ["act", "ACT"], ["gmat", "GMAT"], ["ieltsg", $t("OE_GR.k1cndw")], ["pte", "PTE"]]], ["job", $t("OE_GR.k1igja"), [["toeic", $t("OE_GR.k0bjbx")], ["bec", $t("OE_GR.k1cm9x")]]]];
const OE_REG = () => [["as", $t("OE_REG.k19mez"), [$t("OE_REG.k0qmsg"), $t("OE_REG.k0rivd"), $t("OE_REG.k1wfu9"), $t("OE_REG.k0upse"), $t("OE_REG.k0efq5"), $t("OE_REG.k1ei8a")]], ["eu", $t("OE_REG.k0tjyu"), [$t("OE_REG.k0faie"), $t("OE_REG.k1593m"), $t("OE_REG.k05f2n"), $t("OE_REG.k1d6k3"), $t("OE_REG.k1cscf"), $t("OE_REG.k12i6m")]], ["am", $t("OE_REG.k1d81t"), [$t("OE_REG.k05myg"), $t("OE_REG.k1ocfu"), $t("OE_REG.k1fbxd")]], ["af", $t("OE_REG.k170p0"), [$t("OE_REG.k1b7d9"), $t("OE_REG.k1pdik"), $t("OE_REG.k1fn9n"), $t("OE_REG.k1vrm1"), $t("OE_REG.k1yi4l")]], ["oc", $t("OE_REG.k0otrh"), [$t("OE_REG.k0nz1g")]]];
const OE_CN = () => [["hb", $t("OE_CN.k1r7ul"), [$t("OE_CN.k08653"), $t("OE_CN.k0on70"), $t("OE_CN.k0g54l"), $t("OE_CN.k1bcvw"), $t("OE_CN.k0pswd")]], ["db", $t("OE_CN.k0zicl"), [$t("OE_CN.k1khl2"), $t("OE_CN.k06ldi"), $t("OE_CN.k1new6")]], ["hd", $t("OE_CN.k1t4z2"), [$t("OE_CN.k1q2oz"), $t("OE_CN.k1do45"), $t("OE_CN.k1ywy5"), $t("OE_CN.k1w2wf"), $t("OE_CN.k10mn7"), $t("OE_CN.k09q0f"), $t("OE_CN.k1ji2e")]], ["hz", $t("OE_CN.k075cc"), [$t("OE_CN.k1xey3"), $t("OE_CN.k13kob"), $t("OE_CN.k0ltdq")]], ["hn", $t("OE_CN.k19gk1"), [$t("OE_CN.k1m883"), $t("OE_CN.k1d6kx"), $t("OE_CN.k0fga9")]], ["xn", $t("OE_CN.k1s6yp"), [$t("OE_CN.k08ujt"), $t("OE_CN.k0rx6c"), $t("OE_CN.k0nk6u"), $t("OE_CN.k1yy0e"), $t("OE_CN.k0lnzl")]], ["xb", $t("OE_CN.k0ax57"), [$t("OE_CN.k1sn29"), $t("OE_CN.k1nv8r"), $t("OE_CN.k1pkfr"), $t("OE_CN.k0jpsb"), $t("OE_CN.k12zpz")]], ["gat", $t("OE_CN.k1wz4r"), [$t("OE_CN.k0ajvg"), $t("OE_CN.k144k9"), $t("OE_CN.k1klyh")]]];
const OE_ENC = () => [$t("OE_ENC.k0y096"), $t("OE_ENC.k15wxx"), $t("OE_ENC.k07ax6"), $t("OE_ENC.k05pe4"), $t("OE_ENC.k0upag"), $t("OE_ENC.k0ugmw"), $t("OE_ENC.k04573"), $t("OE_ENC.k1bigx"), $t("OE_ENC.k0dcd4")];
const OE_BG = () => [$t("OE_BG.k0o3v6"), $t("OE_BG.k189rm"), $t("OE_BG.k0d354")];
const oeRng = (a, b, s) => { const o = []; for (let v = a; v <= b + 1e-9; v += s) o.push(+v.toFixed(1)); return o; };
// 每种考试的滚轮：标题、小字、刻度、默认格（照试玩页 TG）
const OE_TG = () => ({
  ielts: { z: $t("OE_TG.k10rzh"), v: oeRng(4, 9, .5).map(x => x.toFixed(1)), d: "6.5" },
  toefl: { z: $t("OE_TG.k157cn"), s: $t("OE_TG.k0mn63"), v: oeRng(1, 6, .5).map(String), d: "4.5" },
  gk: { z: $t("OE_TG.k1b52r"), v: [$t("OE_TG.k19sod"), $t("OE_TG.k0sojo"), $t("OE_TG.k0sscf")], d: $t("OE_TG.k0sojo"), lv: 2 },
  zk: { z: $t("OE_TG.k1kk26"), v: [$t("OE_TG.k19sod"), $t("OE_TG.k0sojo"), $t("OE_TG.k0sscf")], d: $t("OE_TG.k0sojo"), lv: 2 },
  cet4: { z: $t("OE_TG.k07g0q"), v: [$t("OE_TG.k19sod"), $t("OE_TG.k0sojo"), $t("OE_TG.k0sscf")], d: $t("OE_TG.k0sojo"), lv: 2 },
  cet6: { z: $t("OE_TG.k1834r"), v: [$t("OE_TG.k19sod"), $t("OE_TG.k0sojo"), $t("OE_TG.k0sscf")], d: $t("OE_TG.k0sojo"), lv: 2 },
  ky: { z: $t("OE_TG.k1u0jq"), s: $t("OE_TG.k09mbc"), v: [$t("OE_TG.k18zly"), "50～59", "60～69", "70～79", $t("OE_TG.k1kmgn")], d: "70～79" },
  gre: { z: "GRE", s: $t("OE_TG.k09003"), v: [$t("OE_TG.k0o5v5"), "145～149", "150～154", "155～159", "160～164", $t("OE_TG.k1s2ws")], d: "155～159" },
  sat: { z: "SAT", s: $t("OE_TG.k10741"), v: [$t("OE_TG.k0gcpn"), "500～549", "550～599", "600～649", "650～699", $t("OE_TG.k194mh")], d: "650～699" },
  act: { z: "ACT", s: $t("OE_TG.k1ei6h"), v: [$t("OE_TG.k01l8t"), "20～23", "24～27", "28～31", $t("OE_TG.k09zbf")], d: "28～31" },
  gmat: { z: "GMAT", s: $t("OE_TG.k0u07l"), v: [$t("OE_TG.k0mbcx"), "555～604", "605～654", "655～704", $t("OE_TG.k0vz4a")], d: "655～704" },
  ieltsg: { z: $t("OE_TG.k1cndw"), v: oeRng(4, 9, .5).map(x => x.toFixed(1)), d: "6.5" },
  pte: { z: "PTE", s: $t("OE_TG.k06fpy"), v: [$t("OE_TG.k18xt2"), "24～30", "31～38", "39～46", "47～54", "55～62", "63～70", "71～78", "79～85", "86～90"], d: "55～62" }, // Pearson 2025-07 官方雅思对照（她 12-19 定）
  bec: { z: $t("OE_TG.k0awps"), v: [$t("OE_TG.k044aj"), $t("OE_TG.k1v587"), $t("OE_TG.k1kag3")], d: $t("OE_TG.k1v587"), lv: 1 },
  toeic: { z: $t("OE_TG.k0bjbx"), s: $t("OE_TG.k0slcr"), v: [$t("OE_TG.k0gcpn"), "500～599", "600～699", "700～799", "800～899", $t("OE_TG.k14fpa")], d: "800～899" },
});
const OE_TOEFL_OLD = () => ({ 1: $t("OE_TOEFL_OLD.k1bok3"), 1.5: $t("OE_TOEFL_OLD.k1aj7v"), 2: $t("OE_TOEFL_OLD.k15zp4"), 2.5: $t("OE_TOEFL_OLD.k1peye"), 3: $t("OE_TOEFL_OLD.k0ghc9"), 3.5: $t("OE_TOEFL_OLD.k1163n"), 4: $t("OE_TOEFL_OLD.k0mm3l"), 4.5: $t("OE_TOEFL_OLD.k0trur"), 5: $t("OE_TOEFL_OLD.k1hqas"), 5.5: $t("OE_TOEFL_OLD.k1lgyg"), 6: $t("OE_TOEFL_OLD.k1t849") });
// 分数 → 词频上限档（CAPS 下标）：雅思（含 G 类）、托福按已定对照表；其他考试的对照还没定，返回 null（不出目标页，按默认）
const OE_IELTS_HI = [3.5, 4, 4.5, 5, 5, 5.5, 5.5, 5.5, 6.5, 7, 7, 7.5, 8, 9, 9];
const OE_TOEFL_HI = [1.5, 2, 2.5, 3, 3, 3.5, 3.5, 4, 4.5, 5, 5, 5.5, 5.5, 6, 6];
// 其他考试：每个滚轮格对应的档（CAPS 下标，A 段四档以后的新下标）。中考、高考、四级、六级不问分数，只问想冲哪一段（她 12-19 14:54 定，依据是培训机构的经验说法）；考研没定，只记分数、不出目标页
const OE_TIER = { zk: [1, 2, 3], gk: [3, 4, 6], cet4: [3, 4, 5], cet6: [5, 5, 7], ky: [5, 5, 6, 7, 9], gre: [8, 8, 9, 11, 13, 14], sat: [5, 8, 8, 9, 11, 12], act: [5, 8, 9, 11, 12], gmat: [6, 7, 8, 9, 10], pte: [1, 3, 3, 5, 8, 8, 9, 11, 12, 13], bec: [3, 7, 11], toeic: [1, 3, 4, 5, 7, 9] };
function oeTier(ex, t) {
  if (t == null) return null;
  if (OE_TIER[ex]) { const k = OE_TG()[ex]?.v.indexOf(t); return k >= 0 ? OE_TIER[ex][k] ?? null : null; }
  const hi = ex === "ielts" || ex === "ieltsg" ? OE_IELTS_HI : ex === "toefl" ? OE_TOEFL_HI : null; if (!hi) return null;
  const i = hi.findIndex(h => h >= +t); return i < 0 ? null : i;
}
// 学习阶段 → 不出的考试：高中不出中考；大学在读、已工作、其他不出中考、高考
const OE_HIDE = { 1: ["zk"], 2: ["zk", "gk"], 3: ["zk", "gk"], 4: ["zk", "gk"] };
const OE_CHEV = '<svg class="ex-chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function onbEnView(g) {
  const A = onb.a; let cur = null, busy = false; const hist = [], WH = {};
  const opt = (i, t, sub = "", extra = "") => `<button class="onb-opt" data-i="${i}" ${extra}><span class="onb-k">${OE_LET[i]}</span><span class="grow"><b>${esc(t)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span></button>`;
  const later = i => opt(i, $t("later.k0cots"), "", "data-later").replace('class="onb-opt', 'class="onb-opt onb-later');
  const head = (w, back = true, skip = true) => `<div class="onb-top">${back ? `<button class="icon-btn onb-back" aria-label="${$t("head.k0iorj")}">‹</button>` : "<span></span>"}<div class="onb-bar"><div style="width:${w}%"></div></div>${skip ? `<button class="ghost small onb-skip">${$t("head.k0gce9")}</button>` : "<span></span>"}</div>`;
  const page = (sid, w, title, body, cls = "") => `<div class="onb${cls}" data-s="${sid}" hidden>${head(w, sid !== "freq")}<h2>${title}</h2>${body}</div>`;
  const grp = (k, n, t, inner) => `<div class="ex-grp" data-g="${k}"><button class="onb-opt ex-h" data-g="${k}"><span class="onb-k">${OE_LET[n]}</span><span class="grow"><b>${esc(t)}</b></span>${OE_CHEV}</button><div class="ex-body"><div><div class="onb-exams">${inner}</div></div></div></div>`;
  const TG = OE_TG(), P = [];
  P.push(page("freq", 20, $t("onbView.freq"), FREQS.map((k, i) => opt(i, FREQ_ONB[k][0], FREQ_ONB[k][1])).join("") + later(FREQS.length)));
  P.push(page("bg", 40, $t("onbEnView.k1n4p2"), OE_BG().map((t, i) => opt(i, t)).join("") + later(3)));
  P.push(page("bg-cn", 40, $t("onbEnView.k02hzu"), OE_CN().map(([k, t, xs], n) => grp(k, n, t, xs.map(x => `<button class="chip" data-bg="${esc(x)}">${esc(x)}</button>`).join(""))).join("") + later(OE_CN().length), " onb-bgs"));
  P.push(page("bg-en", 40, $t("onbEnView.k0q4rq"), `<div class="onb-exams bg-chips">${OE_ENC().map(x => `<button class="chip" data-bg="${esc(x)}">${esc(x)}</button>`).join("")}</div>` + later(0), " onb-bgs"));
  P.push(page("bg-ot", 40, $t("onbEnView.k0fqt5"), OE_REG().map(([k, t, xs], n) => grp(k, n, t, xs.map(x => `<button class="chip" data-bg="${esc(t + "·" + x)}">${esc(x)}</button>`).join(""))).join("") + opt(OE_REG().length, $t("onbEnView.k0dcd4"), "", "data-bgo") + later(OE_REG().length + 1), " onb-bgs"));
  P.push(page("stage", 60, $t("onbView.k1dh5q"), ONB_STAGE.map((t, i) => opt(i, t)).join("") + later(ONB_STAGE.length)));
  const GR = OE_GR();
  P.push(page("exam", 80, $t("onbEnView.k0zzet"), GR.map(([k, t, xs], n) => grp(k, n, t, xs.map(([e, z]) => `<button class="chip" data-ex="${e}">${esc(z)}</button>`).join(""))).join("") + opt(GR.length, $t("onbEnView.k0w9x5"), "", "data-none") + later(GR.length + 1)));
  for (const [k, T] of Object.entries(TG)) P.push(page("t-" + k, 100, T.lv === 2 ? $t("onbEnView.k13ico") : T.lv ? $t("onbEnView.k13jw8", { z: T.z }) : $t("onbEnView.k162ef", { z: T.z, p: /^[A-Z]/.test(T.z) ? " " : "" }), `${T.s ? `<p class="muted small">${T.s}</p>` : ""}<div class="tg-w gd-w"><div class="gd-band"></div><div class="gd-col" data-k="${k}"></div></div><div class="tg-old muted" data-k="${k}"></div><button class="big tg-next">${$t("onbEnView.k04nmr")}</button>` + later(0), " onb-tg"));
  P.push(`<div class="onb onb-goal" data-s="goal" hidden>${head(100, true, false)}<h2>${$t("onbEnView.k16518")}</h2><div class="goal-box"><div class="goal-num"><b id="goal-n"></b><span>${$t("onbEnView.k0vpak")}</span></div><div class="goal-plus" id="goal-p" hidden><span class="gp-i"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg></span><span id="goal-pw"></span></div><div class="goal-ex muted" id="goal-x"></div></div><button class="big goal-ok">GO</button></div>`);
  V().innerHTML = `<div class="oe">${P.join("")}</div><div class="gd-mask sk-mask" id="m-skip" hidden><div class="gd-sheet sk-sheet" role="dialog" aria-label="${$t("onbEnView.k1hfp7")}"><div class="gd-bar"></div><div class="sk-ic" aria-hidden="true"><svg viewBox="0 0 48 48" width="48" height="48"><circle cx="24" cy="24" r="24" fill="currentColor" opacity=".12"/><rect x="15" y="12" width="18" height="24" rx="3.5" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M19.5 20h9M19.5 25h9M19.5 30h5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></div><h3 class="sk-t">${$t("onbEnView.k1hfp7")}</h3><p class="sk-d">${$t("onbEnView.k1e2ie")}</p><button class="big sk-go" id="sk-no">${$t("onbEnView.k0d5wm")}</button><button class="sk-skip" id="sk-yes">${$t("onbEnView.k1dbea")}</button></div></div>`;
  const root = $(".oe"), vib = n => { try { navigator.vibrate?.(n); } catch {} };
  const finish = () => { if (g === view.gen) onbFinish(g); };
  const filterExams = () => {
    const hide = OE_HIDE[A.stage] || [], pg = $('.onb[data-s="exam"]', root);
    $$(".chip", pg).forEach(c => { c.hidden = hide.includes(c.dataset.ex); });
    $$(".ex-grp", pg).forEach(x => { x.hidden = !$$(".chip:not([hidden])", x).length; });
    let n = 0; $$(".onb-opt", pg).forEach(o => { if (o.closest(".ex-grp")?.hidden) return; $(".onb-k", o).textContent = OE_LET[n++]; });
  };
  const wheel = k => {
    const el = $(`.gd-col[data-k="${k}"]`, root), T = TG[k];
    if (!WH[k]) {
      el.innerHTML = '<div class="pad"></div>' + T.v.map(v => `<div>${esc(v)}</div>`).join("") + '<div class="pad"></div>';
      const its = $$(":scope > div:not(.pad)", el), w = { i: -1, user: false }; WH[k] = w;
      w.mark = i => { if (i === w.i) return; if (w.i >= 0) its[w.i].classList.remove("cur"); its[i].classList.add("cur"); w.i = i; $(`.tg-old[data-k="${k}"]`, root).textContent = k === "toefl" ? OE_TOEFL_OLD()[T.v[i]] || "" : ""; };
      ["pointerdown", "touchstart", "wheel"].forEach(e => el.addEventListener(e, () => { w.user = true; }, { passive: true }));
      el.addEventListener("scroll", () => { const i = Math.max(0, Math.min(T.v.length - 1, Math.round(el.scrollTop / GW_H))); if (i !== w.i) { w.mark(i); if (w.user) vib(3); } }, { passive: true });
      its.forEach((d, j) => { d.onclick = () => { w.user = true; el.scrollTo({ top: j * GW_H, behavior: "smooth" }); }; });
    }
    const i = Math.max(0, T.v.indexOf(T.d)); el.scrollTop = i * GW_H; WH[k].mark(i);
  };
  const goalFill = () => { const i = oeTier(A.exam, A.target), T = TG[A.exam];
    $("#goal-n", root).textContent = CAPS[i][1].toLocaleString("en"); // 他 12-19 15:14：「C4 · 前 N 名」那一行所有考试都不显示
    // 他 12-19 15:04：国内五个考试的目标页加一行「＋ ××考纲词汇」（白名单默认带上这本考试词库）
    const cn = ["zk", "gk", "cet4", "cet6", "ky"].includes(A.exam); $("#goal-p", root).hidden = !cn; if (cn) $("#goal-pw", root).textContent = $t("goalFill.plus", { p: T.z });
    $("#goal-x", root).textContent = `${T.z} ${A.target}${T.lv ? "" : ` ${$t("goalFill.k00xio")}`}`; };
  // 换页：旧页钉在原位 160ms 淡出放大到 1.04，之后新页 260ms 从 0.92 淡入；返回反过来；换页中 430ms 不接受点击
  const go = (id, back) => {
    const from = cur && $(`.onb[data-s="${cur}"]`, root), to = $(`.onb[data-s="${id}"]`, root); cur = id;
    $$(".onb-opt.on, .chip.on", to).forEach(x => x.classList.remove("on"));
    $$(".onb-k[data-l]", to).forEach(k => { k.textContent = k.dataset.l; delete k.dataset.l; }); $$(".ex-grp.open", to).forEach(x => x.classList.remove("open"));
    if (id === "exam") filterExams();
    if (id.startsWith("t-")) setTimeout(() => wheel(id.slice(2)), 0);
    const fr = from ? { l: from.offsetLeft, t: from.offsetTop, w: from.offsetWidth } : null;
    to.hidden = false;
    const bar = $(".onb-bar div", to); if (bar && from) { const w = bar.style.width; bar.style.transition = "none"; bar.style.width = $(".onb-bar div", from)?.style.width || w; void bar.offsetWidth; bar.style.transition = ""; bar.style.width = w; }
    if (!from || reduceMotion()) { if (from) from.hidden = true; window.scrollTo(0, 0); return; }
    busy = true; Object.assign(from.style, { left: fr.l + "px", top: fr.t + "px", width: fr.w + "px", right: "auto" }); from.classList.add("tx-out");
    const big = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(1.04)" }], small = [{ opacity: 0, transform: "scale(.92)" }, { opacity: 1, transform: "none" }], E = "cubic-bezier(.2,.8,.2,1)";
    if (!back) { from.animate(big, { duration: 160, easing: "ease-in", fill: "both" }); to.animate(small, { duration: 260, delay: 160, easing: E, fill: "both" }); }
    else { from.animate(small.slice().reverse(), { duration: 160, easing: "ease-in", fill: "both" }); to.animate(big.slice().reverse(), { duration: 260, delay: 160, easing: E, fill: "both" }); }
    setTimeout(() => { from.hidden = true; from.classList.remove("tx-out"); from.style.cssText = ""; from.getAnimations().forEach(a => a.cancel()); window.scrollTo(0, 0); }, 160);
    setTimeout(() => { to.getAnimations().forEach(a => a.cancel()); busy = false; }, 430);
  };
  const next = () => { hist.push(cur);
    if (cur === "freq") return go("bg");
    if (cur === "bg") return go(A.bg === 0 ? "bg-cn" : A.bg === 1 ? "bg-en" : A.bg === 2 ? "bg-ot" : "stage");
    if (cur.startsWith("bg-")) return go("stage");
    if (cur === "stage") return go("exam");
    if (cur === "exam") return A.exam ? go("t-" + A.exam) : finish();
    finish(); };
  const pick = b => { b.classList.add("on"); const k = $(".onb-k", b); if (k) { k.dataset.l = k.textContent; k.textContent = "✓"; } vib(10); };
  let skT = 0; const sk = $("#m-skip");
  const skOpen = () => { clearTimeout(skT); sk.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => sk.classList.add("on"))); };
  const skClose = after => { sk.classList.remove("on"); skT = setTimeout(() => { sk.hidden = true; after?.(); }, 260); };
  V().onclick = e => {
    if (e.target.closest("#m-skip")) { if (e.target.closest("#sk-yes")) skClose(finish); else if (e.target.closest("#sk-no") || e.target === sk) skClose(); return; }
    if (busy) return;
    if (e.target.closest(".onb-skip")) { vib(8); skOpen(); return; }
    if (e.target.closest(".onb-back")) { const p = hist.pop(); if (p) { if (p === "exam" || p.startsWith("t-")) A.target = null; go(p, true); } return; }
    const h = e.target.closest(".ex-h"); if (h) { const x = h.closest(".ex-grp"), open = !x.classList.contains("open"); $$(".ex-grp", x.parentElement).forEach(y => y.classList.toggle("open", y === x && open)); vib(8); return; }
    const bc = e.target.closest(".chip[data-bg]"); if (bc) { bc.classList.add("on"); vib(10); A.bgSub = bc.dataset.bg; setTimeout(next, 260); return; }
    const c = e.target.closest(".chip[data-ex]"); if (c) { c.classList.add("on"); vib(10); A.exam = c.dataset.ex; A.target = null; setTimeout(next, 260); return; }
    if (e.target.closest(".tg-next")) { const k = cur.slice(2); A.target = TG[k].v[WH[k].i]; vib(10); if (oeTier(A.exam, A.target) == null) return finish(); hist.push(cur); goalFill(); return go("goal"); }
    if (e.target.closest(".goal-ok")) { vib(10); return finish(); }
    const b = e.target.closest(".onb-opt"); if (!b || b.classList.contains("ex-h")) return;
    pick(b); const lt = b.hasAttribute("data-later"), i = +b.dataset.i;
    if (cur === "freq") A.freq = lt ? null : FREQS[i];
    else if (cur === "stage") A.stage = lt ? null : i;
    else if (cur === "bg") { A.bg = lt ? null : i; A.bgSub = null; }
    else if (cur.startsWith("bg-")) A.bgSub = b.hasAttribute("data-bgo") ? $t("onclick.k0dcd4") : null;
    else if (cur === "exam") { A.exam = null; A.target = null; }
    else A.target = null;
    setTimeout(next, 260);
  };
  go("freq");
}
function onbView(g) {
  setTop(null); setTab("home"); onb.stop?.();
  if (!onb.a || onb.a.lang !== curLang) { onb.a = { lang: curLang, level: null, goals: [], exams: [], time: null, stage: null, freq: null, bg: null, bgSub: null, exam: null, target: null }; onb.step = 0; }
  const A = onb.a, L = curLang, Lz = LANG_ZH[L];
  document.body.dataset.page = onb.step === 0 ? "hello" : "onb"; applyChrome();
  if (onb.step === 0) { helloView(g); return; }
  if (L === "en") { onbEnView(g); return; } // #154 定稿：英语走新引导
  const opt = (i, t, sub, sel, extra = "") => `<button class="onb-opt${sel ? " on" : ""}" data-i="${i}" ${extra}><span class="onb-k">${sel && onb.step === 2 ? "✓" : "ABCDEFG"[i]}</span><span class="grow"><b>${esc(t)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span></button>`;
  const N = onbSteps(L); // 英语多一题：词频标准（创始人 2026-12-17）
  const head = `<div class="onb-top">${onb.step > 1 ? `<button class="icon-btn onb-back" aria-label="${$t("head.k0hk66")}">‹</button>` : "<span></span>"}<div class="onb-bar"><div style="width:${onb.step * 100 / N}%"></div></div><button class="ghost small onb-skip">${$t("head.k0gce9")}</button></div>`;
  let body = "";
  if (onb.step === 1) body = `<h2>${$t("onbView.k04rgm", { Lz })}</h2>${ONB_LEVELS.map(([t, s], i) => opt(i, t, typeof s === "string" ? s : s[L], A.level === i)).join("")}`;
  else if (onb.step === 2) body = `<h2>${$t("onbView.k0v9zs", { Lz })}</h2><p class="muted small">${$t("onbView.k0pw0g")}</p>${ONB_GOALS.map(([k, t, s], i) => opt(i, t, s, A.goals.includes(k)) + (k === "exam" && A.goals.includes("exam") ? `<div class="onb-exams">${onbExams(L).map(x => { const id = exId(L, x); return `<button class="chip${A.exams.includes(id) ? " on" : ""}" data-ex="${esc(id)}">${esc(x[1])}</button>`; }).join("")}</div>` : "")).join("")}<button id="onb-next" class="big">${$t("onbView.k04nmr")}</button>`;
  else if (onb.step === 3) body = `<h2>${$t("onbView.k0chxb")}</h2>${ONB_TIME.map(([n, t, s], i) => opt(i, t, s, A.time === n)).join("")}`;
  else if (onb.step === 4) body = `<h2>${$t("onbView.k1dh5q")}</h2>${ONB_STAGE.map((t, i) => opt(i, t, "", A.stage === i)).join("")}`;
  else body = `<h2>${$t("onbView.freq")}</h2>${FREQS.map((k, i) => opt(i, FREQ_ONB[k][0], FREQ_ONB[k][1], A.freq === k)).join("")}`;
  // 每题最后一项「以后再说」：不回答这一题，直接到下一题（#121）
  const later = opt(onb.step === 1 ? ONB_LEVELS.length : onb.step === 2 ? ONB_GOALS.length : onb.step === 3 ? ONB_TIME.length : onb.step === 4 ? ONB_STAGE.length : FREQS.length, $t("later.k0cots"), "", false, "data-later").replace('class="onb-opt', 'class="onb-opt onb-later');
  if (onb.step === 2) body = body.replace('<button id="onb-next"', later + '<button id="onb-next"'); else body += later;
  V().innerHTML = `<div class="onb">${head}${body}</div>`;
  const next = () => { if (onb.step >= N) return onbFinish(g); onb.step++; onbView(g); };
  const clear = () => { if (onb.step === 1) A.level = null; if (onb.step === 2) { A.goals = []; A.exams = []; } if (onb.step === 3) A.time = null; if (onb.step === 4) A.stage = null; if (onb.step === 5) A.freq = null; };
  // 右上「跳过」：跳过全部问题，直接进主页（已答的照用，没答的按默认）
  $(".onb-skip").onclick = () => onbFinish(g);
  $(".onb-back")?.addEventListener("click", () => { onb.step--; onbView(g); });
  V().onclick = e => {
    const ex = e.target.closest("[data-ex]"); if (ex) { const k = ex.dataset.ex; A.exams = A.exams.includes(k) ? A.exams.filter(x => x !== k) : [...A.exams, k]; ex.classList.toggle("on"); return; }
    const b = e.target.closest(".onb-opt"); if (!b) return; const i = +b.dataset.i;
    if (b.hasAttribute("data-later")) { clear(); b.classList.add("on"); setTimeout(next, 120); return; }
    if (onb.step === 1) { A.level = i; setTimeout(next, 120); }
    else if (onb.step === 2) { const k = ONB_GOALS[i][0]; A.goals = A.goals.includes(k) ? A.goals.filter(x => x !== k) : [...A.goals, k]; if (k === "exam" && !A.goals.includes("exam")) A.exams = []; onbView(g); }
    else if (onb.step === 3) { A.time = ONB_TIME[i][0]; setTimeout(next, 120); }
    else if (onb.step === 4) { A.stage = i; setTimeout(next, 120); }
    else { A.freq = FREQS[i]; setTimeout(next, 120); }
    b.classList.add("on");
  };
  $("#onb-next")?.addEventListener("click", next);
}
// 答案 → 默认设置：选了考试按（第一个选的）考试推荐词库，没选按基础；每轮按每天时间；全部跳过用默认（英语中考、每轮 10），不标「按你的回答推荐」
function onbFinish(g) {
  const A = onb.a, L = curLang;
  const exam = L === "en" ? null : A.goals.includes("exam") ? A.exams.map(onbExamId).find(Boolean) : null; // 英语不再按答案推荐词库（#154）
  const tag = exam || (L !== "en" && A.level != null ? ONB_LEVEL_BOOK[L][A.level] : null);
  const rec = !!tag || A.time != null;
  const book = bookById("tag:" + (tag || ONB_DEFAULT_BOOK[L])) ? "tag:" + (tag || ONB_DEFAULT_BOOK[L]) : DEF_BOOK[L];
  const freq = L === "en" && A.freq ? { freq: A.freq } : {}; // 没选（以后再说、跳过）不写，按默认 FREQ_DEF
  // 英语（#154）：考试 + 目标分数定词频上限默认档（现在只有雅思、雅思 G 类、托福有对照）；没选考试按学习阶段（初中及以下 → 中考高分档，高中 → 高考高分档）；其他照旧（比词汇量高一档）
  const hiOf = ex => OE_TIER[ex].at(-1); // 没选考试：初中及以下 = 中考「冲刺高分」，高中 = 高考「冲刺高分」
  const capI = L !== "en" ? null : A.exam ? oeTier(A.exam, A.target) : A.stage === 0 ? hiOf("zk") : A.stage === 1 ? hiOf("gk") : null;
  const en = L === "en" ? { bg: A.bg, bgSub: A.bgSub, exam: A.exam, target: A.target, capI, capV: 2 } : {};
  setConf({ book, round: L === "en" ? 7 : A.time || 10, r7: 1, ...freq, onb: { v: 1, book, level: A.level, goals: A.goals, exams: A.exams, time: A.time, stage: A.stage, freq: A.freq || null, ...en, rec, at: Date.now() } });
  if (freq.freq && freqStale()) freqReset();
  onb.a = null; onb.step = 0;
  if (g === view.gen) replaceHash("#/");
}

// ---------- 词汇量测试 V2.1（#94，vocab-test-v21.js）：基础 / 进阶 / 词库测试 ----------
// 每题释义四选一 +「不确定」「不认识」，不出假词、不自评（英语加 VST 式短句；日语有汉字的词随机出读音题或意思题，只考一道）。
// 中途离开不保留进度（T-30）：每次进来都从头开始。可信度低时不出结果、继续加题，到上限仍低就请用户重测（T-31）。
// 完成时一次写入一条 wgv 记录（v:3，只写一次）；进阶测试和词库测试的结果用于按测验结果去除（三档）和学新词选词（#75）。
const TEST_KINDS = { basic: $t("TEST_KINDS.k0odp9"), adv: $t("TEST_KINDS.k0idg1"), book: $t("TEST_KINDS.k1svkw") };
const TEST_SEC = 4.7; // 说明里的预计用时：每题平均约 4.7 秒（创始人 Demo 作答：答题平均约 3.5 秒，限时 6.5 秒内，加对错反馈 0.8～1.5 秒）
const TEST_DESC = { basic: $t("TEST_DESC.k1crpw"), adv: $t("TEST_DESC.k1edn4") };
// ---------- 词汇量测试介绍（#120，先只英语）：第一次点「词汇量测试」直接打开 8 页介绍（2026-12-16 第二版）；右上「跳过」；最后一页直接选基础测试或进阶测试 ----------
// 照设计师试玩页（设计规格/词汇量测试介绍/）。看过介绍记在本机 wg_vt_intro（按语言）。卡片不设成滚动容器（会吃掉横滑），只有最后一页放不下时可以上下滚
const VT_INTRO_KEY = "wg_vt_intro";
const vtIntroOn = () => curLang === "en";
const vtIntroSeen = () => !!readLS(VT_INTRO_KEY)[curLang];
const vtChar = (style = "") => `<div class="vti-char"${style ? ` style="${style}"` : ""}></div>`;
const VT_PAGES = [
  { t: $t("VT_PAGES.k0ivio"), ill: `<div class="vti-ill"><div class="q1"><div class="w">reject</div><div class="s">She <b>rejected</b> the offer.</div><div class="os"><div class="o">${$t("VT_PAGES.k1obf0")}</div><div class="o" data-ok>${$t("VT_PAGES.k1qrnt")}</div><div class="o">${$t("VT_PAGES.k18qj6")}</div><div class="o">${$t("VT_PAGES.k0k76o")}</div></div><div class="ex"><span>${$t("VT_PAGES.k046iw")}</span><span>${$t("VT_PAGES.k11xa5")}</span></div></div><div class="finger"></div></div>`,
    b: `<p>${$t("VT_PAGES.k16v3s")}</p><p>${$t("VT_PAGES.k1nsku")}</p>`, s: "Nation &amp; Beglar, 2007" },
  { t: $t("VT_PAGES.k0hbxx"), ill: `<div class="vti-ill"><div class="fam"><svg width="100%" height="100%"><line x1="50%" y1="50%" x2="18%" y2="22%"/><line x1="50%" y1="50%" x2="82%" y2="22%"/><line x1="50%" y1="50%" x2="18%" y2="78%"/><line x1="50%" y1="50%" x2="82%" y2="78%"/></svg><span class="n c" style="left:50%;top:50%">reject</span><span class="n" style="left:18%;top:22%">rejects</span><span class="n" style="left:82%;top:22%">rejected</span><span class="n" style="left:18%;top:78%">rejecting</span><span class="n" style="left:82%;top:78%">rejection</span><span class="cap">${$t("VT_PAGES.k0tp72")}</span></div></div>`,
    b: `<p>${$t("VT_PAGES.k1s4z1")}</p><p>${$t("VT_PAGES.k1j381")}</p>`, s: "Nation, 2017" },
  { t: $t("VT_PAGES.k0odp9"), ill: `<div class="vti-ill"><div class="ad"><div class="ax"><span>${$t("VT_PAGES.k13sxv")}</span><span>12</span><span>${$t("VT_PAGES.k1wcfr")}</span></div><div class="band">${$t("VT_PAGES.k1hqgi")}</div><svg><polyline points=""/></svg></div></div>`,
    b: `<p>${$t("VT_PAGES.k19thw")}</p><p>${$t("VT_PAGES.k18trj")}</p>` },
  { t: $t("VT_PAGES.k0idg1"), ill: `<div class="vti-ill"><div class="lvs"><div class="lv sp"><span>${$t("VT_PAGES.k0g7ke")}</span><b><i class="y">✓</i><i class="y">${$t("VT_PAGES.k1kyq9")}</div><div class="lv"><span>${$t("VT_PAGES.k1gufd")}</span><b><i class="y">✓</i><i class="y">✓</i><i class="y">✓</i></b></div><div class="lv"><span>${$t("VT_PAGES.k0ifo3")}</span><b><i class="y">✓</i><i class="y">✓</i><i class="y">✓</i></b></div><div class="lv"><span>${$t("VT_PAGES.k1x6o3")}</span><b><i class="y">✓</i><i class="n">✗</i><i class="y">✓</i><i class="y">✓</i><i class="y">✓</i></b></div><div class="lv"><span>${$t("VT_PAGES.k1xrfd")}</span><b><i class="n">✗</i><i class="y">✓</i><i class="n">✗</i><i class="n">✗</i><i class="y">✓</i></b></div><div class="lv"><span>${$t("VT_PAGES.k0bxzg")}</span><b><i class="n">✗</i><i class="n">✗</i><i class="n">✗</i></b></div><div class="lv"><span>${$t("VT_PAGES.k0ua1a")}</span><b><i class="n">✗</i><i class="n">✗</i><i class="n">✗</i></b></div><div class="end">${$t("VT_PAGES.k08893")}</div></div></div>`,
    b: `<p>${$t("VT_PAGES.k0zom7")}</p><p>${$t("VT_PAGES.k1s8ny")}</p>` },
  { t: $t("VT_PAGES.k1tc8b"), ill: `<div class="vti-ill sm"><div class="ty"><div class="r"><span>${$t("VT_PAGES.k1oty7")}</span><i data-w="19%">${$t("VT_PAGES.k1lwuc")}</div><div class="r"><span>${$t("VT_PAGES.k1gwn8")}</span><i data-w="26%">${$t("VT_PAGES.k03gfy")}</div></div></div>`,
    b: `<div class="cmp"><span></span>${$t("VT_PAGES.k1mpef")}<span>${$t("VT_PAGES.k115br")}</span><div>${$t("VT_PAGES.k02hao")}</div><div>${$t("VT_PAGES.k0cbnj")}</div><span>${$t("VT_PAGES.k0q9h2")}</span><div>${$t("VT_PAGES.k1vmfd")}</div><div>${$t("VT_PAGES.k0xncp")}</div><span>${$t("VT_PAGES.k1acco")}</span><div>${$t("VT_PAGES.k1gr7f")}</div><div>${$t("VT_PAGES.k1lhee")}</div></div><p>${$t("VT_PAGES.k1q79k")}</p>` },
  { t: $t("VT_PAGES.k1eork"), ill: `<div class="vti-ill"><div class="hon"><div class="who"><span class="td"><i></i><i></i><i></i></span><div class="think">${$t("VT_PAGES.k03jen")}</div>${vtChar()}</div><div class="qa"><div class="os"><div class="o">${$t("VT_PAGES.k1obf0")}</div><div class="o">${$t("VT_PAGES.k1qrnt")}</div><div class="o">${$t("VT_PAGES.k18qj6")}<svg class="mk x" viewBox="0 0 100 40" preserveAspectRatio="none"><path d="M14 8 L86 32 M86 8 L14 32"/></svg></div><div class="o">${$t("VT_PAGES.k0k76o")}</div></div><div class="ex"><span>${$t("VT_PAGES.k046iw")}</span><span>${$t("VT_PAGES.k11xa5")}<svg class="mk c" viewBox="0 0 100 40" preserveAspectRatio="none"><path d="M52 4 C84 2 98 14 94 24 C88 38 22 40 8 28 C0 18 16 4 46 5"/></svg></span></div></div></div></div>`,
    b: `<p>${$t("VT_PAGES.k1hthy")}</p><p>${$t("VT_PAGES.k0xe81")}</p>` },
  { t: $t("VT_PAGES.k00sjj"), ill: `<div class="vti-ill"><div class="res"><div class="bars"><i data-h="92%"></i><i data-h="88%"></i><i data-h="80%"></i><i data-h="64%"></i><i data-h="40%"></i><i data-h="18%"></i><i data-h="6%"></i></div><div class="sum"><div class="num">5,200</div><div class="lvl">${$t("VT_PAGES.k1b70m")}</div><div class="add">${$t("VT_PAGES.k0mjgl")}</div></div></div></div>`,
    b: `<p>${$t("VT_PAGES.k1vhjr")}</p><p>${$t("VT_PAGES.k072dw")}</p><p>${$t("VT_PAGES.k1sre1")}</p>` },
  { t: $t("VT_PAGES.k00hgp"), ill: `<div class="vti-ill ill6">${vtChar()}</div>`,
    b: `<div class="vti-pick">${$t("VT_PAGES.k1e65u")}<p>${TEST_DESC.basic}</p><button class="big" data-m="basic">${$t("VT_PAGES.k0need")}</button></div><div class="vti-pick">${$t("VT_PAGES.k1ah6j")}<p>${TEST_DESC.adv}</p><button class="big" data-m="adv">${$t("VT_PAGES.k1nphm")}</button></div>` },
];
// 翻页音（#128 例外，创始人 2026-12-16 要留）：A「纸页轻刷」（带通噪声 0.14s，2400→900 Hz，Q 1.2，峰值 0.09，安卓震动 6ms），跟音效音量
function pageSnd() {
  try {
    if (navigator.vibrate) try { navigator.vibrate(6); } catch {}
    const vol = (settings.soundVolume ?? 30) / 30, AC = window.AudioContext || window.webkitAudioContext;
    window.__sfx = (window.__sfx || []).concat("page");
    if (!vol || !AC) return;
    audioCtx ||= new AC();
    const run = () => {
      const a = audioCtx, t = a.currentTime + 0.005, dur = 0.14, len = Math.ceil(a.sampleRate * dur);
      const n = a.createBufferSource(), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      n.buffer = buf; const f = a.createBiquadFilter(); f.type = "bandpass"; f.Q.value = 1.2;
      f.frequency.setValueAtTime(2400, t); f.frequency.exponentialRampToValueAtTime(900, t + dur);
      const g = a.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.09 * vol, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      n.connect(f); f.connect(g); g.connect(a.destination); n.start(t); n.stop(t + dur + 0.02);
    };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
let closeVtIntro = null;
function openVtIntro() {
  if (closeVtIntro) return;
  writeLS(VT_INTRO_KEY, { ...readLS(VT_INTRO_KEY), [curLang]: 1 });
  const rm = reduceMotion(), N = VT_PAGES.length;
  const el = document.createElement("div"); el.id = "vt-intro"; el.className = "vti" + (rm ? " still" : ""); el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", $t("openVtIntro.k0pxth"));
  el.innerHTML = `<div class="vti-head">${$t("openVtIntro.k10v0s")}<button class="vti-skip" id="vi-skip">${$t("openVtIntro.k0gce9")}</button></div>\n    <div class="vti-vp" id="vi-vp"><div class="vti-track" id="vi-track">${VT_PAGES.map(p => `<div class="vti-slide"><div class="vti-sc">${p.ill}<h2>${p.t}</h2>${p.b}${p.s ? `<div class="src">${$t("openVtIntro.k0p1au", { s: p.s })}</div>` : ""}</div></div>`).join("")}</div></div>\n    <div class="vti-foot"><div class="vti-dots">${VT_PAGES.map(() => "<i></i>").join("")}</div><div class="vti-nav"><button class="ghost" id="vi-prev">${$t("openVtIntro.k0mtyn")}</button><button class="big" id="vi-next">${$t("openVtIntro.k1yw31")}</button></div></div>`;
  document.body.append(el); document.body.classList.add("vti-open");
  const vp = $("#vi-vp", el), track = $("#vi-track", el);
  let idx = 0, AT = [];
  const T = (f, ms) => AT.push(setTimeout(f, rm ? 0 : ms));
  const loop = (f, ms) => { if (!rm) T(f, ms); };
  const anims = [
    s => { const f = $(".finger", s), ok = $("[data-ok]", s); ok.classList.remove("ok"); f.style.transition = "none"; f.style.left = "70%"; f.style.top = "120%";
      if (rm) { ok.classList.add("ok"); return; }
      T(() => { f.style.transition = ""; f.style.left = "76%"; f.style.top = "40%"; }, 500); T(() => f.classList.add("tap"), 1300); T(() => { f.classList.remove("tap"); ok.classList.add("ok"); }, 1450); T(() => { f.style.top = "120%"; }, 2300); loop(() => anims[0](s), 4200); },
    s => { T(() => s.classList.add("go"), 250); if (!rm) { T(() => s.classList.remove("go"), 4200); loop(() => anims[1](s), 4800); } },
    s => { const ad = $(".ad", s); $$(".pt", ad).forEach(p => p.remove()); const band = $(".band", ad), pl = $("polyline", ad); band.style.opacity = 0; pl.setAttribute("points", "");
      const seq = [[0.88, 1], [0.72, 1], [0.55, 1], [0.38, 0], [0.47, 1], [0.42, 0], [0.48, 1], [0.45, 0]], W = ad.clientWidth, H = ad.clientHeight, pts = [];
      seq.forEach(([y, ok], k) => T(() => { const x = (k + 0.5) / seq.length * W, yy = y * H; const p = document.createElement("span"); p.className = "pt " + (ok ? "y" : "n") + (rm ? " on" : ""); p.textContent = ok ? "✓" : "✗"; p.style.left = x + "px"; p.style.top = yy + "px"; ad.append(p); if (!rm) requestAnimationFrame(() => p.classList.add("on")); pts.push(x + "," + yy); pl.setAttribute("points", pts.join(" ")); }, 300 + k * 420));
      T(() => { band.style.opacity = 1; }, 300 + seq.length * 420); loop(() => anims[2](s), 300 + seq.length * 420 + 2600); },
    s => { const rs = $$(".lv", s), e = $(".end", s); $$(".lv i", s).forEach(i => i.classList.remove("on")); rs.forEach(r => r.classList.remove("on")); e.classList.remove("on");
      let t = 300; rs.forEach(r => { T(() => r.classList.add("on"), t); $$("i", r).forEach((i, k) => T(() => i.classList.add("on"), t + 120 + k * 110)); t += 260 + $$("i", r).length * 110; });
      T(() => e.classList.add("on"), t + 100); loop(() => anims[3](s), t + 2600); },
    s => { const bars = $$(".ty i", s); bars.forEach(b => { b.style.width = 0; }); $$(".ty .r", s).forEach((r, k) => { r.style.transitionDelay = (rm ? 0 : k * 0.15) + "s"; }); T(() => s.classList.add("go"), 150);
      T(() => bars.forEach(b => { b.style.width = b.dataset.w; }), 500); if (!rm) { T(() => { s.classList.remove("go"); bars.forEach(b => { b.style.width = 0; }); }, 4600); loop(() => anims[4](s), 5200); } },
    s => { const th = $(".think", s), dots = $$(".td i", s), x = $(".x path", s), c = $(".c path", s);
      [x, c].forEach(p => { p.style.transition = "none"; p.style.strokeDashoffset = 260; }); th.style.opacity = 0; th.style.transform = "scale(.6)"; dots.forEach(d => { d.style.opacity = 0; });
      dots.forEach((d, k) => T(() => { d.style.opacity = 1; }, 400 + k * 220)); T(() => { th.style.opacity = 1; th.style.transform = "none"; }, 1100);
      T(() => { x.style.transition = ""; c.style.transition = ""; x.style.strokeDashoffset = 0; }, 2000); T(() => { c.style.strokeDashoffset = 0; }, 2800); loop(() => anims[5](s), 6000); },
    s => { const bs = $$(".res .bars i", s), sm = $(".res .sum", s); bs.forEach(b => { b.style.height = 0; }); sm.classList.remove("on");
      bs.forEach((b, k) => T(() => { b.style.height = b.dataset.h; }, 300 + k * 120)); T(() => sm.classList.add("on"), 300 + bs.length * 120 + 200); loop(() => anims[6](s), 300 + bs.length * 120 + 3800); },
  ];
  const go = (i, anim = true) => {
    idx = Math.max(0, Math.min(N - 1, i)); const W = vp.clientWidth;
    track.style.transition = anim && !rm ? "transform .38s cubic-bezier(.2,.9,.3,1.05)" : "none"; track.style.transform = `translateX(${-idx * W}px)`;
    $$(".vti-slide", el).forEach((s, j) => s.classList.toggle("cur", j === idx)); $$(".vti-dots i", el).forEach((d, j) => d.classList.toggle("on", j === idx));
    $("#vi-prev", el).disabled = idx === 0; $("#vi-next", el).style.visibility = idx === N - 1 ? "hidden" : "visible";
    AT.forEach(clearTimeout); AT = []; const sl = $$(".vti-slide", el), cur = idx; sl.forEach(x => x.classList.remove("go"));
    // 等翻页滑动结束（380ms）再开始，先强制算一遍样式（同主页介绍卡，设计师 12-18：手机上第一遍只有声没动画）
    sl[cur].querySelectorAll("*").forEach(e => getComputedStyle(e).transform); void sl[cur].offsetWidth;
    if (anim && !rm) AT.push(setTimeout(() => { if (idx === cur) anims[cur]?.(sl[cur]); }, 380)); else anims[cur]?.(sl[cur]);
  };
  const turn = i => { if (i < 0 || i >= N || i === idx) return go(idx); go(i); pageSnd(); };
  let rel = null, closed = false;
  const close = (fromBack = false) => {
    if (closed) return; closed = true; AT.forEach(clearTimeout); closeVtIntro = null; removeEventListener("resize", onResize);
    document.body.classList.remove("vti-open"); if (!fromBack) rel?.();
    if (rm) el.remove(); else { el.classList.add("out"); setTimeout(() => el.remove(), 380); }
  };
  closeVtIntro = close;
  rel = trackSheet(() => close(true)); // 系统返回只关介绍，留在测试选择页
  const onResize = () => go(idx, false); addEventListener("resize", onResize);
  $("#vi-skip", el).onclick = () => close();
  $("#vi-prev", el).onclick = () => turn(idx - 1);
  $("#vi-next", el).onclick = () => turn(idx + 1);
  el.addEventListener("click", e => { const b = e.target.closest("button[data-m]"); if (!b) return; const m = b.dataset.m; close(); replaceHash("#/test/" + m); });
  // 跟手滑动：横向超过 18% 宽度翻页，否则弹回；首末页拖动阻尼 1/3
  let sx = null, sy = 0, dx = 0, lock = null, W = 0;
  vp.addEventListener("pointerdown", e => { sx = e.clientX; sy = e.clientY; dx = 0; lock = null; W = vp.clientWidth; });
  vp.addEventListener("pointermove", e => {
    if (sx == null) return; const x = e.clientX - sx, y = e.clientY - sy;
    if (lock == null && (Math.abs(x) > 8 || Math.abs(y) > 8)) lock = Math.abs(x) > Math.abs(y) ? "x" : "y";
    if (lock !== "x") return; dx = x; if ((idx === 0 && dx > 0) || (idx === N - 1 && dx < 0)) dx /= 3;
    track.style.transition = "none"; track.style.transform = `translateX(${-idx * W + dx}px)`;
  });
  const end = () => { if (sx == null) return; sx = null; if (lock !== "x") return; if (dx < -W * 0.18) turn(idx + 1); else if (dx > W * 0.18) turn(idx - 1); else go(idx); };
  vp.addEventListener("pointerup", end); vp.addEventListener("pointercancel", end);
  requestAnimationFrame(() => { el.classList.add("on"); go(0, false); });
}
const noTestKey = () => lsKey("wg_notest", curLang, ownerKey()); // 选了「跳过」：不测直接学习
const testReady = () => true; // 词汇量测试入口已去掉（创始人 2026-12-17，改由单词go 边做边测）：不再要求先测试 // 走过新语言引导（#104）：不要求先测试
let test = null;
// 没做过基础测试的人点进阶 → 先做基础（创始人 2026-12-17）：advWant = 刚在提示页点了「开始基础测试」；advNext = 这样做完的那次基础测试，它的结果页主按钮是「继续进阶测试」
let advWant = false, advNext = null;
// 题库（每种语言一份）：英语 = BNC/COCA 词族的词头（data/en-families.json，做测试或排学新词顺序时才下载）；日语韩语 = 测评总体里的词
const banks = {}; const bankPromises = {};
const fnv = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };
function loadBank(L = curLang) {
  if (banks[L]) return Promise.resolve(banks[L]);
  return bankPromises[L] ||= (async () => {
    const dict = await loadDict(L).then(() => dicts[L]);
    let items, rep = null, levelN = null;
    if (L === "en") {
      const r = await fetch(`data/en-families.${dict.freq}.json`); if (!r.ok) throw new Error($t("loadBank.k08yrp") + r.status + "）");
      const F = await r.json(); rep = F.rep || {}; levelN = F.levelN || null;
      items = F.fam.map(f => ({ w: f[0], r: f[1], pos: f[5], sense: f[6], sent: f[7], frame: f[8], d: f[9] ? [f[9], f[10], f[12] || []] : null, leak: f[11] ? 1 : 0, nv: f[13] ? 1 : 0 })); // nv = 不计词汇量的词（摸底不出、算词汇量不用它的作答，学习词照常出；见 go-algo.js）
    } else {
      const ws = dict.pools.flat().map(w => dict.byWord.get(w)).filter(Boolean).sort((a, b) => a.rank - b.rank);
      items = ws.map((e, i) => { const h = String(e.w).split(L === "ja" ? "|" : "#")[0];
        return { w: e.w, r: i + 1, pos: e.pos, sense: (e.mean || "").split("\n")[0], read: L === "ja" && !e.hz && e.ph && HAN.test(h) ? e.ph : "" }; }).filter(x => x.sense);
    }
    if (!items.length) throw new Error($t("loadBank.k18whj"));
    const bank = V21.makeBank(items, levelN); bank.hash = fnv(items.map(x => x.w + ":" + x.r).join("|"));
    bank.itemOf = L === "en" ? (w => bank.by.get(rep[w] || w) || null) : (w => bank.by.get(w) || null);
    if (dicts[L] !== dict) return bank; // 下载期间换了词频：这份题库不留
    return (banks[L] = bank);
  })().catch(e => { delete bankPromises[L]; throw e; });
}
const bankNow = () => banks[curLang] || null;
// 「按教育体系分段」：词所在的最低一级考试标签（没有标签的排最后）
const eduGroup = w => { const t = dict.byWord.get(w)?.tags || 0; for (let i = 0; i < 16; i++) if (t & (1 << i)) return i; return 99; };
// 记录（wgv v:3）
// 英语只算当前词频下的记录（换词频后重新摸底，创始人 2026-12-17）；加这个选项之前的记录算默认的英美平均
const v3Tests = (L = curLang) => { const pre = idOf("wgv", L, ""), f = L === "en" ? freqNow() : null; return all("wgv").filter(it => it.id.startsWith(pre) && it.data?.v === 3 && Number.isFinite(it.data.est) && (!f || (it.data.freq || FREQ_DEF) === f)).map(it => it.data).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0) || String(b.testId).localeCompare(String(a.testId))); };
const bookHash = id => fnv(bookWords(id).join("\n"));
// 记录 → scorer 用的完整结果（段的范围、词库测试的单位归属按当前词库重算；词库变了就不能用）
function recFull(rec, anyBank = false) {
  const bank = bankNow(); if (!bank || (rec.bank !== bank.hash && !(anyBank && rec.kind !== "book"))) return null; // anyBank：题库换过也沿用（只用于判断认识哪些词：每级的认识率新旧题库对得上；词库测试按具体词分组，不能沿用）
  const rows = t => String(t || "").split("\n").filter(Boolean).map(l => { const [w, o, t] = l.split("\t"); return [w, +o, +t]; });
  const out = { ...rec, segs: rec.segs.map(([N, p, sd], i) => ({ a: i * V21.SEG + 1, b: (i + 1) * V21.SEG, N, p, sd })), log: [...rows(rec.pre), ...rows(rec.obs)] }; // pre = 进阶算进来的基础测试作答（结果是连它们一起算的）
  if (rec.kind === "book") {
    if (!bookById(rec.book) || bookHash(rec.book) !== rec.bh) return null;
    out.units = rec.units.map(([last, N, p]) => ({ last, N, p }));
    out.unitOfItem = Object.fromEntries(V21.bookUnits(bookWords(rec.book), bank.itemOf, rec.grouped ? eduGroup : null).entries());
  }
  return out;
}
const RECENT = 30 * 86400000;
const REUSE = RECENT; // 进阶把这段时间内做完的基础测试的题算进来（创始人 2026-12-17 定 30 天内，和基础结果的有效期一样）
// 一本词库能用的结果：这本词库最近的词库测试；没有就用最近的进阶测试（都要 30 天内、题库没变）
function basisFor(bookId) {
  const bank = bankNow(); if (!bank) return null; const now = Date.now();
  for (const r of v3Tests()) {
    if (now - (r.completedAt || 0) > RECENT || r.bank !== bank.hash) continue;
    if (r.kind === "book" && r.book === bookId) { const f = recFull(r); if (f) return f; }
    if (r.kind === "adv") return recFull(r);
  }
  return null;
}
function testRec(cur, res) {
  const ri = V21.reuseInfo(cur.T), line = ([w, o, t]) => w + "\t" + o + "\t" + t; // 进阶算进了基础测试的题：obs 只存进阶自己出的题，基础的那些另存 pre（不在作答情况里显示）
  return { ...(ri ? { pv: ri, base: cur.baseId || null, pre: V21.preLog(cur.T).map(line).join("\n") } : {}), v: 3, testId: cur.testId, kind: cur.kind, alg: V21.ALGORITHM, bank: cur.bank.hash, ...(curLang === "en" ? { freq: freqNow() } : {}), book: cur.book || null, bh: cur.book ? bookHash(cur.book) : null, grouped: !!cur.grouped,
    startedAt: cur.startedAt, completedAt: Date.now(), est: res.est, lo: res.lo, hi: res.hi, total: res.total,
    segs: res.segs.map(s => [s.N, s.p, s.sd, s.F, s.n]) /* 第 5 项 = 这一级出过几题（0 = 推算；旧记录没有这一项） */, units: res.units ? res.units.map(u => [u.last, u.N, u.p]) : null, th: res.th, cv: res.cv,
    guess: res.guess, fast: res.fastShare, n: res.n, used: res.used, unsure: res.unsure, sec: res.sec,
    obs: V21.ownLog(cur.T).map(([w, o, t]) => { const x = cur.ansX?.[w], cl = v => String(v ?? "").replace(/[\t\n]/g, " "); return cl(w) + "\t" + o + "\t" + t + (x ? "\t" + cl(x.m) + "\t" + cl(x.c) + "\t" + (x.r || "") + (x.to ? "\t1" : "") : ""); }).join("\n") }; // 第 4～6 列（#136）：正确意思、答错时选的、词频名次
}
// 词库测试接着进阶测试：把进阶测试的作答还原成测验状态
function prevFrom(rec, bank) {
  const P = { ans: new Map(), log: [], n: 0, unsure: 0, fast: 0, sec: 0, wrong: 0, nopick: 0 };
  for (const [w, o, t] of rec.log) { if (P.ans.has(w)) continue; P.ans.set(w, V21.catOf(bank.by.get(w), o)); P.log.push([w, o, t]); P.n++; P.sec += t; if (o === 2) P.unsure++; if (o === 1) P.wrong++; if (o >= 2) P.nopick++; if (t < V21.OPT.fastSec) P.fast++; }
  return P;
}
async function testView(g, arg) {
  setTop("#/"); setTab("home");
  if (!(await needDict(g))) return;
  if (dict.missing) { V().innerHTML = `<div class="card hero center">${mascot()}<h2>${$t("testView.k0yt5v")}</h2></div>`; return; }
  const [kind, bid0] = String(arg || "").split("/"); const bid = bid0 ? decodeURIComponent(bid0) : null;
  if (kind === "done" || kind === "result") { // 测完：作答情况 → 结果页（#136）；主页明细里也能看最近一次
    document.body.classList.remove("studying"); test = null;
    const rec = v3Tests().find(r => r.testId === bid); if (!rec) { replaceHash("#/"); return; }
    if (kind === "result") { setTop("#/", $t("testView.k1caht")); showTestResult(rec); return; }
    setTop("#/", $t("testView.k01szd")); await answersView(g, rec); return;
  }
  if (kind !== "done" && kind !== "result") { replaceHash("#/go"); return; } // 词汇量测试入口已去掉（创始人 2026-12-17）：其他测试地址都去单词go
  if (!TEST_KINDS[kind]) {
    document.body.classList.remove("studying"); test = null;
    // 测试选择页（#120）：基础测试、进阶测试各一张卡；英语底部「查看测试介绍」，第一次进来直接打开介绍。不保留进度（T-30），没有「继续」
    setTop("#/", $t("testView.k1caht"));
    // 和介绍最后一页「开始测试」同一个样子（创始人 2026-12-16）
    V().innerHTML = `<div class="vti-sc vt-sel"><div class="vti-ill ill6">${vtChar()}</div><h2>${$t("testView.k00hgp")}</h2>\n      ${["basic", "adv"].map(k => `<div class="vti-pick"><b>${TEST_KINDS[k]}</b><p class="test-desc">${TEST_DESC[k]}</p><button id="t-${k}" class="big">${$t("testView.k1xsxo", { p: TEST_KINDS[k] })}</button></div>`).join("")}\n      ${vtIntroOn() ? `<button id="vt-reintro" class="link-btn">${$t("testView.k1cwzn")}</button>` : ""}</div>`;
    for (const k of ["basic", "adv"]) $("#t-" + k).onclick = () => { sfx("click"); replaceHash("#/test/" + k); };
    const ri = $("#vt-reintro"); if (ri) ri.onclick = () => openVtIntro();
    if (vtIntroOn() && !vtIntroSeen()) openVtIntro();
    return;
  }
  if (!banks[curLang]) { loading($t("testView.k1ay89")); try { await loadBank(); } catch (e) { if (g === view.gen) V().innerHTML = `<div class="card empty">${esc(e.message)}<br><button id="bank-retry" style="margin-top:12px">${$t("testView.k0lswd")}</button></div>`; $("#bank-retry")?.addEventListener("click", () => testView(view.gen, arg)); return; } if (g !== view.gen) return; }
  const bank = bankNow();
  document.body.classList.add("studying");
  if (!test || test.kind !== kind || test.lang !== curLang || test.owner !== ownerKey() || test.book !== bid) {
    const seed = (crypto.getRandomValues ? crypto.getRandomValues(new Uint32Array(1))[0] : Math.random() * 2 ** 32) >>> 0;
    const base = { kind, testId: uid() + uid(), startedAt: Date.now(), owner: ownerKey(), lang: curLang, bank, book: bid, seed, r: C.rng(seed ^ 0x9e3779b9), t0: 0 };
    if (kind === "book") {
      const b = bookById(bid); const adv = v3Tests().find(r => r.kind === "adv" && r.bank === bank.hash && Date.now() - (r.completedAt || 0) <= RECENT);
      const full = adv && recFull(adv);
      if (!b || !full) { document.body.classList.remove("studying"); V().innerHTML = `<div class="card center"><p>${$t("testView.k1yvhg")}</p><a class="btn" href="#/test/adv" style="display:block;text-align:center">${$t("testView.k0idg1")}</a></div>`; return; }
      if (!V21.bookCover(bookWords(bid), bank.itemOf)) { document.body.classList.remove("studying"); V().innerHTML = `<div class="card center"><p>${$t("testView.k1g2e6")}</p></div>`; return; }
      base.grouped = !!conf().eduSeg;
      base.T = V21.newTest(bank, "book", { seed, book: bookWords(bid), itemOf: bank.itemOf, prev: prevFrom(full, bank), groupOf: base.grouped ? eduGroup : null });
    } else { // 进阶：OPT.advFromBasic 开着且最近做过基础测试时，从「基础估计 ÷ 1000 − 3」级开始细测（更低的级每级只抽 1 题）
      const bsRec = kind === "adv" ? v3Tests().find(r => r.kind === "basic" && r.bank === bank.hash && Date.now() - (r.completedAt || 0) <= RECENT) : null, bs = V21.OPT.advFromBasic ? bsRec : null;
      // 没做过基础测试（30 天内没有基础测试结果）：先做基础测试（创始人 2026-12-17；和词库测试提示「请先完成进阶测试」同一个样子）
      if (kind === "adv" && !bsRec) { document.body.classList.remove("studying"); V().innerHTML = `<div class="card center"><p>${$t("testView.k1mfw0")}</p><button id="t-need-basic" class="big">${$t("testView.k0need")}</button></div>`;
        $("#t-need-basic").onclick = () => { sfx("click"); advWant = true; replaceHash("#/test/basic"); }; return; }
      if (kind === "adv") advNext = null;
      // 基础测试从上次结果开始（创始人 2026-12-16 晚，照百词斩）：这门语言最近一次基础或进阶测试的估计
      const last = kind === "basic" ? v3Tests().find(r => (r.kind === "basic" || r.kind === "adv") && r.bank === bank.hash && Date.now() - (r.completedAt || 0) <= RECENT) : null;
      // 进阶算进刚做的基础测试的题（创始人 2026-12-17）：REUSE 时间内做完的那次基础测试，作答还原后交给引擎（答过的词不再出、每级只补还缺的题、最多 80 题）
      const pre = bs && Date.now() - (bs.completedAt || 0) <= REUSE ? recFull(bs) : null;
      if (pre?.log.length) base.baseId = bs.testId;
      base.T = V21.newTest(bank, kind, { seed, startLv: bs ? Math.floor(bs.est / 1000) - 3 : null, midEst: bs ? bs.est : null, prev: pre?.log.length ? prevFrom(pre, bank) : null, priorEst: last ? last.est : null }); } // midEst：进阶第一轮「中间密、两边疏」的中间位置 = 基础结果（创始人 2026-12-17）
    test = base;
  }
  if (kind === "basic" && advWant) test.thenAdv = true;
  advWant = false;
  showTestItem();
}
// 英语短句里把目标词加粗（原形或变形：从词头开始的那个词）
function sentHTML(sent, w) {
  let done = false; const stem = w.length > 3 ? w.replace(/(e|y)$/, "") : w;
  return esc(sent).replace(/[A-Za-z][A-Za-z'-]*/g, t => { if (done) return t; const l = t.toLowerCase(); if (l === w || (l.startsWith(stem) && l.length - w.length <= 4)) { done = true; return `<b>${t}</b>`; } return t; });
}
// 测试进度条（#131）：已答 ÷（已答 + 预计剩余），随实际题量变：基础测试没稳定时按 30 题（过了 30 题按再 5 题）算，可信度低要加题时按上限 50 算；
// 进阶测试按 100 题、可信度低按上限 150；词库测试按本词库的题数。没测完不到头，到头就出结果
function testPct(cur) {
  const T = cur.T, K = V21.KINDS[cur.kind], used = V21.ownItems(T), low = used > 0 && V21.isLow(T);
  let E;
  if (cur.kind === "book") E = T.budget;
  else if (low) E = K.cap;
  else if (cur.kind === "basic") { E = Math.max(V21.basicTarget(T), used + (K.step || 5)); if (V21.basicFresh(T)) return smoothPct(cur, used, E - used); } // 预计题数由引擎给（V21.basicTarget）：第一次测先按 55 题、有上次结果先按 45 题，算出范围后按它离 2,000 还差多少往前推（2026-12-17「范围缩到 2,000 以内才停」）
  else if (T.vst) { const left = V21.vstLeft(T, cur.bank); if (V21.vstSmooth(T)) return smoothPct(cur, used, left); E = used + left; } // 进阶逐级测：已答 + 这一级剩下的 + 再一级
  else E = K.min;
  return Math.min(98, Math.round(used / Math.max(1, E) * 100));
}
// 预计题数会随作答变的两种测试（第一次测的基础测试、进阶「中间密、两边疏」，2026-12-17）：每答一题，把进度条剩下的那一段走掉「1 ÷ 预计还剩几题」。
// 预计准的时候就是匀速走到头；预计变了只改快慢，不往回退、也不会一下跳一大截
function smoothPct(cur, used, left) {
  const d = used - (cur.pu || 0);
  if (d > 0) { cur.pp = (cur.pp || 0) + (100 - (cur.pp || 0)) * d / (d + Math.max(1, left)); cur.pu = used; }
  return Math.min(98, Math.round(cur.pp || 0));
}
const TEST_LIMIT = 6.5; // 基础、进阶测试每题限时（秒，#141；创始人 2026-12-16 先定 5 秒，2026-12-17 改成 6.5 秒）
// 倒计时圈的颜色（#141，创始人 2026-12-17）：按已过时间从绿到黄再到红连续变化（RGB 线性），浅色、深色各一组
const TT_COL = { light: ["#1FA971", "#FFC531", "#E5484D"], dark: ["#5EE0A8", "#FFC531", "#FF7A85"] };
const ttRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const ttMix = (a, b, t) => { const x = ttRgb(a), y = ttRgb(b); return "rgb(" + x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(",") + ")"; };
const ttColAt = f => { const c = TT_COL[document.documentElement.dataset.theme === "dark" ? "dark" : "light"]; return f < 0.5 ? ttMix(c[0], c[1], f / 0.5) : ttMix(c[1], c[2], (f - 0.5) / 0.5); };
function showTestItem() {
  const cur = test; if (!cur || view.name !== "test") return;
  const bank = cur.bank;
  let it, q;
  for (;;) { // 出不了合格选项的项跳过（不计分，换一个）
    it = cur.pend || V21.next(bank, cur.T);
    if (!it) return finishTest();
    if (cur.pend) { q = cur.pq; break; }
    const field = it.read && cur.r() < 0.5 ? "read" : "sense";
    const o = V21.options(bank, it, cur.r, field);
    if (o) { q = { ...o, field }; break; }
    // 没有可用选项：从候选里去掉，下次不再抽到
    V21.skip(cur.T, it);
  }
  cur.pend = it; cur.pq = q;
  const pct = testPct(cur);
  const head = curLang === "en" ? esc(it.w) : esc(headOf(it.w));
  const timed = cur.kind === "basic" || cur.kind === "adv"; // 每题限时 TEST_LIMIT 秒（#141）：时间到记「不认识」（另记超时），自动下一题
  const lr = cur.kind === "basic" ? V21.liveRange(bank, cur.T) : null; // 基础测试：顶栏实时显示预计词汇量（照百词斩）
  V().innerHTML = `${lr ? `<div class="test-est">${$t("showTestItem.k0v9ex", { lo: lr.lo, hi: lr.hi })}</div>` : cur.kind === "basic" ? `<div class="test-est">${$t("showTestItem.k0oe1p")}</div>` : ""}<div class="progress"><div style="width:${pct}%"></div></div>\n    <div class="card test-card"><div class="test-word">${head}</div>${timed ? `<svg class="t-timer" viewBox="0 0 36 36" aria-hidden="true"><circle class="tt-rip" cx="18" cy="18" r="15"/><circle class="tt-bg" cx="18" cy="18" r="15"/><circle class="tt-fg" cx="18" cy="18" r="15" pathLength="100"/></svg>` : ""}${it.sent ? `<div class="test-sent">${sentHTML(it.sent, it.w)}</div>` : ""}\n      <div class="ask">${q.field === "read" ? $t("showTestItem.k0v94x") : $t("showTestItem.k19jpl")}</div>\n      <div class="opts">${q.opts.map((o, i) => `<button class="opt" data-i="${i}"><span>${esc(o)}</span></button>`).join("")}</div>\n      <div class="rate2"><button data-o="2" class="ghost">${$t("showTestItem.k11xa5")}</button><button data-o="3" class="ghost">${$t("showTestItem.k046iw")}</button></div></div>\n    ${V21.canFinish(cur.T) ? `<button id="t-fin" class="link-btn test-fin">${$t("showTestItem.k161p4")}</button>` : ""}`;
  cur.t0 = performance.now();
  const fin = $("#t-fin"); if (fin) fin.onclick = () => { if (test !== cur) return; sfx("click"); finishTest(); };
  const card = $(".test-card");
  // 倒计时（#141）：只在这一题显示、没作答、页面在前台时走；切到后台暂停，回来接着走
  const tm = timed ? { left: TEST_LIMIT * 1000, last: performance.now(), raf: 0 } : null;
  const fg = tm && $(".tt-fg", card), rip = tm && $(".tt-rip", card);
  if (fg) fg.style.stroke = ttColAt(0);
  // 光晕：从圈边向外散开就消失，只是提示，圈本身大小不变；减少动态时不出
  const ripple = (dr, op, ms, f) => { if (!rip || !rip.animate || reduceMotion()) return; rip.style.stroke = ttColAt(f); rip.animate([{ r: 15, opacity: op, strokeWidth: 2.5 }, { r: 15 + dr, opacity: 0, strokeWidth: 1 }], { duration: ms, easing: "cubic-bezier(.2,.8,.2,1)" }); };
  const tick = () => {
    if (!tm || test !== cur || cur.pend !== it || card.dataset.done || !card.isConnected) return;
    const now = performance.now(), d = now - tm.last; tm.last = now; if (!document.hidden && d < 250) tm.left -= d; // 隔太久才跑到（切后台、锁屏）这段不算
    const f = 1 - Math.max(0, tm.left) / (TEST_LIMIT * 1000); // 已过时间的比例
    if (fg) { fg.style.strokeDashoffset = String(100 * (1 - f)); fg.style.stroke = ttColAt(f); }
    if (!tm.warned && tm.left <= 1500 && tm.left > 0) { tm.warned = true; ripple(4, 0.45, 600, f); } // 剩 1.5 秒：一次很淡的光晕
    if (tm.left <= 0) return answerIt(3, null, null, true);
    tm.raf = requestAnimationFrame(tick);
  };
  const answerIt = (o, b, ev, timeout = false) => {
    if (!V21.answer(bank, cur.T, it, o, timeout ? TEST_LIMIT : (performance.now() - cur.t0) / 1000)) return;
    card.dataset.done = 1; if (tm) cancelAnimationFrame(tm.raf); card.classList.toggle("t-out", timeout);
    if (timeout && fg) { fg.style.strokeDashoffset = "0"; fg.style.stroke = ttColAt(1); ripple(6, 0.6, 700, 1); } // 时间到：走满变红，再泛一圈稍明显的光晕
    // 作答情况（#136）：记下正确意思和答错时选的那一项，写进测试记录的作答日志；to = 超时（#141）
    (cur.ansX ||= {})[it.w] = { m: C.stripPos(q.field === "sense" ? q.right : it.sense || ""), c: o === 1 ? q.opts[+b.dataset.i] : "", r: it.r, to: timeout ? 1 : 0 };
    // 每题对错反馈（#131，和刷题一样）：答对变绿 + 答对音，0.8 秒后下一题；答错变红 + 答错音、标出正确选项，约 1.5 秒后下一题；
    // 「不确定」「不认识」不算错、不出声，只标出正确选项。点任意处立即进下一题，下一题头 300ms 不接受点击
    $$("button", card).forEach(x => { x.disabled = true; if (x.dataset.i != null && q.opts[+x.dataset.i] === q.right) x.classList.add("right"); });
    if (o <= 1) { optFeedback(card, b, o === 0, ev); sfx(o === 0 ? "correct" : "wrong"); }
    else { $$(".opt", card).forEach(x => { if (!x.classList.contains("right")) x.classList.add("dim2"); }); $(".opt.right", card)?.classList.add("hint"); }
    let went = false;
    const adv = () => { if (went) return; went = true; document.removeEventListener("pointerdown", tapGo, true); if (test === cur && view.name === "test") { cur.pend = null; cur.pq = null; showTestItem(); guardTaps(); } };
    const tapGo = e => { if (e.target.closest?.("#menu-btn, #back, .menu, #t-fin")) return; e.preventDefault(); e.stopPropagation(); adv(); };
    setTimeout(() => { if (!went) document.addEventListener("pointerdown", tapGo, true); }, 0);
    setTimeout(adv, o === 0 ? 800 : 1500);
  };
  card.onclick = ev => {
    const b = ev.target.closest("button[data-i],button[data-o]"); if (!b || test !== cur || cur.pend !== it || card.dataset.done) return;
    answerIt(b.dataset.o ? +b.dataset.o : q.opts[+b.dataset.i] === q.right ? 0 : 1, b, ev);
  };
  if (tm) tm.raf = requestAnimationFrame(tick);
}
function finishTest() {
  const cur = test; if (!cur || cur.owner !== ownerKey() || cur.lang !== curLang) return;
  document.body.classList.remove("studying");
  const st = V21.status(cur.T) ?? (V21.isLow(cur.T) || !V21.ownItems(cur.T) ? "retry" : "ok"); // 题出完了还没到题数（小词库）：按可信度定
  if (st !== "ok") { // 到上限仍可信度低（或没有题可出）：不出结果，请用户重测
    test = null; sfx("wrong");
    V().innerHTML = `<div class="card hero center">${mascot()}<h2>${$t("finishTest.k1uma0")}</h2><p class="warn">${$t("finishTest.k06qoy")}</p>\n      <button id="t-again" class="big">${$t("finishTest.k0b8on")}</button></div>`;
    $("#t-again").onclick = () => { const h = location.hash; test = null; testView(view.gen, h.replace(/^#\/test\/?/, "")); };
    return;
  }
  const res = V21.result(cur.bank, cur.T);
  const rec = testRec(cur, res); const L = cur.lang;
  put("wgv", idOf("wgv", L, cur.testId), rec);
  if (cur.thenAdv) advNext = rec.testId;
  // 旧测验每种只留最近 20 次；词库测试按词库分开算（每个词库各留最近 20 次）
  const old = v3Tests(L).filter(r => r.kind === cur.kind && (cur.kind !== "book" || r.book === cur.book) && r.testId !== rec.testId).slice(19).map(r => idOf("wgv", L, r.testId)); if (old.length) remove(old);
  test = null; sfx("done");
  replaceHash(`#/test/done/${encodeURIComponent(rec.testId)}`); // 先看作答情况（#136），「下一步」进结果页
}
// ---------- 作答情况（#136）：按词频段列出这次每段几题、答对几题；点开看每个词；一键把答错、不确定、不认识的词加入单词本 ----------
const ANS_TXT = [$t("ANS_TXT.k10qpd"), $t("ANS_TXT.k09z7w"), $t("ANS_TXT.k11xa5"), $t("ANS_TXT.k046iw")];
function ansRows(rec) {
  const bank = bankNow();
  return String(rec.obs || "").split("\n").filter(Boolean).map(l => { const [w, o, , m, c, r, to] = l.split("\t"); const it = bank?.by?.get(w);
    return { w, o: +o, m: m || C.stripPos(it?.sense || ""), c: c || "", r: +r || it?.r || 0, to: to === "1" }; });
}
function ansGroups(rec) {
  const rows = ansRows(rec), G = [];
  const add = (key, name, range, x) => { let g = G.find(y => y.key === key); if (!g) G.push(g = { key, name, range, ws: [] }); g.ws.push(x); };
  for (const x of rows) {
    if (curLang === "en") {
      const bk = FAM_BOOKS.find(b => { const { a, b: e, n, i } = b.fam, per = (e - a + 1) * 1000 / n, lo = (a - 1) * 1000 + i * per + 1; return x.r >= lo && x.r <= lo + per - 1; });
      if (bk) add(bk.id, bk.name, bk.range, x); else add("top", $t("ansGroups.k0td2m"), $t("ansGroups.k1bu06"), x);
    } else { const i = Math.max(0, Math.ceil((x.r || 1) / V21.SEG) - 1); add("s" + i, `${(i * V21.SEG + 1).toLocaleString()}–${((i + 1) * V21.SEG).toLocaleString()}`, $t("ansGroups.k0rawj"), x); }
  }
  const ord = k => (k === "top" ? 1e9 : k.startsWith("fam:") ? FAM_BOOKS.findIndex(b => b.id === k) : +k.slice(1));
  return G.sort((a, b) => ord(a.key) - ord(b.key));
}
async function answersView(g, rec) {
  if (!bankNow() && !String(rec.obs || "").split("\n")[0]?.split("\t")[5]) { loading($t("answersView.k1ay89")); try { await loadBank(); } catch {} if (g !== view.gen) return; } // 旧记录没存名次和意思：用题库补
  const G = ansGroups(rec), bad = [...new Set(G.flatMap(x => x.ws).filter(x => x.o > 0).map(x => x.w))];
  const head = w => (curLang === "en" ? esc(w) : esc(headOf(w)));
  let k = 0;
  V().innerHTML = `<div class="card ans-card">${G.map(x => { const ok = x.ws.filter(y => y.o === 0).length;
      return `<div class="ans-grp"><button class="ans-h"><span class="b-rng"><b>${esc(x.name)}</b><small class="muted">${esc(x.range)}</small></span><span class="muted ans-n">${$t("answersView.k0cewq", { length: x.ws.length, ok })}</span><span class="b-p">${Math.round(ok / x.ws.length * 100)}%</span><span class="c">›</span></button>\n        <div class="ans-list" hidden>${x.ws.map(y => `<div class="ans-w"><div class="grow"><b>${head(y.w)}</b><div class="muted">${esc(y.m) || $t("answersView.k0aj4g")}</div></div><span class="ans-o o${y.o}">${y.to ? $t("answersView.k0ts0q") : ANS_TXT[y.o] || ""}${y.o === 1 && y.c ? $t("answersView.k10kz2", { c: esc(y.c) }) : ""}</span>${vbBtn(y.w, "ab-" + k++)}</div>`).join("")}</div></div>`; }).join("") || `<div class="empty muted">${$t("answersView.k0s9uu")}</div>`}</div>\n    ${bad.length && vbOn() ? `<button id="ans-add" class="ghost" style="width:100%">${$t("answersView.k1k078", { length: bad.length })}</button>` : ""}\n    <button id="ans-next" class="big">${$t("answersView.k04nmr")}</button>`;
  k = 0; for (const x of G) for (const y of x.ws) bindVbBtn(y.w, "ab-" + k++);
  $$(".ans-h").forEach(h => h.onclick = () => { const l = h.nextElementSibling; l.hidden = !l.hidden; h.classList.toggle("open", !l.hidden); });
  $("#ans-add")?.addEventListener("click", e => {
    let n = 0; for (const w of bad) if (!vocabCardOf(w)) { addToVocabBook(w, true, true); n++; }
    e.currentTarget.textContent = $t("answersView.k0usw3", { n }); e.currentTarget.disabled = true;
    k = 0; for (const x of G) for (const y of x.ws) { const b = document.getElementById("ab-" + k++); if (b && vocabCardOf(y.w)) { b.classList.add("on"); b.innerHTML = ICON.bmOn; b.setAttribute("aria-label", $t("answersView.k1sx1p")); } }
  });
  $("#ans-next").onclick = () => { location.hash = `#/test/result/${encodeURIComponent(rec.testId)}`; };
}
const lowQ = t => (t.v === 3 ? false : t.v === 2 ? t.quality === "low" : !!t.quality && t.quality !== "ok"); // 旧版：可信度低只显示范围
// 只显示范围、不显示单个数字：可信度低的旧版记录；V2.1 基础测试（题少，教研 2026-12-16）
const rangeOnly = t => !!t && lowQ(t);
function testLabel(r) { return r ? (r.v === 3 ? (r.go ? $t("testLabel.k0qfy1") : TEST_KINDS[r.kind]) : r.v === 2 ? $t("testLabel.k0wfde") : $t("testLabel.k0wfde")) : ""; }
// ---------- 词汇量水平解读（#133，英语）：8 档对照 + 参考资料；数据照设计师试玩页（设计规格/133-词汇量水平解读/）----------
// r 为参考序号；四六级、考研、专八的出处还在核，暂无序号
const LV_BANDS = [
  { lo: 0, hi: 1000, rg: $t("LV_BANDS.k0ak10"), say: $t("LV_BANDS.k12mk2"), sayR: [3], cefr: "A1", cefrR: [3], ielts: $t("LV_BANDS.k01fpa"), ieltsR: [3], toefl: "1～1.5", toeflOld: $t("LV_BANDS.k1iv6w"), toeflR: [2], nat: $t("LV_BANDS.k06aun"), natR: [5], cn: $t("LV_BANDS.k0eehg"), cnR: [8] },
  { lo: 1000, hi: 2000, rg: "1,000～2,000", say: $t("LV_BANDS.k0im5j"), sayR: [3], cefr: "A2", cefrR: [3], ielts: $t("LV_BANDS.k1e6nh"), ieltsR: [3], toefl: "1.5～2", toeflOld: $t("LV_BANDS.k1j510"), toeflR: [2], nat: $t("LV_BANDS.k1qhng"), natR: [5], cn: $t("LV_BANDS.k1e4ls"), cnR: [8] },
  { lo: 2000, hi: 4000, rg: "2,000～4,000", say: $t("LV_BANDS.k1srb9"), sayR: [3], cefr: "B1", cefrR: [3], ielts: "4.5～5", ieltsR: [3], toefl: "2～3", toeflOld: $t("LV_BANDS.k1il7a"), toeflR: [2], nat: $t("LV_BANDS.k0zmft"), natR: [5], cn: $t("LV_BANDS.k1qn6v"), cnR: [] },
  { lo: 4000, hi: 6000, rg: "4,000～6,000", say: $t("LV_BANDS.k08lwx"), sayR: [3], cefr: "B2", cefrR: [3], ielts: "5～5.5", ieltsR: [3], toefl: "2.5～3.5", toeflOld: $t("LV_BANDS.k0pmpb"), toeflR: [2], nat: $t("LV_BANDS.k1j50z"), natR: [5], cn: $t("LV_BANDS.k0ozj7"), cnR: [9] },
  { lo: 6000, hi: 8000, rg: "6,000～8,000", say: $t("LV_BANDS.k1wo32"), sayR: [7], cefr: "B2～C1", cefrR: [1], ielts: "5.5～6.5", ieltsR: [1], toefl: "3.5～4.5", toeflOld: $t("LV_BANDS.k1pxe6"), toeflR: [2], nat: $t("LV_BANDS.k0k45p"), natR: [5], cn: $t("LV_BANDS.k1m4kk"), cnR: [] },
  { lo: 8000, hi: 10000, rg: "8,000～10,000", say: $t("LV_BANDS.k0f5zv"), sayR: [7], cefr: "C1", cefrR: [1], ielts: "7～7.5", ieltsR: [1], toefl: "5～5.5", toeflOld: $t("LV_BANDS.k1vudm"), toeflR: [2], nat: $t("LV_BANDS.k1lx9g"), natR: [5], cn: $t("LV_BANDS.k090r3"), cnR: [] },
  { lo: 10000, hi: 14000, rg: "10,000～14,000", say: $t("LV_BANDS.k04pwd"), sayR: [4], cefr: "C2", cefrR: [3], ielts: $t("LV_BANDS.k0zv3t"), ieltsR: [1], toefl: "6", toeflOld: $t("LV_BANDS.k0p2gq"), toeflR: [2], nat: $t("LV_BANDS.k1g0nc"), natR: [4], cn: $t("LV_BANDS.k0yova"), cnR: [] },
  { lo: 14000, hi: 1e9, rg: $t("LV_BANDS.k0td2m"), say: $t("LV_BANDS.k0927p"), sayR: [6], cefr: "C2", cefrR: [3], ielts: $t("LV_BANDS.k0zv3t"), ieltsR: [1], toefl: "6", toeflOld: $t("LV_BANDS.k0p2gq"), toeflR: [2], nat: $t("LV_BANDS.k0brdz"), natRes: $t("LV_BANDS.k00sfw"), natR: [6], cn: "—", cnR: [] },
];
// 参考资料：只写原出处；点开显示依据和注意
const LV_REFS = [
 {t:'Drummond, A. (2018). Investigating the relationship between IELTS scores and receptive vocabulary size. <i>Journal of the Foundation Year Network</i>, 1, 113–125.',
  b:$t("LV_REFS.k0b1zm"),
  n:$t("LV_REFS.k12euc")},
 {t:'ETS. (2026). <i>TOEFL iBT score scale update</i>. Educational Testing Service.',
  b:$t("LV_REFS.k08p31"),
  n:$t("LV_REFS.k0jkcq")},
 {t:'Nation, I. S. P. <i>Vocabulary, the CEFR levels, and word family size</i>. Victoria University of Wellington.',
  b:$t("LV_REFS.k14qsb"),
  n:$t("LV_REFS.k0364u")},
 {t:'Coxhead, A., Nation, P., &amp; Sim, D. (2015). Measuring the vocabulary size of native speakers of English in New Zealand secondary schools. <i>New Zealand Journal of Educational Studies</i>, 50(1), 121–135.',
  b:$t("LV_REFS.k0gl7u"),
  n:$t("LV_REFS.k1io7l")},
 {t:'Biemiller, A., &amp; Slonim, N. (2001). Estimating root word vocabulary growth in normative and advantaged populations. <i>Journal of Educational Psychology</i>.',
  b:$t("LV_REFS.k122i9"),
  n:$t("LV_REFS.k04cuk")},
 {t:'Goulden, R., Nation, P., &amp; Read, J. (1990). How large can a receptive vocabulary be? <i>Applied Linguistics</i>, 11.',
  b:$t("LV_REFS.k1lawl"),
  n:$t("LV_REFS.k1knim")},
 {t:'Nation, I. S. P. (2006). How large a vocabulary is needed for reading and listening? <i>Canadian Modern Language Review</i>, 63(1), 59–82.',
  b:$t("LV_REFS.k0sl47"),
  n:$t("LV_REFS.k0lpol")},
 {t:$t("LV_REFS.k1ym6i"),
  b:$t("LV_REFS.k13n3r"),
  n:$t("LV_REFS.k1y9bo")},
 {t:$t("LV_REFS.k19o6w"),
  b:$t("LV_REFS.k1sunh"),
  n:$t("LV_REFS.k1we3g")},
];
// 日语、韩语（按单词计；没有的格子不放进数据，整行不显示）
const LV_JA_BANDS = [
 {lo:0,hi:800,rg:$t("LV_JA_BANDS.k04sr5"),say:$t("LV_JA_BANDS.k1mxey"),jlpt:$t("LV_JA_BANDS.k1fd8v"),cefr:$t("LV_JA_BANDS.k0j6un")},
 {lo:800,hi:1500,rg:'800～1,500',say:$t("LV_JA_BANDS.k18m34"),cn:$t("LV_JA_BANDS.k1uo1i"),jlpt:'N5～N4',cefr:'A1～A2'},
 {lo:1500,hi:3500,rg:'1,500～3,500',say:$t("LV_JA_BANDS.k0c34a"),cn:$t("LV_JA_BANDS.k1u31j"),jlpt:'N4～N3',cefr:'A2～B1'},
 {lo:3500,hi:6000,rg:'3,500～6,000',say:$t("LV_JA_BANDS.k10ywa"),jlpt:'N3～N2',cefr:'B1～B2'},
 {lo:6000,hi:10000,rg:'6,000～10,000',say:$t("LV_JA_BANDS.k0ak6o"),jlpt:'N2～N1',cefr:'B2～C1'},
 {lo:10000,hi:15000,rg:'10,000～15,000',say:$t("LV_JA_BANDS.k0fsfx"),jlpt:'N1',cefr:'C1'},
 {lo:15000,hi:1e9,rg:$t("LV_JA_BANDS.k1ylit"),say:$t("LV_JA_BANDS.k1mfyc"),jlpt:$t("LV_JA_BANDS.k0ndzj"),cefr:$t("LV_JA_BANDS.k0jxah"),nat:$t("LV_JA_BANDS.k1bi9x"),natRes:$t("LV_JA_BANDS.k01v7l")},
];
const LV_JA_REFS = [
 {t:$t("LV_JA_REFS.k0s31a"),
  b:$t("LV_JA_REFS.k12so5"),
  n:$t("LV_JA_REFS.k0r18n")},
 {t:$t("LV_JA_REFS.k0q9xa"),
  b:$t("LV_JA_REFS.k0l1wm"),
  n:$t("LV_JA_REFS.k1aaxu")},
 {t:$t("LV_JA_REFS.k0unhq"),
  b:$t("LV_JA_REFS.k1hwzl"),
  n:$t("LV_JA_REFS.k09lue")},
 {t:$t("LV_JA_REFS.k1wu4a"),
  b:$t("LV_JA_REFS.k0t2h8"),
  n:$t("LV_JA_REFS.k0luj7")},
];
const LV_KO_BANDS = [
 {lo:0,hi:700,rg:$t("LV_KO_BANDS.k18umv"),say:$t("LV_KO_BANDS.k1mxey"),topik:$t("LV_KO_BANDS.k0hd9a")},
 {lo:700,hi:1800,rg:'700～1,800',say:$t("LV_KO_BANDS.k0dsog"),topik:$t("LV_KO_BANDS.k1gaz0")},
 {lo:1800,hi:3500,rg:'1,800～3,500',say:$t("LV_KO_BANDS.k14b8z"),topik:$t("LV_KO_BANDS.k0ftqh")},
 {lo:3500,hi:5700,rg:'3,500～5,700',say:$t("LV_KO_BANDS.k18nvt"),topik:$t("LV_KO_BANDS.k1ool9")},
 {lo:5700,hi:8000,rg:'5,700～8,000',say:$t("LV_KO_BANDS.k0zou3"),topik:$t("LV_KO_BANDS.k15qnq")},
 {lo:8000,hi:10600,rg:'8,000～10,600',say:$t("LV_KO_BANDS.k0zfk5"),topik:$t("LV_KO_BANDS.k1uifj")},
 {lo:10600,hi:1e9,rg:$t("LV_KO_BANDS.k0uu9e"),say:$t("LV_KO_BANDS.k0wy85"),topik:$t("LV_KO_BANDS.k1x6o3")},
];
const LV_KO_REFS = [
 {t:$t("LV_KO_REFS.k1rwit"),
  b:$t("LV_KO_REFS.k1q8zl"),
  n:$t("LV_KO_REFS.k1gl3m")},
 {t:$t("LV_KO_REFS.k0sbmj"),
  b:$t("LV_KO_REFS.k0r2o8"),
  n:$t("LV_KO_REFS.k0lpzk")},
];
// 每种语言：结果页各行、详情页各行（[名称, 内容, 参考序号]），缺的整行不显示
const LV_LANGS = {
  en: { bands: LV_BANDS, refs: LV_REFS, note: $t("LV_LANGS.k1sm95"),
    res: b => [[$t("res.k1n8t8"), b.cn], [$t("res.k1ce9o"), $t("res.k0nirq", { ielts: b.ielts, toefl: b.toefl, cefr: b.cefr })], [$t("res.k0tcld"), b.natRes || b.nat.replace("母语", $t("res.k1fdc2"))]],
    det: b => [[$t("det.k1n8t8"), b.cn, b.cnR], [$t("det.k0feu6"), b.cefr, b.cefrR], [$t("det.k10rzh"), b.ielts, b.ieltsR], [$t("det.k157cn"), b.toefl + (b.toeflOld ? $t("det.k0c5gl", { toeflOld: b.toeflOld }) : ""), b.toeflR], [$t("det.k1n8mm"), b.nat, b.natR]], sayR: b => b.sayR },
  ja: { bands: LV_JA_BANDS, refs: LV_JA_REFS, note: $t("LV_LANGS.k077ib"),
    res: b => [[$t("res.k1n8t8"), b.cn], [$t("res.k1ce9o"), $t("res.k11jwb", { jlpt: b.jlpt, cefr: b.cefr })], [$t("res.k0tcld"), b.natRes]],
    det: b => [[$t("det.k1n8t8"), b.cn, [4]], [$t("det.k0krgu"), b.jlpt, [1]], [$t("det.k0feu6"), b.cefr, [2]], [$t("det.k1n8mm"), b.nat, [3]]], sayR: () => [] },
  ko: { bands: LV_KO_BANDS, refs: LV_KO_REFS, note: $t("LV_LANGS.k0hs30"),
    res: b => [[$t("res.k1ce9o"), $t("res.k01huz", { topik: b.topik })]], det: b => [["TOPIK", b.topik, [1]]], sayR: () => [2] },
};
// 非中文界面（只在 Demo 能切）：中国学段换成当地对照（#148，wordgo/lv-local.js）；中文界面照旧
const lvL = () => { const base = LV_LANGS[curLang] || LV_LANGS.en, f = LVL.LV_LOCAL[uiLang()]?.[LV_LANGS[curLang] ? curLang : "en"]; return f ? f(base) : base; };
const lvBandOf = v => lvL().bands.findIndex(b => v >= b.lo && v < b.hi);
const lvVal = r => r.lo != null && r.hi != null && rangeOnly(r) ? (r.lo + r.hi) / 2 : r.est; // 只显示范围时用中间值落档
function lvCardHTML(r) {
  const L = lvL(), b = L.bands[lvBandOf(lvVal(r))]; if (!b) return "";
  return `<div class="card lv"><div class="say">${b.say}</div>\n    ${L.res(b).filter(x => x[1]).map(x => `<div class="lvkv"><span>${x[0]}</span><b>${x[1]}</b></div>`).join("")}\n    <button class="lv-more" id="lv-more">${$t("lvCardHTML.k1wnv4")}</button></div>`;
}
// 详情页：从右推入（加一条浏览记录，返回键回结果页），自己那一档高亮并滚到；[n] 跳到参考资料并展开
let closeLvd = null;
function openLevels(v) {
  if (closeLvd) return;
  const me = lvBandOf(v), rm = reduceMotion(), L = lvL();
  const rf = a => a.map(n => `<sup class="rf" data-r="${n}">[${n}]</sup>`).join("");
  const glue = (t, a) => { const r = rf(a); if (!r) return t; const c = [...String(t)], last = c.pop() || ""; return `${c.join("")}<span class="rf-nw">${last}${r}</span>`; }; // 序号和前一个字不分行（设计师 2026-12-19）
  const el = document.createElement("div"); el.className = "lvd"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", $t("openLevels.k1b5de"));
  el.innerHTML = `<div class="lvd-top"><button class="lvd-back" aria-label="${$t("openLevels.k0omyt")}">‹</button><h1>${$t("openLevels.k1b5de")}</h1></div>\n    <div class="lvd-in"><div class="note">${L.note}</div>\n    ${L.bands.map((b, i) => `<div class="card lvband${i === me ? " me" : ""}" id="lvb${i}"><div class="h"><span class="rg">${b.rg}</span>${i === me ? `<span class="lvtag">${$t("openLevels.k11xax")}</span>` : ""}</div>
      <div class="say">${glue(b.say, L.sayR(b) || [])}</div>
      <dl>${L.det(b).filter(x => x[1]).map(x => `<dt>${x[0]}</dt><dd>${glue(x[1], x[2] || [])}</dd>`).join("")}</dl></div>`).join("")}\n    <h3 class="sec">${$t("openLevels.k1hr6s")}</h3>\n    <div class="card refs">${L.refs.map((r, i) => `<div class="ref" id="lvr${i + 1}"><button><span class="n">[${i + 1}]</span><span class="t">${r.t}</span><span class="c">›</span></button><div class="body"><div><p>${$t("openLevels.k18sv9", { b: r.b })}</p><p>${$t("openLevels.k1hbez", { n: r.n })}</p></div></div></div>`).join("")}</div></div>`;
  document.body.append(el);
  const main = $("main"), anim = (n, k, o) => rm ? null : n.animate(k, o);
  anim(el, [{ transform: "translateX(100%)" }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2,.8,.3,1)" });
  anim(main, [{ transform: "none", opacity: 1 }, { transform: "translateX(-25%)", opacity: .6 }], { duration: 320, easing: "ease-out", fill: "forwards" });
  const meEl = $("#lvb" + me, el);
  setTimeout(() => { if (meEl && meEl.offsetTop > 120) el.scrollTo({ top: meEl.offsetTop - 64, behavior: rm ? "auto" : "smooth" }); }, rm ? 0 : 340);
  const toggle = (r, force) => {
    const body = $(".body", r), open = force ?? !r.classList.contains("open"), h = body.firstElementChild.offsetHeight;
    if (open) { r.classList.add("open"); body.style.height = h + "px"; }
    else { body.style.height = h + "px"; body.offsetHeight; r.classList.remove("open"); body.style.height = "0px"; }
  };
  el.onclick = ev => {
    const sup = ev.target.closest("sup.rf"), rb = ev.target.closest(".ref > button");
    if (sup) { const r = $("#lvr" + sup.dataset.r, el); el.scrollTo({ top: r.offsetTop - 64, behavior: rm ? "auto" : "smooth" }); if (!r.classList.contains("open")) setTimeout(() => toggle(r, true), rm ? 0 : 300); r.classList.remove("flash"); void r.offsetWidth; r.classList.add("flash"); }
    else if (rb) toggle(rb.parentElement);
    else if (ev.target.closest(".lvd-back")) goBackLv();
  };
  let closed = false;
  const close = () => {
    if (closed) return; closed = true; closeLvd = null;
    if (rm) { el.remove(); main.getAnimations().forEach(a => a.cancel()); return; }
    el.animate([{ transform: "none" }, { transform: "translateX(100%)" }], { duration: 260, easing: "cubic-bezier(.4,0,.9,.6)", fill: "forwards" }).onfinish = () => el.remove();
    main.getAnimations().forEach(a => a.cancel());
    main.animate([{ transform: "translateX(-25%)", opacity: .6 }, { transform: "none", opacity: 1 }], { duration: 260, easing: "ease-out" });
  };
  const untrack = trackSheet(close);
  const goBackLv = () => { close(); untrack(); };
  closeLvd = close;
}
function showTestResult(r) {
  const b = bookById(conf().book), chain = r.kind === "basic" && advNext === r.testId; // chain：从「请先完成基础测试」过来做的基础测试，主按钮是「继续进阶测试」
  V().innerHTML = `<div class="card hero center"><div class="muted">${testLabel(r)}</div><div class="est-big">${rangeOnly(r) ? `${r.lo.toLocaleString()}–${r.hi.toLocaleString()}` : r.est.toLocaleString()}</div>\n      ${rangeOnly(r) ? "" : `<div class="muted">${$t("showTestResult.k1u5ai", { p: r.lo.toLocaleString(), p2: r.hi.toLocaleString() })}</div>`}</div>\n    ${lvCardHTML(r)}\n    ${chain ? `<button id="to-adv" class="big">${$t("showTestResult.k0shzq")}</button>` : ""}\n    ${r.kind !== "basic" && b && curLang !== "ja" ? `<button id="to-remove" class="big">${$t("showTestResult.k0yb97")}</button>` : ""}\n    <button id="to-books" class="${chain || (r.kind !== "basic" && b && curLang !== "ja") ? "ghost" : "big"}" style="width:100%;margin-top:10px">${$t("showTestResult.k17b8o")}</button>\n    ${r.kind === "basic" && !chain ? `<button id="to-adv" class="ghost" style="width:100%;margin-top:10px">${$t("showTestResult.k0idg1")}</button>` : ""}${repeatsHTML(r)}`;
  $("#rep-more")?.addEventListener("click", () => { const d = $("#rep-list"); d.hidden = !d.hidden; });
  $("#lv-more")?.addEventListener("click", () => openLevels(lvVal(r)));
  $("#to-books").onclick = () => { location.hash = "#/lex"; };
  $("#to-adv")?.addEventListener("click", () => { location.hash = "#/test/adv"; });
  $("#to-remove")?.addEventListener("click", () => { location.hash = `#/book/${encodeURIComponent(r.book || b.id)}/remove`; });
}

// Demo 版临时排查（2026-12-16，创始人报「这次进阶有近 20 个词以前测过」）：结果页列出本次和以前测试（同一题库）重复的词、各在哪几次出现过；查清后去掉
function repeatsHTML(r) {
  if (!window.__DEMO_ENV__ || !r?.obs || (r.kind !== "basic" && r.kind !== "adv")) return "";
  const wordsOf = x => String(x.obs || "").split("\n").filter(Boolean).map(l => l.split("\t")[0]);
  const mine = wordsOf(r), dupIn = mine.length - new Set(mine).size;
  const others = v3Tests().filter(x => x.bank === r.bank && x.testId !== r.testId && x.obs);
  const sameId = v3Tests().filter(x => x.testId === r.testId).length; // 同一次测试存了几份（应为 1）
  const seen = new Map(); for (const x of others) for (const w of new Set(wordsOf(x))) { if (!seen.has(w)) seen.set(w, []); seen.get(w).push(x); }
  const hit = [...new Set(mine)].filter(w => seen.has(w));
  const when = x => `${TEST_KINDS[x.kind] || x.kind} ${new Date(x.completedAt || 0).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
  return `<div class="card" style="margin-top:10px"><button id="rep-more" class="ghost" style="width:100%">${$t("repeatsHTML.k1va7d", { length: mine.length, length2: hit.length, length3: others.length, p: dupIn ? $t("repeatsHTML.k1hb9h", { dupIn }) : "", p2: sameId !== 1 ? $t("repeatsHTML.k1i9cm", { sameId }) : "" })}</button>\n    <div id="rep-list" hidden>${hit.map(w => `<div class="muted" style="margin-top:6px"><b>${esc(w)}</b>：${seen.get(w).map(when).join("、")}</div>`).join("") || `<div class="muted">${$t("repeatsHTML.k0w9x5")}</div>`}</div></div>`;
}

// ---------- 单词本（底部 tab）：只放用户自己的生词 ----------
const EYE = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
// 编辑模式（#51）：长按一行进入，该行自动选中；点按行切换选中，「全选」「取消」，底部「移出单词本（N）」；
// 进入时加一条历史记录，系统返回键退出编辑模式；编辑模式下不翻释义、不进单词卡片
const LONG_PRESS = 500;
function vbEnterEdit(w) {
  if (view.vbEdit) return;
  view.vbEdit = new Set([w]); view.vbHeld = true; view.vbUpAt = 0;
  // 手指在哪里松开都算（松开的位置可能已不在列表上）
  const up = () => { view.vbHeld = false; view.vbUpAt = Date.now(); removeEventListener("pointerup", up, true); removeEventListener("pointercancel", up, true); };
  addEventListener("pointerup", up, true); addEventListener("pointercancel", up, true);
  history.pushState({ ...history.state, vbEdit: 1 }, "", location.href);
  sfx("click"); booksView(view.gen);
}
function vbExitEdit() { // 取消、移出完成：退回进入编辑模式前的那条历史记录（popstate 里清掉编辑状态）
  if (!view.vbEdit) return;
  if (history.state?.vbEdit) history.back(); else { view.vbEdit = null; booksView(view.gen); }
}
window.addEventListener("popstate", () => { if (view.vbEdit && !history.state?.vbEdit) { view.vbEdit = null; if (view.name === "books") booksView(view.gen); } });
async function booksView(g) {
  setTop(null); setTab("books");
  if (!(await needDict(g))) return;
  const list = bookmarkList(); const vb = view.vb; // 底部「单词本」：收藏的词（wgb），不是学习中
  const edit = view.vbEdit && list.length ? view.vbEdit : null;
  if (view.vbEdit && !edit) view.vbEdit = null;
  if (edit) for (const w of [...edit]) if (!list.some(x => x.w === w)) edit.delete(w); // 别处已移出的词
  document.body.classList.toggle("vb-editing", !!edit);
  const shown = x => vb.all || vb.open.has(x.w);
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => { if (view.name === "books" && !view.vbEdit && enBrief) $$("#view .vb-row").forEach(r => { const t = $(".vb-m > span", r); if (t && dict.byWord.has(r.dataset.w)) t.textContent = listMean(r.dataset.w); }); }); // 浓缩释义下载完换上
  const allOn = edit && edit.size === list.length;
  V().innerHTML = !list.length ? `<div class="card empty top-gap">${$t("booksView.k1tue3")}</div>`
    : edit ? `<div class="vb-head vb-edit-head"><button class="ghost small" id="vb-cancel">${$t("booksView.k1589w")}</button><span class="muted grow center">${$t("booksView.k1vr1a", { size: edit.size })}</span><button class="ghost small" id="vb-pick-all">${allOn ? $t("booksView.k1yw46") : $t("booksView.k1yb2s")}</button></div>\n    <div class="card vb editing">${list.map(x => `<div class="vb-row c-${x.color} ${edit.has(x.w) ? "sel" : ""}" data-w="${esc(x.w)}" role="checkbox" aria-checked="${edit.has(x.w)}"><span class="vb-chk" aria-hidden="true"></span><b class="vb-w">${vbHead(x)}</b><span class="vb-m"></span></div>`).join("")}</div>\n    <div class="vb-bar"><button id="vb-remove" class="danger" ${edit.size ? "" : "disabled"}>${$t("booksView.k0j3zrv", { size: edit.size })}</button></div>`
    : `<div class="vb-head"><button class="eye ${vb.all ? "on" : ""}" id="vb-all" aria-label="${$t("booksView.k0s0ym")}" aria-pressed="${vb.all}">${EYE}</button><span class="muted">${$t("booksView.k08ean", { length: list.length })}</span></div>\n    <div class="card vb">${list.map(x => `<div class="vb-row c-${x.color} ${shown(x) ? "open" : ""}" data-w="${esc(x.w)}"><button class="eye ${shown(x) ? "on" : ""}" aria-label="${$t("booksView.k0inpi")}" aria-pressed="${shown(x)}">${EYE}</button><span class="vb-wc"><b class="vb-w">${vbHead(x)}</b>${rankLine(x.w)}</span><span class="vb-m"><span>${esc(dict.byWord.has(x.w) ? listMean(x.w) : x.mean) || $t("booksView.k0aj4g")}</span></span></div>`).join("")}</div>`;
  if (edit) {
    $("#vb-cancel").onclick = () => { sfx("click"); vbExitEdit(); };
    $("#vb-pick-all").onclick = () => { sfx("click"); if (allOn) edit.clear(); else list.forEach(x => edit.add(x.w)); booksView(view.gen); };
    $("#vb-remove").onclick = async () => {
      const words = new Set(edit); if (!words.size) return;
      const c0 = store.ctx();
      if (!(await confirmBox($t("onclick.k06k1my", { size: words.size }), $t("onclick.k0ycmy")))) return;
      // 只移出单词本（收藏 wgb），不动学习中、学习进度和例句
      inCtx(c0, () => removeBookmarks([...words]));
      toast($t("onclick.k0kws1", { size: words.size }));
      vbExitEdit();
    };
    V().onclick = ev => {
      const row = ev.target.closest(".vb-row"); if (!row) return;
      if (view.vbHeld || Date.now() - (view.vbUpAt || 0) < 400) return; // 长按松手时的那次点击不算（不然刚选中的行又被取消）：手指还按着、或松手后 400ms 内
      const w = row.dataset.w;
      if (edit.has(w)) edit.delete(w); else edit.add(w);
      sfx("click"); booksView(view.gen);
    };
    return;
  }
  // 长按：按住 500ms、手指没有明显移动
  let press = null, suppress = false;
  const endPress = () => { if (press) { clearTimeout(press.t); press = null; } };
  V().onpointerdown = ev => {
    const row = ev.target.closest(".vb-row"); if (!row || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    endPress();
    press = { x: ev.clientX, y: ev.clientY, t: setTimeout(() => { press = null; suppress = true; vbEnterEdit(row.dataset.w); }, LONG_PRESS) };
  };
  V().onpointermove = ev => { if (press && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > 10) endPress(); };
  V().onpointerup = V().onpointercancel = endPress;
  V().oncontextmenu = ev => { if (ev.target.closest(".vb-row")) ev.preventDefault(); };
  V().onclick = ev => {
    if (suppress) { suppress = false; return; } // 长按松手后的那次点击不算
    if (ev.target.closest("#vb-all")) { vb.all = !vb.all; vb.open.clear(); sfx("click"); return booksView(view.gen); }
    const row = ev.target.closest(".vb-row"); if (!row) return;
    const w = row.dataset.w;
    if (ev.target.closest(".eye, .vb-m")) {
      const on = !row.classList.contains("open");
      row.classList.toggle("open", on); const eye = $(".eye", row); eye.classList.toggle("on", on); eye.setAttribute("aria-pressed", on);
      if (vb.all && !on) { vb.all = false; for (const x of list) if (x.w !== w) vb.open.add(x.w); const a = $("#vb-all"); a.classList.remove("on"); a.setAttribute("aria-pressed", false); }
      else if (on) vb.open.add(w); else vb.open.delete(w);
      return;
    }
    // 单词本（收藏）点一行：底部单词卡（不带「标记为已掌握」和例句），关掉后在单词本里移出了就重画（设计定稿 2026-12-19）
    const tk = document.createElement("span"); tk.dataset.k = w; tk.textContent = w;
    openWordSheet(tk, null, { vb2: true, onClose: () => { if (view.name === "books" && !bookmarked(w)) booksView(view.gen); } });
  };
}

// ---------- 单词卡片（学习段、单词本里点开一个词，用同一张卡）：读音、音标、词性与释义、词根与词源、例句 ----------
// 图标（线条，颜色随 currentColor）
const ICON = {
  plus: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  goX: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>`,
  say: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/></svg>`,
  eyeOn: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  prev: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`,
  next: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>`,
  bmAdd: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/><path d="M12 7v6M9 10h6"/></svg>`,
  bmOn: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 10l2 2 4-4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // 播放点（卡片 v3）：实心圆 + 白色三角；朗读中换成暂停（两竖），由 .speaking 切换
  pdot: `<span class="pdot" aria-hidden="true"><svg class="pd-play" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="currentColor"/><path d="M9.5 7.5v9l7-4.5z" fill="#fff"/></svg><svg class="pd-pause" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="currentColor"/><path d="M9 8h2.2v8H9zM12.8 8H15v8h-2.2z" fill="#fff"/></svg></span>`,
  eyeOff: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7c2 0 3.7.7 5.1 1.6M22 12s-3.6 7-10 7c-2 0-3.7-.7-5.1-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/></svg>`,
};
// 词性释义：每个词性一行，词性（n. v. adj. …）单独标出；right：四选一的正确项那一行，答题后标出
const meanHTML = (mean, right) => (mean || $t("meanHTML.k0aj4g")).split("\n").map(l => { const m = l.match(/^((?:[a-z]+\.\s*)+)(.*)$/); const h = m ? `<span class="pos">${esc(m[1].trim())}</span>${esc(m[2])}` : esc(l); return `<div class="pl${right && l === right ? " mean-right" : ""}">${h}</div>`; }).join("");
const glossHTML = s => s.x?.length ? `<div class="gloss">${s.x.map(([w, m]) => `<span><i>${esc(headOf(w))}</i> ${esc(m)}</span>`).join("")}</div>` : "";
// 单词卡片：单词行（点单词朗读，右上角书签 = 加入 / 移出单词本）→「标记为已掌握」→ 分栏组（本句 / 释义 / 词根词源 / 例句，不显示栏名，栏与栏紧贴，一条分隔线）
// o.cur：本句释义（答题后）；o.right：四选一正确项；o.noEx：不显示例句栏
// 日语卡片的汉字构成（#62）：词里（习惯写假名的词取注在上面的汉字）每个汉字一行：字、简体字、音读、训读。数据 data/ja-kanji.json（KANJIDIC2），第一次用到时下载
let jaKanji = null, jaKanjiP = null;
function loadJaKanji() { return (jaKanjiP ||= fetch("data/ja-kanji.json").then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(j => { jaKanji = j.rows || {}; refreshKanji(); }).catch(() => { jaKanjiP = null; })); }
const refreshKanji = () => $$(".ws-kanji[data-w]").forEach(el => { el.outerHTML = kanjiHTML(el.dataset.w); });
const kunHTML = r => esc(r.replace(/-/g, "")).replace(/([^、.]+)\.([^、]+)/g, "$1<span class=\"okuri\">$2</span>");
function kanjiHTML(w) {
  if (curLang !== "ja") return "";
  const e = dict.byWord.get(w); if (e?.hz === "-") return ""; // 只写假名的词不显示汉字构成
  const src = headOf(w) + (e?.hz ? e.hz.split(" ")[0] : "");
  const ks = [...new Set([...src].filter(ch => HAN.test(ch)))];
  if (!ks.length) return "";
  if (!jaKanji) { loadJaKanji(); return `<div class="wsec ws-kanji" data-w="${esc(w)}"></div>`; }
  const rows = ks.map(k => { const r = jaKanji[k]; if (!r) return ""; const [on, kun, zh] = r;
    return `<div class="kj"><b class="kj-c">${esc(k)}</b>${zh ? `<span class="kj-zh">${esc(zh)}</span>` : ""}<span class="kj-r">${on ? `<span class="kj-on">${esc(on)}</span>` : ""}${kun ? `<span class="kj-kun">${kunHTML(kun)}</span>` : ""}</span></div>`; }).join("");
  return rows ? `<div class="wsec ws-kanji">${rows}</div>` : "";
}
// 读音行：英语音标 /…/；日语读音已注在词上方，不另写；韩语写标准发音（和拼写不同时才有）[…]
// 单词卡写这个词在当前词频里排第几位（创始人 2026-12-17）
const rankHTML = e => Number.isFinite(e?.rank) && e.rank > 0 && e.rank < 1e6 ? `<div class="ws-rank">${famTag(e.w)}<span>${$t("rankHTML.k1fcw6", { p: e.rank.toLocaleString("en-US") })}</span></div>` : "";
const phHTML = e => !e.ph || curLang === "ja" ? "" : curLang === "ko" ? `<span class="ph ws-ph">[${esc(e.ph)}]</span>` : `<span class="ph ws-ph">/${esc(e.ph)}/</span>`;
// 第 1 栏（卡片 v3）：首行本句释义（学习段没有本句时用最常用释义），右侧眼睛展开词典释义；眼睛全局记住（settings.meanOpen）
const firstSense = mean => String(mean || "").split("\n")[0].replace(/^(?:[a-z]+\.\s*)+/, "").split(/[，；,;]/)[0].trim();
// 英语浓缩释义（#143）：data/en-brief.json，{rows: {词: 文字}}；**…** 加粗（现在的全量文件没有加粗；每个意思前是词性缩写）。没有本句释义时首行显示它，没有这个词或还没下载完时照旧显示最常用释义
let enBrief = null, enBriefP = null;
function loadEnBrief() { return (enBriefP ||= fetch("data/en-brief.json").then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(j => { enBrief = j.rows || {}; refreshBrief(); }).catch(() => { enBriefP = null; })); }
const refreshBrief = () => $$(".ws-mean[data-brief]").forEach(el => { const t = enBrief?.[el.dataset.brief], f = $(".mean-first", el); if (t && f && !f.dataset.g) { f.classList.add("mean-brief"); f.innerHTML = briefHTML(t); } el.removeAttribute("data-brief"); });
// 浓缩释义拆成词典释义的格式：「① v. 扔 ② n. 演员阵容」→「v. 扔\nn. 演员阵容」；一个意思里混两种词性的（v. 分享；n. 份额）拆成两行
const briefLines = t => String(t || "").replace(/\*\*/g, "").split(/[①-⑳]/).flatMap(x => x.trim().split(/；(?=[a-z]+\.\s)/)).map(x => x.trim()).filter(Boolean).join("\n");
const briefHTML = t => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
// 非中文界面（只在 Demo 能切，#148）：首行用翻译线程交的 data/gloss-<学习语言>.<界面语言>.json（格式同 en-brief），
// 没有这个文件或这个词时照旧显示中文；文件下载失败或没有，本次打开 App 不再重试。中文界面不走这里
const glossKey = () => uiLang() === "zh-CN" ? "" : `${curLang}.${uiLang()}`;
const gloss = {}, glossP = {};
function loadGloss(k) { return (glossP[k] ||= fetch(`data/gloss-${k}.json`).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(j => { gloss[k] = j.rows || {}; }).catch(() => { gloss[k] = {}; }).then(() => refreshGloss(k))); }
const refreshGloss = k => $$(`.ws-mean[data-gloss="${k}"]`).forEach(el => { const t = gloss[k]?.[el.dataset.w], f = $(".mean-first", el); if (t && f) { f.className = "mean-first mean-brief"; f.dataset.g = "1"; f.innerHTML = briefHTML(t); } delete el.dataset.gloss; });
function meanSecHTML(e, o = {}) {
  const gk = !e.virtual ? glossKey() : "";
  if (gk && !gloss[gk]) loadGloss(gk);
  const gl = gk ? gloss[gk]?.[e.w] : "";
  if (gl) return meanSecOut(e, o, "", gl);
  const useBrief = !o.cur && curLang === "en" && !e.virtual;
  if (useBrief && !enBrief) loadEnBrief();
  const brief = useBrief ? enBrief?.[e.w] : "";
  return meanSecOut(e, o, (useBrief && !enBrief ? ` data-brief="${esc(e.w)}"` : "") + (gk && !gloss[gk] ? ` data-gloss="${gk}" data-w="${esc(e.w)}"` : ""), brief);
}
function meanSecOut(e, o, attr, brief) {
  const first = o.cur || firstSense(e.mean), open = !!settings.meanOpen;
  if (!first && !brief) return `<div class="wsec ws-mean"><div class="mean-first muted">${$t("meanSecHTML.k0aj4g")}</div></div>`;
  return `<div class="wsec ws-mean"${attr}><div class="ety-row"><div class="mean-first${brief ? " mean-brief" : ""}">${brief ? briefHTML(brief) : esc(first)}</div><button class="icon-btn s-btn mean-eye" aria-label="${open ? $t("meanSecHTML.k02bms") : $t("meanSecHTML.k0y5ju")}" aria-expanded="${open}">${open ? ICON.eyeOn : ICON.eyeOff}</button></div>
    <div class="wbody mean mean-more"${open ? "" : " hidden"}>${meanHTML(e.mean, o.right)}</div></div>`;
}
document.addEventListener("click", ev => {
  if (!ev.target.closest?.(".mean-eye")) return;
  settings.meanOpen = !settings.meanOpen; saveSettings(); sfx("click");
  const open = settings.meanOpen;
  for (const sec of $$(".ws-mean")) { const b = $(".mean-eye", sec), m = $(".mean-more", sec); if (!b || !m) continue; m.hidden = !open; b.innerHTML = open ? ICON.eyeOn : ICON.eyeOff; b.setAttribute("aria-expanded", String(open)); b.setAttribute("aria-label", open ? $t("top.k02bms") : $t("top.k0y5ju")); }
});
// ---------- 单词卡同族词、词根词源块、词缀卡（#156，设计规格/单词卡同族词/，创始人 2026-12-19 定稿）----------
// 常见词缀：意思 + 例词（例词里的词缀用 [] 标出）。同族词按这张表拆开；表里没有的部分不拆
const AFX_INFO = {
  "un-": [$t("AFX_INFO.k11yad"), "[un]happy [un]known [un]usual [un]fair"], "dis-": [$t("AFX_INFO.k0ln3o"), "[dis]like [dis]appear [dis]honest [dis]cover"],
  "in-": [$t("AFX_INFO.k0ivzs"), "[in]correct [in]visible [in]side [in]come"], "im-": [$t("AFX_INFO.k0ivzs"), "[im]possible [im]polite [im]port"],
  "il-": [$t("AFX_INFO.k02bpj"), "[il]legal [il]logical"], "ir-": [$t("AFX_INFO.k02bpj"), "[ir]regular [ir]responsible"], "non-": [$t("AFX_INFO.k0df0k"), "[non]stop [non]sense"],
  "mis-": [$t("AFX_INFO.k1ft5e"), "[mis]take [mis]understand [mis]lead"], "re-": [$t("AFX_INFO.k150zu"), "[re]do [re]turn [re]build [re]write"],
  "pre-": [$t("AFX_INFO.k1obnx"), "[pre]view [pre]pare [pre]dict"], "post-": [$t("AFX_INFO.k07bgr"), "[post]war [post]pone"],
  "inter-": [$t("AFX_INFO.k1kcpk"), "[inter]net [inter]view [inter]act [inter]change"], "multi-": [$t("AFX_INFO.k08oj8"), "[multi]ple [multi]media [multi]cultural"],
  "trans-": [$t("AFX_INFO.k17qxz"), "[trans]port [trans]form [trans]late"], "supra-": [$t("AFX_INFO.k1uszw"), "[supra]national"],
  "over-": [$t("AFX_INFO.k1qy93"), "[over]work [over]look [over]come"], "under-": [$t("AFX_INFO.k0ajqg"), "[under]stand [under]line [under]ground"],
  "out-": [$t("AFX_INFO.k0g6pl"), "[out]run [out]side [out]come"], "sub-": [$t("AFX_INFO.k01t1p"), "[sub]way [sub]marine [sub]title"],
  "super-": [$t("AFX_INFO.k0vjkz"), "[super]market [super]man [super]star"], "anti-": [$t("AFX_INFO.k0irde"), "[anti]war [anti]virus"],
  "co-": [$t("AFX_INFO.k1vpoa"), "[co]operate [co]worker"], "de-": [$t("AFX_INFO.k17qpj"), "[de]code [de]crease [de]frost"], "ex-": [$t("AFX_INFO.k01hw6"), "[ex]port [ex]it [ex]-wife"],
  "en-": [$t("AFX_INFO.k1kw4n"), "[en]able [en]large [en]joy"], "em-": [$t("AFX_INFO.k1kw4n"), "[em]power [em]brace"], "be-": [$t("AFX_INFO.k1szg7"), "[be]little [be]friend [be]side"],
  "fore-": [$t("AFX_INFO.k19kox"), "[fore]cast [fore]head [fore]see"], "self-": [$t("AFX_INFO.k16xr9"), "[self]ish"], "semi-": [$t("AFX_INFO.k1lj57"), "[semi]final [semi]circle"],
  "auto-": [$t("AFX_INFO.k07i8c"), "[auto]mobile [auto]matic"], "bi-": [$t("AFX_INFO.k12482"), "[bi]cycle [bi]lingual"], "tri-": [$t("AFX_INFO.k03fny"), "[tri]angle [tri]cycle"],
  "micro-": [$t("AFX_INFO.k088ov"), "[micro]phone [micro]wave"], "tele-": [$t("AFX_INFO.k0ogwd"), "[tele]phone [tele]vision"], "counter-": [$t("AFX_INFO.k1ltvu"), "[counter]part [counter]act"],
  "-able": [$t("AFX_INFO.k1s76r"), "read[able] wash[able] comfort[able] reli[able]"], "-ably": [$t("AFX_INFO.k135ou"), "comfort[ably] reason[ably] notice[ably]"],
  "-ible": [$t("AFX_INFO.k00lfj"), "vis[ible] poss[ible] terr[ible]"], "-ibly": [$t("AFX_INFO.k1imxj"), "poss[ibly] terr[ibly]"],
  "-er": [$t("AFX_INFO.k0h52g"), "teach[er] play[er] writ[er] driv[er]"], "-or": [$t("AFX_INFO.k0n8x4"), "act[or] visit[or] edit[or]"],
  "-ee": [$t("AFX_INFO.k1cfdq"), "employ[ee] train[ee]"], "-ess": [$t("AFX_INFO.k0pam2"), "actr[ess] waitr[ess]"],
  "-ment": [$t("AFX_INFO.k0n5pc"), "move[ment] pay[ment] govern[ment] develop[ment]"], "-al": [$t("AFX_INFO.k0g6i7"), "natur[al] cultur[al] person[al] centr[al]"],
  "-ial": [$t("AFX_INFO.k0meb3"), "spec[ial] soc[ial]"], "-ise": [$t("AFX_INFO.k0dszx"), "real[ise] organ[ise] modern[ise]"],
  "-ize": [$t("AFX_INFO.k1qxr6"), "real[ize] organ[ize] modern[ize]"], "-ify": [$t("AFX_INFO.k1kw4n"), "simpl[ify] class[ify]"],
  "-ation": [$t("AFX_INFO.k0edzw"), "inform[ation] educ[ation] cre[ation]"], "-ition": [$t("AFX_INFO.k0thsl"), "compet[ition] add[ition]"],
  "-ion": [$t("AFX_INFO.k0mwby"), "act[ion] discuss[ion] opin[ion]"], "-ed": [$t("AFX_INFO.k13lep"), "interest[ed] tir[ed] excit[ed]"],
  "-ing": [$t("AFX_INFO.k0slii"), "build[ing] meet[ing] interest[ing]"], "-ism": [$t("AFX_INFO.k121sw"), "tour[ism] critic[ism] real[ism]"],
  "-ist": [$t("AFX_INFO.k1a6mz"), "art[ist] scient[ist] tour[ist]"], "-ic": [$t("AFX_INFO.k0meb3"), "artist[ic] histor[ic] scientif[ic]"],
  "-ical": [$t("AFX_INFO.k0meb3"), "histor[ical] mus[ical] log[ical]"], "-ly": [$t("AFX_INFO.k0by8r"), "quick[ly] real[ly] final[ly]"],
  "-ally": [$t("AFX_INFO.k1imxj"), "basic[ally] natur[ally]"], "-hood": [$t("AFX_INFO.k0qw15"), "child[hood] neighbour[hood] adult[hood]"],
  "-wide": [$t("AFX_INFO.k1wfpj"), "world[wide] city[wide]"], "-ity": [$t("AFX_INFO.k0gmkd"), "abil[ity] real[ity] qual[ity]"],
  "-ness": [$t("AFX_INFO.k0gmkd"), "kind[ness] dark[ness] happi[ness]"], "-less": [$t("AFX_INFO.k113g8"), "help[less] care[less] home[less]"],
  "-ful": [$t("AFX_INFO.k1paz2"), "help[ful] care[ful] beauti[ful]"], "-fully": [$t("AFX_INFO.k1imxj"), "care[fully] help[fully]"], "-lessly": [$t("AFX_INFO.k1imxj"), "care[lessly] help[lessly]"],
  "-ous": [$t("AFX_INFO.k0e1t4"), "danger[ous] fam[ous] vari[ous]"], "-ive": [$t("AFX_INFO.k0tm2t"), "act[ive] attract[ive] creat[ive]"],
  "-ish": [$t("AFX_INFO.k1bimb"), "child[ish] red[ish] self[ish]"], "-like": [$t("AFX_INFO.k1ytqi"), "child[like] life[like]"],
  "-ship": [$t("AFX_INFO.k04xvk"), "friend[ship] leader[ship] member[ship]"], "-dom": [$t("AFX_INFO.k0hsnf"), "free[dom] king[dom] bore[dom]"],
  "-ance": [$t("AFX_INFO.k0rjyf"), "perform[ance] import[ance]"], "-ence": [$t("AFX_INFO.k0rjyf"), "differ[ence] exist[ence]"],
  "-ant": [$t("AFX_INFO.k1nedg"), "assist[ant] import[ant]"], "-ent": [$t("AFX_INFO.k1nedg"), "differ[ent] stud[ent]"],
  "-ery": [$t("AFX_INFO.k1s87z"), "bak[ery] brav[ery]"], "-y": [$t("AFX_INFO.k0mop9"), "rain[y] sun[ny] health[y]"],
  "-ily": [$t("AFX_INFO.k1imxj"), "happ[ily] eas[ily]"], "-en": [$t("AFX_INFO.k1csts"), "short[en] wood[en] gold[en]"],
  "-ward": [$t("AFX_INFO.k08nm6"), "back[ward] home[ward]"], "-wards": [$t("AFX_INFO.k08nm6"), "back[wards] for[wards]"],
  "-ure": [$t("AFX_INFO.k0thsl"), "fail[ure] press[ure]"], "-age": [$t("AFX_INFO.k139yz"), "us[age] post[age]"], "-ate": [$t("AFX_INFO.k1i5fk"), "activ[ate] fortun[ate]"],
  "-ative": [$t("AFX_INFO.k0meb3"), "talk[ative] cre[ative]"], "-ory": [$t("AFX_INFO.k10slg"), "advis[ory] fact[ory]"], "-ary": [$t("AFX_INFO.k1nedg"), "station[ary] secret[ary]"],
  "-s": [$t("AFX_INFO.k1wntj"), "book[s] cat[s]"], "-es": [$t("AFX_INFO.k1wntj"), "box[es] go[es]"], "-ies": [$t("AFX_INFO.k08ymx"), "bab[ies] cit[ies]"],
};
const AFX_ALIAS = { "-is": "-ise", "-iz": "-ize" }; // nationalisation = national + is(e) + ation：ise 的 e 省掉了
const afxKey = k => AFX_ALIAS[k] || k;
const AFX_PRE = Object.keys(AFX_INFO).filter(k => k.endsWith("-")).map(k => k.slice(0, -1)).sort((a, b) => b.length - a.length);
const AFX_SUF = [...Object.keys(AFX_INFO).filter(k => k.startsWith("-")).map(k => k.slice(1)), "is", "iz"].sort((a, b) => b.length - a.length);
// 字符串整个拆成表里的词缀（拆不完返回 null）；is / iz 不能是最后一块
function afxCut(str, list, suf) {
  const memo = new Map(), go = i => { if (i === str.length) return []; if (memo.has(i)) return memo.get(i); let r = null;
    for (const a of list) if (str.startsWith(a, i)) { if (suf && (a === "is" || a === "iz") && i + a.length === str.length) continue; const t = go(i + a.length); if (t) { r = [a, ...t]; break; } }
    memo.set(i, r); return r; };
  return go(0);
}
// 一个同族词按词头拆开：[{ t: 文字, a: 词缀键（不是词缀时为空） }]；词头找不到或词缀拆不完时整个当一块
function famSplit(head, m) {
  if (m === head) return [{ t: m }];
  const stems = [...new Set([head, head.replace(/e$/, ""), head.replace(/y$/, "i"), head.replace(/y$/, ""), head.replace(/le$/, "l")])].filter(x => x.length >= 3 || x === head);
  for (const st of stems) {
    const i = m.indexOf(st); if (i < 0) continue;
    let stem = st, pre = m.slice(0, i), suf = m.slice(i + st.length);
    if (suf && suf[0] === stem.slice(-1) && /[^aeiou]/.test(suf[0]) && !afxCut(suf, AFX_SUF, true)) { stem += suf[0]; suf = suf.slice(1); } // 双写辅音：run → runn·er
    const P = pre ? afxCut(pre, AFX_PRE, false) : [], S = suf ? afxCut(suf, AFX_SUF, true) : [];
    if (!P || !S) continue; // 这个词干拆不完，换下一个（believer：believe + r 拆不开，believ + er 可以）
    return [...P.map(a => ({ t: a, a: a + "-" })), { t: stem }, ...S.map(a => ({ t: a, a: afxKey("-" + a) }))];
  }
  return [{ t: m }];
}
// 词族：词头 → 成员（en-fam）；成员 → 词头（第一次用到时建）
function famHeadOf(w) { const F = dict.fam; if (!F || curLang !== "en") return ""; if (F.members.has(w)) return w;
  if (!F.headOf) { F.headOf = new Map(); for (const [h, ms] of F.members) for (const x of ms) if (!F.headOf.has(x)) F.headOf.set(x, h); }
  return F.headOf.get(w) || ""; }
const famOf = w => { const h = famHeadOf(w); return h ? [h, ...famMembers(h)].filter(x => x !== w) : []; };
const FAM_SHOW = 8;
const famMeanOf = x => (curLang === "en" && enBrief?.[x]) || (dict.byWord.has(x) ? shortMean(entry(x)) : "");
const ICON_FAM = `<svg class="famx-ic" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="12" cy="18" r="2.4"/><path d="M6 8.4v1.6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8.4M12 12v3.6"/></svg>`;
const ICON_CHEV = `<svg class="famx-chev" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
function famBtnHTML(w) { const n = famOf(w).length; if (!n) return ""; const open = !!settings.famOpen;
  return `<button class="famx-btn" type="button" data-w="${esc(w)}" aria-expanded="${open}" aria-label="${open ? $t("famBtnHTML.k17xk2") : $t("famBtnHTML.k1fmtz")}">${ICON_FAM}<span>${$t("famBtnHTML.k0pmb2")}</span><span class="famx-n">${n}</span>${ICON_CHEV}</button>`; }
function famRowsHTML(w) {
  const h = famHeadOf(w), ws = famOf(w), more = ws.length - FAM_SHOW;
  const row = (x, i) => { const ex = i >= FAM_SHOW, z = famMeanOf(x), m = z.match(/^([a-z]+\.)\s*(.*)$/), can = dict.byWord.has(x);
    return `<div class="fx-row${ex ? " fx-extra" : ""}${can ? "" : " fx-na"}"${can ? ` role="button" tabindex="0" data-go="${esc(x)}"` : ""} data-fw="${esc(x)}"${ex ? " hidden" : ""} style="--i:${Math.min(i, FAM_SHOW - 1)}"><span class="fx-wd">`
      + famSplit(h, x).map(p => p.a ? `<button class="fx-a" type="button" data-a="${esc(p.a)}" data-w="${esc(w)}">${esc(p.t)}</button>` : `<span class="fx-r">${esc(p.t)}</span>`).join(`<i class="fx-dot">·</i>`)
      + `</span><span class="fx-zh">${m ? `<i class="pos">${esc(m[1])}</i>${esc(m[2])}` : esc(z)}</span></div>`; };
  return ws.map(row).join("") + (more > 0 ? `<button class="fx-more" type="button">${$t("famRowsHTML.k0tm05", { more })}</button>` : "");
}
function famSecHTML(w) { if (!famOf(w).length) return ""; const open = !!settings.famOpen;
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => $$(`.ws-famx[data-w="${CSS.escape(w)}"] .fx-row`).forEach(r => { const z = famMeanOf(r.dataset.fw), m = z.match(/^([a-z]+\.)\s*(.*)$/), el = $(".fx-zh", r); if (el) el.innerHTML = m ? `<i class="pos">${esc(m[1])}</i>${esc(m[2])}` : esc(z); }));
  return `<div class="wsec ws-famx${open ? " open" : ""}" data-w="${esc(w)}"><div class="famx-body"${open ? "" : " hidden"}><div class="famx-in">${famRowsHTML(w)}</div></div></div>`; }
// 词根词源行拆成一块块：AI 写的「in-（不）+ cred（相信）+ -ible（能…的）」；有一块认不出就照原文写
function etyChipsHTML(root, w) {
  const parts = root.split(/\s*\+\s*/); if (parts.length < 2) return "";
  const out = [];
  for (const p of parts) { const m = p.match(/^([A-Za-z][A-Za-z'·-]*|-[A-Za-z]+)\s*[（(]([^）)]*)[）)]$/) || p.match(/^(-?[A-Za-z]+-?)$/); if (!m) return "";
    const k = m[1], t = k.endsWith("-") && !k.startsWith("-") ? "pre" : k.startsWith("-") ? "suf" : "root";
    const sm = (m[2] || "").split("；")[0].trim(); // 块下小字：括号里的意思，遇到「；」截断
    out.push(`<span class="ec-b"><button class="ec" type="button" data-t="${t}" data-k="${esc(k)}" data-m="${esc(m[2] || "")}" data-w="${esc(w)}">${esc(k.replace(/^-|-$/g, ""))}</button>${sm ? `<span class="ec-m">${esc(sm)}</span>` : ""}</span>`); }
  return out.join(`<i class="ec-plus">+</i>`);
}
// 纸页轻刷（试玩页 A）：带通噪声，展开 2400→1400Hz，词缀卡 3000→1800Hz；滤掉 450Hz 以下
function famSnd(kind) {
  try { if (document.hidden) return; window.__sfx = (window.__sfx || []).concat("fam-" + kind);
    const vol = (settings.soundVolume ?? 30) / 30, AC = window.AudioContext || window.webkitAudioContext; if (!vol || !AC) return;
    audioCtx ||= new AC();
    const run = () => { const c = audioCtx, t = c.currentTime + 0.005, len = 0.09, buf = c.createBuffer(1, Math.ceil(c.sampleRate * len), c.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2);
      const s = c.createBufferSource(); s.buffer = buf; const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 1.4; const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 450; const g = c.createGain();
      const [f0, f1] = kind === "afx" ? [3000, 1800] : [2400, 1400]; bp.frequency.setValueAtTime(f0, t); bp.frequency.exponentialRampToValueAtTime(f1, t + len);
      g.gain.value = (kind === "close" ? 0.10 : 0.16) * vol; s.connect(bp); bp.connect(hp); hp.connect(g); g.connect(c.destination); s.start(t); };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
const reduceAnim = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function famSet(sec, open, anim) {
  const b = $(".famx-body", sec), inn = $(".famx-in", sec); if (!b) return; sec.classList.toggle("open", open);
  if (!anim || reduceAnim()) { b.hidden = !open; b.style.height = ""; return; }
  if (open) { b.hidden = false; const h = inn.offsetHeight; b.style.height = "0px"; void b.offsetHeight; b.style.height = h + "px"; sec.classList.add("pop"); setTimeout(() => sec.classList.remove("pop"), 800); }
  else { b.style.height = b.offsetHeight + "px"; void b.offsetHeight; b.style.height = "0px"; }
  clearTimeout(b._t); b._t = setTimeout(() => { b.style.height = ""; if (!settings.famOpen) b.hidden = true; }, 280);
}
// 去另一个词的单词卡：在弹层/查单词层里就换掉那一层的记录，否则照常前进
function famGo(x, from) { buzz(6); const h = "#/word/" + encodeURIComponent(x); if (from?.closest(".wsheet, .wsl")) sheetNav(h); else location.hash = h; }
// 词缀卡 / 词根卡（底部弹层）：意思、例词（一排，放不下收进「＋」）、这个词族里带它的词
function openPartCard(k, t, mean, w) {
  const key = afxKey(k), inf = AFX_INFO[key], h = famHeadOf(w), fam = h ? [h, ...famMembers(h)].filter(x => x !== w) : [];
  const has = t === "root" ? (x => x.includes(k.toLowerCase().slice(0, 4))) : (x => famSplit(h, x).some(p => p.a === key));
  const inFam = fam.filter(has), exs = t === "root" ? [] : (inf?.[1] || "").split(" ").filter(Boolean);
  const ex = x => { const p = x.replace(/[[\]]/g, ""), can = dict.byWord.has(p); return `<button class="afx-ex" type="button"${can ? ` data-go="${esc(p)}"` : " disabled"}>${esc(x).replace(/\[(.+?)\]/, "<b>$1</b>")}</button>`; };
  const tn = t === "pre" ? $t("tn.k0z7wy") : t === "suf" ? $t("tn.k0rf4v") : $t("tn.k1g863"), m = mean || inf?.[0] || "";
  const el = document.createElement("div"); el.className = "afx-card";
  el.innerHTML = `<div class="afx-hd"><span class="afx-k">${esc(t === "root" ? k : key)}</span><span class="afx-t">${tn}</span></div>${m ? `<div class="afx-m">${esc(m)}</div>` : ""}`
    + (exs.length ? `<div class="afx-sub">${$t("openPartCard.k0aylf")}</div><div class="afx-exs">${exs.map(ex).join("")}</div>` : "")
    + (inFam.length ? `<div class="afx-sub">${$t("openPartCard.k0ihfh")}</div><div class="afx-exs">${inFam.map(x => ex(x)).join("")}</div>` : "");
  const L = wgSheet("", el, "afx-sheet");
  requestAnimationFrame(() => $$(".afx-exs", el).forEach(box => { const its = $$(".afx-ex", box); if (its.length < 2) return; const top0 = its[0].offsetTop; if (its[its.length - 1].offsetTop === top0) return;
    const more = document.createElement("button"); more.type = "button"; more.className = "afx-more"; more.setAttribute("aria-label", $t("openPartCard.k1u6pv")); more.textContent = "＋"; box.append(more);
    for (let i = its.length - 1; i >= 1 && more.offsetTop !== top0; i--) its[i].hidden = true;
    more.onclick = e => { e.stopPropagation(); buzz(6); famSnd("open"); more.remove(); let n = 0; its.forEach(x => { if (x.hidden) { x.hidden = false; x.classList.add("afx-in"); x.style.setProperty("--i", n++); } }); }; }));
  el.addEventListener("click", e => { const g = e.target.closest("[data-go]"); if (!g) return; const x = g.dataset.go; L.after(() => { location.hash = "#/word/" + encodeURIComponent(x); }); });
}
document.addEventListener("click", e => {
  const t = e.target; if (!t.closest) return;
  const fb = t.closest(".famx-btn");
  if (fb) { buzz(8); settings.famOpen = !settings.famOpen; saveSettings(); const open = settings.famOpen; famSnd(open ? "open" : "close");
    $$(".famx-btn").forEach(b => { b.setAttribute("aria-expanded", String(open)); b.setAttribute("aria-label", open ? $t("top.k17xk2") : $t("top.k1fmtz")); });
    const card = fb.closest(".word-card"); $$(".ws-famx").forEach(s => famSet(s, open, !!card && card.contains(s))); return; }
  const mo = t.closest(".fx-more");
  if (mo) { const s = mo.closest(".ws-famx"), b = $(".famx-body", s), h0 = b.offsetHeight; $$(".fx-extra", s).forEach(x => x.hidden = false); mo.remove(); buzz(6); famSnd("open");
    if (!reduceAnim()) { const h1 = $(".famx-in", s).offsetHeight; b.style.height = h0 + "px"; void b.offsetHeight; b.style.height = h1 + "px"; clearTimeout(b._t); b._t = setTimeout(() => b.style.height = "", 280); } return; }
  const a = t.closest(".fx-a"); if (a) { e.stopPropagation(); buzz(8); famSnd("afx"); openPartCard(a.dataset.a, a.dataset.a.endsWith("-") ? "pre" : "suf", "", a.dataset.w); return; }
  const ec = t.closest(".ec"); if (ec) { e.stopPropagation(); buzz(8); famSnd("afx"); openPartCard(ec.dataset.k, ec.dataset.t, ec.dataset.m, ec.dataset.w); return; }
  const r = t.closest(".fx-row[data-go]"); if (r) famGo(r.dataset.go, r);
});
// 单词按长短定字号：38px 起，放不下一点点缩，最小 24px；还放不下就按音节断开折行（不占右边按钮的位置）
const WFS_MAX = 38, WFS_MIN = 24;
function fitWords(root = document) {
  for (const w of $$(".wc-l > .say-w", root)) { const box = w.parentElement; if (!box.clientWidth) continue;
    w.classList.remove("wl-wrap"); w.style.whiteSpace = "nowrap"; let fs = WFS_MAX; w.style.fontSize = fs + "px";
    const avail = box.clientWidth; while (w.scrollWidth > avail && fs > WFS_MIN) w.style.fontSize = --fs + "px";
    w.style.whiteSpace = ""; w.classList.toggle("wl-wrap", w.scrollWidth > avail); }
}
new MutationObserver(ms => { if (ms.some(m => [...m.addedNodes].some(n => n.nodeType === 1 && (n.matches?.(".wc-head") || n.querySelector?.(".wc-head"))))) requestAnimationFrame(() => fitWords()); }).observe(document.body, { childList: true, subtree: true });
addEventListener("resize", () => fitWords()); document.fonts?.ready.then(() => fitWords());
function wordCardHTML(w, acts = "", o = {}) {
  const e = entry(w);
  // 卡片头部（#156 定稿）：左边一栏 = 词频标签、单词（自动字号）、同族词按钮；右边一整块 = 上排「✓ 认识」+ 书签，下排「＋ 加入学习中」。不放播放点和英语音标（定稿只看过英语卡；韩语标准发音照旧留在单词下面）；o.vb === false 不放右边按钮
  const rk = Number.isFinite(e?.rank) && e.rank > 0 && e.rank < 1e6 ? `<div class="wc-rk">${famTag(w)}<span>${$t("rankHTML.k1fcw6", { p: e.rank.toLocaleString("en-US") })}</span></div>` : "";
  const right = o.vb === false ? acts : acts + vb2HTML(w, o.vbId);
  const wd = `<b class="w say-w" role="button" tabindex="0" lang="${curLang}">${headHTML(w)}</b>${curLang === "ko" ? phHTML(e) : ""}`;
  // 学习模式（o.flip，创始人 2026-12-19）：小卡在上、卡头在下；卡头里同族词在单词上、词频在下，「加入学习中」在上、「熟词」+ 书签在下（CSS 对调）
  const head = `<div class="wc-head${o.flip ? " flip" : ""}"><div class="wc-l">${o.flip ? famBtnHTML(w) + wd + rk : rk + wd + famBtnHTML(w)}</div>${right ? `<div class="wc-r${acts ? "" : " no-kn"}">${right}</div>` : ""}</div>`;
  return o.flip ? `${wgrpHTML(w, e, o)}\n    ${head}` : `${head}\n    ${wgrpHTML(w, e, o)}`;
}
const wgrpHTML = (w, e, o) => { const ex = o.noEx ? "" : `<div class="wsec ws-ex"><div class="all-sents"></div></div>`;
  // 学习模式：例句 → 释义 → 词根词源 → 同族词展开清单（贴着下面卡头里的同族词按钮）
  return o.flip ? `<div class="wgrp">
      ${ex}
      ${meanSecHTML(e, o)}
      ${kanjiHTML(w)}
      <div class="wnotes" data-w="${esc(w)}"></div>
      ${famSecHTML(w)}
    </div>` : `<div class="wgrp">
      ${famSecHTML(w)}
      ${meanSecHTML(e, o)}
      ${kanjiHTML(w)}
      <div class="wnotes" data-w="${esc(w)}"></div>
      ${ex}
    </div>`; };
// 学习段展示的例句：默认 3 句，「展开更多例句」每次多 3 句（N）；合格句有 4 句以上时先展示展示过的，留出没展示过的给刷题用。
// 展示过的记在 wgs.st：只加不减（收起回 3 句时不删），退役的句子去掉
function studySents(w, N = 3) {
  const ss = validSentences(w); const d = wgsOf(w); const st = d.st || []; const uses = d.u || {};
  const out = ss.filter(s => st.includes(s.en)).slice(0, N);
  for (const s of ss.filter(s => !st.includes(s.en)).sort((a, b) => (uses[a.en] || 0) - (uses[b.en] || 0))) { if (out.length >= N) break; out.push(s); }
  const valid = new Set(ss.map(s => s.en)), keep = st.filter(en => valid.has(en));
  const next = [...keep, ...out.map(s => s.en).filter(en => !keep.includes(en))];
  if ((d.s || next.length) && (next.length !== st.length || next.some(en => !st.includes(en)))) putWgs(curLang, w, { ...d, st: next }, 8000);
  return out;
}
// 未登录（AI 要登录才能用）：写明显示不了的是什么，整行可点，去账号页登录；返回回到原来的页面（#122）
const needLogin = () => { const A = aiConf(); return !A.off && A.why === "请先登录"; };
const loginRow = what => `<a class="login-row" href="#/settings/account" data-press="row">${$t("loginRow.k1lavm", { what })}<span aria-hidden="true">›</span></a>`;
document.addEventListener("click", e => { const a = e.target.closest?.(".login-row"); if (!a) return; e.preventDefault(); e.stopPropagation(); location.hash = "#/settings/account"; }, true);
const whyNoSentHTML = (w, cls = "") => needLogin() ? loginRow($t("whyNoSentHTML.k0lwqy")) : `<p class="muted ${cls}">${esc(whyNoSent(w))}</p>`;
// 没有例句时的原因
// 日语第一次生成例句前要下载分词词典（约 18MB），这期间提示下载；失败时显示原因和「重试」（走例句生成失败的流程）
const genWaitText = () => (jaTokWait ? $t("genWaitText.k0ej28") : $t("genWaitText.k0ifye"));
function whyNoSent(w) {
  const A = aiConf(); const d = wgsOf(w);
  return A.off ? $t("whyNoSent.k1y3e7") : A.why ? A.why : gen.failed.has(w) ? $t("whyNoSent.k0ytef") + gen.failed.get(w).msg : gen.noKey ? gen.err || $t("whyNoSent.k0x0ia")
    : d.short && d.shortMax === conf().maxExtra ? d.short : $t("whyNoSent.k1pypo");
}
const canRetryGen = w => !aiConf().off && !aiConf().why && (gen.failed.has(w) || gen.noKey);
function retryGen(w) { gen.failed.delete(w); gen.err = ""; gen.noKey = false; urgentSentences(w); }
// 例句列表（卡片里的「例句」一栏）：study=学习段的 3 句；否则（答题后）只有本题这一句。
// 还在生成时显示「生成中」，完成后自动填入；换句后用同一个函数重画
// 默认显示 3 句，点「展开更多例句」每次多 3 句（显示句数记在这一栏 box._n 上，换卡片就回到 3 句；创始人 2026-12-19）
function renderSentList(w, cur, alive, study) {
  const box = $(".all-sents"); if (!box || !alive()) return;
  const curEn = cur?.en, N = box._n ||= 3;
  const noMore = !!box.closest(".word-card")?.querySelector(".wc-head.flip"); // 学习模式不放「＋ 展开」（创始人 2026-12-19）
  let ss;
  if (study) ss = studySents(w, N);
  else {
    // 答题后：第 1 句是本题句子（可能刚出满次数退役，照样显示），再加另外 2 句（优先学习段展示过的、出现次数少的）
    const d = wgsOf(w); const st = d.st || [], uses = d.u || {};
    const others = validSentences(w).filter(t => t.en !== curEn).sort((a, b) => (st.includes(b.en) - st.includes(a.en)) || ((uses[a.en] || 0) - (uses[b.en] || 0)));
    ss = [...(cur ? [sentencesOf(w).find(t => t.en === curEn) || cur] : []), ...others].slice(0, N);
  }
  const pending = needsGen(w) && genPending(w) && ss.length < 3;
  const open = new Set($$(".s.open", box).map(el => el.dataset.en)); // 重画（例句生成完）时保留已展开的
  const before = new Set($$(".s", box).map(el => el.dataset.en)), fresh = s => before.size && !before.has(s.en) ? " s-in" : "";
  box.innerHTML = ss.map(s => `<div class="s ${s.en === curEn ? "cur" : ""}${fresh(s)}" data-en="${esc(s.en)}">\n      <div class="s-row"><div class="s-txt" role="button">${boldTarget(s.en, w, s)}</div><button class="icon-btn s-btn s-eye" aria-label="${$t("renderSentList.k08vmx")}" aria-expanded="false">${ICON.eyeOff}</button></div>\n      ${s.en === curEn ? zhHTML(w, s, "div", "sent-zh") : ""}\n      <div class="s-more" hidden>${s.m ? `<div class="s-m">${$t("renderSentList.k12xqb", { m: esc(s.m) })}</div>` : ""}${zhHTML(w, s, "div", "s-zh zh-force")}</div>\n      ${glossHTML(s)}</div>`).join("") + (pending ? `<p class="muted gen-wait">${genWaitText()}</p>` : ss.length && !(ss.length < 3 && gen.failed.has(w)) ? "" : `${whyNoSentHTML(w, "gen-why")}${canRetryGen(w) ? `<button class="ghost small retry-gen">${$t("renderSentList.k0lswd")}</button>` : ""}`) + exRowHTML(noMore ? "" : moreSentHTML(w, ss.length, validSentences(w).length > ss.length), ss.length > 3);
  $$(".s", box).forEach((el, i) => {
    const s = ss[i];
    const txt = $(".s-txt", el); wrapTokens(txt);
    txt.onclick = e => { if (txt._lp?.blocks(e)) return; say(s.en, false, txt); }; // 点句子读整句（长按查词松手的那次点击不读；之后再点照常读）
    bindLongPress(txt);
    const eye = $(".s-eye", el), more = $(".s-more", el);
    const setOpen = on => {
      el.classList.toggle("open", on); more.hidden = !on;
      eye.innerHTML = on ? ICON.eyeOn : ICON.eyeOff; eye.setAttribute("aria-expanded", String(on));
      eye.setAttribute("aria-label", on ? $t("setOpen.k1o1ju") : $t("setOpen.k08vmx"));
    };
    eye.onclick = () => { setOpen(!el.classList.contains("open")); fillZh(); };
    if (open.has(s.en)) setOpen(true);
  });
  $(".retry-gen", box)?.addEventListener("click", () => { retryGen(w); renderSentList(w, cur, alive, study); });
  $(".more-sent", box)?.addEventListener("click", () => {
    const redraw = () => renderSentList(w, cur, alive, study);
    buzz(6); box._n = N + 3;
    if (validSentences(w).length >= box._n || !aiUsable()) { redraw(); return; } // 已有的句子够，直接多显示 3 句，不请求生成
    moreSentences(w, box._n); redraw(); waitMore(w, redraw, alive);
  });
  $(".ex-less", box)?.addEventListener("click", () => foldSents(box, () => { box._n = 3; renderSentList(w, cur, alive, study); }));
  fillZh();
  if (pending) waitGen().then(() => renderSentList(w, cur, alive, study));
}
// 例句框最后一行（创始人 12-19 定稿，设计规格「单词卡展开和收起例句」）：显示超过 3 句时分成两半，左「＋ 展开」、右「收起」（回到 3 句）
const IC_LESS = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"></path></svg>';
const exRowHTML = (more, less) => more || less ? `<div class="ex-row">${more}${less ? `<button class="ex-less" data-press="row">${IC_LESS}${$t("exRowHTML.less")}</button>` : ""}</div>` : "";
// 收起：一段连续动作（280ms，全部同时开始同时结束）：例句框高度收到 3 句的高度、最后一行同步上移、被收起的句子用替身原地淡出、
// 「收起」半边缩没；已展开、生成过的句子留着，再点「＋ 展开」直接显示。卡片顶部滚出屏幕时平滑滚回顶部。减少动态时直接收起
function foldSents(box, rerender) {
  if (box._folding) return;
  buzz(6);
  const card = box.closest(".word-card"); if (card && card.getBoundingClientRect().top < 0) scrollTo({ top: 0, behavior: "smooth" });
  const gone = $$(".s", box).slice(3), less0 = $(".ex-less", box), row0 = $(".ex-row", box);
  if (!gone.length || !row0 || matchMedia("(prefers-reduced-motion: reduce)").matches) { rerender(); return; }
  box._folding = true;
  const pos0 = box.style.position; if (getComputedStyle(box).position === "static") box.style.position = "relative";
  const oldH = box.offsetHeight, rowY0 = row0.getBoundingClientRect().top;
  const ghosts = gone.map(x => { const g = x.cloneNode(true); g.classList.remove("s-in");
    g.style.cssText = `position:absolute;left:${x.offsetLeft}px;top:${x.offsetTop}px;width:${x.offsetWidth}px;margin:0;pointer-events:none`; return g; });
  const less = less0.cloneNode(true); less.disabled = true;
  // 重画前先把高度固定在旧高度（顶对齐）：页面不会一下子变短，滚下去时浏览器不会突然把页面往上跳
  box.style.height = oldH + "px"; box.style.alignContent = "start"; box.style.overflow = "hidden";
  rerender();
  const row = $(".ex-row", box);
  const done = () => { box._folding = false; ghosts.forEach(g => g.remove()); less.remove(); box.style.overflow = box.style.alignContent = box.style.height = ""; box.style.position = pos0; };
  if (!row) { done(); return; }
  ghosts.forEach(g => box.append(g)); row.append(less);
  // 新高度 = 最后一行底边 + 下边距和内边距（不放开高度去量，免得页面变短）；例句框是 grid，动画期间要顶对齐，不然各行会被拉开
  const bs = getComputedStyle(box), newH = row.offsetTop + row.offsetHeight + parseFloat(getComputedStyle(row).marginBottom) + parseFloat(bs.paddingBottom) + parseFloat(bs.borderBottomWidth);
  const dy = rowY0 - row.getBoundingClientRect().top, DUR = 280, EASE = "cubic-bezier(.4,0,.2,1)";
  less.style.overflow = "hidden"; less.style.whiteSpace = "nowrap";
  const anims = [
    box.animate([{ height: oldH + "px" }, { height: newH + "px" }], { duration: DUR, easing: EASE }),
    row.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: DUR, easing: EASE }),
    ...ghosts.map(g => g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out", fill: "forwards" })),
    less.animate([{ flexBasis: "34%", opacity: 1 }, { flexBasis: "0%", opacity: 0 }], { duration: DUR, easing: EASE, fill: "forwards" }),
  ];
  anims[0].finished.catch(() => {}).then(() => { done(); anims.forEach(a => a.cancel()); });
}
// 「＋ 展开」按钮（创始人 2026-12-18 设计师规格，12-19 改名）：例句内框最后一行；还有没显示的句子时直接展开；
// 句子都显示了、要生成时：生成中变灰不能点，没登录写「未登录，无法生成例句」
function moreSentHTML(w, shown, hasMore) {
  if (hasMore) return `<button class="more-sent" data-press="row">${$t("moreSentHTML.k1hjob", { plus: ICON.plus })}</button>`;
  if (needLogin()) return `<a class="login-row more-login" href="#/settings/account" data-press="row">${$t("moreSentHTML.k1bz15")}<span aria-hidden="true">›</span></a>`;
  if (!aiUsable() || !shown) return "";
  const busy = gen.busy.has(w);
  return `<button class="more-sent" data-press="row"${busy ? " disabled" : ""}>${busy ? $t("moreSentHTML.k0q5u1") : $t("moreSentHTML.k1hjob", { plus: ICON.plus })}</button>`;
}
// 要显示 n 句、已有的不够才调用：多备的句数（wgs.more）至少到 n − 3，要备的句数（sentTarget）就不少于 n；不传 n（失败后重试）照原来的句数再生成
function moreSentences(w, n = 3 + moreOf(w)) {
  if (!aiUsable() || gen.busy.has(w)) return;
  const L = curLang, d = wgsOf(w, L); const { short, shortMax, ...rest } = d;
  putWgs(L, w, { ...rest, more: Math.max(d.more || 0, n - 3) });
  shp.asked.delete(L + ":" + w); // 多要的句子也先交函数补进共用表（满 8 句后才存个人的）
  gen.failed.delete(w); gen.want = gen.want.filter(x => x !== w);
  const mine = claimInflight([w], L); if (mine.length) runBatch(mine, L);
}
// 生成完（或失败）后重画；失败时提示，点提示再试一次
function waitMore(w, redraw, alive) {
  const step = () => waitGen().then(() => { if (!alive()) return; if (gen.busy.has(w)) { redraw(); step(); return; } redraw(); if (genFailed(w)) toast($t("step.k12fax"), 4000, () => { if (!alive()) return; moreSentences(w); redraw(); waitMore(w, redraw, alive); }); });
  step();
}
// 例句里的每个英文单词包成 .tk，长按可以查词
function wrapTokens(root) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const nodes = [];
  for (let n; (n = walk.nextNode());) nodes.push(n);
  for (const n of nodes) {
    const parts = n.textContent.split(/([A-Za-z][A-Za-z'’-]*)/); if (parts.length < 2) continue;
    const frag = document.createDocumentFragment();
    parts.forEach((t, i) => { if (!t) return; if (i % 2) { const sp = document.createElement("span"); sp.className = "tk"; sp.textContent = t; frag.appendChild(sp); } else frag.appendChild(document.createTextNode(t)); });
    n.replaceWith(frag);
  }
}
// 长按（≥560ms，手指不移动）例句里的某个词（卡片 v3：按住时词慢慢缩小，按满弹回并选中、轻震）：选中它，从底部弹出这个词的小卡片；长按不朗读
// 长按松手时带出的那次点击不算（触摸时这次点击会落在刚弹出的遮罩上）：手指还按着时的点击、和抬起后紧接着的那一次点击都挡住，之后的点击照常。在窗口上监听，手指在哪里抬起都算
function releaseGuard() {
  const g = { held: true, ev: null, blocks: e => g.held || (!!e && e === g.ev) };
  const eat = e => { g.ev = e; off(); };
  const off = () => removeEventListener("click", eat, true);
  const up = () => { g.held = false; removeEventListener("pointerup", up, true); removeEventListener("pointercancel", up, true); addEventListener("click", eat, true); setTimeout(off, 600); };
  addEventListener("pointerup", up, true); addEventListener("pointercancel", up, true);
  return g;
}
const LONG_MS = 560;
function bindLongPress(txt) {
  let timer = 0, x0 = 0, y0 = 0, cur = null;
  const stop = () => { clearTimeout(timer); timer = 0; cur?.classList.remove("pressing"); cur = null; };
  txt.addEventListener("pointerdown", e => {
    txt._lp = null; // 新的一次按下：上一次的拦截作废
    const tk = e.target.closest(".tk"); if (!tk) return;
    x0 = e.clientX; y0 = e.clientY; stop();
    cur = tk; tk.classList.add("pressing");
    timer = setTimeout(() => {
      timer = 0; tk.classList.remove("pressing"); cur = null;
      try { navigator.vibrate?.(10); } catch {}
      sfx("click");
      const g = releaseGuard(); txt._lp = g; openWordSheet(tk, g);
    }, LONG_MS);
  });
  // 按住时手指移动超过 10px：取消，复原，这次也不朗读（让页面正常滚动、左右滑卡）
  txt.addEventListener("pointermove", e => { if (timer && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) { stop(); txt._lp = { blocks: () => true }; } });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) txt.addEventListener(ev, stop);
  txt.addEventListener("contextmenu", e => e.preventDefault());
}
let closeSheet = null;
function openWordSheet(tk, guard, so = {}) { // so.onClose：关掉后调用；so.stack：叠在已打开的弹层上，不关它
  const under = so.stack ? closeSheet : null; if (!so.stack) closeBoxes();
  $$(".tk.sel").forEach(x => x.classList.remove("sel")); tk.classList.add("sel");
  const raw = tk.dataset.b || tk.textContent.replace(/’/g, "'"); let w = tk.dataset.k || toWord(raw);
  if (curLang === "en" && !(w && dict.byWord.has(w))) { const b = C.tokens(raw)[0]?.base; if (b && b !== raw) w = toWord(b) || w; } // 缩写（It's、Don't、won't）查去掉缩写后的词（R55-15）
  const known = !!(w && dict.byWord.has(w));
  const m = document.createElement("div"); m.className = "wsheet-mask";
  m.innerHTML = `<div class="wsheet" role="dialog" aria-label="${esc(known ? w : raw)}"><div class="wsheet-bar"></div>
    ${known ? `<div class="word-card wsheet-card">${wordCardHTML(w, "", { noEx: true, vbId: "sh-vb" })}</div><a class="sheet-more" href="#/word/${encodeURIComponent(w)}">${$t("openWordSheet.k1yavb")}</a>`
      : `<div class="wline"><b class="w">${esc(raw)}</b></div><p class="muted sheet-none">${$t("openWordSheet.k0qwh0")}</p>`}</div>`;
  // 关闭：弹层 200ms 滑出（滑出期间换成 -out 类名，不再算打开的弹层）；减少动态效果时直接去掉
  let rel = null;
  const done = popped => { if (!m.isConnected || m.classList.contains("wsheet-mask-out")) return;
    const sh = $(".wsheet", m); m.className = "wsheet-mask-out"; if (sh) sh.className = "wsheet-out"; m.onclick = null;
    if (reduceMotion()) m.remove(); else setTimeout(() => m.remove(), 260);
    openBoxes.delete(done); if (closeSheet === done) closeSheet = under && openBoxes.has(under) ? under : null; tk.classList.remove("sel"); if (popped !== true) rel?.(); so.onClose?.(); };
  openBoxes.add(done); closeSheet = done;
  m.onclick = e => { if (e.target === m && !guard?.blocks(e)) done(); }; // 松手带出的点击落在遮罩上，不算点遮罩关闭
  // 查看完整卡片：用卡片页换掉弹层那条记录，卡片页返回直接回到原页面
  $(".sheet-more", m)?.addEventListener("click", e => { e.preventDefault(); sheetNav(e.currentTarget.getAttribute("href")); });
  swipeClose($(".wsheet", m), $(".wsheet", m), done);
  document.body.appendChild(m);
  rel = trackSheet(() => done(true));
  if (known) {
    const sw = $(".say-w", m); sw.onclick = () => say(w, false, sw);
    bindVbBtn(w, "sh-vb");
    genNotes([w]); refreshNotes();
  }
}
// 单词本里点开一个词
async function wordView(g, raw) {
  // 从学习、词库列表等处打开完整卡片：返回回到原来的页面（R55-11）；从单词本或直接打开：回单词本
  setTop("#/books"); setTab("books"); // 返回回到来的页面（学习、词库、单词本），直接打开时回单词本
  if (!(await needDict(g))) return;
  const w = toWord(raw);
  if (!w) { replaceHash("#/books"); return; }
  const my = ++cardGen; const alive = () => my === cardGen && g === view.gen;
  if (validSentences(w).length < 3) urgentSentences(w);
  const p = progOf(w);
  V().innerHTML = `<div class="card word-card study-card">${wordCardHTML(w, knownBtnHTML(w, "w-known"), { vbId: "w-vb", vb2: true })}</div>`;
  { const sw = $(".say-w"); sw.onclick = () => say(w, false, sw); }
  $("#w-known").onclick = () => { sfx("click"); buzz(); const g0 = view.gen;
    if (progOf(w)?.known) { unmarkKnown(w); toast($t("onclick.k0smvw")); } else { const back = knownSnap(w); markKnown(w); knownUndo(() => { back(); if (view.gen === g0) wordView(g0, w); }); }
    wordView(view.gen, w).then(() => $("#w-known")?.classList.add("pop")); };
  bindVbBtn(w, "w-vb");
  renderSentList(w, null, alive, true);
  refreshNotes();
  if (settings.autoSay) say(w, true);
}

// ---------- 选择词库（首页当前词库的「⋯」）----------
let lexTab = ""; // 选择词库页停在哪一类：exam / fam（#130），这次打开 App 期间记住
// 英语考试词库也按词频的四个阶段分组（创始人 2026-12-17）：按每本书一半的词落在第几名放（中位名次：中考 1,150、高考 2,550 / 四级 3,430、考研 5,660 / 雅思 7,600、六级 8,000、托福 10,200 / GRE 15,600）
const EXAM_STAGE = [["zk", "gk"], ["cet4", "ky"], ["cet6", "ielts", "toefl"], ["gre"]];
// 选择词库页分组标题（创始人 2026-12-18）：只写阶段名（不写「阶段」），右边写这一阶段的词频范围
const stageHead = ([, a, b, , st]) => `<div class="section-title st-head"><span>${esc(st)}</span><span class="muted st-rng">${$t("top.k1qfrr", { p: ((a - 1) * 1000 + 1).toLocaleString(), p2: (b * 1000).toLocaleString() })}</span></div>`;
function examStages(others, row) {
  const inStage = b => EXAM_STAGE.flat().some(t => b.id === "tag:" + t);
  return FAM_STAGES.map((sg, i) => { const list = (EXAM_STAGE[i] || []).map(t => others.find(b => b.id === "tag:" + t)).filter(Boolean); return list.length ? `${stageHead(sg)}${list.map(row).join("")}` : ""; }).join("")
    + ((x => x.length ? `<div class="section-title">${$t("lexView.k1xvqk")}</div>${x.map(row).join("")}` : "")(others.filter(b => !inStage(b))));
}
async function lexView(g) {
  setTop("#/plan", $t("lexView.k17b8o")); setTab("home");
  if (!(await needDict(g))) return;
  const cur = bookById(conf().book)?.id, curIds = curBookIds();
  // 最上面单独一块「当前词库」（使用中），下面「其他词库」（选择）；不再有「详情」页（创始人 2026-12-16，#126）
  // 词库卡（创始人 2026-12-17 定稿）：左边书封面（叠层卡片，只写简称）、名字、未学 / 总数（只有数字）+ 进度条（已掌握 + 已去除）、右边方形按钮；当前词库的书是黄色
  const row = b => { const st = bookStats(b.id), on = curIds.includes(b.id), short = String(b.name).replace(/词汇$/, ""), half = b.fam && /^([A-D]\d)(.)$/.exec(short), cjk = !half && /[\u3040-\u9fff\uac00-\ud7af]/.test(short);
    return `<div class="card bookrow ${on ? "cur" : ""}" data-id="${esc(b.id)}"><div class="bk-cover${cjk ? " cjk" : ""}"><span class="bg"></span><span class="fg"><b>${half ? `${esc(half[1])}<span class="hl">${esc(half[2])}</span>` : esc(short)}</b></span></div>\n      <div class="grow"><h3>${esc(b.name)}</h3><div class="bk-line"><div class="stats bk-st"><span><b>${st.mastered + st.removed} / ${st.total}</b></span>${st.removed ? `<span class="bk-rmd">${$t("row.k040hf", { p: st.removed.toLocaleString() })}</span>` : ""}</div><div class="progress bk-prog"><div style="width:${st.total ? ((st.mastered + st.removed) / st.total * 100).toFixed(1) : 0}%"></div></div></div></div>\n      <button class="bk-more" aria-label="${$t("row.k06a5c")}">${IC_RM.more}</button>${on ? `<button class="ghost small bk-out">${$t("row.k0ycmy")}</button>` : `<button class="ghost small bk-add">${$t("row.k1s2t8")}</button>`}</div>`; }; // 只有「加入」「移出」（创始人 2026-12-18 去掉「选择」）
  const bs = books(), curBs = curIds.map(id => bs.find(b => b.id === id)).filter(Boolean);
  // 英语：顶部切换「考试背单词 / 词频背单词」（#130）；默认停在当前词库所在的那一类
  const hasFam = bs.some(b => b.fam);
  if (!hasFam) lexTab = "exam"; else if (!lexTab) lexTab = isFamBook(curIds[0]) ? "fam" : "exam";
  const others = bs.filter(b => !curIds.includes(b.id) && (!hasFam || (lexTab === "fam") === !!b.fam));
  const famRow = b => row(b).replace("</h3>", `<span class="muted bk-range">${esc(b.range)}</span></h3>`).replace('class="card bookrow', 'class="card bookrow fam-row'); // 词频范围放在词库名右下（创始人 2026-12-17）
  V().innerHTML = `<div class="tabs-wrap">${hasFam ? `<div class="seg lex-tabs" role="tablist"><button role="tab" data-t="exam" aria-selected="${lexTab === "exam"}">${$t("lexView.k0nyhs")}</button><button role="tab" data-t="fam" aria-selected="${lexTab === "fam"}">${$t("lexView.k15cib")}</button></div>` : `<span class="grow"></span>`}<button class="tab-ic" aria-label="${$t("lexView.k1c6gh")}">${IC_RM.filt}${rmStale() ? `<span class="ndot"></span>` : ""}</button></div>\n    <div class="section-title">${$t("lexView.k1cj30")}</div>${curBs.length ? `${curBs.map(b => b.fam ? famRow(b) : row(b)).join("")}${curBs.length > 1 ? `<p class="muted lex-mix">${$t("lexView.k1dwap")}</p>` : ""}` : `<div class="card lex-none muted">${$t("lexView.k0m2bg")}</div>`}\n    ${lexTab === "fam" ? FAM_STAGES.map(sg => { const L = sg[0]; const list = others.filter(b => b.fam && b.name.startsWith(L)); return list.length ? `${stageHead(sg)}${list.map(famRow).join("")}` : ""; }).join("") + `<p class="muted lex-src">${$t("lexView.k1dxvd")}</p>`
      : (curLang === "en" ? examStages(others, row) : `<div class="section-title">${$t("lexView.k1xvqk")}</div>${others.map(row).join("")}`) + `\n    <div class="section-title">${$t("lexView.k0kkaz")}</div>\n    <div class="card"><label>${$t("lexView.k0hzx9")}</label><input id="cb-name">\n      <label>${$t("lexView.k0xvz5")}</label><textarea id="cb-words" rows="5" placeholder="${$t("lexView.k188td")}"></textarea>\n      <button id="cb-add" style="width:100%;margin-top:10px">${$t("lexView.k0khvw")}</button><p class="muted" id="cb-msg"></p></div>`}`;
  $$(".lex-tabs button").forEach(t => t.onclick = () => { if (lexTab === t.dataset.t) return; lexTab = t.dataset.t; lexView(g); });
  if (!bankNow() && conf().rmLast && curLang !== "ja") loadBank().then(() => { if (g === view.gen && rmStale()) $(".tab-ic")?.insertAdjacentHTML("beforeend", `<span class="ndot"></span>`); }).catch(() => {}); // 黄点要用题库
  V().onclick = ev => {
    if (ev.target.closest("a")) return;
    if (ev.target.closest(".tab-ic")) return rmAllMenu();
    const row = ev.target.closest(".bookrow"); if (!row) return;
    if (ev.target.closest(".bk-more")) return rmBookMenu(row.dataset.id);
    // 「加入」：和当前词库一起学，留在这页；「移出」：从一起学的几本里拿掉（至少留一本）
    if (ev.target.closest(".bk-add")) { setBooks([...curIds, row.dataset.id]); toast(curIds.length ? $t("onclick.k0alej") : $t("onclick.k1lbuw")); topUp(); return lexView(g); }
    if (ev.target.closest(".bk-out")) { setBooks(curIds.filter(x => x !== row.dataset.id)); topUp(); return lexView(g); } // 只剩一本也能移出，移完当前词库为空
  }; // 点卡片本身不再换词库（创始人 2026-12-18）
  if ($("#cb-add")) $("#cb-add").onclick = () => {
    const name = $("#cb-name").value.trim() || $t("name.k1qpi7");
    const { words, m } = parseWordList($("#cb-words").value);
    if (!words.length) { $("#cb-msg").textContent = $t("onclick.k1rxru"); return; }
    const id = "wgc_" + uid();
    put("wgc", id, { name, lang: curLang, words, m, at: Date.now() });
    setConf({ book: id });
    toast($t("onclick.k1fg62", { length: words.length }));
    topUp();
    goHome(); // 新建后直接作为当前词库，回主页
  };
}

// 词库详情：浏览、筛选、撤销「已掌握」、把不会出现的词找回来学
const STATUS_NAME = { new: $t("STATUS_NAME.k15y4i"), "new-inferred": $t("STATUS_NAME.k15y4i"), learning: $t("STATUS_NAME.k1emap"), due: $t("STATUS_NAME.k0y3xx"), mastered: $t("STATUS_NAME.k1mc8y"), known: $t("STATUS_NAME.k15y4i"), inferred: $t("STATUS_NAME.k15y4i"), removed: $t("STATUS_NAME.k1h5fz") };
const GROUPS = { all: $t("GROUPS.k0q6w6"), new: $t("GROUPS.k15y4i"), learning: $t("GROUPS.k1emap"), mastered: $t("GROUPS.k1mc8y"), removed: $t("GROUPS.k1h5fz"), outside: $t("GROUPS.k1oz54") };
const inGroup = (k, x) => k === "all" || (k === "new" && (x.st.startsWith("new") || x.st === "known" || x.st === "inferred")) || (k === "learning" && (x.st === "learning" || x.st === "due")) || (k === "mastered" && x.st === "mastered") || (k === "removed" && x.st === "removed") || (k === "outside" && !x.inDict);
// ---------- 词库详情 ----------
async function bookView(g, id) {
  if (!(await needDict(g))) return;
  const b = bookById(id); setTop("#/lex"); setTab("home");
  if (!b) { replaceHash("#/lex"); return; }
  const filt = view.filter || "all";
  const list = bookEntries(b.id).map(x => ({ ...x, st: wordStatus(x.w, b.id) }));
  const shown = list.filter(x => inGroup(filt, x));
  const cnt = k => list.filter(x => inGroup(k, x)).length;
  const groups = Object.entries(GROUPS).filter(([k]) => k !== "removed" || cnt(k) || filt === k);
  // 已去除的词：按词频段整段恢复
  const remBands = filt === "removed" ? C.BANDS.map(([a, z], i) => ({ i, a, z, ws: shown.filter(x => { const r = dict.byWord.get(x.w)?.rank; return r >= a && r <= z; }).map(x => x.w) })).filter(x => x.ws.length) : [];
  V().innerHTML = `<div class="chips">${groups.map(([k, v]) => `<button class="chip ${k === filt ? "on" : ""}" data-f="${k}">${v} ${cnt(k)}</button>`).join("")}</div>
    ${filt === "removed" && shown.length ? `<div class="card"><button id="rm-all" class="ghost" style="width:100%">${$t("bookView.k058ci")}</button>${remBands.map(x => `<div class="list-item"><div class="grow">${$t("bookView.k0s4h0", { p: x.a.toLocaleString(), p2: x.z.toLocaleString(), length: x.ws.length })}</div><button class="ghost small" data-rb="${x.i}">${$t("bookView.k0flfc")}</button></div>`).join("")}</div>`
      : knownInfo().last ? `<button id="go-remove" class="ghost" style="width:100%;margin-bottom:10px">${$t("bookView.k0yb97")}</button>` : ""}
    <div class="card wl">${shown.slice(0, 300).map(x => `<div class="list-item" data-w="${esc(x.w)}"><div class="grow"><b>${x.inDict ? headHTML(x.w) : esc(x.raw)}</b> <span class="muted">${esc(shortMean(entry(x.w))) || $t("bookView.k0aj4g")}</span></div><span class="tag ${x.st === "mastered" ? "okt" : ""}">${STATUS_NAME[x.st]}</span></div>`).join("") || `<div class="empty">${$t("bookView.k0s6w7")}</div>`}
    ${shown.length > 300 ? `<p class="muted center">${$t("bookView.k198e1")}</p>` : ""}</div>
    ${b.custom ? `<button id="del-book" class="ghost small">${$t("bookView.k0ohpl")}</button>` : ""}`;
  V().onclick = async ev => {
    const f = ev.target.closest("[data-f]"); if (f) { view.filter = f.dataset.f; bookView(view.gen, id); return; }
    if (ev.target.closest("#go-remove")) { location.hash = `#/book/${encodeURIComponent(b.id)}/remove`; return; }
    if (ev.target.closest("#rm-all")) { const c0 = store.ctx(); inCtx(c0, () => restoreWords(b.id, shown.map(x => x.w))); toast($t("onclick.k0ur91")); bookView(view.gen, id); return; }
    const rb = ev.target.closest("[data-rb]"); if (rb) { const x = remBands.find(y => y.i === +rb.dataset.rb); const c0 = store.ctx(); inCtx(c0, () => restoreWords(b.id, x.ws)); toast($t("onclick.k0ur91")); bookView(view.gen, id); return; }
    const row = ev.target.closest("[data-w]"); if (!row) return;
    const w = row.dataset.w; const st = wordStatus(w, b.id);
    const acts = [];
    if (st === "removed") acts.push([$t("onclick.k13bnw"), () => restoreWords(b.id, [w])]);
    if (st === "mastered" && progOf(w)?.known) acts.push([$t("onclick.k19e9g"), () => unmarkKnown(w)]);
    if (st === "mastered" || st === "known" || st === "inferred") acts.push([$t("onclick.k1h71p"), () => relearn(w)]);
    if (st !== "mastered") acts.push([$t("onclick.k16goz"), () => markKnown(w)]);
    acts.push([$t("onclick.k1g89t"), () => say(w)]);
    const c0 = store.ctx();
    const i = await menuPick(`${w}  ${shortMean(entry(w))}`, acts.map(a => a[0]));
    if (i >= 0) { inCtx(c0, () => acts[i][1]()); if (acts[i][0] !== $t("onclick.k1g89t")) { toast($t("onclick.k0smvw")); bookView(view.gen, id); } }
  };
  $("#del-book")?.addEventListener("click", async () => {
    const c0 = store.ctx();
    if (!(await confirmBox($t("bookView.k113d7"), $t("bookView.k1t2vi")))) return;
    inCtx(c0, () => { remove([b.id]); saveSess(b.id, null); if (conf().book === b.id) setConf({ book: DEF_BOOK[curLang] }); }); goBack("#/lex"); // 几本合学里的一本被删：bookById 自动跳过它
  });
}

// ---------- 按测验结果去除（V2.1 三档；用户点了才去除，可以恢复）----------
// 依据：这本词库的词库测试；没有就用进阶测试（去除前提示先做词库测试）。答错、「不确定」「不认识」的词和正在学、学过的词不去除。
// 去除的词不算已掌握、不进学习统计、不影响词汇量；不改学习记录、不影响其他词库。正在进行的一轮不受影响，从下一轮生效。日语不提供（教研）。
function saveRemoved(bookId, words, L = curLang, tw) {
  const b = String(bookId).startsWith(MIX) && bookById(bookId);
  if (b?.mix) { const set = new Set(words); for (const m of b.mix) saveRemoved(m.id, bookWords(m.id).filter(w => set.has(w)), L, tw); return; } // 几本合学：去除、恢复对每一本都生效
  const set = new Set(words), t = (tw ?? get(idOf("wgk", L, bookId))?.data?.t ?? []).filter(w => set.has(w)); // t：按测试去除的词（不传就保留原来的，去掉已恢复的）
  put("wgk", idOf("wgk", L, bookId), { ...VP.removeRecord(words), t: [...new Set(t)] });
}
function restoreWords(bookId, ws) { const drop = new Set(ws); saveRemoved(bookId, [...removedFor(bookId)].filter(w => !drop.has(w))); }
// 档位名只用来显示（V21.TIERS 的键是内部代号，不翻译）
const TIER_NAME = { 保守: $t("TIER_NAME.k0pwi3"), 均衡: $t("TIER_NAME.k1cezw"), 激进: $t("TIER_NAME.k11adc") };
const TIER_DESC = { 保守: $t("TIER_DESC.k1ru2e"), 均衡: $t("TIER_DESC.k1uk0k"), 激进: $t("TIER_DESC.k0cvwc") };
// 仅在英语去除页有题库外的词时加载。首次离线缺表时仍可使用原题库，下次进来重试。
async function loadRemovalLookup(bank, members) {
  if (!bank.removalLookup) {
    const r = await fetch(`data/en-families-oos.${dicts.en.freq}.json`);
    if (!r.ok) throw new Error($t("loadRemovalLookup.k1jdhr"));
    const { oos } = await r.json();
    if (!Array.isArray(oos)) throw new Error($t("loadRemovalLookup.k0nj45"));
    bank.removalLookup = V21.removalLookup(bank, oos, members);
  }
  return bank.removalLookup;
}
// ---------- 选择词库页的一键去除（创始人 2026-12-18 定稿，规格 设计规格/一键去除/）----------
// 入口：切换栏右边的筛选图标 →「所有词库」；每本词库卡上的 ⋯ → 这一本。选档位在同一页的底部弹层，去除后 toast 可以撤回。
// 词汇量重新测过（最近一次去除用的测试比现在的旧）：图标上小黄点，可以按新结果重新去除：按测试去除、现在判断不会的放回来，手动去除的不动。
const IC_RM = {
  more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  filt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h11a5 5 0 0 1 0 10H8"/><path d="M8 5 4 9l4 4"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
  new: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg>'
};
// 共用底部弹层 + 本 App 的浏览记录（返回键只关弹层）；after(fn)：关掉弹层、退掉那条记录之后再做 fn
function wgSheet(title, content, cls) {
  let rel = null, relP = null, shut = false;
  const L = openUISheet({ title, content, cls, label: title, history: false, onClose: () => { shut = true; if (!relP) relP = rel ? rel() : Promise.resolve(); } });
  rel = trackSheet(() => { relP = Promise.resolve(); L.close(); });
  L.after = fn => { if (!shut) L.close(); (relP || Promise.resolve()).then(() => setTimeout(fn, 60)); };
  return L;
}
const rmRows = rows => `<div class="ui-setlist">${rows.map((x, i) => `<div class="ui-setrow${x.off ? " off" : ""}" role="button" tabindex="0" data-i="${i}">${x.dot ? `<span class="ndot"></span>` : ""}${x.ic}<span class="ui-grow">${x.t}</span>${x.sub ? `<span class="sub">${x.sub}</span>` : ""}</div>`).join("")}</div>`;
function rmMenu(title, rows) {
  const L = wgSheet(title, rmRows(rows), "rm-sheet");
  L.el.addEventListener("click", e => { const r = e.target.closest(".ui-setrow"); if (!r || r.classList.contains("off")) return; const x = rows[+r.dataset.i]; L.after(x.go); });
}
const rmT = id => get(idOf("wgk", curLang, id))?.data?.t || [];
const rmAllIds = () => books().map(b => b.id);
const rmCount = ids => { const u = new Set(); for (const id of ids) for (const w of removedFor(id)) u.add(w); return u.size; };
const lexRedraw = () => { if (view.name === "lex") lexView(view.gen); };
// 词汇量重新测过：返回新的测试结果（要显示黄点），否则 null
function rmStale() {
  const L = conf().rmLast; if (!L?.ids?.length || curLang === "ja" || !bankNow()) return null;
  const rec = basisFor(""); if (!rec || !((rec.completedAt || 0) > (L.at || 0))) return null;
  return L.ids.some(id => rmT(id).length) ? rec : null;
}
function rmAllMenu() {
  const n = rmCount(rmAllIds()), rows = [];
  if (rmStale()) rows.push({ dot: true, ic: IC_RM.new, t: $t("rmAllMenu.k1p0r8"), go: reRemove });
  if (curLang !== "ja") rows.push({ ic: IC_RM.filt, t: $t("rmAllMenu.k0tmhk"), go: () => rmTierSheet(rmAllIds()) });
  rows.push({ ic: IC_RM.undo, t: $t("rmAllMenu.k0qaff"), sub: n ? $t("rmAllMenu.k0ctb5", { p: n.toLocaleString() }) : "", off: !n, go: () => rmRestore(rmAllIds()) });
  rmMenu($t("rmAllMenu.k00zm2"), rows);
}
function rmBookMenu(id) {
  const b = books().find(x => x.id === id); if (!b) return;
  const n = removedFor(id).size, rows = [{ ic: IC_RM.list, t: $t("rows.k05e95"), go: () => openListSheet("book", id) }];
  if (curLang !== "ja") rows.push({ ic: IC_RM.filt, t: $t("rmBookMenu.k0tmhk"), go: () => rmTierSheet([id]) });
  rows.push({ ic: IC_RM.undo, t: $t("rmBookMenu.k1fubg"), sub: n ? $t("rmBookMenu.k0ctb5", { p: n.toLocaleString() }) : "", off: !n, go: () => rmRestore([id]) });
  rmMenu(b.name, rows);
}
function rmRestore(ids) {
  const n = rmCount(ids), c0 = store.ctx();
  inCtx(c0, () => { for (const id of ids) if (removedFor(id).size) saveRemoved(id, [], curLang, []); });
  lexRedraw(); toast($t("rmRestore.k1y7wu", { p: n.toLocaleString() }));
}
// 撤回用：去除前这些词库的去除记录和 rmLast
function rmSnap(ids) { return { last: conf().rmLast ?? null, k: ids.map(id => [id, get(idOf("wgk", curLang, id))?.data ?? null]) }; }
function rmBack(sn, c0) { inCtx(c0, () => { for (const [id, d] of sn.k) put("wgk", idOf("wgk", curLang, id), d || { ...VP.removeRecord([]), t: [] }); setConf({ rmLast: sn.last }); }); lexRedraw(); toast($t("rmBack.k1ndey")); }
function toastUndo(msg, undo, ms = 6000) {
  toast(msg, ms);
  const t = $("#toast"); t.classList.add("act"); t.innerHTML = `<span>${esc(msg)}</span><b role="button" tabindex="0">${$t("toastUndo.k0stug")}`;
  $("b", t).onclick = () => { clearTimeout(toast.t); t.classList.remove("show", "act"); undo(); };
}
// 算候选词：ids 里每本没去除（manual = true 时只排除手动去除的）、没学过的词合在一起；英语有题库外的词时加载补充排名
async function rmPrep(ids, rec, manualOnly) {
  const bank = bankNow(), prog = knownInfo().prog, per = new Map(), all = new Set(), live = new Set();
  for (const id of ids) {
    const rm = removedFor(id), t = new Set(rmT(id)), keep = manualOnly ? new Set([...rm].filter(w => !t.has(w))) : rm, ws = bookWords(id); per.set(id, { ws, keep });
    for (const w of ws) { if (!keep.has(w)) { live.add(w); if (!prog.get(w)) all.add(w); } }
  }
  const cands = [...all]; let lookup = bank.itemOf, notice = "";
  if (curLang === "en" && V21.bookCover(cands, bank.itemOf) < cands.length) { try { lookup = await loadRemovalLookup(bank, dict.fam?.members); } catch { notice = $t("removeView.k0l2g3"); } }
  return { rec, per, cands, live, lookup, notice };
}
async function rmBasis(ids) {
  if (!bankNow()) { toast($t("removeView.k1ay89")); try { await loadBank(); } catch (e) { toast(e.message); return null; } }
  const rec = basisFor(ids.length === 1 ? ids[0] : ""); if (!rec) { toast($t("removeView.k1yvhg")); return null; }
  return rec;
}
async function rmTierSheet(ids) {
  const rec = await rmBasis(ids); if (!rec) return;
  const P = await rmPrep(ids, rec, false);
  const name = ids.length === 1 ? books().find(b => b.id === ids[0])?.name || "" : "";
  const when = new Date(rec.completedAt).toLocaleDateString("zh-CN");
  const rows = Object.keys(V21.TIERS).map(k => ({ k, ...V21.removeStats(rec, P.cands, P.lookup, k) }));
  const html = `<div class="rm-scope">${ids.length > 1 ? $t("html.k09z00", { length: ids.length }) : $t("html.k0ry78", { name: esc(name) })} · ${$t("removeView.k1k7gf", { p: TEST_KINDS[rec.kind], when: esc(when) })}</div>${P.notice ? `<p class="muted small rm-scope">${esc(P.notice)}</p>` : ""}
    <div class="tier-list">${rows.map(x => `<div class="tier-row"><div class="grow"><b>${TIER_NAME[x.k] || x.k}</b><div class="muted small">${TIER_DESC[x.k]}</div><div class="small">${$t("removeView.k10nv9", { p: x.n.toLocaleString(), p2: x.unknown.toLocaleString(), p3: (P.live.size - x.n).toLocaleString() })}</div></div><button class="ghost small" data-tier="${x.k}" ${x.n ? "" : "disabled"}>${$t("removeView.k1riq6")}</button></div>`).join("")}</div>`;
  const L = wgSheet($t("removeView.k0yb97"), html, "rm-sheet tier-sheet"), c0 = store.ctx();
  L.el.addEventListener("click", e => { const t = e.target.closest("[data-tier]"); if (!t || t.disabled) return; L.after(() => rmDo(ids, t.dataset.tier, P, name, c0)); });
}
function rmDo(ids, k, P, name, c0) {
  const ws = new Set(V21.removable(P.rec, P.cands, P.lookup, k)), sn = rmSnap(ids), got = new Set(); let nb = 0;
  inCtx(c0, () => {
    for (const id of ids) { const { ws: bw } = P.per.get(id), rm = removedFor(id), add = bw.filter(w => ws.has(w) && !rm.has(w)); if (!add.length) continue; nb++; add.forEach(w => got.add(w)); saveRemoved(id, [...rm, ...add], curLang, [...rmT(id), ...add]); }
    const L = conf().rmLast; setConf({ rmLast: { tier: k, at: P.rec.completedAt, ids: [...new Set([...(L?.ids || []), ...ids])] } });
  });
  lexRedraw(); topUp();
  toastUndo(ids.length > 1 ? $t("rmDo.k1h4pm", { nb, p: got.size.toLocaleString() }) : $t("rmDo.k1mzin", { name, p: got.size.toLocaleString() }), () => rmBack(sn, c0));
}
async function reRemove() {
  const L = conf().rmLast, rec = rmStale(); if (!rec) return;
  const ids = L.ids.filter(id => books().some(b => b.id === id)), c0 = store.ctx();
  const P = await rmPrep(ids, rec, true), ws = new Set(V21.removable(rec, P.cands, P.lookup, L.tier)), sn = rmSnap(ids), added = new Set(), back = new Set();
  inCtx(c0, () => {
    for (const id of ids) { const { ws: bw, keep } = P.per.get(id), oldT = new Set(rmT(id)), newT = bw.filter(w => ws.has(w) && !keep.has(w));
      newT.forEach(w => { if (!oldT.has(w)) added.add(w); }); const nt = new Set(newT); oldT.forEach(w => { if (!nt.has(w)) back.add(w); });
      saveRemoved(id, [...keep, ...newT], curLang, newT); }
    setConf({ rmLast: { ...L, at: rec.completedAt } });
  });
  for (const w of added) back.delete(w); // 在别的词库里又去除了的不算放回
  lexRedraw(); topUp();
  toastUndo($t("reRemove.k0rcer", { p: added.size.toLocaleString(), p2: back.size.toLocaleString() }), () => rmBack(sn, c0));
}
async function removeView(g, id) {
  if (!(await needDict(g))) return;
  const b = bookById(id); setTop("#/plan", $t("removeView.k0yb97")); setTab("home");
  if (!b) { replaceHash("#/lex"); return; }
  if (curLang === "ja") { V().innerHTML = `<div class="card center"><p>${$t("removeView.k0ic1r")}</p></div>`; return; }
  if (!bankNow()) { loading($t("removeView.k1ay89")); try { await loadBank(); } catch (e) { if (g === view.gen) V().innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; } if (g !== view.gen) return; }
  const bank = bankNow(); const rec = basisFor(b.id);
  const bookN = bookWords(b.id).length; const cover = V21.bookCover(bookWords(b.id), bank.itemOf); const nBook = Math.min(cover, V21.bookBudget(cover));
  const eduRow = `<label class="row-switch"><span class="grow">${$t("eduRow.k1wbq5")}</span><input type="checkbox" id="rm-edu" ${conf().eduSeg ? "checked" : ""}></label>`;
  const bookBtn = ""; // 词库测试入口已去掉（创始人 2026-12-17）
  if (!rec) {
    V().innerHTML = `<div class="card center"><p>${$t("removeView.k1yvhg")}</p><a class="btn" href="#/go" style="display:block;text-align:center">${$t("removeView.k0qfy1")}</a></div>`;
    return;
  }
  let lookup = bank.itemOf, rankNotice = "";
  if (curLang === "en" && cover < bookN) {
    try { lookup = await loadRemovalLookup(bank, dict.fam?.members); }
    catch { rankNotice = `<p class="muted small">${$t("removeView.k0l2g3")}</p>`; }
    if (g !== view.gen) return;
  }
  const removed = removedFor(b.id); const prog = knownInfo().prog;
  const cands = bookWords(b.id).filter(w => !removed.has(w) && !prog.get(w));
  const rows = Object.keys(V21.TIERS).map(k => ({ k, ...V21.removeStats(rec, cands, lookup, k) }));
  const when = new Date(rec.completedAt).toLocaleDateString("zh-CN");
  V().innerHTML = `<div class="card"><div class="muted small">${$t("removeView.k1k7gf", { p: TEST_KINDS[rec.kind], when: esc(when) })}</div>${rankNotice}\n      ${rows.map(x => `<div class="list-item tier-row"><div class="grow"><b>${TIER_NAME[x.k] || x.k}</b><div class="muted small">${TIER_DESC[x.k]}</div>\n        <div class="small">${$t("removeView.k10nv9", { p: x.n.toLocaleString(), p2: x.unknown.toLocaleString(), p3: (x.left + (bookN - cands.length - removed.size)).toLocaleString() })}</div></div>\n        <button class="ghost small" data-tier="${x.k}" ${x.n ? "" : "disabled"}>${$t("removeView.k1riq6")}</button></div>`).join("")}</div>\n    <div class="card">${eduRow}${bookBtn}</div>`;
  $("#rm-edu").onchange = e => setConf({ eduSeg: e.target.checked });
  $("#rm-book") && ($("#rm-book").onclick = () => { sfx("click"); location.hash = `#/test/book/${encodeURIComponent(b.id)}`; });
  V().onclick = async ev => {
    const t = ev.target.closest("[data-tier]"); if (!t || t.disabled) return;
    const c0 = store.ctx(); const k = t.dataset.tier;
    if (rec.kind !== "book" && cover && !rec.go) {
      const go = await confirmBox($t("go.k1hx3a"), $t("go.k00hnf"), $t("go.k1eolp"));
      if (go === null || g !== view.gen) return;
      if (go) { location.hash = `#/test/book/${encodeURIComponent(b.id)}`; return; }
    }
    const ws = V21.removable(rec, cands, lookup, k);
    inCtx(c0, () => saveRemoved(b.id, [...removedFor(b.id), ...ws]));
    toast($t("onclick.k15927", { length: ws.length })); goBack("#/plan");
  };
}

// ---------- 学习（新词）和复习（到期的词）：两个入口，各自一轮 ----------
// 学习：先「学习段」逐词看卡片（左滑下一张、右滑上一张），再「刷题段」用学习段没出现过的例句出题；复习只有刷题段。
// 一轮绑定账号 + 词库（复习是 @review）+ 日期，存在本机，关掉 App 再打开能接着背；每个词一轮里最多出 3 次（答错后再出 2 次）
const MAX_TRIES = 3;
const REVIEW = "@review";
// 「学习中」一轮（主页学习中卡）：学习中里的词 + 到期复习的词；学习中的词同一天连续答对 3 次就移出学习中，之后按间隔复习
const VBK = "@vb", VB_DAY_OK = 3, VB_MAX_TRIES = 6;
const vbLearnWords = () => vocabList().map(x => x.w).filter(w => entry(w) && !entry(w).virtual);
// 一轮的存档按语言分开（英语沿用旧键）；存档里记 lang，存的时候按存档自己的语言存，切换语言后晚到的保存不会写进另一种语言
const sessKey = (book, L = curLang) => lsKey("wg_sess", L, `${ownerKey()}_${book}`);
function loadSess(book) {
  const s = readLS(sessKey(book));
  if (!s.q || s.owner !== ownerKey() || s.book !== book || s.day !== dayKey() || !s.q.length || (s.lang || "en") !== curLang) return null;
  if (!s.kind) Object.assign(s, { kind: "learn", phase: "quiz", study: [], si: 0 }); // 旧版留下的一轮：直接刷题
  if (s.kind === "vb" && !s.wave && !s.final) return null; // 精准学习以前的学习中一轮：按新做法重开
  return s;
}
function saveSess(book, s) { writeLS(sessKey(book, s?.lang || curLang), s); }
function newSess(book) {
  const review = book === REVIEW; const c = conf();
  if (book === VBK) {
    const s = { owner: ownerKey(), lang: curLang, book, kind: "vb", day: dayKey(), created: Date.now(), wave: 0, doneW: [], allRes: {}, q: [], words: [], newWords: [], study: [], phase: "list", si: 0, tries: {}, first: {}, res: {} };
    s.nW = Math.ceil(new Set([...vbLearnWords(), ...dueWords()]).size / vbWave()) || 1; s.hasFin = vbLearnWords().length ? 1 : 0;
    vbNextWave(s); return s;
  }
  if (review) { const ws = dueWords().slice(0, 80);
    return { owner: ownerKey(), lang: curLang, book, kind: "review", day: dayKey(), created: Date.now(), q: ws.map(w => ({ w, isNew: false })), words: [...ws], newWords: [], study: [], phase: "quiz", si: 0, tries: {}, first: {}, res: {} }; }
  // 每一轮 = 本轮新词（每轮 N 个，受每日上限）+ 到期的复习词（最多 N 个，先到期先出）；先出「本轮清单」（#137）
  const fresh = freshWords(Math.min(roundN(c), Math.max(0, dayCap(c) - todayCounts().fresh)));
  const due = dueWords().filter(w => !fresh.includes(w)).slice(0, roundN(c));
  const ws = [...fresh, ...due];
  return { owner: ownerKey(), lang: curLang, book, kind: "learn", day: dayKey(), created: Date.now(), q: [...fresh.map(w => ({ w, isNew: true })), ...due.map(w => ({ w, isNew: false }))], words: ws, newWords: [...fresh],
    study: [...fresh], phase: ws.length ? "list" : "quiz", si: 0, tries: {}, first: {}, res: {} };
}
// 精准学习（创始人 2026-12-18）：学习中的词（再加到期复习的词）每波 VB_WAVE 个；每波先出清单（学习 / 做题），每个词做对一次这一波就完；
// 全部学完后，今天单词go 做错的词再一起练一遍（每个做对一次）。同一天连续做对 3 次移出学习中（answered 里）
const vbWave = () => Math.max(1, roundN()); // #153：每波词数 = 主页「每轮」（原来固定 7）；∞ = 一波全出
function vbNextWave(s) {
  s.doneW = [...new Set([...s.doneW, ...s.words])]; Object.assign(s.allRes, s.res);
  Object.assign(s, { res: {}, tries: {}, si: 0, phase: "list" });
  let ws = [], fin = false;
  if (!s.final) ws = [...new Set([...vbLearnWords(), ...dueWords()])].filter(w => !s.doneW.includes(w)).slice(0, vbWave());
  if (!ws.length && !s.final) { fin = true; ws = s.doneW.filter(w => entry(w) && vocabCardOf(w)); } // 总复习：今天各波学过、还在学习中的词，一直出到每个都连续答对 3 次（创始人 2026-12-18）
  if (!ws.length) { s.q = []; s.words = []; return false; }
  if (fin) s.final = 1; else s.wave++;
  const vb = new Set(vbLearnWords());
  Object.assign(s, { q: ws.map(w => ({ w, isNew: vb.has(w) })), words: ws, study: [...ws] });
  return true;
}
let sess = null, cardGen = 0;
async function learnView(g, review, arg) {
  setTop("#/"); setTab("home");
  if (!(await needDict(g))) return;
  if (!testReady()) { replaceHash("#/"); return; }
  document.body.classList.add("studying");
  if (!review && arg !== "vb" && conf().book === NONE) { document.body.classList.remove("studying"); replaceHash("#/lex"); return; } // 空词库：去选词库
  const id = review ? REVIEW : arg === "vb" ? VBK : bookById(conf().book)?.id || "";
  if (!sess || sess.book !== id || sess.owner !== ownerKey()) sess = loadSess(id) || newSess(id);
  if (!sess.q.length && !Object.keys(sess.res).length) { sess = null; document.body.classList.remove("studying"); V().innerHTML = `<div class="card empty top-gap">${review ? $t("learnView.k1ewpn") : id === VBK ? $t("learnView.k01d4e") : `${$t("learnView.k0jie1")}<a href="#/lex">${$t("learnView.k17b8o")}</a>`}</div>`; return; }
  saveSess(id, sess);
  showCard();
}
const inLearn = my => my === cardGen && view.name === "learn";
function showCard() {
  if (view.name !== "learn" || !sess) return;
  return sess.phase === "list" ? showRoundList() : sess.phase === "study" ? showStudy() : showQuiz();
}
// 本轮清单（#137）：每词一行（一句例句，目标词加粗 + 单词；复习词标「复习」）；点一行看单词卡片；「逐个学习」看新词卡片再做题，「直接做题」跳过卡片
function listSentHTML(en, w) {
  if (curLang === "en") return sentHTML(en, w);
  const h = headOf(w), k = [w, h].find(x => x && en.includes(x));
  return k ? esc(en).replace(esc(k), `<b>${esc(k)}</b>`) : esc(en);
}
// 精准学习每一波的首页（创始人 2026-12-18 定稿）：标题「第一波…」/「总复习」，一格一波的进度条，词表（序号、单词 + 级别、浓缩释义），左「学习」右「做题」
const CN_NUM = $t("CN_NUM.k08wa5");
const cnNum = n => n <= 10 ? CN_NUM[n - 1] : n < 20 ? $t("cnNum.k1ih9k") + CN_NUM[n - 11] : n % 10 ? CN_NUM[Math.floor(n / 10) - 1] + $t("cnNum.k1ih9k") + CN_NUM[n % 10 - 1] : CN_NUM[n / 10 - 1] + $t("cnNum.k1ih9k");
function showWaveList() {
  const my = ++cardGen, s = sess;
  const ws = s.q.map(x => x.w).filter((w, i, a) => a.indexOf(w) === i);
  wantSentences(ws); topUp();
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => { if (inLearn(my) && sess === s && s.phase === "list") showWaveList(); });
  const nW = Math.max(s.nW || 0, s.wave), fin = s.hasFin || s.final, cur = s.final ? nW + 1 : s.wave;
  V().innerHTML = `<div class="wv-t"><b>${s.final ? $t("showWaveList.k0lbgg") : $t("showWaveList.k1g0az", { wave: cnNum(s.wave) })}</b></div>\n    <div class="wv-dots">${Array.from({ length: nW + (fin ? 1 : 0) }, (_, i) => `<i class="${i + 1 < cur ? "d" : i + 1 === cur ? "c" : ""}${fin && i === nW ? " last" : ""}"></i>`).join("")}</div>\n    <div class="card wv-list">${ws.map((w, i) => `<div class="wv-row" role="button" data-k="${esc(w)}"><span class="wv-i">${i + 1}</span><span class="wv-w">${headHTML(w)}${famTag(w)}</span><span class="wv-m">${esc(listMean(w))}</span></div>`).join("")}</div>\n    <div class="nav-space"></div>\n    <div class="study-nav wv-acts"><button id="ls-study" class="ghost">${$t("showWaveList.k1kdo4")}</button><button id="ls-quiz" class="big">${$t("showWaveList.k0tqxl")}</button></div>`;
  V().onclick = ev => { const r = ev.target.closest(".wv-row"); if (r) openWordSheet(r); };
  $("#ls-study").onclick = () => { V().onclick = null; sess.phase = "study"; sess.si = 0; saveSess(sess.book, sess); showCard(); };
  $("#ls-quiz").onclick = () => { V().onclick = null; sess.phase = "quiz"; saveSess(sess.book, sess); showCard(); };
}
function showRoundList() {
  const my = ++cardGen, s = sess;
  if (s.kind === "vb") { --cardGen; return showWaveList(); }
  const rows = s.q.filter((x, i, a) => a.findIndex(y => y.w === x.w) === i);
  wantSentences(rows.map(x => x.w)); topUp();
  const vbw = s.kind === "vb";
  V().innerHTML = `<div class="meta-row"><span class="tag">${vbw ? (s.final ? $t("showRoundList.k16g70") : $t("showRoundList.k0f8uz", { wave: s.wave })) : $t("showRoundList.k1g8tz")}</span><span class="muted">${vbw ? $t("showRoundList.k1wv3x", { length: rows.length }) : $t("showRoundList.k1h0up", { length: s.newWords.length, p: rows.length - s.newWords.length ? ` ${$t("showRoundList.k0bw7h", { p: rows.length - s.newWords.length })}` : "" })}</span></div>\n    <div class="card rl-card">${rows.map(x => { const st = studySents(x.w)[0] || validSentences(x.w)[0];
      return `<button class="rl-row" data-k="${esc(x.w)}"><span class="rl-w"><b>${headHTML(x.w)}</b>${x.isNew ? "" : `<span class="tag okt">${$t("showRoundList.k1ibdn")}</span>`}</span>${st ? `<span class="rl-s">${listSentHTML(st.en, x.w)}</span>` : `<span class="rl-s muted">${esc(shortMean(entry(x.w)))}</span>`}</button>`; }).join("")}</div>\n    <div class="nav-space"></div>\n    <div class="study-nav rl-nav">${s.study.length ? `<button id="ls-study" class="big">${vbw ? $t("showRoundList.k1kdo4") : $t("showRoundList.k0f9cc")}</button>` : ""}<button id="ls-quiz" class="${s.study.length ? "ghost" : "big"}">${vbw ? $t("showRoundList.k0tqxl") : $t("showRoundList.k14tl6")}</button></div>`;
  V().onclick = ev => { const r = ev.target.closest(".rl-row"); if (r) openWordSheet(r); };
  $("#ls-study")?.addEventListener("click", () => { V().onclick = null; sess.phase = "study"; sess.si = 0; saveSess(sess.book, sess); showCard(); });
  $("#ls-quiz").onclick = () => { V().onclick = null; sess.phase = "quiz"; saveSess(sess.book, sess); showCard(); };
  // 例句生成好了再画一次（还在这一页时）
  if (rows.some(x => needsGen(x.w))) waitGen().then(() => { if (inLearn(my) && sess === s && s.phase === "list") showRoundList(); });
}
// 学习段：每词一张卡
const studyKeep = w => sess.q.some(x => x.w === w) || (sess.res[w] && sess.res[w] !== "known"); // 还要做的题，或者已经答过（再学一遍时也要看）；点了「太简单」的不再出
// 做题页「再学一遍」、单词卡页「全部跳过」（他 12-19 17:01 试玩页定，规格 设计规格/做题页再学一遍/规格.md）
const IC_RESTUDY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="13" height="15" rx="2.5"/><path d="M8 2.8h9.5A2.5 2.5 0 0 1 20 5.3V17"/></svg>';
const IC_SKIPALL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6l6 6-6 6"/><path d="M12 6l6 6-6 6"/></svg>';
// 居中确认框（同放弃挑战那种 .ch-dm）：只有一句话 +「确认」「取消」，点遮罩 = 取消
function centerConfirm(text) {
  return new Promise(res => {
    const m = document.createElement("div"); m.className = "ch-dm ch-cf";
    m.innerHTML = `<div class="dlg" role="dialog" aria-modal="true"><b>${esc(text)}</b><button class="k" data-v="1">${$t("centerConfirm.ok")}</button><button class="q plain" data-v="0">${$t("onclick.k1589w")}</button></div>`;
    document.body.appendChild(m); requestAnimationFrame(() => m.classList.add("on"));
    let shut = false, rel = null;
    const done = (v, popped) => { if (shut) return; shut = true; m.classList.remove("on"); setTimeout(() => m.remove(), 200); if (!popped) rel?.(); res(v); };
    rel = trackSheet(() => done(false, true));
    m.onclick = e => { const b = e.target.closest("button[data-v]"); if (b) { try { navigator.vibrate?.(6); } catch {} done(b.dataset.v === "1"); } else if (e.target === m) done(false); };
  });
}
function pgBackAnim() { if (reduceMotion()) return; const v = V(); v.classList.remove("pg-back"); void v.offsetWidth; v.classList.add("pg-back"); clearTimeout(v._pb); v._pb = setTimeout(() => v.classList.remove("pg-back"), 300); }
function showStudy() {
  sess.study = sess.study.filter(studyKeep);
  if (!sess.study.length) { sess.phase = "quiz"; saveSess(sess.book, sess); return showCard(); }
  const my = ++cardGen; const n = sess.study.length;
  sess.si = Math.max(0, Math.min(n - 1, sess.si | 0));
  const i = sess.si, w = sess.study[i], last = i === n - 1;
  urgentSentences(w); topUp();
  genNotes(sess.study.slice(i, i + 4));
  prefetchZh(sess.study[i + 1]);
  V().innerHTML = `<div class="meta-row"><span class="tag">${$t("showStudy.k1iydh")}</span><button id="st-skipall" class="ghost bk-top" data-press="secondary"${last ? ` style="visibility:hidden" tabindex="-1"` : ""}>${IC_SKIPALL}${$t("showStudy.skipall")}</button><span class="muted">${i + 1} / ${n}</span></div>\n    <div class="progress"><div style="width:${((i + 1) / n * 100).toFixed(1)}%"></div></div>\n    <div class="card word-card study-card">${wordCardHTML(w, knownBtnHTML(w, "too-easy", false), { flip: true })}</div>\n    <div class="nav-space"></div>\n    <div class="study-nav">\n      <div class="nav-row"><button id="st-prev" class="nav-fab" aria-label="${$t("showStudy.k13k7k")}" ${i ? "" : "disabled"}>${ICON.prev}</button><button id="st-next" class="nav-fab${last ? " wide" : ""}" aria-label="${last ? $t("showStudy.k1lhzk") : $t("showStudy.k0keuq")}">${last ? $t("showStudy.k1lhzk") : ICON.next}</button></div>\n    </div>`;
  { const sw = $(".study-card .say-w"); sw.onclick = () => say(w, false, sw); }
  $("#st-prev").onclick = () => studyMove(-1);
  $("#st-next").onclick = () => studyMove(1);
  // 跳过本轮剩下的学习卡片，直接进入练习（跳过的词照常出题）
  $("#st-skipall").onclick = async () => {
    try { navigator.vibrate?.(8); } catch {}
    if (!(await centerConfirm($t("showStudy.skipallQ")))) return;
    if (!inLearn(my) || !sess || sess.phase !== "study") return;
    sfx("navigate"); sess.phase = "quiz"; saveSess(sess.book, sess); showCard();
  };
  if (slideIn) { $(".study-card").classList.add("in-" + slideIn); slideIn = ""; }
  $("#too-easy").onclick = () => {
    const s0 = sess, q0 = sess.q.slice(), st0 = sess.study.slice(), si0 = sess.si, r0 = sess.res[w], back = knownSnap(w);
    sfx("click"); markKnown(w); sess.q = sess.q.filter(y => y.w !== w); sess.res[w] = "known"; saveSess(sess.book, sess);
    // 撤回：取消熟词，回到这张卡（创始人 2026-12-19）
    knownUndo(() => { back(); if (sess !== s0) return; sess.q = q0; sess.study = st0; sess.si = si0; sess.phase = "study"; if (r0 === undefined) delete sess.res[w]; else sess.res[w] = r0; saveSess(sess.book, sess); if (inLearn(cardGen)) showCard(); });
    if (!sess.q.length) return finishSession(); showCard();
  };
  bindVbBtn(w);
  renderSentList(w, null, () => inLearn(my), true);
  refreshNotes();
  if (settings.autoSay) say(w, true);
  window.scrollTo(0, 0);
}
let slideIn = ""; // 换卡后新卡从哪边滑入：next = 从右边，prev = 从左边
// 学习卡片翻页 / 下一个（#128 ④）：当前卡向左（上一张向右）飞出并微微倾斜，下一张从下面浮上来。减少动态效果时直接切换
function flyCard(c, d, fromX = 0, dur = 300, z = 6) {
  if (!c || reduceMotion() || !c.animate) return;
  const r = c.getBoundingClientRect(), k = c.cloneNode(true);
  k.querySelectorAll("[id]").forEach(e => e.removeAttribute("id")); k.removeAttribute("id"); k.classList.remove("in-next", "in-prev"); k.classList.add("fly-out"); k.setAttribute("aria-hidden", "true");
  k.style.cssText = `position:fixed;left:${r.left - fromX}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0;z-index:${z};pointer-events:none;transition:none;box-sizing:border-box`;
  document.body.append(k);
  const W = r.width, sg = d > 0 ? -1 : 1;
  k.animate([{ transform: `translateX(${fromX}px) rotate(${fromX * 0.03}deg)`, opacity: 1 }, { transform: `translateX(${sg * W * 1.15}px) rotate(${sg * 6}deg)`, opacity: 0.6 }], { duration: dur, easing: "cubic-bezier(.4,0,.9,.6)", fill: "forwards" }).onfinish = () => k.remove();
  setTimeout(() => k.remove(), dur + 100);
}
function studyMove(d, fromX = 0, dur = 300) {
  if (!sess || sess.phase !== "study") return;
  const i = sess.si + d;
  if (i < 0) return;
  flyCard($(".study-card"), d, fromX, dur); slideIn = d > 0 ? "next" : "prev";
  if (i >= sess.study.length) sess.phase = "quiz"; else sess.si = i;
  saveSess(sess.book, sess); showCard();
}
// 左滑下一张、右滑上一张（与刷题 App 一致）；刷题段只有答题后左滑进入下一个
function onSwipe(dir, fromX = 0, dur = 300) {
  if (view.name !== "learn" || !sess || $(".menu")) return;
  if (sess.phase === "study") studyMove(dir === "next" ? 1 : -1, fromX, dur);
  else if (dir === "next") $("#next")?.click();
}
// 出题用的例句：优先学习段没展示过的，其中出现次数最少的（次数相同按原顺序）
function pickSentence(w) {
  const ss = validSentences(w); if (!ss.length) return null;
  const d = wgsOf(w); const uses = d.u || {}; const st = d.st || [];
  const fresh = ss.filter(s => !st.includes(s.en)); const pool = fresh.length ? fresh : ss;
  return pool.reduce((b, t) => ((uses[t.en] || 0) < (uses[b.en] || 0) ? t : b));
}
// 刷题段
let quizIn = false;
function showQuiz() {
  const my = ++cardGen;
  if (curLang === "ja") loadJaKanji(); // 读音题的干扰项要用汉字读音表（#101）
  const x = sess.q[0];
  if (!x) { if (sess.kind === "vb" && vbNextWave(sess)) { sfx("navigate"); saveSess(sess.book, sess); return showCard(); } return finishSession(); }
  urgentSentences(x.w); topUp(); // 正在看的词单独请求；其余的由缓冲区按批准备
  genNotes(sess.q.slice(0, 3).map(y => y.w));
  const s = pickSentence(x.w);
  const pending = !s && needsGen(x.w) && genPending(x.w);
  const total = sess.words.length, done = sess.words.filter(w => sess.res[w]).length;
  // 学习中的词：左上角写「复习第一次 / 第二次 / 第三次」（今天连续答对几次 + 1，创始人 2026-12-17）
  const vbRound = vbOn() && vocabCardOf(x.w) ? Math.min(VB_DAY_OK, ((p => (p?.dc?.[0] === dayKey() ? p.dc[1] : 0))(progOf(x.w))) + 1) : 0;
  // 按间隔回来复习的词：写「第 1 / 3 / 8 / 19 / 47 天复习」（这次复习距上次的间隔天数，创始人 2026-12-17）
  const revDay = !x.isNew && !vbRound ? ((p => (p?.n > 0 && p.iv > 0 ? (p.st != null ? C.REV_NODES[p.st] : p.iv) : 0))(progOf(x.w))) : 0;
  V().innerHTML = `<div class="meta-row"><span class="tag ${x.isNew && !vbRound ? "" : "okt"}">${vbRound ? $t("showQuiz.k1q4tw", { p: $t("showQuiz.k0rnt5")[vbRound - 1] }) : `${x.isNew ? $t("showQuiz.k1iydh") : revDay ? $t("showQuiz.k11iwa", { revDay }) : $t("showQuiz.k1ibdn")}${sess.tries[x.w] ? ` ${$t("showQuiz.k0tpbv")}` : ""}`}</span>${(sess.study || []).some(studyKeep) ? `<button id="q-restudy" class="ghost bk-top" data-press="secondary">${IC_RESTUDY}${$t("showQuiz.restudy")}</button>` : ""}<span class="muted">${done} / ${total}</span></div>
    <div class="progress"><div style="width:${total ? (done / total * 100).toFixed(1) : 0}%"></div></div>
    <div class="card sent-card">
      ${s ? `<div class="sent-en" role="button">${ICON.pdot}${boldTarget(s.en, x.w, s)}</div>${glossHTML(s)}`
          : `<div class="sent-en" role="button">${ICON.pdot}<b>${headHTML(x.w)}</b></div>${pending ? `<p class="muted">${jaTokWait ? genWaitText() : $t("showQuiz.k0dlb5")}</p>` : whyNoSentHTML(x.w)}${!pending && canRetryGen(x.w) ? `<button id="retry-gen" class="ghost small">${$t("showQuiz.k0lswd")}</button>` : ""}`}
    </div>
    <div class="card" id="qbox"></div>
    <div id="reveal"></div>`;
  if (quizIn) { quizIn = false; if (!reduceMotion()) $$(".sent-card, #qbox", V()).forEach(e => e.classList.add("q-float")); }
  $("#q-restudy")?.addEventListener("click", async () => { // 回到本轮第一张卡；学完接着还没答的题，已经答过的照算
    try { navigator.vibrate?.(8); } catch {}
    if (!(await centerConfirm($t("showQuiz.restudyQ")))) return;
    if (!inLearn(my) || !sess || sess.phase !== "quiz") return;
    sess.phase = "study"; sess.si = 0; saveSess(sess.book, sess); showCard(); pgBackAnim();
  }); // 下一题从下面浮上来（#128 ④）
  // 点题目句子朗读（不放喇叭，与学习卡片一致；R55-12）；读音题作答前不朗读
  { const se = $(".sent-card .sent-en"); se.onclick = () => { if (!$(".sent-card.hide-rt")) say(s ? s.en : x.w, false, se); }; }
  $("#retry-gen")?.addEventListener("click", () => { retryGen(x.w); showCard(); });
  const ctx = { w: x.w, s, el: $("#qbox"), done: (gr, objective, pick) => answered(x, gr, objective, s, my, pick), skip: () => skipWord(x, my) };
  if (!qtypeOrder().some(k => QTYPES[k].render(ctx) !== false)) { ctx.skip(); return; } // 出不了四选一的词这次跳过（自评题已停用）
  if (settings.autoSay && !ctx.noSay) say(s ? s.en : x.w, true);
  // 例句还在生成：先显示单词和题目，生成完且还没作答时换成例句
  const again = () => waitGen().then(() => {
    if (!inLearn(my) || $("#qbox")?.dataset.done) return;
    if (!pickSentence(x.w) && needsGen(x.w) && genPending(x.w)) return again();
    showCard();
  });
  if (pending) again();
  window.scrollTo(0, 0);
}
// 自动进下一题后头 300ms 不接受点击，免得连点误选下一题的选项（#127）
let tapGuardUntil = 0;
function guardTaps() { tapGuardUntil = performance.now() + 300; }
document.addEventListener("click", e => { if (performance.now() < tapGuardUntil && e.target.closest?.("#view")) { e.preventDefault(); e.stopPropagation(); } }, true);
function skipWord(x, my) {
  if (my !== cardGen) return;
  sfx("navigate");
  sess.q.shift();
  if (!sess.q.some(y => y.w === x.w) && !sess.res[x.w]) sess.res[x.w] = "skip"; // 跳过：不评分，下次复习时间不变
  saveSess(sess.book, sess); showCard();
}
function answered(x, g, objective, s, my, pick) {
  if (my !== cardGen) return;
  sfx(g === 3 ? "correct" : g === 1 ? "wrong" : "click");
  const e = entry(x.w);
  let p = gradRev(x.w, g) || gradeWord(x.w, g);
  // 学习中的词：同一天连续答对 3 次 → 移出学习中，第二天开始按间隔复习；移出过的词复习时答错 → 放回学习中
  const inVb = vbOn() && !!vocabCardOf(x.w); let vbOk = 0, vbGrad = false;
  if (inVb) {
    const d = dayKey(); vbOk = g === 3 ? (p.dc?.[0] === d ? p.dc[1] : 0) + 1 : 0;
    p = { ...p, dc: [d, vbOk] };
    if (vbOk >= VB_DAY_OK) { vbGrad = true; p = { ...p, n: 1, iv: 1, st: 0, ms: 0, rep: 0, rf: null, due: Date.now() + C.DAY - 2 * 3600000, grad: 1, dc: [d, 0] }; } // 第 1 个复习节点：明天
    put("wgw", idOf("wgw", curLang, x.w), p);
    if (vbGrad) { remove(vocabCardsOf(x.w).map(c => c.id)); goLearnedAdd(x.w); toast($t("answered.k1advx")); }
  } else if (g === 1 && p.grad && !p.rep) { put("wgw", idOf("wgw", curLang, x.w), { ...p, grad: 0, dc: [dayKey(), 0] }); addToVocabBook(x.w, true, true); }
  if (s) useSentence(x.w, s.en);
  sess.q.shift();
  sess.tries[x.w] = (sess.tries[x.w] || 0) + 1;
  if (sess.first[x.w] == null) sess.first[x.w] = { g, obj: !!objective };
  if (sess.kind === "vb" && sess.final) { if (inVb && !vbGrad && sess.tries[x.w] < 40) sess.q.splice(Math.min(4, sess.q.length), 0, { w: x.w, isNew: false }); else sess.res[x.w] = vbGrad ? "ok" : "weak"; } // 总复习：没连续答对 3 次就过几个再出
  else if (sess.kind === "vb") { if (g !== 3 && sess.tries[x.w] < VB_MAX_TRIES) sess.q.splice(Math.min(4, sess.q.length), 0, { w: x.w, isNew: false }); else sess.res[x.w] = g === 3 ? "ok" : "weak"; } // 精准学习：做对一次就过，答错过几个再出
  else if (inVb && !vbGrad && sess.tries[x.w] < VB_MAX_TRIES && (g !== 1 || sess.tries[x.w] < MAX_TRIES)) sess.q.splice(Math.min(4, sess.q.length), 0, { w: x.w, isNew: false }); // 学习中的词：没连对 3 次就过几个再出
  else if (g === 1 && sess.tries[x.w] < MAX_TRIES) sess.q.splice(Math.min(4, sess.q.length), 0, { w: x.w, isNew: false }); // 过几个再出一次
  else sess.res[x.w] = g === 1 ? "weak" : "ok";                                                                      // 出满 3 次还不会：留到下次复习
  saveSess(sess.book, sess);
  const qb = $("#qbox"); if (qb) qb.dataset.done = 1;
  // 选对：选项变绿、勾号弹出、轻轻放大回弹 + 绿色光圈（方案 2），和答对音同时；安卓轻震两下。减少动态效果时只变色（#111）
  const okPick = objective && g === 3, rm = reduceMotion();
  if (okPick) { try { navigator.vibrate?.([12, 40, 12]); } catch {} } // 颜色铺开、勾号在作答时由 optFeedback 画（#128 ⑤）
  // 选对（选择释义 / 选择读音）不出单词卡：绿色反馈约 0.8 秒后直接进下一题，期间点任意处立即进（创始人 2026-12-16，#127）
  if (okPick) {
    let went = false;
    const adv = () => { if (went) return; went = true; document.removeEventListener("pointerdown", tapGo, true); if (inLearn(my)) { quizIn = true; showCard(); guardTaps(); } };
    const tapGo = e => { if (e.target.closest?.("#menu-btn, #back, .menu, #t-fin")) return; e.preventDefault(); e.stopPropagation(); adv(); };
    setTimeout(() => { if (!went) document.addEventListener("pointerdown", tapGo, true); }, 0);
    setTimeout(adv, 800);
    return;
  }
  // 反馈放完再换成单词卡片（选错时让人看清选的和对的）
  const wait = pick?.picked ? (rm ? 400 : 900) : 0; // 选错：等正确项光圈闪过再出单词卡
  const show = () => {
    if (!inLearn(my)) return;
    // 答题后只留单词卡片（题目句就是卡片里的第 1 句例句）；底部写结果（答错写出正确答案），「下一个」固定在底部
    $(".sent-card")?.remove(); if (qb) qb.hidden = true;
    // 「标记为已掌握」「加入单词本」放在单词卡大单词正下方（和学习段同一位置），远离底部的「下一个」，避免误触（#71）
    const ivTxt = inVb && !vbGrad ? $t("info.k108q8", { vbOk, VB_DAY_OK }) : $t("info.k1610k", { iv: p.iv });
    const info = !objective ? `<span class="muted">${g === 1 ? (sess.tries[x.w] < MAX_TRIES ? $t("info.k15uab") : $t("info.k0ky8g")) : ivTxt}</span>`
      : g === 3 ? `<span class="res ok">${$t("info.k1c1xf")}</span><span class="muted">${ivTxt}</span>`
      : `<span class="res bad">${$t("info.k0gacw")}</span>${pick?.ans ? `<span class="muted ans-txt">${$t("info.k0pbyt", { p: esc(C.stripPos(pick.ans)) })}</span>` : ""}`;
    $("#reveal").innerHTML = `<div class="card word-card">${wordCardHTML(x.w, knownBtnHTML(x.w, "too-easy", false), { cur: s?.m, right: pick?.right })}</div>\n    <div class="next-bar">\n      <div class="next-info">${info}</div>\n      <button id="next" class="big">${$t("show.k0keuq")}</button>\n    </div>`;
    renderSentList(x.w, s, () => my === cardGen, false);
    refreshNotes(); fillZh();
    { const sw = $("#reveal .say-w"); sw.onclick = () => say(x.w, false, sw); }
    $("#too-easy").onclick = () => {
      const s0 = sess, q0 = sess.q.slice(), r0 = sess.res[x.w], back = knownSnap(x.w);
      sfx("click"); markKnown(x.w); sess.q = sess.q.filter(y => y.w !== x.w); sess.res[x.w] = "known"; saveSess(sess.book, sess);
      knownUndo(() => { back(); if (sess !== s0) return; sess.q = q0; if (r0 === undefined) delete sess.res[x.w]; else sess.res[x.w] = r0; saveSess(sess.book, sess); });
      showCard();
    };
    bindVbBtn(x.w);
    $("#next").onclick = () => { flyCard($("#reveal .word-card"), 1); quizIn = true; showCard(); };
    window.scrollTo(0, 0);
  };
  if (wait) setTimeout(show, wait); else show();
}
// 例句出现满 RETIRE_AT 次就退役（移入 hidden，不再出现也不会再生成），合格句不足时在后台补新句，学习时不用等
const RETIRE_AT = 3;
// 共用的句子退役时只记进个人的 hidden（共用表不动）
function useSentence(w, en) {
  const d = wgsOf(w); const all = sentencesOf(w); if (!all.some(t => t.en === en)) return;
  const u = { ...(d.u || {}) }; u[en] = (u[en] || 0) + 1;
  const own = d.s || []; let ns = own, hidden = d.hidden || [];
  const retire = u[en] >= RETIRE_AT && validSentences(w).length > 1;
  if (retire) { ns = own.filter(t => t.en !== en); hidden = [...hidden, en].slice(-20); delete u[en]; }
  const live = new Set(all.map(t => t.en)); if (retire) live.delete(en);
  for (const k of Object.keys(u)) if (!live.has(k)) delete u[k];
  const data = { ...d, hidden, u };
  if (d.s) data.s = ns;
  if (d.st) data.st = d.st.filter(k => live.has(k));
  if (retire) { delete data.short; delete data.shortMax; } // 退役后重新允许补句
  putWgs(curLang, w, data, 8000);
  if (retire) wantSentences([w]);
}
// ---------- 刷词（#134）：快速过一遍当前词库里没学过的词，会的标已掌握，不会的排到学新词最前 ----------
// 词：没学过（没有学习记录）、没掌握、没去除、不是推测已掌握；顺序同学新词（#75）。一组 50 个，不保留进度
const BRUSH_N = 50;
function brushPool(bookId, n = BRUSH_N) {
  const K = knownInfo();
  const ok = w => !K.prog.has(w) && ["new", "new-inferred"].includes(wordStatus(w, bookId));
  const out = [], seen = new Set();
  for (const w of freshWords(1e6)) { if (out.length >= n) break; if (!seen.has(w) && ok(w)) { seen.add(w); out.push(w); } }
  if (out.length < n) for (const w of bookWords(bookId)) { if (out.length >= n) break; if (!seen.has(w) && ok(w)) { seen.add(w); out.push(w); } }
  return out;
}
let brush = null;
async function brushView(g) {
  setTop("#/"); setTab("home");
  if (!(await needDict(g))) return;
  if (!testReady()) { replaceHash("#/"); return; }
  const b = bookById(conf().book); if (!b) { replaceHash(conf().book === NONE ? "#/lex" : "#/"); return; }
  if (!brush || brush.owner !== ownerKey() || brush.lang !== curLang || brush.book !== b.id) brush = { owner: ownerKey(), lang: curLang, book: b.id, q: brushPool(b.id), i: 0, log: [] };
  if (!brush.q.length) { brush = null; document.body.classList.remove("studying"); V().innerHTML = `<div class="card empty top-gap">${$t("brushView.k1fmup")}</div>`; return; }
  document.body.classList.add("studying");
  showBrush();
}
// known：1 认识 / 0 不认识 / 0.5 不确定（不标掌握，排进学新词，在不认识的词后面）
function brushPick(known, fromX = 0) {
  const B = brush; if (!B || view.name !== "brush" || B.i >= B.q.length) return;
  const w = B.q[B.i], old = progOf(w);
  sfx(known === 1 ? "brushKnown" : known ? "brushUnsure" : "brushUnknown");
  B.log.push({ w, known, old: old ? JSON.parse(JSON.stringify(old)) : null });
  if (known === 1) markKnown(w); else { relearn(w); if (known) put("wgw", idOf("wgw", curLang, w), { ...progOf(w), unsure: true }); }
  B.i++; flyCard($(".brush-card"), known === 1 ? -1 : 1, fromX); slideIn = "next";
  if (B.i >= B.q.length) brushDone(); else showBrush();
}
function brushUndo() {
  const B = brush; const x = B?.log.pop(); if (!x) return;
  const id = idOf("wgw", curLang, x.w);
  if (x.old) put("wgw", id, x.old); else remove([id]);
  B.i = Math.max(0, B.i - 1); slideIn = "prev"; showBrush();
}
function showBrush() {
  const B = brush; if (!B || view.name !== "brush") return;
  const w = B.q[B.i], e = entry(w), n = B.q.length;
  // 例句（#137）：一句，目标词加粗；还没有就先只显示单词，生成好了补上
  wantSentences(B.q.slice(B.i), true); topUp(); // 这一组剩下的词全部排在最前面，按顺序
  const brSt = () => studySents(w)[0] || validSentences(w)[0];
  const brSent = () => { const st = brSt(); return st ? listSentHTML(st.en, w) : ""; };
  const s0 = brSent();
  V().innerHTML = `<div class="meta-row"><button id="br-undo" class="br-undo" ${B.log.length ? "" : "disabled"}>${$t("showBrush.k07nvq")}</button><span class="muted">${B.i + 1} / ${n}</span></div>\n    <div class="progress"><div style="width:${(B.i / n * 100).toFixed(1)}%"></div></div>\n    <div class="card word-card brush-card${slideIn ? " in-" + slideIn : ""}" role="button" tabindex="0" aria-label="${$t("showBrush.k04711")}">\n      <div class="wline br-wline"><b class="w say-w" role="button" tabindex="0">${ICON.pdot}${headHTML(w)}</b>${phHTML(e)}</div>\n      <div class="br-sent"${s0 ? "" : " hidden"}>${s0}</div>\n      <div class="br-mean mean" hidden>${meanHTML(e.mean)}</div>\n    </div>\n    <div class="br-btns"><button id="br-yes" class="big">${$t("showBrush.k1bws9")}</button><button id="br-unsure" class="ghost">${$t("showBrush.k11xa5")}</button><button id="br-no" class="ghost">${$t("showBrush.k046iw")}</button></div>`;
  slideIn = null;
  const c = $(".brush-card"), sw = $(".say-w", c);
  // 到下一个词自动念例句（创始人 2026-12-17，跟「自动朗读」开关）；例句后补上时，还在这张卡上就补念
  if (s0 && settings.autoSay) say(brSt().en, true);
  const fill = () => waitGen().then(() => { const el = $(".br-sent", c); if (!el || !c.isConnected || brush !== B || B.q[B.i] !== w) return; const h = brSent(); if (h) { el.innerHTML = h; el.hidden = false; if (settings.autoSay) say(brSt().en, true); } else if (needsGen(w) && !genFailed(w)) fill(); }); // 别的词先生成好时也会叫醒：还没轮到就接着等
  if (!s0 && needsGen(w)) fill();
  sw.onclick = ev => { ev.stopPropagation(); say(w, false, sw); };
  c.onclick = () => { const m = $(".br-mean", c); if (!m.hidden) return; m.hidden = false; c.classList.add("flipped"); };
  $("#br-yes").onclick = () => brushPick(1);
  $("#br-unsure").onclick = () => brushPick(0.5);
  $("#br-no").onclick = () => brushPick(0);
  $("#br-undo").onclick = brushUndo;
  // 右滑认识、左滑不认识：卡片跟手，拖过卡宽 25%（至少 60px）就飞出，否则弹回
  let t0 = null;
  c.addEventListener("touchstart", ev => { const t = ev.touches[0]; t0 = ev.touches.length === 1 ? { x: t.clientX, y: t.clientY, h: false, dx: 0 } : null; }, { passive: true });
  c.addEventListener("touchmove", ev => {
    if (!t0) return; const t = ev.touches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y;
    if (!t0.h && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5) t0.h = true;
    if (!t0.h) return; t0.dx = dx; c.style.transition = "none"; c.style.transform = `translateX(${dx}px) rotate(${dx * 0.03}deg)`;
    c.classList.toggle("lean-yes", dx > 30); c.classList.toggle("lean-no", dx < -30);
  }, { passive: true });
  c.addEventListener("touchend", () => {
    if (!t0) return; const { h, dx } = t0; t0 = null; if (!h) return;
    if (Math.abs(dx) >= Math.max(60, c.offsetWidth * 0.25)) { c.style.visibility = "hidden"; brushPick(dx > 0 ? 1 : 0, dx); }
    else { c.classList.remove("lean-yes", "lean-no"); c.style.transition = "transform 320ms cubic-bezier(.3,1.5,.5,1)"; c.style.transform = ""; }
  }, { passive: true });
}
function brushDone() {
  const B = brush; brush = null; document.body.classList.remove("studying");
  const yes = B.log.filter(x => x.known === 1).length, mid = B.log.filter(x => x.known === 0.5).length, no = B.log.length - yes - mid;
  sfx("done");
  const more = brushPool(B.book, 1).length > 0;
  V().innerHTML = `<div class="done-big">${mascot()}</div><div class="done-num"><b>${B.log.length}</b><span class="muted">${$t("brushDone.k081u3")}</span></div>\n    <div class="card"><h3 class="center">${$t("brushDone.k0b71k", { yes, mid, no })}</h3></div>\n    <div class="row">${more ? `<button id="br-more" class="secondary">${$t("brushDone.k0ds3v")}</button>` : ""}<button id="home">${$t("brushDone.k0omyt")}</button></div>`;
  $("#br-more")?.addEventListener("click", () => route());
  $("#home").onclick = () => goBack("#/");
  doneBurst($(".done-num"), B.log.length);
}
// ---------- 单词go（创始人 2026-12-17）：边做题边测词汇量边学词 ----------
// 题型同词汇量测试（单词 + 例句 + 四个意思 +「不确定」「不认识」），不限时。整个题库的词都能出，不限当前词书。
// 摸底：先按基础测试出题，停了接着按进阶测试出（30 天内做过的就跳过），各存一条测试记录（go: 1），主页词汇量、推荐词书、按结果去除照常能用。
// 之后：出题和词汇量都交给 go-algo.js（见 goState / goNextItem / goEval）：每出一题都按全部第一次作答现算，一组里没答对的到 5 个就改出基本认识的词；词汇量大约每 100 道题重新算一次（存成进阶记录，go: 1，见 goEval）。
// 每 GO_GRP 题一组：做完列出答错、不确定、不认识的词，逐个看单词卡；第 k 组做完后，前面各组的错词各再出两次（第 1 组的错词在第 2、3 组后，依此类推），再错重新排两次。
// 只有每个词第一次作答算进词汇量；第一次答对记成认识（markKnown），答错、不确定、不认识加进要学的词（relearn）。进度存在本机（按账号 + 语言）
const GO_GRP = 10, GO_GRPS = [10, 20, 30], GO_REV = 10, GO_EVAL = 100, GO_KEEP = 800;
const goKey = (L = curLang) => lsKey("wg_go", L, ownerKey());
let go = null;
function goSave() { if (go) { writeLS(goKey(go.lang), go); chSnap(); } }
// 今天做错、新加进学习中的词（只算本来不在学习中的；在清单里去掉的不算）。第二天重新数
// 每日新词按当地时间凌晨 5:00 换天（创始人 2026-12-18）；其他「今天」照旧按 0:00
const goDayKey = () => dayKey(Date.now() - 5 * 3600000);
const goDayFix = G => { if (G?.day && G.day.d === dayKey() && G.day.d !== goDayKey()) G.day.d = goDayKey(); }; // 改规则前（0:00～5:00）记下的今天：算到前一天
const goDayOf = G => { goDayFix(G); const d = goDayKey(); if (G.day?.d !== d) G.day = { d, ws: [] }; return G.day; };
const goTodayWords = () => { const G = go && go.owner === ownerKey() && go.lang === curLang ? go : readLS(goKey()); goDayFix(G); return G?.day?.d === goDayKey() && G.owner === ownerKey() ? G.day.ws : []; };
const goReached = () => goTodayWords().length >= goDaily();
const GO_STOP = false; // 创始人 2026-12-18 13:21：达到每日新词后「学新词」变灰、停止出题，先取消（圆环照常计数）
const goStop = () => GO_STOP && goReached();
const goLearnedKey = () => lsKey("wg_golearned", curLang, ownerKey());
const goLearnedToday = () => { const r = readLS(goLearnedKey()); return r.d === goDayKey() ? r.ws || [] : []; };
const goLearnedAdd = w => { const ws = goLearnedToday(); if (!ws.includes(w)) { writeLS(goLearnedKey(), { d: goDayKey(), ws: [...ws, w] }); chSnap(); } };
const goUncount = w => { if (!go) return; const D = goDayOf(go); D.ws = D.ws.filter(x => x !== w); };
// 换了词频：摸底和估词汇量从头来，以前那套词频下的作答不再用来算词汇量（创始人 2026-12-17 卡片）；学过的词、错词复习照旧
function goFreqCheck() {
  if (go.lang !== "en" || (go.freq || FREQ_DEF) === freqNow()) return;
  Object.assign(go, { freq: freqNow(), phase: null, elog: [], alog: [], sinceEval: 0, evalN: 0, prm: null, baseId: null, phaseAt: null }); go.T = null; go.Tfor = null; goSave();
}
// 创始人 2026-12-18 04:52（卡片「作答也清掉，从头测」）：英语的词汇量全部抹掉，用新算法从头测。GO_SINCE = 她定的时间。
// 这以前存下的单词go 进度（since 不到 GO_SINCE）读出来时清一次：作答不再用来算词汇量（挪到 alog0 留底，「已学生词」照样数），摸底从头来；
// 出过的词（seen）、错词复习、学习中的词、今天的新词数都不动，所以出过的词不会再当新词出。
// 这以前做完的词汇量记录、这台设备上旧进度重算出来的那一条：标成已删除（内容留着，后台可恢复；当时已有的三条测试数据线程在后台标过）
const GO_SINCE = Date.UTC(2026, 11, 17, 19, 52, 47);
function goWipe(s) {
  const pre = idOf("wgv", s.lang, ""), dead = all("wgv").filter(it => it.id.startsWith(pre) && ((it.data?.completedAt || 0) < GO_SINCE || (s.evalId && it.data?.testId === s.evalId))).map(it => it.id);
  if (dead.length) for (const it of store.removeMany(dead, { ctx: opCtx || undefined })) dirtyCaches(it.kind); // 不带 clear：内容留着
  s.alog0 = [...(s.alog0 || []), ...(s.alog || [])];
  Object.assign(s, { phase: null, elog: [], alog: [], sinceEval: 0, evalN: 0, evalId: null, evalAt: null, prm: null, baseId: null, phaseAt: null, since: Date.now() });
  writeLS(goKey(s.lang), s);
}
function goLoad() {
  const s = readLS(goKey());
  if (!s.v || s.owner !== ownerKey() || s.lang !== curLang) return { v: 1, owner: ownerKey(), lang: curLang, seed: (crypto.getRandomValues ? crypto.getRandomValues(new Uint32Array(1))[0] : Math.random() * 2 ** 32) >>> 0, phase: null, elog: [], alog: [], seen: {}, wrong: {}, gno: 0, grp: null, sinceEval: 0, ansX: {}, since: Date.now() };
  if (s.lang === "en" && (s.since || 0) < GO_SINCE && !locked) goWipe(s);
  return s;
}
// 30 天内、题库没变的最近一次某种测试记录
const goRecent = (kind, bank) => v3Tests().find(r => r.kind === kind && r.bank === bank.hash && Date.now() - (r.completedAt || 0) <= RECENT) || null;
// 摸底的测验状态：按记下的作答重放出来（关掉 App 再打开也能接着做）
function goEngine(bank) {
  const G = go; if (G.T && G.Tfor === G.phase) return G.T;
  let T;
  if (!G.prm || G.prm.phase !== G.phase) goParams(bank); // 重建用这一步开始时记下的参数，不现查（刚存的记录、别的设备同步来的记录会换掉参数）
  if (G.phase === "basic") T = V21.newTest(bank, "basic", { seed: G.seed, priorEst: G.prm.priorEst });
  else { const bs = G.prm.baseId ? v3Tests().find(r => r.testId === G.prm.baseId) || null : null, pre = bs ? recFull(bs) : null;
    T = V21.newTest(bank, "adv", { seed: G.seed, startLv: bs ? Math.floor(bs.est / 1000) - 3 : null, midEst: bs ? bs.est : null, prev: pre?.log.length ? prevFrom(pre, bank) : null });
    if (pre?.log.length) G.baseId = bs.testId; }
  // 出题状态（找边界的阶梯、逐级测、随机数）在 V21.next 里推进：每条记录先 next 到记下的那个词（现场跳过的同样 skip），再 answer（测试算法线程 2026-12-17 指出只重放 answer 回不到现场）
  // 重建：每条记录让引擎照常走一步、直接给回记录里的词（V21.next 第三个参数，测试算法线程 5758ffb）；万一给的不是这个词，退回原来的一路 skip
  const upTo = w => { let it = V21.next(bank, T, w); for (let k = 0; it && it.w !== w && k < 500; k++) { V21.skip(T, it); it = V21.next(bank, T); } return it && it.w === w ? it : null; };
  for (const [w, o, sec] of G.elog) { const it = upTo(w) || bank.by.get(w); if (it) V21.answer(bank, T, it, o, sec); }
  const g = G.grp, x = g && g.items[g.i]; if (x?.eng && !G.seen[x.w]) upTo(x.w); // 已经出了还没答的那一题：也要先 next 到它
  Object.defineProperty(G, "T", { value: T, enumerable: false, writable: true, configurable: true }); // 不写进本机存档
  G.Tfor = G.phase; return T;
}
// 摸底每一步开始时记下重建要用的参数：基础 = 上次结果，进阶 = 接着的那条基础记录
function goParams(bank) {
  const G = go;
  if (G.phase === "basic") { const last = v3Tests().find(r => (r.kind === "basic" || r.kind === "adv") && r.bank === bank.hash && Date.now() - (r.completedAt || 0) <= RECENT); G.prm = { phase: "basic", priorEst: last ? last.est : null }; }
  else if (G.phase === "adv") { const bs = goRecent("basic", bank); G.prm = { phase: "adv", baseId: bs?.testId || null }; }
  else G.prm = { phase: G.phase };
}
// 摸底的一种测试做完：存记录，进下一步
function goFinishPhase(bank) {
  const G = go, T = goEngine(bank);
  if (V21.ownItems(T)) {
    const res = V21.result(bank, T);
    const cur = { T, testId: uid() + uid(), kind: G.phase, bank, book: null, startedAt: G.phaseAt || Date.now(), ansX: G.ansX, baseId: G.baseId || null };
    const rec = { ...testRec(cur, res), go: 1 };
    put("wgv", idOf("wgv", curLang, rec.testId), rec); knownCache = null;
  }
  if (pbOn() && G.pb.pend == null && G.pb.st === (G.phase === "basic" ? 0 : 1)) G.pb.pend = G.pb.st; // 第一次摸底：这一段做完，先结算
  G.phase = G.phase === "basic" ? "adv" : "edge"; G.elog = []; G.sinceEval = 0; G.baseId = null; G.phaseAt = Date.now(); G.T = null; G.Tfor = null;
  if (G.phase === "adv" && goRecent("adv", bank)) G.phase = "edge";
  goParams(bank); goSave(); // 马上存进度：否则重开会再收尾一次、多存一条记录
}
// 重新算词汇量（go-algo.js），存成进阶记录（go: 1），主页显示的就是它。
// 创始人 2026-12-19 07:26：不要每做完一组就改一次词汇量，改成大约每 100 道题变一次。所以记录里的数（est、lo、hi、segs、n 和 completedAt）只在这几种时候重算：
// 还没有这条记录、题库换了、第一次摸底的结算二和结算三（pbCalc，force）、主页发现最近一条不是这套算法算的（goRecalc，force）、
// 摸底以后从上次重算起又答满 GO_EVAL 个新词的那一组做完（另起一条记录，「按结果去除」的提示也照这个节奏）。
// 其余每组做完只把作答（obs）续进同一条记录，数不动。出题不受影响：每出一题都按全部第一次作答现算（goState）。只留最近 5 条。返回记录里现在的数
function goEval(bank, force = false, S = goState(bank)) {
  const G = go, was = G.evalId ? v3Tests().find(r => r.testId === G.evalId) : null;
  const fresh = !pbOn() && G.sinceEval >= GO_EVAL, calc = force || fresh || !was || was.bank !== bank.hash;
  const res = calc ? GA.estimate(S, { known: goKnown(bank) }) : null;
  if (!was || fresh) { G.evalId = uid() + uid(); G.evalAt = Date.now(); }
  if (fresh) G.evalN = (G.evalN || 0) + 1;
  if (calc) G.sinceEval = 0;
  const rows = G.alog.filter(r => bank.by.get(r[0])).slice(-GO_KEEP), cl = v => String(v ?? "").replace(/[\t\n]/g, " ");
  const num = calc ? { completedAt: Date.now(), est: res.est, lo: res.lo, hi: res.hi, total: res.total, segs: res.segs.map(s => [s.N, s.p, s.sd, s.F, s.n]), cv: res.cv, n: S.first.size, used: S.first.size }
    : { completedAt: was.completedAt, est: was.est, lo: was.lo, hi: was.hi, total: was.total, segs: was.segs, cv: was.cv, n: was.n, used: was.used };
  const rec = { v: 3, testId: G.evalId, kind: "adv", alg: "go-1", bank: bank.hash, ...(curLang === "en" ? { freq: freqNow() } : {}), book: null, bh: null, grouped: false, startedAt: G.evalAt, completedAt: num.completedAt,
    est: num.est, lo: num.lo, hi: num.hi, total: num.total, segs: num.segs, units: null, th: null, cv: num.cv,
    guess: null, fast: 0, n: num.n, used: num.used, unsure: rows.filter(r => r[1] === 2).length, sec: Math.round(rows.reduce((t, r) => t + (+r[2] || 0), 0)),
    obs: rows.map(([w, o, t]) => { const x = G.ansX?.[w]; return cl(w) + "\t" + o + "\t" + t + (x ? "\t" + cl(x.m) + "\t" + cl(x.c) + "\t" + (x.r || "") : ""); }).join("\n"), go: 1 };
  put("wgv", idOf("wgv", curLang, rec.testId), rec);
  const old = v3Tests().filter(r => r.go && r.kind === "adv" && r.testId !== rec.testId).slice(4).map(r => idOf("wgv", curLang, r.testId)); if (old.length) remove(old); // 单词go 的记录只留最近 5 条
  knownCache = null;
  return rec;
}
// 摸完底以后，主页的词汇量一律是 go-algo.js 按全部第一次作答算的（创始人 2026-12-18：「重新开始用新的算法计算」，不再出现后面的级比前面的级认识率高的清单）。
// 最近一条记录不是这套算法算的（刚摸完底、这一组还没做完就回主页时，是进阶摸底那一条）→ 主页打开时先算一次（goEval 的 force）。
// goStale 每次主页打开都调：进度还没读进来时会读一次（goLoad），「从头测」那一次清零也在这时做
function goStale() {
  if (locked) return null;
  const G = go && go.owner === ownerKey() && go.lang === curLang ? go : goLoad();
  if (G.phase !== "edge" || (curLang === "en" && (G.freq || FREQ_DEF) !== freqNow())) return null; // 换了词频：进单词go 时从摸底重来，这里不算
  const last = v3Tests()[0]; return last && last.alg !== "go-1" ? G : null;
}
function goRecalc() { const bank = bankNow(), G = bank && goStale(); if (!G) return false; go = G; goEval(bank, true); goSave(); return true; }
// 摸底之后的出题和词汇量：go-algo.js（创始人 2026-12-17 定的目标：每 10 个新词里 3～5 个不认识或不确定、词尽量是最常用的、一两道用来测边界；2026-12-18 定换上这套规则）。
// 每次按全部第一次作答现算，不存中间状态：30 天内的基础、进阶记录（不管当时的题库版本）+ 单词go 自己记的 alog
const goCls = w => (dict.byWord.get(w)?.tags ? 0 : 1); // 考试词表里的词 0 / 词表以外的词 1（只有英语分两类）
// 每组题数（#153）：摸底期间固定 10，学新词阶段按设置（10 / 20 / 30）；一组开始时定下，做到一半改设置不影响这一组
const goProbing = () => { const G = go && go.owner === ownerKey() && go.lang === curLang ? go : readLS(goKey()); return !pbDoneHome() || G?.phase === "basic" || G?.phase === "adv"; };
const goGrpN = () => goProbing() ? GO_GRP : (GO_GRPS.includes(conf().goGrp) ? conf().goGrp : GO_GRP);
const goGrpInf = () => !goProbing() && conf().goGrp === -1; // 每组 ∞：中间不出清单，算法照旧每 10 题一组
function goState(bank) {
  const G = go, K = knownInfo();
  const recs = v3Tests().filter(r => (r.kind === "basic" || r.kind === "adv") && Date.now() - (r.completedAt || 0) <= RECENT);
  return GA.build(bank, GA.firstAnswers(recs, G.alog), { prm: GA.prmFor ? GA.prmFor(G.grp?.n) : GA.GO, cls: curLang === "en" ? goCls : null, can: it => !it.leak && !G.seen[it.w] && !K.prog.get(it.w)?.known });
}
// 原来不会、后来学会的词（复习间隔到 7 天）：加进词汇量
const goKnown = bank => { const out = new Set(); for (const [w, p] of knownInfo().prog) if (p.iv >= 7) { const it = bank.itemOf(w); if (it) out.add(it.w); } return out; };
// 下一组：先出要复习的错词，再出 GO_GRP 个新词（新词在出的时候才挑，摸底时由测验引擎挑）
function goNewGroup() {
  const G = go; G.gno++;
  const rev = []; G.wrong = {}; G.ovW = {}; G.ovAdd = {}; // 错词不再在后面的组里复习（创始人 2026-12-18：复习不放在刷词里，错词去精准学习） // 一组前最多复习 GO_REV 个（先出早的），没轮到的留到下一组
  for (const w of rev) G.wrong[w].left--;
  G.grp = { no: G.gno, items: rev.map(w => ({ w, rev: 1 })), i: 0, nNew: 0, res: [], n: goGrpN() };
  for (const w of Object.keys(G.wrong)) if (G.wrong[w].left <= 0) delete G.wrong[w];
}
function goNextItem(bank) {
  const G = go, g = G.grp;
  if (pbOn()) { if (G.pb.pend != null) return null; } // 第一次摸底：不受每日新词数限制；有待结算的段先停
  else if (goStop()) return null; // 今天的新词数够了：这一组到此结束，列清单后去精准学习
  if (g.i < g.items.length) return bank.by.get(g.items[g.i].w) || null;
  if (g.nNew >= (g.n || GO_GRP)) return null;
  for (let k = 0; k < 3 && (G.phase === "basic" || G.phase === "adv"); k++) { // 摸底：测验引擎出题；它停了就存结果、换下一步
    const T = goEngine(bank);
    for (let n = 0; n < 500; n++) { const it = V21.status(T) ? null : V21.next(bank, T); if (!it) break; if (!G.seen[it.w]) { g.items.push({ w: it.w, eng: 1 }); return it; } V21.skip(T, it); } // 已经答过的词跳过
    goFinishPhase(bank);
    if (pbOn() && G.pb.pend != null) return null;
  }
  const S = goState(bank);
  if (pbOn() && S.first.size >= PB_N()) { G.pb.st = 2; G.pb.pend = 2; return null; } // 满 200 题：结算三
  g.probeAt ||= GA.startGroup(S, G.r, g.nNew); // 这一组第几个新词测边界（过了最初 200 道题是 []：不再出边界题，创始人 2026-12-18）
  const bad = g.res.filter(r => !r[2] && r[1] !== 0 && r[1] !== 4).length; // 这一组的新词里已经有几个没答对
  const x = GA.pick(S, { k: g.nNew, bad, probeAt: g.probeAt }, G.r);
  if (!x) return null;
  g.items.push({ w: x.w, ...(x.probe ? { probe: 1 } : {}) }); return bank.by.get(x.w);
}
async function goView(g) {
  setTop("#/"); setTab("home"); // 不显示页名：做题页的「第 N 组」标签在顶栏这一行（和学习页一样），有页名会叠在一起
  if (!(await needDict(g))) return;
  if (dict.missing) { V().innerHTML = `<div class="card hero center">${mascot()}<h2>${$t("testView.k0yt5v")}</h2></div>`; return; }
  if (!banks[curLang]) { loading($t("testView.k1ay89")); try { await loadBank(); } catch (e) { if (g === view.gen) V().innerHTML = `<div class="card empty">${esc(e.message)}<br><button id="bank-retry" style="margin-top:12px">${$t("testView.k0lswd")}</button></div>`; $("#bank-retry")?.addEventListener("click", () => route()); return; } if (g !== view.gen) return; }
  const bank = bankNow();
  if (!go || go.owner !== ownerKey() || go.lang !== curLang) go = goLoad();
  if (go.bank && go.bank !== bank.hash && (go.phase === "basic" || go.phase === "adv")) { go.phase = null; go.elog = []; go.T = null; } // 题库换了：摸底做到一半的那一步重来；已经摸完底的不重新摸底（认识率按 30 天内的记录和单词go 的作答现算，见 goState）
  goFreqCheck();
  go.bank = bank.hash;
  Object.defineProperty(go, "r", { value: C.rng((go.seed ^ (go.alog.length * 2654435761)) >>> 0 || 1), enumerable: false, writable: true, configurable: true });
  if (!go.phase) { go.phaseAt = Date.now(); go.phase = goRecent("adv", bank) ? "edge" : goRecent("basic", bank) ? "adv" : "basic"; goParams(bank); goSave(); }
  pbInit(bank);
  if (pbOn()) { document.body.classList.add("studying"); if (go.pb.pend != null && !go.pb.page) { pbCalc(bank); goSave(); }
    if (go.pb.page) return go.pb.page[0] === "s" ? pbSettle() : pbList(); }
  if (go.grp?.done) { document.body.classList.add("studying"); return goSummary(); }
  if (!pbOn() && goStop()) { toast($t("goView.k0yz97")); replaceHash("#/"); return; }
  if (!go.grp) goNewGroup();
  document.body.classList.add("studying");
  goShowItem();
}
function goShowItem() {
  const G = go; if (!G || view.name !== "go") return;
  const bank = bankNow(); const g = G.grp;
  let it, q;
  for (;;) {
    it = goNextItem(bank);
    if (!it && pbOn()) { // 第一次摸底：一组做完不出清单，接着做；一段做完先结算
      if (G.pb.pend != null) { pbCalc(bank); goSave(); return pbSettle(); } // 结算二、三在 pbCalc 里重算词汇量并存下
      if (G.phase === "edge" && g.res.length) goEval(bank); // 修正这一步：每组做完只续作答，数到结算三才变
      if (g.res.length) { goNewGroup(); goSave(); return goShowItem(); }
    }
    if (!it && goGrpInf() && g.res.length && !goStop()) { if (G.phase === "edge") goEval(bank); goNewGroup(); goSave(); return goShowItem(); }
    if (!it) { g.done = 1; if (G.phase === "edge") goEval(bank); goSave(); return goSummary(); }
    const field = it.read && G.r() < 0.5 ? "read" : "sense";
    const o = V21.options(bank, it, G.r, field);
    if (o) { q = { ...o, field }; break; }
    const x = g.items[g.i]; g.items.splice(g.i, 1); if (x?.eng && G.T) V21.skip(G.T, it); if (!x?.rev) G.seen[it.w] = 1; // 出不了合格选项：换一个
  }
  const x = g.items[g.i], tot = g.items.filter(y => y.rev).length + (g.n || GO_GRP), at = g.i;
  const head = curLang === "en" ? esc(it.w) : esc(headOf(it.w));
  // 只出句子、单词在句子里加粗（创始人 2026-12-17：看整句帮助在语境里记，不把单词当孤立的个体记）；句子里找不到这个词时照旧单词在上、句子在下
  const sh = it.sent ? sentHTML(it.sent, it.w) : "";
  // 第一次摸底：用原来基础测试、进阶测试的界面（创始人 2026-12-18 10:12）：顶上不分组，进度条走这一段；基础测试顶上显示实时预计词汇量；大单词 + 下面例句 +「请选择意思」
  if (pbOn() && !x.rev) {
    const TT = `<svg class="t-timer" viewBox="0 0 36 36" aria-hidden="true"><circle class="tt-rip" cx="18" cy="18" r="15"/><circle class="tt-bg" cx="18" cy="18" r="15"/><circle class="tt-fg" cx="18" cy="18" r="15" pathLength="100"/></svg>`;
    let pct, est = "";
    if (G.phase === "basic" || G.phase === "adv") {
      const T = goEngine(bank); if (!G.pbPct || G.pbPct.T !== T) Object.defineProperty(G, "pbPct", { value: { T, kind: G.phase, bank }, enumerable: false, writable: true, configurable: true });
      pct = testPct(G.pbPct);
      if (G.phase === "basic") { const lr = V21.liveRange(bank, T); est = `<div class="test-est">${lr ? $t("showTestItem.k0v9ex", { lo: lr.lo, hi: lr.hi }) : $t("showTestItem.k0oe1p")}</div>`; }
    } else { const P = G.pb, a0 = P.a[2] || 0, n = goState(bank).first.size; pct = Math.min(98, Math.round(Math.max(0, n - a0) / Math.max(1, PB_N() - a0) * 100)); }
    V().innerHTML = `${est}<div class="progress"><div style="width:${pct}%"></div></div>
    <div class="card test-card"><div class="test-word">${head}</div>${TT}${it.sent ? `<div class="test-sent">${sh}</div>` : ""}
      <div class="ask">${q.field === "read" ? $t("showTestItem.k0v94x") : $t("showTestItem.k19jpl")}</div>
      <div class="opts">${q.opts.map((o, i) => `<button class="opt" data-i="${i}"><span>${esc(o)}</span></button>`).join("")}</div>
      <div class="rate2"><button data-o="2" class="ghost">${$t("showTestItem.k11xa5")}</button><button data-o="3" class="ghost">${$t("showTestItem.k046iw")}</button></div></div>`;
  } else
  V().innerHTML = `<div class="meta-row"><span class="tag">${x.rev ? $t("goShowItem.k1ibdn") : $t("goShowItem.k10iej", { no: g.no })}</span><span class="muted">${at + 1} / ${tot}</span></div><div class="progress"><div style="width:${(at / tot * 100).toFixed(1)}%"></div></div>
    <div class="card test-card">${sh.includes("<b>") ? `<div class="go-sent">${sh}</div>` : `<div class="test-word">${head}</div>${it.sent ? `<div class="test-sent">${sh}</div>` : ""}`}<svg class="t-timer" viewBox="0 0 36 36" aria-hidden="true"><circle class="tt-rip" cx="18" cy="18" r="15"/><circle class="tt-bg" cx="18" cy="18" r="15"/><circle class="tt-fg" cx="18" cy="18" r="15" pathLength="100"/></svg>
      <div class="opts">${q.opts.map((o, i) => `<button class="opt" data-i="${i}"><span>${esc(o)}</span></button>`).join("")}</div>
      <div class="rate2"><button data-o="2" class="ghost">${$t("showTestItem.k11xa5")}</button><button data-o="3" class="ghost">${$t("showTestItem.k046iw")}</button></div></div>`;
  const t0 = performance.now(), card = $(".test-card");
  // 每题 TEST_LIMIT 秒倒计时（创始人 2026-12-18 卡片「每题都加 6.5 秒」，同词汇量测试）：时间到记「不认识」；切后台不计时
  const fg = $(".tt-fg", card), rip = $(".tt-rip", card), tm = { left: TEST_LIMIT * 1000, last: performance.now(), raf: 0 };
  fg.style.stroke = ttColAt(0);
  const ripple = (dr, op, ms, f) => { if (!rip.animate || reduceMotion()) return; rip.style.stroke = ttColAt(f); rip.animate([{ r: 15, opacity: op, strokeWidth: 2.5 }, { r: 15 + dr, opacity: 0, strokeWidth: 1 }], { duration: ms, easing: "cubic-bezier(.2,.8,.2,1)" }); };
  const tick = () => {
    if (card.dataset.done || !card.isConnected || go !== G) return;
    const now = performance.now(), d = now - tm.last; tm.last = now; if (!document.hidden && d < 250) tm.left -= d;
    const f = 1 - Math.max(0, tm.left) / (TEST_LIMIT * 1000); fg.style.strokeDashoffset = String(100 * (1 - f)); fg.style.stroke = ttColAt(f);
    if (!tm.warned && tm.left <= 1500 && tm.left > 0) { tm.warned = true; ripple(4, 0.45, 600, f); }
    if (tm.left <= 0) return answerIt(3, null, null, true);
    tm.raf = requestAnimationFrame(tick);
  };
  const answerIt = (o, b, ev, timeout = false) => {
    if (card.dataset.done || go !== G || g.items[g.i] !== x) return; card.dataset.done = 1;
    cancelAnimationFrame(tm.raf); card.classList.toggle("t-out", timeout);
    if (timeout) { fg.style.strokeDashoffset = "0"; fg.style.stroke = ttColAt(1); ripple(6, 0.6, 700, 1); }
    const sec = timeout ? TEST_LIMIT : Math.round((performance.now() - t0) / 100) / 10;
    if (!x.rev) { // 第一次作答：算进词汇量，记学习进度
      G.seen[it.w] = 1; G.alog.push(x.eng || x.probe ? [it.w, o, sec] : [it.w, o, sec, 0]); // 第 4 项 0 = 学词题（按词频挑的，不算进重新估词汇量）；全部保留，不截断（测试算法线程的新算法要全部第一次作答）
      G.ansX[it.w] = { m: C.stripPos(q.field === "sense" ? q.right : it.sense || ""), c: o === 1 ? q.opts[+b.dataset.i] : "", r: it.r };
      if (x.eng) { G.elog.push([it.w, o, sec]); V21.answer(bank, goEngine(bank), it, o, sec); }
      g.nNew++; G.sinceEval++;
      if (o === 0) markKnown(it.w); // 答错的词先不动学习进度：结束时列清单，用户删掉不要的，其余加入待复习（goEndList）
    }
    if (o !== 0 && pbOn()) { const P = G.pb, L = P.ws[P.st]; if (entry(it.w) && !entry(it.w).virtual && !L.includes(it.w)) L.push(it.w); } // 第一次摸底：错词先不进学习中，列在这一段的清单里
    else if (o !== 0 && curLang === "en" && !vocabCardOf(it.w) && !capIn(it.w, capMaxOf(capGet(v3Tests()[0]?.est)))) { G.ovW ||= {}; G.ovW[it.w] = 1; } // 超出词频上限：不加进学习中，清单最后列出来可以单独加
    else if (o !== 0) { G.wrong[it.w] = { g: g.no, left: 2 }; G.endW ||= {}; if (!(it.w in G.endW) && entry(it.w) && !entry(it.w).virtual) { G.endW[it.w] = vocabCardOf(it.w) ? 2 : 1; addToVocabBook(it.w, true, true); if (G.endW[it.w] === 1) { const D = goDayOf(G); if (!D.ws.includes(it.w)) D.ws.push(it.w); } } } // 做错直接加进单词本（创始人 2026-12-17）；2 = 本来就在单词本里，结束时去除也不删它 // 错了（含复习时又错）：之后两组各再出一次
    g.res.push([it.w, o, x.rev ? 1 : 0, !x.rev && !x.eng && !x.probe ? 1 : 0]); g.i++; // 第 4 项 1 = 学词题
    goSave();
    $$("button", card).forEach(y => { y.disabled = true; if (y.dataset.i != null && q.opts[+y.dataset.i] === q.right) y.classList.add("right"); });
    if (o <= 1) { optFeedback(card, b, o === 0, ev); sfx(o === 0 ? "correct" : "wrong"); }
    else { $$(".opt", card).forEach(y => { if (!y.classList.contains("right")) y.classList.add("dim2"); }); $(".opt.right", card)?.classList.add("hint"); }
    let went = false;
    const adv = () => { if (went) return; went = true; document.removeEventListener("pointerdown", tapGo, true); if (go === G && view.name === "go") { goShowItem(); guardTaps(); } };
    const tapGo = e => { if (e.target.closest?.("#menu-btn, #back, .menu")) return; e.preventDefault(); e.stopPropagation(); adv(); };
    setTimeout(() => { if (!went) document.addEventListener("pointerdown", tapGo, true); }, 0);
    setTimeout(adv, o === 0 ? 800 : 1500);
  };
  card.onclick = ev => { const b = ev.target.closest("button[data-i],button[data-o]"); if (!b) return; answerIt(b.dataset.o ? +b.dataset.o : q.opts[+b.dataset.i] === q.right ? 0 : 1, b, ev); };
  tm.raf = requestAnimationFrame(tick);
}
// ---------- 第一次摸底（创始人 2026-12-18 07:34「确认要改」，09:32「可以上线了」；规格 设计规格/第一次摸底/规格.md，只做英语） ----------
// 最初 200 题（数第一次作答）分三段：基础做完 → 结算一 → 清单一；进阶做完 → 结算二 → 清单二；满 200 题 → 结算三 → 清单三。之后照常每组 10 题。
// 摸底期间不受每日新词数限制、错词先不进学习中（列在这一段的清单里自己勾）；每段清单可以选「明天再做」（创始人 2026-12-18 09:37：不需要一口气做完）
// 状态 go.pb = { st 当前段, ws[段] 这一段答错的词, res[段] 结算的数, pend 待结算的段, page 停在哪一页, gd 看过的引导 }；做完 = { done: 1 }
const PB_N = () => GA.GO.probeUntil || 200;
const pbOn = (G = go) => curLang === "en" && !!G?.pb && !G.pb.done;
function pbInit(bank) {
  const G = go; if (G.pb || curLang !== "en") return;
  const n = goState(bank).first.size;
  G.pb = n >= PB_N() ? { done: 1 } : { st: G.phase === "edge" ? 2 : G.phase === "adv" ? 1 : 0, ws: [[], [], []], res: [], a: [0, 0, 0], pend: null, page: null, gd: {} };
  if (!G.pb.done) G.pb.a[G.pb.st] = n;
}
// 结算：第一次用基础测试自己的结果，第二、三次用 go-algo.js 按全部第一次作答算（测试算法线程的建议）
function pbCalc(bank) {
  const P = go.pb, k = P.pend, S = goState(bank), n = S.first.size;
  let ok = 0; for (const o of S.first.values()) if (o === 0) ok++;
  const rec = k === 0 ? goRecent("basic", bank) : null, r = rec || (k && go.phase === "edge" ? goEval(bank, true, S) : GA.estimate(S, { known: goKnown(bank) })); // 结算二、三：算一次并存成主页的词汇量，两处是同一个数
  P.res[k] = { est: Math.round(r.est), lo: Math.round(r.lo), hi: Math.round(r.hi), q: Math.min(n, PB_N()), ok };
  P.page = "s" + k;
}
// 词频上限（档位 = 词频背单词的分册；∞ = 不限）。开关和档位存 wgconf.goCap，设一次以后都沿用；没设过 = 这次词汇量所在档的上一档
const CAPS = [[$t("CAPS.k17x19"), 750], [$t("CAPS.k17n1n"), 1500], [$t("CAPS.k1e0vo"), 2250], [$t("CAPS.k1eav9"), 3000], ["B1", 3750], ["B2", 4500], ["B3", 5250], ["B4", 6000], ["C1", 6800], ["C2", 7600], ["C3", 8400], ["C4", 9200], ["C5", 10000], ["D1", 12000], ["D2", 14000], ["∞", Infinity]];
const capDef = est => Math.min(CAPS.length - 1, Math.max(0, CAPS.findIndex(c => (est || 0) <= c[1])) + 1);
const capMig = (i, v) => i == null || v === 2 ? i : i === 0 ? 1 : i + 2; // 旧存法（A 段只有 A1、A2 两档）→ 新下标
const capOnb = est => { const o = conf().onb, k = capMig(o?.capI, o?.capV); return k != null && k >= 0 && k < CAPS.length && (est || 0) <= CAPS[k][1] ? k : capDef(est); }; // #154：引导答案定的档；摸底词汇量已经超过这档就照旧比词汇量高一档
// 他 12-19 定（白名单试玩页）：去掉「只学常用词」开关，拉到 ∞ 就等于关；以前关掉开关的人当成 ∞
const capGet = est => { const c = conf().goCap; return c?.on === false ? { on: true, i: CAPS.length - 1 } : c && c.i != null ? { on: true, i: Math.min(CAPS.length - 1, capMig(c.i, c.v)) } : { on: true, i: capOnb(est) }; };
const capMaxOf = c => c.on ? CAPS[c.i][1] : Infinity;
// 白名单词库（她 12-19 定，设计稿 词频上限-白名单词库-2026-12-19/）：名次在上限以内，或者在选中的考试词库里，都算白名单。存 wgconf.goWl（标签数组）；没设过 = 引导里选的考试（在这 8 个里才算）
const wlGet = () => { const c = conf(); if (Array.isArray(c.goWl)) return c.goWl; const ex = c.onb?.exam; return TAGS.some(t => t[0] === ex) ? [ex] : []; };
const wlBits = () => wlGet().reduce((m, t) => { const i = TAGS.findIndex(x => x[0] === t); return i < 0 ? m : m | (1 << i); }, 0);
// 白名单里也可以选自建词库（存它的 id）；考试词库存标签（zk、gk…）
const wlIsTag = x => TAGS.some(t => t[0] === x);
const wlBooks = () => { const bs = books(); return wlGet().map(x => bs.find(b => b.id === (wlIsTag(x) ? "tag:" + x : x) && (b.bit || b.custom))).filter(Boolean); };
let wlMemo = null;
const wlWords = () => { const ids = wlGet().filter(x => !wlIsTag(x)), k = ids.join("|") + "#" + wordsCache.size; if (wlMemo?.k === k) return wlMemo.s;
  const s = new Set(), bs = books(); for (const id of ids) if (bs.some(b => b.id === id && b.custom)) for (const x of bookEntries(id)) s.add(x.w); wlMemo = { k, s }; return s; };
const capIn = (w, mx) => capRank(w) <= mx || !!((dict.byWord.get(w)?.tags || 0) & wlBits()) || wlWords().has(w);
const capRank = w => go?.ansX?.[w]?.r || dict.byWord.get(w)?.r || Infinity;
const capNowHTML = i => i === CAPS.length - 1 ? `<span class="t">∞</span>${$t("capNowHTML.k1vqmc")}` : `<span class="t">${CAPS[i][0]}</span>${$t("capNowHTML.rank", { p: CAPS[i][1].toLocaleString() })}`;
// 滑杆下面的档名：A1、A2 各一个组名放在两档正中间，选中组里某档时换成全名（设计稿 词频上限-白名单词库-2026-12-19/app.js 的 LBS）
const CAP_LBS = () => [["A1", [0, 1]], ["A2", [2, 3]], ...CAPS.slice(4).map((x, j) => [x[0], [j + 4]])];
const capPos = i => ((i + 0.5) / (CAPS.length - 0.5) * 100) + "%";
// 分数气泡和 A、B、C、D 表（数据同词汇量结果页的「水平解读」，按设计师规格）
const TIER_SC = [[$t("TIER_SC.k1e6nh"), "1.5～2", "12～33", "225～545"], ["4.5～5", "2～3", "24～57", "550～780"], ["4.5～5", "2.5～3", "34～57", "550～780"], ["5～5.5", "3～3.5", "44～71", "550～780"], ["5～5.5", "3～3.5", "44～71", "550～780"], ["5.5", "3.5～4", "58～78", "785～940"], ["6～6.5", "4～4.5", "72～93", "785～940"], ["6.5～7", "4.5～5", "86～101", "785～940"], ["7", "5", "95～101", $t("TIER_SC.k09nu1")], ["7～7.5", "5～5.5", "95～109", $t("TIER_SC.k09nu1")], ["7.5～8", "5.5", "107～113", $t("TIER_SC.k09nu1")], [$t("TIER_SC.k0zv3t"), "6", $t("TIER_SC.k1ljch"), $t("TIER_SC.k09nu1")], [$t("TIER_SC.k0zv3t"), "6", $t("TIER_SC.k1ljch"), $t("TIER_SC.k09nu1")], [$t("TIER_SC.k0zv3t"), "6", $t("TIER_SC.k1ljch"), $t("TIER_SC.k09nu1")]].flatMap((r, k) => k === 0 ? [r, r, r] : [r]).map(([ielts, toeflN, toeflO, toeic]) => ({ ielts, toeflN, toeflO, toeic }));
const EXAMS = [["ielts", $t("EXAMS.k10rzh")], ["toeflN", $t("EXAMS.k0jqjg")], ["toeflO", $t("EXAMS.k0daym")], ["toeic", $t("EXAMS.k0bjbx")]];
const CN_EX = [["gk", $t("CN_EX.k1b52r")], ["cet4", $t("CN_EX.k07g0q")], ["cet6", $t("CN_EX.k1834r")], ["tem8", $t("CN_EX.k1id9w")]];
const CN_LV = { zk: [0, 0, 0, 2, 2, 2, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4], ky: [0, 0, 0, 0, 0, 1, 2, 2, 2, 3, 4, 4, 4, 4, 4, 4], gk: [0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4, 4, 4, 4], cet4: [0, 0, 0, 0, 1, 2, 2, 2, 3, 3, 4, 4, 4, 4, 4, 4], cet6: [0, 0, 0, 0, 0, 1, 1, 2, 2, 2, 3, 4, 4, 4, 4, 4], tem8: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 4, 4] }; // 五档（规格第 7 节第 4 条）：按每档覆盖该考试大纲词族的比例 80/90/98/99%
const CN_TX = () => [$t("CN_TX.k1wtt4"), $t("CN_TX.k1n0zv"), $t("CN_TX.k1c79j"), $t("CN_TX.k0pstt"), $t("CN_TX.k1a62m")];
const LV_ROWS = () => [
  { k: "A", n: $t("LV_ROWS.k1oty7"), rg: "1～3,000", cn: $t("LV_ROWS.k17nra"), ielts: "4～5", toeflO: $t("LV_ROWS.k0bk4h"), toeflN: "1～2", toeic: $t("LV_ROWS.k1k5mg"), nat: $t("LV_ROWS.k0w1gf") },
  { k: "B", n: $t("LV_ROWS.k1qp2w"), rg: "3,001～6,000", cn: $t("LV_ROWS.k02swr"), ielts: "5～5.5", toeflO: "34～57", toeflN: "2.5～3", toeic: "550～780", nat: $t("LV_ROWS.k1i4nq") },
  { k: "C", n: $t("LV_ROWS.k1gwn8"), rg: "6,001～10,000", cn: $t("LV_ROWS.k17a7v"), ielts: "5.5～7.5", toeflO: "58～113", toeflN: "3.5～5.5", toeic: "785～940", nat: $t("LV_ROWS.k1ukww") },
  { k: "D", n: $t("LV_ROWS.k02nk1"), rg: "10,001～14,000", cn: $t("LV_ROWS.k0yova"), ielts: $t("LV_ROWS.k0zv3t"), toeflO: $t("LV_ROWS.k1ljch"), toeflN: "6", toeic: $t("LV_ROWS.k09nu1"), nat: $t("LV_ROWS.k0wpxn") }];
let capExam = null, capTipEx = null; // 表和气泡共用的考试（雅思/托福/托业）；气泡另外可以选高考、四六级、专八
const examOf = () => capExam || (freqNow() === "us" ? "toeflN" : "ielts"); // 英国 → 雅思，美国 → 托福新版，平均 → 雅思
const tipOf = () => capTipEx || examOf();
const exName = k => [...EXAMS, ...CN_EX].find(x => x[0] === k)[1];
const DD_SVG = `<svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const capTipHTML = i => `<span class="v">${CN_LV[tipOf()] ? CN_TX()[CN_LV[tipOf()][i]] : TIER_SC[i][tipOf()]}</span><button class="ct-dd" type="button">${exName(tipOf())}${DD_SVG}</button>`;
function capTipPut(root, i) { // 气泡跟着圆钮走，到两头贴边，不伸出卡片；小三角始终对着圆钮
  const t = $(".cap-tip", root), w = $(".cap-slw", root), sl = $(".cap-sl", root); if (!t || !w || !sl) return;
  t.innerHTML = capTipHTML(i);
  const W = w.clientWidth, x0 = sl.offsetLeft, x = x0 + (i + 0.5) / (CAPS.length - 0.5) * sl.clientWidth, tw = t.offsetWidth;
  const L = Math.max(0, Math.min(W - tw, x - tw / 2)); t.style.left = L + "px"; t.style.setProperty("--ax", Math.max(12, Math.min(tw - 12, x - L)) + "px");
}
const LV_COLS = `<colgroup><col style="width:28%"><col style="width:25%"><col style="width:24%"><col style="width:23%"></colgroup>`;
const lvHead = () => `<thead><tr><th>${$t("lvHead.k0e05t")}</th><th>${$t("lvHead.k06voe")}</th><th class="ex"><button class="lv-dd" type="button">${exName(examOf())}${DD_SVG}</button><div class="lv-menu" hidden>${EXAMS.map(([k, t]) => `<button type="button" class="lv-op ${k === examOf() ? "on" : ""}" data-ex="${k}">${t}</button>`).join("")}</div></th><th>${$t("lvHead.k1ybwx")}</th></tr></thead>`;
const lvRows = rows => rows.map(r => `<tr><td><b>${r.k}</b>${r.n}<em>${r.rg}</em></td><td>${r.cn}</td><td>${r[examOf()]}</td><td>${r.nat}</td></tr>`).join("");
const lvNote = () => `<div class="gd-note">${({ ielts: "", toeflN: $t("lvNote.k0o2qw"), toeflO: $t("lvNote.k074wr"), toeic: $t("lvNote.k1rbyf") })[examOf()]}${$t("lvNote.k0a3s1")}</div>`;
// 表头的考试下拉（不用系统选择框）：点开 / 选了 / 点外面收起。返回 true = 这次点按被它处理了
function lvDDClick(e, root, redraw) {
  const dd = e.target.closest(".lv-dd"), op = e.target.closest(".lv-op"), mn = $(".lv-menu", root);
  if (dd) { mn.hidden = !mn.hidden; dd.classList.toggle("open", !mn.hidden); return true; }
  if (op && op.closest(".lv-menu")) { capExam = op.dataset.ex; capTipEx = null; redraw(); $$(".cap-card").forEach(c => { if (c.dataset.i != null) capTipPut(c, +c.dataset.i); }); return true; }
  if (mn && !mn.hidden) { mn.hidden = true; $(".lv-dd", root)?.classList.remove("open"); return true; }
  return false;
}
function lvSheet() {
  const body = () => `<table class="gd-lv fx">${LV_COLS}${lvHead()}<tbody>${lvRows(LV_ROWS())}</tbody></table>${lvNote()}`;
  const L = wgSheet($t("L.k1grcm"), `<div class="lv-body">${body()}</div>`, "lv-sheet");
  L.el.closest?.(".ui-mask")?.classList.add("lv-mask"); L.el.classList.add("lv-mask");
  L.el.addEventListener("click", e => { lvDDClick(e, L.el, () => { $(".lv-body", L.el).innerHTML = body(); }); });
}
// 气泡的考试下拉：菜单挂在 body 上（卡片里面有裁切）
document.addEventListener("click", e => {
  const dd = e.target.closest(".ct-dd"), old = $(".ct-pop");
  if (old && !e.target.closest(".ct-pop")) { old.remove(); if (!dd) return; e.stopPropagation(); return; }
  if (!dd) return; e.stopPropagation(); if (old) return;
  const r = dd.getBoundingClientRect(), root = dd.closest(".cap-card"), m = document.createElement("div"); m.className = "lv-menu ct-pop";
  m.innerHTML = [...EXAMS, ...CN_EX].map(([k, t], j) => `${j === EXAMS.length ? '<i class="ct-sep"></i>' : ""}<button type="button" class="lv-op ${k === tipOf() ? "on" : ""}" data-ex="${k}">${t}</button>`).join("");
  m.style.cssText = `position:fixed;top:${r.bottom + 6}px;left:${Math.max(6, Math.min(innerWidth - 110, r.left - 6))}px;z-index:10000`;
  m.onclick = ev => { const op = ev.target.closest(".lv-op"); if (!op) return; const k = op.dataset.ex; if (CN_LV[k]) capTipEx = k; else { capTipEx = null; capExam = k; } m.remove(); if (root) capTipPut(root, +root.dataset.i); };
  document.body.appendChild(m);
}, true);
document.addEventListener("click", e => { const q = e.target.closest(".cap-q"); if (q && !document.body.classList.contains("gd-on")) { e.preventDefault(); e.stopPropagation(); try { navigator.vibrate?.(8); } catch {} capQSheet(q.closest(".cap-card")); } }, true);
// 「?」弹层（他 12-19 15:01 试玩页）：先讲筛选范围怎么算（词频 + 白名单词库），再放原来的 A、B、C、D 表
const SM_PLUS = '<span class="sm-plus" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 6v12M6 12h12"/></svg></span>';
function capQSheet(root) {
  const i = root?.dataset.i != null ? +root.dataset.i : capGet(v3Tests()[0]?.est).i, inf = i === CAPS.length - 1, sel = wlBooks();
  const fq = inf ? $t("fq.k07f0z") : $t("capQSheet.fq", { n: CAPS[i][1].toLocaleString() });
  const tb = () => `<table class="gd-lv fx">${LV_COLS}${lvHead()}<tbody>${lvRows(LV_ROWS())}</tbody></table>${lvNote()}`;
  const L = wgSheet($t("capHTML.k0wewe"), `<div class="q-sec"><h3>${$t("L.k1ow41")}</h3>
    <div class="q-eq"><span class="q-box"><b>${CAPS[i][0]}</b>${fq}</span><span class="q-op">${SM_PLUS}</span><span class="q-box">${sel.length ? sel.map(b => esc(b.name)).join("、") : $t("L.k1cuty")}</span></div>
    <p>${$t("L.k0eyln")}</p>
    <p>${$t("L.k0dbj1")}</p></div>
    <div class="q-sec"><h3>${$t("capHTML.k1grcm")}</h3><div class="lv-body">${tb()}</div></div>`, "lv-sheet");
  L.el.closest?.(".ui-mask")?.classList.add("lv-mask"); L.el.classList.add("lv-mask");
  L.el.addEventListener("click", e => { lvDDClick(e, L.el, () => { $(".lv-body", L.el).innerHTML = tb(); }); });
}
// 白名单词库选择弹层：考试 8 本按阶段分组（同「学词库」页），有自建词库列在后面；点一本选上 / 取消，可多选
function openWl(root, onChange) {
  const bs = books().filter(b => b.bit || b.custom), ids = () => wlBooks().map(b => b.id);
  const row = b => { const short = String(b.name).replace(/词汇$/, ""), cjk = /[\u3040-\u9fff\uac00-\ud7af]/.test(short);
    return `<div class="card bookrow ${ids().includes(b.id) ? "cur" : ""}" data-id="${esc(b.id)}" role="button" tabindex="0"><div class="bk-cover${cjk ? " cjk" : ""}"><span class="bg"></span><span class="fg"><b>${esc(short)}</b></span></div><div class="grow"><h3>${esc(b.name)}</h3></div><span class="wl-ck2">${IC_OK}</span></div>`; };
  const L = wgSheet($t("capHTML.k1fnlh"), `<div class="wl-list">${curLang === "en" ? examStages(bs, row) : bs.map(row).join("")}</div><button class="big wl-done" type="button">${$t("L.k08cfj")}</button>`, "wl-sheet");
  L.el.addEventListener("click", e => {
    if (e.target.closest(".wl-done")) return L.close();
    const r = e.target.closest(".bookrow"); if (!r) return; const id = r.dataset.id, on = !ids().includes(id);
    const cur = wlBooks().map(b => b.id); const next = on ? [...cur, id] : cur.filter(x => x !== id);
    setConf({ goWl: next.map(x => x.startsWith("tag:") ? x.slice(4) : x) }); r.classList.toggle("cur", on); try { navigator.vibrate?.(6); } catch {}
    capWlPaint(root); onChange(); });
}
// 已选白名单词库：收起版下面那一行（加号 + 「××词汇」，放不下的收成 +N）；展开版「白名单词库 选择 ›」下面的标签（写考试名）
function capWlPaint(root) {
  if (!root) return; const sel = wlBooks(), nm = b => b.bit ? (TAGS.find(t => "tag:" + t[0] === b.id)?.[1] || b.name) : b.name;
  const ws = $(".wl-sel", root); if (ws) ws.innerHTML = sel.length ? sel.map(b => `<button class="wl-c on ro" type="button">${WL_CK}<span>${esc(nm(b))}</span></button>`).join("") : `<span class="wl-none">${$t("capWlPaint.k1mhzg")}</span>`;
  const sm = $(".cap-sum", root); if (sm) { sm.innerHTML = SM_PLUS + (sel.length ? sel.map(b => `<span class="sm-c">${esc(b.name)}</span>`).join("") + '<span class="sm-more" hidden></span>' : `<span class="wl-none">${$t("capWlPaint.k1mhzg")}</span>`); capFitSum(sm); }
}
function capFitSum(sm) { const cs = $$(".sm-c", sm), more = $(".sm-more", sm); if (!more || !sm.clientWidth) return;
  cs.forEach(c => c.hidden = false); more.hidden = true; const W = sm.clientWidth, fits = () => sm.scrollWidth <= W + 1;
  if (fits()) return; more.hidden = false;
  for (let k = cs.length - 1; k >= 1; k--) { cs[k].hidden = true; more.textContent = "+" + (cs.length - k); if (fits()) return; } }
addEventListener("resize", () => $$(".cap-sum").forEach(capFitSum));
// 收起 / 展开词频滑杆（只摸底生词清单页的卡片有）：高度 260ms，箭头转 180°；anim false = 直接展开（引导用）
function capFold(root, open, anim = true) {
  const fx = $(".cap-fx", root), hd = $(".cap-hd", root); if (!fx || !hd || open === root.classList.contains("open")) return;
  hd.setAttribute("aria-expanded", String(open)); root.classList.toggle("open", open);
  if (!anim || reduceMotion()) { fx.classList.toggle("shut", !open); fx.style.height = ""; fx.style.overflow = ""; if (open) capTipPut(root, +root.dataset.i); return; }
  const h = fx.firstElementChild.offsetHeight; fx.style.overflow = "hidden"; fx.style.height = (open ? 0 : h) + "px"; void fx.offsetHeight; fx.classList.toggle("shut", !open); fx.style.height = (open ? h : 0) + "px";
  if (open) requestAnimationFrame(() => capTipPut(root, +root.dataset.i));
}
// fold = 摸底生词清单页里的卡片：默认收起，上面一行点了展开滑杆，下面一行（加号 + 已选词库）点了选白名单词库；弹层里的不收起（他 12-19 15:07 试玩页定）
function capHTML(c, fold) {
  return `<div class="cap-now${fold ? " cap-hd" : ""}"${fold ? ` role="button" tabindex="0" aria-expanded="false"` : ""}><span class="cap-lb">${$t("capHTML.k0wewe")}<button class="cap-q" type="button" aria-label="${$t("capHTML.k1grcm")}">?</button></span><b>${capNowHTML(c.i)}</b>${fold ? `<span class="cap-chev">${IC_DN}</span>` : ""}</div>
  <div class="cap-fx${fold ? " shut" : ""}"><div class="cap-fx-in">
    <div class="cap-slw"><div class="cap-tip">${capTipHTML(c.i)}</div><div class="cap-sl"><div class="tr"></div><div class="fl" style="width:${capPos(c.i)}"></div>${CAPS.map((x, i) => `<i class="dt ${i <= c.i ? "in" : ""}" style="left:${capPos(i)}"></i>`).join("")}${CAP_LBS().map(([t, ix]) => { const on = ix.includes(c.i); return `<span class="lb${on ? " on" : ""}" style="left:calc((${capPos(ix[0])} + ${capPos(ix[ix.length - 1])}) / 2)">${on && ix.length > 1 ? CAPS[c.i][0] : t}</span>`; }).join("")}<div class="th" style="left:${capPos(c.i)}"></div></div></div>
${fold ? "" : `<div class="wl"><div class="wl-h"><span class="cap-lb">${$t("capHTML.k1fnlh")}</span><button class="wl-pick" type="button">${$t("capHTML.k0qlsw")}${IC_CHV}</button></div><div class="wl-sel"></div></div>`}</div></div>${fold ? `<div class="cap-sum" role="button" tabindex="0" aria-label="${$t("capHTML.k1fnlh")}"></div>` : ""}`;
}
const IC_CHV = '<svg class="ch" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"></path></svg>';
const WL_CK = '<svg class="wl-ck" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
// c = { on, i }（就地改）；改了开关或档位：存进设置、调 onChange
function capBind(root, c, onChange) {
  root.dataset.i = c.i; const fold = !!$(".cap-hd", root);
  root.classList.toggle("fold", fold); root.classList.toggle("open", !fold);
  const save = () => setConf({ goCap: { on: true, i: c.i, v: 2 } });
  const fx = $(".cap-fx", root);
  fx.addEventListener("transitionend", e => { if (e.target === fx && e.propertyName === "height") { fx.style.height = ""; fx.style.overflow = ""; } });
  $(".cap-hd", root)?.addEventListener("click", e => { if (e.target.closest(".cap-q")) return; try { navigator.vibrate?.(8); } catch {} capFold(root, !root.classList.contains("open")); });
  $(".cap-sum", root)?.addEventListener("click", () => { try { navigator.vibrate?.(8); } catch {} openWl(root, onChange); });
  $(".wl", root)?.addEventListener("click", e => { if (!e.target.closest(".wl-pick, .wl-c")) return; try { navigator.vibrate?.(8); } catch {} openWl(root, onChange); });
  const sl = $(".cap-sl", root), n = CAPS.length;
  const set = i => { i = Math.max(0, Math.min(n - 1, i)); const ch = i !== c.i; c.i = i; root.dataset.i = i; const p = capPos(i); $$(".dt", sl).forEach((d, j) => d.classList.toggle("in", j <= i));
    $(".th", sl).style.left = p; $(".fl", sl).style.width = p; { const LB = CAP_LBS(); $$(".lb", sl).forEach((l, j) => { const [t, ix] = LB[j], on = ix.includes(i); l.classList.toggle("on", on); l.textContent = on && ix.length > 1 ? CAPS[i][0] : t; }); }
    $(".cap-now b", root).innerHTML = capNowHTML(i); capTipPut(root, i); if (ch) { try { navigator.vibrate?.(6); } catch {} save(); onChange(); } };
  const at = x => { const r = sl.getBoundingClientRect(); return Math.round((x - r.left) / r.width * (n - 0.5) - 0.5); };
  sl.addEventListener("pointerdown", e => { try { sl.setPointerCapture(e.pointerId); } catch {} sl.classList.add("drag"); set(at(e.clientX)); });
  sl.addEventListener("pointermove", e => { if (sl.classList.contains("drag")) set(at(e.clientX)); });
  ["pointerup", "pointercancel"].forEach(t => sl.addEventListener(t, () => sl.classList.remove("drag")));
  capWlPaint(root); requestAnimationFrame(() => { if (!fold) capTipPut(root, c.i); const sm = $(".cap-sum", root); if (sm) capFitSum(sm); });
}
const IC_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const IC_CUT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 12h16" stroke-dasharray="3 3"/></svg>';
const IC_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const IC_DN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
// 结算页
function pbSettle() {
  const G = go, P = G.pb, k = +P.page.slice(1), s = P.res[k], p = k ? P.res[k - 1] : null, X = 14000, pc = v => (Math.min(v, X) / X * 100).toFixed(2) + "%";
  document.body.classList.add("studying"); setTop("#/");
  const names = [$t("names.k1oty7"), $t("names.k1gwn8"), $t("names.k1nybo")], ck = IC_OK.replace("<svg", '<svg width="14" height="14"');
  const step = names.map((x, i) => `${i ? `<span class="ln ${i <= k ? "on" : ""}"></span>` : ""}<span class="s ${i < k ? "done" : i === k ? "now" : ""}"><span class="c">${i <= k ? ck : ""}</span>${x}</span>`).join("");
  const TK = [0, 3000, 6000, 10000, 14000];
  V().innerHTML = `<div class="pb-step">${step}</div>
    <div class="card pb-hero"><div class="num">${(p ? p.est : 0).toLocaleString()}</div>
      <div class="rg">${$t("pbSettle.rg", { p: s.lo.toLocaleString(), p2: s.hi.toLocaleString() })}</div>
      <div class="pb-bar"><div class="tk"></div><div class="rng" style="left:${pc(p ? p.lo : 0)};width:calc(${pc(p ? p.hi : X)} - ${pc(p ? p.lo : 0)})"></div><div class="mk" style="left:${pc(p ? p.est : 0)}"></div>
        ${TK.map(v => `<i class="tc" style="left:${pc(v)}"></i>`).join("")}<div class="ax">${TK.map((v, i) => `<span class="${i ? i === TK.length - 1 ? "r" : "" : "l"}" style="left:${pc(v)}">${v.toLocaleString()}</span>`).join("")}</div></div>
      <div class="pb-meta"><span>${$t("pbSettle.q", { q: s.q, n: PB_N() })}</span><span>${$t("pbSettle.ok", { ok: s.ok })}</span></div></div>
    <div class="nav-space"></div><div class="study-nav rl-nav"><button id="pb-next" class="big">${$t("pbSettle.k1ea91")}</button></div>`;
  requestAnimationFrame(() => requestAnimationFrame(() => { const b = $(".pb-bar .rng"), m = $(".pb-bar .mk"); if (!b) return; b.style.left = pc(s.lo); b.style.width = `calc(${pc(s.hi)} - ${pc(s.lo)})`; m.style.left = pc(s.est); }));
  const a = p ? p.est : 0, t0 = performance.now(), D = reduceMotion() ? 1 : 900, num = $(".pb-hero .num");
  const tick = t => { const u = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - u, 3); if (!num.isConnected) return; num.textContent = Math.round(a + (s.est - a) * e).toLocaleString(); if (u < 1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  if (k === 2) setTimeout(pbBurst, 700);
  if (k === 0 && !P.gd.s) setTimeout(() => { if (view.name === "go" && $(".pb-step")) pbGuide("s"); }, 1100);
  $("#pb-next").onclick = () => { P.page = "l" + k; goSave(); pbList(); };
  $("#back").onclick = () => goHome();
}
function pbBurst() {
  const h = $(".pb-hero"); if (!h || reduceMotion()) return; const r = h.getBoundingClientRect(), C = ["#1FA971", "#FFC531", "#1E90FF", "#FF7A85"];
  for (let i = 0; i < 26; i++) { const e = document.createElement("i"), a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 90;
    e.style.cssText = `position:fixed;z-index:50;left:${r.left + r.width / 2}px;top:${r.top + 70}px;width:7px;height:7px;border-radius:${i % 2 ? 2 : 4}px;background:${C[i % 4]};pointer-events:none;transition:transform .9s cubic-bezier(.2,.8,.2,1),opacity .9s ease-in`;
    document.body.appendChild(e); requestAnimationFrame(() => { e.style.transform = `translate(${Math.cos(a) * v}px,${Math.sin(a) * v + 40}px) rotate(${Math.random() * 360}deg)`; e.style.opacity = "0"; }); setTimeout(() => e.remove(), 1000); }
  try { navigator.vibrate?.(12); } catch {}
}
// 这一段的生词清单：上限以内默认勾上，超出的在虚线下面默认不勾；点行勾上或取消（手动改过的不再跟着上限变）
function pbList() {
  const G = go, P = G.pb, k = +P.page.slice(1), s = P.res[k];
  document.body.classList.add("studying"); setTop("#/");
  const c = capGet(s.est), L = P.ws[k].filter(w => entry(w)).map(w => ({ w, r: capRank(w), on: true, man: false })).sort((x, y) => x.r - y.r);
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => { if (view.name === "go" && $(".bl-list")) draw(); });
  const first = k ? (P.res[k - 1]?.q ?? P.a[k]) + 1 : 1;
  V().innerHTML = `<div class="bl-h"><b>${$t("pbList.k17i0a")}</b><span class="muted">${$t("pbList.range", { a: Math.min(first, s.q), b: s.q })}</span></div>
    <div class="card cap-card">${capHTML(c, true)}</div>
    ${L.length ? `<div class="card rl-card bl-list"></div>` : `<div class="card center">${$t("pbList.k03hhe")}</div>`}
    <div class="nav-space"></div>${k < 2 ? `<div class="nav-space pb-sp2"></div>` : ""}<div class="study-nav rl-nav${k < 2 ? " pb-two" : ""}"><button id="pb-add" class="big"></button>${k < 2 ? `<button id="pb-later" class="secondary pb-later">${$t("pbList.k1gonv")}</button>` : ""}</div>`;
  const card = $(".cap-card");
  const draw = () => { const mx = capMaxOf(c); L.forEach(x => { x.in = capIn(x.w, mx); if (!x.man) x.on = x.in; }); L.sort((x, y) => (y.in - x.in) || x.r - y.r); // 白名单的词排前面
    const cut = L.findIndex(x => !x.in), box = $(".bl-list");
    if (box) box.innerHTML = L.map((x, i) => `${i === cut ? `<div class="bl-div">${IC_CUT}${$t("pbList.div", { t: CAPS[c.i][0], n: L.length - cut })}</div>` : ""}<div class="rl-row ${x.on ? "on" : ""} ${x.in ? "" : "over"}" data-i="${i}" role="button" tabindex="0"><span class="go-i">${i + 1}</span><span class="rl-w"><b>${headHTML(x.w)}</b>${famTag(x.w)}</span><span class="rl-s muted">${esc(listMean(x.w))}</span><span class="ck">${IC_OK}</span></div>`).join("");
    count(); };
  const count = () => { const n = L.filter(x => x.on).length; $("#pb-add").textContent = n ? $t("pbList.add", { n }) : $t("count.k0o8r0"); };
  capBind(card, c, draw); draw();
  $(".bl-list")?.addEventListener("click", e => { const r = e.target.closest(".rl-row"); if (!r) return; const x = L[+r.dataset.i]; x.on = !x.on; x.man = true; r.classList.toggle("on", x.on); count(); });
  const done = later => { const ws = L.filter(x => x.on).map(x => x.w); const D = goDayOf(G); for (const w of ws) { if (!vocabCardOf(w) && !entry(w)?.virtual) addToVocabBook(w, true, true); if (!D.ws.includes(w)) D.ws.push(w); } // 摸底清单加入的词算进今日新词（创始人 2026-12-18 13:21）
    toast(ws.length ? $t("pbList.added", { n: ws.length }) : $t("done.k1x4yl"));
    P.ws[k] = []; P.page = null; P.pend = null; P.st = k + 1; if (k + 1 <= 2) P.a[k + 1] = s.q; if (k === 2) G.pb = { done: 1 };
    G.grp = null; goSave(); // 下一段从新的一组开始
    if (later || (k === 2 && goStop())) { goHome(); return; }
    goNewGroup(); goSave(); goShowItem(); };
  $("#pb-add").onclick = () => done(false);
  $("#pb-later")?.addEventListener("click", () => done(true));
  $("#back").onclick = () => goHome();
  if (k === 0 && !P.gd.l) setTimeout(() => { if (view.name === "go" && $(".bl-h")) pbGuide("l"); }, 500);
}
// 使用引导（只出一次）：遮罩挖洞框住目标，旁边放说明卡；引导时其他操作全挡住
const PB_GUIDES = () => ({
  s: [[".pb-step", $t("PB_GUIDES.k1jp6o"), $t("PB_GUIDES.k1exl8")],
      [".pb-hero", $t("PB_GUIDES.k1nyjb"), $t("PB_GUIDES.k1grld")],
      [".pb-hero", $t("PB_GUIDES.k0hbxx"), $t("PB_GUIDES.k0lye5")], // 她 12-18 11:41 加，12:08 给定文字
      [".pb-hero", $t("PB_GUIDES.k1i2vj"), $t("PB_GUIDES.k1ihvl")]],
  l: [[".bl-h", $t("PB_GUIDES.k071qm"), $t("PB_GUIDES.k01322")],
      [".cap-card", $t("PB_GUIDES.k0paw7"), $t("PB_GUIDES.k0t8qf")],
      [".cap-card .cap-slw", $t("PB_GUIDES.k1grcm"), () => `<table class="gd-lv fx">${LV_COLS}${lvHead()}<tbody>${lvRows(LV_ROWS())}</tbody></table>`, true], // 她 11:43：不再上下分开，滑条下面一张表
      [".study-nav", $t("PB_GUIDES.k1gzpb"), $t("PB_GUIDES.k0vd5q")]] });
// 引导浮现音（规格第 7 节第 5 条，A 套）：带通噪声往上 + 落定一声小铃，增益 0.68；音量跟设置、后台不出声
function pbGdIn() {
  try {
    if (document.hidden) return; const vol = (settings.soundVolume ?? 30) / 30, AC = window.AudioContext || window.webkitAudioContext; if (!vol || !AC) return;
    audioCtx ||= new AC();
    const run = () => { if (!sfxLim) { sfxLim = audioCtx.createDynamicsCompressor(); sfxLim.threshold.value = -6; sfxLim.knee.value = 6; sfxLim.ratio.value = 12; sfxLim.attack.value = 0.002; sfxLim.release.value = 0.12; sfxLim.connect(audioCtx.destination); }
      const out = audioCtx.createGain(); out.gain.value = vol * 0.68; out.connect(sfxLim); hiNz(audioCtx, out, "bandpass", 1300, 1.2, 0, 0.30, 0.11, 2800, 0.12); hiBell(audioCtx, out, 1568, 0.26, 0.32, 0.12); (window.__hiSnd ||= []).push("gdIn"); };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
function pbGuide(t) {
  const P = go.pb, GD = PB_GUIDES()[t]; P.gd[t] = 1; goSave();
  let k = 0; const g = document.createElement("div"); g.className = "gd gd-pre";
  g.innerHTML = `<div class="hole"></div><div class="tip"><h4></h4><p></p><div class="ft"><div class="dots">${GD.map(() => "<i></i>").join("")}</div><div class="bt"><button class="skip">${$t("pbGuide.k0gce9")}</button><button class="pv">${$t("pbGuide.k0iorj")}</button><button class="nx big">${$t("pbGuide.k04nmr")}</button></div></div></div><div class="tip tip2" hidden><p></p></div>`;
  document.body.appendChild(g); document.body.classList.add("gd-on");
  const stop = e => { if (!e.target.closest(".tip button, .gd-tap")) { e.preventDefault(); e.stopPropagation(); } };
  ["click", "pointerdown", "touchmove", "wheel"].forEach(ty => g.addEventListener(ty, stop, { passive: false }));
  const close = () => { g.remove(); document.body.classList.remove("gd-on"); removeEventListener("hashchange", close); };
  addEventListener("hashchange", close);
  // 结算引导结束（知道了或跳过）后不关遮罩：亮框滑到底部「看答错的词」，说明卡挪到按钮上方；点亮框里的按钮进清单（她 12:06）
  const end = () => { const b = $("#pb-next"); if (t !== "s" || !b) return close();
    const r = b.getBoundingClientRect(), pad = 6, hole = $(".hole", g), tip = $(".tip", g);
    $(".tip2", g).hidden = true; tip.classList.remove("wide"); tip.style.transition = "opacity 140ms"; tip.style.opacity = 0;
    hole.classList.add("pulse"); Object.assign(hole.style, { left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px", borderRadius: (r.height / 2 + pad) + "px" });
    pbGdIn();
    setTimeout(() => { $("h4", tip).textContent = $t("end.k05o9g"); const p = $("p", tip); p.hidden = false; p.textContent = $t("end.k1gcmj"); $(".ft", tip).hidden = true;
      tip.style.top = Math.max(10, r.top - pad - 14 - tip.offsetHeight) + "px"; tip.style.transition = ""; tip.style.opacity = 1; }, 300);
    const tap = document.createElement("button"); tap.className = "gd-tap"; tap.setAttribute("aria-label", b.textContent);
    Object.assign(tap.style, { left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" });
    g.appendChild(tap); tap.onclick = () => { close(); b.click(); }; };
  let first = true; // 第一次出现：遮罩渐暗、亮框从外圈收拢、说明卡上浮淡入，配浮现音；之后步骤切换照旧滑动、不响
  const show = () => { const [sel, h, p, isH] = GD[k], el = $(sel); if (!el) return close(); if (el.closest(".cap-fx.shut")) capFold(el.closest(".cap-card"), true, false); el.scrollIntoView({ block: "center", behavior: "instant" }); $$(".cap-body").forEach(b => b.scrollTop = 0);
    setTimeout(() => { const r = el.getBoundingClientRect(), pad = 6, px = sel.includes("cap-slw") ? 14 : 6, H = innerHeight, hole = $(".hole", g);
      const tgt = { left: r.left - px + "px", top: r.top - pad + "px", width: r.width + px * 2 + "px", height: r.height + pad * 2 + "px" };
      if (first && !reduceMotion()) { const E = 28; Object.assign(hole.style, { transition: "none", left: r.left - px - E + "px", top: r.top - pad - E + "px", width: r.width + (px + E) * 2 + "px", height: r.height + (pad + E) * 2 + "px" }); void hole.offsetWidth; hole.style.transition = ""; }
      Object.assign(hole.style, tgt);
      let pv = typeof p === "function" ? p() : p; const tip = $(".tip", g), tip2 = $(".tip2", g), ft = $(".ft", g), split = Array.isArray(pv);
      tip2.hidden = !split; (split ? tip2 : tip).appendChild(ft); if (split) { $("p", tip2).innerHTML = pv[1]; pv = pv[0]; }
      $("h4", g).textContent = h; if (isH) $("p", tip).innerHTML = pv; else $("p", tip).textContent = pv; $("p", tip).hidden = !pv; tip2.classList.toggle("wide", split); tip.classList.toggle("wide", !!isH);
      $$(".dots i", g).forEach((d, i) => d.classList.toggle("on", i === k)); $(".nx", g).textContent = k === GD.length - 1 ? $t("show.k15pls") : $t("show.k04nmr"); $(".skip", g).style.visibility = k === GD.length - 1 ? "hidden" : ""; $(".pv", g).hidden = k === 0;
      const th = tip.offsetHeight;
      if (split) { tip.style.top = Math.max(10, r.top - pad - 10 - th) + "px"; tip2.style.top = (r.bottom + pad + 10) + "px"; }
      else if (r.bottom + 14 + th < H - 10) tip.style.top = r.bottom + 14 + "px";
      else if (r.top - 14 - th > 10) tip.style.top = r.top - 14 - th + "px";
      else { scrollBy(0, r.top - Math.max(70, H - th - 24 - r.height - pad)); const r2 = el.getBoundingClientRect(); hole.style.top = r2.top - pad + "px"; tip.style.top = Math.max(10, Math.min(r2.bottom + 14, H - th - 10)) + "px"; } // 矮屏：贴底放，可以盖住亮框下沿，不出屏
      if (first) { first = false; requestAnimationFrame(() => { g.classList.remove("gd-pre"); g.classList.add("gd-in"); pbGdIn(); }); } }, 30); };
  $(".nx", g).onclick = () => { if (++k >= GD.length) return end(); show(); };
  $(".skip", g).onclick = end;
  $(".pv", g).onclick = () => { if (k > 0) { k--; show(); } };
  g.addEventListener("click", e => { lvDDClick(e, g, () => { const v = GD[k][2]; if (typeof v !== "function") return; $(".tip p", g).innerHTML = v(); }); }, true);
  show();
}
// 以后每组的清单：右上「上限 C2 ›」胶囊 → 词频上限弹层；关掉弹层后这一组的错词重新筛
function capSheet(onDone) {
  const c = capGet(v3Tests()[0]?.est);
  const L = wgSheet($t("L.k0wewe"), `<div class="card cap-card" style="margin:0;box-shadow:none">${capHTML(c)}</div><p class="muted cap-sh-note">${$t("L.k17r0q")}</p>`, "cap-sheet");
  capBind($(".cap-card", L.el), c, () => {});
  const ob = new MutationObserver(() => { if (!L.el.isConnected) { ob.disconnect(); onDone(); } }); ob.observe(document.body, { childList: true, subtree: true });
}

// ---------- 主页初次引导（创始人 2026-12-18 11:07 定稿，规格 设计规格/主页初次引导/规格.md） ----------
// 新语言问题页做完回主页、摸底还没做完时出一次（每种语言一次，记本机）：6 张介绍卡 → 聚焦「摸底测试」。只做英语
const hiKey = () => lsKey("wg_homeintro", curLang, ownerKey());
// 第一次摸底做完没有（主页横条写「摸底测试」还是「学新词」）：和摸底流程同一个判断（go.pb.done）；还没进过单词go 的旧进度按第一次作答数估
function pbDoneHome() {
  if (curLang !== "en") return true;
  const G = go && go.owner === ownerKey() && go.lang === curLang ? go : readLS(goKey());
  if (!G || !G.v) return false;
  return G.pb ? !!G.pb.done : (G.alog?.length || 0) >= PB_N();
}
const HI_VT = {"q1": `<div class="vti-ill"><div class="q1"><div class="w">reject</div><div class="s">She <b>rejected</b> the offer.</div><div class="os"><div class="o">${$t("HI_VT.k1obf0")}</div><div class="o" data-ok>${$t("HI_VT.k1qrnt")}</div><div class="o">${$t("HI_VT.k18qj6")}</div><div class="o">${$t("HI_VT.k0k76o")}</div></div><div class="ex"><span>${$t("HI_VT.k046iw")}</span><span>${$t("HI_VT.k11xa5")}</span></div></div><div class="finger"></div></div>`, "fam": `<div class="vti-ill"><div class="fam"><svg width="100%" height="100%"><line x1="50%" y1="50%" x2="18%" y2="22%"/><line x1="50%" y1="50%" x2="82%" y2="22%"/><line x1="50%" y1="50%" x2="18%" y2="78%"/><line x1="50%" y1="50%" x2="82%" y2="78%"/></svg><span class="n c" style="left:50%;top:50%">reject</span><span class="n" style="left:18%;top:22%">rejects</span><span class="n" style="left:82%;top:22%">rejected</span><span class="n" style="left:18%;top:78%">rejecting</span><span class="n" style="left:82%;top:78%">rejection</span><span class="cap">${$t("HI_VT.k0tp72")}</span></div></div>`, "hon": `<div class="vti-ill"><div class="hon"><div class="who"><span class="td"><i></i><i></i><i></i></span><div class="think">${$t("HI_VT.k03jen")}</div><div class="vti-char"></div></div><div class="qa"><div class="os"><div class="o">${$t("HI_VT.k1obf0")}</div><div class="o">${$t("HI_VT.k1qrnt")}</div><div class="o">${$t("HI_VT.k18qj6")}<svg class="mk x" viewBox="0 0 100 40" preserveAspectRatio="none"><path d="M14 8 L86 32 M86 8 L14 32"/></svg></div><div class="o">${$t("HI_VT.k0k76o")}</div></div><div class="ex"><span>${$t("HI_VT.k046iw")}</span><span>${$t("HI_VT.k11xa5")}<svg class="mk c" viewBox="0 0 100 40" preserveAspectRatio="none"><path d="M52 4 C84 2 98 14 94 24 C88 38 22 40 8 28 C0 18 16 4 46 5"/></svg></span></div></div></div></div>`};
const HI_PAGES = () => [
  { h: $t("HI_PAGES.k157uz"), p: $t("HI_PAGES.k10amf"), art: `<div class="a1"><div class="num">6,300</div><div class="lb">${$t("HI_PAGES.k191z2")}</div><div class="bar"><div class="rng"></div><div class="mk"></div></div><div class="ax"><span>0</span><span>14,000</span></div></div>` },
  { h: $t("HI_PAGES.k0ivio"), vt: "q1", p: $t("HI_PAGES.k0hhh8"), src: "Nation &amp; Beglar, 2007" },
  { h: $t("HI_PAGES.k0hbxx"), vt: "fam", p: $t("HI_PAGES.k0v2nx"), src: "Nation, 2017" },
  { h: $t("HI_PAGES.k1eork"), vt: "hon", p: $t("HI_PAGES.k1vgzm") },
  { h: $t("HI_PAGES.k0mzv9"), p: $t("HI_PAGES.k1keoz"), art: `<div class="a2"><div class="rows"><div class="rw y">basic<i>✓</i></div><div class="rw n">doubt<i>✕</i></div><div class="rw y">moon<i>✓</i></div></div><div class="box">${$t("HI_PAGES.k1emap")}<b><span>12</span></b></div></div>` },
  { h: $t("HI_PAGES.k0oxkd"), p: $t("HI_PAGES.k1xsvc"), art: `<div class="a3"><div class="top"><em>✓</em><em>✓</em><em>✓</em><small>${$t("HI_PAGES.k1y83y")}</small></div><div class="line">${[1, 2, 4, 7, 15, 30].map((d, i) => `<div class="nd${i === 5 ? " end" : ""}"><i>${i === 5 ? "✓" : ""}</i><span>${d === 30 ? $t("hiPages.d30") : d}</span></div>`).join("")}</div></div>` }];
// 介绍卡插图动画的音效（创始人 2026-12-18 12:02：用方案 A 清脆，每次动画都出声）：动画音，算 #128「只在学习结果出声」的例外。
// 合成函数、参数和各音增益照抄设计师试玩页（主体都在 400Hz 以上）；音量跟 App 设置走，切到后台不出声
const hiOsc = (c, o, type, f, at, dur, peak, att = 0.003, f2) => { const t = c.currentTime + 0.01 + at, v = c.createOscillator(), g = c.createGain(); v.type = type; v.frequency.setValueAtTime(f, t); if (f2) v.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.8); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); v.connect(g); g.connect(o); v.start(t); v.stop(t + dur + 0.02); };
const hiNz = (c, o, ft, f, q, at, dur, peak, f2, att = 0.002) => { const t = c.currentTime + 0.01 + at, len = Math.ceil(c.sampleRate * (dur + 0.02)), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const n = c.createBufferSource(); n.buffer = b; const fl = c.createBiquadFilter(); fl.type = ft; fl.Q.value = q; fl.frequency.setValueAtTime(f, t); if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); n.connect(fl); fl.connect(g); g.connect(o); n.start(t); n.stop(t + dur + 0.02); };
const hiWood = (c, o, f, at, pk) => { hiOsc(c, o, "sine", f, at, 0.05, pk, 0.001); hiOsc(c, o, "sine", f * 1.58, at, 0.03, pk * 0.5, 0.001); hiNz(c, o, "bandpass", f * 1.2, 4, at, 0.012, pk * 0.4); };
const hiBell = (c, o, f, at, dur, pk) => { hiOsc(c, o, "sine", f, at, dur, pk, 0.002); hiOsc(c, o, "sine", f * 2.76, at, dur * 0.45, pk * 0.4, 0.001); hiOsc(c, o, "sine", f * 5.4, at, dur * 0.2, pk * 0.18, 0.001); };
const hiPip = (c, o, f, at, pk, dur = 0.06) => hiOsc(c, o, "sine", f, at, dur, pk, 0.002);
const HI_SX = {
  slide: (c, o) => { hiNz(c, o, "bandpass", 1800, 1.6, 0, 0.32, 0.10, 3200, 0.08); hiWood(c, o, 1568, 0.3, 0.16); },
  tap: (c, o) => { hiNz(c, o, "bandpass", 4200, 1.4, 0, 0.022, 0.4); },
  ok: (c, o) => { [784, 988, 1175, 1568].forEach((f, i) => hiOsc(c, o, "triangle", f, i * 0.08, i === 3 ? 0.32 : 0.09, 0.2, 0.008)); },
  pop: (c, o) => { hiWood(c, o, 1100, 0, 0.22); [1568, 1760, 2093, 2349].forEach((f, i) => hiBell(c, o, f, 0.12 + i * 0.07, 0.35, 0.07)); },
  blip: (c, o, i) => { hiPip(c, o, [1318, 1568, 1864][i] || 1318, 0, 0.1, 0.045); },
  think: (c, o) => { hiOsc(c, o, "sine", 900, 0, 0.12, 0.16, 0.004, 1500); },
  cross: (c, o) => { hiNz(c, o, "bandpass", 2600, 2, 0, 0.14, 0.22, 3400, 0.01); hiNz(c, o, "bandpass", 2600, 2, 0.18, 0.14, 0.22, 3400, 0.01); },
  circle: (c, o) => { hiNz(c, o, "bandpass", 2000, 1.8, 0, 0.5, 0.16, 3800, 0.04); hiPip(c, o, 1568, 0.48, 0.1, 0.12); },
  fly: (c, o) => { hiNz(c, o, "bandpass", 1400, 1.4, 0, 0.36, 0.12, 3000, 0.1); },
  plop: (c, o) => { hiOsc(c, o, "sine", 1400, 0, 0.09, 0.2, 0.002, 760); hiWood(c, o, 1320, 0.02, 0.1); },
  check: (c, o, i) => { hiWood(c, o, [1318, 1568, 1760][i] || 1318, 0, 0.2); },
  node: (c, o, i) => { hiPip(c, o, 1046 + i * 120, 0, 0.09, 0.05); },
  morph: (c, o) => { hiNz(c, o, "bandpass", 2400, 1.2, 0, 0.34, 0.12, 1200, 0.06); hiWood(c, o, 1318, 0.36, 0.14); },
  done: (c, o) => { [1568, 2093, 3136].forEach((f, i) => hiBell(c, o, f, i * 0.09, i === 2 ? 0.9 : 0.4, 0.13)); } };
const HI_EG = { morph: 1.35, slide: 1.23, tap: 2.09, ok: 0.77, pop: 0.86, blip: 1.46, think: 0.78, cross: 2.34, circle: 1.29, fly: 2.88, plop: 0.69, check: 0.97, node: 1.46, done: 0.68 };
function hiSnd(ev, i) {
  try {
    if (document.hidden) return; const vol = (settings.soundVolume ?? 30) / 30, AC = window.AudioContext || window.webkitAudioContext; if (!vol || !AC) return;
    audioCtx ||= new AC();
    const run = () => { if (!sfxLim) { sfxLim = audioCtx.createDynamicsCompressor(); sfxLim.threshold.value = -6; sfxLim.knee.value = 6; sfxLim.ratio.value = 12; sfxLim.attack.value = 0.002; sfxLim.release.value = 0.12; sfxLim.connect(audioCtx.destination); }
      const out = audioCtx.createGain(); out.gain.value = vol * HI_EG[ev]; out.connect(sfxLim); HI_SX[ev](audioCtx, out, i); (window.__hiSnd ||= []).push(ev); };
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
function homeIntroCheck() {
  if (curLang !== "en" || needOnboard() || pbDoneHome() || readLS(hiKey()).done || !$("#go-go")) return;
  writeLS(hiKey(), { done: 1, at: Date.now() });
  setTimeout(() => { if (view.name === "home" && $("#go-go")) homeIntro(); }, 400);
}
function homeIntro() {
  const PG = HI_PAGES(); let tmr = [];
  const clearT = () => { tmr.forEach(t => { clearTimeout(t); clearInterval(t); }); tmr = []; };
  document.body.classList.add("gd-on");
  const m = document.createElement("div"); m.className = "it-mask";
  m.innerHTML = `<div class="it-box"><div class="it-vp"><div class="it-track">${PG.map((pg, i) => `<div class="it-pg"><div class="it-art">${pg.vt ? `<div class="vti vx">${HI_VT[pg.vt]}</div>` : pg.art}</div><div class="it-tx"><div class="st">${i + 1} / ${PG.length}</div><h3>${pg.h}</h3><p>${pg.p}</p>${pg.src ? `<div class="it-src">${$t("hiPages.src", { s: pg.src })}</div>` : ""}</div></div>`).join("")}</div></div><div class="it-ft"><div class="dots">${PG.map(() => "<i></i>").join("")}</div><div class="bt"><button class="skip">${$t("homeIntro.k0gce9")}</button><button class="nx big">${$t("homeIntro.k04nmr")}</button></div></div></div>`;
  document.body.appendChild(m); requestAnimationFrame(() => m.classList.add("on"));
  const tr = $(".it-track", m), vp = $(".it-vp", m), pgs = $$(".it-pg", m); let k = 0;
  const T = (f, ms) => tmr.push(setTimeout(f, ms));
  let first = true, flyOff = null;
  const anim = () => { clearT(); if (flyOff) flyOff(); const el = pgs[k], kind = PG[k].vt || ["a1", "", "", "", "a2", "a3"][k], q = s => $(s, el), qa = s => $$(s, el), S = hiSnd;
    if (reduceMotion()) return;
    // 等翻页滑动结束（380ms）再开始，先强制算一遍样式，过渡才有起点（她 11:52：手机上第一遍只有声没动画）
    const D = first ? 0 : 380; first = false; qa("*").forEach(e => getComputedStyle(e).transform); void el.offsetWidth;
    const T = (f, ms) => tmr.push(setTimeout(f, ms + D));
    if (kind === "q1") { const once = () => { const f = q(".finger"), ok = q("[data-ok]"); if (!f) return; ok.classList.remove("ok"); f.style.transition = "none"; f.style.left = "70%"; f.style.top = "120%";
      T(() => { f.style.transition = ""; f.style.left = "76%"; f.style.top = "40%"; }, 500); T(() => { f.classList.add("tap"); S("tap"); }, 1300); T(() => { f.classList.remove("tap"); ok.classList.add("ok"); S("ok"); }, 1450); T(() => { f.style.top = "120%"; }, 2300); T(once, 4200); }; once(); }
    else if (kind === "fam") { const box = q(".vx .vti-ill"); box.classList.remove("go"); void box.offsetWidth; const once = () => { T(() => { box.classList.add("go"); S("pop"); }, 250); T(() => box.classList.remove("go"), 4200); T(once, 4800); }; once(); } // 看过再滑回来也重播
    else if (kind === "hon") { const once = () => { const th = q(".think"), dots = qa(".td i"), x = q(".x path"), c = q(".c path");
      [x, c].forEach(p => { p.style.transition = "none"; p.style.strokeDashoffset = 260; }); th.style.opacity = 0; th.style.transform = "scale(.6)"; dots.forEach(d => { d.style.opacity = 0; });
      dots.forEach((d, j) => T(() => { d.style.opacity = 1; S("blip", j); }, 400 + j * 220)); T(() => { th.style.opacity = 1; th.style.transform = "none"; S("think"); }, 1100);
      T(() => { x.style.transition = ""; c.style.transition = ""; x.style.strokeDashoffset = 0; S("cross"); }, 2000); T(() => { c.style.strokeDashoffset = 0; S("circle"); }, 2800); T(once, 6000); }; once(); }
    else if (kind === "a1") { const seq = [[18, 40, 36, 5100], [33, 14, 40, 5650], [30, 22, 41, 6300]]; let i = 0; // 从 6300 起步，依次 5100 → 5650 → 6300（她 11:50：去掉重复的 6300 格）
      q(".rng").style.left = "30%"; q(".rng").style.width = "22%"; q(".mk").style.left = "41%"; q(".num").textContent = (6300).toLocaleString();
      T(() => tmr.push(setInterval(() => { const [l, w, mk, n] = seq[i++ % seq.length]; S("slide"); q(".rng").style.left = l + "%"; q(".rng").style.width = w + "%"; q(".mk").style.left = mk + "%"; q(".num").textContent = n.toLocaleString(); }, 1500)), 0); }
    else if (kind === "a2") { const rw = q(".rw.n"), bx = q(".box b span");
      const cyc = () => { tmr.push(setTimeout(() => S("fly"), 960)); tmr.push(setTimeout(() => S("plop"), 1790)); };
      rw.style.animation = "none"; bx.style.animation = "none";
      T(() => { rw.style.animation = ""; bx.style.animation = ""; rw.addEventListener("animationiteration", cyc); flyOff = () => { rw.removeEventListener("animationiteration", cyc); flyOff = null; }; cyc(); }, 0);
      let n = 12; tmr.push(setInterval(() => { if (bx) bx.textContent = n = n >= 15 ? 12 : n + 1; }, 3200)); }
    else if (kind === "a3") { let t = 0; const run = () => { qa(".top em").forEach((e, i) => { if (t === i + 1) S("check", i); e.classList.toggle("on", t > i); }); qa(".nd").forEach((e, i) => { if (t === 4 + i) S(i === 5 ? "done" : "node", i); e.classList.toggle("on", t > 3 + i); }); t = t >= 11 ? 0 : t + 1; };
      T(() => { run(); tmr.push(setInterval(run, 450)); }, 0); } };
  const show = () => { tr.style.transform = `translateX(${-k * 100}%)`; $$(".dots i", m).forEach((d, i) => d.classList.toggle("on", i === k)); $(".nx", m).textContent = k === PG.length - 1 ? $t("show.k09jqa") : $t("show.k04nmr"); anim(); };
  const close = () => { clearT(); if (flyOff) flyOff(); removeEventListener("hashchange", bail); if (view.name === "home" && $("#go-go")) homeFocusGo(m); else { m.remove(); document.body.classList.remove("gd-on"); } }; // 卡片直接变形成聚焦气泡（她 11:58）
  const bail = () => { clearT(); if (flyOff) flyOff(); m.remove(); document.body.classList.remove("gd-on"); removeEventListener("hashchange", bail); };
  addEventListener("hashchange", bail);
  $(".nx", m).onclick = () => { if (k < PG.length - 1) { k++; show(); } else close(); };
  $(".skip", m).onclick = close;
  let x0 = null, dx = 0, w = 1; // 跟手横滑：超过 20% 宽度翻页，首末页阻尼 1/3
  vp.addEventListener("touchstart", e => { x0 = e.touches[0].clientX; dx = 0; w = vp.offsetWidth; tr.style.transition = "none"; }, { passive: true });
  vp.addEventListener("touchmove", e => { if (x0 == null) return; dx = e.touches[0].clientX - x0; if ((k === 0 && dx > 0) || (k === PG.length - 1 && dx < 0)) dx /= 3; tr.style.transform = `translateX(calc(${-k * 100}% + ${dx}px))`; }, { passive: true });
  vp.addEventListener("touchend", () => { tr.style.transition = ""; if (dx < -w * 0.2 && k < PG.length - 1) k++; else if (dx > w * 0.2 && k > 0) k--; x0 = null; show(); });
  show();
}
// 聚焦「摸底测试」：挖洞 + 下方气泡；点洞里的按钮或「开始摸底」进摸底，「以后再说」留在主页
function homeFocusGo(m) {
  const b = $("#go-go"); b.scrollIntoView({ block: "center", behavior: "instant" });
  const r = b.getBoundingClientRect(), pad = 6, EASE = "cubic-bezier(.2,.8,.2,1)", DUR = 420, g = document.createElement("div"); g.className = "gf";
  g.innerHTML = `<div class="hole"></div><div class="tap"></div><div class="tip"><h4>${$t("homeFocusGo.k1sde9")}</h4><p>${$t("homeFocusGo.k1m498")}</p><div class="ft"><button class="skip">${$t("homeFocusGo.k0cots")}</button><button class="nx big">${$t("homeFocusGo.k1qjr5")}</button></div></div>`;
  document.body.appendChild(g); document.body.classList.add("gd-on");
  const h = $(".hole", g), tp = $(".tap", g), tip = $(".tip", g), to = { left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" };
  Object.assign(tp.style, to); tip.style.top = r.bottom + pad + 14 + "px";
  const box = m && $(".it-box", m);
  if (box && !reduceMotion()) { // 洞从卡片的框收拢到按钮；一块和卡片同色同圆角的底板真实地改位置和大小变成气泡；卡片的字 120ms 淡出（她 11:58，规格第 7 节）
    const br = box.getBoundingClientRect(), tr = tip.getBoundingClientRect(), cs = getComputedStyle(tip), bs = getComputedStyle(box);
    h.style.transition = "none"; Object.assign(h.style, { left: br.left + "px", top: br.top + "px", width: br.width + "px", height: br.height + "px", borderRadius: bs.borderRadius });
    h.classList.add("still"); tip.style.transition = "none"; tip.style.opacity = 0;
    const gh = document.createElement("div"); gh.className = "gf-ghost";
    Object.assign(gh.style, { left: br.left + "px", top: br.top + "px", width: br.width + "px", height: br.height + "px", background: bs.backgroundColor, borderRadius: bs.borderRadius, boxShadow: bs.boxShadow });
    g.insertBefore(gh, tip);
    m.style.transition = "opacity 120ms"; m.style.opacity = 0; setTimeout(() => m.remove(), 130);
    void gh.offsetWidth;
    requestAnimationFrame(() => {
      h.style.transition = `all ${DUR}ms ${EASE}`; Object.assign(h.style, to, { borderRadius: "22px" });
      gh.style.transition = `left ${DUR}ms ${EASE}, top ${DUR}ms ${EASE}, width ${DUR}ms ${EASE}, height ${DUR}ms ${EASE}, border-radius ${DUR}ms ${EASE}, background-color ${DUR}ms`;
      Object.assign(gh.style, { left: tr.left + "px", top: tr.top + "px", width: tr.width + "px", height: tr.height + "px", borderRadius: cs.borderRadius, background: cs.backgroundColor });
      hiSnd("morph"); });
    setTimeout(() => { tip.style.transition = "opacity 160ms"; tip.style.opacity = 1; h.classList.remove("still"); }, DUR - 100);
    setTimeout(() => gh.remove(), DUR + 80);
  } else { m?.remove(); Object.assign(h.style, to); }
  const stop = e => { if (!e.target.closest(".tip button, .tap")) { e.preventDefault(); e.stopPropagation(); } };
  ["pointerdown", "touchmove", "wheel"].forEach(t => g.addEventListener(t, stop, { passive: false }));
  const end = start => { g.remove(); document.body.classList.remove("gd-on"); removeEventListener("hashchange", bail); if (start) location.hash = "#/go"; };
  const bail = () => end(false); addEventListener("hashchange", bail);
  $(".tap", g).onclick = () => end(true); $(".nx", g).onclick = () => end(true); $(".skip", g).onclick = () => end(false);
}
// 保险栓左滑移出（一组做完的错词、学习中清单共用）：rows() 返回要绑定的行（行上有 .go-sw，右边 .go-x > .go-xb），drop(r) 移出那一行；
// MS = 行里释义的选择器（拉开方框时给它让出右边）；返回 disarm（收回所有已展开的方框）
function swipeRows(rows, drop, MS = ".rl-s") {
  const disarm = () => rows().map(r => $(".go-x.armed", r)).filter(Boolean).forEach(x => { x.classList.remove("armed"); x.closest(".go-sw")?.classList.remove("armed"); x.setAttribute("aria-label", $t("disarm.k0xc1d")); });
  // 保险栓左滑（创始人 2026-12-18 定稿，设计稿 刷题小改-2026-12-17/左滑渐变试玩/规格.md）：
  // 没出方框时左拉：整行不动，圆圈 × 跟手指拉开成浅红方框（手指 40px 拉满，满了轻震，再拉只多撑一点）；松手过六成停在方框，否则折回。右拉按同样进度折回。
  // 已是方框的下一次左滑：整行跟手，过行宽 20% 或轻甩就移出，不到弹回。点圆圈 → 方框，点方框 → 移出（在 pointerup 判断）
  const arm = r => { disarm(); const x = $(".go-x", r); x.classList.add("armed"); r.classList.add("armed"); x.setAttribute("aria-label", $t("onclick.k10i5i")); };
  const PD = 40, lerp = (a, b, t) => a + (b - a) * t, rubber = u => 6 * (1 - Math.exp(-u / 40));
  const rgba = (a, b, t) => `rgba(${[0, 1, 2].map(k => Math.round(lerp(a[k], b[k], t))).join(",")},${lerp(a[3], b[3], t).toFixed(3)})`;
  const morph = (r, t, ex = 0) => { const b = $(".go-xb", r), sv = $("svg", b), m = $(MS, r); if (t == null) { b.removeAttribute("style"); sv?.removeAttribute("style"); if (m) m.style.paddingRight = ""; return; }
    const dk = document.documentElement.dataset.theme === "dark", g = dk ? [111, 130, 174, 1] : [154, 166, 191, 1], red = dk ? [255, 122, 126, 1] : [229, 72, 77, 1];
    const w = lerp(26, 44, t) + ex, h = lerp(26, 44, t);
    Object.assign(b.style, { transition: "none", width: w + "px", height: h + "px", top: "50%", marginTop: -h / 2 + "px", right: lerp(8, 2, t) + "px", borderRadius: lerp(13, 10, t) + "px",
      borderColor: rgba(g, dk ? red : [229, 72, 77, 0.45], t), background: rgba([...red.slice(0, 3), 0], [...red.slice(0, 3), dk ? 0.12 : 0.08], t), color: rgba(g, red, t) });
    if (sv) Object.assign(sv.style, { transition: "none", width: lerp(13, 15, t) + "px", height: lerp(13, 15, t) + "px", marginRight: ex + "px" });
    if (m) m.style.paddingRight = lerp(0, 20, t) + ex + "px"; };
  const settle = (r, on) => { if (on) arm(r); else { const x = $(".go-x", r); x.classList.remove("armed"); r.classList.remove("armed"); x.setAttribute("aria-label", $t("disarm.k0xc1d")); }
    const b = $(".go-xb", r); b.style.transition = ""; const sv = $("svg", b); if (sv) sv.style.transition = ""; requestAnimationFrame(() => morph(r, null)); };
  const others = r => rows().filter(o => o.classList.contains("armed")).forEach(o => { if (o !== r) settle(o, false); });
  for (const r of rows()) { if (r._sw) continue; r._sw = 1; let x0 = null, y0 = 0, dir = null, dx = 0, was = false, buzz = false, onX = false, lx = 0, lt = 0, vx = 0;
    r.addEventListener("pointerdown", e => { x0 = e.clientX; y0 = e.clientY; dir = null; dx = 0; was = r.classList.contains("armed"); buzz = was; onX = !!e.target.closest(".go-x"); lx = e.clientX; lt = e.timeStamp; vx = 0; delete r.dataset.swiped; });
    r.addEventListener("pointermove", e => { if (x0 === null) return; const mx = e.clientX - x0, my = e.clientY - y0;
      if (!dir) { if (Math.hypot(mx, my) < 8) return; dir = Math.abs(mx) > Math.abs(my) ? "h" : "v"; if (dir === "h") { others(r); r.classList.add("drag"); try { r.setPointerCapture(e.pointerId); } catch {} } }
      if (dir !== "h") return; dx = mx;
      if (was && dx < 0) { r.style.transform = `translateX(${dx}px)`; vx = .6 * ((e.clientX - lx) / Math.max(1, e.timeStamp - lt)) + .4 * vx; lx = e.clientX; lt = e.timeStamp; return; } // 保险栓已解开：整行跟手
      r.style.transform = "";
      const u = (was ? PD : 0) - dx; // 已展开的从「满」开始算
      if (u <= 0) morph(r, 0); else if (u < PD) { morph(r, u / PD); buzz = false; } else { if (!buzz) { buzz = true; try { navigator.vibrate?.(8); } catch {} } morph(r, 1, rubber(u - PD)); } });
    const end = e => { if (x0 === null) return; x0 = null;
      if (!dir) { if (e.type === "pointerup" && onX) { r.dataset.swiped = "1"; setTimeout(() => delete r.dataset.swiped, 50); if (r.classList.contains("armed")) { sfx("click"); drop(r); } else { others(r); settle(r, true); } } return; }
      r.dataset.swiped = "1"; setTimeout(() => delete r.dataset.swiped, 50); r.classList.remove("drag"); if (dir !== "h") return;
      if (was && dx < 0) { const v = e.timeStamp - lt > 100 ? 0 : vx; if (v < -0.3) { sfx("click"); drop(r); } else r.style.transform = ""; return; } // 只看松手速度，慢拖一半松手弹回
      settle(r, (was ? PD : 0) - dx >= PD * 0.6); };
    r.addEventListener("pointerup", end); r.addEventListener("pointercancel", end); }
  return disarm;
}
// 一组做完：列出这一组错了的词（含复习又错的），逐个看单词卡，再进下一组
// 清单里的释义：英语用浓缩释义（#143，去掉 ** 加粗），没有时用最常用释义
const listMean = w => { const t = curLang === "en" && enBrief?.[w]; return t ? t.replace(/\*\*/g, "") : shortMean(entry(w)); };
function goSummary() {
  const G = go, g = G.grp; document.body.classList.add("studying");
  const bad0 = [...new Set(g.res.filter(r => r[1] !== 0).map(r => r[0]))].filter(w => entry(w));
  const ovW = G.ovW || {}, bad = bad0.filter(w => !ovW[w]), ov = bad0.filter(w => ovW[w]); // 超出词频上限、没有加进学习中的词放最后（第一次摸底规格第 6 节）
  const capC = curLang === "en" ? capGet(v3Tests()[0]?.est) : null;
  const ok = g.res.filter(r => r[1] === 0).length;
  const est = (goRecent("adv", bankNow()) || goRecent("basic", bankNow()));
  const b = bookById(conf().book);
  const rm = G.phase === "edge" && est?.go && G.evalN && b && curLang !== "ja" && G.shownEval !== G.evalN; // 刚重新估过：提示按结果去除当前词书里大概率认识的词
  if (rm) { G.shownEval = G.evalN; goSave(); }
  wantSentences(bad); topUp();
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => { if (view.name === "go" && $(".go-list")) $$(".go-list .rl-row").forEach(r => { $(".rl-s", r).textContent = listMean(r.dataset.k); }); });
  V().innerHTML = `<div class="done-num go-score"><div class="go-frac"><b class="go-ok">${ok}</b><span class="go-sl">/</span><span class="go-all">${g.res.length}</span></div><span class="muted">${$t("goSummary.k10iej", { no: g.no })}</span></div>\n    ${rm ? `<div class="card go-rm"><div>${$t("goSummary.k1v3k5", { p: est.est.toLocaleString() })}</div><button id="go-rm" class="secondary" style="width:100%;margin-top:10px">${$t("goSummary.k0jfkn")}</button></div>` : ""}\n    <div class="gh-row"><div class="go-bad-h muted">${bad.length ? $t("goSummary.k1ote3", { length: bad.length }) : ""}</div>${capC ? `<button class="cap-chip ${capC.on ? "" : "off"}" id="cap-chip">${capC.on ? $t("goSummary.cap", { t: CAPS[capC.i][0] }) : $t("goSummary.k0jsto")}<svg class="ch" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>` : ""}</div>
    ${bad.length ? `<div class="card rl-card go-list">${bad.map((w, i) => `<div class="rl-row go-sw" role="button" tabindex="0" data-k="${esc(w)}"><span class="go-i">${i + 1}</span><span class="rl-w"><b>${headHTML(w)}</b>${famTag(w)}</span><span class="rl-s muted">${esc(listMean(w))}</span><button class="go-x" aria-label="${$t("goSummary.k0xc1d")}"><span class="go-xb">${ICON.goX}</span></button></div>`).join("")}</div>` : ov.length ? "" : `<div class="card center">${$t("goSummary.k05iof")}</div>`}
    ${ov.length ? `<div class="ov-line" id="ov-line">${$t("goSummary.ov", { n: ov.length })} ${IC_DN}</div><div class="card rl-card go-list ov-list" id="ov-list" hidden>${ov.map(w => `<div class="rl-row" data-w="${esc(w)}"><span class="go-i">·</span><span class="rl-w"><b>${headHTML(w)}</b>${famTag(w)}</span><span class="rl-s muted">${esc(listMean(w))}</span><button class="ov-add" aria-label="${$t("goSummary.k1s2t8")}">${IC_PLUS}</button></div>`).join("")}</div>` : ""}\n    <div class="nav-space"></div>
    <div class="study-nav rl-nav"><button id="go-next" class="big">${goStop() ? $t("goSummary.k04nmr") : $t("goSummary.k0vcbb")}</button></div>`;
  doneBurst($(".done-num"), ok); // 只数绿色的答对数
  // 错词右边 ×：点一下变成方框 ×，再点一下移出学习中、不看它的卡；往左滑也直接移出（创始人 2026-12-17）
  const drop = r => { const w = r.dataset.k; remove(vocabCardsOf(w).map(c => c.id)); goUncount(w); const k = bad.indexOf(w); if (k >= 0) bad.splice(k, 1);
    // 先 260ms 匀速滑出，再 240ms 收起高度（试玩页定稿，创始人 2026-12-18）
    r.style.transition = "transform 260ms linear"; r.style.transform = "translateX(-100%)";
    setTimeout(() => { r.style.transition = ""; r.style.height = r.offsetHeight + "px"; r.classList.add("gone"); requestAnimationFrame(() => { r.style.height = "0px"; }); }, 260);
    setTimeout(() => { r.remove(); $$(".go-list .go-i").forEach((x, i) => { x.textContent = i + 1; }); if (!bad.length) $(".go-list")?.remove(); }, 520);
    const h = $(".go-bad-h"); if (h) h.textContent = $t("goSummary.k1ote3", { length: bad.length }); }; // 「加入学习中 N 个」跟着移出变少（创始人 2026-12-17）
  const disarm = swipeRows(() => $$(".go-list .go-sw"), drop);
  V().onclick = ev => { if (ev.target.closest(".go-x")) { ev.stopPropagation(); return; } // × 的点按在 pointerup 里处理（规格第 6 条）
    disarm(); const r = ev.target.closest(".rl-row"); if (r && !r.dataset.swiped) openWordSheet(r); };
  const nextGrp = () => { V().onclick = null; goNewGroup(); goSave(); document.body.classList.add("studying"); goShowItem(); };
  // 只留「继续」（创始人 2026-12-17）：有错词先逐张看单词卡（右上角可跳过），再进下一组；要结束点左上角返回 → 错题清单
  // 「继续」直接进下一组，不再看错词卡；今天的新词数够了是「下一步」→ 精准学习（创始人 2026-12-18）
  $("#go-next").onclick = () => { sfx("click"); V().onclick = null;
    if (goStop()) { G.grp = null; G.endW = {}; goSave(); sess = null; location.hash = "#/learn/vb"; } else nextGrp(); };
  goBackToEnd();
  // 超出上限的词：展开列表，＋ 单独加入；上限弹层关掉后这一组的错词重新筛（上限以内的加进学习中，超出的而且是这一组刚加的移出）
  const addW = w => { addToVocabBook(w, true, true); G.endW ||= {}; G.endW[w] = 1; const D = goDayOf(G); if (!D.ws.includes(w)) D.ws.push(w); if (G.ovW) delete G.ovW[w]; };
  $("#ov-line")?.addEventListener("click", ev => { ev.stopPropagation(); const l = $("#ov-list"); l.hidden = !l.hidden; $("#ov-line").classList.toggle("open", !l.hidden); });
  $("#ov-list")?.addEventListener("click", ev => { ev.stopPropagation(); const b = ev.target.closest(".ov-add"); if (!b) return; const w = b.closest(".rl-row").dataset.w; addW(w); (G.ovAdd ||= {})[w] = 1; goSave(); toast($t("goSummary.ovAdded", { w })); goSummary(); }, true);
  $("#cap-chip")?.addEventListener("click", ev => { ev.stopPropagation(); capSheet(() => { if (view.name !== "go" || go !== G) return;
    const mx = capMaxOf(capGet(v3Tests()[0]?.est));
    for (const w of bad0) { const inC = capIn(w, mx);
      if (inC && G.ovW?.[w] && !vocabCardOf(w)) addW(w);
      else if (!inC && !G.ovW?.[w] && !G.ovAdd?.[w] && G.endW?.[w] === 1) { remove(vocabCardsOf(w).map(c => c.id)); goUncount(w); delete G.endW[w]; (G.ovW ||= {})[w] = 1; } }
    goSave(); goSummary(); }); });
  $("#go-rm")?.addEventListener("click", () => { location.hash = `#/book/${encodeURIComponent(b.id)}/remove`; });
}
// 结束：列出这次刷过的所有错题（创始人 2026-12-17）。做错时已经加进单词本，默认全部留着；点 × 把不要的从单词本去除（↺ 再加回）
function goEndList() {
  const G = go; const ws = Object.keys(G.endW || {}).filter(w => entry(w));
  if (!ws.length) { G.endW = {}; goSave(); goBack("#/"); return; }
  document.body.classList.add("studying"); window.scrollTo(0, 0); setTop("#/");
  const on = w => !!vocabCardOf(w);
  if (curLang === "en" && !enBrief) loadEnBrief().then(() => { if (view.name === "go" && $("#go-done")) draw(); });
  const draw = () => {
    const left = ws.filter(on);
    V().innerHTML = `<div class="meta-row"><span class="tag">${$t("draw.k1f421")}</span><span class="muted">${left.length}</span></div>\n      <div class="card rl-card">${ws.map(w => `<div class="rl-row go-end-row${on(w) ? "" : " off"}" data-k="${esc(w)}"><span class="rl-w"><b>${headHTML(w)}</b></span><span class="rl-s muted">${esc(listMean(w))}</span><button class="icon-btn go-del" data-w="${esc(w)}" aria-label="${on(w) ? $t("draw.k1riq6") : $t("draw.k13bnw")}">${on(w) ? "×" : "↺"}</button></div>`).join("")}</div>\n      <div class="go-acts rl-nav"><button id="go-done" class="big">${$t("draw.k08cfj")}</button></div>`;
    V().onclick = ev => { const d = ev.target.closest(".go-del"); if (!d) return; ev.stopPropagation(); const w = d.dataset.w; sfx("click");
      if (on(w)) { remove(vocabCardsOf(w).map(c => c.id)); goUncount(w); } else { addToVocabBook(w, true, true); if (G.endW[w] === 1) { const D = goDayOf(G); if (!D.ws.includes(w)) D.ws.push(w); } } goSave(); draw(); };
    $("#go-done").onclick = () => { sfx("click"); const n = ws.filter(on).length; G.endW = {}; goSave(); V().onclick = null; toast($t("onclick.k19f7g", { n })); goBack("#/"); };
  };
  draw();
}
// 错词逐个看单词卡（同学习段的卡片）
// 主页学习中卡「学习」：逐张看学习中的单词卡（左右翻），看完回主页；不做题、不改学习进度
async function vbCardsView(g) {
  setTop("#/"); setTab("home");
  if (!(await needDict(g))) return;
  const ws = vbLearnWords();
  if (!ws.length) { V().innerHTML = `<div class="card empty top-gap">${$t("vbCardsView.k1vbh2")}</div>`; return; }
  document.body.classList.add("studying");
  goCards(ws, 0, () => goBack("#/"), true);
}
// 一组做完页、错词卡上的左上角返回：结束这次单词go，列出错题清单
function goBackToEnd() { const b = $("#back"); if (b) b.onclick = () => { sfx("click"); goEndList(); }; }
function goCards(ws, i, then, plain) {
  const w = ws[i], n = ws.length, last = i === n - 1;
  urgentSentences(w); topUp(); genNotes(ws.slice(i, i + 4));
  V().innerHTML = `<div class="meta-row"><span class="tag">${plain ? $t("goCards.k1emap") : $t("goCards.k0lu2y")}</span><span class="muted">${i + 1} / ${n}</span>${plain ? "" : `<button id="go-skip" class="ghost small go-skip">${$t("goCards.k0gce9")}</button>`}</div>\n    <div class="progress"><div style="width:${((i + 1) / n * 100).toFixed(1)}%"></div></div>\n    <div class="card word-card study-card">${wordCardHTML(w)}</div>\n    <div class="nav-space"></div>\n    <div class="study-nav"><div class="nav-row"><button id="st-prev" class="nav-fab" aria-label="${$t("showStudy.k13k7k")}" ${i ? "" : "disabled"}>${ICON.prev}</button><button id="st-next" class="nav-fab${last ? " wide" : ""}" aria-label="${last ? $t("goCards.k0jz65") : $t("showStudy.k0keuq")}">${last ? $t("goCards.k0jz65") : ICON.next}</button></div></div>`;
  { const sw = $(".study-card .say-w"); sw.onclick = () => say(w, false, sw); }
  $("#st-prev").onclick = () => { if (i) { slideIn = "prev"; goCards(ws, i - 1, then, plain); } };
  $("#go-skip")?.addEventListener("click", () => { sfx("click"); then(); }); // 跳过剩下的单词卡，直接下一组
  if (!plain) goBackToEnd();
  $("#st-next").onclick = () => { sfx("click"); if (last) then(); else { slideIn = "next"; goCards(ws, i + 1, then, plain); } };
  if (slideIn) { $(".study-card").classList.add("in-" + slideIn); slideIn = ""; }
  // 左滑下一张、右滑上一张（和学习段卡片一致，创始人 2026-12-11 定、12-18 报这里没有）：卡片跟手，拖过卡宽 25%（至少 60px）就飞出，否则弹回
  { const c = $(".study-card"); let t0 = null;
    c.addEventListener("touchstart", ev => { const t = ev.touches[0]; t0 = ev.touches.length === 1 && !ev.target.closest("input, textarea, select") ? { x: t.clientX, y: t.clientY, h: false, dx: 0 } : null; }, { passive: true });
    c.addEventListener("touchmove", ev => {
      if (!t0) return; const t = ev.touches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y;
      if (!t0.h && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5) t0.h = true;
      if (!t0.h) return; const x = dx > 0 && !i ? dx / 4 : dx; t0.dx = x; c.style.transition = "none"; c.style.transform = `translateX(${x}px) rotate(${x * 0.03}deg)`;
    }, { passive: true });
    c.addEventListener("touchend", () => {
      if (!t0) return; const { h, dx } = t0; t0 = null; if (!h) return;
      const far = Math.abs(dx) >= Math.max(60, c.offsetWidth * 0.25);
      if (far && dx < 0) { flyCard(c, 1, dx); c.style.visibility = "hidden"; if (last) then(); else { slideIn = "next"; goCards(ws, i + 1, then, plain); } }
      else if (far && dx > 0 && i) { flyCard(c, -1, dx); c.style.visibility = "hidden"; slideIn = "prev"; goCards(ws, i - 1, then, plain); }
      else { c.style.transition = "transform 320ms cubic-bezier(.3,1.5,.5,1)"; c.style.transform = ""; }
    }, { passive: true }); }
  bindVbBtn(w);
  renderSentList(w, null, () => view.name === "go" || view.name === "vbcards", true);
  refreshNotes();
  if (settings.autoSay) say(w, true);
  window.scrollTo(0, 0);
}
function finishSession() {
  const s = sess; const review = s.kind === "review" || s.kind === "vb"; const v = roundVerdict(s); const c = conf();
  // 自适应：没到停止线、也没到每日上限，直接进入下一轮（从学习段开始）
  if (!review && c.mode !== "fixed" && !v.stop && v.capLeft > 0 && v.n > 0) {
    const ns = newSess(s.book);
    if (ns.newWords.length) { sfx("navigate"); sess = ns; saveSess(ns.book, ns); toast($t("finishSession.k1etdy", { length: ns.newWords.length })); showCard(); return; }
  }
  sfx("done");
  sess = null; saveSess(s.book, null); document.body.classList.remove("studying");
  topUp();
  const words = s.kind === "vb" ? [...new Set([...(s.doneW || []), ...s.words])] : s.words; const first = s.first; const res = s.kind === "vb" ? { ...s.allRes, ...s.res } : s.res; // 精准学习：所有组一起算
  const objN = words.filter(w => first[w]?.obj).length, objOk = words.filter(w => first[w]?.obj && first[w].g === 3).length;
  const selfN = words.filter(w => first[w] && !first[w].obj).length;
  const cnt = v => words.filter(w => res[w] === v).length;
  const selfCnt = g => words.filter(w => first[w] && !first[w].obj && first[w].g === g).length;
  const more = s.kind === "vb" ? vbLearnWords().length > 0 || dueWords().length > 0 : review ? dueWords().length > 0 : v.capLeft > 0 || dueWords().length > 0;
  const head = review ? $t("head.k1loiz", { length: words.length }) : v.capLeft <= 0 ? $t("head.k0nfb8") : v.stop ? $t("head.k1ntvh") : $t("head.k164zg", { length: words.length });
  V().innerHTML = `<div class="done-big">${mascot()}</div><div class="done-num"><b id="dn-n">${words.length}</b><span class="muted">${review ? $t("finishSession.k0jv7q") : $t("finishSession.k00a98")}</span></div><div class="card"><h3 class="center">${head}</h3>\n      ${v.n ? `<div class="kv"><span>${$t("finishSession.k0oqk5")}</span><b>${Math.round(v.ratio * 100)}%</b></div>` : ""}\n      <div class="kv"><span>${$t("finishSession.k0dra8")}</span><b>${objN ? `${objOk} / ${objN}` : "—"}</b></div>\n      <div class="kv"><span>${$t("finishSession.k0fm79")}</span><b>${selfN ? `${selfCnt(3)} / ${selfCnt(2)} / ${selfCnt(1)}` : "—"}</b></div>\n      <div class="kv"><span>${$t("finishSession.k0nkvb")}</span><b>${cnt("ok")}</b></div>\n      <div class="kv"><span>${$t("finishSession.k0y3xx")}</span><b>${cnt("weak")}</b></div>\n      <div class="kv"><span>${$t("finishSession.k128s6")}</span><b>${cnt("skip")}</b></div>\n      <div class="kv"><span>${$t("finishSession.k0bqwr")}</span><b>${cnt("known")}</b></div></div>\n    <div class="row">${more ? `<button id="more" class="secondary">${review ? $t("finishSession.k1v40o") : $t("finishSession.k1wr00")}</button>` : ""}<button id="home">${$t("finishSession.k17zyr")}</button></div>`;
  $("#more")?.addEventListener("click", () => { const ns = newSess(s.book); if (!ns.q.length) return toast(review ? $t("finishSession.k1ewpn") : $t("finishSession.k1m8lx")); sess = ns; saveSess(ns.book, ns); route(); });
  $("#home").onclick = () => goBack("#/");
  doneBurst($(".done-num"), words.length);
}
// 一轮完成（#128 ⑦）：数字从 0 数到 N（700ms，ease-out cubic），数字放大弹出，8 个小星点从数字中心散开。减少动态效果时直接显示
function doneBurst(box, N) {
  if (!box || reduceMotion()) return;
  const n = $("b", box), t0 = performance.now();
  const tick = t => { if (!n.isConnected) return; const q = Math.min(1, (t - t0) / 700); n.textContent = Math.round(N * (1 - Math.pow(1 - q, 3))); if (q < 1) requestAnimationFrame(tick); };
  n.textContent = 0; requestAnimationFrame(tick);
  n.animate?.([{ transform: "scale(.6)", opacity: 0 }, { transform: "scale(1.08)", opacity: 1, offset: 0.6 }, { transform: "scale(1)", opacity: 1 }], { duration: 520, easing: "ease-out" });
  const r = n.getBoundingClientRect(), br = box.getBoundingClientRect(), cx = r.left - br.left + r.width / 2, cy = r.top - br.top + r.height / 2;
  ["#FFC531", "#1E90FF", "#1FA971", "#FFC531", "#7CBCFF", "#FF8A6B", "#1E90FF", "#FFC531"].forEach((c, i) => {
    const sp = document.createElement("i"); sp.className = "spark"; sp.style.cssText = `background:${c};left:${cx}px;top:${cy}px`; box.append(sp);
    const a = i / 8 * Math.PI * 2, d = 60 + Math.random() * 20;
    const an = sp.animate?.([{ transform: "translate(-50%,-50%) scale(.4)", opacity: 1 }, { transform: `translate(${Math.cos(a) * d - 4}px,${Math.sin(a) * d - 4}px) scale(1)`, opacity: 0 }], { duration: 700, delay: 200, easing: "cubic-bezier(.2,.8,.3,1)", fill: "forwards" });
    if (an) an.onfinish = () => sp.remove(); else sp.remove();
  });
}

// ---------- 学习计划（首页当前词库的「⋯」）：每轮新词数、学习强度、每日新词上限 ----------
const ROUND_OPTS = [5, 7, 10, 20, 30]; // #153：「每轮」同时管开始学习每波词数和学词库每轮新词数
async function planView(g) {
  setTop("#/", $t("planView.k0krld")); setTab("home");
  if (!(await needDict(g))) return;
  const c = conf(); const custom = !ROUND_OPTS.includes(c.round);
  const adaptive = c.mode !== "fixed";
  const b = bookById(c.book);
  V().innerHTML = `<div class="card plan-book"><div class="book-head"><div class="grow"><div class="muted">${$t("planView.k1cj30")}</div><h3 class="book-name">${b ? esc(b.name) : $t("planView.k0yt5v")}</h3></div><a class="ghost small btn" id="pl-book" href="#/lex">${$t("planView.k08fha")}</a></div>\n      ${b && curLang !== "ja" && hasTest() ? `<button id="pl-remove" class="ghost" style="width:100%;margin-top:10px">${$t("planView.k0yb97")}</button>` : ""}\n      ${curLang === "en" ? `<button id="pl-rec" class="ghost" style="width:100%;margin-top:10px">${famRec() ? $t("planView.k0wa64") : $t("planView.k1w6oj")}</button>` : ""}${b?.custom ? `<button id="pl-del" class="ghost small danger-t">${$t("planView.k0ohpl")}</button>` : ""}</div>\n    <div class="card plan">\n      <label>${$t("planView.k0koio")}</label>\n      <div class="seg" id="pl-round">${ROUND_OPTS.map(n => `<button data-v="${n}" class="${!custom && c.round === n ? "on" : ""}">${n}</button>`).join("")}<button data-v="custom" class="${custom ? "on" : ""}">${$t("planView.k0ougz")}</button></div>\n      <input id="pl-round-n" type="number" min="5" max="50" step="1" value="${c.round < 0 ? "" : c.round}" ${custom ? "" : "hidden"}>\n      <label>${$t("planView.k0ud91")}</label>\n      <div class="seg" id="pl-mode"><button data-v="fixed" class="${!adaptive ? "on" : ""}">${$t("planView.k0b0yi")}</button><button data-v="adaptive" class="${adaptive ? "on" : ""}">${$t("planView.k07w26")}</button></div>\n      <div class="seg" id="pl-level" ${adaptive ? "" : "hidden"}>${["low", "mid", "high"].map(k => `<button data-v="${k}" class="${c.mode === k ? "on" : ""}">${MODES[k]}</button>`).join("")}</div>\n      ${knownInfo().v3 ? `<label>${$t("planView.k1jwj7")}</label>\n      <div class="seg" id="pl-tier">${Object.keys(V21.LEARN_TIERS).map(k => `<button data-v="${k}" class="${(c.learnTier || "适中") === k ? "on" : ""}">${k}</button>`).join("")}</div>` : ""}\n      <label>${$t("planView.k0thsp")}</label>\n      <input id="pl-max" type="number" inputmode="numeric" min="5" max="300" step="5" placeholder="—" value="${c.dailyCap > 0 ? c.dailyCap : ""}">\n    </div>`;
  const pick = (box, b) => $$("button", box).forEach(x => x.classList.toggle("on", x === b));
  $("#pl-remove")?.addEventListener("click", () => { sfx("click"); location.hash = `#/book/${encodeURIComponent(b.id)}/remove`; });
  $("#pl-rec")?.addEventListener("click", openRecBox);
  $("#pl-tier")?.addEventListener("click", e => { const x = e.target.closest("button[data-v]"); if (!x) return; pick($("#pl-tier"), x); sfx("click"); setConf({ learnTier: x.dataset.v }); });
  $("#pl-del")?.addEventListener("click", async () => { // 删除自建词库（#126：原在词库详情页）
    const c0 = store.ctx();
    if (!(await confirmBox($t("planView.k0x6js", { name: b.name }), $t("planView.k1t2vi")))) return;
    inCtx(c0, () => { remove([b.id]); saveSess(b.id, null); setConf({ book: DEF_BOOK[curLang] }); }); toast($t("planView.k1gyqc")); planView(view.gen);
  });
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
  $("#pl-max").onchange = e => { // 留空 = 不限
    const v = e.target.value.trim();
    if (!v || !(+v > 0)) { e.target.value = ""; setConf({ dailyCap: null }); return; }
    const n = Math.max(5, Math.min(300, Math.round(+v))); e.target.value = n; setConf({ dailyCap: n });
  };
}

// ---------- 设置：一级只放分类，具体选项在二级页面 ----------
// AI 服务（服务商、密钥、模型、上限）在「账号与同步」里，三个 App 共用（#30）；单词go 自己的「启用 AI 例句」在「学习」里
const SETTING_PAGES = { study: $t("SETTING_PAGES.k1kdo4"), display: SETTINGS_LABELS.display, sound: SETTINGS_LABELS.sound, account: SETTINGS_LABELS.account, about: $t("SETTING_PAGES.k1n85t") };
// 设置首页顺序（共用 settingsHomeHTML，#46）：本 App 专有分类 → 显示 → 声音 → 账号与同步；「关于」在最后
const SETTING_KIND = { study: "app", display: "display", sound: "sound", account: "account" };
// 数据来源（#67）：词库用到的开放数据，按许可要求在 App 内单独页面署名（文字按词库线程整理的署名文字）
const CC4 = "https://creativecommons.org/licenses/by-sa/4.0/", CCKR = "https://creativecommons.org/licenses/by-sa/2.0/kr/";
const DATA_SOURCES = [
  { g: $t("DATA_SOURCES.k1ahhu"), items: [
    { name: "ECDICT", by: "skywind3000（Linwei）", lic: "MIT", licUrl: "https://github.com/skywind3000/ECDICT/blob/master/LICENSE", urls: ["https://github.com/skywind3000/ECDICT"] },
    { name: "BNC/COCA word family lists", by: $t("DATA_SOURCES.k08b7a"), lic: "CC BY-SA 4.0", licUrl: CC4, urls: ["https://www.wgtn.ac.nz/lals/resources/paul-nations-resources/vocabulary-lists"] },
  ] },
  { g: $t("DATA_SOURCES.k189kr"), items: [
    { name: "JMdict / EDICT", by: "This application uses the JMdict/EDICT and KANJIDIC dictionary files. These files are the property of the Electronic Dictionary Research and Development Group, and are used in conformance with the Group's licence.", lic: "CC BY-SA 4.0", licUrl: CC4, urls: ["https://www.edrdg.org/edrdg/licence.html"] },
    { name: $t("DATA_SOURCES.k0at2e"), by: $t("DATA_SOURCES.k15yab"), lic: "CC BY-SA 4.0", licUrl: CC4, urls: ["https://zh.wiktionary.org/", "https://kaikki.org/", "https://github.com/Hanbin-Zhang-JPN/nichu-offline-dictionary"] },
    { name: "zh-ja-dict", by: "inakaegg", lic: "CC BY-SA 4.0", licUrl: CC4, urls: ["https://github.com/inakaegg/zh-ja-dict"] },
    { name: "KANJIDIC2", by: $t("DATA_SOURCES.k0ocf2"), lic: "CC BY-SA 4.0", licUrl: CC4, urls: ["https://www.edrdg.org/wiki/index.php/KANJIDIC_Project"] },
    { name: "OpenCC", by: $t("DATA_SOURCES.k0bnxa"), lic: "Apache License 2.0", licUrl: "https://www.apache.org/licenses/LICENSE-2.0", urls: ["https://github.com/BYVoid/OpenCC"] },
    { name: $t("DATA_SOURCES.k0sqmq"), by: $t("DATA_SOURCES.k0rdne"), lic: "", licUrl: "", urls: ["http://www.tanos.co.uk/jlpt/", "https://github.com/jamsinclair/open-anki-jlpt-decks"] },
    { name: $t("DATA_SOURCES.k0m4ku"), by: $t("DATA_SOURCES.k0akuh"), lic: "CC BY-SA 4.0", licUrl: CC4, urls: [] },
    { name: "kuromoji.js", by: $t("DATA_SOURCES.k0aafc"), lic: "Apache License 2.0", licUrl: "https://www.apache.org/licenses/LICENSE-2.0", urls: ["https://github.com/takuyaa/kuromoji.js"] },
    { name: "mecab-ipadic", by: $t("DATA_SOURCES.k1tfr5"), lic: "NAIST-2003", licUrl: "https://spdx.org/licenses/NAIST-2003.html", urls: [] },
  ] },
  { g: $t("DATA_SOURCES.k0n66h"), items: [
    { name: $t("DATA_SOURCES.k0sfii"), by: $t("DATA_SOURCES.k13498"), lic: "CC BY-SA 2.0 KR", licUrl: CCKR, urls: ["https://krdict.korean.go.kr"] },
    { name: $t("DATA_SOURCES.k0alrm"), by: $t("DATA_SOURCES.k0igvl"), lic: "CC BY-SA 2.0 KR", licUrl: CCKR, urls: [] },
  ] },
  { g: $t("DATA_SOURCES.k09t02"), items: [
    { name: "wordfreq", by: $t("DATA_SOURCES.k15zgv"), lic: "CC BY-SA 4.0", licUrl: CC4, urls: ["https://github.com/rspeer/wordfreq#sources-and-supported-languages"] },
  ] },
];
async function settingsView(g, sub) {
  setTab("settings");
  if (sub === "sources") {
    setTop("#/settings/about", $t("settingsView.k16hya"));
    const a = (u, t) => `<a class="small-link src-url" href="${esc(u)}" target="_blank" rel="noopener">${esc(t || u.replace(/^https?:\/\//, ""))}</a>`;
    V().innerHTML = DATA_SOURCES.map(g => `<div class="section-title">${esc(g.g)}</div>${g.items.map(d => `<div class="card src-card"><h3>${esc(d.name)}</h3>
      <p class="src-by">${esc(d.by)}</p>${d.lic ? `<div class="src-lic">${d.licUrl ? a(d.licUrl, d.lic) : esc(d.lic)}</div>` : ""}${d.urls.map(u => a(u)).join("")}</div>`).join("")}`).join("");
    return;
  }
  if (sub === "ai") { replaceHash("#/settings/account"); return; } // 旧网址
  if (!SETTING_PAGES[sub]) {
    setTop(null);
    const home = settingsHomeHTML(Object.keys(SETTING_KIND).map(k => ({ href: "#/settings/" + k, label: SETTING_PAGES[k], kind: SETTING_KIND[k] })));
    const about = `<a class="ui-setrow" data-press="row" href="#/settings/about"><span class="ui-grow">${SETTING_PAGES.about}</span><span class="ui-chev" aria-hidden="true">›</span></a>`;
    // Demo 版专用（#123）：从头开始，模拟刚安装；正式版没有 window.__DEMO_ENV__，不显示
    const demo = window.__DEMO_ENV__?.reset ? `<button type="button" class="ui-setrow" id="demo-reset" data-press="row"><span class="ui-grow">${$t("demo.k06jjw")}</span><span class="ui-chev" aria-hidden="true">›</span></button>` : "";
    V().innerHTML = `<div class="top-gap">${home.replace(/<\/div>$/, about + demo + "</div>")}</div>`;
    { const el = $("#demo-reset"); if (el) el.onclick = async () => {
      const ok = await confirmBox($t("ok.k0tfj8"), $t("ok.k1dpej"), $t("ok.k1589w"));
      if (ok && window.__DEMO_ENV__?.reset) window.__DEMO_ENV__.reset();
    }; }
    return;
  }
  setTop("#/settings", SETTING_PAGES[sub]);
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el[ev] = fn; };
  const c = conf();
  const aiReset = () => { gen.err = ""; gen.noKey = false; gen.failed.clear(); zh.failed.clear(); notes.failed.clear(); };
  if (sub === "study") {
    const freqCard = curLang === "en" ? `<div class="card plan"><div class="ui-field"><div class="ui-field-label">${$t("settingsView.freq")}</div>${segHTML("st-freq", freqNow(), FREQS.map(k => [k, FREQ_NAME[k]]), $t("settingsView.freq"))}</div></div>` : "";
    V().innerHTML = `<a class="btn ghost" href="#/plan" style="display:block;text-align:center;margin-bottom:12px">${$t("settingsView.k0krld")}</a>${freqCard}<div class="card">\n      <label class="chk" data-press="switch"><span>${$t("settingsView.k18uwz")}</span><input type="checkbox" role="switch" id="ai-on" ${settings.keyMode !== "off" ? "checked" : ""}></label>\n      <label>${$t("settingsView.k1bt8b")}</label>\n      ${qtypeKeys().map(k => [k, QTYPES[k]]).map(([k, q]) => `<label class="chk" data-press="switch"><span>${esc(q.name)}</span><input type="checkbox" role="switch" data-q="${k}" ${c.qtypes?.[k] !== false ? "checked" : ""}></label>`).join("")}\n      <label>${$t("settingsView.k1vdkx")}</label>\n      <select id="maxextra">${[0, 1, 2].map(v => `<option value="${v}" ${c.maxExtra === v ? "selected" : ""}>${v}</option>`).join("")}</select>\n      ${knownInfo().idx ? "" : `<label class="chk" data-press="switch"><span>${$t("settingsView.k15ree")}</span><input type="checkbox" role="switch" id="skipinf" ${c.skipInferred ? "checked" : ""}></label>`}\n    </div>\n    <div class="card">\n      <label>${$t("settingsView.k1x51k")}</label>\n      <label class="chk" data-press="switch"><span>${$t("settingsView.k11ml0")}</span><input type="checkbox" role="switch" id="st-zh" ${settings.showZh !== false ? "checked" : ""}></label>\n      <label class="chk" data-press="switch"><span>${$t("settingsView.k1wm6z")}</span><input type="checkbox" role="switch" id="st-gloss" ${settings.showGloss !== false ? "checked" : ""}></label>\n      <label>${$t("settingsView.k091cj")}</label>\n      ${CARD_PARTS.map(([k, t]) => `<label class="chk" data-press="switch"><span>${esc(t)}</span><input type="checkbox" role="switch" data-show="${k}" ${settings["show" + k] !== false ? "checked" : ""}></label>`).join("")}\n    </div>`;
    $$("input[data-q]").forEach(i => i.onchange = () => {
      const q = { ...(conf().qtypes || {}) }; $$("input[data-q]").forEach(j => { q[j.dataset.q] = j.checked; });
      if (!qtypeKeys().some(k => q[k] !== false)) { toast($t("onchange.k14awr")); i.checked = true; return; }
      setConf({ qtypes: q });
    });
    on("#ai-on", "onchange", e => { settings.keyMode = e.target.checked ? "inherit" : "off"; saveSettings(); aiReset(); if (e.target.checked) topUp(); });
    on("#maxextra", "onchange", e => setConf({ maxExtra: +e.target.value }));
    on("#skipinf", "onchange", e => setConf({ skipInferred: e.target.checked }));
    if ($("#st-freq")) bindSeg($("#st-freq"), v => { if (v === freqNow()) return; setConf({ freq: v }); freqReset(); });
    const setS = patch => { Object.assign(settings, patch); saveSettings(); applyDisplay(); };
    on("#st-zh", "onchange", e => { setS({ showZh: e.target.checked }); if (e.target.checked) fillZh(); });
    on("#st-gloss", "onchange", e => setS({ showGloss: e.target.checked }));
    $$("input[data-show]").forEach(i => i.onchange = () => { setS({ ["show" + i.dataset.show]: i.checked }); if (i.checked && i.dataset.show === "Ety") refreshNotes(); });
  } else if (sub === "display") {
    // 共用「显示」页（#46）：主题（单词go 专有）→ 字号 → 字体 → 深色模式 → 亮度
    V().innerHTML = `<div class="card plan">${displayHTML({
      sizes: FONT_SIZES, size: settings.fontScale || 1, fonts: [["sans", $t("settingsView.k0fnn8")], ["serif", $t("settingsView.k0i7pq")]], font: settings.fontFamily || "sans",
      dark: settings.theme || "auto", brightness: settings.brightness ?? 100,
      extraTop: Object.keys(SKINS).length > 1 ? `<div class="ui-field"><div class="ui-field-label">${$t("settingsView.k0wfnn")}</div>${segHTML("d-skin", skin(), Object.entries(SKINS), $t("settingsView.k0wfnn"))}</div>` : "",
    })}</div>`;
    const set = patch => { Object.assign(settings, patch); saveSettings(); applyDisplay(); };
    if ($("#d-skin")) bindSeg($("#d-skin"), v => set({ skin: v }));
    bindDisplay(V(), ch => {
      if ("size" in ch) set({ fontScale: ch.size });
      else if ("font" in ch) set({ fontFamily: ch.font });
      else if ("dark" in ch) set({ theme: ch.dark });
      else if ("brightness" in ch) set({ brightness: ch.brightness });
    });
  } else if (sub === "sound") {
    // 「声音」页（#46）：☰ 里的音效音量、自动朗读、语速在这里也能改
    V().innerHTML = `<div class="card plan">\n      ${sliderHTML({ id: "s-vol", label: $t("settingsView.k11p82"), min: 0, max: 100, step: 5, value: settings.soundVolume })}\n      <label class="chk" data-press="switch"><span>${$t("settingsView.k0315e")}</span><input type="checkbox" role="switch" id="s-say" ${settings.autoSay ? "checked" : ""}></label>\n      ${sliderHTML({ id: "s-rate", label: $t("settingsView.k0r3x2"), min: 50, max: 130, step: 10, value: Math.round(settings.rate * 100) })}\n    </div>`;
    bindSlider(V(), "s-vol", v => { settings.soundVolume = v; saveSettings(); });
    on("#s-vol", "onchange", () => sfx("correct"));
    on("#s-say", "onchange", e => { settings.autoSay = e.target.checked; saveSettings(); });
    bindSlider(V(), "s-rate", v => { settings.rate = v / 100; saveSettings(); });
  } else if (sub === "about") {
    V().innerHTML = `<div class="card setlist"><a class="list-item" href="#/settings/sources"><span class="grow">${$t("settingsView.k16hya")}</span><span class="chev">›</span></a></div>`;
  } else if (sub === "account") {
    V().innerHTML = `<div class="card" id="acc"></div>`;
    renderAccount($("#acc"), store, {
      toast, sound: k => sfx(k === "success" ? "correct" : k === "error" ? "wrong" : "click"),
      ai, onAISaved: aiReset, // 共用「AI 服务」一节（#30）
      onChange: () => { sbUser = store.user; if (view.name === "settings") settingsView(view.gen, "account"); },
      onSync: () => syncNow(true),
      onLogout: async () => {
        // 退出前先尽量上传；没传完的记录由共享模块按账号保管，不删除
        toast($t("onLogout.k1ay4z"), 3000);
        const kept = await store.logout(); sbUser = store.user;
        toast(kept ? $t("onLogout.k0ftpk", { kept }) : $t("onLogout.k0pdyp"), 4000);
        settingsView(view.gen, "account");
      },
    });
  }
}

// ---------- 路由（每次跳转加一个代次，旧页面的异步结果不再改界面）----------
let booted = false;
// ---------- 换界面动效：C 缩放（她 2026-12-19 定，不加音效；规格 设计规格/换界面动效-缩放/规格.md）----------
// 页面里有固定定位的东西（学习页底部按钮等），直接给 #view 加 transform 会让它们跑位：所以新旧两页都拍成静态副本
// （把当时算好的样式写死在副本上，换页后 body 上的页面标记变了也不走样），副本放在一层铺满屏幕的固定层里做动画，放完再露出真页面。
// 底部页签栏不进副本、不缩放；进没有页签的页面时往下滑走，回来滑上来。弹层、欢迎页、引导不在范围内。
// 2026-12-19 她在安卓上看到换页后旧页面残留在新页面上，本机复现不出来：先关掉，换页照旧直接换（代码留着，查清后再开）
const PG_ON = true;
const PG_EASE = "cubic-bezier(.2,.8,.2,1)";
const PG_PROPS = ["display", "position", "top", "right", "bottom", "left", "width", "height", "box-sizing", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left", "background-color", "background-image", "background-size", "background-position", "background-repeat", "color",
  "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align", "white-space", "border-top", "border-right", "border-bottom", "border-left",
  "border-radius", "box-shadow", "opacity", "transform", "transform-origin", "z-index", "flex-direction", "flex-wrap", "align-items", "justify-content", "gap", "grid-template-columns",
  "overflow-x", "overflow-y", "object-fit", "fill", "stroke", "filter",
  // 最小/最大尺寸和弹性尺寸也要写死：主页一屏压缩 CSS 靠 body[data-page=home] 改按钮 min-height 等，副本在影子 DOM 里匹配不到，不写死就会变回默认（「开始学习」从 44px 变 52px，换页时按钮闪一下变形）
  "min-width", "max-width", "min-height", "max-height", "flex-grow", "flex-shrink", "flex-basis", "align-self", "visibility",
  // 圆环（svg 线宽、虚线进度）、数字等宽、网格排法也要写死（有学习计划时圆环、胶囊、计划详情页换页时变形或飘，12-19）
  "stroke-width", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-opacity", "fill-opacity", "r", "cx", "cy",
  "font-style", "font-variant-numeric", "font-feature-settings", "text-transform", "text-overflow", "vertical-align", "word-break", "overflow-wrap",
  "grid-template-rows", "grid-column", "grid-row", "justify-items", "justify-self", "align-content", "order"];
let pgT = null; // 正在放的换页动效
const pgTabsOn = () => { const t = $("#tabs"); return !!t && getComputedStyle(t).display !== "none"; };
function pgFreeze(src, dst) { // 把 src 当前算好的样式写死到 dst（同结构的副本）上
  const a = [src, ...src.querySelectorAll("*")], b = [dst, ...dst.querySelectorAll("*")];
  if (a.length > 2500) return false;
  // 正在放入场动画（如行依次浮现）的元素：不写死当时的透明度和位移，直接按放完的样子
  // 一直循环的动画（呼吸、转圈等）不算：照当时的样子写死（圆环靠 transform 旋转 -90°，按入场动画处理会被改成不旋转，12-19）
  const moving = a.map(e => e.getAnimations().some(x => x.effect?.getComputedTiming?.().iterations !== Infinity)), cs = a.map(e => getComputedStyle(e));
  const txt = cs.map((c, i) => PG_PROPS.filter(k => !(moving[i] && (k === "opacity" || k === "transform"))).map(k => `${k}:${c.getPropertyValue(k)}`).join(";"));
  b.forEach((e, i) => { if (e.style) e.style.cssText = txt[i] + (moving[i] ? ";opacity:1;transform:none" : "") + ";animation:none;transition:none"; });
  return true;
}
function pgShadow(host) { const sr = host.attachShadow({ mode: "closed" }), root = document.createElement("div"); document.querySelectorAll('link[rel="stylesheet"], style').forEach(x => sr.appendChild(x.cloneNode(true))); sr.appendChild(root); return root; }
function pgSnap(els) { // 当前界面拍成一层静态副本（固定铺满屏幕；里面固定定位的东西相对这一层，位置不变）
  const w = document.createElement("div"); w.className = "pg-snap"; w.setAttribute("aria-hidden", "true");
  // 副本放进封闭的影子 DOM：页面代码和测试按类名找元素时找不到副本，只会找到真页面；样式表也带进去，图标等伪元素照常显示
  // 每页的副本都带自己的整页底色（和试玩页一样每页不透明）：新页淡入到不透明后就完全盖住旧页，不会透出旧页叠在一起
  const bs = getComputedStyle(document.body), hs = getComputedStyle(document.documentElement), bg = bs.backgroundColor !== "rgba(0, 0, 0, 0)" ? bs.backgroundColor : hs.backgroundColor;
  const root = pgShadow(w); root.style.cssText = `position:absolute;inset:0;background-color:${bg};background-image:${bs.backgroundImage}`;
  const bb = getComputedStyle(document.body, "::before"); // 主页顶上的蓝色底（body::before）也拍进去：换页时它跟着页面走
  if (bb.content !== "none" && bb.display !== "none") {
    const d = document.createElement("div"); d.style.cssText = PG_PROPS.map(k => `${k}:${bb.getPropertyValue(k)}`).join(";");
    Object.assign(d.style, { position: "absolute", top: (parseFloat(bb.top) || 0) - window.scrollY + "px", visibility: "visible" }); root.appendChild(d);
  }
  for (const el of els) {
    if (!el || el.hidden || getComputedStyle(el).display === "none") continue;
    const r = el.getBoundingClientRect(), c = el.cloneNode(true);
    if (!pgFreeze(el, c)) return null;
    Object.assign(c.style, { position: el === V() ? "absolute" : c.style.position, top: r.top + "px", left: r.left + "px", width: r.width + "px", height: r.height + "px", margin: "0", visibility: "visible", transform: "none" });
    c.querySelectorAll("[id]").forEach(x => x.removeAttribute("id")); c.removeAttribute("id"); // 样式已经写死，不留重复的 id
    root.appendChild(c);
  }
  return w;
}
const pgLive = () => [V(), $("#back"), $("#page-title")];
function pgEnd() {
  if (!pgT) return; const t = pgT; pgT = null; clearTimeout(t.timer);
  t.old?.remove(); t.nu?.remove(); t.tabs?.remove(); document.body.classList.remove("pg-on");
  pgLive().forEach(e => { if (e) e.style.visibility = ""; });
  const tb = $("#tabs"); if (tb) { tb.getAnimations().forEach(a => a.cancel()); tb.style.transform = ""; }
}
// 换页开始（还没画新页面）：拍下旧页面，旧页开始退场
function pgStart(kind) {
  pgEnd();
  const reduce = reduceMotion(), t = { kind, reduce, t0: performance.now(), tabsFrom: pgTabsOn() };
  if (!reduce) {
    const old = pgSnap(pgLive()); if (!old) return;
    old.style.zIndex = kind === "pop" ? 2 : 1; t.old = old; document.body.appendChild(old); // 旧页先原样留着，等新页面画好再一起开始（不会有一下空白）
    if (t.tabsFrom) { // 页签栏的副本：往下滑走用
      const tb = $("#tabs"), c = tb.cloneNode(true), h = document.createElement("div"); pgFreeze(tb, c); c.removeAttribute("id"); c.querySelectorAll("[id]").forEach(x => x.removeAttribute("id"));
      h.className = "pg-tabs"; h.setAttribute("aria-hidden", "true"); pgShadow(h).appendChild(c); t.tabsEl = h; t.tabsIn = c; }
  }
  pgLive().forEach(e => { if (e) e.style.visibility = "hidden"; });
  if (!reduce) document.body.classList.add("pg-on"); // 真页面的主页蓝底先藏起来，由副本里的那份做动画
  t.timer = setTimeout(pgEnd, 1200); // 新页面迟迟画不出来：不等了，直接露出
  pgT = t;
}
// 新页面画好了：拍下新页面，新页入场，页签栏跟着滑
function pgFinish() {
  const t = pgT; if (!t) return;
  const wait = performance.now() - t.t0, tabsTo = pgTabsOn(), tb = $("#tabs");
  if (t.reduce) { pgLive().forEach(e => { if (e) { e.style.visibility = ""; e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: PG_EASE }); } }); clearTimeout(t.timer); pgT = null; return; }
  if (wait > 600) { pgEnd(); return; }
  const nu = pgSnap(pgLive()); if (!nu) { pgEnd(); return; }
  nu.style.zIndex = t.kind === "pop" ? 1 : 2; t.nu = nu; document.body.appendChild(nu);
  // 照试玩页 C：旧页 220ms ease-in 淡出，新页延迟 40ms 再 300ms 入场；页签之间旧页不动、新页 240ms。两段都从新页面画好的这一刻一起算（照试玩页的先后）
  const [od, dl, nd] = t.kind === "tab" ? [0, 0, 240] : [220, 40, 300];
  const big = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(1.04)" }], small = [{ opacity: 0, transform: "scale(.92)" }, { opacity: 1, transform: "none" }];
  const outK = t.kind === "tab" ? [{ opacity: 1 }, { opacity: 0 }] : t.kind === "push" ? big : small.slice().reverse();
  const inK = t.kind === "tab" ? [{ opacity: 0, transform: "scale(.98)" }, { opacity: 1, transform: "none" }] : t.kind === "push" ? small : big.slice().reverse();
  if (od) t.old.animate(outK, { duration: od, easing: "ease-in", fill: "both" });
  nu.animate(inK, { duration: nd, easing: PG_EASE, delay: dl, fill: "both" });
  const D = Math.max(od, dl + nd), sd = Math.min(D, 280);
  if (t.tabsFrom && !tabsTo && t.tabsEl) { t.tabs = t.tabsEl; document.body.appendChild(t.tabs); t.tabsIn.animate([{ transform: "none" }, { transform: "translateY(110%)" }], { duration: sd, easing: PG_EASE, fill: "both" }); }
  if (!t.tabsFrom && tabsTo && tb) tb.animate([{ transform: "translateY(110%)" }, { transform: "none" }], { duration: sd, easing: PG_EASE, fill: "both" });
  clearTimeout(t.timer); t.timer = setTimeout(pgEnd, D + 20);
}

async function route() {
  const g = ++view.gen;
  const h = location.hash.replace(/^#\/?/, "");
  const cut = h.indexOf("/");
  const name = cut < 0 ? h : h.slice(0, cut), arg = cut < 0 ? "" : h.slice(cut + 1);
  const study = name === "learn" || name === "review";
  const prevIdx = navIdx, prevAt = view.at, prevTab = view.tabRoot, prevPage = document.body.dataset.page;
  stampNav();
  const tabRoot = !name || name === "home" || name === "books" || (name === "settings" && !arg);
  let pgKind = null; // 换界面动效：进入下一层 push / 返回 pop / 页签之间 tab；同一条记录换网址（replace）照旧不放
  if (PG_ON && booted && prevAt != null && location.hash !== prevAt && !document.hidden && navIdx !== prevIdx && name !== "hello" && !["hello", "onb", "loading", "locked"].includes(prevPage))
    pgKind = prevTab && tabRoot ? "tab" : navIdx > prevIdx ? "push" : "pop";
  view.tabRoot = tabRoot;
  if (pgKind) pgStart(pgKind); else pgEnd();
  if (location.hash !== view.at) { view.from = view.at; view.at = location.hash; } // 上一个页面：完整卡片的返回按钮用（同一页重画时不改）
  document.body.classList.remove("ch-fix");
  if (!study && name !== "test" && name !== "brush" && name !== "go" && name !== "vbcards" && name !== "chalq" && !(name === "chal" && (arg === "result" || arg.startsWith("start/")))) document.body.classList.remove("studying");
  if (view.name === "learn" && !study) { try { speechSynthesis.cancel(); } catch {} }
  if (view.name === "test" && name !== "test") test = null;
  if (view.name === "book" && name !== "book") view.filter = null;
  if (view.name === "books" && name !== "books") { view.vbEdit = null; document.body.classList.remove("vb-editing"); }
  V().onpointerdown = V().onpointermove = V().onpointerup = V().onpointercancel = V().oncontextmenu = null;
  view.name = study ? "learn" : name || "home";
  document.body.dataset.page = !booted ? "loading" : locked && !(view.name === "settings" && (!arg || arg === "account")) ? "locked" : ["test", "books", "word", "lex", "plan", "book", "learn", "settings", "brush", "go", "vbcards", "chal", "chalq"].includes(view.name) ? view.name : "home";
  applyChrome(); wkSync();
  closeOpts?.(); closeSheet?.(); closeVtIntro?.(); closeLvd?.(); // 查词弹层、测试介绍开着时按返回或跳转：一起关掉
  V().onclick = V().onchange = null;
  window.scrollTo(0, 0);
  const dec = s => { try { return decodeURIComponent(s); } catch { return s; } };
  try {
    if (!booted) { setTop(null); loading(); return; }
    if (freqStale()) freqReset();
    if (locked && !(view.name === "settings" && (!arg || arg === "account"))) { lockedView(); return; }
    switch (view.name) {
      case "test": await testView(g, arg); break;
      case "books": await booksView(g); break;
      case "word": await wordView(g, dec(arg)); break;
      case "lex": await lexView(g); break;
      case "plan": await planView(g); break;
      case "book": { const [bid, sub] = arg.split("/"); if (sub === "remove") await removeView(g, dec(bid)); else await bookView(g, dec(bid)); break; }
      case "learn": await learnView(g, name === "review", arg); break;
      case "brush": await brushView(g); break;
      case "go": await goView(g); break;
      case "vbcards": await vbCardsView(g); break;
      case "chal": if (arg === "result") chResultView(); else if (arg.startsWith("start/")) chStartView(arg.slice(6)); else await chDetailView(g); break;
      case "chalq": await chQuizView(g); break;
      case "hello": if (await needDict(g)) { onb.pick = arg === "pick"; if (onb.pick) { onb.a = null; onb.step = 0; } if (onb.pick || needOnboard()) onbView(g); else replaceHash("#/"); } break; // #/hello/pick：主页左上角语言按钮回到欢迎页选语言（#121）
      case "settings": await settingsView(g, arg); break;
      default: view.name = "home"; await homeView(g);
    }
  } catch (e) {
    console.error(e);
    if (g === view.gen) V().innerHTML = `<div class="card empty">${$t("route.k1gdi2", { message: esc(e.message) })}<button onclick="location.reload()" style="margin-top:12px">${$t("route.k1ghz5")}</button></div>`;
  } finally {
    if (g === view.gen && pgKind) pgFinish();
  }
}

(async function boot() {
  window.addEventListener("hashchange", route);
  // 单词卡一屏装得下时锁住上下滚动（创始人 2026-12-19，手感）：页面上有单词卡、整页不超过一屏就不能上下滑（安卓也不出拉伸回弹）；
  // 内容变长（展开更多例句、译文展开）超过一屏时自动解锁，照常滚动
  { const de = document.documentElement;
    const fit = () => { const on = !!$("#view .word-card") && de.scrollHeight <= innerHeight + 1;
      if (on && scrollY) scrollTo(0, 0); de.classList.toggle("fit-lock", on); };
    let raf = 0; const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit); };
    new ResizeObserver(later).observe(V()); addEventListener("resize", later); addEventListener("hashchange", later); }
  // 主页上是随身听（#155）；播放中是播放条：⏮ ⏭ 换词、⏸ 暂停并收回耳机，长按 500ms 打开弹层（第二版）
  $("#menu-btn").onclick = e => {
    if (document.body.dataset.page !== "home") return openMenu();
    if (wk.long) { wk.long = false; return; }
    if (e.currentTarget.classList.contains("mp")) { const mb = e.target.closest(".wk-mb"); if (!mb) return; if (mb.dataset.a === "pause") { buzz(6); wkPlay(false); } else wkJump(mb.dataset.a === "next" ? 1 : -1); return; }
    openWalk();
  };
  { const b = $("#menu-btn"); let lp = 0;
    b.addEventListener("pointerdown", e => { wk.long = false; b._p0 = [e.clientX, e.clientY]; clearTimeout(lp); if (!b.classList.contains("mp")) return; lp = setTimeout(() => { wk.long = true; buzz(10); openWalk(); // 松手的那一下不算点击：不点到弹层外面把弹层关掉，也不点到播放条的钮
      const eat = e => { e.stopPropagation(); e.preventDefault(); }, off = () => ["pointerup", "mouseup", "touchend", "click"].forEach(t => removeEventListener(t, eat, true));
      ["pointerup", "mouseup", "touchend", "click"].forEach(t => addEventListener(t, eat, true)); addEventListener("click", () => setTimeout(off), { once: true, capture: true }); setTimeout(off, 1500); }, 500); });
    ["pointerup", "pointercancel"].forEach(ev => b.addEventListener(ev, () => clearTimeout(lp)));
    b.addEventListener("pointermove", e => { const q = b._p0; if (q && Math.hypot(e.clientX - q[0], e.clientY - q[1]) > 12) { clearTimeout(lp); b._p0 = null; } }); } // 不用 pointerleave：按下效果让按钮缩小时会误报离开
  // 左右滑动：横向超过 60px、明显比纵向大才算；输入控件上不处理。学习段卡片跟手移动，松手后滑出（#71）
  let touch = null;
  const card = () => (sess?.phase === "study" && view.name === "learn" && !$(".menu") ? $(".study-card") : null);
  // 学习卡片手感（创始人 12-19 定试玩页 B「稍稳一点」）：横向 >8px 且 >1.3 倍纵向就跟手；其他页面照旧 10px / 1.5 倍
  V().addEventListener("touchstart", e => { const t = e.touches[0]; touch = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, el: e.target, h: false, pts: [[e.timeStamp, t.clientX]] } : null; }, { passive: true });
  V().addEventListener("touchmove", e => {
    if (!touch || touch.el.closest?.("input, textarea, select")) return;
    const t = e.touches[0]; const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
    touch.pts.push([e.timeStamp, t.clientX]); while (touch.pts.length > 2 && e.timeStamp - touch.pts[0][0] > 100) touch.pts.shift(); // 松手前约 100ms 的位置，用来算速度
    const [lk, rt] = card() ? [8, 1.3] : [10, 1.5];
    if (!touch.h && Math.abs(dx) > lk && Math.abs(dx) > Math.abs(dy) * rt) touch.h = true;
    const c = touch.h && card(); if (!c) return;
    const edge = (dx > 0 && !sess.si); // 第一张往右拉：只给一点阻力
    const x = edge ? dx / 4 : dx; c.style.transition = "none"; c.style.transform = `translateX(${x}px) rotate(${x * 0.03}deg)`; touch.x1 = x;
  }, { passive: true });
  V().addEventListener("touchend", e => {
    if (!touch) return;
    const t = e.changedTouches[0]; const dx = t.clientX - touch.x, dy = t.clientY - touch.y; const from = touch.el, h = touch.h, x1 = touch.x1 || 0, pts = touch.pts; touch = null;
    const touch0x = () => x1; // 松手时卡片已经跟手移到的位置：从这里接着飞出
    const c = h && card();
    const go = !(Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || from.closest?.("input, textarea, select"));
    const dir = dx < 0 ? "next" : "prev";
    if (c) {
      // 卡片（手感 B）：拖过卡宽 25% 就换；或拖过 30px 且松手前约 100ms 平均速度 ≥0.5 px/ms、方向一致也换；否则带弹性弹回（#128 ④）
      const W = c.offsetWidth, p0 = pts[0], p1 = pts[pts.length - 1], v = (p1[1] - p0[1]) / Math.max(1, p1[0] - p0[0]);
      const inp = from.closest?.("input, textarea, select");
      const far = !inp && (Math.abs(dx) >= W * 0.25 || (Math.abs(dx) >= 30 && Math.abs(v) >= 0.5 && Math.sign(v) === Math.sign(dx)));
      const dur = Math.round(Math.max(170, Math.min(300, (W * 1.15 - Math.abs(x1)) / Math.max(Math.abs(v), 1))));
      if (far && !(dir === "prev" && !sess.si)) onSwipe(dir, touch0x(c), dur);
      else { c.style.transition = "transform 320ms cubic-bezier(.3,1.5,.5,1)"; c.style.transform = ""; }
      return;
    }
    if (go) onSwipe(dir);
  }, { passive: true });
  V().addEventListener("touchcancel", () => { const c = touch?.h && card(); touch = null; if (c) { c.style.transition = "transform 320ms cubic-bezier(.3,1.5,.5,1)"; c.style.transform = ""; } }, { passive: true });
  route(); // 先只显示「正在加载」
  // 先确认这台设备上的数据属于谁，再读进内存、显示出来（shared/store.js）
  armStall();
  try { await store.start(); } catch (e) { console.error(e); toast($t("boot.k1htak") + e.message, 5000); }
  clearTimeout(stallTimer);
  sb = store.sb; sbUser = store.user; curOwner = store.owner; locked = store.locked;
  refreshAI();
  booted = true;
  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => {};
  route();
  if (sbUser && !locked) syncNow();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
})();

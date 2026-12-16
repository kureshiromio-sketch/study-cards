// 知万物（新版）：学习项目 → 章节 → 知识点讲解 + 小题 → 课后练习 → 模拟考
// 和旧版刷题 App 共用同一个网站、同一个 Supabase 账号、同一个本地数据库（IndexedDB "study-cards"）。
// 数据种类（items.kind）：
//   lp   学习项目  { name, exam, desc, qtypes:[{id,name,ui,match?}], examCfg:{count,minutes}, order }
//   lc   章节      id = lc_<项目id>_<键>  { projectId, key, order, title, intro, practice:[Q] }
//   lk   知识点    id = lk_<项目id>_<键>  { projectId, chapterId, key, order, title, body, quiz:[Q], flag }
//   lst  学习记录  id = lst_<项目id>  { seen:{知识点id:ts}, done:{章节id:ts}, prac:{章节id:{last,total,best,at}},
//                                       mini:{题id:作答}, exams:[{id,at,score,total,secs}] }
//   prog 错题与掌握记录：和旧版刷题 App 共用同一种数据（一个账号一个错题本）
//        id = p_lq_<项目id>_<题id>  { src:"zw", cardId:"lq_<项目id>_<题id>", deckId:项目id, qid, chapterId, pointId,
//                                    box, seen, right, wrong, streak, inBook, firstAt, lastAt, due, star }
//   lex  进行中的模拟考  id = lex_<项目id>  { id, qs:[题目快照], ans, marks, idx, startedAt, deadline, submitted, score, secs, self }
//   lexh 考过的试卷快照  id = lexh_<项目id>_<考试id>（同 lex，已交卷），最多保留 20 份
//   lpos 阅读位置  id = lpos  { hash, point, at, proj:{项目id:{hash,point}} }
// 题目 Q = { id, type, q, options?, answer, note, match?, tol?, unit?, rubric?, partial?, flag? }
//   type 是项目题型列表里的 id；题型的 ui 决定答题界面（见 UIS）
import { createStore } from "../shared/store.js";
import { renderAccount } from "../shared/account.js";
import { createAI, renderAISettings, PROVIDERS } from "../shared/ai.js";
import { installPress, pressedRecently } from "../shared/press.js";
import { scheduleSound } from "./sounds.js";
import { answerFx, slideIn, starBurst } from "./fx.js";
import { openMenu as openUIMenu, closeAllLayers, openSheet, layerOpen, subTopHTML, settingsHomeHTML, SETTINGS_LABELS, segHTML, bindSeg, sliderHTML, bindSlider, displayHTML, bindDisplay, setBrightness, applyDark, syncNotice } from "../shared/ui.js";
import { fileToText, estimate, createGenClient, jobText, LANG_NAMES, PHASE_TEXT, MAX_TOTAL_CHARS } from "./gen.js";
// 版本号：上线时最后一位数字加一（1.01 → 1.02），上线前的测试版改字母（a → b）
const VERSION = "0.01";
const SUPABASE_ESM = "../vendor/supabase.js";

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const sid = () => uid().replace(/-/g, "").slice(0, 10);
const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));
// onTap：点按提示条时调用（同步失败「点按重试」用），点按后提示条收起
function toast(msg, ms = 2400, onTap) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show"); t.classList.toggle("tap", !!onTap);
  t.onclick = onTap ? () => { t.classList.remove("show", "tap"); t.onclick = null; onTap(); } : null;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.classList.remove("show", "tap"); t.onclick = null; }, ms);
}
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const LETTERS = "ABCDEFGH";
const fmtTime = secs => { secs = Math.max(0, Math.round(secs)); const m = Math.floor(secs / 60), s = secs % 60; return `${m}:${String(s).padStart(2, "0")}`; };
const fmtDate = ts => { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
const fmtScore = n => (Math.round(n * 10) / 10).toString();
const hash = s => { let h = 5381; s = String(s); for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const plain = s => String(s ?? "").replace(/\$\$?|[*`#>|]/g, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "[图]").replace(/\s+/g, " ").trim();

// ---------- Markdown（讲解、题目、解析共用）----------
// 支持：# 标题、**粗体**、- 列表、1. 列表、> 要点框、| 表格 |、```代码块```、`代码`、![图](网址)、[链接](网址)、$公式$、$$公式$$、＿下划线＿
const safeUrl = u => (/^(https?:\/\/|\.{0,2}\/|data:image\/)/i.test(u) ? u : "");
function inline(t) {
  t = String(t ?? "");
  const out = []; const re = /(`[^`]+`)|(\$[^\s$](?:[^$\n]*[^\s$])?\$)|(!\[([^\]]*)\]\(([^)\s]+)\))|(\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0, m;
  const fmt = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/＿([^＿\n]+)＿/g, '<span class="ul">$1</span>').replace(/&lt;u&gt;(.*?)&lt;\/u&gt;/g, '<span class="ul">$1</span>');
  while ((m = re.exec(t))) {
    out.push(fmt(t.slice(last, m.index))); last = re.lastIndex;
    if (m[1]) out.push(`<code>${esc(m[1].slice(1, -1))}</code>`);
    else if (m[2]) out.push(`<span class="math" data-tex="${esc(m[2].slice(1, -1))}">${esc(m[2])}</span>`);
    else if (m[3]) { const u = safeUrl(m[5]); out.push(u ? `<img src="${esc(u)}" alt="${esc(m[4])}" loading="lazy">` : esc(m[0])); }
    else out.push(`<a href="${esc(m[8])}" target="_blank" rel="noopener">${fmt(m[7])}</a>`);
  }
  out.push(fmt(t.slice(last)));
  return out.join("");
}
function md(s) {
  const lines = String(s ?? "").replace(/\r/g, "").split("\n"); let out = "", list = null, table = null, i = 0;
  const closeList = () => { if (list) { out += `</${list}>`; list = null; } };
  const closeTable = () => {
    if (!table) return;
    const rows = table.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r)).map(r => r.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim()));
    out += `<div class="tbl"><table>${rows.map((r, j) => `<tr>${r.map(c => j === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</table></div>`;
    table = null;
  };
  for (; i < lines.length; i++) {
    const l = lines[i].trimEnd();
    const fence = l.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      closeList(); closeTable(); const code = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      out += `<pre class="code"><code${fence[1] ? ` data-lang="${esc(fence[1])}"` : ""}>${esc(code.join("\n"))}</code></pre>`; continue;
    }
    if (/^\s*\$\$/.test(l)) {
      closeList(); closeTable(); let tex = l.replace(/^\s*\$\$/, "");
      if (/\$\$\s*$/.test(tex)) tex = tex.replace(/\$\$\s*$/, "");
      else { const buf = [tex]; for (i++; i < lines.length && !/\$\$\s*$/.test(lines[i]); i++) buf.push(lines[i]); if (i < lines.length) buf.push(lines[i].replace(/\$\$\s*$/, "")); tex = buf.join("\n"); }
      out += `<div class="math-block" data-tex="${esc(tex.trim())}">${esc(tex)}</div>`; continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l)) { closeList(); (table ||= []).push(l); continue; }
    closeTable();
    const ul = l.match(/^\s*[-*•・]\s+(.*)/), ol = l.match(/^\s*\d+[.)、]\s+(.*)/);
    if (ul || ol) { const k = ul ? "ul" : "ol"; if (list !== k) { closeList(); out += `<${k}>`; list = k; } out += `<li>${inline((ul || ol)[1])}</li>`; continue; }
    closeList();
    const h = l.match(/^#{1,4}\s+(.*)/), q = l.match(/^>\s?(.*)/);
    if (h) out += `<h4>${inline(h[1])}</h4>`;
    else if (q) out += `<blockquote>${inline(q[1])}</blockquote>`;
    else if (l.trim()) out += `<p>${inline(l)}</p>`;
  }
  closeList(); closeTable();
  return out.replace(/<\/blockquote><blockquote>/g, "<br>");
}
// 公式用 KaTeX 渲染：页面里有公式时才加载
let katexP = null;
function renderMath(root) {
  const els = root.querySelectorAll(".math, .math-block"); if (!els.length) return;
  katexP ||= new Promise((res, rej) => {
    const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "vendor/katex/katex.min.css"; document.head.append(css);
    const s = document.createElement("script"); s.src = "vendor/katex/katex.min.js"; s.onload = () => res(window.katex); s.onerror = rej; document.head.append(s);
  });
  katexP.then(k => els.forEach(el => { if (el.dataset.done) return; try { k.render(el.dataset.tex, el, { throwOnError: false, displayMode: el.classList.contains("math-block") }); el.dataset.done = 1; if (el.classList.contains("math-block")) fitMath(el); } catch {} })).catch(() => {});
}
// 长公式一行放不下（设计走查 4）：先缩小字号，最小到正文的 80%；还放不下就可以横着拖，右边加渐隐提示后面还有，拖到头渐隐消失
function fitMath(el) {
  el.style.fontSize = ""; el.classList.remove("math-scroll", "math-end");
  const w = el.clientWidth, sw = el.scrollWidth; if (!w || sw <= w + 1) return;
  el.style.fontSize = Math.max(0.8, w / sw).toFixed(3) + "em";
  if (el.scrollWidth <= el.clientWidth + 1) return;
  el.classList.add("math-scroll");
  el.onscroll = () => el.classList.toggle("math-end", el.scrollLeft + el.clientWidth >= el.scrollWidth - 2);
}
let fitT; window.addEventListener("resize", () => { clearTimeout(fitT); fitT = setTimeout(() => document.querySelectorAll(".math-block[data-done]").forEach(fitMath), 150); });

// ---------- local store + 账号 + 同步：统一走 shared/store.js（与另外三个 App 同一套）----------
const settings = (() => { try { return JSON.parse(localStorage.getItem("sc_settings") || "{}"); } catch { return {}; } })();
// ---------- 音效（与刷题 App 同一套音色，音量存在共用的 sc_settings.soundVolume）----------
let audioCtx;
const soundVolume = () => { try { const v = JSON.parse(localStorage.getItem("sc_settings") || "{}").soundVolume; return v ?? 30; } catch { return 30; } };
// fromPress：按下反馈（shared/press.js）自己出的声；其他地方的「click」在 press 刚出过声后跳过，免得一次点击响两声
// #128：只在有结果时出声（答对、答错、完成、要等待的操作的结果、音量试听）；按钮、翻页、选中、勾选等一律不出声
const SILENT = new Set(["click", "tap", "on", "off", "navigate", "select"]);
function playSound(kind, fromPress = false) {
  if (SILENT.has(kind)) return;
  try {
    if (!fromPress && (kind === "click" || kind === "navigate") && pressedRecently()) return; // 上一题 / 下一题按钮的翻页音也算同一次点击
    const vol = soundVolume(); if (!vol) return;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    audioCtx ||= new AC();
    const run = () => scheduleSound(audioCtx, kind, vol);
    if (audioCtx.state === "suspended") audioCtx.resume().then(run).catch(() => {}); else run();
  } catch {}
}
// 按钮按下反馈（#91，规格 D）：按选择器给现有按钮加类型，不改各处模板
installPress({
  sound: k => playSound(k, true),
  map: {
    // 主按钮：每屏最主要的那一个（实心按钮：开始、下一个、提交、确定、课后练习、继续学习）
    primary: 'button:not([class]), button[class=""], button.o, button.big, button.q-submit, a.btn:not(.secondary):not(.ghost):not(.small)',
    // 次按钮：描边 / 浅色按钮、小按钮、「添加文件」、答题选项、考试题号、项目卡片下方的快捷入口、生成页的模型链接；错题本的筛选按钮在模板里直接标了 secondary
    secondary: "button.secondary, button.ghost, button.danger, button.small, a.secondary, a.ghost, a.btn.small, label.btn, button.acc-google, button.acc-link, .chip, .opt, .sheet a, .quick a, .kv a",
    // 图标按钮：☰、返回、⋯，底部标签
    icon: ".icon-btn, #tabs a",
    // 列表行：设置入口、项目、章节；勾选项（题型、评分要点、标记有误）和可展开的小节标题
    row: ".list-item, a.proj-main, a.chap, label.chk, summary",
    card: "a.card",
  },
  // 点了之后 App 自己放判分音的：按下有反馈，但不再先响一声点击音（当场判分的单选、提交、自评、评分要点）
  quiet: ".qbox[data-mode=instant] .opt[data-pick], .q-submit, .self-ok, .self-ng, .rubric-go",
});
const scoreSound = sc => playSound(sc >= 1 ? "correct" : sc > 0 ? "part" : "wrong");
const sbUrl = () => settings.supabaseUrl || window.APP_CONFIG?.SUPABASE_URL || "";
const sbKey = () => settings.supabaseKey || window.APP_CONFIG?.SUPABASE_ANON_KEY || "";
let sb = null, sbUser = null, booted = false;
// 不显示同步状态点
// 同步失败：共用的「同步失败，点按重试」提示，同一次失败只提示一次（shared/ui.js syncNotice）
// 点按重试后重新计：重试又失败时再提示一次，可以再点
let syncNote = null;
const newSyncNote = () => { syncNote = syncNotice({ toast, retry: () => { newSyncNote(); syncNow(true).catch(() => {}); } }); };
newSyncNote();
const setDot = s => syncNote(s);
const store = createStore({
  app: "learn", supabaseEsm: SUPABASE_ESM, sbUrl, sbKey, toast, settingsHash: "#/settings", accountHash: "#/settings/account",
  onSyncState: setDot,
  // 换账号、退出、别的页面清库：放弃进行中的练习状态（考试计时按记录里的时间算，不会替新账号交卷）
  // 换账号、退出、别的标签换了账号：旧账号的练习、考试页面、编辑草稿一律作废，回到首页（R17-01）
  onCancel: () => {
    P = null; guard = null; document.body.classList.remove("busy");
    closeModals(); closeAllLayers(); clearTimeout(savePos.t); // 旧账号的弹窗、输入框、延迟保存一律作废（R3-01）
    if (booted) { const v = document.querySelector("#view"); if (v) v.innerHTML = ""; if (!/^#\/(settings(\/\w+)?)?$/.test(location.hash)) history.replaceState(null, "", location.pathname + "#/"); }
  },
  onAccount: () => { sbUser = store.user; if (booted) route(true); },
  onData: info => {
    if (!booted) return;
    if (!info) { if (!guard) route(true); return; }
    // 正在答题或编辑时不刷新页面，免得打断
    if (info.items.some(it => /^l/.test(it.kind)) && !document.body.classList.contains("busy") && !guard) route(true);
  },
});
const items = store.items;
const live = it => it && !it.deleted;
const all = kind => store.all(kind);
const get = id => store.get(id);
// puts: [{kind,id,data}]，dels: [id]，一起写（同一个事务；账号换过就整体不写并提示）
// ctx：异步操作（弹窗、定时器）开始时取的账号代次。回调里不重新取当前账号代次当作旧操作的授权（R3-01）：
//   显式传 ctx，或在 inCtx(ctx, fn) 里同步调用的写入都用它；账号换过，数据库事务核对不通过，整体不写。
let opCtx = null;
const inCtx = (c, fn) => { const prev = opCtx; opCtx = c; try { return fn(); } finally { opCtx = prev; } };
function writeBatch(puts = [], dels = [], delay, ctx) {
  const now = Date.now(); const its = [];
  for (const x of puts) its.push({ id: x.id, kind: x.kind, data: x.data, updated_at: now, deleted: false, dirty: true });
  for (const id of dels) { const old = items.get(id); if (old && !old.deleted) its.push({ ...old, deleted: true, updated_at: now, dirty: true }); }
  return store.write(its, { delay, ctx: ctx || opCtx || undefined });
}
const put = (kind, id, data, delay, ctx) => writeBatch([{ kind, id, data }], [], delay, ctx);
const remove = (ids, ctx) => writeBatch([], ids, undefined, ctx);
const reloadItems = () => store.reload();
const syncNow = manual => store.syncNow(manual);
// 测试用：界面测试里模拟同步失败（同书读的 window.__shudu）
window.__zw = { setDot, store };
const scheduleSync = delay => store.schedule(delay);

// ---------- AI 生成（第二期）：资料在 lg_sources，任务在 lg_jobs，云端函数 learn-gen 分步生成，结果经同步回到本机 ----------
const gen = createGenClient(store, { sbUrl, sbKey });
const ai = createAI(store, { sbUrl, sbKey, toast, sound: k => playSound(k === "success" ? "correct" : k === "error" ? "wrong" : "click") });
const genJobs = new Map(); // 项目 id → 最近的任务（缓存，供首页 / 项目页显示）
let genTimer = null, genSig = "";
const stopGenPoll = () => { clearTimeout(genTimer); genTimer = null; };
const GEN_ACTIVE = ["running", "waiting", "paused", "error"];
const genActiveText = j => (j && GEN_ACTIVE.includes(j.status) ? jobText(j) : "");
const genBanner = pid => { const j = genJobs.get(pid); const t = genActiveText(j); return t ? `<a class="card gen-banner ${j.status}" href="#/gen/${pid}"><span class="grow">AI 生成：${esc(t)}</span><span>›</span></a>` : ""; };
// 因每日用量上限暂停的任务：到了第二天打开 App 就自动接着跑
const dayOf = t => new Date(t).toDateString();
async function genAutoResume(j) {
  if (!j || j.status !== "paused") return j;
  // 每小时上限：进入下一个小时就继续；每日上限：第二天继续
  const hourOf = t => Math.floor(new Date(t).getTime() / 3600000);
  if (j.progress?.limit === "hourly" ? hourOf(j.updated_at) === hourOf(Date.now()) : dayOf(j.updated_at) === dayOf(Date.now())) return j;
  try { return (await gen.call("run", { jobId: j.id })).job || j; } catch { return j; }
}
// 重新开始生成：云端写入新章节、替换旧内容之后（阶段已过 chapters），本机作废该项目未交卷的模拟考、清掉上次学到的位置；每个任务只做一次
const REPL_KEY = "zw_replaced";
function applyReplaced(list) {
  let done = {}; try { done = JSON.parse(localStorage.getItem(REPL_KEY) || "{}"); } catch {}
  let changed = false;
  for (const j of list || []) {
    if (!j?.opts?.replace || done[j.id] || ["outline", "chapters"].includes(j.phase)) continue;
    // 替换时间 = 本任务写入新章节的时间（服务器时间，gen.born 写入后不再改写；gen.at 会在写练习题时更新，不能用）；新章节还没同步到本机时下次再处理
    const t = Math.min(...all("lc").filter(c => c.data.projectId === j.project_id && c.data.gen?.job === j.id && c.data.gen.born).map(c => c.data.gen.born));
    if (!Number.isFinite(t)) continue;
    done[j.id] = Date.now(); changed = true;
    // 只作废替换之前开始的考试、只清替换之前的位置：另一台设备上替换之后新开的考试、新学到的位置都保留
    const ex = activeExam(j.project_id); if (ex && (ex.startedAt || 0) < t) remove(["lex_" + j.project_id]);
    forgetProjectPos(j.project_id, t);
  }
  if (changed) { const old = Date.now() - 60 * 86400000; for (const k of Object.keys(done)) if (done[k] < old) delete done[k]; try { localStorage.setItem(REPL_KEY, JSON.stringify(done)); } catch {} }
  return changed;
}
// 读取所有未结束的任务；有变化时返回 true
async function refreshGenJobs() {
  if (gen.ready()) { const had = genJobs.size > 0; genJobs.clear(); return had; }
  let replaced = false;
  try { replaced = applyReplaced(await gen.recent(new Date(Date.now() - 30 * 86400000).toISOString())); } catch {}
  let list; try { list = await gen.active(); } catch { return replaced; }
  genJobs.clear(); for (const j of list) if (!genJobs.has(j.project_id)) genJobs.set(j.project_id, await genAutoResume(j));
  const sig = [...genJobs.values()].map(j => `${j.project_id}:${j.phase}:${j.status}:${j.progress?.done}`).join("|");
  const changed = sig !== genSig; genSig = sig;
  // 任务阶段 / 进度和上次看到的不同（例如离开生成页期间云端写好了章节）：先把服务器写好的内容同步下来，再让页面重画（R28-25）
  if (changed) await syncNow().catch(() => {});
  return changed || replaced;
}
const jobSig = j => (j ? `${j.id}:${j.phase}:${j.status}:${j.progress?.done || 0}` : "");
// 每 4 秒看一次任务；阶段 / 进度有变化时先同步（把服务器写好的章节、知识点拉下来）再回调
function startGenPoll(pid, cb) {
  stopGenPoll();
  const tick = async () => {
    let j = null; try { j = await gen.latest(pid); } catch {}
    if (!j) { genTimer = null; return; }
    const prev = genJobs.get(pid); genJobs.set(pid, j); applyReplaced([j]);
    const moved = !prev || prev.status !== j.status || prev.phase !== j.phase || (prev.progress?.done || 0) !== (j.progress?.done || 0);
    if (moved) await syncNow();
    // 云端执行者超过租约时长没有任何更新（例如函数实例被回收、自调用没发出去）：从断点接着跑
    if (j.status === "running" && Date.now() - new Date(j.updated_at).getTime() > 170000) { try { await gen.call("run", { jobId: j.id }); } catch {} }
    cb?.(j, moved);
    genTimer = j.status === "running" ? setTimeout(tick, 4000) : null;
  };
  genTimer = setTimeout(tick, 4000);
}
const fmtChars = n => (n >= 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n} 字`);
const genErr = e => { playSound("wrong"); toast(e?.message || String(e), 4000); };
async function regen(pid, body) {
  try { await gen.call("regen", { projectId: pid, ...body }); playSound("click"); toast("已加入生成队列"); await syncNow(); }
  catch (e) { genErr(e); return false; }
  startGenPoll(pid, (j, moved) => { if (moved && !guard && !document.body.classList.contains("busy")) route(true); });
  return true;
}

// ---------- 题型 ----------
// ui：答题界面。以后的新学科只要在项目里定义题型、选一个 ui，不用改代码
const UIS = {
  choice: "单选", multi: "多选", tf: "判断（对 / 错）", fill: "填空（输入文字）", num: "数值计算",
  journal: "簿记分录（借贷科目 + 金额）", essay: "论述（写答案，对照要点自评）", self: "其他（看答案自评）",
};
const MATCHES = { loose: "宽松：忽略大小写、空格、全半角", case: "区分大小写，忽略空格", exact: "完全一致" };
const DEFAULT_QTYPES = [{ id: "choice", name: "选择题", ui: "choice" }, { id: "tf", name: "判断题", ui: "tf" }, { id: "fill", name: "填空题", ui: "fill" }];
const qtypesOf = p => (p?.data?.qtypes?.length ? p.data.qtypes : DEFAULT_QTYPES);
const qtypeOf = (p, type) => qtypesOf(p).find(t => t.id === type) || (UIS[type] ? { id: type, name: UIS[type], ui: type } : null);
const qui = (p, q) => qtypeOf(p, q.type)?.ui || "self";
const qtypeName = (p, q) => qtypeOf(p, q.type)?.name || q.type || "";

// ---------- 数据读取 ----------
const byOrder = (a, b) => (a.data.order ?? 0) - (b.data.order ?? 0) || a.updated_at - b.updated_at;
const projects = () => all("lp").sort(byOrder);
const chaptersOf = pid => all("lc").filter(c => c.data.projectId === pid).sort(byOrder);
const pointsOf = cid => all("lk").filter(k => k.data.chapterId === cid).sort(byOrder);
const emptyStat = () => ({ seen: {}, done: {}, prac: {}, mini: {}, exams: [] });
const statOf = pid => ({ ...emptyStat(), ...clone(get("lst_" + pid)?.data || {}) });
const saveStat = (pid, s, delay) => put("lst", "lst_" + pid, s, delay);
// 项目里全部题目：Map(题id → {q, chapterId, pointId?})
function questionsOf(pid) {
  const m = new Map();
  for (const c of chaptersOf(pid)) {
    for (const k of pointsOf(c.id)) for (const q of k.data.quiz || []) m.set(q.id, { q, chapterId: c.id, pointId: k.id });
    for (const q of c.data.practice || []) m.set(q.id, { q, chapterId: c.id });
  }
  return m;
}
const practiceOf = c => { const p = c.data.practice || []; return p.length ? p : pointsOf(c.id).flatMap(k => k.data.quiz || []); };
const mastered = r => r && r.streak >= 2;

// ---------- 判分 ----------
function normText(s, mode) {
  s = String(s ?? "");
  if (mode === "exact") return s.trim();
  s = s.normalize("NFKC").replace(/\s+/g, "");
  return mode === "case" ? s : s.toLowerCase();
}
function parseNum(s) {
  s = String(s ?? "").normalize("NFKC").replace(/[,\s円¥$%]/g, "").trim();
  if (!s) return NaN;
  const fr = s.match(/^(-?\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/); if (fr) return +fr[1] / +fr[2];
  return /^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(s) ? Number(s) : NaN;
}
const jKey = s => normText(s, "loose");
function journalSum(side) { const m = new Map(); for (const r of side || []) { const a = jKey(r.acct); const n = parseNum(r.amt); if (!a && !Number.isFinite(n)) continue; m.set(a, (m.get(a) || 0) + (Number.isFinite(n) ? n : NaN)); } return m; }
const sameMap = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.has(k) && Math.abs(b.get(k) - v) < 1e-6);
// 返回 0~1 的得分；null = 等自评
function grade(p, q, pick) {
  const u = qui(p, q);
  if (["essay", "self"].includes(u)) return pick && typeof pick === "object" ? (pick.self ?? null) : pick === "ok" ? 1 : pick === "ng" ? 0 : null;
  if (!hasAnswer(p, q, pick)) return 0;
  switch (u) {
    case "choice": case "tf": return Number(pick) === Number(q.answer) ? 1 : 0;
    case "multi": {
      const ans = new Set(q.answer), got = new Set(pick || []);
      if (ans.size === got.size && [...ans].every(i => got.has(i))) return 1;
      if (!q.partial) return 0;
      const hit = [...got].filter(i => ans.has(i)).length, wrong = got.size - hit;
      return Math.max(0, (hit - wrong) / ans.size);
    }
    case "fill": { const mode = q.match || qtypeOf(p, q.type)?.match || "loose"; return (q.answer || []).some(a => normText(a, mode) === normText(pick, mode)) ? 1 : 0; }
    case "num": { let s = String(pick); if (q.unit) s = s.replace(q.unit, ""); const n = parseNum(s); return Number.isFinite(n) && Math.abs(n - Number(q.answer)) <= (Number(q.tol) || 0) + 1e-9 ? 1 : 0; }
    case "journal": return sameMap(journalSum(pick.debit), journalSum(q.answer.debit)) && sameMap(journalSum(pick.credit), journalSum(q.answer.credit)) ? 1 : 0;
    default: return 0;
  }
}
function hasAnswer(p, q, pick) {
  if (pick == null || pick === "") return false;
  const u = qui(p, q);
  if (u === "multi") return Array.isArray(pick) && pick.length > 0;
  if (u === "journal") return [...(pick.debit || []), ...(pick.credit || [])].some(r => String(r.acct || "").trim() || String(r.amt || "").trim());
  if (u === "essay" || u === "self") return typeof pick === "object" ? !!String(pick.text || "").trim() || pick.self != null : true;
  return true;
}
const tfOptions = q => (q.options?.length === 2 ? q.options : ["正确", "错误"]);
const jTable = j => `<div class="tbl"><table class="jt"><tr><th>借方科目</th><th>金额</th><th>贷方科目</th><th>金额</th></tr>${Array.from({ length: Math.max(j?.debit?.length || 0, j?.credit?.length || 0, 1) }, (_, i) => { const d = j?.debit?.[i] || {}, c = j?.credit?.[i] || {}; return `<tr><td>${esc(d.acct || "")}</td><td class="n">${esc(d.amt ?? "")}</td><td>${esc(c.acct || "")}</td><td class="n">${esc(c.amt ?? "")}</td></tr>`; }).join("")}</table></div>`;
function answerHTML(p, q) {
  switch (qui(p, q)) {
    case "choice": return esc(`${LETTERS[q.answer]}. ${q.options?.[q.answer] ?? ""}`);
    case "multi": return esc(q.answer.map(i => `${LETTERS[i]}. ${q.options?.[i] ?? ""}`).join("；"));
    case "tf": return esc(tfOptions(q)[q.answer] ?? "");
    case "fill": return esc((q.answer || []).join(" / "));
    case "num": return esc(`${q.answer}${q.unit || ""}${q.tol ? `（允许误差 ±${q.tol}）` : ""}`);
    case "journal": return jTable(q.answer);
    default: return `<div class="md">${md(q.answer)}</div>`;
  }
}
function pickHTML(p, q, pick) {
  if (!hasAnswer(p, q, pick)) return "未作答";
  switch (qui(p, q)) {
    case "choice": return esc(`${LETTERS[pick]}. ${q.options?.[pick] ?? ""}`);
    case "multi": return esc(pick.map(i => LETTERS[i]).join("、"));
    case "tf": return esc(tfOptions(q)[pick] ?? "");
    case "journal": return jTable(pick);
    case "essay": case "self": return typeof pick === "object" ? (pick.text ? `<div class="md">${md(pick.text)}</div>` : "未作答") : pick === "ok" ? "自评：正确" : "自评：错误";
    default: return esc(pick);
  }
}
// ---------- 错题记录（和旧版共用 prog，规则也相同：答错进错题本，连续答对 2 次移出）----------
const DAY = 86400000, INTERVALS = [0, 1, 2, 4, 8, 16, 32, 64].map(d => d * DAY);
const progId = (pid, qid) => `p_lq_${pid}_${qid}`;
const qrec = (pid, qid) => get(progId(pid, qid))?.data || null;
function progEntry(pid, q, score, extra = {}) {
  const now = Date.now(); const v = questionsOf(pid).get(q.id);
  const r = { ...(qrec(pid, q.id) || { src: "zw", cardId: `lq_${pid}_${q.id}`, deckId: pid, qid: q.id, box: 0, seen: 0, right: 0, wrong: 0, streak: 0, inBook: false, firstAt: now }) };
  r.chapterId = v?.chapterId || q.chapterId || r.chapterId || ""; r.pointId = v?.pointId || q.pointId || r.pointId || "";
  Object.assign(r, extra);
  if (score != null) {
    r.seen++; r.lastAt = now;
    if (score === 1) { r.right++; r.streak++; r.box = Math.min(r.box + 1, INTERVALS.length - 1); r.due = now + INTERVALS[r.box]; if (r.inBook && r.streak >= 2) r.inBook = false; }
    else { r.wrong++; r.streak = 0; r.box = 0; r.due = now + 10 * 60000; r.inBook = true; }
  }
  return { kind: "prog", id: progId(pid, q.id), data: r };
}
const recordQ = (pid, q, score, delay = 8000) => { const e = progEntry(pid, q, score); return put(e.kind, e.id, e.data, delay); };
const isWrongOpen = r => !!(r?.wrong && r.inBook);

// ---------- 答题组件 ----------
// mode：instant 当场判分（小练习、课后练习）/ exam 只记作答 / review 看结果
const multiOrder = arr => [...new Set(arr)].sort((a, b) => a - b);
function inputHTML(p, q, pick, mode, locked) {
  const u = qui(p, q); const dis = locked ? "disabled" : "";
  const submit = mode === "instant" && !locked ? `<button class="q-submit">提交</button>` : "";
  switch (u) {
    case "choice": case "tf": case "multi": {
      const opts = u === "tf" ? tfOptions(q) : q.options || [];
      const picked = i => (u === "multi" ? (pick || []).includes(i) : pick != null && Number(pick) === i);
      return `<div class="opts ${u === "tf" ? "tf" : ""}">${opts.map((o, i) => {
        let cls = "";
        if (locked && mode !== "exam") { const right = u === "multi" ? q.answer.includes(i) : i === Number(q.answer); if (right) cls = "right"; else if (picked(i)) cls = "wrong"; }
        else if (picked(i)) cls = "picked";
        return `<button class="opt ${cls}" data-${u === "multi" ? "multi" : "pick"}="${i}" ${dis}>${u === "tf" ? "" : `<span class="n">${LETTERS[i]}</span>`}<span>${inline(o)}</span></button>`;
      }).join("")}</div>${u === "multi" ? submit : ""}`;
    }
    case "fill": return `<div class="fill-row"><input class="a-text" value="${esc(pick ?? "")}" placeholder="输入答案" ${dis} autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>${submit}`;
    case "num": return `<div class="fill-row"><input class="a-text" inputmode="decimal" value="${esc(pick ?? "")}" placeholder="输入数值" ${dis} autocomplete="off">${q.unit ? `<span class="unit">${esc(q.unit)}</span>` : ""}</div>${submit}`;
    case "journal": {
      if (locked && mode !== "exam") return `<div class="muted" style="margin-top:8px">我的答案</div>${hasAnswer(p, q, pick) ? jTable(pick) : "未作答"}`;
      const rows = Math.max(pick?.debit?.length || 0, pick?.credit?.length || 0, q.answer?.debit?.length || 0, q.answer?.credit?.length || 0, 1);
      const cell = (side, i, f) => `<input class="j-in" data-side="${side}" data-i="${i}" data-f="${f}" value="${esc(pick?.[side]?.[i]?.[f] ?? "")}" ${f === "amt" ? 'inputmode="numeric"' : ""} placeholder="${f === "amt" ? "金额" : "科目"}" ${dis}>`;
      return `<div class="jin"><div class="jin-head"><span>借方</span><span>贷方</span></div>${Array.from({ length: rows }, (_, i) => `<div class="jin-row">${cell("debit", i, "acct")}${cell("debit", i, "amt")}${cell("credit", i, "acct")}${cell("credit", i, "amt")}</div>`).join("")}
        ${locked ? "" : `<button class="small ghost j-add">＋ 添加行</button>`}</div>${submit}`;
    }
    case "essay":
      if (locked && mode !== "exam") return pick?.text ? `<div class="note"><div class="muted">我的答案</div><div class="md">${md(pick.text)}</div></div>` : "";
      return `<textarea class="a-essay" placeholder="输入答案" ${dis}>${esc(pick?.text ?? "")}</textarea>${submit}`;
    default:
      if (mode === "exam") return `<textarea class="a-essay" placeholder="输入答案">${esc(pick?.text ?? "")}</textarea>`;
      return locked ? "" : `<div class="row" style="margin-top:12px"><button class="secondary self-show">显示答案</button></div>`;
  }
}
// 自评：论述题按评分要点打勾，其他题选会/不会
function selfGradeHTML(p, q) {
  return `<div class="note"><b>参考答案</b><div class="md">${md(q.answer)}</div>${q.note ? `<div class="md">${md(q.note)}</div>` : ""}</div>
    ${q.rubric?.length ? `<div class="rubric"><div class="muted">评分要点</div>${q.rubric.map((r, i) => `<label class="chk"><input type="checkbox" data-r="${i}"> ${inline(r)}</label>`).join("")}<button class="secondary rubric-go">确认自评</button></div>`
      : `<div class="row" style="margin-top:10px"><button class="secondary self-ok">正确</button><button class="ghost self-ng">错误</button></div>`}`;
}
function verdictHTML(p, q, pick) {
  const sc = grade(p, q, pick);
  if (sc == null) return selfGradeHTML(p, q);
  const u = qui(p, q); const selfType = ["essay", "self"].includes(u);
  const head = sc === 1 ? `<div class="verdict ok">✓ ${selfType ? "自评：答对" : "回答正确"}</div>` : sc > 0 ? `<div class="verdict part">△ 部分正确（${Math.round(sc * 100)}%）</div>` : `<div class="verdict bad">✗ ${selfType ? "自评：没答对" : "回答错误"}</div>`;
  const ans = sc === 1 && !selfType && u !== "journal" ? "" : `<div class="ans"><span class="muted">${selfType ? "参考答案" : "正确答案"}：</span>${answerHTML(p, q)}</div>`;
  return head + ans + (q.note ? `<div class="note md">${md(q.note)}</div>` : "");
}
function qHTML(p, q, { pick, mode = "instant", num, compact, locked } = {}) {
  const reveal = mode === "review" || (mode === "instant" && locked);
  return `<div class="qbox ${compact ? "compact" : ""}" data-qid="${esc(q.id)}" data-num="${esc(num || "")}" data-mode="${mode}">
    <div class="q-meta"><span>${num ? esc(num) + " · " : ""}${esc(qtypeName(p, q))}</span>${q.flag ? `<span class="tag bad">已标记有误</span>` : ""}</div>
    <div class="q-text md">${md(q.q)}</div>${inputHTML(p, q, pick, mode, reveal || locked)}<div class="qres">${reveal ? verdictHTML(p, q, pick) : ""}</div></div>`;
}
// 从答题框读出作答
function readPick(box, p, q) {
  const u = qui(p, q);
  if (u === "multi") { const a = [...box.querySelectorAll("[data-multi].picked")].map(b => +b.dataset.multi); return a.length ? multiOrder(a) : undefined; }
  if (u === "fill" || u === "num") { const v = box.querySelector(".a-text")?.value.trim(); return v || undefined; }
  if (u === "journal") {
    const j = { debit: [], credit: [] };
    box.querySelectorAll(".j-in").forEach(el => { const r = (j[el.dataset.side][+el.dataset.i] ||= { acct: "", amt: "" }); r[el.dataset.f] = el.value.trim(); });
    for (const k of ["debit", "credit"]) j[k] = j[k].filter(r => r && (r.acct || r.amt));
    return j.debit.length || j.credit.length ? j : undefined;
  }
  if (u === "essay" || u === "self") { const t = box.querySelector(".a-essay")?.value.trim() || ""; return t ? { text: t, self: null } : undefined; }
  return undefined;
}
function addJournalRow(box) {
  const rows = box.querySelectorAll(".jin-row"); const n = rows.length;
  const row = rows[n - 1].cloneNode(true); row.querySelectorAll("input").forEach(i => { i.value = ""; i.dataset.i = n; });
  rows[n - 1].after(row);
}
// 当场判分：每个页面容器各自绑定一次（页面重绘时整个容器换掉，不会累积监听）
function bindInstant(root, p, find, onAnswer) {
  const finish = (box, q, pick, pt) => {
    const tmp = document.createElement("div");
    tmp.innerHTML = qHTML(p, q, { pick, mode: "instant", locked: true, num: box.dataset.num, compact: box.classList.contains("compact") });
    const nb = tmp.firstElementChild; box.replaceWith(nb); renderMath(nb);
    const sc = grade(p, q, pick);
    if (sc == null) { nb.dataset.pending = JSON.stringify(pick ?? { text: "", self: null }); playSound("click"); }
    else { scoreSound(sc); onAnswer(q, pick, sc); if (typeof pick === "number" && nb.querySelector("[data-pick]")) answerFx(nb, pick, sc >= 1, pt); }
  };
  root.addEventListener("click", e => {
    const box = e.target.closest(".qbox[data-mode=instant]"); if (!box) return;
    const q = find(box.dataset.qid); if (!q) return;
    const t = e.target;
    if (t.closest(".j-add")) { playSound("click"); return addJournalRow(box); }
    const mb = t.closest("[data-multi]"); if (mb && !mb.disabled) { playSound("click"); return mb.classList.toggle("picked"); }
    const pb = t.closest("[data-pick]");
    if (pb && !pb.disabled) return finish(box, q, +pb.dataset.pick, { x: e.clientX, y: e.clientY });
    if (t.closest(".q-submit")) { const pick = readPick(box, p, q); if (pick === undefined) return toast("请先作答"); return finish(box, q, pick); }
    if (t.closest(".self-show")) return finish(box, q, { text: "", self: null });
    if (t.closest(".self-ok, .self-ng, .rubric-go")) {
      const pend = JSON.parse(box.dataset.pending || '{"text":""}');
      let self = t.closest(".self-ok") ? 1 : 0;
      if (t.closest(".rubric-go")) { const cs = box.querySelectorAll("[data-r]"); self = [...cs].filter(c => c.checked).length / cs.length; }
      return finish(box, q, { text: pend.text || "", self });
    }
  });
  root.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.classList.contains("a-text")) e.target.closest(".qbox").querySelector(".q-submit")?.click(); });
}

// ---------- 阅读位置（打开 App 自动回到上次的地方）----------
const POS_KEY = "zw_last";
const posUrl = pos => pos.hash + (pos.point && pos.hash.startsWith("#/c/") ? "/" + pos.point : "");
function lastPos() {
  let a = null; try { a = JSON.parse(localStorage.getItem(POS_KEY) || "null"); } catch {}
  const b = get("lpos")?.data;
  return [a, b].filter(Boolean).sort((x, y) => y.at - x.at)[0] || null;
}
function savePos(hash, point) {
  const prev = lastPos() || {};
  const pid = (hash.match(/^#\/(?:p|c|prac|exam|wrong)\/([^/]+)/) || [])[1];
  const proj = { ...(prev.proj || {}) }; if (pid && get(pid)) proj[pid] = { hash, point: point || "", at: Date.now() };
  const pos = { hash, point: point || "", at: Date.now(), proj };
  try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch {}
  const c0 = store.ctx(); // 定时器触发时仍用安排时的账号代次（换过账号就写不进去，onCancel 也会清掉定时器）
  clearTimeout(savePos.t); savePos.t = setTimeout(() => put("lpos", "lpos", pos, 15000, c0), 1500);
}
// before：只清掉这个时间之前记下的位置（之后在别的设备上新学到的位置保留）
function forgetProjectPos(pid, before = Infinity) {
  const pos = lastPos(); if (!pos) return;
  let hit = false;
  const pp = pos.proj?.[pid];
  if (pp && (pp.at || 0) < before) { delete pos.proj[pid]; hit = true; }
  if (pos.hash.includes("/" + pid) && (pos.at || 0) < before) { pos.hash = "#/"; pos.point = ""; hit = true; }
  if (!hit) return;
  pos.at = Date.now();
  try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch {}
  put("lpos", "lpos", pos);
}

// ---------- 线条图标（设计走查 8：2px 线条、颜色跟文字） ----------
const svg = (d, w = 18) => `<svg class="ic" viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  star: svg('<path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/>'),
  starOn: svg('<path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" fill="currentColor"/>'),
  up: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  down: svg('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>', 22),
  // 空首页插图：学士帽（主题色线条）
  cap: '<svg class="empty-ill" viewBox="0 0 120 100" width="120" height="100" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M60 12 14 32l46 20 46-20z"/><path d="M32 40v18c0 7 13 13 28 13s28-6 28-13V40"/><path d="M106 32v22"/><circle cx="106" cy="58" r="3" fill="currentColor"/><path d="M38 86h44" opacity=".45"/></svg>',
};
// ---------- 页面框架 ----------
const view = () => $("#view");
// 每次渲染换一个新的页面容器：旧容器上的监听器随之丢弃
function render(html) {
  const pg = document.createElement("div"); pg.className = "page"; fill(pg, html); view().replaceChildren(pg);
  renderMath(pg); runFx(pg); return pg;
}
// 下一次 render 后要做的动效：换题淡入（#qwrap）、完成星点（#128）
let fxNext = null;
const fxSlide = dir => { fxNext = { slide: dir }; };
const fxBurst = sel => { fxNext = { burst: sel }; };
function runFx(pg) {
  const f = fxNext; fxNext = null; if (!f) return;
  if (f.slide) slideIn(pg.querySelector("#qwrap"), f.slide);
  if (f.burst) requestAnimationFrame(() => starBurst(pg.querySelector(f.burst)));
}
// 整页重画（不换容器）时也要带上二级页顶部
function fill(pg, html) { pg.innerHTML = barTop() + html; const bk = pg.querySelector("#back"); if (bk) bk.onclick = () => { location.hash = pageBar.back; }; }
// 顶层页面（学习、设置）不显示页名，内容从顶部开始；二级页面用共用的二级页顶部（shared/ui.js subTopHTML）：
// 左上角返回图标 + 同一行页名，项目页的 ⋯（项目设置）跟在页名这一行的右边，右上角是 ☰。
// 返回图标去上一级页面（back），和以前一样；setBar 先记下，下一次 render 时放在页面最上面。
let pageBar = { title: "知万物", back: null, more: null };
function setBar(title, back, more) {
  pageBar = { title, back: back || null, more: more || null };
  document.title = back ? `${title} · 知万物` : "知万物";
  document.body.classList.toggle("no-bar", !back);
  closeMenu();
}
const barTop = () => !pageBar.back ? "" : subTopHTML(pageBar.title)
  .replace('class="ui-back"', 'id="back" class="ui-back"')
  .replace(/<\/div>$/, pageBar.more ? `<a id="bar-more" class="sub-more" data-press="icon" href="${esc(pageBar.more)}" aria-label="项目设置">${IC.gear}</a></div>` : "</div>");
// ---------- 右上角 ☰ 菜单：字号、音效音量 ----------
// 外壳用共用的 ☰ 菜单（shared/ui.js，#43、#108）：从 ☰ 展开、点遮罩或系统返回收起；里面的选项还是知万物自己的
let menuL = null;
function closeMenu() { if (menuL) { const L = menuL; menuL = null; L.close(); } }
function openMenu() {
  if (menuL) return closeMenu();
  const L = openUIMenu({ anchor: $("#menu"), label: "菜单", onClose: () => { if (menuL === L) menuL = null; }, content: `<div class="menu-card">
    <div class="ui-field"><div class="ui-field-label">字号</div>${segHTML("m-size", sizeLevel(), SIZES, "字号")}</div>
    <div class="ui-field">${sliderHTML({ id: "snd", label: "音量", value: soundVolume() })}</div></div>` });
  if (!L) return;
  menuL = L; L.el.id = "menu-pop"; const m = L.el;
  // 和设置里的「显示」「声音」是同一份设置：在菜单里改，正开着的那一页也跟着变
  bindSeg($("#m-size", m), v => { setSize(+v); playSound("click"); refreshPrefPage(); });
  bindSlider(m, "snd", v => { setVolume(v); refreshPrefPage(); });
  $("#snd", m).onchange = () => playSound("correct");
}
$("#menu").onclick = openMenu;
// ---------- 卡片左右滑：左滑下一张、右滑上一张（和刷题 App 一致）----------
const swipeFns = new WeakMap();
const swipeOn = (el, fn) => { el.dataset.swipe = "1"; swipeFns.set(el, fn); };
(function swipe() {
  let x0 = null, y0 = 0, t0 = 0, el = null;
  document.addEventListener("touchstart", e => {
    // 手指落在题目下方空白处（页面容器以外）时，按整页处理；弹窗、菜单、底部导航不算
    const tg = e.target;
    el = e.touches.length !== 1 || tg.closest("input,textarea,select,.ui-mask,#menu-pop,#tabs,.ui-subtop,.ui-back,#menu") ? null
      : tg.closest("[data-swipe]") || (tg === document.body || tg === document.documentElement || tg.id === "view" ? $("#view > .page[data-swipe]") : null);
    if (!el) { x0 = null; return; }
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
  }, { passive: true });
  document.addEventListener("touchend", e => {
    if (x0 == null || !el || window.getSelection()?.isCollapsed === false) { x0 = null; return; }
    const t = e.changedTouches[0]; const dx = t.clientX - x0, dy = t.clientY - y0; x0 = null;
    if (Math.abs(dx) < 60 || Math.abs(dy) > Math.abs(dx) * 0.7 || Date.now() - t0 > 800) return;
    swipeFns.get(el)?.(dx < 0 ? 1 : -1);
  }, { passive: true });
})();
function setTab(t) { document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
// 确认框、输入框（设计走查 1～3）：用共用的底部弹层 openSheet，从下往上滑出，下滑、点遮罩、返回键都能关（算取消）；
// 换页时共用层会自己关掉；已经有弹层开着时不再开新的（返回取消）。危险操作的主按钮是红色（.zw-ask .o.red）。
// 弹层打开时记下账号代次；关闭时账号代次变了，一律按「取消」返回（账号切换时 onCancel 也会直接关掉所有弹层）
const ctxSame = (a, b) => a.owner === b.owner && a.epoch === b.epoch;
function askSheet(title, body, okText, danger, read, history = true) {
  const c0 = store.ctx();
  return new Promise(res => {
    if (layerOpen()) return res(null);
    let v = null;
    const L = openSheet({ title, label: title, cls: "zw-ask", history, content: `${body}<button class="o${danger ? " red" : ""}" data-press="primary">${esc(okText)}</button><button class="ghost c" data-press="secondary">取消</button>`,
      onClose: () => res(ctxSame(c0, store.ctx()) ? v : null) });
    const ok = () => { v = read(L.el); if (v === undefined) return; L.close(); };
    L.el.querySelector(".o").onclick = ok; L.el.querySelector(".c").onclick = () => L.close();
    const inp = L.el.querySelector(".pi");
    if (inp) { inp.onkeydown = e => { if (e.key === "Enter") ok(); }; setTimeout(() => { if (inp.isConnected) { inp.focus(); inp.select(); } }, 340); }
  });
}
async function confirmBox(title, msg, okText = "确定", cancelText = "取消", danger, history = true) {
  return (await askSheet(title, msg ? `<p class="zw-ask-msg">${esc(msg).replace(/\n/g, "<br>")}</p>` : "", okText, danger, () => true, history)) === true;
}
const closeModals = () => closeAllLayers();
function promptBox(title, value = "", placeholder = "") {
  return askSheet(title, `<input class="pi" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off">`, "确定", false, el => el.querySelector(".pi").value.trim() || undefined);
}
function download(name, text) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
const bar = (label, done, total) => { const pct = total ? Math.round(done / total * 100) : 0; return `<div class="pbar"><div class="pbar-l"><span>${label}</span><b>${done}/${total}</b></div><div class="deck-bar"><div style="width:${pct}%"></div></div></div>`; };

// 离开页面前的确认（编辑未保存、考试中）
let guard = null; // (目标地址) => 提示文字 | null
let curHash = location.hash;

// ---------- 学习进度 ----------
function progressOf(pid) {
  const cs = chaptersOf(pid), st = statOf(pid);
  const pts = cs.flatMap(c => pointsOf(c.id));
  const qm = questionsOf(pid); const ans = [...qm.keys()].filter(id => qrec(pid, id)?.seen);
  const pracCh = cs.filter(c => practiceOf(c).length);
  return {
    seen: pts.filter(k => st.seen[k.id]).length, points: pts.length,
    pracDone: pracCh.filter(c => st.prac[c.id]).length, pracTotal: pracCh.length,
    mastered: ans.filter(id => mastered(qrec(pid, id))).length, questions: qm.size,
    done: cs.filter(c => st.done[c.id]).length, chapters: cs.length,
    wrong: [...qm.keys()].filter(id => isWrongOpen(qrec(pid, id))).length,
  };
}
function posLabel(pid, pos) {
  if (!pos) return "";
  const h = pos.hash.split("/");
  if (h[1] === "exam") return "模拟考试";
  if (h[1] === "wrong") return "错题本";
  const c = h[1] === "c" || h[1] === "prac" ? get(h[3]) : null;
  if (h[1] === "prac" && h[3] === "wrong") return "错题练习";
  if (!c) return "章节目录";
  const k = pos.point ? get(pos.point) : null;
  const i = chaptersOf(pid).findIndex(x => x.id === c.id) + 1;
  return h[1] === "prac" ? `第${i}章 课后练习` : `第${i}章 ${c.data.title}${k ? " · " + k.data.title : ""}`;
}

// ---------- 首页：学习项目列表 ----------
function homeView() {
  setBar("知万物"); setTab("home");
  const ps = projects(); const last = lastPos();
  const pg = render(`
    ${ps.length ? ps.map(p => {
      const pr = progressOf(p.id); const lp = last?.proj?.[p.id];
      return `<div class="card proj">${genBanner(p.id)}
        <a class="proj-main" href="#/p/${p.id}">
          <h3>${esc(p.data.name)}</h3>
          <div class="muted">${esc(p.data.exam || "")}${p.data.exam ? " · " : ""}${pr.chapters} 章 · 学完 ${pr.done} 章 · 知识点已读 ${pr.seen}/${pr.points}</div>
          <div class="deck-bar"><div style="width:${pr.points ? Math.round(pr.seen / pr.points * 100) : 0}%"></div></div>
        </a>
        ${pr.chapters ? `<a class="btn cont" href="${esc(lp ? posUrl(lp) : `#/p/${p.id}`)}">${lp ? (posLabel(p.id, lp) === "章节目录" ? "继续学习" : `继续学习：${esc(posLabel(p.id, lp))}`) : "开始学习"} ›</a>` : `<a class="btn secondary cont" href="#/pm/${p.id}">导入内容 ›</a>`}
        <div class="quick"><a href="#/p/${p.id}">章节目录</a><a href="#/exam/${p.id}">模拟考试</a><a href="#/wrong/${p.id}">错题本${pr.wrong ? ` <b>${pr.wrong}</b>` : ""}</a><a href="#/pm/${p.id}">项目设置</a></div>
      </div>`;
    }).join("") + `<div class="row" style="margin-top:8px"><button id="new-p" class="secondary">${IC.plus}新建学习项目</button><button id="imp" class="secondary">导入项目</button></div>
    ${ps.some(p => p.id === DEMO_ID) ? "" : `<button id="demo" class="ghost" style="width:100%;margin-top:8px">添加示例项目</button>`}`
    // 设计走查 9：没有项目时，插图 + 标题 + 通栏主按钮「新建学习项目」+ 下排两个次按钮
    : `<div class="empty-home">${IC.cap}<h2>暂无学习项目</h2><button id="new-p" class="big">${IC.plus}新建学习项目</button><div class="row"><button id="imp" class="secondary">导入项目</button><button id="demo" class="secondary">添加示例项目</button></div></div>`}`);
  $("#new-p", pg).onclick = async () => { const c = store.ctx(); const name = await promptBox("新建学习项目", "", "学习项目名称"); if (!name) return; const id = "lp-" + sid(); if (!(await put("lp", id, { name, exam: "", qtypes: DEFAULT_QTYPES, order: ps.length }, undefined, c))) return; location.hash = `#/pm/${id}`; };
  $("#imp", pg).onclick = () => { location.hash = "#/import"; };
  refreshGenJobs().then(changed => { if (changed && pg.isConnected && !guard) route(true); });
  $("#demo", pg)?.addEventListener("click", async () => { const plan = planImport(DEMO, { pid: DEMO_ID }); if (plan.errors.length) return toast(plan.errors[0], 5000); await applyImport(plan); toast("已添加示例项目"); location.hash = `#/p/${DEMO_ID}`; });
}

// ---------- 学习项目：进度 + 章节目录 + 模拟考 / 错题本 ----------
function projectView(pid) {
  const p = get(pid); if (!p) return homeView();
  setBar(p.data.name, "#/", `#/pm/${pid}`); setTab("home");
  const cs = chaptersOf(pid), st = statOf(pid), pr = progressOf(pid);
  const ex = activeExam(pid);
  const pg = render(`${genBanner(pid)}
    ${p.data.desc ? `<div class="card md">${md(p.data.desc)}</div>` : ""}
    ${cs.length ? `<div class="card">${bar("知识点已读", pr.seen, pr.points)}${bar("课后练习完成", pr.pracDone, pr.pracTotal)}${bar("已掌握题目", pr.mastered, pr.questions)}</div>
    <div class="row quick-row"><a class="btn" href="#/exam/${pid}">${ex ? "继续考试" : "模拟考试"}</a><a class="btn secondary" href="#/wrong/${pid}">错题本${pr.wrong ? `（${pr.wrong}）` : ""}</a></div>
    <div class="section-title">章节</div>
    <div class="card chap-list">${cs.map((c, i) => {
      const ks = pointsOf(c.id), seen = ks.filter(k => st.seen[k.id]).length, prc = st.prac[c.id], done = st.done[c.id];
      return `<a class="chap" href="#/c/${pid}/${c.id}">
        <span class="chap-no ${done ? "done" : ""}">${done ? "✓" : i + 1}</span>
        <span class="grow"><b>${esc(c.data.title)}</b><span class="muted">知识点 ${seen}/${ks.length} 已读${practiceOf(c).length ? ` · 练习 ${prc ? `${fmtScore(prc.last)}/${prc.total}` : "未完成"}` : ""}${done ? " · 已完成" : ""}</span></span><span class="muted">›</span></a>`;
    }).join("")}</div>` : `<div class="empty">暂无章节<br><a href="#/pm/${pid}">导入内容 ›</a></div>`}`);
  savePos(`#/p/${pid}`);
  refreshGenJobs().then(changed => { if (changed && pg.isConnected && !guard) route(true); });
}

// ---------- 章节阅读 ----------
let readObs = null;
const editMode = () => sessionStorage.getItem("zw_edit") === "1";
function chapterView(pid, cid, focus) {
  const p = get(pid), c = get(cid); if (!p || !c || c.data.projectId !== pid) return projectView(pid);
  const cs = chaptersOf(pid), i = cs.findIndex(x => x.id === cid), next = cs[i + 1];
  setBar(`${i + 1}. ${c.data.title}`, `#/p/${pid}`, `#/pm/${pid}`); setTab("home");
  const ks = pointsOf(cid), prac = practiceOf(c), st = statOf(pid), ed = editMode();
  const qmap = new Map(); ks.forEach(k => (k.data.quiz || []).forEach(q => qmap.set(q.id, q)));
  const miniDone = [...qmap.keys()].filter(id => st.mini[id] !== undefined).length;
  let cur = focus || "";
  const pg = render(`
    ${ed ? `<div class="edit-banner"><span>编辑模式</span><button class="small" id="ed-off">完成</button></div>` : ""}
    ${c.data.intro ? `<div class="chap-intro md">${md(c.data.intro)}</div>` : ""}
    ${ks.map((k, j) => `<section class="point" id="k-${esc(k.id)}" data-k="${esc(k.id)}">
      <h2>${i + 1}.${j + 1} ${esc(k.data.title)}${st.seen[k.id] ? ` <span class="seen">已读</span>` : ""}</h2>
      ${k.data.flag ? `<div class="tag bad" style="margin-bottom:6px">已标记有误</div>` : ""}
      ${ed ? `<div class="ed-row"><a class="btn small secondary" href="#/k/${pid}/${k.id}">修改</a><button class="small ghost" data-mv="${j}" data-d="-1" ${j ? "" : "disabled"}>上移</button><button class="small ghost" data-mv="${j}" data-d="1" ${j < ks.length - 1 ? "" : "disabled"}>下移</button><button class="small ghost" data-regen="${esc(k.id)}" ${k.data.gen?.pending ? "disabled" : ""}>重新生成</button><button class="small danger" data-delk="${k.id}">删除</button></div>` : ""}
      ${k.data.gen?.pending ? `<div class="muted gen-pending">生成中…</div>` : `<div class="md body">${md(k.data.body)}</div>`}
      ${(k.data.quiz || []).length ? `<div class="mini-quiz" data-mk="${esc(k.id)}"></div>` : ""}
    </section>`).join("") || `<div class="empty">暂无知识点</div>`}
    <div class="chap-end">
      ${miniDone ? `<button class="ghost" id="redo-mini">重做小练习</button>` : ""}
      <button class="${st.done[cid] ? "secondary" : "ghost"}" id="mark-done">${st.done[cid] ? "✓ 已完成" : "标记为已完成"}</button>
      ${prac.length ? `<button id="go-prac" class="big">课后练习（${prac.length} 题）</button>` : ""}
      ${next ? `<a class="btn secondary" href="#/c/${pid}/${next.id}">下一章：${esc(next.data.title)} ›</a>` : `<a class="btn secondary" href="#/p/${pid}">返回目录</a>`}
      ${ed ? `<div class="row"><a class="btn secondary" href="#/k/${pid}/new-${cid}">＋ 添加知识点</a><a class="btn secondary" href="#/ce/${pid}/${cid}">编辑课后练习</a></div><button class="ghost" id="regen-prac" ${c.data.gen?.pracPending ? "disabled" : ""}>重新生成课后练习</button>` : `<button class="ghost" id="ed-on">管理本章内容（修改、添加、排序）</button>`}
    </div>`);
  // 小练习：一题一张卡，左滑下一张、右滑上一张
  const miniIdx = new Map();
  const drawMini = box => {
    const k = get(box.dataset.mk), qs = k?.data.quiz || []; if (!qs.length) return;
    const s = statOf(pid), i = Math.min(miniIdx.get(k.id) || 0, qs.length - 1), q = qs[i];
    box.innerHTML = `<div class="mini-title"><span>小练习</span>${qs.length > 1 ? `<span class="mini-nav"><button class="small ghost" data-mn="-1" ${i ? "" : "disabled"} aria-label="上一题">‹</button><span>${i + 1}/${qs.length}</span><button class="small ghost" data-mn="1" ${i < qs.length - 1 ? "" : "disabled"} aria-label="下一题">›</button></span>` : ""}</div>
      ${qHTML(p, q, { compact: true, pick: s.mini[q.id], locked: s.mini[q.id] !== undefined })}`;
    renderMath(box);
  };
  const miniGo = (box, d) => { const k = get(box.dataset.mk), n = (k?.data.quiz || []).length; const i = (miniIdx.get(k.id) || 0) + d; if (i < 0 || i >= n) return; miniIdx.set(k.id, i); playSound("navigate"); drawMini(box); slideIn(box.querySelector(".qbox"), d); };
  pg.querySelectorAll(".mini-quiz").forEach(box => { drawMini(box); swipeOn(box, d => miniGo(box, d)); box.addEventListener("click", e => { const b = e.target.closest("[data-mn]"); if (b) miniGo(box, +b.dataset.mn); }); });
  bindInstant(pg, p, id => qmap.get(id), (q, pick, sc) => { const s = statOf(pid); s.mini[q.id] = pick; saveStat(pid, s, 8000); recordQ(pid, q, sc); });
  $("#redo-mini", pg)?.addEventListener("click", () => { const s = statOf(pid); for (const id of qmap.keys()) delete s.mini[id]; saveStat(pid, s); chapterView(pid, cid, cur); });
  $("#mark-done", pg).onclick = () => { const s = statOf(pid); if (s.done[cid]) { delete s.done[cid]; playSound("click"); } else { s.done[cid] = Date.now(); playSound("done"); fxBurst("#mark-done"); } saveStat(pid, s); chapterView(pid, cid, cur); };
  $("#go-prac", pg)?.addEventListener("click", () => { location.hash = `#/prac/${pid}/${cid}`; });
  $("#ed-on", pg)?.addEventListener("click", () => { sessionStorage.setItem("zw_edit", "1"); chapterView(pid, cid, cur); });
  $("#ed-off", pg)?.addEventListener("click", () => { sessionStorage.removeItem("zw_edit"); chapterView(pid, cid, cur); });
  pg.querySelectorAll("[data-mv]").forEach(b => b.onclick = () => { const j = +b.dataset.mv, d = +b.dataset.d; const list = ks.slice(); [list[j], list[j + d]] = [list[j + d], list[j]]; writeBatch(list.map((k, n) => ({ kind: "lk", id: k.id, data: { ...k.data, order: n } }))); chapterView(pid, cid, ks[j].id); });
  pg.querySelectorAll("[data-regen]").forEach(b => b.onclick = async () => { const k = get(b.dataset.regen); if (!k || !await confirmBox("重新生成", `重新生成「${k.data.title}」的讲解和小题，现有内容将被替换。`, "重新生成", "取消")) return; if (await regen(pid, { pointId: k.id })) chapterView(pid, cid, cur); });
  $("#regen-prac", pg)?.addEventListener("click", async () => { if (!await confirmBox("重新生成课后练习", "现有课后练习将被替换。", "重新生成", "取消")) return; if (await regen(pid, { chapterId: cid })) chapterView(pid, cid, cur); });
  pg.querySelectorAll("[data-delk]").forEach(b => b.onclick = async () => { const c = store.ctx(); const k = get(b.dataset.delk); if (!await confirmBox("删除知识点", `确定删除「${k.data.title}」？`, "删除", "取消", true)) return; if (await remove([k.id], c)) chapterView(pid, cid); });
  // 读到哪：知识点在屏幕中部停留 1.5 秒算已读，并记住位置
  readObs?.disconnect();
  const timers = new Map();
  const save = () => savePos(`#/c/${pid}/${cid}`, cur);
  const markSeen = kid => { if (!pg.isConnected) return; const s = statOf(pid); if (s.seen[kid]) return; s.seen[kid] = Date.now(); saveStat(pid, s, 8000); pg.querySelector(`#k-${CSS.escape(kid)} h2`)?.insertAdjacentHTML("beforeend", ` <span class="seen">已读</span>`); };
  readObs = new IntersectionObserver(es => {
    for (const e of es) {
      const kid = e.target.dataset.k;
      if (e.isIntersecting) { if (kid !== cur) { cur = kid; save(); } if (!timers.has(kid)) { const c0 = store.ctx(); timers.set(kid, setTimeout(() => inCtx(c0, () => markSeen(kid)), 1500)); } }
      else { clearTimeout(timers.get(kid)); timers.delete(kid); }
    }
  }, { rootMargin: "-35% 0px -45% 0px" });
  pg.querySelectorAll(".point").forEach(s => readObs.observe(s));
  save();
  if (focus) requestAnimationFrame(() => { const el = document.getElementById("k-" + focus); if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 60); });
}

// ---------- 课后练习（也用于「只练错题」）：一题一页，马上判分 ----------
let P = null; // { pid, key, qids, sig, idx, ans, recorded }
const practiceKey = (pid, key) => `zw_prac_${pid}_${key}`;
const qsig = q => hash(JSON.stringify(q));
function practicePool(pid, key) {
  if (key === "wrong") { let ids = []; try { ids = JSON.parse(sessionStorage.getItem("zw_wrongset_" + pid) || "[]"); } catch {} const qm = questionsOf(pid); return ids.map(id => qm.get(id)?.q).filter(Boolean); }
  const c = get(key); return c && c.data.projectId === pid ? practiceOf(c) : null;
}
function practiceView(pid, key, restart) {
  const p = get(pid); let qs = practicePool(pid, key);
  if (!p || !qs) return projectView(pid);
  let saved = null; try { saved = JSON.parse(localStorage.getItem(practiceKey(pid, key)) || "null"); } catch {}
  // 错题练习：题目列表以开始时记下的为准
  if (key === "wrong") { const qm = questionsOf(pid); const ids = (P?.pid === pid && P.key === "wrong" ? P : saved)?.qids; if (!restart && ids?.length) qs = ids.map(id => qm.get(id)?.q).filter(Boolean); }
  const qm = new Map(qs.map(q => [q.id, q]));
  // 校验：题目都还在、内容没改过，才接着上次的练习
  const valid = s => s && s.pid === pid && s.key === key && s.qids?.length && s.qids.every((id, i) => qm.has(id) && qsig(qm.get(id)) === s.sig?.[i]);
  if (!valid(P) || restart) {
    if (!restart && valid(saved)) P = saved;
    else {
      if (!restart && (saved || (P?.pid === pid && P.key === key))) toast("内容已更新，练习已重置");
      if (!qs.length) { toast("暂无题目"); return projectView(pid); }
      P = { pid, key, qids: qs.map(q => q.id), sig: qs.map(qsig), idx: 0, ans: {} };
    }
  }
  const saveP = () => { try { localStorage.setItem(practiceKey(pid, key), JSON.stringify(P)); } catch {} };
  saveP();
  const title = key === "wrong" ? "错题练习" : `课后练习 · ${get(key).data.title}`;
  const back = key === "wrong" ? `#/wrong/${pid}` : `#/c/${pid}/${key}`;
  setBar(title, back);
  savePos(`#/prac/${pid}/${key}`);
  if (P.idx >= P.qids.length) return practiceDone(p, key, qm, back);
  document.body.classList.add("busy");
  const q = qm.get(P.qids[P.idx]); const pick = P.ans[q.id]; const answered = pick !== undefined;
  const pg = render(`
    <div class="progress"><div style="width:${P.idx / P.qids.length * 100}%"></div></div>
    <div id="qwrap">${qHTML(p, q, { pick, locked: answered, num: `第 ${P.idx + 1}/${P.qids.length} 题` })}</div>
    <div class="study-actions"><div class="row">
      <button class="ghost" id="prev" ${P.idx ? "" : "disabled"}>上一题</button>
      <button id="next" ${answered ? "" : "disabled"}>${P.idx + 1 < P.qids.length ? "下一题" : "看结果"}</button></div></div>`);
  bindInstant($("#qwrap", pg), p, id => qm.get(id), (q, pick, sc) => {
    P.ans[q.id] = pick; saveP();
    recordQ(pid, q, sc);
    $("#next", pg).disabled = false;
  });
  $("#prev", pg).onclick = () => { playSound("navigate"); P.idx--; saveP(); fxSlide(-1); practiceView(pid, key); };
  $("#next", pg).onclick = () => { playSound("navigate"); P.idx++; saveP(); window.scrollTo(0, 0); fxSlide(1); practiceView(pid, key); };
  swipeOn(pg, d => { if (d < 0) { if (P.idx) $("#prev", pg).click(); } else if ($("#next", pg).disabled) toast("请先作答"); else $("#next", pg).click(); });
}
function practiceDone(p, key, qm, back) {
  const pid = p.id;
  const res = P.qids.map(id => ({ q: qm.get(id), pick: P.ans[id] })).filter(r => r.q);
  const score = res.reduce((s, r) => s + (grade(p, r.q, r.pick) || 0), 0);
  if (!P.recorded) {
    P.recorded = true; playSound("done"); fxBurst(".done-big"); try { localStorage.setItem(practiceKey(pid, key), JSON.stringify(P)); } catch {}
    if (key !== "wrong") {
      const s = statOf(pid); const old = s.prac[key];
      s.prac[key] = { last: score, total: res.length, best: Math.max(score, old?.best || 0), at: Date.now() };
      saveStat(pid, s);
    }
  }
  const cs = chaptersOf(pid), next = key !== "wrong" && cs[cs.findIndex(x => x.id === key) + 1];
  document.body.classList.remove("busy");
  const pg = render(`
    <div class="done-big">${score === res.length ? "🎉" : "📝"}</div>
    <h2 style="text-align:center;margin:6px 0">${fmtScore(score)} / ${res.length}</h2>
    <div class="muted" style="text-align:center">${key === "wrong" ? "错题练习" : "课后练习 · " + esc(get(key).data.title)}</div>
    ${resultList(p, res)}
    <div class="row" style="margin-top:14px"><button class="ghost" id="again">重新练习</button>${next ? `<a class="btn" href="#/c/${pid}/${next.id}">下一章 ›</a>` : `<a class="btn" href="${back}">返回</a>`}</div>`);
  $("#again", pg).onclick = () => { localStorage.removeItem(practiceKey(pid, key)); P = null; practiceView(pid, key, true); };
}
// 结果列表：每题对错，点开看原题、你的答案、正确答案和解析
function resultList(p, res, opts = {}) {
  return `<div class="card res-list">${res.map((r, i) => {
    const sc = grade(p, r.q, r.pick); const cls = sc == null ? "pend" : sc === 1 ? "ok" : sc > 0 ? "part" : "bad";
    return `<details class="res ${cls}" data-i="${i}"><summary><span class="mark">${{ ok: "✓", bad: "✗", part: "△", pend: "?" }[cls]}</span> 第 ${i + 1} 题 <span class="muted">${esc(plain(r.q.q).slice(0, 26))}</span>${opts.marks?.[r.q.id] ? ` <span class="tag">待检查</span>` : ""}${sc == null ? ` <span class="tag">待自评</span>` : ""}</summary>
      <div class="q-text md">${md(r.q.q)}</div>
      ${["choice", "multi"].includes(qui(p, r.q)) ? `<ol class="opt-list" type="A">${r.q.options.map(o => `<li>${inline(o)}</li>`).join("")}</ol>` : ""}
      <div class="ans"><span class="muted">你的答案：</span>${pickHTML(p, r.q, r.pick)}</div>
      ${sc == null ? (opts.selfGrade ? `<div class="self-box" data-qid="${esc(r.q.id)}">${selfGradeHTML(p, r.q)}</div>` : "") : verdictHTML(p, r.q, r.pick)}</details>`;
  }).join("")}</div>`;
}

// ---------- 模拟考 ----------
// 计时和页面无关：全局每秒检查一次所有进行中的限时考试，到点自动交卷（切到答题卡、回到前台都一样）
function activeExam(pid) { const ex = get("lex_" + pid)?.data; return ex && !ex.submitted ? ex : null; }
function tickExams() {
  for (const it of all("lex")) {
    const ex = it.data; if (ex.submitted || !ex.deadline) continue;
    if (Date.now() >= ex.deadline) submitExam(it.id.slice(4), "timeout");
  }
  const el = $("#exam-clock"); if (!el) return;
  const ex = activeExam(el.dataset.pid); if (!ex) return;
  el.textContent = ex.deadline ? `剩余 ${fmtTime((ex.deadline - Date.now()) / 1000)}` : `用时 ${fmtTime((Date.now() - ex.startedAt) / 1000)}`;
  el.classList.toggle("warn", !!ex.deadline && ex.deadline - Date.now() < 60000);
}
const answeredCount = (p, ex) => ex.qs.filter(q => hasAnswer(p, q, ex.ans[q.id])).length;
const markCount = ex => ex.qs.filter(q => ex.marks?.[q.id]).length;
function examStatus(p, ex, pid) {
  return `<div class="exam-status"><span>第 ${ex.idx + 1}/${ex.qs.length} 题</span><span>已答 <b id="es-ans">${answeredCount(p, ex)}</b></span><span>待检查 <b id="es-mark">${markCount(ex)}</b></span><span id="exam-clock" data-pid="${esc(pid)}"></span></div>
    <div class="progress"><div id="es-bar" style="width:${answeredCount(p, ex) / ex.qs.length * 100}%"></div></div>`;
}
function examView(pid, sub, hid) {
  const p = get(pid); if (!p) return homeView();
  setBar("模拟考试", `#/p/${pid}`); setTab("home");
  if (sub === "h") { const h = get(`lexh_${pid}_${hid}`)?.data; return h ? examResult(p, h) : examSetup(p); }
  const it = get("lex_" + pid); const ex = it?.data ? clone(it.data) : null;
  if (!ex || (ex.submitted && sub !== "result")) return examSetup(p, ex);
  savePos(`#/exam/${pid}`);
  if (ex.submitted) return examResult(p, ex);
  if (ex.deadline && Date.now() >= ex.deadline) { submitExam(pid, "timeout"); return; }
  document.body.classList.add("busy");
  guard = to => (to.startsWith(`#/exam/${pid}`) ? null : "考试尚未交卷，离开后计时继续。");
  const saveEx = () => put("lex", "lex_" + pid, ex, 10000);
  if (sub === "sheet") {
    const pg = render(`${examStatus(p, ex, pid)}
      <div class="legend"><span><i class="lg cur"></i>当前</span><span><i class="lg ans"></i>已答</span><span><i class="lg"></i>未答</span><span><i class="lg flag"></i>待检查</span></div>
      <div class="sheet">${ex.qs.map((q, i) => `<a href="#/exam/${pid}" data-j="${i}" class="${i === ex.idx ? "cur " : ""}${hasAnswer(p, q, ex.ans[q.id]) ? "ans " : ""}${ex.marks?.[q.id] ? "flag" : ""}">${i + 1}</a>`).join("")}</div>
      <div class="study-actions"><div class="row"><a class="btn ghost" href="#/exam/${pid}">回到第 ${ex.idx + 1} 题</a><button id="submit">交卷</button></div></div>`);
    pg.querySelectorAll("[data-j]").forEach(a => a.onclick = () => { ex.idx = +a.dataset.j; saveEx(); });
    $("#submit", pg).onclick = () => askSubmit(p, pid);
    tickExams(); return;
  }
  const q = ex.qs[ex.idx], pick = ex.ans[q.id];
  const pg = render(`${examStatus(p, ex, pid)}
    <div id="qwrap">${qHTML(p, q, { pick, mode: "exam" })}</div>
    <div class="row exam-tools"><button class="small ${ex.marks?.[q.id] ? "" : "ghost"}" id="mark">${ex.marks?.[q.id] ? IC.starOn : IC.star}待检查</button><button class="small ghost" id="clear">清除答案</button></div>
    <div class="study-actions">
      <div class="row"><button class="ghost" id="prev" ${ex.idx ? "" : "disabled"}>上一题</button><a class="btn secondary" href="#/exam/${pid}/sheet">答题卡</a><button id="next">${ex.idx + 1 < ex.qs.length ? "下一题" : "交卷"}</button></div></div>`);
  tickExams();
  const box = $(".qbox", pg);
  // 作答后马上更新已答数、进度条
  const refresh = () => { const n = answeredCount(p, ex); $("#es-ans", pg).textContent = n; $("#es-mark", pg).textContent = markCount(ex); $("#es-bar", pg).style.width = n / ex.qs.length * 100 + "%"; };
  const setPick = v => { if (v === undefined) delete ex.ans[q.id]; else ex.ans[q.id] = v; saveEx(); refresh(); };
  box.addEventListener("click", e => {
    if (e.target.closest(".j-add")) { playSound("click"); return addJournalRow(box); }
    const m = e.target.closest("[data-multi]"); if (m) { playSound("click"); m.classList.toggle("picked"); return setPick(readPick(box, p, q)); }
    const b = e.target.closest("[data-pick]"); if (!b) return;
    playSound("click"); box.querySelectorAll("[data-pick]").forEach(x => x.classList.toggle("picked", x === b)); setPick(+b.dataset.pick);
  });
  box.addEventListener("input", () => setPick(readPick(box, p, q)));
  $("#mark", pg).onclick = () => { playSound("click"); ex.marks ||= {}; if (ex.marks[q.id]) delete ex.marks[q.id]; else ex.marks[q.id] = 1; saveEx(); examView(pid); };
  $("#clear", pg).onclick = () => { setPick(undefined); examView(pid); };
  $("#prev", pg).onclick = () => { playSound("navigate"); ex.idx--; saveEx(); window.scrollTo(0, 0); fxSlide(-1); examView(pid); };
  $("#next", pg).onclick = () => { playSound("navigate"); if (ex.idx + 1 < ex.qs.length) { ex.idx++; saveEx(); window.scrollTo(0, 0); fxSlide(1); examView(pid); } else location.hash = `#/exam/${pid}/sheet`; };
  swipeOn(pg, d => { if (d < 0) { if (ex.idx) $("#prev", pg).click(); } else $("#next", pg).click(); });
}
async function askSubmit(p, pid) {
  const ex = activeExam(pid); if (!ex) return;
  const left = ex.qs.length - answeredCount(p, ex), marks = markCount(ex);
  const msg = [left ? `未作答：${left} 题` : "", marks ? `待检查：${marks} 题` : ""].filter(Boolean).join("\n");
  if (await confirmBox("确认交卷", msg, "交卷", "取消")) submitExam(pid, "manual");
}
// 交卷只会生效一次：已交卷就什么也不做；自动交卷时关掉还开着的确认框
function submitExam(pid, reason) {
  const p = get(pid); const it = get("lex_" + pid);
  if (!p || !it || it.data.submitted) return;
  closeModals();
  const ex = clone(it.data);
  ex.score = ex.qs.reduce((s, q) => s + (grade(p, q, ex.ans[q.id]) || 0), 0);
  ex.submitted = true; ex.reason = reason; ex.self = {};
  ex.secs = Math.round((Math.min(Date.now(), ex.deadline || Infinity) - ex.startedAt) / 1000);
  const s = statOf(pid);
  s.exams = [...s.exams, { id: ex.id, at: Date.now(), score: ex.score, total: ex.qs.length, secs: ex.secs }];
  const progs = []; for (const q of ex.qs) { const sc = grade(p, q, ex.ans[q.id]); if (sc != null) progs.push(progEntry(pid, q, sc)); }
  // 试卷快照：最多保留 20 份
  const old = s.exams.slice(0, -20).map(e => `lexh_${pid}_${e.id}`); s.exams = s.exams.slice(-20);
  writeBatch([{ kind: "lex", id: "lex_" + pid, data: ex }, { kind: "lexh", id: `lexh_${pid}_${ex.id}`, data: ex }, { kind: "lst", id: "lst_" + pid, data: s }, ...progs], old);
  document.body.classList.remove("busy"); playSound("done"); fxBurst(".done-big");
  if (reason === "timeout") toast("时间到，已自动交卷", 3500);
  if (location.hash.startsWith(`#/exam/${pid}`) || reason === "manual") { guard = null; const target = `#/exam/${pid}/result`; if (location.hash === target) route(); else location.hash = target; }
}
function examResult(p, ex) {
  document.body.classList.remove("busy");
  const pid = p.id;
  const pickOf = (e, q) => (e.self?.[q.id] != null ? { text: e.ans[q.id]?.text || "", self: e.self[q.id] } : e.ans[q.id]);
  const res = ex.qs.map(q => ({ q, pick: pickOf(ex, q) }));
  const pending = res.filter(r => grade(p, r.q, r.pick) == null).length;
  const score = res.reduce((s, r) => s + (grade(p, r.q, r.pick) || 0), 0);
  const pct = Math.round(score / res.length * 100);
  const pg = render(`
    <div class="done-big">${pct >= 80 ? "🎉" : pct >= 60 ? "👍" : "📝"}</div>
    <h2 style="text-align:center;margin:6px 0">${fmtScore(score)} / ${res.length}（${pct}%）</h2>
    <div class="muted" style="text-align:center">${fmtDate(ex.startedAt)} · 用时 ${fmtTime(ex.secs || 0)}${ex.reason === "timeout" ? " · 超时交卷" : ""}</div>
    ${pending ? `<div class="card warn-card">待自评：${pending} 题</div>` : ""}
    ${resultList(p, res, { selfGrade: true, marks: ex.marks })}
    <div class="row" style="margin-top:14px"><a class="btn ghost" href="#/p/${pid}">返回目录</a><a class="btn" href="#/exam/${pid}">再考一次</a></div>`);
  pg.addEventListener("click", e => {
    const t = e.target; const boxEl = t.closest(".self-box"); if (!boxEl || !t.closest(".self-ok, .self-ng, .rubric-go")) return;
    let self = t.closest(".self-ok") ? 1 : 0;
    if (t.closest(".rubric-go")) { const cs = boxEl.querySelectorAll("[data-r]"); self = [...cs].filter(c => c.checked).length / cs.length; }
    scoreSound(self); const qid = boxEl.dataset.qid; const open = new Set([...pg.querySelectorAll("details[open]")].map(d => +d.dataset.i));
    const nex = clone(ex); nex.self = { ...(nex.self || {}), [qid]: self };
    nex.score = nex.qs.reduce((s, q) => s + (grade(p, q, pickOf(nex, q)) || 0), 0);
    const s = statOf(pid); const e2 = s.exams.find(x => x.id === nex.id); if (e2) e2.score = nex.score;
    const puts = [{ kind: "lexh", id: `lexh_${pid}_${nex.id}`, data: nex }, { kind: "lst", id: "lst_" + pid, data: s }, progEntry(pid, nex.qs.find(q => q.id === qid), self)];
    if (get("lex_" + pid)?.data.id === nex.id) puts.push({ kind: "lex", id: "lex_" + pid, data: nex });
    writeBatch(puts);
    examResult(p, nex);
    view().querySelectorAll("details").forEach(d => { if (open.has(+d.dataset.i)) d.open = true; });
  });
}
function examSetup(p, old) {
  document.body.classList.remove("busy");
  const pid = p.id, cs = chaptersOf(pid), st = statOf(pid), cfg = p.data.examCfg || {};
  const qm = questionsOf(pid);
  const pool = scope => [...qm.entries()].filter(([id, v]) => scope === "read" ? st.done[v.chapterId] || pointsOf(v.chapterId).some(k => st.seen[k.id]) : scope === "wrong" ? isWrongOpen(qrec(pid, id)) : scope === "all" ? true : v.chapterId === scope);
  const hist = `${old?.submitted ? `<a class="btn ghost" style="display:block" href="#/exam/${pid}/result">上次成绩（${fmtScore(old.score)}/${old.qs.length}）</a>` : ""}
    ${st.exams.length ? `<div class="section-title">考试记录</div><div class="card">${st.exams.slice().reverse().map(e => `<a class="list-item link" href="#/exam/${pid}/h/${esc(e.id)}"><span class="grow">${fmtDate(e.at)}</span><b>${fmtScore(e.score)}/${e.total}</b><span class="muted">${fmtTime(e.secs || 0)} ›</span></a>`).join("")}</div>` : ""}`;
  if (!qm.size) { render(`<div class="empty">暂无题目</div>${hist}`); return; }
  const pg = render(`
    <div class="card">
      <label style="margin-top:0">范围</label>
      <select id="scope"><option value="all">全部章节</option><option value="read">已读章节</option><option value="wrong">错题</option>${cs.map((c, i) => `<option value="${esc(c.id)}">第${i + 1}章 ${esc(c.data.title)}</option>`).join("")}</select>
      <label>题数（<span id="pool-n"></span>）</label><input id="count" type="number" min="1" inputmode="numeric">
      <label>限时（分钟，0 为不限）</label><input id="mins" type="number" min="0" inputmode="numeric" value="${cfg.minutes ?? 0}">
      <button id="start" style="width:100%;margin-top:14px">开始考试</button>
    </div>${hist}`);
  const upd = () => { const n = pool($("#scope", pg).value).length; $("#pool-n", pg).textContent = `共 ${n} 题`; const c = $("#count", pg); c.max = n; c.value = n ? Math.max(1, Math.min(+c.value || cfg.count || 20, n)) : 0; };
  $("#count", pg).value = cfg.count || 20; upd();
  $("#scope", pg).onchange = () => { $("#count", pg).value = cfg.count || 20; upd(); };
  $("#start", pg).onclick = async () => {
    const list = pool($("#scope", pg).value); const n = Math.floor(+$("#count", pg).value);
    if (!list.length) return toast("所选范围内没有题目");
    if (!(n >= 1 && n <= list.length)) return toast(`题数应为 1–${list.length}`);
    const mins = Math.max(0, +$("#mins", pg).value || 0);
    const qs = shuffle(list).slice(0, n).map(([, v]) => ({ ...clone(v.q), chapterId: v.chapterId, pointId: v.pointId }));
    const now = Date.now();
    await put("lex", "lex_" + pid, { id: sid(), qs, ans: {}, marks: {}, idx: 0, startedAt: now, deadline: mins ? now + mins * 60000 : 0, submitted: false });
    examView(pid);
  };
}

// ---------- 错题本 ----------
function wrongView(pid, filter = sessionStorage.getItem("zw_wf") || "open") {
  const p = get(pid); if (!p) return homeView();
  setBar("错题本", `#/p/${pid}`); setTab("home");
  const st = statOf(pid), qm = questionsOf(pid), cs = chaptersOf(pid);
  const R = id => qrec(pid, id) || {};
  const list = [...qm.entries()].filter(([id]) => filter === "star" ? R(id).star : filter === "all" ? R(id).wrong > 0 : isWrongOpen(R(id)));
  list.sort((a, b) => (R(b[0]).wrong || 0) - (R(a[0]).wrong || 0) || (R(b[0]).lastAt || 0) - (R(a[0]).lastAt || 0));
  const pg = render(`
    <div class="seg">${[["open", "未掌握"], ["all", "全部"], ["star", "收藏"]].map(([k, v]) => `<button class="${filter === k ? "on" : ""}" data-f="${k}" data-press="secondary">${v}</button>`).join("")}</div>
    ${list.length ? `<button id="drill" style="width:100%">练习（${list.length} 题）</button>
    <div class="card res-list">${list.map(([id, v]) => {
      const r = R(id); const ci = cs.findIndex(c => c.id === v.chapterId); const k = v.pointId && get(v.pointId);
      return `<details class="res ${r.wrong && !r.inBook ? "ok" : r.wrong ? "bad" : ""}"><summary><span class="mark">${r.wrong && !r.inBook ? "✓" : r.wrong ? "✗" : "★"}</span>${esc(plain(v.q.q).slice(0, 24))}</summary>
        <div class="muted">错 ${r.wrong || 0} 次 · 对 ${r.right || 0} 次${r.lastAt ? ` · 最近 ${fmtDate(r.lastAt)}` : ""} · 第${ci + 1}章${k ? `「${esc(k.data.title)}」` : " 课后练习"}</div>
        <div class="q-text md">${md(v.q.q)}</div>
        ${["choice", "multi"].includes(qui(p, v.q)) ? `<ol class="opt-list" type="A">${v.q.options.map(o => `<li>${inline(o)}</li>`).join("")}</ol>` : ""}
        <div class="ans"><span class="muted">正确答案：</span>${answerHTML(p, v.q)}</div>${v.q.note ? `<div class="note md">${md(v.q.note)}</div>` : ""}
        <div class="row" style="margin-top:8px"><a class="btn small secondary" href="#/c/${pid}/${v.chapterId}${k ? "/" + k.id : ""}">查看知识点</a><button class="small ghost" data-star="${esc(id)}">${r.star ? "★ 已收藏" : "☆ 收藏"}</button>${r.inBook ? `<button class="small ghost" data-out="${esc(id)}">移出</button>` : ""}</div></details>`;
    }).join("")}</div>` : `<div class="empty">${filter === "star" ? "暂无收藏" : "暂无错题"}</div>`}`);
  pg.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { sessionStorage.setItem("zw_wf", b.dataset.f); wrongView(pid, b.dataset.f); });
  pg.querySelectorAll("[data-star]").forEach(b => b.onclick = () => { const id = b.dataset.star; const e = progEntry(pid, qm.get(id).q, null, { star: !R(id).star }); put(e.kind, e.id, e.data); b.textContent = e.data.star ? "★ 已收藏" : "☆ 收藏"; });
  pg.querySelectorAll("[data-out]").forEach(b => b.onclick = () => { const id = b.dataset.out; const e = progEntry(pid, qm.get(id).q, null, { inBook: false }); put(e.kind, e.id, e.data); wrongView(pid, filter); });
  $("#drill", pg)?.addEventListener("click", () => {
    sessionStorage.setItem("zw_wrongset_" + pid, JSON.stringify(shuffle(list.map(([id]) => id))));
    localStorage.removeItem(practiceKey(pid, "wrong")); P = null;
    location.hash = `#/prac/${pid}/wrong`;
  });
  savePos(`#/wrong/${pid}`);
}

// ---------- 项目设置（二级菜单）----------
function projectMenuView(pid) {
  const p = get(pid); if (!p) return homeView();
  setBar("项目设置", chaptersOf(pid).length ? `#/p/${pid}` : "#/"); setTab("home");
  const cs = chaptersOf(pid);
  const pg = render(`
    <div class="section-title">资料与内容</div>
    <div class="card">
      <a class="list-item link" href="#/gen/${pid}"><span class="grow">AI 生成</span><span class="muted">${esc(genActiveText(genJobs.get(pid)))} ›</span></a>
      <a class="list-item link" href="#/import/${pid}"><span class="grow">导入内容</span><span class="muted">›</span></a>
      <a class="list-item link" href="#" id="export"><span class="grow">导出项目</span><span class="muted">›</span></a>
    </div>
    <div class="section-title">基本信息</div>
    <div class="card">
      <label style="margin-top:0">项目名称</label><input id="name" value="${esc(p.data.name)}">
      <label>考试名称</label><input id="exam" value="${esc(p.data.exam || "")}" placeholder="例：日商簿記3級">
      <label>简介</label><textarea id="desc" class="prose" style="min-height:70px">${esc(p.data.desc || "")}</textarea>
    </div>
    <div class="section-title">章节</div>
    <div class="card">${cs.map((c, i) => `<div class="ch-row"><div class="ch-title">${i + 1}. ${esc(c.data.title)}</div>
      <div class="ch-btns"><button class="ghost" data-mv="${i}" data-d="-1" ${i ? "" : "disabled"} aria-label="上移">${IC.up}</button><button class="ghost" data-mv="${i}" data-d="1" ${i < cs.length - 1 ? "" : "disabled"} aria-label="下移">${IC.down}</button><button class="ghost" data-ren="${c.id}">改名</button><a class="btn ghost" href="#/ce/${pid}/${c.id}">练习题</a><button class="danger" data-del="${c.id}">删除</button></div></div>`).join("") || `<div class="muted">还没有章节</div>`}
      <button id="add-c" class="secondary" style="width:100%;margin-top:10px">${IC.plus}添加章节</button></div>
    <div class="section-title">题型</div>
    <div class="card">
      ${qtypesOf(p).map((t, i) => `<div class="qt-row" data-i="${i}" data-id="${esc(t.id)}"><input class="qt-name" value="${esc(t.name)}" placeholder="名称"><select class="qt-ui">${Object.entries(UIS).map(([k, v]) => `<option value="${k}" ${t.ui === k ? "selected" : ""}>${v}</option>`).join("")}</select><button class="small ghost qt-del" aria-label="删除">✕</button></div>`).join("")}
      <div class="row" style="margin-top:8px"><button id="qt-add" class="small secondary">${IC.plus}题型</button><button id="qt-save" class="small">保存题型</button></div></div>
    <div class="section-title">模拟考试</div>
    <div class="card"><div class="row"><div><label style="margin-top:0">题数</label><input id="ex-n" type="number" min="1" value="${p.data.examCfg?.count || 20}"></div><div><label style="margin-top:0">限时（分钟）</label><input id="ex-m" type="number" min="0" value="${p.data.examCfg?.minutes || 0}"></div></div></div>
    <div class="section-title">数据</div>
    <div class="card"><div class="row"><button id="reset" class="ghost">清空学习记录</button><button id="del" class="danger">删除项目</button></div></div>`);
  const upd = patch => put("lp", pid, { ...get(pid).data, ...patch });
  // 基本信息、模拟考试：填完离开输入框时自动保存（设计走查 14），没改就不写
  const autoSave = (ids, make) => ids.forEach(id => $(id, pg).addEventListener("change", () => { const patch = make(), cur = get(pid)?.data; if (!cur || Object.entries(patch).every(([k, v]) => JSON.stringify(cur[k]) === JSON.stringify(v))) return; upd(patch); toast("已保存"); }));
  autoSave(["#name", "#exam", "#desc"], () => ({ name: $("#name", pg).value.trim() || "未命名项目", exam: $("#exam", pg).value.trim(), desc: $("#desc", pg).value }));
  $("#export", pg).onclick = e => { e.preventDefault(); download(`${p.data.name}.zhiwanwu.json`, JSON.stringify(exportProject(pid), null, 1)); };
  autoSave(["#ex-n", "#ex-m"], () => ({ examCfg: { count: Math.max(1, Math.floor(+$("#ex-n", pg).value) || 20), minutes: Math.max(0, +$("#ex-m", pg).value || 0) } }));
  $("#add-c", pg).onclick = async () => { const c0 = store.ctx(); const t = await promptBox("章节名称"); if (!t) return; const key = sid(); if (await put("lc", `lc_${pid}_${key}`, { projectId: pid, key, order: (cs.at(-1)?.data.order ?? -1) + 1, title: t, intro: "", practice: [] }, undefined, c0)) projectMenuView(pid); };
  pg.querySelectorAll("[data-ren]").forEach(b => b.onclick = async () => { const c0 = store.ctx(); const c = get(b.dataset.ren); const t = await promptBox("章节名称", c.data.title); if (!t) return; if (await put("lc", c.id, { ...c.data, title: t }, undefined, c0)) projectMenuView(pid); });
  pg.querySelectorAll("[data-mv]").forEach(b => b.onclick = () => { const i = +b.dataset.mv, d = +b.dataset.d; const list = cs.slice(); [list[i], list[i + d]] = [list[i + d], list[i]]; writeBatch(list.map((c, j) => ({ kind: "lc", id: c.id, data: { ...c.data, order: j } }))); projectMenuView(pid); });
  pg.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { const c0 = store.ctx(); const c = get(b.dataset.del); if (!await confirmBox("删除章节", `确定删除「${c.data.title}」及其中的知识点和练习题？`, "删除", "取消", true)) return; if (await remove([c.id, ...pointsOf(c.id).map(k => k.id)], c0)) projectMenuView(pid); });
  const readQT = () => [...pg.querySelectorAll(".qt-row")].map(r => ({ name: r.querySelector(".qt-name").value.trim(), id: r.dataset.id, ui: r.querySelector(".qt-ui").value }));
  $("#qt-add", pg).onclick = () => { const qt = readQT(); let n = qt.length + 1; while (qt.some(x => x.id === "type" + n)) n++; qt.push({ id: "type" + n, name: "新题型", ui: "self" }); /* 题型代号自动生成，界面不显示（设计走查 13） */ upd({ qtypes: qt }); projectMenuView(pid); };
  pg.querySelectorAll(".qt-del").forEach(b => b.onclick = () => b.closest(".qt-row").remove());
  $("#qt-save", pg).onclick = () => {
    const qt = readQT(); const err = validateQtypes(qt); if (err) return toast(err, 4000);
    const used = new Set([...questionsOf(pid).values()].map(v => v.q.type)); const missing = [...used].filter(t => !qt.some(x => x.id === t));
    if (missing.length) return toast(`以下题型正在使用，无法删除：${missing.join("、")}`, 4000);
    upd({ qtypes: qt }); toast("题型已保存");
  };
  $("#reset", pg).onclick = async () => {
    const c0 = store.ctx();
    if (!await confirmBox("清空学习记录", "确定清空本项目的全部学习记录？", "清空", "取消", true)) return;
    inCtx(c0, () => resetProjectState(pid, false)); toast("已清空");
  };
  $("#del", pg).onclick = async () => {
    const c0 = store.ctx();
    if (!await confirmBox("删除项目", `确定删除「${p.data.name}」及其全部内容和学习记录？此操作无法撤销。`, "删除", "取消", true)) return;
    inCtx(c0, () => resetProjectState(pid, true)); location.hash = "#/";
  };
}
// 清空项目的学习状态（含本机练习缓存、内存里的练习、阅读位置、试卷快照）；withContent = 连内容一起删
function resetProjectState(pid, withContent) {
  const dels = ["lst_" + pid, "lex_" + pid, ...all("lexh").filter(x => x.id.startsWith(`lexh_${pid}_`)).map(x => x.id), ...all("prog").filter(x => x.data.src === "zw" && x.data.deckId === pid).map(x => x.id)];
  if (withContent) dels.push(pid, ...all("lc").filter(c => c.data.projectId === pid).map(c => c.id), ...all("lk").filter(k => k.data.projectId === pid).map(k => k.id));
  writeBatch([], dels);
  try { for (const k of Object.keys(localStorage)) if (k.startsWith(`zw_prac_${pid}_`) || k.startsWith(`zw_draft_${pid}_`)) localStorage.removeItem(k); } catch {}
  sessionStorage.removeItem("zw_wrongset_" + pid);
  if (P?.pid === pid) P = null;
  forgetProjectPos(pid);
}

// ---------- 题目编辑器（知识点小练习、课后练习共用）----------
// 表单状态用文字保存，切换题型不会丢内容；保存时再统一校验
function toForm(p, q) {
  const u = qui(p, q); const f = { id: q.id, type: q.type, q: q.q || "", note: q.note || "", flag: !!q.flag, opts: (q.options || []).join("\n"), ans: "", partial: !!q.partial, match: q.match || "", tol: q.tol ?? "", unit: q.unit || "", rubric: (q.rubric || []).join("\n") };
  if (u === "choice" && Number.isInteger(q.answer)) f.ans = LETTERS[q.answer];
  else if (u === "multi" && Array.isArray(q.answer)) f.ans = q.answer.map(i => LETTERS[i]).join(",");
  else if (u === "tf") f.ans = q.answer === 0 ? "对" : q.answer === 1 ? "错" : "";
  else if (u === "fill") f.ans = (q.answer || []).join("\n");
  else if (u === "journal" && q.answer) f.ans = [...(q.answer.debit || []).map(r => `借 ${r.acct} ${r.amt}`), ...(q.answer.credit || []).map(r => `贷 ${r.acct} ${r.amt}`)].join("\n");
  else f.ans = q.answer == null ? "" : String(q.answer);
  return f;
}
// 表单 → 导入格式的原始题目，再走和导入同一套校验
function formToRaw(p, f) {
  const u = qtypeOf(p, f.type)?.ui || "self";
  const raw = { id: f.id, type: f.type, q: f.q, note: f.note };
  if (f.flag) raw.flag = true;
  const lines = s => String(s || "").split("\n").map(x => x.trim()).filter(Boolean);
  if (["choice", "multi"].includes(u)) raw.options = lines(f.opts);
  if (u === "tf" && lines(f.opts).length === 2) raw.options = lines(f.opts);
  if (u === "choice") raw.answer = f.ans.trim();
  else if (u === "multi") { raw.answer = f.ans.split(/[,，、\s]+/).filter(Boolean); if (f.partial) raw.partial = true; }
  else if (u === "tf") raw.answer = f.ans;
  else if (u === "fill") { raw.answer = lines(f.ans); if (f.match) raw.match = f.match; }
  else if (u === "num") { raw.answer = f.ans.trim(); if (String(f.tol).trim() !== "") raw.tol = String(f.tol).trim(); if (f.unit) raw.unit = f.unit; }
  else if (u === "journal") {
    const j = { debit: [], credit: [] };
    for (const l of lines(f.ans)) { const m = l.match(/^(借方|贷方|貸方|借|贷|貸|D|C)\s*[:：]?\s*(.+?)\s+([\d,，.]+)\s*円?$/i); if (!m) { raw._bad = l; break; } (/^(借|D)/i.test(m[1]) ? j.debit : j.credit).push({ acct: m[2].trim(), amt: m[3].replace(/[,，]/g, "") }); }
    raw.answer = j;
  } else if (u === "essay") { raw.answer = f.ans; const rb = lines(f.rubric); if (rb.length) raw.rubric = rb; }
  else raw.answer = f.ans;
  return raw;
}
function qFormHTML(p, f, i) {
  const u = qtypeOf(p, f.type)?.ui || "self";
  const ta = (cls, val, ph, h = 70) => `<textarea class="${cls} prose" style="min-height:${h}px" placeholder="${esc(ph)}">${esc(val)}</textarea>`;
  let fields = "";
  if (u === "choice" || u === "multi") fields = `<label>选项（每行一个）</label>${ta("f-opts", f.opts, "选项A\n选项B\n选项C")}
    <label>正确选项</label><input class="f-ans" value="${esc(f.ans)}">
    ${u === "multi" ? `<label class="chk"><input type="checkbox" class="f-partial" ${f.partial ? "checked" : ""}> 部分得分</label>` : ""}`;
  else if (u === "tf") fields = `<label>正确答案</label><select class="f-ans"><option value="">请选择</option><option ${f.ans === "对" ? "selected" : ""}>对</option><option ${f.ans === "错" ? "selected" : ""}>错</option></select>
    <label>选项文字</label>${ta("f-opts", f.opts, "○\n×", 50)}`;
  else if (u === "fill") fields = `<label>正确答案（每行一个）</label>${ta("f-ans", f.ans, "答案", 50)}
    <label>判分方式</label><select class="f-match"><option value="">默认</option>${Object.entries(MATCHES).map(([k, v]) => `<option value="${k}" ${f.match === k ? "selected" : ""}>${v}</option>`).join("")}</select>`;
  else if (u === "num") fields = `<div class="row"><div><label>正确数值</label><input class="f-ans" inputmode="decimal" value="${esc(f.ans)}"></div><div><label>允许误差 ±</label><input class="f-tol" inputmode="decimal" value="${esc(f.tol)}" placeholder="0"></div><div><label>单位</label><input class="f-unit" value="${esc(f.unit)}" placeholder="円"></div></div>`;
  else if (u === "journal") fields = `<label>正确分录</label>${ta("f-ans", f.ans, "借 仕入 10000\n贷 買掛金 10000")}`;
  else if (u === "essay") fields = `<label>参考答案</label>${ta("f-ans", f.ans, "")}<label>评分要点（每行一条）</label>${ta("f-rubric", f.rubric, "要点1\n要点2", 60)}`;
  else fields = `<label>参考答案</label>${ta("f-ans", f.ans, "")}`;
  return `<div class="card qform" data-i="${i}">
    <div class="row" style="align-items:center"><span class="muted" style="flex:0 0 auto">第 ${i + 1} 题</span><select class="f-type">${qtypesOf(p).map(t => `<option value="${esc(t.id)}" ${t.id === f.type ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></div>
    <label>题目</label>${ta("f-q", f.q, "")}
    ${fields}
    <label>解析</label>${ta("f-note", f.note, "", 60)}
    <div class="row" style="align-items:center;margin-top:8px"><label class="chk" style="margin:0"><input type="checkbox" class="f-flag" ${f.flag ? "checked" : ""}> 标记有误</label>
      <div class="qf-btns"><button class="small ghost f-up" ${i ? "" : "disabled"}>上移</button><button class="small danger f-del">删除</button></div></div></div>`;
}
function readForms(root, forms) {
  root.querySelectorAll(".qform").forEach(el => {
    const f = forms[+el.dataset.i]; if (!f) return;
    const v = s => el.querySelector(s);
    f.type = v(".f-type").value; f.q = v(".f-q").value; f.note = v(".f-note").value; f.flag = v(".f-flag").checked;
    if (v(".f-opts")) f.opts = v(".f-opts").value;
    if (v(".f-ans")) f.ans = v(".f-ans").value;
    if (v(".f-partial")) f.partial = v(".f-partial").checked;
    if (v(".f-match")) f.match = v(".f-match").value;
    if (v(".f-tol")) f.tol = v(".f-tol").value;
    if (v(".f-unit")) f.unit = v(".f-unit").value;
    if (v(".f-rubric")) f.rubric = v(".f-rubric").value;
  });
}
function formsToQuestions(p, forms) {
  const errors = []; const qt = qtypesOf(p);
  const out = forms.map((f, i) => { const raw = formToRaw(p, f); if (raw._bad) { errors.push(`第 ${i + 1} 题：分录格式错误「${raw._bad}」`); return null; } return buildQ(qt, raw, `第 ${i + 1} 题`, errors); });
  const ids = new Set(); for (const q of out) if (q) { if (ids.has(q.id)) errors.push(`题目 id「${q.id}」重复`); ids.add(q.id); }
  return { questions: out.filter(Boolean), errors };
}
// 通用编辑页：编辑的是独立的草稿副本，保存时才写入；草稿自动存本机，离开前提醒未保存
function editorPage({ pid, draftKey, title, back, head, initial, forms, onSave, validate, onDelete, label }) {
  const p = get(pid);
  let state = clone({ ...initial, forms });
  const saved = JSON.stringify(state);
  let dirty = false;
  try { const d = JSON.parse(localStorage.getItem(draftKey) || "null"); if (d && JSON.stringify(d.state) !== saved) { state = d.state; dirty = true; toast("已恢复未保存的草稿", 3000); } } catch {}
  setBar(title, back);
  document.body.classList.add("busy");
  const here = location.hash;
  guard = to => (dirty && to !== here ? "有未保存的修改，草稿将保留在本设备。" : null);
  const store = () => { dirty = JSON.stringify(state) !== saved; try { if (dirty) localStorage.setItem(draftKey, JSON.stringify({ state, at: Date.now() })); else localStorage.removeItem(draftKey); } catch {} };
  const done = () => { try { localStorage.removeItem(draftKey); } catch {} dirty = false; guard = null; };
  const collect = pg => { pg.querySelectorAll("[data-field]").forEach(el => { state[el.dataset.field] = el.type === "checkbox" ? el.checked : el.value; }); readForms(pg, state.forms); };
  const draw = () => {
    const pg = render(`${head(state)}
      <div class="section-title">${esc(label)}（${state.forms.length} 题）</div>
      ${state.forms.map((f, i) => qFormHTML(p, f, i)).join("")}
      <button id="add-q" class="secondary" style="width:100%">＋ 添加题目</button>
      <div id="ferr" class="err-text"></div>
      <div class="study-actions"><div class="row">${onDelete ? `<button id="del" class="danger">删除</button>` : ""}<button id="cancel" class="ghost">放弃</button><button id="save">保存</button></div></div>`);
    pg.addEventListener("input", () => { collect(pg); store(); });
    pg.addEventListener("change", e => { collect(pg); store(); if (e.target.classList.contains("f-type")) draw(); });
    pg.querySelectorAll(".f-del").forEach(b => b.onclick = () => { collect(pg); state.forms.splice(+b.closest(".qform").dataset.i, 1); store(); draw(); });
    pg.querySelectorAll(".f-up").forEach(b => b.onclick = () => { collect(pg); const i = +b.closest(".qform").dataset.i; [state.forms[i - 1], state.forms[i]] = [state.forms[i], state.forms[i - 1]]; store(); draw(); });
    $("#add-q", pg).onclick = () => { collect(pg); state.forms.push(toForm(p, { id: "q-" + sid(), type: qtypesOf(p)[0].id, q: "" })); store(); draw(); };
    $("#cancel", pg).onclick = () => { done(); location.hash = back; };
    $("#save", pg).onclick = async () => {
      collect(pg);
      const r = formsToQuestions(p, state.forms);
      const err = [...(validate?.(state, r.questions) || []), ...r.errors];
      if (err.length) { $("#ferr", pg).textContent = err.slice(0, 8).join("\n"); $("#ferr", pg).scrollIntoView({ block: "center" }); return toast("请修正以下错误", 3000); }
      const to = await onSave(state, r.questions);
      done(); toast("已保存"); location.hash = to;
    };
    $("#del", pg)?.addEventListener("click", async () => { const to = await onDelete(); if (to) { done(); location.hash = to; } });
  };
  draw();
}
function pointEditView(pid, kid) {
  const p = get(pid); if (!p) return homeView();
  const isNew = kid.startsWith("new-");
  const cid = isNew ? kid.slice(4) : get(kid)?.data.chapterId;
  const c = get(cid); if (!c || c.data.projectId !== pid) return projectView(pid);
  const key = isNew ? sid() : get(kid).data.key || kid;
  const k = isNew ? { id: `lk_${pid}_${key}`, data: { projectId: pid, chapterId: cid, key, order: (pointsOf(cid).at(-1)?.data.order ?? -1) + 1, title: "", body: "", quiz: [] } } : get(kid);
  editorPage({
    pid, draftKey: `zw_draft_${pid}_${isNew ? "new_" + cid : k.id}`, title: isNew ? "添加知识点" : "修改知识点", back: isNew ? `#/c/${pid}/${cid}` : `#/c/${pid}/${cid}/${k.id}`, label: "小练习",
    initial: { title: k.data.title, body: k.data.body, flag: !!k.data.flag }, forms: (k.data.quiz || []).map(q => toForm(p, q)),
    head: s => `<div class="card"><label style="margin-top:0">标题</label><input data-field="title" value="${esc(s.title)}">
      <label>正文</label><textarea data-field="body" class="prose" style="min-height:240px">${esc(s.body)}</textarea>
      <label class="chk"><input type="checkbox" data-field="flag" ${s.flag ? "checked" : ""}> 标记有误</label></div>`,
    validate: (s, qs) => [...(String(s.title).trim() ? [] : ["请填写标题"]), ...(dupIds(pid, qs, k.id) ? [dupIds(pid, qs, k.id)] : [])],
    onSave: async (s, quiz) => { const cur = get(k.id)?.data || k.data; await put("lk", k.id, { ...cur, title: s.title.trim(), body: s.body, quiz, flag: s.flag || undefined }); return `#/c/${pid}/${cid}/${k.id}`; },
    onDelete: isNew ? null : async () => { const c0 = store.ctx(); if (!await confirmBox("删除知识点", `确定删除「${k.data.title}」？`, "删除", "取消", true)) return null; if (!(await remove([k.id], c0))) return null; return `#/c/${pid}/${cid}`; },
  });
}
function practiceEditView(pid, cid) {
  const p = get(pid), c = get(cid); if (!p || !c || c.data.projectId !== pid) return projectView(pid);
  editorPage({
    pid, draftKey: `zw_draft_${pid}_prac_${cid}`, title: `课后练习 · ${c.data.title}`, back: `#/c/${pid}/${cid}`, label: "课后练习",
    initial: {}, forms: (c.data.practice || []).map(q => toForm(p, q)),
    head: () => "",
    validate: (s, qs) => { const d = dupIds(pid, qs, null, cid); return d ? [d] : []; },
    onSave: async (s, practice) => { await put("lc", cid, { ...get(cid).data, practice }); return `#/c/${pid}/${cid}`; },
  });
}
// 同一项目内题目 id 不能重复（错题、成绩都按 id 记）
function dupIds(pid, qs, exceptPointId, exceptPracticeOf) {
  const others = new Set();
  for (const c of chaptersOf(pid)) {
    for (const k of pointsOf(c.id)) if (k.id !== exceptPointId) for (const q of k.data.quiz || []) others.add(q.id);
    if (c.id !== exceptPracticeOf) for (const q of c.data.practice || []) others.add(q.id);
  }
  const d = qs.find(q => others.has(q.id)); return d ? `题目 id「${d.id}」与项目内其他题目重复` : null;
}

// ---------- 导入：校验 → 预览 → 一次写入 ----------
const UI_KEYS = Object.keys(UIS);
function validateQtypes(qt) {
  if (!Array.isArray(qt) || !qt.length) return "题型列表不能为空";
  const seen = new Set();
  for (const [i, t] of qt.entries()) {
    if (!t || typeof t !== "object") return `题型第 ${i + 1} 项格式错误`;
    if (typeof t.id !== "string" || !t.id.trim()) return `题型第 ${i + 1} 项缺少代号 id`;
    if (seen.has(t.id.trim())) return `题型代号「${t.id}」重复`; seen.add(t.id.trim());
    if (!UI_KEYS.includes(t.ui)) return `题型「${t.id}」的 ui 只能是：${UI_KEYS.join(" / ")}`;
    if (t.match && !MATCHES[t.match]) return `题型「${t.id}」的 match 只能是：${Object.keys(MATCHES).join(" / ")}`;
  }
  return null;
}
function choiceIndex(a, n) {
  if (typeof a === "number") return Number.isInteger(a) && a >= 1 && a <= n ? a - 1 : -1;
  if (typeof a !== "string") return -1;
  const s = a.trim(), L = LETTERS.indexOf(s.toUpperCase());
  if (s.length === 1 && L >= 0) return L < n ? L : -1;
  const ci = "①②③④⑤⑥⑦⑧".indexOf(s); if (s.length === 1 && ci >= 0) return ci < n ? ci : -1;
  if (/^\d+$/.test(s)) { const k = +s; return k >= 1 && k <= n ? k - 1 : -1; }
  return -1;
}
const TF_T = [true, "对", "正确", "○", "◯", "T", "true", "True", "TRUE", "正"], TF_F = [false, "错", "错误", "×", "✗", "F", "false", "False", "FALSE", "誤", "误"];
// 校验一题，返回规范化后的题目；有问题时写进 errors（带位置）并返回 null
function buildQ(qtypes, o, where, errors) {
  const fail = m => { errors.push(`${where}：${m}`); return null; };
  if (!o || typeof o !== "object" || Array.isArray(o)) return fail("格式错误，应该是 {…}");
  if (typeof o.q !== "string" || !o.q.trim()) return fail("缺少题目 q");
  const type = o.type == null ? (Array.isArray(o.options) ? "choice" : "") : String(o.type);
  const t = qtypes.find(x => x.id === type); if (!t) return fail(`题型「${type || "（空）"}」不在这个项目的题型列表里`);
  if (o.note != null && typeof o.note !== "string") return fail("解析 note 须为文本");
  if (o.id != null && ((typeof o.id !== "string" && typeof o.id !== "number") || !String(o.id).trim())) return fail("id 须为文本");
  const q = { id: o.id != null ? String(o.id).trim() : "q-" + sid(), type, q: o.q.trim(), note: (o.note || "").trim() };
  if (o.flag) q.flag = true;
  const a = o.answer, u = t.ui;
  const needOpts = () => {
    if (!Array.isArray(o.options)) return fail("选项 options 须为数组，例如 [\"甲\",\"乙\"]");
    if (o.options.length < 2 || o.options.length > 8) return fail("选项要有 2~8 个");
    if (o.options.some(x => (typeof x !== "string" && typeof x !== "number") || !String(x).trim())) return fail("选项不能为空");
    return o.options.map(x => String(x).trim());
  };
  if (u === "choice") { const opts = needOpts(); if (!opts) return null; const i = choiceIndex(a, opts.length); if (i < 0) return fail(`答案「${a ?? ""}」无效：写 A~${LETTERS[opts.length - 1]} 或 1~${opts.length}`); Object.assign(q, { options: opts, answer: i }); }
  else if (u === "multi") {
    const opts = needOpts(); if (!opts) return null;
    const list = Array.isArray(a) ? a : typeof a === "string" ? (/^[A-Ha-h]+$/.test(a.trim()) ? a.trim().split("") : a.split(/[,，、\s]+/).filter(Boolean)) : null;
    if (!list?.length) return fail("多选题答案要写成 [\"A\",\"C\"] 或 \"A,C\"");
    const idx = list.map(x => choiceIndex(x, opts.length)); if (idx.some(i => i < 0)) return fail(`答案「${list.join(",")}」里有无效选项`);
    if (new Set(idx).size !== idx.length) return fail("答案里有重复选项");
    Object.assign(q, { options: opts, answer: multiOrder(idx) }); if (o.partial) q.partial = true;
  }
  else if (u === "tf") {
    const v = typeof a === "string" ? a.trim() : a; const i = TF_T.includes(v) ? 0 : TF_F.includes(v) ? 1 : -1;
    if (i < 0) return fail("判断题答案写 对 / 错（或 true / false、○ / ×）");
    q.answer = i;
    if (o.options != null) { if (!Array.isArray(o.options) || o.options.length !== 2 || o.options.some(x => typeof x !== "string" || !x.trim())) return fail("判断题的 options 要么不写，要么是两个文字"); q.options = o.options.map(x => x.trim()); }
  }
  else if (u === "fill") {
    // 多个可接受答案只用数组表示；字符串就是一个答案（里面的 / 不拆开，避免把 1/2 拆成 1 和 2）
    const list = Array.isArray(a) ? a : [a];
    if (!list.length || list.some(x => (typeof x !== "string" && typeof x !== "number") || !String(x).trim())) return fail("填空题答案须为文本，或者文字数组（多个答案都算对）");
    q.answer = list.map(x => String(x).trim());
    if (o.match != null && o.match !== "") { if (!MATCHES[o.match]) return fail(`match 只能是：${Object.keys(MATCHES).join(" / ")}`); q.match = o.match; }
  }
  else if (u === "num") {
    const n = typeof a === "number" ? a : parseNum(a); if (!Number.isFinite(n)) return fail(`数值题答案「${a ?? ""}」不是数字`);
    q.answer = n;
    if (o.tol != null && o.tol !== "") { const tl = typeof o.tol === "number" ? o.tol : parseNum(o.tol); if (!Number.isFinite(tl) || tl < 0) return fail("允许误差 tol 要是 0 或正数"); if (tl) q.tol = tl; }
    if (o.unit != null) { if (typeof o.unit !== "string") return fail("单位 unit 须为文本"); if (o.unit.trim()) q.unit = o.unit.trim(); }
  }
  else if (u === "journal") {
    if (!a || typeof a !== "object" || !Array.isArray(a.debit) || !Array.isArray(a.credit) || !a.debit.length || !a.credit.length) return fail("分录答案要写成 {\"debit\":[{\"acct\":\"仕入\",\"amt\":10000}],\"credit\":[…]}");
    const side = (arr, nm) => { const out = []; for (const r of arr) { const amt = typeof r?.amt === "number" ? r.amt : parseNum(r?.amt); if (!r || typeof r.acct !== "string" || !r.acct.trim() || !Number.isFinite(amt) || amt <= 0) return fail(`${nm}有一行科目或金额不对`); out.push({ acct: r.acct.trim(), amt }); } return out; };
    const d = side(a.debit, "借方"); if (!d) return null; const c = side(a.credit, "贷方"); if (!c) return null;
    const sum = s => s.reduce((x, r) => x + r.amt, 0); if (Math.abs(sum(d) - sum(c)) > 1e-6) return fail(`借方合计 ${sum(d)} 和贷方合计 ${sum(c)} 不相等`);
    q.answer = { debit: d, credit: c };
  }
  else {
    if (a != null && typeof a !== "string" && typeof a !== "number") return fail("参考答案须为文本");
    q.answer = a == null ? "" : String(a);
    if (u === "essay" && o.rubric != null) { if (!Array.isArray(o.rubric) || o.rubric.some(x => typeof x !== "string" || !x.trim())) return fail("评分要点 rubric 须为文本数组"); if (o.rubric.length) q.rubric = o.rubric.map(x => x.trim()); }
  }
  return q;
}
const safeKey = (k, fallback) => { const s = k == null ? "" : String(k).trim().replace(/[^\w\-.]/g, "_").slice(0, 40); return s || fallback; };
// 生成导入计划（不写入）：校验全部内容，算出要写的记录和要删的记录
// opts.pid = 写进这个已有项目（替换它的内容）；不给就新建项目
// 章节、知识点的内部 id 一律是「种类_项目id_键」，不同项目之间、和旧版数据之间不会撞
function planImport(j, opts = {}) {
  const errors = [];
  if (!j || typeof j !== "object" || Array.isArray(j)) return { errors: ["文件最外层要是 { … }（一个学习项目）"] };
  if (j.name != null && typeof j.name !== "string") errors.push("name 须为文本");
  if (!Array.isArray(j.chapters)) errors.push("缺少 chapters（章节数组）");
  const pid = opts.pid || "lp-" + sid();
  const raw = items.get(pid); if (raw && !raw.deleted && raw.kind !== "lp") return { errors: ["目标不是学习项目"] };
  const old = get(pid);
  const qtypes = j.qtypes != null ? j.qtypes : old?.data.qtypes || DEFAULT_QTYPES;
  const qtErr = validateQtypes(qtypes); if (qtErr) errors.push(qtErr);
  if (j.examCfg != null && (typeof j.examCfg !== "object" || (j.examCfg.count != null && !(Number.isInteger(j.examCfg.count) && j.examCfg.count > 0)) || (j.examCfg.minutes != null && !(Number(j.examCfg.minutes) >= 0)))) errors.push("examCfg 格式错误：count 是正整数，minutes 是 0 或正数");
  if (errors.length) return { errors };
  const qt = qtypes.map(t => ({ id: t.id.trim(), name: String(t.name || t.id).trim(), ui: t.ui, ...(t.match ? { match: t.match } : {}) }));
  const pdata = { ...(old?.data || {}), name: (j.name || old?.data.name || "未命名项目").trim(), exam: String(j.exam ?? old?.data.exam ?? ""), desc: String(j.desc ?? old?.data.desc ?? ""), qtypes: qt, examCfg: j.examCfg || old?.data.examCfg || { count: 20, minutes: 0 }, order: old?.data.order ?? projects().length };
  const puts = [{ kind: "lp", id: pid, data: pdata }];
  const ckeys = new Set(), kkeys = new Set(), qids = new Set();
  const checkQ = (q, where) => { if (!q) return null; if (qids.has(q.id)) { errors.push(`${where}：题目 id「${q.id}」重复`); return null; } qids.add(q.id); return q; };
  j.chapters.forEach((c, ci) => {
    const cw = `第${ci + 1}章${c?.title ? `「${String(c.title).slice(0, 12)}」` : ""}`;
    if (!c || typeof c !== "object" || Array.isArray(c)) return errors.push(`${cw}：格式错误`);
    if (typeof c.title !== "string" || !c.title.trim()) errors.push(`${cw}：缺少标题 title`);
    if (c.intro != null && typeof c.intro !== "string") errors.push(`${cw}：导语 intro 须为文本`);
    if (c.points != null && !Array.isArray(c.points)) return errors.push(`${cw}：points 须为数组`);
    if (c.practice != null && !Array.isArray(c.practice)) return errors.push(`${cw}：practice 须为数组`);
    const ckey = safeKey(c.id, `c${ci + 1}`); if (ckeys.has(ckey)) errors.push(`${cw}：章节 id「${ckey}」重复`); ckeys.add(ckey);
    const cid = `lc_${pid}_${ckey}`;
    const practice = (c.practice || []).map((o, i) => checkQ(buildQ(qt, o, `${cw} 课后练习第${i + 1}题`, errors), `${cw} 课后练习第${i + 1}题`)).filter(Boolean);
    puts.push({ kind: "lc", id: cid, data: { projectId: pid, key: ckey, order: ci, title: String(c.title || "").trim(), intro: String(c.intro || ""), practice } });
    (c.points || []).forEach((k, ki) => {
      const kw = `${cw} 知识点${ki + 1}${k?.title ? `「${String(k.title).slice(0, 12)}」` : ""}`;
      if (!k || typeof k !== "object" || Array.isArray(k)) return errors.push(`${kw}：格式错误`);
      if (typeof k.title !== "string" || !k.title.trim()) errors.push(`${kw}：缺少标题 title`);
      if (k.body != null && typeof k.body !== "string") errors.push(`${kw}：讲解 body 须为文本`);
      if (k.quiz != null && !Array.isArray(k.quiz)) return errors.push(`${kw}：quiz 须为数组`);
      const kkey = safeKey(k.id, `${ckey}-k${ki + 1}`); if (kkeys.has(kkey)) errors.push(`${kw}：知识点 id「${kkey}」重复`); kkeys.add(kkey);
      const quiz = (k.quiz || []).map((o, i) => checkQ(buildQ(qt, o, `${kw} 小练习第${i + 1}题`, errors), `${kw} 小练习第${i + 1}题`)).filter(Boolean);
      puts.push({ kind: "lk", id: `lk_${pid}_${kkey}`, data: { projectId: pid, chapterId: cid, key: kkey, order: ki, title: String(k.title || "").trim(), body: String(k.body || ""), quiz } });
    });
  });
  // 再确认一次：生成的 id 不会碰到别的项目或旧版的数据
  for (const x of puts) { const cur = items.get(x.id); if (cur && !cur.deleted && (cur.kind !== x.kind || (x.kind !== "lp" && cur.data?.projectId !== pid))) errors.push(`内部 id「${x.id}」和已有数据冲突，已停止导入`); }
  if (errors.length) return { errors };
  const keep = new Set(puts.map(x => x.id));
  const dels = [...all("lc"), ...all("lk")].filter(x => x.data.projectId === pid && !keep.has(x.id)).map(x => x.id);
  const diff = { add: { lc: 0, lk: 0 }, mod: { lc: 0, lk: 0 }, del: { lc: 0, lk: 0 }, same: 0 };
  for (const x of puts.slice(1)) { const cur = get(x.id); if (!cur) diff.add[x.kind]++; else if (JSON.stringify(cur.data) !== JSON.stringify(x.data)) diff.mod[x.kind]++; else diff.same++; }
  for (const id of dels) diff.del[items.get(id).kind]++;
  return { errors: [], pid, old, puts, dels, diff, name: pdata.name, chapters: j.chapters.length, points: puts.filter(x => x.kind === "lk").length, questions: qids.size };
}
const applyImport = plan => writeBatch(plan.puts, plan.dels);
// 导出成导入格式（答案写法也换成导入用的），可以直接再导入
function exportProject(pid) {
  const p = get(pid);
  const out = q => { const u = qui(p, q); const o = clone(q); if (u === "choice") o.answer = LETTERS[q.answer]; if (u === "multi") o.answer = q.answer.map(i => LETTERS[i]); if (u === "tf") o.answer = q.answer === 0 ? "对" : "错"; return o; };
  return {
    format: "zhiwanwu-project", version: 1, app: VERSION, id: pid, name: p.data.name, exam: p.data.exam || "", desc: p.data.desc || "", qtypes: qtypesOf(p), examCfg: p.data.examCfg,
    chapters: chaptersOf(pid).map(c => ({ id: c.data.key || c.id, title: c.data.title, intro: c.data.intro || "", points: pointsOf(c.id).map(k => ({ id: k.data.key || k.id, title: k.data.title, body: k.data.body, quiz: (k.data.quiz || []).map(out) })), practice: (c.data.practice || []).map(out) })),
  };
}
function importView(pid) {
  const p = pid && get(pid);
  setBar(p ? "导入内容" : "导入学习项目", p ? `#/pm/${pid}` : "#/"); setTab("home");
  const pg = render(`
    <div class="card">
      <label class="btn secondary" style="display:block;margin-top:0">选择 JSON 文件<input id="file" type="file" accept=".json,application/json" hidden></label>
      <label>或粘贴 JSON</label><textarea id="txt" placeholder='{"name":"…","chapters":[…]}'></textarea>
      <button id="check" style="width:100%;margin-top:10px">预览</button>
    </div>
    <div id="out"></div>
    <div class="section-title">格式</div>
    <div class="card"><div class="row"><button id="tpl-dl" class="small secondary">下载模板</button><button id="tpl-use" class="small secondary">填入模板</button></div>
      <details style="margin-top:10px"><summary>格式说明</summary><pre class="fmt">${esc(FORMAT_NOTES)}</pre></details>
      <details style="margin-top:6px"><summary>模板</summary><pre class="fmt">${esc(JSON.stringify(TEMPLATE, null, 2))}</pre></details></div>`);
  $("#file", pg).onchange = async e => { const f = e.target.files[0]; if (f) $("#txt", pg).value = await f.text(); };
  $("#tpl-dl", pg).onclick = () => download("知万物-模板.json", JSON.stringify(TEMPLATE, null, 2));
  $("#tpl-use", pg).onclick = () => { $("#txt", pg).value = JSON.stringify(TEMPLATE, null, 2); };
  $("#check", pg).onclick = () => {
    const out = $("#out", pg);
    let j; try { j = JSON.parse($("#txt", pg).value); } catch (e) { out.innerHTML = `<div class="card err-card">JSON 格式错误：${esc(e.message)}</div>`; return; }
    const show = target => {
      const plan = planImport(j, { pid: target || undefined });
      if (plan.errors.length) { out.innerHTML = `<div class="card err-card"><b>发现 ${plan.errors.length} 处错误，未导入：</b><ul>${plan.errors.slice(0, 20).map(e => `<li>${esc(e)}</li>`).join("")}</ul>${plan.errors.length > 20 ? `<div>……还有 ${plan.errors.length - 20} 个</div>` : ""}</div>`; return; }
      const d = plan.diff;
      out.innerHTML = `<div class="card preview"><b>${plan.old ? `更新「${esc(plan.old.data.name)}」` : `新建「${esc(plan.name)}」`}</b>
        <div>${plan.chapters} 章 · ${plan.points} 个知识点 · ${plan.questions} 道题</div>
        ${plan.old ? `<table class="diff"><tr><th></th><th>章节</th><th>知识点</th></tr><tr><td>新增</td><td>${d.add.lc}</td><td>${d.add.lk}</td></tr><tr><td>修改</td><td>${d.mod.lc}</td><td>${d.mod.lk}</td></tr><tr><td class="bad">删除</td><td>${d.del.lc}</td><td>${d.del.lk}</td></tr></table><div class="muted">没变的 ${d.same} 项。</div>` : ""}
        <div class="row" style="margin-top:10px"><button class="ghost" id="imp-cancel">取消</button><button id="imp-go">确认导入</button></div></div>`;
      $("#imp-cancel", out).onclick = () => { out.innerHTML = ""; };
      $("#imp-go", out).onclick = async () => { await applyImport(plan); toast(`已导入 ${plan.chapters} 章、${plan.points} 个知识点`); location.hash = `#/p/${plan.pid}`; };
    };
    // 文件里带着已有项目的 id（从这里导出的）→ 选更新它，还是导入成新项目
    const match = !p && typeof j?.id === "string" && get(j.id)?.kind === "lp" ? get(j.id) : null;
    if (match) {
      out.innerHTML = `<div class="card preview"><b>已存在项目「${esc(match.data.name)}」</b><div class="row" style="margin-top:10px"><button class="secondary" id="as-new">作为新项目导入</button><button id="as-upd">更新现有项目</button></div></div>`;
      $("#as-new", out).onclick = () => show(null); $("#as-upd", out).onclick = () => show(match.id);
    } else show(pid || null);
  };
}
const FORMAT_NOTES = `一个文件 = 一个学习项目。
qtypes：这个项目的题型。id 是代号（题目的 type 填它），ui 是答题界面：
  choice 单选 / multi 多选 / tf 判断 / fill 填空 / num 数值 / journal 簿记分录 / essay 论述 / self 其他（看答案自评）
答案写法：
  choice：  "B" 或 2（从 1 数）
  multi：   ["A","C"]，加 "partial": true 可部分得分
  tf：      "对" / "错"（true/false、○/× 也可）
  fill：    "答案"；多个可接受答案用数组 ["答案1","答案2"]（字符串里的 / 不会被拆开）
            "match": "loose"（默认，忽略大小写空格全半角）/ "case"（区分大小写）/ "exact"（完全一致）
  num：     12.5，"tol": 0.1 允许误差，"unit": "円"
  journal： {"debit":[{"acct":"仕入","amt":10000}],"credit":[{"acct":"買掛金","amt":10000}]}
  essay：   "参考答案"，"rubric": ["要点1","要点2"] 自评时逐条打勾
  self：    "参考答案"
章节、知识点、题目可以带 id（项目内不能重复）；以后用同样的 id 再导入就是更新，学习记录跟着题目 id 保留。
practice 不写时，课后练习用本章所有知识点的小练习。
讲解支持：**粗体**、- 列表、> 要点框、| 表格 |、\`\`\`代码块\`\`\`、$公式$ / $$公式$$、![图片](https://…)`;
const TEMPLATE = {
  name: "我的学习项目", exam: "考试名称", desc: "",
  qtypes: [{ id: "choice", name: "选择题", ui: "choice" }, { id: "tf", name: "判断题", ui: "tf" }, { id: "fill", name: "填空题", ui: "fill" }],
  examCfg: { count: 20, minutes: 30 },
  chapters: [{
    id: "ch1", title: "第1章 标题", intro: "",
    points: [{ id: "ch1-1", title: "知识点标题", body: "讲解内容。\n\n> 要点：……", quiz: [
      { id: "q1", type: "choice", q: "题目", options: ["甲", "乙", "丙"], answer: "B", note: "解析" },
      { id: "q2", type: "tf", q: "题目", answer: "对", note: "解析" },
    ] }],
    practice: [{ id: "q3", type: "fill", q: "题目（　　）", answer: ["答案", "另一种写法"], note: "解析" }],
  }],
};

// ---------- 设置 ----------
function settingsView(sub) {
  if (sub === "account") return accountView();
  if (sub === "ai") return aiSettingsView();
  if (sub === "display") return displayView();
  if (sub === "sound") return soundView();
  setBar("设置"); setTab("settings");
  render(settingsHomeHTML([
    { href: "#/settings/ai", label: "AI 服务", kind: "app" },
    { href: "#/settings/display", label: SETTINGS_LABELS.display, kind: "display" },
    { href: "#/settings/sound", label: SETTINGS_LABELS.sound, kind: "sound" },
    { href: "#/settings/account", label: SETTINGS_LABELS.account, kind: "account" },
  ]) + (window.__DEMO_ENV__?.reset ? `<div class="card" style="margin-top:12px"><a class="list-item link" href="#" id="demo-reset"><span class="grow">从头开始（模拟刚安装）</span><span class="muted">›</span></a></div>` : ""));
  // 只在 Demo 版有（#123）：清掉 Demo 的本地数据、缓存，退出登录，回到刚安装的样子（共用的 window.__DEMO_ENV__.reset）
  $("#demo-reset")?.addEventListener("click", async e => {
    e.preventDefault();
    if (!await confirmBox("从头开始", "将清除本设备上 Demo 版的全部数据并退出登录，回到刚安装的状态。云端记录保留，登录后会同步回来。", "从头开始", "取消", true)) return;
    window.__DEMO_ENV__.reset();
  });
}
function displayView() {
  setBar(SETTINGS_LABELS.display, "#/settings"); setTab("settings");
  const pg = render(`<div class="card">${displayHTML({ sizes: SIZES, size: sizeLevel(), fonts: FONTS, font: readPref("zw_font", "sans"), dark: readPref("zw_dark", "auto"), brightness: +readPref("zw_bright", 100) })}</div>`);
  bindDisplay(pg, c => {
    if ("size" in c) setSize(c.size);
    if ("font" in c) { localStorage.setItem("zw_font", c.font); applyFont(); }
    if ("dark" in c) { localStorage.setItem("zw_dark", c.dark); applyDark(c.dark); }
    if ("brightness" in c) { localStorage.setItem("zw_bright", c.brightness); setBrightness(c.brightness); return; }
    playSound("click");
  });
}
function soundView() {
  setBar(SETTINGS_LABELS.sound, "#/settings"); setTab("settings");
  const pg = render(`<div class="card">${sliderHTML({ id: "snd-p", label: "音量", value: soundVolume() })}</div>`);
  bindSlider(pg, "snd-p", setVolume);
  $("#snd-p", pg).onchange = () => playSound("correct");
}
// ☰ 菜单里改了字号、音量，正开着「显示」「声音」页时只更新这一页上的控件（不重画页面，重画会把菜单关掉，R115-1）
const refreshPrefPage = () => {
  const lv = String(sizeLevel());
  for (const b of document.querySelectorAll("#view #ui-d-size button[data-v]")) { const on = b.dataset.v === lv; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); }
  const r = $("#view #snd-p"); if (r) { r.value = soundVolume(); const v = $("#view #snd-p-v"); if (v) v.textContent = r.value + "%"; }
};
// 没登录时显示不了的地方：写明是什么（「未登录，无法××」），整行可点，打开账号页；从账号页返回、或登录成功后回到原来的页面（#122）
const LOGIN_FROM = "zw_login_from";
const loginRow = what => `<a class="list-item link login-need" href="#/settings/account"><span class="grow">未登录，无法${esc(what)}</span><span class="muted">›</span></a>`;
document.addEventListener("click", e => { if (e.target.closest?.("a.login-need")) sessionStorage.setItem(LOGIN_FROM, location.hash || "#/"); }, true);
function accountView() {
  const from = sessionStorage.getItem(LOGIN_FROM);
  if (from && store.user && !store.locked) { location.hash = from; return; } // 登录成功（含 Google 登录跳回）后回到原来的页面
  setBar("账号与同步", from || "#/settings"); setTab("settings");
  const pg = render(`<div class="card" id="acc"></div>`);
  renderAccount($("#acc", pg), store, {
    toast, sound: k => playSound(k === "success" ? "correct" : k === "error" ? "wrong" : "click"),
    onChange: () => { sbUser = store.user; accountView(); },
    onSync: () => syncNow(true),
    onLogout: async () => {
      const left = [...items.values()].filter(it => it.dirty && !it.local).length;
      if (!await confirmBox("退出登录", `退出后将清除本设备上的学习数据。${left ? `\n${left} 条记录尚未同步，将保留在本设备，重新登录后上传。` : ""}`, "退出", "取消")) return;
      await store.logout(); sbUser = store.user; P = null; accountView();
    },
  });
}
// ---------- 显示设置：字号（四档，存 zw_fs 的像素值）、字体、深色模式、亮度 ----------
const SIZES = [[15, "小"], [17, "标准"], [19, "大"], [21, "特大"]];
const FONTS = [["sans", "黑体"], ["serif", "宋体"]];
const readPref = (k, d) => localStorage.getItem(k) ?? d;
const readSize = () => +(localStorage.getItem("zw_fs") || 17);
// 以前 ☰ 里可以 14～24 逐级调，存的旧值按最接近的一档显示
const sizeLevel = () => { const v = readSize(); return SIZES.reduce((a, [x]) => (Math.abs(x - v) < Math.abs(a - v) ? x : a), SIZES[0][0]); };
const applySize = () => document.documentElement.style.setProperty("--read-size", readSize() + "px");
const setSize = v => { localStorage.setItem("zw_fs", v); applySize(); };
const applyFont = () => { document.documentElement.dataset.font = readPref("zw_font", "sans") === "serif" ? "serif" : "sans"; };
// 手机顶部状态栏颜色跟页面顶部一致（设计走查 6）：浅色 #f5f5f7、深色 #000000；跟随系统时系统切换也跟着变（applyDark 会改 html[data-theme]）
const syncThemeColor = () => { const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = document.documentElement.dataset.theme === "dark" ? "#000000" : "#f5f5f7"; };
new MutationObserver(syncThemeColor).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
const applyDisplay = () => { applySize(); applyFont(); applyDark(readPref("zw_dark", "auto")); setBrightness(+readPref("zw_bright", 100)); };
// 音量存在共用的 sc_settings.soundVolume（和其他 App 同一份）
const setVolume = v => { let o = {}; try { o = JSON.parse(localStorage.getItem("sc_settings") || "{}"); } catch {} o.soundVolume = v; localStorage.setItem("sc_settings", JSON.stringify(o)); };

// ---------- AI 生成页 ----------
async function genView(pid) {
  const p = get(pid); if (!p) return homeView();
  setBar("AI 生成", `#/pm/${pid}`); setTab("home");
  const why = gen.ready();
  if (why) { render(`<div class="card">${why === "请先登录" ? loginRow("生成学习项目") : `<div class="muted">${esc(why)}</div>`}</div>`); return; }
  const pg = render(`<div class="card"><div class="muted">正在读取…</div></div>`);
  const S = { job: null, sources: [], lang: localStorage.getItem("zw_gen_lang") || "zh", busy: false, qtOff: new Set() }; // qtOff：用户取消勾选的题型（重绘时保留）
  const seen = jobSig(genJobs.get(pid));
  try { [S.job, S.sources] = await Promise.all([gen.latest(pid), gen.sources(pid)]); S.job = await genAutoResume(S.job); applyReplaced([S.job]); await ai.refresh().catch(() => {}); }
  catch (e) { if (pg.isConnected) fill(pg, `<div class="card"><div class="muted">${esc(e.message)}</div></div>`); return; }
  if (!pg.isConnected) return;
  if (S.job) genJobs.set(pid, S.job);
  // 任务和本机上次看到的不同（离开生成页期间云端有进展）：先同步，章节、知识点到本机后再显示（R28-25）
  if (S.job && jobSig(S.job) !== seen) { await syncNow().catch(() => {}); if (!pg.isConnected) return; }
  // 重新生成时题型默认沿用上一次任务的选择（讲解语言本来就记住了）
  const lastQt = S.job?.opts?.qtypes;
  if (Array.isArray(lastQt) && lastQt.length) for (const t of qtypesOf(p)) if (!lastQt.includes(t.id)) S.qtOff.add(t.id);
  const active = () => S.job && GEN_ACTIVE.includes(S.job.status);
  // 同步拉到新内容时页面会整页重画（onData → route），按钮回调里的旧页面已不在：让新页面重新读取任务状态，不显示操作前的阶段（R28-25）
  const stale = () => { if (pg.isConnected) return false; if (location.hash === `#/gen/${pid}`) route(true); return true; };
  const poll = () => { if (stale()) return; if (S.job?.status === "running") startGenPoll(pid, (j, moved) => { if (pg.isConnected) { S.job = j; if (moved) draw(); return; } stopGenPoll(); stale(); }); };
  const jobCard = () => {
    const j = S.job; if (!j) return "";
    const pr = j.progress || {};
    const action = j.status === "waiting" && j.phase === "chapters_review" ? `<a class="btn secondary" href="#/pm/${pid}">检查章节</a><button id="gconfirm">确认章节，生成知识点</button>`
      : j.status === "waiting" && j.phase === "points_review" ? `<a class="btn secondary" href="#/p/${pid}">检查知识点</a><button id="gconfirm">确认知识点，生成讲解和题目</button>`
      : j.status === "running" ? `<button id="gcancel" class="ghost">停止</button>`
      : j.status === "paused" || j.status === "error" ? `<button id="gcancel" class="ghost">停止</button><a class="btn secondary" id="gai" href="#/settings/ai">AI 服务</a><button id="gretry">继续</button>`
      : j.status === "done" ? `<a class="btn secondary" href="#/p/${pid}">查看内容</a>` : "";
    const label = j.status === "running" || j.status === "waiting" ? PHASE_TEXT[j.phase] || j.phase : j.status === "done" ? "已完成" : j.status === "cancelled" ? "已停止" : j.status === "paused" ? "已暂停" : "出错";
    return `<div class="card gen-card ${esc(j.status)}">
      <div class="kv"><span>${esc(label)}</span><b>${esc(j.status === "running" && pr.total ? `${pr.done || 0}/${pr.total}` : "")}</b></div>
      ${j.status === "running" && pr.total ? `<div class="deck-bar"><div style="width:${Math.round((pr.done || 0) / pr.total * 100)}%"></div></div>` : ""}
      ${(j.status === "error" || j.status === "paused") && j.error ? `<div class="err-text">${esc(j.error)}</div>` : ""}
      ${action ? `<div class="row" style="margin-top:10px">${action}</div>` : ""}
      <div class="kv muted" style="margin-top:8px"><span>已用</span><span>${j.requests || 0} 次请求</span></div></div>`;
  };
  function draw() {
    if (!pg.isConnected) return;
    const chars = S.sources.reduce((n, x) => n + x.chars, 0), est = estimate(chars), keyWhy = ai.ready();
    const qts = qtypesOf(p).filter(t => ["choice", "multi", "tf", "fill", "num"].includes(t.ui));
    const locked = active() && S.job.status !== "error";
    // 项目里已有 AI 生成的章节时，一律按「重新生成」处理（否则云端会直接沿用现有章节）
    const hasGen = chaptersOf(pid).some(c => c.data.gen);
    const showGen = !S.job || S.job.status === "cancelled" || S.job.status === "done", redo = showGen && hasGen;
    fill(pg, `${jobCard()}
      <div class="section-title">资料</div>
      <div class="card">
        ${S.sources.map(x => `<div class="list-item"><span class="grow">${esc(x.name)}</span><span class="muted">${fmtChars(x.chars)}</span>${locked ? "" : `<button class="small ghost" data-del="${esc(x.id)}">删除</button>`}</div>`).join("") || `<div class="muted">暂无资料</div>`}
        ${locked ? "" : `<div class="row" style="margin-top:10px"><label class="btn secondary" style="margin:0">添加文件<input id="gfile" type="file" accept=".txt,.md,.docx,.pdf,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden></label><button id="gpaste" class="secondary">粘贴文本</button></div>
        <div id="gpaste-box" style="display:none"><textarea id="gtxt" style="min-height:140px;margin-top:10px"></textarea><div class="row" style="margin-top:8px"><button class="ghost" id="gpaste-cancel">取消</button><button id="gpaste-ok">添加</button></div></div>`}
      </div>
      ${showGen ? `<div class="section-title">${redo ? "重新生成" : "生成"}</div>
      <div class="card">
        <label style="margin-top:0">讲解语言</label><select id="glang">${Object.entries(LANG_NAMES).map(([k, v]) => `<option value="${k}" ${k === S.lang ? "selected" : ""}>${v}</option>`).join("")}</select>
        <label>题型</label><div class="chk-list">${qts.map(t => `<label class="chk"><input type="checkbox" class="gqt" value="${esc(t.id)}" ${S.qtOff.has(t.id) ? "" : "checked"}> ${esc(t.name)}</label>`).join("") || `<span class="muted">项目里没有可自动出题的题型</span>`}</div>
        <div class="kv" style="margin-top:12px"><span>模型</span><a href="#/settings/ai">${esc(keyWhy ? keyWhy : `${PROVIDERS[ai.provider()]?.name || ai.provider()} · ${ai.model()}`)}</a></div>
        <div class="kv"><span>预计约 ${est.calls} 次请求</span></div>
        <button id="gstart" style="width:100%;margin-top:12px" ${S.sources.length && !keyWhy ? "" : "disabled"}>${redo ? "重新开始生成" : "开始生成"}</button>
      </div>` : ""}`);
    const busy = (on, el) => { S.busy = on; pg.querySelectorAll("button:not(#back), input").forEach(b => { b.disabled = on; }); if (!on) draw(); };
    $("#gfile", pg)?.addEventListener("change", async e => {
      const files = [...e.target.files]; if (!files.length) return; busy(true);
      let total = S.sources.reduce((n, x) => n + x.chars, 0);
      for (const f of files) {
        try {
          const { name, text } = await fileToText(f);
          if (total + text.length > MAX_TOTAL_CHARS) throw new Error(`资料总量超过 ${MAX_TOTAL_CHARS / 10000} 万字`);
          S.sources.push(await gen.addSource(pid, name, text)); total += text.length; playSound("click");
        } catch (er) { genErr(new Error(`${f.name}：${er.message}`)); }
      }
      busy(false);
    });
    $("#gpaste", pg)?.addEventListener("click", () => { $("#gpaste-box", pg).style.display = ""; $("#gtxt", pg).focus(); });
    $("#gpaste-cancel", pg)?.addEventListener("click", () => { $("#gpaste-box", pg).style.display = "none"; });
    $("#gpaste-ok", pg)?.addEventListener("click", async () => {
      const text = $("#gtxt", pg).value.trim(); if (!text) return;
      busy(true);
      try { S.sources.push(await gen.addSource(pid, `粘贴的文本 ${Math.max(0, ...S.sources.map(x => +(/^粘贴的文本 (\d+)$/.exec(x.name)?.[1] || 0))) + 1}`, text)); playSound("click"); } catch (er) { genErr(er); }
      busy(false);
    });
    pg.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => {
      const x = S.sources.find(y => y.id === b.dataset.del); if (!x || !await confirmBox("删除资料", `确定删除「${x.name}」？`, "删除", "取消", true)) return;
      try { await gen.delSource(x.id); S.sources = S.sources.filter(y => y !== x); draw(); } catch (er) { genErr(er); }
    });
    pg.querySelectorAll(".gqt").forEach(x => x.addEventListener("change", () => { if (x.checked) S.qtOff.delete(x.value); else S.qtOff.add(x.value); }));
    $("#glang", pg)?.addEventListener("change", e => { S.lang = e.target.value; localStorage.setItem("zw_gen_lang", S.lang); });
    $("#gstart", pg)?.addEventListener("click", async () => {
      const qtypes = [...pg.querySelectorAll(".gqt:checked")].map(x => x.value); if (!qtypes.length) return toast("请至少选择一种题型");
      const use = `预计约 ${est.calls} 次请求（按实际用量计费）。`;
      if (redo ? !await confirmBox("重新开始生成", `按当前资料重新生成。新章节生成后，本项目现有的全部章节、知识点和题目将被替换，未交卷的模拟考作废。${use}`, "重新生成", "取消", true)
        : !await confirmBox("开始生成", `${use}生成在云端进行，可以关闭 App。`, "开始", "取消")) return;
      busy(true);
      try {
        await syncNow();
        const r = await gen.call("start", { projectId: pid, opts: { lang: S.lang, qtypes, provider: ai.provider(), model: ai.model(), ...(redo ? { replace: true } : {}) } });
        S.job = r.job; genJobs.set(pid, r.job); playSound("done");
      }
      catch (er) { genErr(er); if (er.code === "job_exists") { try { S.job = await gen.latest(pid); } catch {} } }
      busy(false); poll();
    });
    $("#gconfirm", pg)?.addEventListener("click", async () => {
      busy(true);
      try { await syncNow(); const r = await gen.call("confirm", { jobId: S.job.id }); S.job = r.job; genJobs.set(pid, r.job); playSound("click"); }
      catch (er) { genErr(er); }
      busy(false); poll();
    });
    $("#gretry", pg)?.addEventListener("click", async () => {
      busy(true);
      try { const r = await gen.call("run", { jobId: S.job.id }); S.job = r.job; genJobs.set(pid, r.job); } catch (er) { genErr(er); }
      busy(false); poll();
    });
    $("#gcancel", pg)?.addEventListener("click", async () => {
      if (!await confirmBox("停止生成", "已生成的内容保留。确定停止？", "停止", "取消", true)) return;
      busy(true);
      try { const r = await gen.call("cancel", { jobId: S.job.id }); S.job = r.job; genJobs.delete(pid); stopGenPoll(); } catch (er) { genErr(er); }
      busy(false);
    });
  }
  draw(); poll();
}
function aiSettingsView() {
  setBar("AI 服务", "#/settings"); setTab("settings");
  const pg = render(`<div class="card" id="ai-box"><div class="muted">正在读取…</div></div>`);
  const show = () => { if (pg.isConnected) renderAISettings($("#ai-box", pg), ai, { toast, sound: k => playSound(k === "success" ? "correct" : k === "error" ? "wrong" : "click") }); };
  ai.refresh().then(show, e => { if (ai.ready() === "AI 服务暂不可用") show(); else if (pg.isConnected) $("#ai-box", pg).innerHTML = `<div class="muted">${esc(e?.message || e)}</div>`; });
}

// ---------- router ----------
let leaving = false;
async function onHashChange() {
  const to = location.hash;
  if (guard) {
    const msg = guard(to);
    if (msg) {
      history.replaceState(null, "", curHash);
      if (leaving) return; // 已经有一个「离开此页面？」确认框
      leaving = true;
      let go; try { go = await confirmBox("离开此页面？", msg, "离开", "取消", false, false); } finally { leaving = false; }
      if (!go) return;
      guard = null; history.pushState(null, "", to);
    }
  }
  route();
}
function route(fromSync) {
  const keep0 = fromSync === true;
  curHash = location.hash;
  const h = location.hash.replace(/^#\/?/, "").split("/");
  if (!fromSync) guard = null;
  if (!(h[0] === "settings" && h[1] === "account")) sessionStorage.removeItem(LOGIN_FROM);
  if (!["exam", "prac", "k", "ce"].includes(h[0])) document.body.classList.remove("busy");
  if (h[0] !== "c") readObs?.disconnect();
  if (h[0] !== "gen" && !(keep0 && genTimer)) stopGenPoll();
  const keep = fromSync === true; const y = window.scrollY;
  if (!keep && !(h[0] === "c" && h[3])) window.scrollTo(0, 0);
  switch (h[0]) {
    case "p": projectView(h[1]); break;
    case "c": chapterView(h[1], h[2], keep ? null : h[3]); break;
    case "prac": practiceView(h[1], h[2]); break;
    case "exam": examView(h[1], h[2], h[3]); break;
    case "wrong": wrongView(h[1]); break;
    case "pm": projectMenuView(h[1]); break;
    case "k": pointEditView(h[1], h[2]); break;
    case "ce": practiceEditView(h[1], h[2]); break;
    case "import": importView(h[1]); break;
    case "gen": genView(h[1]); break;
    case "settings": settingsView(h[1]); break;
    default: homeView(); savePos("#/");
  }
  if (keep) window.scrollTo(0, y);
}

// ---------- 示例项目 ----------
const DEMO_ID = "lp-demo-boki3";
const DEMO = {
  name: "示例：簿記3級 入门", exam: "日商簿記3級",
  desc: "",
  qtypes: [{ id: "choice", name: "选择题", ui: "choice" }, { id: "tf", name: "判断题", ui: "tf" }, { id: "fill", name: "填空题", ui: "fill" }, { id: "shiwake", name: "仕訳", ui: "journal" }, { id: "calc", name: "计算题", ui: "num" }],
  examCfg: { count: 10, minutes: 10 },
  chapters: [
    {
      id: "c1", title: "簿記的基本", intro: "先弄清楚簿記在记什么、用什么方式记。",
      points: [
        { id: "c1-k1", title: "五大要素", body: "簿記把所有交易分成 **五个要素** 来记录：\n\n| 要素 | 日语 | 例子 |\n|---|---|---|\n| 资产 | 資産 | 現金、普通預金、売掛金、建物 |\n| 负债 | 負債 | 買掛金、借入金 |\n| 净资产 | 純資産（資本） | 資本金 |\n| 收益 | 収益 | 売上、受取利息 |\n| 费用 | 費用 | 仕入、給料、支払家賃 |\n\n> 资产 = 负债 + 净资产（貸借対照表）\n> 收益 − 费用 = 利润（損益計算書）",
          quiz: [{ id: "q1", type: "choice", q: "「買掛金」属于哪个要素？", options: ["資産", "負債", "純資産", "収益"], answer: "B", note: "買掛金是赊购商品后**将来要付的钱**，是负债。反过来，赊销后将来能收的钱是売掛金（资产）。" }] },
        { id: "c1-k2", title: "借方和贷方", body: "仕訳把一笔交易拆成左右两边：左边叫 **借方**，右边叫 **贷方**。左右金额一定相等。\n\n各要素 **增加** 时记在哪一边：\n\n- 資産・費用 增加 → 借方（左）\n- 負債・純資産・収益 增加 → 贷方（右）\n- 减少时记在相反的一边\n\n> 口诀：资产费用在左边，其他三个在右边。",
          quiz: [{ id: "q2", type: "tf", q: "現金増加时，记在贷方（右边）。", answer: "错", note: "現金是资产，资产增加记在**借方（左边）**。" }] },
      ],
      practice: [
        { id: "p1", type: "choice", q: "下面哪一个是「費用」？", options: ["売掛金", "受取利息", "支払家賃", "資本金"], answer: 3, note: "支払家賃（支付的房租）是费用。売掛金=资产，受取利息=收益，資本金=净资产。" },
        { id: "p2", type: "tf", q: "借方合计和贷方合计一定相等。", answer: "对", note: "每笔仕訳左右金额相等，所以合计也相等，这叫**貸借平均の原理**。" },
        { id: "p3", type: "fill", q: "資産 ＝ 負債 ＋（　　）", answer: ["純資産", "資本", "净资产"], note: "貸借対照表的等式：資産 ＝ 負債 ＋ 純資産。" },
      ],
    },
    {
      id: "c2", title: "商品买卖的仕訳", intro: "3級最常考的就是商品买卖。这里用「三分法」记账。",
      points: [
        { id: "c2-k1", title: "赊购：仕入と買掛金", body: "用三分法时，买进商品记 **仕入**（费用，借方）。\n\n不付现金、以后再付的叫 **掛け**，记 **買掛金**（负债，贷方）。\n\n例：商品 10,000 円赊购。\n\n| 借方 | 金额 | 贷方 | 金额 |\n|---|---|---|---|\n| 仕入 | 10,000 | 買掛金 | 10,000 |",
          quiz: [{ id: "q3", type: "choice", q: "现金购入商品 5,000 円，贷方科目是？", options: ["仕入", "現金", "買掛金", "売上"], answer: "B", note: "付现金 → 現金（资产）减少 → 记在贷方。借方是仕入。" }] },
        { id: "c2-k2", title: "赊销：売上と売掛金", body: "卖出商品记 **売上**（收益，贷方）。\n\n以后收钱的叫 **売掛金**（资产，借方）。\n\n例：商品 20,000 円赊销。\n\n| 借方 | 金额 | 贷方 | 金额 |\n|---|---|---|---|\n| 売掛金 | 20,000 | 売上 | 20,000 |\n\n> 收到货款时：借方 現金 / 贷方 売掛金。",
          quiz: [{ id: "q4", type: "shiwake", q: "商品 20,000 円を掛けで売り上げた。仕訳しなさい。", answer: { debit: [{ acct: "売掛金", amt: 20000 }], credit: [{ acct: "売上", amt: 20000 }] }, note: "赊销 → 売掛金（资产）增加在借方，売上（收益）增加在贷方。" }] },
      ],
      practice: [
        { id: "p4", type: "choice", q: "赊销商品 30,000 円的仕訳，正确的是？", options: ["売掛金 30,000 / 売上 30,000", "売上 30,000 / 売掛金 30,000", "現金 30,000 / 売上 30,000", "仕入 30,000 / 買掛金 30,000"], answer: "A", note: "赊销 → 売掛金（资产）增加在借方，売上（收益）增加在贷方。" },
        { id: "p5", type: "tf", q: "三分法里，买进商品时借方记「仕入」。", answer: "对", note: "三分法用 仕入・売上・繰越商品 三个科目，买进时借方是仕入。" },
        { id: "p6", type: "shiwake", q: "商品 8,000 円を仕入れ、代金は現金で支払った。仕訳しなさい。", answer: { debit: [{ acct: "仕入", amt: 8000 }], credit: [{ acct: "現金", amt: 8000 }] }, note: "买进商品 → 仕入（费用）在借方；付现金 → 現金（资产）减少在贷方。" },
        { id: "p7", type: "calc", q: "期首商品 5,000 円、当期仕入 40,000 円、期末商品 7,000 円のとき、売上原価はいくら？\n\n$$\\text{売上原価} = \\text{期首商品} + \\text{当期仕入} - \\text{期末商品}$$", answer: 38000, unit: "円", note: "5,000 + 40,000 − 7,000 = **38,000 円**。" },
      ],
    },
  ],
};

// ---------- 启动 ----------
async function main() {
  applyDisplay();
  // 先确认会话和本机数据归属，再读进内存（shared/store.js）
  await store.start();
  sb = store.sb; sbUser = store.user; booted = true;
  // 启动时没有指定页面 → 回到上次看到的地方
  const startHash = location.hash.replace(/^#\/?/, "");
  const before = lastPos();
  if (!startHash && before?.hash && before.hash !== "#/") history.replaceState(null, "", posUrl(before));
  // 捕获阶段：比共用弹层的 hashchange 先跑，考试中再次离开时先把网址改回来，「离开此页面？」弹层不会被当成跳页关掉（R28-15）
  window.addEventListener("hashchange", onHashChange, true);
  route();
  setInterval(tickExams, 1000); tickExams();
  if (sb && sbUser && !store.locked) {
    await syncNow();
    // 另一台设备上看到了更新的位置：首次同步后跳过去
    const after = get("lpos")?.data;
    if (!startHash && after && after.at > (before?.at || 0) + 1000 && after.hash && after.hash !== "#/" && !guard) location.hash = posUrl(after);
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") syncNow(); else tickExams(); });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
}
main().catch(e => { console.error(e); view().innerHTML = `<div class="empty">启动失败：${esc(e.message)}</div>`; });

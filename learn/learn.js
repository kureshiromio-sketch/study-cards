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
import { broadcast, onBroadcast, idbGetMany, withSyncLock, ensureOwner, wipeLocal } from "../shared/db-guard.js";
// 版本号：上线时最后一位数字加一（1.01 → 1.02），上线前的测试版改字母（a → b）
const VERSION = "1.01a";
const SUPABASE_ESM = "../vendor/supabase.js";

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const sid = () => uid().replace(/-/g, "").slice(0, 10);
const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));
function toast(msg, ms = 2400) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms); }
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
  katexP.then(k => els.forEach(el => { if (el.dataset.done) return; try { k.render(el.dataset.tex, el, { throwOnError: false, displayMode: el.classList.contains("math-block") }); el.dataset.done = 1; } catch {} })).catch(() => {});
}

// ---------- local store（与旧版共用 IndexedDB）----------
const items = new Map();
let idb;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("study-cards", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("items", { keyPath: "id" }); r.result.createObjectStore("meta"); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
// 一次事务写入（新增/修改 + 删除），写完通知其他同时打开的页面
function idbWrite(list) {
  if (!list.length) return Promise.resolve();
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
// puts: [{kind,id,data}]，dels: [id]，一起写
function writeBatch(puts = [], dels = [], delay) {
  const now = Date.now(); const its = [];
  for (const x of puts) its.push({ id: x.id, kind: x.kind, data: x.data, updated_at: now, deleted: false, dirty: true });
  for (const id of dels) { const old = items.get(id); if (old && !old.deleted) its.push({ ...old, deleted: true, updated_at: now, dirty: true }); }
  its.forEach(it => items.set(it.id, it));
  const p = idbWrite(its); scheduleSync(delay); return p;
}
const put = (kind, id, data, delay) => writeBatch([{ kind, id, data }], [], delay);
const remove = ids => writeBatch([], ids);

// 其他页面（旧版或另一个标签）写了数据库 → 读进内存
onBroadcast(async msg => {
  if (!idb) return;
  if (msg.type === "wipe") { await reloadItems(); P = null; if (!guard) route(true); return; }
  if (msg.type !== "items") return;
  const fresh = await idbGetMany(idb, msg.ids); let changed = false;
  for (const it of fresh) { const cur = items.get(it.id); if (!cur || it.updated_at >= cur.updated_at) { items.set(it.id, it); if (/^l/.test(it.kind)) changed = true; } }
  if (changed && !document.body.classList.contains("busy") && !guard) route(true);
});

// ---------- cloud sync（和旧版相同的 items 表）----------
const settings = (() => { try { return JSON.parse(localStorage.getItem("sc_settings") || "{}"); } catch { return {}; } })();
const sbUrl = () => settings.supabaseUrl || window.APP_CONFIG?.SUPABASE_URL || "";
const sbKey = () => settings.supabaseKey || window.APP_CONFIG?.SUPABASE_ANON_KEY || "";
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
async function reloadItems() { items.clear(); for (const it of await idbAll()) items.set(it.id, it); }
// 登录的账号和本机数据的归属不一致 → 清空本机数据后重新从云端拉
async function checkOwner() { if (sbUser && await ensureOwner(idb, sbUser.id)) { await reloadItems(); P = null; toast("已切换账号，本机数据已换成这个账号的", 3500); } }
function scheduleSync(delay = 4000) { if (!sb || !sbUser) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), delay); }
async function syncNow(manual = false) {
  if (!sb || !sbUser) { if (manual) toast("请先登录"); return false; }
  if (syncing) return false;
  const r = await withSyncLock(() => doSync(manual));
  if (r === false && manual && !syncing) toast("另一个页面正在同步，稍后再试");
  return r;
}
async function doSync(manual) {
  syncing = true; setDot("busy");
  let changed = false;
  try {
    await checkOwner();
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
          items.set(r.id, it); toSave.push(it); if (/^l/.test(r.kind)) changed = true;
        }
        since = r.server_ts;
      }
      await idbWrite(toSave);
      if (data.length < 1000) break;
    }
    await meta(metaKey, since);
    const dirty = [...items.values()].filter(it => it.dirty);
    for (let i = 0; i < dirty.length; i += 500) {
      const chunk = dirty.slice(i, i + 500);
      const rows = chunk.map(it => ({ user_id: sbUser.id, id: it.id, kind: it.kind, data: it.data, updated_at: it.updated_at, deleted: it.deleted }));
      const { error } = await sb.from("items").upsert(rows, { onConflict: "user_id,id" });
      if (error) throw error;
      const saved = [];
      for (const it of chunk) { const cur = items.get(it.id); if (cur && cur.updated_at === it.updated_at) { cur.dirty = false; saved.push(cur); } }
      await idbWrite(saved);
    }
    setDot("ok"); if (manual) toast("同步完成");
    // 正在答题或编辑时不刷新页面，免得打断
    if (changed && !document.body.classList.contains("busy") && !guard) route(true);
  } catch (e) { console.error(e); setDot("err"); if (manual) toast("同步失败：" + (e.message || e)); }
  finally { syncing = false; }
  return changed;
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
    case "essay": case "self": return typeof pick === "object" ? (pick.text ? `<div class="md">${md(pick.text)}</div>` : "（没有写）") : pick === "ok" ? "自评：会" : "自评：不会";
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
  const submit = mode === "instant" && !locked ? `<button class="q-submit">${u === "essay" ? "写完了，看参考答案" : "提交"}</button>` : "";
  switch (u) {
    case "choice": case "tf": case "multi": {
      const opts = u === "tf" ? tfOptions(q) : q.options || [];
      const picked = i => (u === "multi" ? (pick || []).includes(i) : pick != null && Number(pick) === i);
      return `<div class="opts ${u === "tf" ? "tf" : ""}">${opts.map((o, i) => {
        let cls = "";
        if (locked && mode !== "exam") { const right = u === "multi" ? q.answer.includes(i) : i === Number(q.answer); if (right) cls = "right"; else if (picked(i)) cls = "wrong"; }
        else if (picked(i)) cls = "picked";
        return `<button class="opt ${cls}" data-${u === "multi" ? "multi" : "pick"}="${i}" ${dis}>${u === "tf" ? "" : `<span class="n">${LETTERS[i]}</span>`}<span>${inline(o)}</span></button>`;
      }).join("")}</div>${u === "multi" ? `${locked ? "" : `<div class="muted">可选多项${q.partial ? "，按选对的比例给分" : ""}</div>`}${submit}` : ""}`;
    }
    case "fill": return `<div class="fill-row"><input class="a-text" value="${esc(pick ?? "")}" placeholder="输入答案" ${dis} autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>${submit}`;
    case "num": return `<div class="fill-row"><input class="a-text" inputmode="decimal" value="${esc(pick ?? "")}" placeholder="输入数值" ${dis} autocomplete="off">${q.unit ? `<span class="unit">${esc(q.unit)}</span>` : ""}</div>${submit}`;
    case "journal": {
      if (locked && mode !== "exam") return `<div class="muted" style="margin-top:8px">你的分录：</div>${hasAnswer(p, q, pick) ? jTable(pick) : "未作答"}`;
      const rows = Math.max(pick?.debit?.length || 0, pick?.credit?.length || 0, q.answer?.debit?.length || 0, q.answer?.credit?.length || 0, 1);
      const cell = (side, i, f) => `<input class="j-in" data-side="${side}" data-i="${i}" data-f="${f}" value="${esc(pick?.[side]?.[i]?.[f] ?? "")}" ${f === "amt" ? 'inputmode="numeric"' : ""} placeholder="${f === "amt" ? "金额" : "科目"}" ${dis}>`;
      return `<div class="jin"><div class="jin-head"><span>借方</span><span>贷方</span></div>${Array.from({ length: rows }, (_, i) => `<div class="jin-row">${cell("debit", i, "acct")}${cell("debit", i, "amt")}${cell("credit", i, "acct")}${cell("credit", i, "amt")}</div>`).join("")}
        ${locked ? "" : `<button class="small ghost j-add">＋ 加一行</button>`}</div>${submit}`;
    }
    case "essay":
      if (locked && mode !== "exam") return pick?.text ? `<div class="note"><div class="muted">你的答案</div><div class="md">${md(pick.text)}</div></div>` : "";
      return `<textarea class="a-essay" placeholder="写下你的答案" ${dis}>${esc(pick?.text ?? "")}</textarea>${submit}`;
    default:
      if (mode === "exam") return `<textarea class="a-essay" placeholder="作答（可选，交卷后看答案自评）">${esc(pick?.text ?? "")}</textarea>`;
      return locked ? "" : `<div class="row" style="margin-top:12px"><button class="secondary self-show">看答案</button></div>`;
  }
}
// 自评：论述题按评分要点打勾，其他题选会/不会
function selfGradeHTML(p, q) {
  return `<div class="note"><b>参考答案</b><div class="md">${md(q.answer)}</div>${q.note ? `<div class="md">${md(q.note)}</div>` : ""}</div>
    ${q.rubric?.length ? `<div class="rubric"><div class="muted">对照评分要点，勾选你答到的：</div>${q.rubric.map((r, i) => `<label class="chk"><input type="checkbox" data-r="${i}"> ${inline(r)}</label>`).join("")}<button class="secondary rubric-go">确认自评</button></div>`
      : `<div class="row" style="margin-top:10px"><button class="secondary self-ok">我做对了</button><button class="ghost self-ng">没做对</button></div>`}`;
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
  const finish = (box, q, pick) => {
    const tmp = document.createElement("div");
    tmp.innerHTML = qHTML(p, q, { pick, mode: "instant", locked: true, num: box.dataset.num, compact: box.classList.contains("compact") });
    const nb = tmp.firstElementChild; box.replaceWith(nb); renderMath(nb);
    const sc = grade(p, q, pick);
    if (sc == null) nb.dataset.pending = JSON.stringify(pick ?? { text: "", self: null });
    else onAnswer(q, pick, sc);
  };
  root.addEventListener("click", e => {
    const box = e.target.closest(".qbox[data-mode=instant]"); if (!box) return;
    const q = find(box.dataset.qid); if (!q) return;
    const t = e.target;
    if (t.closest(".j-add")) return addJournalRow(box);
    const mb = t.closest("[data-multi]"); if (mb && !mb.disabled) return mb.classList.toggle("picked");
    const pb = t.closest("[data-pick]");
    if (pb && !pb.disabled) return finish(box, q, +pb.dataset.pick);
    if (t.closest(".q-submit")) { const pick = readPick(box, p, q); if (pick === undefined) return toast("先作答"); return finish(box, q, pick); }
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
  const proj = { ...(prev.proj || {}) }; if (pid && get(pid)) proj[pid] = { hash, point: point || "" };
  const pos = { hash, point: point || "", at: Date.now(), proj };
  try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch {}
  clearTimeout(savePos.t); savePos.t = setTimeout(() => put("lpos", "lpos", pos, 15000), 1500);
}
function forgetProjectPos(pid) {
  const pos = lastPos(); if (!pos) return;
  if (pos.proj) delete pos.proj[pid];
  if (pos.hash.includes("/" + pid)) { pos.hash = "#/"; pos.point = ""; }
  pos.at = Date.now();
  try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch {}
  put("lpos", "lpos", pos);
}

// ---------- 页面框架 ----------
const view = () => $("#view");
// 每次渲染换一个新的页面容器：旧容器上的监听器随之丢弃
function render(html) { const pg = document.createElement("div"); pg.className = "page"; pg.innerHTML = html; view().replaceChildren(pg); renderMath(pg); return pg; }
function setBar(title, back, more) {
  $("#title").textContent = title;
  const bk = $("#back"); bk.style.visibility = back ? "visible" : "hidden"; bk.onclick = () => { location.hash = back; };
  const m = $("#bar-more"); if (more) { m.style.display = ""; m.href = more; } else m.style.display = "none";
}
function setTab(t) { document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
const modals = new Set();
function confirmBox(title, msg, okText = "确定", cancelText = "取消", danger) {
  return new Promise(res => {
    const w = document.createElement("div"); w.className = "modal";
    w.innerHTML = `<div class="modal-card"><h3>${esc(title)}</h3><div class="muted" style="white-space:pre-wrap">${esc(msg)}</div><div class="row" style="margin-top:14px">${cancelText ? `<button class="ghost c">${esc(cancelText)}</button>` : ""}<button class="${danger ? "danger" : ""} o">${esc(okText)}</button></div></div>`;
    document.body.append(w);
    const done = v => { if (!w.isConnected) return; w.remove(); modals.delete(done); res(v); };
    modals.add(done);
    w.querySelector(".o").onclick = () => done(true); w.querySelector(".c")?.addEventListener("click", () => done(false));
    w.onclick = e => { if (e.target === w) done(false); };
  });
}
const closeModals = () => [...modals].forEach(f => f(false));
function promptBox(title, value = "") {
  return new Promise(res => {
    const w = document.createElement("div"); w.className = "modal";
    w.innerHTML = `<div class="modal-card"><h3>${esc(title)}</h3><input class="pi" value="${esc(value)}"><div class="row" style="margin-top:14px"><button class="ghost c">取消</button><button class="o">确定</button></div></div>`;
    document.body.append(w); const inp = w.querySelector(".pi"); inp.focus(); inp.select();
    const done = v => { if (!w.isConnected) return; w.remove(); modals.delete(done); res(v); }; modals.add(done);
    w.querySelector(".o").onclick = () => done(inp.value.trim() || null); w.querySelector(".c").onclick = () => done(null);
    inp.onkeydown = e => { if (e.key === "Enter") done(inp.value.trim() || null); };
  });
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
      return `<div class="card proj">
        <a class="proj-main" href="#/p/${p.id}">
          <h3>${esc(p.data.name)}</h3>
          <div class="muted">${esc(p.data.exam || "")}${p.data.exam ? " · " : ""}${pr.chapters} 章 · 学完 ${pr.done} 章 · 知识点已读 ${pr.seen}/${pr.points}</div>
          <div class="deck-bar"><div style="width:${pr.points ? Math.round(pr.seen / pr.points * 100) : 0}%"></div></div>
        </a>
        ${pr.chapters ? `<a class="btn cont" href="${esc(lp ? posUrl(lp) : `#/p/${p.id}`)}">${lp ? `继续学习：${esc(posLabel(p.id, lp))}` : "开始学习"} ›</a>` : `<a class="btn secondary cont" href="#/pm/${p.id}">还没有内容，去导入 ›</a>`}
        <div class="quick"><a href="#/p/${p.id}">章节目录</a><a href="#/exam/${p.id}">模拟考试</a><a href="#/wrong/${p.id}">错题本${pr.wrong ? ` <b>${pr.wrong}</b>` : ""}</a><a href="#/pm/${p.id}">设置</a></div>
      </div>`;
    }).join("") : `<div class="empty">还没有学习项目。<br>可以先看看示例，了解知万物怎么用。</div>`}
    <div class="row" style="margin-top:8px"><button id="new-p" class="secondary">＋ 新建学习项目</button><button id="imp" class="secondary">导入项目</button></div>
    ${ps.some(p => p.id === DEMO_ID) ? "" : `<button id="demo" class="ghost" style="width:100%;margin-top:8px">添加示例项目（簿記3級 入门）</button>`}
    <div class="muted" style="text-align:center;margin-top:22px">旧版刷题 App 照常可用：<a href="../">打开旧版</a></div>`);
  $("#new-p", pg).onclick = async () => { const name = await promptBox("学习项目名称"); if (!name) return; const id = "lp-" + sid(); await put("lp", id, { name, exam: "", qtypes: DEFAULT_QTYPES, order: ps.length }); location.hash = `#/pm/${id}`; };
  $("#imp", pg).onclick = () => { location.hash = "#/import"; };
  $("#demo", pg)?.addEventListener("click", async () => { const plan = planImport(DEMO, { pid: DEMO_ID }); if (plan.errors.length) return toast(plan.errors[0], 5000); await applyImport(plan); toast("已添加示例项目"); location.hash = `#/p/${DEMO_ID}`; });
}

// ---------- 学习项目：进度 + 章节目录 + 模拟考 / 错题本 ----------
function projectView(pid) {
  const p = get(pid); if (!p) return homeView();
  setBar(p.data.name, "#/", `#/pm/${pid}`); setTab("home");
  const cs = chaptersOf(pid), st = statOf(pid), pr = progressOf(pid);
  const ex = activeExam(pid);
  render(`
    ${p.data.desc ? `<div class="card md">${md(p.data.desc)}</div>` : ""}
    ${cs.length ? `<div class="card">${bar("知识点已读", pr.seen, pr.points)}${bar("课后练习完成", pr.pracDone, pr.pracTotal)}${bar("题目已掌握（连续答对 2 次）", pr.mastered, pr.questions)}</div>
    <div class="row quick-row"><a class="btn" href="#/exam/${pid}">${ex ? "继续模拟考" : "模拟考试"}</a><a class="btn secondary" href="#/wrong/${pid}">错题本${pr.wrong ? `（${pr.wrong}）` : ""}</a></div>
    <div class="section-title">章节</div>
    <div class="card chap-list">${cs.map((c, i) => {
      const ks = pointsOf(c.id), seen = ks.filter(k => st.seen[k.id]).length, prc = st.prac[c.id], done = st.done[c.id];
      return `<a class="chap" href="#/c/${pid}/${c.id}">
        <span class="chap-no ${done ? "done" : ""}">${done ? "✓" : i + 1}</span>
        <span class="grow"><b>${esc(c.data.title)}</b><span class="muted">知识点 ${seen}/${ks.length} 已读${practiceOf(c).length ? ` · 练习 ${prc ? `${fmtScore(prc.last)}/${prc.total}` : "未做"}` : ""}${done ? " · 已学完" : ""}</span></span><span class="muted">›</span></a>`;
    }).join("")}</div>` : `<div class="empty">这个项目还没有章节。<br><a href="#/pm/${pid}">去导入内容或添加章节 ›</a></div>`}`);
  savePos(`#/p/${pid}`);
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
    ${ed ? `<div class="edit-banner"><span>内容管理模式</span><button class="small" id="ed-off">完成</button></div>` : ""}
    ${c.data.intro ? `<div class="chap-intro md">${md(c.data.intro)}</div>` : ""}
    ${ks.map((k, j) => `<section class="point" id="k-${esc(k.id)}" data-k="${esc(k.id)}">
      <h2>${i + 1}.${j + 1} ${esc(k.data.title)}${st.seen[k.id] ? ` <span class="seen">已读</span>` : ""}</h2>
      ${k.data.flag ? `<div class="tag bad" style="margin-bottom:6px">已标记有误</div>` : ""}
      ${ed ? `<div class="ed-row"><a class="btn small secondary" href="#/k/${pid}/${k.id}">修改</a><button class="small ghost" data-mv="${j}" data-d="-1" ${j ? "" : "disabled"}>上移</button><button class="small ghost" data-mv="${j}" data-d="1" ${j < ks.length - 1 ? "" : "disabled"}>下移</button><button class="small danger" data-delk="${k.id}">删除</button></div>` : ""}
      <div class="md body">${md(k.data.body)}</div>
      ${(k.data.quiz || []).length ? `<div class="mini-quiz"><div class="mini-title">小练习</div>${k.data.quiz.map(q => qHTML(p, q, { compact: true, pick: st.mini[q.id], locked: st.mini[q.id] !== undefined })).join("")}</div>` : ""}
    </section>`).join("") || `<div class="empty">这一章还没有知识点。</div>`}
    <div class="chap-end">
      ${miniDone ? `<button class="ghost" id="redo-mini">重做本章小练习</button>` : ""}
      <button class="${st.done[cid] ? "secondary" : "ghost"}" id="mark-done">${st.done[cid] ? "✓ 本章已学完（点击取消）" : "标记本章已学完"}</button>
      ${prac.length ? `<button id="go-prac" class="big">进入课后练习（${prac.length} 题）</button>` : `<div class="muted">这一章没有课后练习</div>`}
      ${next ? `<a class="btn secondary" href="#/c/${pid}/${next.id}">下一章：${esc(next.data.title)} ›</a>` : `<a class="btn secondary" href="#/p/${pid}">回到章节目录</a>`}
      ${ed ? `<div class="row"><a class="btn secondary" href="#/k/${pid}/new-${cid}">＋ 添加知识点</a><a class="btn secondary" href="#/ce/${pid}/${cid}">编辑课后练习</a></div>` : `<button class="ghost" id="ed-on">管理本章内容（修改、添加、排序）</button>`}
    </div>`);
  bindInstant(pg, p, id => qmap.get(id), (q, pick, sc) => { const s = statOf(pid); s.mini[q.id] = pick; saveStat(pid, s, 8000); recordQ(pid, q, sc); });
  $("#redo-mini", pg)?.addEventListener("click", () => { const s = statOf(pid); for (const id of qmap.keys()) delete s.mini[id]; saveStat(pid, s); chapterView(pid, cid, cur); });
  $("#mark-done", pg).onclick = () => { const s = statOf(pid); if (s.done[cid]) delete s.done[cid]; else s.done[cid] = Date.now(); saveStat(pid, s); chapterView(pid, cid, cur); };
  $("#go-prac", pg)?.addEventListener("click", () => { location.hash = `#/prac/${pid}/${cid}`; });
  $("#ed-on", pg)?.addEventListener("click", () => { sessionStorage.setItem("zw_edit", "1"); chapterView(pid, cid, cur); });
  $("#ed-off", pg)?.addEventListener("click", () => { sessionStorage.removeItem("zw_edit"); chapterView(pid, cid, cur); });
  pg.querySelectorAll("[data-mv]").forEach(b => b.onclick = () => { const j = +b.dataset.mv, d = +b.dataset.d; const list = ks.slice(); [list[j], list[j + d]] = [list[j + d], list[j]]; writeBatch(list.map((k, n) => ({ kind: "lk", id: k.id, data: { ...k.data, order: n } }))); chapterView(pid, cid, ks[j].id); });
  pg.querySelectorAll("[data-delk]").forEach(b => b.onclick = async () => { const k = get(b.dataset.delk); if (!await confirmBox("删除知识点", `「${k.data.title}」和它的小练习会被删除。`, "删除", "取消", true)) return; await remove([k.id]); chapterView(pid, cid); });
  // 读到哪：知识点在屏幕中部停留 1.5 秒算已读，并记住位置
  readObs?.disconnect();
  const timers = new Map();
  const save = () => savePos(`#/c/${pid}/${cid}`, cur);
  const markSeen = kid => { if (!pg.isConnected) return; const s = statOf(pid); if (s.seen[kid]) return; s.seen[kid] = Date.now(); saveStat(pid, s, 8000); pg.querySelector(`#k-${CSS.escape(kid)} h2`)?.insertAdjacentHTML("beforeend", ` <span class="seen">已读</span>`); };
  readObs = new IntersectionObserver(es => {
    for (const e of es) {
      const kid = e.target.dataset.k;
      if (e.isIntersecting) { if (kid !== cur) { cur = kid; save(); } if (!timers.has(kid)) timers.set(kid, setTimeout(() => markSeen(kid), 1500)); }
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
      if (!restart && (saved || (P?.pid === pid && P.key === key))) toast("内容有更新，练习重新开始");
      if (!qs.length) { toast("没有可练的题"); return projectView(pid); }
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
  $("#prev", pg).onclick = () => { P.idx--; saveP(); practiceView(pid, key); };
  $("#next", pg).onclick = () => { P.idx++; saveP(); window.scrollTo(0, 0); practiceView(pid, key); };
}
function practiceDone(p, key, qm, back) {
  const pid = p.id;
  const res = P.qids.map(id => ({ q: qm.get(id), pick: P.ans[id] })).filter(r => r.q);
  const score = res.reduce((s, r) => s + (grade(p, r.q, r.pick) || 0), 0);
  if (!P.recorded) {
    P.recorded = true; try { localStorage.setItem(practiceKey(pid, key), JSON.stringify(P)); } catch {}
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
    <div class="muted" style="text-align:center">${key === "wrong" ? "错题练习" : "课后练习 · " + esc(get(key).data.title)} · 点每题看解析</div>
    ${resultList(p, res)}
    <div class="row" style="margin-top:14px"><button class="ghost" id="again">再练一次</button>${next ? `<a class="btn" href="#/c/${pid}/${next.id}">下一章 ›</a>` : `<a class="btn" href="${back}">返回</a>`}</div>`);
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
  guard = to => (to.startsWith(`#/exam/${pid}`) ? null : "考试还没交卷。退出后计时继续，可以随时回来接着考。");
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
    <div class="row exam-tools"><button class="small ${ex.marks?.[q.id] ? "" : "ghost"}" id="mark">${ex.marks?.[q.id] ? "★ 已标记待检查" : "☆ 标记待检查"}</button><button class="small ghost" id="clear">清除答案</button></div>
    <div class="study-actions">
      <div class="row"><button class="ghost" id="prev" ${ex.idx ? "" : "disabled"}>上一题</button><a class="btn secondary" href="#/exam/${pid}/sheet">答题卡</a><button id="next">${ex.idx + 1 < ex.qs.length ? "下一题" : "去交卷"}</button></div></div>`);
  tickExams();
  const box = $(".qbox", pg);
  // 作答后马上更新已答数、进度条
  const refresh = () => { const n = answeredCount(p, ex); $("#es-ans", pg).textContent = n; $("#es-mark", pg).textContent = markCount(ex); $("#es-bar", pg).style.width = n / ex.qs.length * 100 + "%"; };
  const setPick = v => { if (v === undefined) delete ex.ans[q.id]; else ex.ans[q.id] = v; saveEx(); refresh(); };
  box.addEventListener("click", e => {
    if (e.target.closest(".j-add")) return addJournalRow(box);
    const m = e.target.closest("[data-multi]"); if (m) { m.classList.toggle("picked"); return setPick(readPick(box, p, q)); }
    const b = e.target.closest("[data-pick]"); if (!b) return;
    box.querySelectorAll("[data-pick]").forEach(x => x.classList.toggle("picked", x === b)); setPick(+b.dataset.pick);
  });
  box.addEventListener("input", () => setPick(readPick(box, p, q)));
  $("#mark", pg).onclick = () => { ex.marks ||= {}; if (ex.marks[q.id]) delete ex.marks[q.id]; else ex.marks[q.id] = 1; saveEx(); examView(pid); };
  $("#clear", pg).onclick = () => { setPick(undefined); examView(pid); };
  $("#prev", pg).onclick = () => { ex.idx--; saveEx(); window.scrollTo(0, 0); examView(pid); };
  $("#next", pg).onclick = () => { if (ex.idx + 1 < ex.qs.length) { ex.idx++; saveEx(); window.scrollTo(0, 0); examView(pid); } else location.hash = `#/exam/${pid}/sheet`; };
}
async function askSubmit(p, pid) {
  const ex = activeExam(pid); if (!ex) return;
  const left = ex.qs.length - answeredCount(p, ex), marks = markCount(ex);
  const msg = [left ? `还有 ${left} 题没有作答（按 0 分计）。` : "所有题都答了。", marks ? `有 ${marks} 题标记了待检查。` : ""].filter(Boolean).join("\n");
  if (await confirmBox("确定交卷吗？", msg, "交卷", "再检查一下")) submitExam(pid, "manual");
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
  document.body.classList.remove("busy");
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
    <div class="muted" style="text-align:center">${fmtDate(ex.startedAt)} · 用时 ${fmtTime(ex.secs || 0)}${ex.reason === "timeout" ? " · 时间到自动交卷" : ""}</div>
    ${pending ? `<div class="card warn-card">有 ${pending} 题需要你对照参考答案自评，展开后打分，总分会更新。</div>` : ""}
    <div class="muted" style="margin-top:10px">这是交卷时的试卷快照，之后修改或删除题目不会影响这份成绩。</div>
    ${resultList(p, res, { selfGrade: true, marks: ex.marks })}
    <div class="row" style="margin-top:14px"><a class="btn ghost" href="#/p/${pid}">回到目录</a><a class="btn" href="#/exam/${pid}">再考一次</a></div>`);
  pg.addEventListener("click", e => {
    const t = e.target; const boxEl = t.closest(".self-box"); if (!boxEl || !t.closest(".self-ok, .self-ng, .rubric-go")) return;
    let self = t.closest(".self-ok") ? 1 : 0;
    if (t.closest(".rubric-go")) { const cs = boxEl.querySelectorAll("[data-r]"); self = [...cs].filter(c => c.checked).length / cs.length; }
    const qid = boxEl.dataset.qid; const open = new Set([...pg.querySelectorAll("details[open]")].map(d => +d.dataset.i));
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
  const hist = `${old?.submitted ? `<a class="btn ghost" style="display:block" href="#/exam/${pid}/result">查看上次成绩（${fmtScore(old.score)}/${old.qs.length}）</a>` : ""}
    ${st.exams.length ? `<div class="section-title">考试记录（点开看当时的试卷）</div><div class="card">${st.exams.slice().reverse().map(e => `<a class="list-item link" href="#/exam/${pid}/h/${esc(e.id)}"><span class="grow">${fmtDate(e.at)}</span><b>${fmtScore(e.score)}/${e.total}</b><span class="muted">${fmtTime(e.secs || 0)} ›</span></a>`).join("")}</div>` : ""}`;
  if (!qm.size) { render(`<div class="empty">这个项目还没有题目。</div>${hist}`); return; }
  const pg = render(`
    <div class="card">
      <label style="margin-top:0">范围</label>
      <select id="scope"><option value="all">全部章节</option><option value="read">学过的章节</option><option value="wrong">未掌握的错题</option>${cs.map((c, i) => `<option value="${esc(c.id)}">第${i + 1}章 ${esc(c.data.title)}</option>`).join("")}</select>
      <label>题数（<span id="pool-n"></span>）</label><input id="count" type="number" min="1" inputmode="numeric">
      <label>限时（分钟，0 = 不限时）</label><input id="mins" type="number" min="0" inputmode="numeric" value="${cfg.minutes ?? 0}">
      <button id="start" style="width:100%;margin-top:14px">开始考试</button>
    </div>${hist}`);
  const upd = () => { const n = pool($("#scope", pg).value).length; $("#pool-n", pg).textContent = `可出 ${n} 题`; const c = $("#count", pg); c.max = n; c.value = n ? Math.max(1, Math.min(+c.value || cfg.count || 20, n)) : 0; };
  $("#count", pg).value = cfg.count || 20; upd();
  $("#scope", pg).onchange = () => { $("#count", pg).value = cfg.count || 20; upd(); };
  $("#start", pg).onclick = async () => {
    const list = pool($("#scope", pg).value); const n = Math.floor(+$("#count", pg).value);
    if (!list.length) return toast("这个范围没有题");
    if (!(n >= 1 && n <= list.length)) return toast(`题数请填 1 到 ${list.length}`);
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
    <div class="seg">${[["open", "未掌握"], ["all", "做错过的全部"], ["star", "收藏"]].map(([k, v]) => `<button class="${filter === k ? "on" : ""}" data-f="${k}">${v}</button>`).join("")}</div>
    <div class="muted" style="margin:8px 2px">答错的题自动放进来，连续答对 2 次移出，做错的记录保留。这和旧版刷题 App 是同一个错题本，在那边也能看到、移出。</div>
    ${list.length ? `<button id="drill" style="width:100%">只练这 ${list.length} 题</button>
    <div class="card res-list">${list.map(([id, v]) => {
      const r = R(id); const ci = cs.findIndex(c => c.id === v.chapterId); const k = v.pointId && get(v.pointId);
      return `<details class="res ${r.wrong && !r.inBook ? "ok" : r.wrong ? "bad" : ""}"><summary><span class="mark">${r.wrong && !r.inBook ? "✓" : r.wrong ? "✗" : "★"}</span>${esc(plain(v.q.q).slice(0, 24))}</summary>
        <div class="muted">错 ${r.wrong || 0} 次 · 对 ${r.right || 0} 次${r.lastAt ? ` · 最近 ${fmtDate(r.lastAt)}` : ""} · 第${ci + 1}章${k ? `「${esc(k.data.title)}」` : " 课后练习"}</div>
        <div class="q-text md">${md(v.q.q)}</div>
        ${["choice", "multi"].includes(qui(p, v.q)) ? `<ol class="opt-list" type="A">${v.q.options.map(o => `<li>${inline(o)}</li>`).join("")}</ol>` : ""}
        <div class="ans"><span class="muted">正确答案：</span>${answerHTML(p, v.q)}</div>${v.q.note ? `<div class="note md">${md(v.q.note)}</div>` : ""}
        <div class="row" style="margin-top:8px"><a class="btn small secondary" href="#/c/${pid}/${v.chapterId}${k ? "/" + k.id : ""}">看知识点</a><button class="small ghost" data-star="${esc(id)}">${r.star ? "★ 已收藏" : "☆ 收藏"}</button>${r.inBook ? `<button class="small ghost" data-out="${esc(id)}">移出</button>` : ""}</div></details>`;
    }).join("")}</div>` : `<div class="empty">${filter === "star" ? "还没有收藏的题。" : "没有错题，继续保持！"}</div>`}`);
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
      <a class="list-item link" href="#/import/${pid}"><span class="grow">导入 / 更新内容（JSON，先预览再写入）</span><span class="muted">›</span></a>
      <a class="list-item link" href="#" id="export"><span class="grow">导出这个项目（JSON，可分享、备份、恢复）</span><span class="muted">›</span></a>
      <div class="list-item"><span class="grow">上传考纲·教材·真题，AI 生成章节和知识点</span><span class="tag">第二期</span></div>
    </div>
    <div class="section-title">基本信息</div>
    <div class="card">
      <label style="margin-top:0">项目名称</label><input id="name" value="${esc(p.data.name)}">
      <label>考试名称</label><input id="exam" value="${esc(p.data.exam || "")}" placeholder="例：日商簿記3級">
      <label>简介（显示在章节目录上方，可留空）</label><textarea id="desc" class="prose" style="min-height:70px">${esc(p.data.desc || "")}</textarea>
      <button id="save" class="small" style="margin-top:8px">保存</button>
    </div>
    <div class="section-title">章节</div>
    <div class="card">${cs.map((c, i) => `<div class="ch-row"><div class="ch-title">${i + 1}. ${esc(c.data.title)}</div>
      <div class="ch-btns"><button class="ghost" data-mv="${i}" data-d="-1" ${i ? "" : "disabled"} aria-label="上移">↑</button><button class="ghost" data-mv="${i}" data-d="1" ${i < cs.length - 1 ? "" : "disabled"} aria-label="下移">↓</button><button class="ghost" data-ren="${c.id}">改名</button><a class="btn ghost" href="#/ce/${pid}/${c.id}">练习题</a><button class="danger" data-del="${c.id}">删除</button></div></div>`).join("") || `<div class="muted">还没有章节</div>`}
      <button id="add-c" class="secondary" style="width:100%;margin-top:10px">＋ 添加章节</button></div>
    <div class="section-title">题型</div>
    <div class="card"><div class="muted">每个学习项目自己定义有哪些题型。导入的题目用「代号」标明题型；答题界面决定怎么作答和判分。</div>
      ${qtypesOf(p).map((t, i) => `<div class="qt-row" data-i="${i}"><input class="qt-name" value="${esc(t.name)}" placeholder="名称"><input class="qt-id" value="${esc(t.id)}" placeholder="代号"><select class="qt-ui">${Object.entries(UIS).map(([k, v]) => `<option value="${k}" ${t.ui === k ? "selected" : ""}>${v}</option>`).join("")}</select><button class="small ghost qt-del" aria-label="删除">✕</button></div>`).join("")}
      <div class="row" style="margin-top:8px"><button id="qt-add" class="small secondary">＋ 题型</button><button id="qt-save" class="small">保存题型</button></div></div>
    <div class="section-title">模拟考默认设置</div>
    <div class="card"><div class="row"><div><label style="margin-top:0">题数</label><input id="ex-n" type="number" min="1" value="${p.data.examCfg?.count || 20}"></div><div><label style="margin-top:0">限时（分钟）</label><input id="ex-m" type="number" min="0" value="${p.data.examCfg?.minutes || 0}"></div></div>
      <button id="ex-save" class="small" style="margin-top:8px">保存</button></div>
    <div class="section-title">其他</div>
    <div class="card"><div class="row"><button id="reset" class="ghost">清空学习记录</button><button id="del" class="danger">删除项目</button></div></div>`);
  const upd = patch => put("lp", pid, { ...get(pid).data, ...patch });
  $("#save", pg).onclick = () => { upd({ name: $("#name", pg).value.trim() || "未命名项目", exam: $("#exam", pg).value.trim(), desc: $("#desc", pg).value }); toast("已保存"); };
  $("#export", pg).onclick = e => { e.preventDefault(); download(`${p.data.name}.zhiwanwu.json`, JSON.stringify(exportProject(pid), null, 1)); };
  $("#ex-save", pg).onclick = () => { upd({ examCfg: { count: Math.max(1, Math.floor(+$("#ex-n", pg).value) || 20), minutes: Math.max(0, +$("#ex-m", pg).value || 0) } }); toast("已保存"); };
  $("#add-c", pg).onclick = async () => { const t = await promptBox("章节名称"); if (!t) return; const key = sid(); await put("lc", `lc_${pid}_${key}`, { projectId: pid, key, order: (cs.at(-1)?.data.order ?? -1) + 1, title: t, intro: "", practice: [] }); projectMenuView(pid); };
  pg.querySelectorAll("[data-ren]").forEach(b => b.onclick = async () => { const c = get(b.dataset.ren); const t = await promptBox("章节名称", c.data.title); if (!t) return; await put("lc", c.id, { ...c.data, title: t }); projectMenuView(pid); });
  pg.querySelectorAll("[data-mv]").forEach(b => b.onclick = () => { const i = +b.dataset.mv, d = +b.dataset.d; const list = cs.slice(); [list[i], list[i + d]] = [list[i + d], list[i]]; writeBatch(list.map((c, j) => ({ kind: "lc", id: c.id, data: { ...c.data, order: j } }))); projectMenuView(pid); });
  pg.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { const c = get(b.dataset.del); if (!await confirmBox("删除章节", `「${c.data.title}」和其中的知识点、练习题都会删除。`, "删除", "取消", true)) return; await remove([c.id, ...pointsOf(c.id).map(k => k.id)]); projectMenuView(pid); });
  const readQT = () => [...pg.querySelectorAll(".qt-row")].map(r => ({ name: r.querySelector(".qt-name").value.trim(), id: r.querySelector(".qt-id").value.trim(), ui: r.querySelector(".qt-ui").value }));
  $("#qt-add", pg).onclick = () => { const qt = readQT(); qt.push({ id: "type" + (qt.length + 1), name: "新题型", ui: "self" }); upd({ qtypes: qt }); projectMenuView(pid); };
  pg.querySelectorAll(".qt-del").forEach(b => b.onclick = () => b.closest(".qt-row").remove());
  $("#qt-save", pg).onclick = () => {
    const qt = readQT(); const err = validateQtypes(qt); if (err) return toast(err, 4000);
    const used = new Set([...questionsOf(pid).values()].map(v => v.q.type)); const missing = [...used].filter(t => !qt.some(x => x.id === t));
    if (missing.length) return toast(`还有题目在用这些题型，不能删：${missing.join("、")}`, 4000);
    upd({ qtypes: qt }); toast("题型已保存");
  };
  $("#reset", pg).onclick = async () => {
    if (!await confirmBox("清空学习记录", "已读、练习成绩、错题、收藏、小练习作答、模拟考记录和试卷都会清空，内容不变。", "清空", "取消", true)) return;
    resetProjectState(pid, false); toast("已清空");
  };
  $("#del", pg).onclick = async () => {
    if (!await confirmBox("删除项目", `「${p.data.name}」的所有章节、知识点和学习记录都会删除，不能恢复。\n建议先「导出这个项目」留个备份。`, "删除", "取消", true)) return;
    resetProjectState(pid, true); location.hash = "#/";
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
  if (u === "choice" || u === "multi") fields = `<label>选项（一行一个）</label>${ta("f-opts", f.opts, "选项A\n选项B\n选项C")}
    <label>${u === "multi" ? "正确选项（可多个，如 A,C）" : "正确选项（A / B / C…）"}</label><input class="f-ans" value="${esc(f.ans)}">
    ${u === "multi" ? `<label class="chk"><input type="checkbox" class="f-partial" ${f.partial ? "checked" : ""}> 部分得分（按选对的比例给分，选错扣分）</label>` : ""}`;
  else if (u === "tf") fields = `<label>正确答案</label><select class="f-ans"><option value="">请选择</option><option ${f.ans === "对" ? "selected" : ""}>对</option><option ${f.ans === "错" ? "selected" : ""}>错</option></select>
    <label>两个按钮的文字（可留空 = 正确 / 错误）</label>${ta("f-opts", f.opts, "○\n×", 50)}`;
  else if (u === "fill") fields = `<label>可接受的答案（一行一个，任一个都算对）</label>${ta("f-ans", f.ans, "答案", 50)}
    <label>判分方式</label><select class="f-match"><option value="">跟随题型（默认宽松）</option>${Object.entries(MATCHES).map(([k, v]) => `<option value="${k}" ${f.match === k ? "selected" : ""}>${v}</option>`).join("")}</select>`;
  else if (u === "num") fields = `<div class="row"><div><label>正确数值</label><input class="f-ans" inputmode="decimal" value="${esc(f.ans)}"></div><div><label>允许误差 ±</label><input class="f-tol" inputmode="decimal" value="${esc(f.tol)}" placeholder="0"></div><div><label>单位</label><input class="f-unit" value="${esc(f.unit)}" placeholder="円"></div></div>`;
  else if (u === "journal") fields = `<label>正确分录（一行一条：借 科目 金额 / 贷 科目 金额）</label>${ta("f-ans", f.ans, "借 仕入 10000\n贷 買掛金 10000")}`;
  else if (u === "essay") fields = `<label>参考答案</label>${ta("f-ans", f.ans, "")}<label>评分要点（一行一条，自评时逐条打勾）</label>${ta("f-rubric", f.rubric, "要点1\n要点2", 60)}`;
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
  const out = forms.map((f, i) => { const raw = formToRaw(p, f); if (raw._bad) { errors.push(`第 ${i + 1} 题：分录「${raw._bad}」看不懂，要写成「借 科目 金额」`); return null; } return buildQ(qt, raw, `第 ${i + 1} 题`, errors); });
  const ids = new Set(); for (const q of out) if (q) { if (ids.has(q.id)) errors.push(`题目 id「${q.id}」重复`); ids.add(q.id); }
  return { questions: out.filter(Boolean), errors };
}
// 通用编辑页：编辑的是独立的草稿副本，保存时才写入；草稿自动存本机，离开前提醒未保存
function editorPage({ pid, draftKey, title, back, head, initial, forms, onSave, validate, onDelete, label }) {
  const p = get(pid);
  let state = clone({ ...initial, forms });
  const saved = JSON.stringify(state);
  let dirty = false;
  try { const d = JSON.parse(localStorage.getItem(draftKey) || "null"); if (d && JSON.stringify(d.state) !== saved) { state = d.state; dirty = true; toast("已恢复上次没保存的草稿", 3000); } } catch {}
  setBar(title, back);
  document.body.classList.add("busy");
  const here = location.hash;
  guard = to => (dirty && to !== here ? "有修改还没保存。离开的话，草稿会留在这台设备上，下次打开这里时恢复。" : null);
  const store = () => { dirty = JSON.stringify(state) !== saved; try { if (dirty) localStorage.setItem(draftKey, JSON.stringify({ state, at: Date.now() })); else localStorage.removeItem(draftKey); } catch {} };
  const done = () => { try { localStorage.removeItem(draftKey); } catch {} dirty = false; guard = null; };
  const collect = pg => { pg.querySelectorAll("[data-field]").forEach(el => { state[el.dataset.field] = el.type === "checkbox" ? el.checked : el.value; }); readForms(pg, state.forms); };
  const draw = () => {
    const pg = render(`${head(state)}
      <div class="section-title">${esc(label)}（${state.forms.length} 题）</div>
      ${state.forms.map((f, i) => qFormHTML(p, f, i)).join("")}
      <button id="add-q" class="secondary" style="width:100%">＋ 添加一道题</button>
      <div id="ferr" class="err-text"></div>
      <div class="study-actions"><div class="row">${onDelete ? `<button id="del" class="danger">删除</button>` : ""}<button id="cancel" class="ghost">放弃修改</button><button id="save">保存</button></div></div>`);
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
      if (err.length) { $("#ferr", pg).textContent = err.slice(0, 8).join("\n"); $("#ferr", pg).scrollIntoView({ block: "center" }); return toast("有内容需要修改，见下方提示", 3000); }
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
      <label>讲解（支持 **粗体**、- 列表、> 要点、| 表格 |、\`\`\`代码\`\`\`、$公式$、![图](网址)）</label><textarea data-field="body" class="prose" style="min-height:240px">${esc(s.body)}</textarea>
      <label class="chk"><input type="checkbox" data-field="flag" ${s.flag ? "checked" : ""}> 标记这个知识点有误</label></div>`,
    validate: (s, qs) => [...(String(s.title).trim() ? [] : ["请填写标题"]), ...(dupIds(pid, qs, k.id) ? [dupIds(pid, qs, k.id)] : [])],
    onSave: async (s, quiz) => { const cur = get(k.id)?.data || k.data; await put("lk", k.id, { ...cur, title: s.title.trim(), body: s.body, quiz, flag: s.flag || undefined }); return `#/c/${pid}/${cid}/${k.id}`; },
    onDelete: isNew ? null : async () => { if (!await confirmBox("删除知识点", `「${k.data.title}」和它的小练习会被删除。`, "删除", "取消", true)) return null; await remove([k.id]); return `#/c/${pid}/${cid}`; },
  });
}
function practiceEditView(pid, cid) {
  const p = get(pid), c = get(cid); if (!p || !c || c.data.projectId !== pid) return projectView(pid);
  editorPage({
    pid, draftKey: `zw_draft_${pid}_prac_${cid}`, title: `课后练习 · ${c.data.title}`, back: `#/c/${pid}/${cid}`, label: "课后练习",
    initial: {}, forms: (c.data.practice || []).map(q => toForm(p, q)),
    head: () => (c.data.practice || []).length ? "" : `<div class="muted">这一章还没有单独的课后练习，现在课后练习用的是各知识点的小练习。在这里加题后，课后练习就改用这里的题。</div>`,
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
  const d = qs.find(q => others.has(q.id)); return d ? `题目 id「${d.id}」和项目里别的题重复了` : null;
}

// ---------- 导入：校验 → 预览 → 一次写入 ----------
const UI_KEYS = Object.keys(UIS);
function validateQtypes(qt) {
  if (!Array.isArray(qt) || !qt.length) return "题型列表不能为空";
  const seen = new Set();
  for (const [i, t] of qt.entries()) {
    if (!t || typeof t !== "object") return `题型第 ${i + 1} 项格式不对`;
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
  if (!o || typeof o !== "object" || Array.isArray(o)) return fail("格式不对，应该是 {…}");
  if (typeof o.q !== "string" || !o.q.trim()) return fail("缺少题目 q");
  const type = o.type == null ? (Array.isArray(o.options) ? "choice" : "") : String(o.type);
  const t = qtypes.find(x => x.id === type); if (!t) return fail(`题型「${type || "（空）"}」不在这个项目的题型列表里`);
  if (o.note != null && typeof o.note !== "string") return fail("解析 note 要是文字");
  if (o.id != null && ((typeof o.id !== "string" && typeof o.id !== "number") || !String(o.id).trim())) return fail("id 要是文字");
  const q = { id: o.id != null ? String(o.id).trim() : "q-" + sid(), type, q: o.q.trim(), note: (o.note || "").trim() };
  if (o.flag) q.flag = true;
  const a = o.answer, u = t.ui;
  const needOpts = () => {
    if (!Array.isArray(o.options)) return fail("选项 options 要是数组，例如 [\"甲\",\"乙\"]");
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
    if (!list.length || list.some(x => (typeof x !== "string" && typeof x !== "number") || !String(x).trim())) return fail("填空题答案要是文字，或者文字数组（多个答案都算对）");
    q.answer = list.map(x => String(x).trim());
    if (o.match != null && o.match !== "") { if (!MATCHES[o.match]) return fail(`match 只能是：${Object.keys(MATCHES).join(" / ")}`); q.match = o.match; }
  }
  else if (u === "num") {
    const n = typeof a === "number" ? a : parseNum(a); if (!Number.isFinite(n)) return fail(`数值题答案「${a ?? ""}」不是数字`);
    q.answer = n;
    if (o.tol != null && o.tol !== "") { const tl = typeof o.tol === "number" ? o.tol : parseNum(o.tol); if (!Number.isFinite(tl) || tl < 0) return fail("允许误差 tol 要是 0 或正数"); if (tl) q.tol = tl; }
    if (o.unit != null) { if (typeof o.unit !== "string") return fail("单位 unit 要是文字"); if (o.unit.trim()) q.unit = o.unit.trim(); }
  }
  else if (u === "journal") {
    if (!a || typeof a !== "object" || !Array.isArray(a.debit) || !Array.isArray(a.credit) || !a.debit.length || !a.credit.length) return fail("分录答案要写成 {\"debit\":[{\"acct\":\"仕入\",\"amt\":10000}],\"credit\":[…]}");
    const side = (arr, nm) => { const out = []; for (const r of arr) { const amt = typeof r?.amt === "number" ? r.amt : parseNum(r?.amt); if (!r || typeof r.acct !== "string" || !r.acct.trim() || !Number.isFinite(amt) || amt <= 0) return fail(`${nm}有一行科目或金额不对`); out.push({ acct: r.acct.trim(), amt }); } return out; };
    const d = side(a.debit, "借方"); if (!d) return null; const c = side(a.credit, "贷方"); if (!c) return null;
    const sum = s => s.reduce((x, r) => x + r.amt, 0); if (Math.abs(sum(d) - sum(c)) > 1e-6) return fail(`借方合计 ${sum(d)} 和贷方合计 ${sum(c)} 不相等`);
    q.answer = { debit: d, credit: c };
  }
  else {
    if (a != null && typeof a !== "string" && typeof a !== "number") return fail("参考答案要是文字");
    q.answer = a == null ? "" : String(a);
    if (u === "essay" && o.rubric != null) { if (!Array.isArray(o.rubric) || o.rubric.some(x => typeof x !== "string" || !x.trim())) return fail("评分要点 rubric 要是文字数组"); if (o.rubric.length) q.rubric = o.rubric.map(x => x.trim()); }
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
  if (j.name != null && typeof j.name !== "string") errors.push("name 要是文字");
  if (!Array.isArray(j.chapters)) errors.push("缺少 chapters（章节数组）");
  const pid = opts.pid || "lp-" + sid();
  const raw = items.get(pid); if (raw && !raw.deleted && raw.kind !== "lp") return { errors: ["目标不是学习项目"] };
  const old = get(pid);
  const qtypes = j.qtypes != null ? j.qtypes : old?.data.qtypes || DEFAULT_QTYPES;
  const qtErr = validateQtypes(qtypes); if (qtErr) errors.push(qtErr);
  if (j.examCfg != null && (typeof j.examCfg !== "object" || (j.examCfg.count != null && !(Number.isInteger(j.examCfg.count) && j.examCfg.count > 0)) || (j.examCfg.minutes != null && !(Number(j.examCfg.minutes) >= 0)))) errors.push("examCfg 格式不对：count 是正整数，minutes 是 0 或正数");
  if (errors.length) return { errors };
  const qt = qtypes.map(t => ({ id: t.id.trim(), name: String(t.name || t.id).trim(), ui: t.ui, ...(t.match ? { match: t.match } : {}) }));
  const pdata = { ...(old?.data || {}), name: (j.name || old?.data.name || "未命名项目").trim(), exam: String(j.exam ?? old?.data.exam ?? ""), desc: String(j.desc ?? old?.data.desc ?? ""), qtypes: qt, examCfg: j.examCfg || old?.data.examCfg || { count: 20, minutes: 0 }, order: old?.data.order ?? projects().length };
  const puts = [{ kind: "lp", id: pid, data: pdata }];
  const ckeys = new Set(), kkeys = new Set(), qids = new Set();
  const checkQ = (q, where) => { if (!q) return null; if (qids.has(q.id)) { errors.push(`${where}：题目 id「${q.id}」重复`); return null; } qids.add(q.id); return q; };
  j.chapters.forEach((c, ci) => {
    const cw = `第${ci + 1}章${c?.title ? `「${String(c.title).slice(0, 12)}」` : ""}`;
    if (!c || typeof c !== "object" || Array.isArray(c)) return errors.push(`${cw}：格式不对`);
    if (typeof c.title !== "string" || !c.title.trim()) errors.push(`${cw}：缺少标题 title`);
    if (c.intro != null && typeof c.intro !== "string") errors.push(`${cw}：导语 intro 要是文字`);
    if (c.points != null && !Array.isArray(c.points)) return errors.push(`${cw}：points 要是数组`);
    if (c.practice != null && !Array.isArray(c.practice)) return errors.push(`${cw}：practice 要是数组`);
    const ckey = safeKey(c.id, `c${ci + 1}`); if (ckeys.has(ckey)) errors.push(`${cw}：章节 id「${ckey}」重复`); ckeys.add(ckey);
    const cid = `lc_${pid}_${ckey}`;
    const practice = (c.practice || []).map((o, i) => checkQ(buildQ(qt, o, `${cw} 课后练习第${i + 1}题`, errors), `${cw} 课后练习第${i + 1}题`)).filter(Boolean);
    puts.push({ kind: "lc", id: cid, data: { projectId: pid, key: ckey, order: ci, title: String(c.title || "").trim(), intro: String(c.intro || ""), practice } });
    (c.points || []).forEach((k, ki) => {
      const kw = `${cw} 知识点${ki + 1}${k?.title ? `「${String(k.title).slice(0, 12)}」` : ""}`;
      if (!k || typeof k !== "object" || Array.isArray(k)) return errors.push(`${kw}：格式不对`);
      if (typeof k.title !== "string" || !k.title.trim()) errors.push(`${kw}：缺少标题 title`);
      if (k.body != null && typeof k.body !== "string") errors.push(`${kw}：讲解 body 要是文字`);
      if (k.quiz != null && !Array.isArray(k.quiz)) return errors.push(`${kw}：quiz 要是数组`);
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
  setBar(p ? "导入 / 更新内容" : "导入学习项目", p ? `#/pm/${pid}` : "#/"); setTab("home");
  const pg = render(`
    <div class="card">
      <div class="muted">${p ? `导入的内容会替换「${esc(p.data.name)}」现在的章节和知识点（学习记录按题目 id 保留）。写入前会先给你看改动预览。` : "导入一个完整的学习项目（也可以导入「导出这个项目」得到的文件）。写入前会先预览。"}</div>
      <label class="btn secondary" style="display:block;margin-top:10px">选择 JSON 文件<input id="file" type="file" accept=".json,application/json" hidden></label>
      <label>或者把 JSON 粘贴到这里</label><textarea id="txt" placeholder='{"name":"…","chapters":[…]}'></textarea>
      <button id="check" style="width:100%;margin-top:10px">检查并预览</button>
    </div>
    <div id="out"></div>
    <div class="section-title">格式</div>
    <div class="card"><div class="row"><button id="tpl-dl" class="small secondary">下载模板</button><button id="tpl-use" class="small secondary">把模板填进上面</button></div>
      <details style="margin-top:10px"><summary>格式说明</summary><pre class="fmt">${esc(FORMAT_NOTES)}</pre></details>
      <details style="margin-top:6px"><summary>模板（可以直接导入的 JSON）</summary><pre class="fmt">${esc(JSON.stringify(TEMPLATE, null, 2))}</pre></details></div>`);
  $("#file", pg).onchange = async e => { const f = e.target.files[0]; if (f) $("#txt", pg).value = await f.text(); };
  $("#tpl-dl", pg).onclick = () => download("知万物-模板.json", JSON.stringify(TEMPLATE, null, 2));
  $("#tpl-use", pg).onclick = () => { $("#txt", pg).value = JSON.stringify(TEMPLATE, null, 2); };
  $("#check", pg).onclick = () => {
    const out = $("#out", pg);
    let j; try { j = JSON.parse($("#txt", pg).value); } catch (e) { out.innerHTML = `<div class="card err-card">JSON 格式不对：${esc(e.message)}</div>`; return; }
    const show = target => {
      const plan = planImport(j, { pid: target || undefined });
      if (plan.errors.length) { out.innerHTML = `<div class="card err-card"><b>有 ${plan.errors.length} 个问题，没有导入任何内容：</b><ul>${plan.errors.slice(0, 20).map(e => `<li>${esc(e)}</li>`).join("")}</ul>${plan.errors.length > 20 ? `<div>……还有 ${plan.errors.length - 20} 个</div>` : ""}</div>`; return; }
      const d = plan.diff;
      out.innerHTML = `<div class="card preview"><b>预览：${plan.old ? `更新「${esc(plan.old.data.name)}」` : `新建「${esc(plan.name)}」`}</b>
        <div>${plan.chapters} 章 · ${plan.points} 个知识点 · ${plan.questions} 道题</div>
        ${plan.old ? `<table class="diff"><tr><th></th><th>章节</th><th>知识点</th></tr><tr><td>新增</td><td>${d.add.lc}</td><td>${d.add.lk}</td></tr><tr><td>修改</td><td>${d.mod.lc}</td><td>${d.mod.lk}</td></tr><tr><td class="bad">删除</td><td>${d.del.lc}</td><td>${d.del.lk}</td></tr></table><div class="muted">没变的 ${d.same} 项。</div>` : ""}
        <div class="row" style="margin-top:10px"><button class="ghost" id="imp-cancel">取消</button><button id="imp-go">确认导入</button></div></div>`;
      $("#imp-cancel", out).onclick = () => { out.innerHTML = ""; };
      $("#imp-go", out).onclick = async () => { await applyImport(plan); toast(`已导入 ${plan.chapters} 章、${plan.points} 个知识点`); location.hash = `#/p/${plan.pid}`; };
    };
    // 文件里带着已有项目的 id（从这里导出的）→ 选更新它，还是导入成新项目
    const match = !p && typeof j?.id === "string" && get(j.id)?.kind === "lp" ? get(j.id) : null;
    if (match) {
      out.innerHTML = `<div class="card preview"><b>这个文件对应已有的项目「${esc(match.data.name)}」</b><div class="row" style="margin-top:10px"><button class="secondary" id="as-new">导入成新项目</button><button id="as-upd">更新这个项目</button></div></div>`;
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
    id: "ch1", title: "第1章 标题", intro: "本章导语（可留空）",
    points: [{ id: "ch1-1", title: "知识点标题", body: "讲解内容。\n\n> 要点：……", quiz: [
      { id: "q1", type: "choice", q: "题目", options: ["甲", "乙", "丙"], answer: "B", note: "解析" },
      { id: "q2", type: "tf", q: "题目", answer: "对", note: "解析" },
    ] }],
    practice: [{ id: "q3", type: "fill", q: "题目（　　）", answer: ["答案", "另一种写法"], note: "解析" }],
  }],
};

// ---------- 设置 ----------
function settingsView() {
  setBar("设置"); setTab("settings");
  const pg = render(`
    <div class="section-title">账号与同步</div>
    <div class="card">${!sb ? `<div class="muted">云同步未配置。</div>` : sbUser ? `<div>已登录：<b>${esc(sbUser.email)}</b></div><div class="muted">和旧版刷题 App 用同一个账号，数据互通。</div>
      <div class="row" style="margin-top:10px"><button id="sync">立即同步</button><button id="logout" class="ghost">退出登录</button></div>`
      : `<div class="muted">用旧版刷题 App 的邮箱和密码登录。换另一个账号登录时，这台设备上原来账号的数据会先清掉（云端的不受影响）。</div>
      <label>邮箱</label><input id="em" type="email" autocomplete="username"><label>密码</label><input id="pw" type="password" autocomplete="current-password">
      <button id="login" style="width:100%;margin-top:10px">登录</button><div class="muted" style="margin-top:8px">没有账号或忘记密码：到<a href="../#/settings">旧版的设置</a>里注册或重设。</div>`}</div>
    <div class="section-title">阅读</div>
    <div class="card"><label style="display:flex;justify-content:space-between;margin-top:0">正文字号 <span id="fs-v">${readSize()}</span></label><input id="fs" type="range" min="14" max="24" value="${readSize()}" style="width:100%"></div>
    <div class="section-title">关于</div>
    <div class="card"><div>知万物 ${VERSION}</div><div class="muted">旧版刷题 App：<a href="../">打开旧版</a></div></div>`);
  $("#sync", pg)?.addEventListener("click", () => syncNow(true));
  $("#logout", pg)?.addEventListener("click", async () => {
    if ([...items.values()].some(it => it.dirty)) await syncNow();
    const left = [...items.values()].filter(it => it.dirty).length;
    if (!await confirmBox("退出登录", `退出后这台设备上的学习数据会清掉，下次登录再从云端取回。${left ? `\n还有 ${left} 条修改没同步上去（可能没网），会先存在这台设备上，下次用这个账号登录时再上传。` : ""}`, "退出", "取消")) return;
    await sb.auth.signOut(); sbUser = null; await wipeLocal(idb); await reloadItems(); P = null; setDot(""); settingsView();
  });
  $("#login", pg)?.addEventListener("click", async () => {
    const { data, error } = await sb.auth.signInWithPassword({ email: $("#em", pg).value.trim(), password: $("#pw", pg).value });
    if (error) return toast("登录失败：" + error.message, 4000);
    sbUser = data.session.user; await checkOwner(); toast("登录成功，正在同步…"); await syncNow(); settingsView();
  });
  $("#fs", pg).oninput = e => { localStorage.setItem("zw_fs", e.target.value); $("#fs-v", pg).textContent = e.target.value; applySize(); };
}
const readSize = () => +(localStorage.getItem("zw_fs") || 17);
const applySize = () => document.documentElement.style.setProperty("--read-size", readSize() + "px");

// ---------- router ----------
async function onHashChange() {
  const to = location.hash;
  if (guard) {
    const msg = guard(to);
    if (msg) {
      history.replaceState(null, "", curHash);
      if (!await confirmBox("要离开这个页面吗？", msg, "离开", "留下")) return;
      guard = null; history.pushState(null, "", to);
    }
  }
  route();
}
function route(fromSync) {
  curHash = location.hash;
  const h = location.hash.replace(/^#\/?/, "").split("/");
  if (!fromSync) guard = null;
  if (!["exam", "prac", "k", "ce"].includes(h[0])) document.body.classList.remove("busy");
  if (h[0] !== "c") readObs?.disconnect();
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
    case "settings": settingsView(); break;
    default: homeView(); savePos("#/");
  }
  if (keep) window.scrollTo(0, y);
}

// ---------- 示例项目 ----------
const DEMO_ID = "lp-demo-boki3";
const DEMO = {
  name: "示例：簿記3級 入门", exam: "日商簿記3級",
  desc: "这是一个示例项目，用来体验知万物的用法：按章节读知识点，做每个知识点下面的小练习，读完一章后滑到底进入课后练习，全部学完再做模拟考。可以在右上角 ⋯ 里删除。",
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
  applySize();
  idb = await openDB();
  await reloadItems();
  await initSupabase();
  await checkOwner();
  // 启动时没有指定页面 → 回到上次看到的地方
  const startHash = location.hash.replace(/^#\/?/, "");
  const before = lastPos();
  if (!startHash && before?.hash && before.hash !== "#/") history.replaceState(null, "", posUrl(before));
  window.addEventListener("hashchange", onHashChange);
  route();
  setInterval(tickExams, 1000); tickExams();
  if (sb && sbUser) {
    await syncNow();
    // 另一台设备上看到了更新的位置：首次同步后跳过去
    const after = get("lpos")?.data;
    if (!startHash && after && after.at > (before?.at || 0) + 1000 && after.hash && after.hash !== "#/" && !guard) location.hash = posUrl(after);
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") syncNow(); else { tickExams(); scheduleSync(500); } });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
}
main().catch(e => { console.error(e); view().innerHTML = `<div class="empty">启动失败：${esc(e.message)}</div>`; });

// 知万物（新版）：学习项目 → 章节 → 知识点讲解 + 小题 → 课后练习 → 模拟考
// 和旧版刷题 App 共用同一个网站、同一个 Supabase 账号、同一个本地数据库（IndexedDB "study-cards"）。
// 新增的数据种类（items.kind）：
//   lp   学习项目  { name, exam, desc, qtypes:[{id,name,ui}], examCfg:{count,minutes}, order }
//   lc   章节      { projectId, order, title, intro, practice:[Q] }
//   lk   知识点    { projectId, chapterId, order, title, body, quiz:[Q], flag }
//   lst  学习记录  id = "lst_<项目id>"  { read:{章节id:ts}, prac:{章节id:{best,last,total,at}}, q:{题id:{ok,ng,last}}, exams:[{at,score,total,secs}] }
//   lex  模拟考    id = "lex_<项目id>"  { qids, ans:{题id:作答}, idx, startedAt, submitted, secs }
//   lpos 阅读位置  id = "lpos"         { hash, point, at }
// 题目 Q = { id, type, q, options?, answer, note, flag? }
//   type 是项目题型列表里的 id；题型的 ui 决定答题界面：choice 选择 / tf 判断 / fill 填空，其他（以后的仕訳、计算、论述）先用「看答案自评」
const SUPABASE_ESM = "../vendor/supabase.js";

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const sid = () => uid().replace(/-/g, "").slice(0, 12);
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms); }
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const LETTERS = "ABCDEFGH";
const fmtTime = secs => { secs = Math.max(0, Math.round(secs)); const m = Math.floor(secs / 60), s = secs % 60; return `${m}:${String(s).padStart(2, "0")}`; };
const fmtDate = ts => { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };

// 讲解用的简易 Markdown：标题、粗体、列表、引用（要点框）、表格、代码
function md(s) {
  const lines = String(s ?? "").split("\n"); let out = "", list = null, table = null;
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/＿([^＿\n]+)＿/g, '<span class="ul">$1</span>');
  const closeList = () => { if (list) { out += `</${list}>`; list = null; } };
  const closeTable = () => {
    if (!table) return;
    const rows = table.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r)).map(r => r.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim()));
    out += `<div class="tbl"><table>${rows.map((r, i) => `<tr>${r.map(c => i === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</table></div>`;
    table = null;
  };
  for (const raw of lines) {
    const l = raw.trimEnd();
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
function putMany(list) {
  const now = Date.now(); const its = list.map(x => ({ id: x.id, kind: x.kind, data: x.data, updated_at: now, deleted: false, dirty: true }));
  its.forEach(it => items.set(it.id, it)); idbPutMany(its); scheduleSync(); return its;
}
function remove(ids) {
  const now = Date.now(); const its = [];
  for (const id of ids) { const old = items.get(id); if (!old) continue; const it = { ...old, deleted: true, updated_at: now, dirty: true }; items.set(id, it); its.push(it); }
  idbPutMany(its); scheduleSync();
}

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
function scheduleSync(delay = 4000) { if (!sb || !sbUser) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), delay); }
async function syncNow(manual = false) {
  if (!sb || !sbUser) { if (manual) toast("请先登录"); return false; }
  if (syncing) return false; syncing = true; setDot("busy");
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
          items.set(r.id, it); toSave.push(it); if (/^l/.test(r.kind)) changed = true;
        }
        since = r.server_ts;
      }
      await idbPutMany(toSave);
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
      await idbPutMany(saved);
    }
    setDot("ok"); if (manual) toast("同步完成");
    // 正在答题时不刷新页面，免得打断
    if (changed && !document.body.classList.contains("busy")) route(true);
  } catch (e) { console.error(e); setDot("err"); if (manual) toast("同步失败：" + (e.message || e)); }
  finally { syncing = false; }
  return changed;
}

// ---------- 数据读取 ----------
const DEFAULT_QTYPES = [{ id: "choice", name: "选择题", ui: "choice" }, { id: "tf", name: "判断题", ui: "tf" }, { id: "fill", name: "填空题", ui: "fill" }];
const UI_NAMES = { choice: "选择（点选项）", tf: "判断（对 / 错）", fill: "填空（输入答案）", self: "其他（看答案自评）" };
const byOrder = (a, b) => (a.data.order ?? 0) - (b.data.order ?? 0) || a.updated_at - b.updated_at;
const projects = () => all("lp").sort(byOrder);
const chaptersOf = pid => all("lc").filter(c => c.data.projectId === pid).sort(byOrder);
const pointsOf = cid => all("lk").filter(k => k.data.chapterId === cid).sort(byOrder);
const qtypesOf = p => (p?.data.qtypes?.length ? p.data.qtypes : DEFAULT_QTYPES);
function qui(p, q) {
  const t = qtypesOf(p).find(t => t.id === q.type);
  if (t) return t.ui || "self";
  return ["choice", "tf", "fill"].includes(q.type) ? q.type : q.options?.length ? "choice" : "self";
}
const qtypeName = (p, q) => qtypesOf(p).find(t => t.id === q.type)?.name || { choice: "选择题", tf: "判断题", fill: "填空题" }[q.type] || q.type || "";
const statOf = pid => get("lst_" + pid)?.data || { read: {}, prac: {}, q: {}, exams: [] };
const saveStat = (pid, s, delay) => put("lst", "lst_" + pid, s, delay);
// 项目里全部题目：每章的知识点小题 + 课后练习；返回 Map(题id → {q, chapterId, src})
function questionsOf(pid) {
  const m = new Map();
  for (const c of chaptersOf(pid)) {
    for (const k of pointsOf(c.id)) for (const q of k.data.quiz || []) m.set(q.id, { q, chapterId: c.id, pointId: k.id });
    for (const q of c.data.practice || []) m.set(q.id, { q, chapterId: c.id });
  }
  return m;
}
const practiceOf = c => { const p = c.data.practice || []; return p.length ? p : pointsOf(c.id).flatMap(k => k.data.quiz || []); };

// 判对错
const norm = s => String(s ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
function isRight(p, q, pick) {
  if (pick == null || pick === "") return false;
  const u = qui(p, q);
  if (u === "fill") { const ans = Array.isArray(q.answer) ? q.answer : [q.answer]; return ans.some(a => norm(a) === norm(pick)); }
  if (u === "self") return pick === "ok";
  return Number(pick) === Number(q.answer);
}
const tfOptions = (p, q) => (q.options?.length === 2 ? q.options : ["正确", "错误"]);
function answerText(p, q) {
  const u = qui(p, q);
  if (u === "fill") return (Array.isArray(q.answer) ? q.answer : [q.answer]).join(" / ");
  if (u === "tf") return tfOptions(p, q)[q.answer] ?? "";
  if (u === "choice") return `${LETTERS[q.answer]}. ${q.options?.[q.answer] ?? ""}`;
  return String(q.answer ?? "");
}
function pickText(p, q, pick) {
  if (pick == null || pick === "") return "未作答";
  const u = qui(p, q);
  if (u === "fill") return String(pick);
  if (u === "tf") return tfOptions(p, q)[pick] ?? "";
  if (u === "choice") return `${LETTERS[pick]}. ${q.options?.[pick] ?? ""}`;
  return pick === "ok" ? "自评：会" : "自评：不会";
}
function recordAnswer(pid, qid, ok) {
  const s = statOf(pid); s.q ||= {};
  const r = s.q[qid] || { ok: 0, ng: 0 }; ok ? r.ok++ : r.ng++; r.last = ok ? 1 : 0; s.q[qid] = r;
  saveStat(pid, s, 8000);
}

// ---------- 答题组件 ----------
// mode: "instant" 点了马上判对错（知识点小题、课后练习）；"exam" 只记作答，交卷后再判
function qHTML(p, q, { pick, reveal, num, mode = "instant", compact } = {}) {
  const u = qui(p, q); const ok = reveal && isRight(p, q, pick);
  let body = "";
  if (u === "choice" || u === "tf") {
    const opts = u === "tf" ? tfOptions(p, q) : q.options || [];
    body = `<div class="opts ${u === "tf" ? "tf" : ""}">${opts.map((o, i) => {
      let cls = "";
      if (reveal) { if (i === Number(q.answer)) cls = "right"; else if (Number(pick) === i) cls = "wrong"; }
      else if (pick != null && Number(pick) === i) cls = "picked";
      return `<button class="opt ${cls}" data-pick="${i}" ${reveal && mode === "instant" ? "disabled" : ""}>${u === "tf" ? "" : `<span class="n">${LETTERS[i]}</span>`}<span>${esc(o)}</span></button>`;
    }).join("")}</div>`;
  } else if (u === "fill") {
    body = `<div class="fill-row"><input class="fill-in" value="${esc(pick ?? "")}" placeholder="输入答案" ${reveal ? "disabled" : ""} autocomplete="off" autocapitalize="off">${reveal || mode === "exam" ? "" : `<button class="fill-go small">确定</button>`}</div>`;
  } else if (mode === "exam") {
    body = `<div class="row" style="margin-top:12px"><button class="opt ${pick === "ok" ? "picked" : ""}" data-pick="ok">我会做</button><button class="opt ${pick === "ng" ? "picked" : ""}" data-pick="ng">不会</button></div>`;
  } else if (!reveal) {
    body = `<div class="row" style="margin-top:12px"><button class="secondary self-show">看答案</button></div>`;
  }
  const verdict = reveal ? `<div class="verdict ${ok ? "ok" : "bad"}">${ok ? "✓ 回答正确" : `✗ 正确答案：${esc(answerText(p, q))}`}</div>${q.note ? `<div class="note md">${md(q.note)}</div>` : ""}` : "";
  return `<div class="qbox ${compact ? "compact" : ""}" data-qid="${esc(q.id)}" data-num="${esc(num || "")}">
    <div class="q-meta"><span>${num ? esc(num) + " · " : ""}${esc(qtypeName(p, q))}</span>${q.flag ? `<span class="tag bad">已标记有误</span>` : ""}</div>
    <div class="q-text">${md(q.q)}</div>${body}<div class="qres">${verdict}</div></div>`;
}
// 自评题（以后的仕訳/计算/论述）：先看答案，再选会/不会
function selfRevealHTML(q) { return `<div class="note md"><b>参考答案</b>${md(String(q.answer ?? ""))}${q.note ? md(q.note) : ""}</div><div class="row" style="margin-top:10px"><button class="secondary" data-pick="ok">我做对了</button><button class="ghost" data-pick="ng">没做对</button></div>`; }
// 给一个容器里的所有题绑定「立即判分」
function bindInstant(root, p, find, onAnswer) {
  root.addEventListener("click", e => {
    const box = e.target.closest(".qbox"); if (!box) return;
    const q = find(box.dataset.qid); if (!q) return;
    if (e.target.closest(".self-show")) { box.querySelector(".qres").innerHTML = selfRevealHTML(q); e.target.closest(".row").remove(); return; }
    let pick;
    const b = e.target.closest("[data-pick]");
    if (b) pick = /^\d+$/.test(b.dataset.pick) ? +b.dataset.pick : b.dataset.pick;
    else if (e.target.closest(".fill-go")) { pick = box.querySelector(".fill-in").value.trim(); if (!pick) return toast("先输入答案"); }
    else return;
    const tmp = document.createElement("div");
    tmp.innerHTML = qHTML(p, q, { pick, reveal: true, num: box.dataset.num, compact: box.classList.contains("compact") });
    box.replaceWith(tmp.firstElementChild);
    onAnswer(q, pick, isRight(p, q, pick));
  });
  root.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.classList.contains("fill-in")) e.target.closest(".qbox").querySelector(".fill-go")?.click(); });
}

// ---------- 阅读位置（打开 App 自动回到上次的地方）----------
const POS_KEY = "zw_last";
function savePos(hash, point) {
  const prev = lastPos() || {};
  const pid = (hash.match(/^#\/(?:p|c|prac|exam)\/([^/]+)/) || [])[1];
  const proj = { ...(prev.proj || {}) }; if (pid) proj[pid] = { hash, point: point || "" };
  const pos = { hash, point: point || "", at: Date.now(), proj };
  try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch {}
  clearTimeout(savePos.t); savePos.t = setTimeout(() => put("lpos", "lpos", pos, 15000), 1500);
}
const posUrl = pos => pos.hash + (pos.point && pos.hash.startsWith("#/c/") ? "/" + pos.point : "");
function lastPos() {
  let a = null; try { a = JSON.parse(localStorage.getItem(POS_KEY) || "null"); } catch {}
  const b = get("lpos")?.data;
  return [a, b].filter(Boolean).sort((x, y) => y.at - x.at)[0] || null;
}

// ---------- views ----------
const view = () => $("#view");
function setBar(title, back, more) {
  $("#title").textContent = title;
  const bk = $("#back"); bk.style.visibility = back ? "visible" : "hidden"; bk.onclick = () => { location.hash = back; };
  const m = $("#bar-more"); if (more) { m.style.display = ""; m.href = more; } else m.style.display = "none";
}
function setTab(t) { document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t)); }
function confirmBox(title, msg, okText = "确定", cancelText = "取消", danger) {
  return new Promise(res => {
    const w = document.createElement("div"); w.className = "modal";
    w.innerHTML = `<div class="modal-card"><h3>${esc(title)}</h3><div class="muted" style="white-space:pre-wrap">${esc(msg)}</div><div class="row" style="margin-top:14px"><button class="ghost c">${esc(cancelText)}</button><button class="${danger ? "danger" : ""} o">${esc(okText)}</button></div></div>`;
    document.body.append(w);
    const done = v => { w.remove(); res(v); };
    w.querySelector(".o").onclick = () => done(true); w.querySelector(".c").onclick = () => done(false);
    w.onclick = e => { if (e.target === w) done(false); };
  });
}

// 首页：学习项目列表
function homeView() {
  setBar("知万物"); setTab("home");
  const ps = projects();
  const last = lastPos();
  view().innerHTML = `
    ${ps.length ? ps.map(p => {
      const cs = chaptersOf(p.id), st = statOf(p.id), read = cs.filter(c => st.read?.[c.id]).length;
      const pct = cs.length ? Math.round(read / cs.length * 100) : 0;
      const lp = last?.proj?.[p.id];
      const cont = !cs.length ? `#/pm/${p.id}` : lp ? posUrl(lp) : `#/p/${p.id}`;
      return `<a class="card deck" href="${esc(cont)}">
        <div class="deck-head"><h3>${esc(p.data.name)}</h3><span class="more" data-more="${esc(p.id)}">⋯</span></div>
        <div class="muted">${esc(p.data.exam || "")}${p.data.exam ? " · " : ""}${cs.length} 章</div>
        <div class="deck-bar"><div style="width:${pct}%"></div></div>
        <div class="stats"><span>已读 <b>${read}</b>/${cs.length} 章</span>${st.exams?.length ? `<span>上次模拟考 <b>${st.exams.at(-1).score}</b>/${st.exams.at(-1).total}</span>` : ""}</div>
      </a>`;
    }).join("") : `<div class="empty">还没有学习项目。<br>可以先看看示例，了解知万物怎么用。</div>`}
    <div class="row" style="margin-top:8px"><button id="new-p" class="secondary">＋ 新建学习项目</button><button id="imp" class="secondary">导入内容</button></div>
    ${ps.some(p => p.id === DEMO_ID) ? "" : `<button id="demo" class="ghost" style="width:100%;margin-top:8px">添加示例项目（簿記3級 入门）</button>`}
    <div class="muted" style="text-align:center;margin-top:22px">旧版刷题 App 照常可用：<a href="../">打开旧版</a></div>`;
  view().querySelectorAll("[data-more]").forEach(el => el.onclick = e => { e.preventDefault(); e.stopPropagation(); location.hash = `#/pm/${el.dataset.more}`; });
  $("#new-p").onclick = () => { const id = "lp-" + sid(); put("lp", id, { name: "新的学习项目", exam: "", qtypes: DEFAULT_QTYPES, order: ps.length }); location.hash = `#/pm/${id}`; };
  $("#imp").onclick = () => { location.hash = "#/import"; };
  $("#demo")?.addEventListener("click", () => { importProject(DEMO, { id: DEMO_ID }); toast("已添加示例项目"); location.hash = `#/p/${DEMO_ID}`; });
}

// 学习项目：章节列表 + 模拟考
function projectView(pid) {
  const p = get(pid); if (!p) return homeView();
  setBar(p.data.name, "#/", `#/pm/${pid}`); setTab("home");
  const cs = chaptersOf(pid), st = statOf(pid), qn = questionsOf(pid).size;
  const ex = get("lex_" + pid)?.data;
  view().innerHTML = `
    ${p.data.desc ? `<div class="card md">${md(p.data.desc)}</div>` : ""}
    ${cs.length ? `<div class="card chap-list">${cs.map((c, i) => {
      const pr = st.prac?.[c.id]; const n = pointsOf(c.id).length;
      return `<a class="chap" href="#/c/${pid}/${c.id}">
        <span class="chap-no ${st.read?.[c.id] ? "done" : ""}">${st.read?.[c.id] ? "✓" : i + 1}</span>
        <span class="grow"><b>${esc(c.data.title)}</b><span class="muted">${n} 个知识点${pr ? ` · 练习 ${pr.last}/${pr.total}` : ""}</span></span><span class="muted">›</span></a>`;
    }).join("")}</div>` : `<div class="empty">这个项目还没有章节。<br>点右上角 ⋯ 导入内容或添加章节。</div>`}
    ${qn ? `<div class="section-title">模拟考试</div>
    <div class="card"><div>共 ${qn} 道题可出卷${st.exams?.length ? ` · 已考 ${st.exams.length} 次，最好 ${Math.max(...st.exams.map(e => Math.round(e.score / e.total * 100)))}%` : ""}</div>
      <button id="exam" style="width:100%;margin-top:10px">${ex && !ex.submitted ? "继续模拟考" : "开始模拟考"}</button></div>` : ""}`;
  $("#exam")?.addEventListener("click", () => { location.hash = `#/exam/${pid}`; });
  savePos(`#/p/${pid}`);
}

// 章节阅读：知识点讲解 + 小题，滑到底进入课后练习
let readObs = null;
function chapterView(pid, cid, focus) {
  const p = get(pid), c = get(cid); if (!p || !c) return projectView(pid);
  const cs = chaptersOf(pid), i = cs.findIndex(x => x.id === cid), next = cs[i + 1];
  setBar(`${i + 1}. ${c.data.title}`, `#/p/${pid}`, `#/pm/${pid}`); setTab("home");
  const ks = pointsOf(cid); const prac = practiceOf(c);
  const qmap = new Map(); ks.forEach(k => (k.data.quiz || []).forEach(q => qmap.set(q.id, q)));
  view().innerHTML = `
    ${c.data.intro ? `<div class="chap-intro md">${md(c.data.intro)}</div>` : ""}
    ${ks.map((k, j) => `<section class="point" id="k-${esc(k.id)}" data-k="${esc(k.id)}">
      <div class="point-head"><h2>${i + 1}.${j + 1} ${esc(k.data.title)}</h2><a class="edit-k" href="#/k/${pid}/${k.id}" aria-label="修改">✎</a></div>
      ${k.data.flag ? `<div class="tag bad" style="margin-bottom:6px">已标记有误</div>` : ""}
      <div class="md body">${md(k.data.body)}</div>
      ${(k.data.quiz || []).length ? `<div class="mini-quiz"><div class="mini-title">小练习</div>${k.data.quiz.map(q => qHTML(p, q, { compact: true })).join("")}</div>` : ""}
    </section>`).join("") || `<div class="empty">这一章还没有知识点。<br><a href="#/k/${pid}/new-${cid}">＋ 添加知识点</a></div>`}
    <div class="chap-end">
      <div class="muted">本章看完了</div>
      ${prac.length ? `<button id="go-prac" class="big">进入课后练习（${prac.length} 题）</button>` : `<div class="muted">这一章没有练习题</div>`}
      ${next ? `<a class="btn secondary" href="#/c/${pid}/${next.id}" id="go-next">下一章：${esc(next.data.title)} ›</a>` : `<a class="btn secondary" href="#/p/${pid}">回到章节目录</a>`}
      <a class="muted add-k" href="#/k/${pid}/new-${cid}">＋ 在本章添加知识点</a>
    </div>`;
  bindInstant(view(), p, id => qmap.get(id), (q, pick, ok) => recordAnswer(pid, q.id, ok));
  const markRead = () => { const s = statOf(pid); if (!s.read?.[cid]) { s.read = { ...(s.read || {}), [cid]: Date.now() }; saveStat(pid, s); } };
  $("#go-prac")?.addEventListener("click", () => { markRead(); location.hash = `#/prac/${pid}/${cid}`; });
  $("#go-next")?.addEventListener("click", markRead);
  // 记住读到哪个知识点
  readObs?.disconnect();
  let cur = focus || "";
  const save = () => savePos(`#/c/${pid}/${cid}`, cur);
  readObs = new IntersectionObserver(es => {
    const vis = es.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (vis && vis.target.dataset.k !== cur) { cur = vis.target.dataset.k; save(); }
  }, { rootMargin: "-20% 0px -60% 0px" });
  view().querySelectorAll(".point").forEach(s => readObs.observe(s));
  const endObs = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { markRead(); endObs.disconnect(); } });
  const end = $(".chap-end"); if (end && ks.length) endObs.observe(end);
  save();
  if (focus) requestAnimationFrame(() => { const el = document.getElementById("k-" + focus); if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 60); });
}

// 课后练习：一题一页，马上判分
let P = null; // { pid, cid, qids, idx, ans:{qid:pick} }
function practiceKey(pid, cid) { return `zw_prac_${pid}_${cid}`; }
function practiceView(pid, cid, restart) {
  const p = get(pid), c = get(cid); if (!p || !c) return projectView(pid);
  const qs = practiceOf(c); const qm = new Map(qs.map(q => [q.id, q]));
  if (!P || P.pid !== pid || P.cid !== cid || restart) {
    let saved = null; try { saved = JSON.parse(localStorage.getItem(practiceKey(pid, cid)) || "null"); } catch {}
    P = !restart && saved && saved.qids.every(id => qm.has(id)) ? saved : { pid, cid, qids: qs.map(q => q.id), idx: 0, ans: {} };
  }
  const saveP = () => { try { localStorage.setItem(practiceKey(pid, cid), JSON.stringify(P)); } catch {} };
  saveP();
  setBar(`课后练习 · ${c.data.title}`, `#/c/${pid}/${cid}`);
  document.body.classList.add("busy");
  savePos(`#/prac/${pid}/${cid}`);
  if (P.idx >= P.qids.length) return practiceDone(p, c, qm);
  const q = qm.get(P.qids[P.idx]); const pick = P.ans[q.id];
  const answered = pick !== undefined;
  view().innerHTML = `
    <div class="progress"><div style="width:${P.idx / P.qids.length * 100}%"></div></div>
    <div id="qwrap">${qHTML(p, q, { pick, reveal: answered, num: `第 ${P.idx + 1}/${P.qids.length} 题` })}</div>
    <div class="study-actions"><div class="row">
      <button class="ghost" id="prev" ${P.idx ? "" : "disabled"}>上一题</button>
      <button id="next" ${answered ? "" : "disabled"}>${P.idx + 1 < P.qids.length ? "下一题" : "看结果"}</button></div></div>`;
  bindInstant($("#qwrap"), p, id => qm.get(id), (q, pick, ok) => { P.ans[q.id] = pick; saveP(); recordAnswer(pid, q.id, ok); $("#next").disabled = false; });
  $("#prev").onclick = () => { P.idx--; saveP(); practiceView(pid, cid); };
  $("#next").onclick = () => { P.idx++; saveP(); window.scrollTo(0, 0); practiceView(pid, cid); };
}
function practiceDone(p, c, qm) {
  const pid = p.id, cid = c.id;
  const res = P.qids.map(id => ({ q: qm.get(id), pick: P.ans[id] })).filter(r => r.q);
  const right = res.filter(r => isRight(p, r.q, r.pick)).length;
  if (!P.recorded) {
    P.recorded = true; try { localStorage.setItem(practiceKey(pid, cid), JSON.stringify(P)); } catch {}
    const s = statOf(pid); const old = s.prac?.[cid];
    s.prac = { ...(s.prac || {}), [cid]: { last: right, total: res.length, best: Math.max(right, old?.best || 0), at: Date.now() } };
    s.read = { ...(s.read || {}), [cid]: s.read?.[cid] || Date.now() };
    saveStat(pid, s);
  }
  const cs = chaptersOf(pid), next = cs[cs.findIndex(x => x.id === cid) + 1];
  document.body.classList.remove("busy");
  view().innerHTML = `
    <div class="done-big">${right === res.length ? "🎉" : "📝"}</div>
    <h2 style="text-align:center;margin:6px 0">${right} / ${res.length}</h2>
    <div class="muted" style="text-align:center">课后练习 · ${esc(c.data.title)}</div>
    ${resultList(p, res)}
    <div class="row" style="margin-top:14px"><button class="ghost" id="again">再练一次</button>${next ? `<a class="btn" href="#/c/${pid}/${next.id}">下一章 ›</a>` : `<a class="btn" href="#/p/${pid}">回到目录</a>`}</div>`;
  $("#again").onclick = () => { localStorage.removeItem(practiceKey(pid, cid)); P = null; practiceView(pid, cid, true); };
}
// 结果列表：每题对错，点开看原题和解析
function resultList(p, res) {
  return `<div class="card res-list">${res.map((r, i) => { const ok = isRight(p, r.q, r.pick); return `
    <details class="res ${ok ? "ok" : "bad"}"><summary><span class="mark">${ok ? "✓" : "✗"}</span> 第 ${i + 1} 题 <span class="muted">${esc(String(r.q.q).replace(/\s+/g, " ").slice(0, 26))}</span></summary>
      <div class="q-text md">${md(r.q.q)}</div>
      <div class="muted" style="margin-top:6px">你的答案：${esc(pickText(p, r.q, r.pick))}</div>
      <div class="verdict ${ok ? "ok" : "bad"}">正确答案：${esc(answerText(p, r.q))}</div>
      ${r.q.note ? `<div class="note md">${md(r.q.note)}</div>` : ""}</details>`; }).join("")}</div>`;
}

// 模拟考：整套做完再交卷，交卷后出成绩和每题对错
let examTick = null;
function examView(pid, sub) {
  const p = get(pid); if (!p) return homeView();
  clearInterval(examTick);
  const qm = questionsOf(pid);
  let ex = get("lex_" + pid)?.data;
  setBar("模拟考试", `#/p/${pid}`);
  if (ex && !ex.submitted && ex.qids.some(id => !qm.has(id))) ex = null; // 内容更新过，旧卷作废
  if (!ex || (ex.submitted && sub !== "result")) return examSetup(p, qm, ex);
  savePos(`#/exam/${pid}`);
  if (ex.submitted) return examResult(p, qm, ex);
  document.body.classList.add("busy");
  const saveEx = () => put("lex", "lex_" + pid, ex, 10000);
  if (sub === "sheet") {
    view().innerHTML = `<div class="muted" style="margin-bottom:10px">已答 ${Object.keys(ex.ans).length} / ${ex.qids.length} 题，点格子跳到那题</div>
      <div class="sheet">${ex.qids.map((id, i) => `<a href="#/exam/${pid}" data-j="${i}" class="${ex.ans[id] != null && ex.ans[id] !== "" ? "on" : ""}">${i + 1}</a>`).join("")}</div>
      <div class="study-actions"><div class="row"><button id="submit">交卷</button></div></div>`;
    view().querySelectorAll("[data-j]").forEach(a => a.onclick = () => { ex.idx = +a.dataset.j; saveEx(); });
    $("#submit").onclick = () => askSubmit(p, qm, ex);
    return;
  }
  const q = qm.get(ex.qids[ex.idx]).q, pick = ex.ans[q.id];
  const limit = (ex.minutes || 0) * 60;
  view().innerHTML = `
    <div class="q-meta"><span>第 ${ex.idx + 1}/${ex.qids.length} 题</span><span id="clock"></span></div>
    <div class="progress"><div style="width:${Object.keys(ex.ans).length / ex.qids.length * 100}%"></div></div>
    <div id="qwrap">${qHTML(p, q, { pick, mode: "exam" })}</div>
    <div class="study-actions">
      <div class="row"><button class="ghost" id="prev" ${ex.idx ? "" : "disabled"}>上一题</button><button id="next">${ex.idx + 1 < ex.qids.length ? "下一题" : "答题卡"}</button></div>
      <div class="row"><a class="btn secondary small" href="#/exam/${pid}/sheet">答题卡</a><button class="small ghost" id="submit2">交卷</button></div></div>`;
  const tick = () => {
    const used = (Date.now() - ex.startedAt) / 1000; const el = $("#clock"); if (!el) return clearInterval(examTick);
    el.textContent = limit ? `剩余 ${fmtTime(limit - used)}` : `用时 ${fmtTime(used)}`;
    if (limit && used >= limit) { clearInterval(examTick); toast("时间到，自动交卷"); submitExam(p, qm, ex); }
  };
  tick(); examTick = setInterval(tick, 1000);
  const wrap = $("#qwrap");
  wrap.addEventListener("click", e => {
    const b = e.target.closest("[data-pick]"); if (!b) return;
    const v = /^\d+$/.test(b.dataset.pick) ? +b.dataset.pick : b.dataset.pick;
    ex.ans[q.id] = v; saveEx();
    wrap.querySelectorAll("[data-pick]").forEach(x => x.classList.toggle("picked", x === b));
  });
  wrap.querySelector(".fill-in")?.addEventListener("input", e => { const v = e.target.value.trim(); if (v) ex.ans[q.id] = v; else delete ex.ans[q.id]; saveEx(); });
  $("#prev").onclick = () => { ex.idx--; saveEx(); examView(pid); };
  $("#next").onclick = () => { if (ex.idx + 1 < ex.qids.length) { ex.idx++; saveEx(); window.scrollTo(0, 0); examView(pid); } else location.hash = `#/exam/${pid}/sheet`; };
  $("#submit2").onclick = () => askSubmit(p, qm, ex);
}
async function askSubmit(p, qm, ex) {
  const left = ex.qids.length - Object.keys(ex.ans).length;
  if (await confirmBox("确定交卷吗？", left ? `还有 ${left} 题没有作答，交卷后按错误计分。` : "交卷后会出成绩和每题对错。", "交卷", "再检查一下")) submitExam(p, qm, ex);
}
function submitExam(p, qm, ex) {
  clearInterval(examTick);
  const right = ex.qids.filter(id => isRight(p, qm.get(id).q, ex.ans[id])).length;
  ex.submitted = true; ex.score = right; ex.secs = Math.round((Date.now() - ex.startedAt) / 1000);
  put("lex", "lex_" + p.id, ex);
  const s = statOf(p.id); s.exams = [...(s.exams || []), { at: Date.now(), score: right, total: ex.qids.length, secs: ex.secs }].slice(-30);
  for (const id of ex.qids) { const ok = isRight(p, qm.get(id).q, ex.ans[id]); const r = s.q?.[id] || { ok: 0, ng: 0 }; ok ? r.ok++ : r.ng++; r.last = ok ? 1 : 0; (s.q ||= {})[id] = r; }
  saveStat(p.id, s);
  document.body.classList.remove("busy");
  location.hash = `#/exam/${p.id}/result`;
}
function examResult(p, qm, ex) {
  document.body.classList.remove("busy");
  const res = ex.qids.map(id => ({ q: qm.get(id)?.q, pick: ex.ans[id] })).filter(r => r.q);
  const pct = Math.round(ex.score / res.length * 100);
  view().innerHTML = `
    <div class="done-big">${pct >= 80 ? "🎉" : pct >= 60 ? "👍" : "📝"}</div>
    <h2 style="text-align:center;margin:6px 0">${ex.score} / ${res.length}（${pct}%）</h2>
    <div class="muted" style="text-align:center">用时 ${fmtTime(ex.secs || 0)} · 点每题看原题和解析</div>
    ${resultList(p, res)}
    <div class="row" style="margin-top:14px"><a class="btn ghost" href="#/p/${p.id}">回到目录</a><button id="again">再考一次</button></div>`;
  $("#again").onclick = () => { remove(["lex_" + p.id]); examView(p.id); };
}
function examSetup(p, qm, old) {
  document.body.classList.remove("busy");
  const cs = chaptersOf(p.id); const st = statOf(p.id); const cfg = p.data.examCfg || {};
  const total = qm.size;
  const counts = [10, 20, 30, 50].filter(n => n < total).concat([total]);
  const defCount = Math.min(cfg.count || 20, total);
  view().innerHTML = `
    <div class="card">
      <label style="margin-top:0">范围</label>
      <select id="scope"><option value="all">全部章节（${total} 题）</option>${cs.some(c => st.read?.[c.id]) ? `<option value="read">只出已读章节</option>` : ""}<option value="wrong">只出做错过的题</option></select>
      <label>题数</label><select id="count">${counts.map(n => `<option ${n === defCount ? "selected" : ""}>${n}</option>`).join("")}</select>
      <label>限时（分钟，0 = 不限时）</label><input id="mins" type="number" min="0" value="${cfg.minutes ?? 0}">
      <button id="start" style="width:100%;margin-top:14px">开始考试</button>
    </div>
    ${old?.submitted ? `<a class="btn ghost" style="display:block" href="#/exam/${p.id}/result">查看上次成绩（${old.score}/${old.qids.length}）</a>` : ""}
    ${st.exams?.length ? `<div class="section-title">考试记录</div><div class="card">${st.exams.slice().reverse().map(e => `<div class="list-item"><span class="grow">${fmtDate(e.at)}</span><b>${e.score}/${e.total}</b><span class="muted">${fmtTime(e.secs || 0)}</span></div>`).join("")}</div>` : ""}`;
  $("#start").onclick = () => {
    const scope = $("#scope").value, n = +$("#count").value, mins = Math.max(0, +$("#mins").value || 0);
    let pool = [...qm.entries()];
    if (scope === "read") pool = pool.filter(([, v]) => st.read?.[v.chapterId]);
    if (scope === "wrong") pool = pool.filter(([id]) => st.q?.[id]?.ng);
    if (!pool.length) return toast(scope === "wrong" ? "还没有做错过的题" : "没有可出的题");
    const qids = shuffle(pool).slice(0, n).map(([id]) => id);
    put("lex", "lex_" + p.id, { qids, ans: {}, idx: 0, startedAt: Date.now(), minutes: mins, submitted: false });
    examView(p.id);
  };
}

// ---------- 项目菜单（二级菜单）：导入、题型、章节管理、改名、删除 ----------
function projectMenuView(pid) {
  const p = get(pid); if (!p) return homeView();
  setBar("项目设置", get(pid) && chaptersOf(pid).length ? `#/p/${pid}` : "#/"); setTab("home");
  const cs = chaptersOf(pid);
  view().innerHTML = `
    <div class="section-title">资料与生成</div>
    <div class="card">
      <a class="list-item link" href="#/import/${pid}"><span class="grow">导入 / 更新内容（JSON）</span><span class="muted">›</span></a>
      <div class="list-item"><span class="grow">上传考纲·教材·真题，AI 生成章节和知识点</span><span class="tag">第二期</span></div>
    </div>
    <div class="section-title">基本信息</div>
    <div class="card">
      <label style="margin-top:0">项目名称</label><input id="name" value="${esc(p.data.name)}">
      <label>考试名称</label><input id="exam" value="${esc(p.data.exam || "")}" placeholder="例：日商簿記3級">
      <label>简介（显示在章节目录上方，可留空）</label><textarea id="desc" style="min-height:70px;font-family:inherit">${esc(p.data.desc || "")}</textarea>
      <button id="save" class="small" style="margin-top:8px">保存</button>
    </div>
    <div class="section-title">章节</div>
    <div class="card">${cs.map((c, i) => `<div class="list-item"><span class="grow">${i + 1}. ${esc(c.data.title)}</span>
      <button class="small ghost" data-up="${i}" ${i ? "" : "disabled"}>↑</button><button class="small ghost" data-ren="${c.id}">改名</button><button class="small danger" data-del="${c.id}">删</button></div>`).join("") || `<div class="muted">还没有章节</div>`}
      <button id="add-c" class="small secondary" style="margin-top:10px">＋ 添加章节</button></div>
    <div class="section-title">题型</div>
    <div class="card"><div class="muted">每个学习项目自己定义有哪些题型。导入的题目用这里的「代号」标明题型。</div>
      ${qtypesOf(p).map((t, i) => `<div class="qt-row" data-i="${i}"><input class="qt-name" value="${esc(t.name)}" placeholder="名称"><input class="qt-id" value="${esc(t.id)}" placeholder="代号"><select class="qt-ui">${Object.entries(UI_NAMES).map(([k, v]) => `<option value="${k}" ${t.ui === k ? "selected" : ""}>${v}</option>`).join("")}</select><button class="small ghost qt-del">✕</button></div>`).join("")}
      <div class="row" style="margin-top:8px"><button id="qt-add" class="small secondary">＋ 题型</button><button id="qt-save" class="small">保存题型</button></div></div>
    <div class="section-title">模拟考默认设置</div>
    <div class="card"><div class="row"><div><label style="margin-top:0">题数</label><input id="ex-n" type="number" min="1" value="${p.data.examCfg?.count || 20}"></div><div><label style="margin-top:0">限时（分钟）</label><input id="ex-m" type="number" min="0" value="${p.data.examCfg?.minutes || 0}"></div></div>
      <button id="ex-save" class="small" style="margin-top:8px">保存</button></div>
    <div class="section-title">其他</div>
    <div class="card"><div class="row"><button id="reset" class="ghost">清空学习记录</button><button id="del" class="danger">删除项目</button></div></div>`;
  const upd = patch => { const cur = get(pid); put("lp", pid, { ...cur.data, ...patch }); };
  $("#save").onclick = () => { upd({ name: $("#name").value.trim() || "未命名项目", exam: $("#exam").value.trim(), desc: $("#desc").value }); toast("已保存"); };
  $("#ex-save").onclick = () => { upd({ examCfg: { count: Math.max(1, +$("#ex-n").value || 20), minutes: Math.max(0, +$("#ex-m").value || 0) } }); toast("已保存"); };
  $("#add-c").onclick = () => { const t = prompt("章节名称"); if (!t) return; put("lc", "lc-" + sid(), { projectId: pid, order: (cs.at(-1)?.data.order ?? -1) + 1, title: t.trim(), practice: [] }); projectMenuView(pid); };
  view().querySelectorAll("[data-ren]").forEach(b => b.onclick = () => { const c = get(b.dataset.ren); const t = prompt("章节名称", c.data.title); if (!t) return; put("lc", c.id, { ...c.data, title: t.trim() }); projectMenuView(pid); });
  view().querySelectorAll("[data-up]").forEach(b => b.onclick = () => { const i = +b.dataset.up; const list = cs.slice(); [list[i - 1], list[i]] = [list[i], list[i - 1]]; putMany(list.map((c, j) => ({ kind: "lc", id: c.id, data: { ...c.data, order: j } }))); projectMenuView(pid); });
  view().querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { const c = get(b.dataset.del); if (!await confirmBox("删除章节", `「${c.data.title}」和其中的知识点都会删除。`, "删除", "取消", true)) return; remove([c.id, ...pointsOf(c.id).map(k => k.id)]); projectMenuView(pid); });
  const readQT = () => [...view().querySelectorAll(".qt-row")].map(r => ({ name: r.querySelector(".qt-name").value.trim(), id: r.querySelector(".qt-id").value.trim(), ui: r.querySelector(".qt-ui").value })).filter(t => t.id);
  $("#qt-add").onclick = () => { upd({ qtypes: [...readQT(), { id: "type" + (readQT().length + 1), name: "新题型", ui: "self" }] }); projectMenuView(pid); };
  view().querySelectorAll(".qt-del").forEach(b => b.onclick = () => { b.closest(".qt-row").remove(); });
  $("#qt-save").onclick = () => { const qt = readQT(); if (!qt.length) return toast("至少保留一种题型"); upd({ qtypes: qt }); toast("题型已保存"); };
  $("#reset").onclick = async () => { if (!await confirmBox("清空学习记录", "已读章节、练习成绩、模拟考记录都会清空，内容不变。", "清空", "取消", true)) return; remove(["lst_" + pid, "lex_" + pid]); toast("已清空"); };
  $("#del").onclick = async () => {
    if (!await confirmBox("删除项目", `「${p.data.name}」的所有章节、知识点和学习记录都会删除，不能恢复。`, "删除", "取消", true)) return;
    remove([pid, "lst_" + pid, "lex_" + pid, ...cs.map(c => c.id), ...all("lk").filter(k => k.data.projectId === pid).map(k => k.id)]);
    location.hash = "#/";
  };
}

// ---------- 知识点编辑：讲解 + 小题 ----------
function questionForm(p, q, i) {
  const u = qui(p, q);
  return `<div class="card qform" data-i="${i}">
    <div class="row" style="align-items:center"><select class="f-type">${qtypesOf(p).map(t => `<option value="${esc(t.id)}" ${t.id === q.type ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select><button class="small danger f-del" style="flex:0">删除</button></div>
    <label>题目</label><textarea class="f-q" style="min-height:70px;font-family:inherit">${esc(q.q || "")}</textarea>
    <label class="f-opt-l">选项（一行一个${u === "tf" ? "，判断题可留空 = 正确/错误" : ""}）</label><textarea class="f-opts" style="min-height:70px;font-family:inherit">${esc((q.options || []).join("\n"))}</textarea>
    <label>答案（选择题填 A/B/C…，判断题填 对/错，填空题多个可接受答案用 / 隔开）</label><input class="f-ans" value="${esc(u === "choice" ? (q.answer != null ? LETTERS[q.answer] : "") : u === "tf" ? (q.answer === 0 ? "对" : q.answer === 1 ? "错" : "") : Array.isArray(q.answer) ? q.answer.join(" / ") : q.answer ?? "")}">
    <label>解析</label><textarea class="f-note" style="min-height:60px;font-family:inherit">${esc(q.note || "")}</textarea>
    <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="f-flag" style="width:20px;height:20px" ${q.flag ? "checked" : ""}> 标记有误</label></div>`;
}
function readQuestionForm(p, el, old) {
  const type = el.querySelector(".f-type").value;
  const tmp = { type }; const u = qui(p, tmp);
  const q = { id: old?.id || "q-" + sid(), type, q: el.querySelector(".f-q").value.trim(), note: el.querySelector(".f-note").value.trim() };
  if (el.querySelector(".f-flag").checked) q.flag = true;
  const opts = el.querySelector(".f-opts").value.split("\n").map(s => s.trim()).filter(Boolean);
  const raw = el.querySelector(".f-ans").value.trim();
  const n = normalizeQ({ type, q: q.q, options: opts, answer: raw }, u);
  if (n.error) throw new Error(n.error);
  return { ...q, options: n.options, answer: n.answer };
}
function pointEditView(pid, kid) {
  const p = get(pid); if (!p) return homeView();
  const isNew = kid.startsWith("new-");
  const cid = isNew ? kid.slice(4) : get(kid)?.data.chapterId;
  const k = isNew ? { id: "lk-" + sid(), data: { projectId: pid, chapterId: cid, order: (pointsOf(cid).at(-1)?.data.order ?? -1) + 1, title: "", body: "", quiz: [] } } : get(kid);
  if (!k || !get(cid)) return projectView(pid);
  const back = `#/c/${pid}/${cid}${isNew ? "" : "/" + k.id}`;
  setBar(isNew ? "添加知识点" : "修改知识点", back);
  let quiz = (k.data.quiz || []).slice();
  const render = () => {
    view().innerHTML = `
      <div class="card"><label style="margin-top:0">标题</label><input id="t" value="${esc(k.data.title)}">
        <label>讲解（支持 **粗体**、- 列表、> 要点、| 表格 |）</label><textarea id="b" style="min-height:220px;font-family:inherit;font-size:15px">${esc(k.data.body)}</textarea>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="flag" style="width:20px;height:20px" ${k.data.flag ? "checked" : ""}> 标记这个知识点有误</label></div>
      <div class="section-title">小练习（${quiz.length} 题）</div>
      ${quiz.map((q, i) => questionForm(p, q, i)).join("")}
      <button id="add-q" class="secondary" style="width:100%">＋ 添加一道题</button>
      <div class="study-actions"><div class="row">${isNew ? "" : `<button id="del" class="danger">删除知识点</button>`}<button id="save">保存</button></div></div>`;
    view().querySelectorAll(".f-del").forEach(b => b.onclick = () => { collect(true); quiz.splice(+b.closest(".qform").dataset.i, 1); render(); });
    view().querySelectorAll(".f-type").forEach(s => s.onchange = () => { collect(true); render(); });
    $("#add-q").onclick = () => { collect(true); quiz.push({ id: "q-" + sid(), type: qtypesOf(p)[0].id, q: "", options: [], answer: null, note: "" }); render(); };
    $("#save").onclick = () => {
      let qs; try { qs = collect(false); } catch (e) { return toast(e.message, 4000); }
      const title = $("#t").value.trim(); if (!title) return toast("请填写标题");
      put("lk", k.id, { ...k.data, title, body: $("#b").value, quiz: qs, flag: $("#flag").checked || undefined });
      toast("已保存"); location.hash = `#/c/${pid}/${cid}/${k.id}`;
    };
    $("#del")?.addEventListener("click", async () => { if (!await confirmBox("删除知识点", `「${k.data.title}」会被删除。`, "删除", "取消", true)) return; remove([k.id]); location.hash = `#/c/${pid}/${cid}`; });
  };
  // 把表单里的内容收回 quiz；loose = 切换题型等中间状态，不校验
  const collect = loose => {
    k.data = { ...k.data, title: $("#t")?.value ?? k.data.title, body: $("#b")?.value ?? k.data.body, flag: $("#flag")?.checked || undefined };
    const out = [];
    view().querySelectorAll(".qform").forEach(el => {
      const i = +el.dataset.i, old = quiz[i];
      if (loose) {
        out.push({ ...old, type: el.querySelector(".f-type").value, q: el.querySelector(".f-q").value, options: el.querySelector(".f-opts").value.split("\n").map(s => s.trim()).filter(Boolean), note: el.querySelector(".f-note").value, flag: el.querySelector(".f-flag").checked || undefined, _raw: el.querySelector(".f-ans").value });
      } else out.push(readQuestionForm(p, el, old));
    });
    if (loose) { quiz = out.map(q => { const { _raw, ...r } = q; const n = normalizeQ({ ...r, answer: _raw }, qui(p, r)); return n.error ? { ...r, answer: null } : { ...r, options: n.options, answer: n.answer }; }); }
    return out;
  };
  render();
}

// ---------- 导入（JSON）----------
// 题目答案的写法：选择题 A/B/C 或 1/2/3（从 1 数）；判断题 true/false、对/错、○/×；填空题字符串或字符串数组
function normalizeQ(o, ui) {
  const q = String(o.q ?? o.question ?? o["题目"] ?? "").trim();
  const a = o.answer ?? o.ans ?? o["答案"];
  if (ui === "tf") {
    const answer = [true, 1, "1", "正确", "对", "○", "◯", "T", "t", "true", "True", "TRUE"].includes(a) ? 0 : [false, 0, 2, "0", "2", "错误", "错", "×", "✗", "F", "f", "false", "False", "FALSE"].includes(a) ? 1 : -1;
    if (answer < 0) return { error: `「${q.slice(0, 20)}」的答案无法识别（判断题写 对 / 错）` };
    const opts = Array.isArray(o.options) && o.options.length === 2 ? o.options.map(String) : undefined;
    return { q, answer, options: opts };
  }
  if (ui === "choice") {
    const options = (o.options ?? o.choices ?? o["选项"] ?? []).map(String);
    if (options.length < 2) return { error: `「${q.slice(0, 20)}」至少要有 2 个选项` };
    let idx = -1;
    if (typeof a === "number") idx = a >= 1 && a <= options.length ? a - 1 : -1;
    else if (a != null) {
      const s = String(a).trim(), L = LETTERS.indexOf(s.toUpperCase());
      if (s.length === 1 && L >= 0 && L < options.length) idx = L;
      else if ("①②③④⑤⑥".includes(s) && s) idx = "①②③④⑤⑥".indexOf(s);
      else if (/^\d+$/.test(s)) { const n = +s; idx = n >= 1 && n <= options.length ? n - 1 : -1; }
      else idx = options.indexOf(s);
    }
    if (idx < 0) return { error: `「${q.slice(0, 20)}」的答案无法识别（选择题写 A/B/C…）` };
    return { q, options, answer: idx };
  }
  if (ui === "fill") {
    const list = (Array.isArray(a) ? a : String(a ?? "").split(/\s*[/／]\s*/)).map(s => String(s).trim()).filter(Boolean);
    if (!list.length) return { error: `「${q.slice(0, 20)}」缺少答案` };
    return { q, answer: list };
  }
  return { q, answer: a ?? "" };
}
function buildQ(p, o, errors) {
  const type = o.type || (o.options?.length ? "choice" : "fill");
  const u = qui(p, { type, options: o.options });
  const n = normalizeQ(o, u);
  if (!n.q) { errors.push("有一道题缺少题目"); return null; }
  if (n.error) { errors.push(n.error); return null; }
  const q = { id: o.id ? String(o.id) : "q-" + sid(), type, q: n.q, answer: n.answer, note: String(o.note ?? o.explanation ?? o["解析"] ?? "") };
  if (n.options) q.options = n.options;
  return q;
}
// 导入一个学习项目。opts.id = 覆盖这个项目（先删掉它原来的章节和知识点，学习记录保留）
function importProject(j, opts = {}) {
  const errors = [];
  const pid = opts.id || j.id || "lp-" + sid();
  const old = get(pid);
  const p = { id: pid, data: { ...(old?.data || {}), name: j.name || old?.data.name || "未命名项目", exam: j.exam ?? old?.data.exam ?? "", desc: j.desc ?? old?.data.desc ?? "", qtypes: j.qtypes?.length ? j.qtypes.map(t => ({ id: String(t.id), name: String(t.name || t.id), ui: t.ui || "self" })) : old?.data.qtypes || DEFAULT_QTYPES, examCfg: j.examCfg || old?.data.examCfg || { count: 20, minutes: 0 }, order: old?.data.order ?? projects().length } };
  const list = [{ kind: "lp", id: pid, data: p.data }];
  (j.chapters || []).forEach((c, ci) => {
    const cid = c.id ? String(c.id) : `lc-${sid()}`;
    const practice = (c.practice || []).map(o => buildQ(p, o, errors)).filter(Boolean);
    list.push({ kind: "lc", id: cid, data: { projectId: pid, order: ci, title: String(c.title || `第 ${ci + 1} 章`), intro: c.intro || "", practice } });
    (c.points || []).forEach((k, ki) => {
      const quiz = (k.quiz || []).map(o => buildQ(p, o, errors)).filter(Boolean);
      list.push({ kind: "lk", id: k.id ? String(k.id) : `lk-${sid()}`, data: { projectId: pid, chapterId: cid, order: ki, title: String(k.title || ""), body: String(k.body || ""), quiz } });
    });
  });
  if (errors.length && !opts.force) return { errors, count: 0 };
  if (old) { const keep = new Set(list.map(x => x.id)); remove([...all("lc"), ...all("lk")].filter(x => x.data.projectId === pid && !keep.has(x.id)).map(x => x.id)); }
  putMany(list);
  return { errors, pid, chapters: (j.chapters || []).length, points: list.filter(x => x.kind === "lk").length };
}
function importView(pid) {
  const p = pid && get(pid);
  setBar(p ? "导入 / 更新内容" : "导入学习项目", p ? `#/pm/${pid}` : "#/"); setTab("home");
  view().innerHTML = `
    <div class="card">
      <div class="muted">${p ? `导入后会<b>替换</b>「${esc(p.data.name)}」现在的章节和知识点（学习记录保留）。` : "导入一个完整的学习项目：章节、知识点讲解、小题、课后练习。"}</div>
      <label class="btn secondary" style="display:block;margin-top:10px">选择 JSON 文件<input id="file" type="file" accept=".json,application/json" hidden></label>
      <label>或者把 JSON 粘贴到这里</label><textarea id="txt" placeholder='{"name":"…","chapters":[…]}'></textarea>
      <button id="go" style="width:100%;margin-top:10px">导入</button>
      <div id="err" class="muted" style="color:var(--bad);margin-top:8px;white-space:pre-wrap"></div>
    </div>
    <details class="card"><summary>JSON 格式说明</summary><pre class="fmt">${esc(FORMAT_HELP)}</pre></details>`;
  $("#file").onchange = async e => { const f = e.target.files[0]; if (f) $("#txt").value = await f.text(); };
  $("#go").onclick = async () => {
    let j; try { j = JSON.parse($("#txt").value); } catch (e) { $("#err").textContent = "JSON 格式不对：" + e.message; return; }
    if (p && !await confirmBox("替换内容", `「${p.data.name}」现在的章节和知识点会被替换。`, "替换", "取消", true)) return;
    let r = importProject(j, { id: pid || undefined });
    if (r.errors.length) {
      $("#err").textContent = `有 ${r.errors.length} 个问题：\n` + r.errors.slice(0, 8).join("\n");
      if (!await confirmBox("部分题目有问题", `${r.errors.length} 道题无法识别，跳过它们继续导入吗？`, "跳过并导入", "取消")) return;
      r = importProject(j, { id: pid || undefined, force: true });
    }
    toast(`已导入 ${r.chapters} 章、${r.points} 个知识点`);
    location.hash = `#/p/${r.pid}`;
  };
}
const FORMAT_HELP = `{
  "name": "簿記3級",            // 项目名称
  "exam": "日商簿記3級",        // 考试名称（可省略）
  "desc": "简介",               // 可省略
  "qtypes": [                   // 题型（可省略，默认 选择/判断/填空）
    {"id": "choice", "name": "选择题", "ui": "choice"},
    {"id": "tf",     "name": "判断题", "ui": "tf"},
    {"id": "fill",   "name": "填空题", "ui": "fill"}
  ],
  "examCfg": {"count": 20, "minutes": 30},
  "chapters": [
    {
      "title": "第1章 标题",
      "intro": "本章导语（可省略）",
      "points": [
        {
          "title": "知识点标题",
          "body": "讲解，支持 **粗体**、- 列表、> 要点、| 表格 |",
          "quiz": [
            {"type": "choice", "q": "题目", "options": ["甲","乙","丙"], "answer": "B", "note": "解析"},
            {"type": "tf", "q": "题目", "answer": "对", "note": "解析"}
          ]
        }
      ],
      "practice": [
        {"type": "fill", "q": "题目（＿＿）", "answer": ["答案", "另一种写法"], "note": "解析"}
      ]
    }
  ]
}
选择题 answer 写 A/B/C 或 1/2/3；判断题写 对/错（true/false、○/× 也可）；
填空题写字符串或字符串数组（任一个都算对）。
practice 省略时，课后练习用本章所有知识点的小题。`;

// ---------- 设置 ----------
function settingsView() {
  setBar("设置"); setTab("settings");
  view().innerHTML = `
    <div class="section-title">账号与同步</div>
    <div class="card">${!sb ? `<div class="muted">云同步未配置。</div>` : sbUser ? `<div>已登录：<b>${esc(sbUser.email)}</b></div><div class="muted">和旧版刷题 App 用同一个账号，数据互通。</div>
      <div class="row" style="margin-top:10px"><button id="sync">立即同步</button><button id="logout" class="ghost">退出登录</button></div>`
      : `<div class="muted">用旧版刷题 App 的邮箱和密码登录。</div>
      <label>邮箱</label><input id="em" type="email" autocomplete="username"><label>密码</label><input id="pw" type="password" autocomplete="current-password">
      <button id="login" style="width:100%;margin-top:10px">登录</button><div class="muted" style="margin-top:8px">没有账号或忘记密码：到<a href="../#/settings">旧版的设置</a>里注册或重设。</div>`}</div>
    <div class="section-title">阅读</div>
    <div class="card"><label style="display:flex;justify-content:space-between;margin-top:0">正文字号 <span id="fs-v">${readSize()}</span></label><input id="fs" type="range" min="14" max="24" value="${readSize()}" style="width:100%"></div>
    <div class="section-title">关于</div>
    <div class="card"><div>知万物 · 第一期</div><div class="muted">旧版刷题 App：<a href="../">打开旧版</a></div></div>`;
  $("#sync")?.addEventListener("click", () => syncNow(true));
  $("#logout")?.addEventListener("click", async () => { await sb.auth.signOut(); sbUser = null; setDot(""); settingsView(); });
  $("#login")?.addEventListener("click", async () => {
    const { data, error } = await sb.auth.signInWithPassword({ email: $("#em").value.trim(), password: $("#pw").value });
    if (error) return toast("登录失败：" + error.message, 4000);
    sbUser = data.session.user; toast("登录成功，正在同步…"); await syncNow(); settingsView();
  });
  $("#fs").oninput = e => { localStorage.setItem("zw_fs", e.target.value); $("#fs-v").textContent = e.target.value; applySize(); };
}
const readSize = () => +(localStorage.getItem("zw_fs") || 17);
const applySize = () => document.documentElement.style.setProperty("--read-size", readSize() + "px");

// ---------- router ----------
function route(fromSync) {
  const h = location.hash.replace(/^#\/?/, "").split("/");
  if (!["exam", "prac"].includes(h[0])) document.body.classList.remove("busy");
  if (h[0] !== "exam") clearInterval(examTick);
  if (h[0] !== "c") readObs?.disconnect();
  const keepScroll = fromSync === true;
  const y = window.scrollY;
  if (!keepScroll && h[0] !== "c") window.scrollTo(0, 0);
  switch (h[0]) {
    case "p": projectView(h[1]); break;
    case "c": chapterView(h[1], h[2], keepScroll ? null : h[3]); if (!keepScroll && !h[3]) window.scrollTo(0, 0); break;
    case "prac": practiceView(h[1], h[2]); break;
    case "exam": examView(h[1], h[2]); break;
    case "pm": projectMenuView(h[1]); break;
    case "k": pointEditView(h[1], h[2]); break;
    case "import": importView(h[1]); break;
    case "settings": settingsView(); break;
    default: homeView(); savePos("#/");
  }
  if (keepScroll) window.scrollTo(0, y);
}

// ---------- 示例项目 ----------
const DEMO_ID = "lp-demo-boki3";
const DEMO = {
  name: "示例：簿記3級 入门", exam: "日商簿記3級",
  desc: "这是一个示例项目，用来体验知万物的用法：按章节读知识点，做每个知识点下面的小练习，读完一章后滑到底进入课后练习，全部学完再做模拟考。可以在右上角 ⋯ 里删除。",
  qtypes: [{ id: "choice", name: "选择题", ui: "choice" }, { id: "tf", name: "判断题", ui: "tf" }, { id: "fill", name: "填空题", ui: "fill" }],
  examCfg: { count: 10, minutes: 10 },
  chapters: [
    {
      id: "lc-demo-1", title: "簿記的基本", intro: "先弄清楚簿記在记什么、用什么方式记。",
      points: [
        { id: "lk-demo-1-1", title: "五大要素", body: "簿記把所有交易分成 **五个要素** 来记录：\n\n| 要素 | 日语 | 例子 |\n|---|---|---|\n| 资产 | 資産 | 現金、普通預金、売掛金、建物 |\n| 负债 | 負債 | 買掛金、借入金 |\n| 净资产 | 純資産（資本） | 資本金 |\n| 收益 | 収益 | 売上、受取利息 |\n| 费用 | 費用 | 仕入、給料、支払家賃 |\n\n> 资产 = 负债 + 净资产（貸借対照表）\n> 收益 − 费用 = 利润（損益計算書）",
          quiz: [{ id: "q-demo-1", type: "choice", q: "「買掛金」属于哪个要素？", options: ["資産", "負債", "純資産", "収益"], answer: "B", note: "買掛金是赊购商品后**将来要付的钱**，是负债。反过来，赊销后将来能收的钱是売掛金（资产）。" }] },
        { id: "lk-demo-1-2", title: "借方和贷方", body: "仕訳把一笔交易拆成左右两边：左边叫 **借方**，右边叫 **贷方**。左右金额一定相等。\n\n各要素 **增加** 时记在哪一边：\n\n- 資産・費用 增加 → 借方（左）\n- 負債・純資産・収益 增加 → 贷方（右）\n- 减少时记在相反的一边\n\n> 口诀：资产费用在左边，其他三个在右边。",
          quiz: [{ id: "q-demo-2", type: "tf", q: "現金増加时，记在贷方（右边）。", answer: "错", note: "現金是资产，资产增加记在**借方（左边）**。" }] },
      ],
      practice: [
        { id: "q-demo-p1", type: "choice", q: "下面哪一个是「費用」？", options: ["売掛金", "受取利息", "支払家賃", "資本金"], answer: 3, note: "支払家賃（支付的房租）是费用。売掛金=资产，受取利息=收益，資本金=净资产。" },
        { id: "q-demo-p2", type: "tf", q: "借方合计和贷方合计一定相等。", answer: "对", note: "每笔仕訳左右金额相等，所以合计也相等，这叫**貸借平均の原理**。" },
        { id: "q-demo-p3", type: "fill", q: "資産 ＝ 負債 ＋（　　）", answer: ["純資産", "資本", "净资产"], note: "貸借対照表的等式：資産 ＝ 負債 ＋ 純資産。" },
      ],
    },
    {
      id: "lc-demo-2", title: "商品买卖的仕訳", intro: "3級最常考的就是商品买卖。这里用「三分法」记账。",
      points: [
        { id: "lk-demo-2-1", title: "赊购：仕入と買掛金", body: "用三分法时，买进商品记 **仕入**（费用，借方）。\n\n不付现金、以后再付的叫 **掛け**，记 **買掛金**（负债，贷方）。\n\n例：商品 10,000 円赊购。\n\n| 借方 | 金额 | 贷方 | 金额 |\n|---|---|---|---|\n| 仕入 | 10,000 | 買掛金 | 10,000 |",
          quiz: [{ id: "q-demo-3", type: "choice", q: "现金购入商品 5,000 円，贷方科目是？", options: ["仕入", "現金", "買掛金", "売上"], answer: "B", note: "付现金 → 現金（资产）减少 → 记在贷方。借方是仕入。" }] },
        { id: "lk-demo-2-2", title: "赊销：売上と売掛金", body: "卖出商品记 **売上**（收益，贷方）。\n\n以后收钱的叫 **売掛金**（资产，借方）。\n\n例：商品 20,000 円赊销。\n\n| 借方 | 金额 | 贷方 | 金额 |\n|---|---|---|---|\n| 売掛金 | 20,000 | 売上 | 20,000 |\n\n> 收到货款时：借方 現金 / 贷方 売掛金。",
          quiz: [{ id: "q-demo-4", type: "fill", q: "赊销商品时，借方科目是（　　）。", answer: ["売掛金"], note: "将来能收的钱 = 売掛金（资产增加 → 借方）。" }] },
      ],
      practice: [
        { id: "q-demo-p4", type: "choice", q: "赊销商品 30,000 円的仕訳，正确的是？", options: ["売掛金 30,000 / 売上 30,000", "売上 30,000 / 売掛金 30,000", "現金 30,000 / 売上 30,000", "仕入 30,000 / 買掛金 30,000"], answer: "A", note: "赊销 → 売掛金（资产）增加在借方，売上（收益）增加在贷方。" },
        { id: "q-demo-p5", type: "tf", q: "三分法里，买进商品时借方记「仕入」。", answer: "对", note: "三分法用 仕入・売上・繰越商品 三个科目，买进时借方是仕入。" },
        { id: "q-demo-p6", type: "fill", q: "支付之前赊购的货款 8,000 円（现金）：借方（　　）8,000 / 贷方 現金 8,000", answer: ["買掛金"], note: "负债买掛金减少 → 记在借方。" },
      ],
    },
  ],
};

// ---------- 启动 ----------
async function main() {
  applySize();
  idb = await openDB();
  for (const it of await idbAll()) items.set(it.id, it);
  await initSupabase();
  // 启动时没有指定页面 → 回到上次看到的地方
  const startHash = location.hash.replace(/^#\/?/, "");
  const before = lastPos();
  if (!startHash && before?.hash && before.hash !== "#/") history.replaceState(null, "", posUrl(before));
  window.addEventListener("hashchange", () => route());
  route();
  if (sb && sbUser) {
    await syncNow();
    // 另一台设备上看到了更新的位置：首次同步后跳过去
    const after = get("lpos")?.data;
    if (!startHash && after && after.at > (before?.at || 0) + 1000 && after.hash && after.hash !== "#/") location.hash = posUrl(after);
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") syncNow(); else scheduleSync(500); });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
  }
}
main().catch(e => { console.error(e); view().innerHTML = `<div class="empty">启动失败：${esc(e.message)}</div>`; });

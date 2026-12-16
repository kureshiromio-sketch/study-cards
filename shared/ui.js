// 共用界面组件（#43）。样式在 shared/ui.css，弹出层和返回按钮在 shared/layer.js，按钮按下反馈和开关整行在 shared/press.js。
// 都是「返回 HTML 字符串 + 绑定函数」的写法，和 shared/account.js 一样：App 把 HTML 放进自己的页面，再调对应的 bind。
// 界面文字按 docs/DESIGN_SYSTEM.md：浅色和深色统一叫「深色模式」，「主题」只留给单词go 的两套外观。
import { openLayer } from "./layer.js";
export { openLayer, closeAllLayers, navBack, trackNav, replaceNav, layerOpen } from "./layer.js";
export { switchRow, isOn, setSwitch } from "./press.js";

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- ☰ 按钮和菜单外壳 ----------
// menuButtonHTML()：固定在右上角的白色圆形 ☰ 按钮（id="ui-menu-btn"），每个页面都放一个。
// 让位：页面第一行文字加 class="ui-avoid-menu"，只让这一行避开 ☰，卡片保持整宽。
// openMenu({ anchor, content, label })：从 ☰ 展开菜单（#108 动效）；再点 ☰ 或点遮罩收起；系统返回只关菜单。
//   content 是菜单里的选项（HTML 或节点），由 App 传入；菜单的外框、圆角、阴影、宽度由共用样式给。
export const menuButtonHTML = (label = $t("menuButtonHTML.k1yyx3")) => `<button id="ui-menu-btn" class="ui-menu-btn" data-press="icon" aria-label="${esc(label)}" aria-haspopup="dialog" aria-expanded="false"><span aria-hidden="true">☰</span></button>`;
let curMenu = null;
// history: false 时不往浏览记录里放记录（App 自己管系统返回时用），系统返回就不会关它，要 App 自己关。
export function openMenu({ anchor = document.getElementById("ui-menu-btn"), content = "", label = $t("openMenu.k1yyx3"), onClose = null, history = true } = {}) {
  if (curMenu) { const m = curMenu; curMenu = null; m.close(); return null; } // 菜单开着时再点 ☰ = 收起
  anchor?.setAttribute("aria-expanded", "true");
  const L = openLayer({ kind: "menu", anchor, content, label, history, onClose: r => { anchor?.setAttribute("aria-expanded", "false"); if (curMenu === L) curMenu = null; onClose?.(r); } });
  curMenu = L; return L;
}
export const menuOpen = () => !!curMenu;

// ---------- 底部弹层 ----------
// openSheet({ content, label, title })：从底部滑出（T-37 动效），顶部有拖动条，内容超出时在 .ui-sheet-body 里滚动；下滑、点遮罩、系统返回都能关。
export function openSheet({ content = "", label = "", title = "", cls = "", onClose = null, history = true } = {}) {
  const head = `<div class="ui-sheet-bar" aria-hidden="true"></div>${title ? `<div class="ui-sheet-title">${esc(title)}</div>` : ""}`;
  const body = document.createElement("div"); body.className = "ui-sheet-body";
  if (typeof content === "string") body.innerHTML = content; else if (content) body.append(content);
  const wrap = document.createElement("div"); wrap.className = "ui-sheet-inner"; wrap.innerHTML = head; wrap.append(body);
  return openLayer({ kind: "sheet", content: wrap, label: label || title, cls, onClose, history });
}

// ---------- 二级页顶部 ----------
// subTopHTML(title)：左上角返回图标（有底色，内容滚动时不和文字叠在一起）+ 同一行页名；右上角留给 ☰。不用整条标题栏。
// bindSubTop(root, fallback)：返回按钮回到来的地方，没有来源时去 fallback（见 layer.js navBack）。
import { navBack } from "./layer.js";
import { $t } from "./t.js";
import { uiLang, uiLangSwitchable, setUiLang, UI_LANGS } from "./i18n.js";
export const subTopHTML = title => `<div class="ui-subtop"><button type="button" class="ui-back" data-press="icon" aria-label="${$t("subTopHTML.k0omyt")}"><span aria-hidden="true">‹</span></button><h1 class="ui-subtitle">${esc(title)}</h1></div>`;
export function bindSubTop(root, fallback = "#/") { root.querySelector(".ui-back")?.addEventListener("click", () => navBack(fallback)); }

// ---------- 设置首页 ----------
// settingsHomeHTML(entries)：entries = [{ href, label, kind }]，kind 为 "app"（本 App 专有分类）、"display"、"sound"、"account"。
// 顺序固定：本 App 专有分类（按传入顺序）→ 显示 → 声音 → 账号与同步。AI 服务在账号页里（#30），不单列。
const ORDER = { app: 0, display: 1, sound: 2, account: 3 };
export function settingsHomeHTML(entries) {
  const list = entries.map((e, i) => ({ ...e, i })).sort((a, b) => (ORDER[a.kind] ?? 0) - (ORDER[b.kind] ?? 0) || a.i - b.i);
  return `<div class="ui-setlist">${list.map(e => `<a class="ui-setrow" data-press="row" href="${esc(e.href)}"><span class="ui-grow">${esc(e.label)}</span><span class="ui-chev" aria-hidden="true">›</span></a>`).join("")}</div>`;
}
export const SETTINGS_LABELS = { display: $t("SETTINGS_LABELS.k1x51k"), sound: $t("SETTINGS_LABELS.k0i0b4"), account: $t("SETTINGS_LABELS.k1f14y") };

// ---------- 分段按钮（并排按钮）和滑块 ----------
export const segHTML = (id, cur, list, label = "") => `<div class="ui-seg" id="${esc(id)}" role="radiogroup"${label ? ` aria-label="${esc(label)}"` : ""}>${list.map(([v, t]) => `<button type="button" role="radio" data-press="secondary" data-v="${esc(v)}" aria-checked="${String(cur) === String(v)}" class="${String(cur) === String(v) ? "on" : ""}">${esc(t)}</button>`).join("")}</div>`;
// bindSeg(el, onPick)：点哪个就选中哪个，回调拿到 data-v 的字符串。
export function bindSeg(el, onPick) {
  el?.addEventListener("click", e => {
    const b = e.target.closest("button[data-v]"); if (!b || !el.contains(b)) return;
    for (const x of el.querySelectorAll("button[data-v]")) { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-checked", String(on)); }
    onPick(b.dataset.v);
  });
}
// sliderHTML({ id, label, min, max, step, value, unit })：一行「名称 —— 滑块 —— 数值」，数值默认带 %（unit 传 "" 或 "x" 可改）。
export const sliderHTML = ({ id, label, min = 0, max = 100, step = 1, value = 0, unit = "%" }) =>
  `<div class="ui-slider"><span class="ui-slider-label">${esc(label)}</span><input type="range" id="${esc(id)}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${esc(label)}"><b class="ui-slider-v" id="${esc(id)}-v">${esc(value)}${esc(unit)}</b></div>`;
// bindSlider(root, id, onInput, unit)：拖动时更新数值，回调拿到数字。
export function bindSlider(root, id, onInput, unit = "%") {
  const r = root.querySelector("#" + CSS.escape(id)), v = root.querySelector("#" + CSS.escape(id + "-v"));
  r?.addEventListener("input", () => { if (v) v.textContent = r.value + unit; onInput(+r.value); });
}

// ---------- 「显示」页 ----------
// displayHTML({ sizes, size, fonts, font, dark, brightness, extraTop, extra })：顺序固定为 字号、字体、深色模式、亮度。
//   sizes：[[值, "小"], [值, "标准"], [值, "大"], [值, "特大"]]，具体大小由 App 定。fonts：[[值, 名称], …]。
//   dark："auto" | "light" | "dark"（跟随系统、浅色、深色）。brightness：60～100。
//   extraTop / extra：App 自己的项（如单词go 的「主题」）放在最前 / 最后，HTML。
// 界面语言：只在 Demo 版显示（#144，创始人定），选了就重新载入页面
const langRow = () => (uiLangSwitchable() ? `\n    <div class="ui-field"><div class="ui-field-label">${$t("displayHTML.uiLang")}</div>${segHTML("ui-d-lang", uiLang(), UI_LANGS, $t("displayHTML.uiLang"))}</div>` : "");
export function displayHTML({ sizes, size, fonts, font, dark = "auto", brightness = 100, extraTop = "", extra = "" }) {
  return `<div class="ui-display">${extraTop}\n    <div class="ui-field"><div class="ui-field-label">${$t("displayHTML.k0d9xd")}</div>${segHTML("ui-d-size", size, sizes, $t("displayHTML.k0d9xd"))}</div>\n    <div class="ui-field"><div class="ui-field-label">${$t("displayHTML.k1521v")}</div>${segHTML("ui-d-font", font, fonts, $t("displayHTML.k1521v"))}</div>\n    <div class="ui-field"><div class="ui-field-label">${$t("displayHTML.k1ghvd")}</div>${segHTML("ui-d-dark", dark, [["auto", $t("displayHTML.k1e3rp")], ["light", $t("displayHTML.k04wwq")], ["dark", $t("displayHTML.k0bsz4")]], $t("displayHTML.k1ghvd"))}</div>\n    <div class="ui-field">${sliderHTML({ id: "ui-d-br", label: $t("displayHTML.k18eag"), min: 60, max: 100, step: 5, value: brightness })}</div>${langRow()}${extra}</div>`;
}
// bindDisplay(root, onChange)：onChange({ size } | { font } | { dark } | { brightness })，值按 App 传入的类型还原（数字的还原成数字）。
export function bindDisplay(root, onChange) {
  const num = v => (v !== "" && !isNaN(+v) ? +v : v);
  bindSeg(root.querySelector("#ui-d-size"), v => onChange({ size: num(v) }));
  bindSeg(root.querySelector("#ui-d-font"), v => onChange({ font: v }));
  bindSeg(root.querySelector("#ui-d-dark"), v => onChange({ dark: v }));
  bindSlider(root, "ui-d-br", v => onChange({ brightness: v }));
  bindSeg(root.querySelector("#ui-d-lang"), v => setUiLang(v));
}

// ---------- 亮度遮罩 ----------
// setBrightness(pct)：60～100。页面内容连同底部按钮条一起变暗；☰、底部标签、弹出层、提示条不变暗（它们的层级在遮罩之上，见 ui.css 的 --ui-z-*）。
export function setBrightness(pct) {
  let d = document.getElementById("ui-dim");
  if (!d) { d = document.createElement("div"); d.id = "ui-dim"; d.setAttribute("aria-hidden", "true"); document.body.append(d); }
  const p = Math.max(60, Math.min(100, Number(pct) || 100));
  d.style.opacity = String((100 - p) / 100);
}
// applyDark(mode)：给 <html> 写 data-theme="light|dark"（跟随系统时按系统，并跟着系统切换）。
let darkMQ = null, darkMode = "auto";
export function applyDark(mode = "auto") {
  darkMode = mode;
  if (!darkMQ && typeof matchMedia === "function") { darkMQ = matchMedia("(prefers-color-scheme: dark)"); darkMQ.addEventListener?.("change", () => { if (darkMode === "auto") applyDark("auto"); }); }
  const dark = mode === "dark" || (mode === "auto" && !!darkMQ?.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

// ---------- 同步失败提示 ----------
// syncNotice({ toast, retry })：返回 report(state)。state 为 "err" 时提示「同步失败，点按重试」，点按立即重试；
//   同一次失败只提示一次：直到同步成功（state 为 "ok" 或 "idle"）之前，再报 "err" 不重复提示。
//   toast(text, ms, onTap) 用 App 现有的提示条（书读、单词go、知万物的 toast 都支持点按回调）。
export const SYNC_FAIL_TEXT = $t("SYNC_FAIL_TEXT.k0t386");
export function syncNotice({ toast, retry, ms = 5000 }) {
  let shown = false;
  return state => {
    if (state === "err") { if (!shown) { shown = true; toast(SYNC_FAIL_TEXT, ms, () => retry()); } }
    else if (state === "ok" || state === "idle") shown = false;
  };
}

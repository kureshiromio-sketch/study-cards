// 按钮按下反馈（#91，方向 D）。样式在 shared/press.css。
// installPress({ sound }) 调一次即可（事件委托，后来加到页面上的按钮也生效）：
// - 按下：给 [data-press] 或开关行加 .is-pressed（80ms 内出反馈由 CSS 负责）。
// - 按住后手指移出元素 12px 以外、或页面开始滚动（pointercancel）：取消，不触发点击、不出声、不震动。
// - 松开且没取消：照常触发 click；然后按类型出声：primary、secondary 用 "click"，icon 用 "tap"，开关用 "on" / "off"，row、card 不出声。
//   sound(name) 由 App 传入，用它现有的互动音和音量设置（0 = 静音）。
// - 松手回弹（#128）：主按钮、次按钮、图标按钮松开且没取消时加 .is-released，CSS 做 scale .98 → 1.02 → 1（280ms）；减少动态效果时不回弹。
// - 震动（#128）：主按钮、次按钮、图标按钮按下时 vibrate(8)，开关切换时 vibrate(6)；只在支持 navigator.vibrate 的浏览器（安卓），iPhone 网页不支持，不做替代。
// - 不能点的（disabled、aria-disabled="true"）：不加 .is-pressed、不出声。
// 开关整行：switchRow({ id, label, checked }) 返回一行 HTML；点这一行任何位置都切换，切换后在这一行上派发 change 事件（detail.checked）。
//   键盘：空格、回车切换。读屏软件读作「开关」和开关状态（role="switch"、aria-checked），里面的圆钮只是显示（aria-hidden）。
// 现有的勾选框也能直接变成开关整行：<label data-press="switch"><span>文字</span><input type="checkbox" role="switch"></label>。
//   label 本来就整行可点，切换和 change 事件都是浏览器原生的，App 原来的 onchange 不用改；press.js 只加按下反馈、开 / 关音和震动。
// 不想逐个改模板时，可以传 map：{ primary: "button.big", secondary: "button.ghost", ... }，按选择器自动给元素加 data-press
//   （页面后来加的元素也会加上；已经写了 data-press 的不覆盖）。
// App 自己的点击音：press.js 出声后 150ms 内 App 再发「click」会重复，App 的音效函数里先问 pressedRecently()，是 true 就不发。
//   列表行、卡片按规格不出声，所以按过它们之后 App 的「click」也会被跳过。
// quiet：选择器；匹配的按钮照常有按下反馈，但 press.js 不出点击音（点了之后 App 自己会放结果音的按钮，如「加入单词本」）。
export const PRESS_CANCEL_PX = 12;
const SOUND = { primary: "click", secondary: "click", icon: "tap" };
const VIBRATE = { primary: 8, secondary: 8, icon: 8, switch: 6 };
const BOUNCE = new Set(["primary", "secondary", "icon"]);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function switchRow({ id = "", label = "", checked = false, disabled = false, cls = "" } = {}) {
  return `<div class="press-switch${cls ? " " + esc(cls) : ""}" role="switch" tabindex="${disabled ? -1 : 0}" aria-checked="${checked ? "true" : "false"}"${disabled ? ' aria-disabled="true"' : ""}${id ? ` id="${esc(id)}"` : ""}><span class="press-label">${esc(label)}</span><span class="press-sw" aria-hidden="true"></span></div>`;
}
export const isOn = el => el?.getAttribute("aria-checked") === "true";
export function setSwitch(el, on) { if (el) el.setAttribute("aria-checked", on ? "true" : "false"); }

const typeOf = el => (el.classList.contains("press-switch") || el.dataset.press === "switch" ? "switch" : el.dataset.press || "");
const nativeBox = el => (el.tagName === "LABEL" ? el.querySelector('input[type="checkbox"]') : null);
let lastPressAt = 0;
export const pressedRecently = (ms = 150) => Date.now() - lastPressAt < ms;
const disabledEl = el => el.disabled || el.getAttribute("aria-disabled") === "true" || !!el.closest("fieldset:disabled") || !!nativeBox(el)?.disabled;

const TYPES = ["primary", "secondary", "icon", "row", "card", "switch"];
export function installPress({ sound = () => {}, root = document, vibrate = true, map = null, quiet = "" } = {}) {
  if (root.__pressInstalled) return root.__pressInstalled;
  let mo = null;
  if (map) {
    const entries = TYPES.filter(t => map[t]).map(t => [t, map[t]]);
    const tagOne = el => { if (el.dataset && !el.dataset.press && !el.classList.contains("press-switch")) for (const [t, sel] of entries) if (el.matches(sel)) { el.dataset.press = t; break; } };
    const tagIn = node => { if (node.nodeType !== 1) return; tagOne(node); for (const [, sel] of entries) for (const el of node.querySelectorAll(sel)) tagOne(el); };
    tagIn(root.documentElement || root.body || root);
    if (typeof MutationObserver === "function") {
      // 只看新加进来的节点（书读一本书可能上万句，不能每次全页重扫）
      mo = new MutationObserver(recs => { for (const r of recs) for (const n of r.addedNodes) tagIn(n); });
      mo.observe(root.documentElement || root, { childList: true, subtree: true });
    }
  }
  let cur = null; // { el, id, x, y, rect, cancelled }
  let suppress = null, suppressAt = 0; // 取消后紧跟着（600ms 内）的那次 click 不算
  const find = t => t?.closest?.(".press-switch, [data-press]") || null;
  const mark = () => { lastPressAt = Date.now(); };
  const buzz = type => { if (vibrate && VIBRATE[type] && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") { try { navigator.vibrate(VIBRATE[type]); } catch {} } };
  const bounce = el => { el.classList.remove("is-released"); void el.offsetWidth; el.classList.add("is-released"); clearTimeout(el.__pressBounce); el.__pressBounce = setTimeout(() => el.classList.remove("is-released"), 320); };
  const play = name => { if (name) { try { sound(name); } catch (e) { console.error(e); } } };
  const release = () => { if (cur) { cur.el.classList.remove("is-pressed"); cur = null; } };
  const cancel = () => { if (!cur) return; cur.cancelled = true; suppress = cur.el; suppressAt = Date.now(); cur.el.classList.remove("is-pressed"); };

  const down = e => {
    if (e.button > 0) return; // 只认左键和触摸
    const el = find(e.target); if (!el || disabledEl(el)) return;
    release(); suppress = null;
    cur = { el, id: e.pointerId, x: e.clientX, y: e.clientY, rect: el.getBoundingClientRect(), cancelled: false };
    el.classList.add("is-pressed");
    if (BOUNCE.has(typeOf(el))) buzz(typeOf(el)); // 按钮按下就震（开关在切换时震）
  };
  const move = e => {
    if (!cur || cur.cancelled || e.pointerId !== cur.id) return;
    const r = cur.rect, px = PRESS_CANCEL_PX;
    if (e.clientX < r.left - px || e.clientX > r.right + px || e.clientY < r.top - px || e.clientY > r.bottom + px) cancel();
  };
  const up = e => { if (!cur || e.pointerId !== cur.id) return; if (!cur.cancelled) { cur.el.classList.remove("is-pressed"); if (BOUNCE.has(typeOf(cur.el))) bounce(cur.el); } cur = null; };
  const pcancel = e => { if (!cur || e.pointerId !== cur.id) return; cancel(); cur = null; }; // 页面开始滚动等
  // 取消后浏览器可能仍派发 click（手指回到元素上松开、或滚动距离很短）：吃掉这一次
  const clickCapture = e => {
    const el = find(e.target);
    if (suppress && el === suppress && Date.now() - suppressAt < 600) { suppress = null; e.preventDefault(); e.stopImmediatePropagation(); return; }
    suppress = null;
    if (!el) return;
    if (disabledEl(el)) { if (el.classList.contains("press-switch")) { e.preventDefault(); e.stopImmediatePropagation(); } return; }
    const type = typeOf(el);
    if (type === "switch" && nativeBox(el)) {
      // 原生勾选框：点 label 时浏览器先在 label 上派发一次 click，再在勾选框上派发一次；只在勾选框那次（状态已经切换）出声
      if (e.target !== nativeBox(el)) return;
      mark(); play(e.target.checked ? "on" : "off"); buzz(type); return;
    }
    if (type === "switch") {
      mark();
      const on = !isOn(el); setSwitch(el, on);
      play(on ? "on" : "off"); buzz(type);
      el.dispatchEvent(new CustomEvent("change", { bubbles: true, detail: { checked: on } }));
      return;
    }
    mark(); if (!(quiet && el.matches(quiet))) play(SOUND[type]); if (!BOUNCE.has(type)) buzz(type);
  };
  const key = e => {
    const el = e.target?.classList?.contains("press-switch") ? e.target : null; if (!el || disabledEl(el)) return;
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); el.click(); }
  };
  root.addEventListener("pointerdown", down, true);
  root.addEventListener("pointermove", move, true);
  root.addEventListener("pointerup", up, true);
  root.addEventListener("pointercancel", pcancel, true);
  root.addEventListener("click", clickCapture, true);
  root.addEventListener("keydown", key);
  const off = () => { mo?.disconnect(); for (const [t, f, c] of [["pointerdown", down, true], ["pointermove", move, true], ["pointerup", up, true], ["pointercancel", pcancel, true], ["click", clickCapture, true], ["keydown", key, false]]) root.removeEventListener(t, f, c); root.__pressInstalled = null; };
  root.__pressInstalled = { off };
  return root.__pressInstalled;
}

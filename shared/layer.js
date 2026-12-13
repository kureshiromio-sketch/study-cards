// 弹出层（#43 共用组件，#108 ☰ 菜单动效，T-37 底部弹层动效，T-35 侧滑返回只关弹层）。样式在 shared/ui.css。
//
// openLayer({ kind, content, anchor, label, cls, onClose, swipe, history })
//   kind = "menu"：☰ 菜单。以 anchor（☰ 按钮）右上角为原点，从 90% 缩放 + 透明淡入到 100%（200ms，按钮互动方案 D 的回弹曲线），遮罩同时淡入；
//          关闭时反向收回到 ☰（160ms）。菜单贴在 anchor 下方、右边缘对齐。
//   kind = "sheet"：底部弹层。遮罩 200ms 淡入，弹层从底部 320ms 滑入（cubic-bezier(.2,.9,.3,1.12)，轻微回弹）；关闭时 200ms 滑出。
//          弹层滚到顶时往下拖可以关闭（拖过 80px 或快速下滑），没拖够就弹回。
//   content：HTML 字符串或节点，放进弹层里。弹层元素是返回值的 el，App 在里面绑事件。
//   系统「减少动态效果」：直接显示、直接消失。
//   点遮罩、按 Esc、系统返回（安卓返回键、iPhone 侧滑返回）都只关最上面一层，留在原页面。
//   打开时往浏览记录里放一条和当前网址相同的记录（不触发 hashchange），所以系统返回先关弹层。
//   弹层开着时 App 跳到别的页面（改 location.hash）：弹层直接关掉，不再回退那条记录（它和原页面网址相同，以后按返回正好回到原页面）。
//   onClose(reason)：reason 是 "ui"（close() 或点遮罩）、"back"（系统返回）、"esc"、"nav"（跳页）、"all"（closeAllLayers）。
// 返回 { el, mask, close(reason) }；close 返回 Promise，动画结束、元素移除后 resolve。
// closeAllLayers()：换账号、退出时把所有弹层一次关掉（不出动画）。
// navBack(fallback)：左上角返回按钮用。App 内有上一页就后退（回到来的地方），没有（直接打开的二级页）就换成 fallback 地址。
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const stack = []; // 打开中的弹层，最上面的在最后
let seq = 0, wired = false;
const DUR = { menu: [200, 160], sheet: [320, 200] };

function depthNow() { const s = history.state; return s && typeof s.uiLayer === "number" ? s.uiLayer : 0; }
function wire() {
  if (wired) return; wired = true;
  addEventListener("popstate", () => { // 系统返回：关掉比当前记录更深的弹层
    const d = depthNow();
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].depth > d && !stack[i].closing) stack[i].finish(location.href === stack[i].href ? "back" : "nav", false);
    // 退回到一条弹层留下的空记录（弹层开着时跳了页，之后按返回回来）：那一层已经不在了，再退一条，免得用户多按一次返回没反应
    if (d > 0 && !stack.some(l => !l.closing && l.depth === d)) history.back();
  });
  addEventListener("hashchange", () => { // 跳页：弹层都关掉，不回退
    for (let i = stack.length - 1; i >= 0; i--) if (!stack[i].closing && stack[i].href !== location.href) stack[i].finish("nav", false);
  });
  addEventListener("keydown", e => { if (e.key === "Escape" && stack.length) { const t = stack[stack.length - 1]; if (!t.closing) { e.preventDefault(); t.finish("esc", true); } } });
}

// 刷新时如果停在弹层留下的记录上（弹层开着时刷新），先退回原来那条，免得以后多按一次返回
if (typeof history !== "undefined" && depthNow() > 0) { wire(); history.back(); }

export function openLayer({ kind = "sheet", content = "", anchor = null, label = "", cls = "", onClose = null, swipe = true, history: useHistory = true } = {}) {
  wire();
  const id = ++seq, mask = document.createElement("div"), el = document.createElement("div");
  mask.className = `ui-mask ui-${kind}-mask`; el.className = `ui-${kind}${cls ? " " + cls : ""}`;
  el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); if (label) el.setAttribute("aria-label", label);
  el.tabIndex = -1;
  if (typeof content === "string") el.innerHTML = content; else if (content) el.append(content);
  mask.append(el);
  if (kind === "menu" && anchor) {
    const r = anchor.getBoundingClientRect();
    el.style.top = Math.round(r.bottom + 6) + "px";
    el.style.right = Math.max(8, Math.round(innerWidth - r.right)) + "px";
    el.style.transformOrigin = "calc(100% - " + Math.round(r.width / 2) + "px) -" + Math.round(r.height / 2 + 6) + "px"; // 原点在 ☰ 中心
  }
  const prevFocus = document.activeElement;
  const L = { id, el, mask, kind, href: location.href, closing: false, depth: 0, pushed: false, done: null };
  const anim = !reduced();
  const removeNow = () => { mask.remove(); const i = stack.indexOf(L); if (i >= 0) stack.splice(i, 1); };
  L.finish = (reason, popHistory) => {
    if (L.closing) return L.done; L.closing = true;
    L.done = new Promise(res => {
      const end = () => { removeNow(); if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function") try { prevFocus.focus({ preventScroll: true }); } catch {} res(); };
      if (anim && reason !== "all") { mask.classList.add("ui-out"); setTimeout(end, DUR[kind]?.[1] ?? 200); } else end();
    });
    if (popHistory && L.pushed) {
      // 晚一拍再回退：close() 之后 App 同步改了 location.hash 的话，就不回退了（否则会把刚跳的页面退掉）
      const href = location.href;
      setTimeout(() => { if (location.href === href && depthNow() === L.depth) history.back(); }, 0);
    }
    try { onClose?.(reason); } catch (e) { console.error(e); }
    return L.done;
  };
  mask.addEventListener("click", e => { if (e.target === mask) L.finish("ui", true); });
  if (kind === "sheet" && swipe) dragToClose(L);
  blockScrollThrough(mask);
  document.body.append(mask);
  stack.push(L);
  if (useHistory) { L.depth = depthNow() + 1; try { history.pushState({ ...(history.state || {}), uiLayer: L.depth }, "", location.href); L.pushed = true; } catch {} }
  if (anim) { mask.classList.add("ui-in"); setTimeout(() => mask.classList.remove("ui-in"), DUR[kind]?.[0] ?? 200); }
  try { el.focus({ preventScroll: true }); } catch {}
  return { el, mask, close: (reason = "ui") => L.finish(reason, true) };
}

export function closeAllLayers() { for (let i = stack.length - 1; i >= 0; i--) stack[i].finish("all", false); }
export const layerOpen = () => stack.some(l => !l.closing);

// 底部弹层往下拖关闭：只在弹层内容已经滚到顶时接管，横向拖或往上拖不管
// 手指用 touch 事件：第一次移动就判断是不是往下拖，是的话 preventDefault，浏览器不会把手势当成页面滚动接走
//   （只靠 pointer 事件时，慢慢下拉会被浏览器当滚动，弹层只收到 pointercancel，拖不动，R114-1）。鼠标、触控笔用 pointer 事件。
function dragToClose(L) {
  const el = L.el; let st = null;
  const begin = (target, x, y, id) => {
    if (L.closing) return;
    const sc = target.closest?.("[data-scroll], .ui-sheet-body") || el;
    if (sc.scrollTop > 0 || target.closest?.("input, textarea, select, [contenteditable]")) return;
    st = { y, x, t: Date.now(), dy: 0, on: false, id };
  };
  // 返回 true 表示这一下由弹层接管（调用方要 preventDefault）
  const move = (x, y) => {
    const dy = y - st.y, dx = x - st.x;
    if (!st.on) {
      if (Math.abs(dx) > Math.abs(dy) || dy < 0) { st = null; return false; } // 横向或往上：交给浏览器
      if (dy === 0) return true;
      st.on = true; el.style.transition = "none";
    }
    st.dy = Math.max(0, dy); el.style.transform = `translateY(${st.dy}px)`;
    return true;
  };
  const end = () => {
    const s = st; st = null; if (!s || !s.on) return;
    const v = s.dy / Math.max(1, Date.now() - s.t);
    el.style.transition = "";
    if (s.dy > 80 || v > 0.6) { el.style.transform = `translateY(${s.dy}px)`; requestAnimationFrame(() => { el.style.transform = ""; L.finish("ui", true); }); }
    else el.style.transform = "";
  };
  el.addEventListener("touchstart", e => { if (e.touches.length === 1) begin(e.target, e.touches[0].clientX, e.touches[0].clientY, "touch"); else st = null; }, { passive: true });
  el.addEventListener("touchmove", e => {
    if (!st || st.id !== "touch" || e.touches.length !== 1) return;
    if (move(e.touches[0].clientX, e.touches[0].clientY) && e.cancelable) e.preventDefault();
  }, { passive: false });
  el.addEventListener("touchend", () => { if (st?.id === "touch") end(); });
  el.addEventListener("touchcancel", () => { if (st?.id === "touch") end(); });
  el.addEventListener("pointerdown", e => { if (e.pointerType === "touch" || e.button > 0) return; begin(e.target, e.clientX, e.clientY, e.pointerId); });
  el.addEventListener("pointermove", e => { if (st && e.pointerId === st.id) move(e.clientX, e.clientY); });
  const up = e => { if (st && e.pointerId === st.id) end(); };
  el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
}

// 弹层、菜单开着时，在遮罩或不能滚动的地方滑动不让后面的页面跟着滚（R114-2）
// 滑块、输入框等控件上的拖动照常交给浏览器（R114-4：滑块要靠 touchmove 拖动）；里面能滚的区域（竖向或横向）照常滚
function canScrollInside(target, stop) {
  if (target.closest?.("input, textarea, select, [contenteditable]")) return true;
  for (let n = target; n && n !== stop; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(cs.overflowY)) return true;
    if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(cs.overflowX)) return true;
  }
  return false;
}
function blockScrollThrough(mask) {
  mask.addEventListener("touchmove", e => { if (e.cancelable && !canScrollInside(e.target, mask)) e.preventDefault(); }, { passive: false });
  mask.addEventListener("wheel", e => { if (!canScrollInside(e.target, mask)) e.preventDefault(); }, { passive: false });
}

// ---------- 返回按钮：回到来的地方（T-35）----------
// 每条浏览记录标一个记号 history.state.uiNav：直接打开（或刷新前就是直接打开）的那条是 0，App 里跳转产生的是 1。
// 返回按钮在记号为 1 时后退（回到来的地方），为 0 时没有上一页，换成上级地址（不新增记录）。
// App 启动时调一次 trackNav()；之后的跳转照常改 location.hash。
// 换掉当前记录（不新增）时用 replaceNav(hash)，不要直接 location.replace：新记录沿用原来的记号，
//   否则直接打开的页面被换掉后会被当成「App 里跳来的」，再按返回会退出 App。
let navWired = false, keepNav = null;
export function replaceNav(hash) {
  const s = history.state || {}; keepNav = typeof s.uiNav === "number" ? s.uiNav : 0;
  location.replace(hash);
  if (location.hash === hash || location.href.endsWith(hash)) setTimeout(() => { keepNav = null; }, 0); // 同一地址不触发 hashchange
}
export function trackNav() {
  if (navWired) return; navWired = true;
  const s = history.state || {};
  if (typeof s.uiNav !== "number") { try { history.replaceState({ ...s, uiNav: 0 }, "", location.href); } catch {} }
  addEventListener("hashchange", () => {
    const st = history.state || {};
    const v = keepNav != null ? keepNav : 1; keepNav = null;
    if (typeof st.uiNav !== "number") { try { history.replaceState({ ...st, uiNav: v }, "", location.href); } catch {} }
  });
}
export function navBack(fallback = "#/") {
  const s = history.state || {};
  if (s.uiNav === 1) history.back(); else replaceNav(fallback);
}

// 知万物的动效（#128，参数照规格第三节⑤⑥⑦）：答题反馈、换题淡入、完成时星点散开。
// 系统「减少动态效果」时一律不做（答题结果仍由选项的对错颜色显示）。
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const OK = "#1FA971", BAD = "#C2333D";

// ⑤ 答题反馈：box 是判完分后的新答题框，pick 是选的选项序号，ok 是否答对，pt 是手指点的位置（clientX/Y，可以没有）
export function answerFx(box, pick, ok, pt) {
  if (!box || reduced()) return;
  const opts = [...box.querySelectorAll("[data-pick]")];
  const el = opts.find(b => +b.dataset.pick === pick); if (!el) return;
  const r = el.getBoundingClientRect();
  const x = pt && pt.x >= r.left && pt.x <= r.right ? pt.x - r.left : r.width / 2, y = pt && pt.y >= r.top && pt.y <= r.bottom ? pt.y - r.top : r.height / 2;
  const d = 2 * Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
  const rip = document.createElement("span"); rip.className = "fx-ripple";
  Object.assign(rip.style, { left: x - d / 2 + "px", top: y - d / 2 + "px", width: d + "px", height: d + "px", background: ok ? OK : BAD });
  el.classList.add("fx-host"); el.prepend(rip);
  rip.animate([{ transform: "scale(0)" }, { transform: "scale(1)" }], { duration: 340, easing: "cubic-bezier(.2,.8,.3,1)", fill: "forwards" });
  setTimeout(() => el.classList.add("fx-on"), 120);
  for (const o of opts) if (o !== el && !(!ok && o.classList.contains("right"))) o.classList.add("fx-dim");
  if (ok) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("class", "fx-check"); svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = `<path d="M5 12.5l4.5 4.5L19 7.5"/>`; el.append(svg);
    svg.firstChild.animate([{ strokeDashoffset: 30 }, { strokeDashoffset: 0 }], { duration: 260, delay: 220, easing: "ease-out", fill: "both" });
    el.animate([{ transform: "scale(1)" }, { transform: "scale(1.03)" }, { transform: "scale(1)" }], { duration: 360, delay: 80, easing: "ease-out" });
  } else {
    el.animate([{ transform: "translateX(0)" }, { transform: "translateX(-4px)" }, { transform: "translateX(3px)" }, { transform: "translateX(0)" }], { duration: 260, easing: "ease-out" });
    setTimeout(() => { for (const o of opts) if (o.classList.contains("right")) o.classList.add("fx-pulse"); }, 300);
  }
}

// ⑥ 换题：新内容从右边 30px 淡入（往回翻时从左边），220ms
export function slideIn(el, dir = 1) {
  if (!el || reduced()) return;
  el.animate([{ transform: `translateX(${dir < 0 ? -30 : 30}px)`, opacity: 0 }, { transform: "translateX(0)", opacity: 1 }], { duration: 220, easing: "ease-out" });
}

// ⑦ 完成（简化版，没有数字）：8 个小星点从 el 中心散开，60～80px，700ms，delay 200ms
const STAR = ["#FFC531", "#1E90FF", "#1FA971", "#FFC531", "#7CBCFF", "#FF8A6B", "#1E90FF", "#FFC531"];
export function starBurst(el) {
  if (!el || reduced()) return;
  const r = el.getBoundingClientRect(); if (!r.width && !r.height) return;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  STAR.forEach((c, i) => {
    const s = document.createElement("span"); s.className = "fx-star"; s.setAttribute("aria-hidden", "true");
    Object.assign(s.style, { left: cx - 4 + "px", top: cy - 4 + "px", background: c });
    document.body.append(s);
    const a = (i / STAR.length) * Math.PI * 2 - Math.PI / 2, dist = 60 + (i % 3) * 10;
    s.animate([{ transform: "translate(0,0) scale(.4)", opacity: 1 }, { transform: `translate(${Math.cos(a) * dist}px,${Math.sin(a) * dist}px) scale(1)`, opacity: 0 }],
      { duration: 700, delay: 200, easing: "cubic-bezier(.2,.8,.3,1)", fill: "both" }).finished.then(() => s.remove(), () => s.remove());
  });
}

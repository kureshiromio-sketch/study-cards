// 语言底层（#144 界面文字、#145 AI 内容语言）。现在只有简体中文：界面和生成的内容都和以前一样，没有语言设置。
// 以后加语言时只加文字表、在这里加语言名，调用的地方不用改。
//
// 界面语言：各 App 的界面文字放在自己的文字表里（<App>/strings.zh.js；shared/ 用的放 shared/strings.zh.js），
//   makeT(文字表) 得到取字函数 t(键, 参数)。带数字、名字的句子在表里写 {名字}，取字时用参数替换。
// 内容语言：AI 生成、存进云端的内容（例句译文、释义、词根词源、讲解等）用的语言，记录里用 hl 字段记下（BCP 47 写法，如 zh-CN）。
//   旧记录没有 hl，一律按简体中文处理。

export const UI_LANG = "zh-CN"; // 默认界面语言
export const DEFAULT_CONTENT_LANG = "zh-CN";

// 界面语言（#144，创始人定：只在 Demo 版能切换，正式版固定简体中文）。选项用各语言自己的名字，不随界面语言变
export const UI_LANGS = [["zh-CN", "中文"], ["en", "English"], ["ja", "日本語"], ["ko", "한국어"]];
const UI_LANG_KEY = "ui_lang"; // 设备级设置（不跟账号走）；Demo 版的 localStorage 自带 demo: 前缀，碰不到正式版
export const uiLangSwitchable = () => !!globalThis.window?.__DEMO_ENV__;
export function uiLang() {
  if (!uiLangSwitchable()) return UI_LANG;
  try { const v = localStorage.getItem(UI_LANG_KEY); return UI_LANGS.some(([k]) => k === v) ? v : UI_LANG; } catch { return UI_LANG; }
}
// 换界面语言：存下来、重新载入页面（文字表在载入时选定）
export function setUiLang(v) {
  if (!uiLangSwitchable() || !UI_LANGS.some(([k]) => k === v) || v === uiLang()) return;
  try { localStorage.setItem(UI_LANG_KEY, v); } catch { return; }
  location.reload();
}
// 某个界面语言的译文表文件名（和 strings.zh.js 放同一目录）；简体中文用 strings.zh.js 本身
export const tableFile = l => ({ en: "strings.en.js", ja: "strings.ja.js", ko: "strings.ko.js" })[l] || null;

// 内容语言。现在固定简体中文，不提供设置；以后从设置取值
export const contentLang = () => DEFAULT_CONTENT_LANG;

// 写进 AI 指令里的语言名。en：英文全称；enShort：英文简称；zh：中文全称；zhShort：中文简称
const NAMES = {
  "zh-CN": { en: "Simplified Chinese", enShort: "Chinese", zh: "简体中文", zhShort: "中文" },
};
export const langName = (hl, form = "en") => (NAMES[hl] || NAMES[DEFAULT_CONTENT_LANG])[form];

// 一条记录（或其中一句）的内容语言：没有语言标记的旧记录按简体中文
export const hlOf = rec => (rec && typeof rec.hl === "string" && rec.hl) || DEFAULT_CONTENT_LANG;

// 取字函数：t("键") 返回文字；t("键", { n: 3 }) 把文字里的 {n} 换成 3（只换参数里有的名字，其余原样保留）。
// 表里没有这个键时返回键本身并在控制台提示，方便发现漏加的文字。
// 单复数（中文表用不到，译文表按需用）：值写成 { one: "{n} word", other: "{n} words" }，按 _n 指定的参数选（不写 _n 时用第一个数字参数），
// 分类名照 Intl.PluralRules（zero / one / two / few / many / other），缺的用 other
export function makeT(table, lang = UI_LANG) {
  let rules = null;
  return (key, params) => {
    let s = table[key];
    if (s == null) { console.warn("i18n: missing key " + key); return key; }
    if (typeof s === "object") {
      // 数字参数也可能是已经排好版的字符串（"1,234"），去掉千分位再当数字
      const p = params || {}, num = v => (typeof v === "number" ? v : Number(String(v ?? "").replace(/[,\s\u00a0]/g, "")));
      const name = s._n || Object.keys(p).find(k => Number.isFinite(num(p[k])));
      rules ||= new Intl.PluralRules(lang);
      s = s[rules.select(num(p[name]) || 0)] ?? s.other;
    }
    return params ? s.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : m)) : s;
  };
}

// 页面上写死在 HTML 里的文字（index.html 的底部标签等）：元素带 data-i18n="键" 时换成表里的文字；
// data-i18n-attr="属性:键;属性:键" 换属性（如 aria-label）。HTML 里原有的中文留作加载前的显示，和表里的一致
export function applyI18n(t, root = document) {
  for (const el of root.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll("[data-i18n-attr]")) for (const pair of el.dataset.i18nAttr.split(";")) {
    const i = pair.indexOf(":"); if (i > 0) el.setAttribute(pair.slice(0, i).trim(), t(pair.slice(i + 1).trim()));
  }
  document.documentElement.lang = uiLang();
}

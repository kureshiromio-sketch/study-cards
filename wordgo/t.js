// wordgo 的取字函数 $t(键, 参数)：从文字表取界面文字（#144），做法见 shared/i18n.js。
// 界面语言不是简体中文时（只有 Demo 版能切换）再载入那个语言的译文表，表里没有的键用中文
import ZH from "./strings.zh.js";
import { makeT, uiLang, tableFile } from "../shared/i18n.js";
const L = uiLang();
let TR = {};
if (tableFile(L)) { try { TR = (await import("./" + tableFile(L))).default || {}; } catch {} } // 这个语言还没有译文表：全用中文
export const $t = makeT({ ...ZH, ...TR }, L);

// wordgo 的取字函数 $t(键, 参数)：从文字表取界面文字（#144），做法见 shared/i18n.js
import ZH from "./strings.zh.js";
import { makeT } from "../shared/i18n.js";
export const $t = makeT(ZH);

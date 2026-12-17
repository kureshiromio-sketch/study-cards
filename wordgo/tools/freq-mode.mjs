// 英语词频三选一（创始人 2026-12-17 定：英国 / 美国 / 平均，用户自己选）：生成脚本按环境变量 FREQ 选用哪一套
//   us = 美国（ECDICT frq，COCA）；uk = 英国（ECDICT bnc，BNC）；avg = 两个名次相加除以二。只有一边有名次的用有的那边
//   不设 FREQ = us，和改之前的生成结果一样（美国没有的用英国，排在有美国名次的词后面）
export const FREQ = process.env.FREQ || "us";
if (!["us", "uk", "avg"].includes(FREQ)) throw new Error("FREQ 只能是 us / uk / avg：" + FREQ);
// 排序用的键：数小的靠前；缺这一套的名次时用另一套 + 1e6（排在后面），两套都没有 1e7
export function sortKey(frq, bnc) {
  const a = frq > 0 ? frq : 0, b = bnc > 0 ? bnc : 0;
  if (FREQ === "avg") return a && b ? (a + b) / 2 : a || b || 1e7;
  const [main, other] = FREQ === "uk" ? [b, a] : [a, b];
  return main || (other ? other + 1e6 : 1e7);
}
// 显示 / 记录用的名次：选的那一套，缺的用另一套，都没有 null
export function rankOf(frq, bnc) {
  const a = frq > 0 ? frq : 0, b = bnc > 0 ? bnc : 0;
  if (FREQ === "avg") return a && b ? Math.round((a + b) / 2) : a || b || null;
  return (FREQ === "uk" ? b || a : a || b) || null;
}
// 词频背单词的词表（build-fam-books.mjs）原来的排法：缺这一套就直接用另一套的名次（不排到后面），都没有 1e6
export const bookKey = (frq, bnc) => rankOf(frq, bnc) || 1e6;

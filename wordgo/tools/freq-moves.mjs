// 按所选词频挑「排太后的常用词」（创始人 2026-12-17 定三种词频：英国 / 美国 / 平均）：
//   每个词族的代表词，按所选那套名次换算成「相当于第几级」= 题源里 Nation 每一级词头名次的中位数，离哪一级最近就算哪一级；
//   比 Nation 原级早 3 级以上的算排太后，新级别 = 相当的那一级。派生词、人名外语词（清单第 1 / 0 类）不算；少见形式（第 2 类）按换上的常用形式写
// 用法：node wordgo/tools/freq-moves.mjs <en-test.json> [--only 词表文件]   （--only：只看文件里列的词，一行一个）
//   tools/en_move_skip.tsv 里的词不挪（人工看过：人名拉高、缩写、碎片…）
//   输出 wordgo/tools/en_move.{us,uk,avg}.tsv（每行 3<Tab>词<Tab>在哪<Tab>新级别<Tab># 原级 美国名次 英国名次），要人工看过再用
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
const [src, flag, onlyPath] = process.argv.slice(2); if (!src) { console.error("用法：node freq-moves.mjs en-test.json [--only 文件]"); process.exit(1); }
const only = flag === "--only" ? new Set(readFileSync(onlyPath, "utf8").split("\n").map(s => s.trim()).filter(Boolean)) : null;
const T = JSON.parse(readFileSync(src)); const ci = n => T.cols.indexOf(n);
const [cW, cLv, cFrq, cBnc, cOf] = ["w", "lv", "frq", "bnc", "of"].map(ci);
const heads = T.rows.filter(r => !r[cOf]);
const L = readFileSync(new URL("tools/en_mislevel.tsv", root), "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => l.split("\t"));
const gone = new Set(L.filter(r => r[0] === "1" || r[0] === "0").map(r => r[1]));
const form = new Map(L.filter(r => r[0] === "2" && !gone.has(r[1])).map(r => [r[1], r[3]]));
const formBank = new Set(L.filter(r => r[0] === "2" && r[2] === "题").map(r => r[1])); // 少见形式只在题库换了的（词频表里没换）
const skip = new Set(readFileSync(new URL("tools/en_move_skip.tsv", root), "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => l.split("\t")[0])); // 人工看过不挪的（人名拉高、缩写、碎片…）
const key = { us: (a, b) => a || null, uk: (a, b) => b || null, avg: (a, b) => (a && b ? (a + b) / 2 : a || b || null) };
for (const mode of ["us", "uk", "avg"]) {
  const k = r => key[mode](r[cFrq] > 0 ? r[cFrq] : 0, r[cBnc] > 0 ? r[cBnc] : 0);
  const med = []; for (let lv = 1; lv <= 25; lv++) { const a = heads.filter(r => r[cLv] === lv).map(k).filter(x => x).sort((x, y) => x - y); med.push(a[a.length >> 1]); }
  const eq = x => { let b = 0; for (let i = 1; i < med.length; i++) if (Math.abs(med[i] - x) < Math.abs(med[b] - x)) b = i; return b + 1; };
  const out = [`# ${mode}：按${{ us: "美国", uk: "英国", avg: "英美平均" }[mode]}词频，比 Nation 原级早 3 级以上（freq-moves.mjs 生成${only ? "，只看 " + onlyPath.split("/").pop() : ""}）`];
  for (const r of heads) {
    const w0 = r[cW], lv = r[cLv]; if (gone.has(w0) || skip.has(w0) || (only && !only.has(w0) && !only.has(form.get(w0)))) continue;
    const x = k(r); if (!x) continue; const to = eq(x); if (lv - to < 3) continue;
    const w = form.get(w0) || w0; const book = lv <= 14 || (to <= 14 && !formBank.has(w0)); // 词频表收 1～14 级的全部词头，挪进 1～14 级的也收（build-fam-books.mjs）
    out.push(`3\t${w}\t${book ? "两" : "题"}\t${to}\t# ${lv} 级 美${r[cFrq] || "-"} 英${r[cBnc] || "-"}`);
  }
  writeFileSync(new URL(`tools/en_move.${mode}.tsv`, root), out.join("\n") + "\n");
  console.log(mode, out.length - 1, "个；每级中位数", med.slice(0, 8).join(" "));
}

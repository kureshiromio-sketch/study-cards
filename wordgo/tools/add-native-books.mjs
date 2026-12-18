// 词频书「母语者」阶段（创始人 2026-12-18 定：第 14,000 名以后的词族也做单词卡，做成词频书，新阶段叫「母语者」）
//   把题库最后结果里第 15～25 级的词族加进词频表 data/en-fam.json（一个词族一行，列同 build-fam-books.mjs）
//   按题库收词：人名外语词、派生词已经删掉，挪级、换成常用形式都照题库；级内按题库的名次排
//   en.json 里没有的词头带上音标、释义、词性、名次（题源 en-test.json 的；换成常用形式、题源里没有的用题库的句中义项），App 用它补词条
// 用法：node wordgo/tools/add-native-books.mjs <en-test.json> <bnc_coca.json>（在 apply-mislevel.mjs 之后跑；build-freq.mjs 会调用）
import { readFileSync, writeFileSync } from "node:fs";
import { rankOf } from "./freq-mode.mjs";

const MIN_LV = 15;
const [testPath, famPath] = process.argv.slice(2);
if (!testPath || !famPath) { console.error("用法：node wordgo/tools/add-native-books.mjs <en-test.json> <bnc_coca.json>"); process.exit(1); }
const P = p => new URL("../" + p, import.meta.url);
const rd = p => JSON.parse(readFileSync(P(p), "utf8"));
const T = JSON.parse(readFileSync(testPath, "utf8")), N = JSON.parse(readFileSync(famPath, "utf8"));
const F = rd("data/en-families.json"), B = rd("data/en-fam.json"), EN = rd("data/en.json");
if (B.native) { console.error("已经加过（有 native 字段），请先重新跑生成脚本"); process.exit(1); }
const ix = Object.fromEntries(T.cols.map((c, i) => [c, i]));
const tr = new Map(); for (const r of T.rows) if (!tr.has(r[ix.w])) tr.set(r[ix.w], r);
const en = new Map(EN.rows.map(r => [r[0], r]));
const famOf = new Map(); for (const lv of Object.keys(N.bands)) for (const [h, m] of Object.entries(N.bands[lv])) if (!famOf.has(h)) famOf.set(h, m);
// 同 build-fam-books.mjs：同族词只留学习词库里有的，去掉屈折变化、缩写、碎片
const IRREG_OF = { am: 1, are: 1, is: 1, was: 1, were: 1, been: 1, being: 1, has: 1, had: 1, does: 1, did: 1, done: 1 };
for (const w of "haven hasn isn wasn aren weren don doesn didn couldn wouldn shouldn won hast hath fer yer yous meself innit ain tis twas wert wuz thee thou thy thine ye".split(" ")) IRREG_OF[w] = 1;

const have = new Set(); for (const r of B.rows) { have.add(r[0]); for (const m of (r[2] || "").split(" ").filter(Boolean)) have.add(m); }
const add = [];
for (const f of F.fam.filter(f => f[2] >= MIN_LV).sort((a, b) => a[2] - b[2] || a[1] - b[1])) {
  const w = f[0], head = f[3];
  if (have.has(w)) continue;
  const e = en.get(w), infl = new Set(e?.[6] ? String(e[6]).split(" ") : []);
  const fam = [...new Set([head, ...(famOf.get(head) || [])])];
  const members = fam.filter(m => m !== w && m.length > 2 && en.has(m) && en.get(m)[5] !== "abbr" && !infl.has(m) && !IRREG_OF[m] && !have.has(m));
  const row = [w, f[2], members.join(" ")];
  if (!e) { const t = tr.get(w) || (w === head ? null : null); row.push(t?.[ix.ph] || "", t?.[ix.mean] || f[6] || "", t?.[ix.pos] || f[5] || "", (t && rankOf(t[ix.frq], t[ix.bnc])) || 1e6); }
  add.push(row); have.add(w); members.forEach(m => have.add(m));
}
B.rows.push(...add);
// 不在学习词典里的词头：释义用单词go 浓缩释义（创始人 2026-12-18 定单词卡和出题都用浓缩释义；en-brief.json 里补写了这些词）
const BR = rd("data/en-brief.json").rows; let nb = 0;
for (const r of B.rows) if (r.length > 3 && BR[r[0]]) { r[4] = BR[r[0]]; nb++; }
if (!B.src.includes("浓缩释义")) B.src += "；不在学习词典里的词头释义为单词go 浓缩释义（创始人 2026-12-18）";
B.native = { by: "wordgo/tools/add-native-books.mjs", from: MIN_LV, n: add.length };
B.src = B.src.replace("只取 1～14 级", "取 1～25 级");
writeFileSync(P("data/en-fam.json"), JSON.stringify(B));
const per = {}; for (const r of add) per[r[1]] = (per[r[1]] || 0) + 1;
console.log(`母语者：加了 ${add.length} 个词族（${add.filter(r => r.length > 3).length} 个词头不在 en.json，其中没有音标 ${add.filter(r => r.length > 3 && !r[3]).length}；换成浓缩释义的词头共 ${nb}）；各级：${JSON.stringify(per)}；题库第 ${MIN_LV} 级以后共 ${F.fam.filter(f => f[2] >= MIN_LV).length}`);

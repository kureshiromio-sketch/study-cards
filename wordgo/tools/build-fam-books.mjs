// 词频背单词（#130）的词表：BNC/COCA 词族表 1～14 级，一个词族一行，按级别、再按词频排。
// 用法：node wordgo/tools/build-fam-books.mjs <en-test.json> <bnc_coca.json> [输出，默认 wordgo/data/en-fam.json]
//   en-test.json：英语词汇量测试题库（分支 claude/project-thread-ngzmx5 定稿 6741076），测试排除的词族（性、粗俗、碎片等）不在 rows 里，这里也不收
//   bnc_coca.json：Nation (2017) BNC/COCA Level 6 word family lists（CC BY-SA 4.0），bands[级] = { 词头: [同族词…] }
// 输出 rows：[词头, 级, 同族词（空格分隔，只留学习词库 en.json 里有的、去掉词头本身的屈折变化）, 音标, 释义, 词性, 词频]
//   后四列只给 en.json 里没有的词头（例如 friday、north），App 用它补词条；en.json 里有的词头照旧用 en.json 的释义
import { readFileSync, writeFileSync } from "node:fs";
import { bookKey, rankOf } from "./freq-mode.mjs"; // FREQ=us/uk/avg（默认 us = 原来的做法）

const [testPath, famPath, out = "wordgo/data/en-fam.json"] = process.argv.slice(2);
if (!testPath || !famPath) { console.error("用法：node wordgo/tools/build-fam-books.mjs <en-test.json> <bnc_coca.json> [输出]"); process.exit(1); }
const T = JSON.parse(readFileSync(testPath, "utf8"));
const F = JSON.parse(readFileSync(famPath, "utf8"));
const EN = JSON.parse(readFileSync(new URL("../data/en.json", import.meta.url), "utf8"));
const ix = Object.fromEntries(T.cols.map((c, i) => [c, i]));
const en = new Map(EN.rows.map(r => [r[0], r])); // [词, 音标, 释义, 标签, 排名, 词性, 变形]
const MAX_LV = 14;
// 英语词频三选一（FREQ）：按所选词频从 15 级以后挪进 1～14 级的词（tools/en_move.<FREQ>.tsv），词频表也收（级别先照原级写，apply-mislevel.mjs 再挪）
const moveIn = new Set();
if (process.env.FREQ) for (const l of readFileSync(new URL(`./en_move.${process.env.FREQ}.tsv`, import.meta.url), "utf8").split("\n")) { const p = l.split("\t"); if (p[0] === "3" && p[2] !== "题" && +p[3] <= MAX_LV) moveIn.add(p[1]); }
if (moveIn.size) for (const l of readFileSync(new URL("./en_mislevel.tsv", import.meta.url), "utf8").split("\n")) { const p = l.split("\t"); if (p[0] === "2" && moveIn.has(p[3])) moveIn.add(p[1]); } // 少见形式换常用形式的，清单里写的是常用形式，词频表这里还是原来的词头
// be、have、do 等的不规则变化不算同族的新词（和 wordgo.js 的 IRREG 一致）
const IRREG_OF = { am: 1, are: 1, is: 1, was: 1, were: 1, been: 1, being: 1, has: 1, had: 1, does: 1, did: 1, done: 1 };
// 词族表里缩写拆开的碎片（haven't 的 haven）、方言和古旧写法，不当作同族的新词列出
for (const w of "haven hasn isn wasn aren weren don doesn didn couldn wouldn shouldn won hast hath fer yer yous meself innit ain tis twas wert wuz thee thou thy thine ye".split(" ")) IRREG_OF[w] = 1;

const rows = [];
for (const r of T.rows) {
  const w = r[ix.w], lv = r[ix.lv];
  if (lv > MAX_LV && !moveIn.has(w)) continue;
  const fam = F.bands[String(lv)]?.[w] || F.bands[lv]?.[w] || [];
  const e = en.get(w);
  const infl = new Set(e?.[6] ? String(e[6]).split(" ") : []);
  // 同族词：学习词库里有的词；去掉词头的屈折变化（decides、decided）、缩写、两个字母以内的碎片（be 的 re、m）
  const members = fam.filter(m => m !== w && m.length > 2 && en.has(m) && en.get(m)[5] !== "abbr" && !infl.has(m) && !IRREG_OF[m]);
  const rank = bookKey(r[ix.frq], r[ix.bnc]);
  const row = [w, lv, members.join(" ")];
  if (!e) row.push(r[ix.ph] || "", r[ix.mean] || "", r[ix.pos] || "", rankOf(r[ix.frq], r[ix.bnc]) || 1e6);
  rows.push({ row, lv, rank });
}
rows.sort((a, b) => a.lv - b.lv || a.rank - b.rank || (a.row[0] < b.row[0] ? -1 : 1));
const data = {
  v: 1,
  src: "Nation (2017) BNC/COCA Level 6 word family lists（CC BY-SA 4.0，本文件为改编：只取 1～14 级、去掉测试排除的词族、同族词只留学习词库里有的）；释义 ECDICT（MIT）",
  cols: ["w", "lv", "fam", "ph", "mean", "pos", "rank"],
  rows: rows.map(x => x.row),
};
writeFileSync(out, JSON.stringify(data));
const per = {}; for (const x of rows) per[x.lv] = (per[x.lv] || 0) + 1;
console.log(`${rows.length} 个词族，其中 ${rows.filter(x => x.row.length > 3).length} 个词头不在 en.json；各级：${JSON.stringify(per)}`);

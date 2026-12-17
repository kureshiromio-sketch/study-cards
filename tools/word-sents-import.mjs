// 把已有的英语例句导进共用例句表 word_sents（迁移 006）之前的检查和 SQL 生成。不连数据库，只读文件、写文件。
// 用法：node tools/word-sents-import.mjs <输入.json|.tsv> <输出目录> [--src 来源名]
//   输入：JSON { rows:[{ word, en, m, p, zh }] }，或 TSV（首行 word en zh m p，列顺序按首行）
//   检查（和云端函数生成时一样）：词在英语词库里；句子含这个词；除目标词外都在最常用 2,000 词里，生词最多 1 个；
//   同一个词重复的句子（不分大小写）只留第一句；每词最多 8 句
//   输出：<输出目录>/sql-NNN.sql（每份最多 500 个词，每词一条 select word_sents_add(...)）、report.json（通过和不通过的数量、不通过的原因和例子）
// 执行 SQL 只在 Demo 测试库；word_sents_add 先到先得，表里已有的句子不覆盖，重复执行不会多写
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../wordgo/core.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEVEL = 2000, EXTRA = 1, MAX = 8, HL = "zh-CN";
const POS = new Set(["n", "v", "adj", "adv", "prep", "conj", "pron", "num", "int", "art", "aux", "det"]);

export function readRows(file) {
  const text = fs.readFileSync(file, "utf8");
  if (/\.json$/i.test(file)) { const j = JSON.parse(text); return Array.isArray(j) ? j : j.rows; }
  const lines = text.split(/\r?\n/).filter(Boolean); const head = lines.shift().split("\t");
  return lines.map(l => { const c = l.split("\t"); return Object.fromEntries(head.map((h, i) => [h.trim(), c[i] ?? ""])); });
}
export function loadLex() { return C.lexFromRows(JSON.parse(fs.readFileSync(path.join(ROOT, "wordgo/data/en.json"), "utf8")).rows); }
const cut = (s, n) => Array.from(String(s ?? "").trim()).slice(0, n).join("");

// 返回 { byWord: Map(词 → [句子]), bad: { 原因: [例子] }, stats }
export function check(rows, lex, src = "import") {
  const byWord = new Map(), bad = {}, seen = new Map();
  const no = (why, r) => { (bad[why] ||= []).push(r); };
  const knownOk = w => (lex.get(w)?.rank ?? 1e6) <= LEVEL;
  for (const r of rows) {
    const word = String(r.word ?? "").normalize("NFC").trim(), en = cut(r.en, 300);
    if (!word || !en) { no("缺词或句子", r); continue; }
    if (!lex.has(word)) { no("词不在词库", r); continue; }
    const k = en.toLowerCase(); const s = seen.get(word) || new Set();
    if (s.has(k)) { no("重复", r); continue; }
    const c = C.checkSentence(en, word, lex, knownOk);
    if (!c.hit) { no("句子里没有这个词", r); continue; }
    if (c.extra > EXTRA) { no("太难（生词超过 1 个）", { ...r, unknown: [...c.unknown, ...c.names] }); continue; }
    const list = byWord.get(word) || [];
    if (list.length >= MAX) { no("超过每词 8 句", r); continue; }
    s.add(k); seen.set(word, s);
    const p = cut(r.p, 6).toLowerCase();
    list.push({ en, m: cut(r.m, 20), p: POS.has(p) ? C.posGroup(p).slice(0, 6) : "", ...(cut(r.zh, 300) ? { zh: cut(r.zh, 300) } : {}), hl: HL, v: C.VALIDATOR_VERSION, src: cut(src, 100) });
    byWord.set(word, list);
  }
  const ok = [...byWord.values()].reduce((a, l) => a + l.length, 0);
  return { byWord, bad, stats: { rows: rows.length, ok, words: byWord.size, bad: Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.length])) } };
}
const lit = s => `'${String(s).replace(/'/g, "''")}'`;
export function toSQL(byWord, per = 500) {
  const out = []; const entries = [...byWord];
  for (let i = 0; i < entries.length; i += per) {
    out.push(entries.slice(i, i + per).map(([w, l]) => `select 1 from public.word_sents_add('en', ${lit(w)}, '${HL}', ${lit(JSON.stringify(l))}::jsonb, ${MAX});`).join("\n"));
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [inFile, outDir] = process.argv.slice(2);
  const si = process.argv.indexOf("--src"); const src = si > 0 ? process.argv[si + 1] : "import";
  if (!inFile || !outDir) { console.error("用法：node tools/word-sents-import.mjs <输入> <输出目录> [--src 来源名]"); process.exit(2); }
  const { byWord, bad, stats } = check(readRows(inFile), loadLex(), src);
  fs.mkdirSync(outDir, { recursive: true });
  toSQL(byWord).forEach((q, i) => fs.writeFileSync(path.join(outDir, `sql-${String(i).padStart(3, "0")}.sql`), q + "\n"));
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ stats, examples: Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.slice(0, 30)])) }, null, 1));
  console.log(JSON.stringify(stats));
}

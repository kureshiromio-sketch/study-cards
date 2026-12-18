// 做题时不出的词（tools/en_noquiz.tsv）：题库 data/en-families.json 里这些词的 leak（第 12 列）标成 1，行和名次不动（bank.hash 只按词和名次算，不变）
// 用法：node wordgo/tools/apply-noquiz.mjs（在 apply-test-items.mjs 之后跑；build-freq.mjs 会调用）
import { readFileSync, writeFileSync } from "node:fs";
const P = p => new URL("../" + p, import.meta.url);
const W = readFileSync(P("tools/en_noquiz.tsv"), "utf8").split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));
const F = JSON.parse(readFileSync(P("data/en-families.json"), "utf8"));
const by = new Map(F.fam.map(f => [f[0], f])); const miss = [];
for (const w of W) { const f = by.get(w); if (!f) { miss.push(w); continue; } f[11] = 1; }
// 不计词汇量的词（tools/en_novocab.tsv）：第 14 列 f[13] = 1（摸底不出、算词汇量不用，之后可以当学习题出；创始人 2026-12-19）
const NV = readFileSync(P("tools/en_novocab.tsv"), "utf8").split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));
for (const f of F.fam) f[13] = 0;
for (const w of NV) { const f = by.get(w); if (!f) { miss.push(w); continue; } f[13] = 1; }
F.cols13 = "f[13] = 1：不计词汇量（摸底不出、算词汇量不用，可以当学习题出）";
writeFileSync(P("data/en-families.json"), JSON.stringify(F));
console.log(`不出题的词 ${W.length} 个标了 leak=1，不计词汇量的词 ${NV.length} 个标了 f[13]=1${miss.length ? "；题库里没有：" + miss.join(" ") : ""}`);

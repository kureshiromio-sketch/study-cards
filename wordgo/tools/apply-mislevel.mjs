// 处理「归错级别的词」（创始人 2026-12-17 定，只动清单里判为「明确」的，沾边的不动），改出优化后的题库和优化后词频表：
//   题库 = en-families.json / en-families-oos.json（build-families.mjs 生成），词频表 = en-fam.json（build-fam-books.mjs 生成，词频背单词用）
// 用法：node wordgo/tools/apply-mislevel.mjs 题源en-test.json   （重新跑那两个生成脚本以后，要再跑一次本脚本）
// 清单：wordgo/tools/en_mislevel.tsv，每行 类别<Tab>词<Tab>在哪（题 / 词 / 两）<Tab>…
//   1 一看就懂的派生词（认识同族常用词就能看懂，如 sufficiency）：删掉，并进常用词那一族（题库：不再单独算一个词、不出题，
//     en.json 里原来归它的词改归常用词的词族；词频表：删掉这张卡，它和它的同族词并进常用词那张卡）。常用词在那边找不到时不删，脚本会列出来
//   2 少见形式（族里常用的是另一个形式，如 amaze → amazing）：换成常用形式，级别和排名不动。题库重写释义、短句和干扰项；词频表换卡片的词
//   3 排太后的常用词（如 basketball 5 级 → 2 级）：挪到新级别，挪动涉及的级重新按题源词频排级内位置
//   0 人名、外语词、品牌名、拼写不规范（创始人 2026-12-17 定这些不出题）：只在题库删掉，不出题、不算进每级词数；en.json 里归它的词不再有题
// 一个词同时在第 1 类和第 2/3 类时只按第 1 类处理。题库每级词数（levelN）跟着变：删掉的减掉，挪走 / 挪进的加减。
// 题库第 2 类的干扰项：从题库里同词性、级别相近的其他词的释义里按词抽（固定种子），去掉和正确释义或彼此之间有相同汉字的。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { FREQ, sortKey, bookKey } from "./freq-mode.mjs"; // 英语词频三选一：FREQ=us/uk/avg（默认 us = 原来的做法）
const root = new URL("../", import.meta.url);
const src = process.argv[2]; if (!src) { console.error("用法：node apply-mislevel.mjs 题源en-test.json"); process.exit(1); }
const rd = p => JSON.parse(readFileSync(new URL(p, root)));
const F = rd("data/en-families.json"), O = rd("data/en-families-oos.json"), B = rd("data/en-fam.json");
const EN = new Set(rd("data/en.json").rows.map(r => r[0]));
if (F.mislevel || B.mislevel) { console.error("已经处理过（有 mislevel 字段），请先重新跑生成脚本"); process.exit(1); }
const T = JSON.parse(readFileSync(src)); const ci = n => T.cols.indexOf(n);
const [cW, cOf, cFrq, cBnc] = ["w", "of", "frq", "bnc"].map(ci);
const trow = new Map(); for (const r of T.rows) if (!r[cOf]) trow.set(r[cW], r); for (const r of T.rows) if (r[cOf] && !trow.has(r[cOf])) trow.set(r[cOf], r);
const fqOf = head => { const t = trow.get(head); return !t ? 1e7 : sortKey(t[cFrq], t[cBnc]); }; // 同 build-families.mjs 的级内排序
const rkOf = head => { const t = trow.get(head); return t ? bookKey(t[cFrq], t[cBnc]) : 1e6; }; // 同 build-fam-books.mjs
const L = readFileSync(new URL("tools/en_mislevel.tsv", root), "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => l.split("\t"));
// 排太后的常用词（第 3 类）按所选词频判（创始人 2026-12-17）：设了 FREQ 时用 tools/en_move.<FREQ>.tsv（每行 3<Tab>词<Tab>在哪<Tab>新级别），清单里原来的第 3 类不用
const moveFile = new URL(`tools/en_move.${FREQ}.tsv`, root);
if (process.env.FREQ) { if (!existsSync(moveFile)) { console.error("没有 " + moveFile.pathname); process.exit(1); } L.splice(0, L.length, ...L.filter(r => r[0] !== "3"), ...readFileSync(moveFile, "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => l.split("\t"))); }
const famW = new Set(F.fam.map(f => f[0])); // 创始人 2026-12-17 定所有词都出题以后，原来只在词频表处理的词（「词」）如果在题库里也一样处理
const inBank = r => r[2] !== "词" || famW.has(r[1]), inBook = r => r[2] !== "题";
const oneW = new Set(L.filter(r => r[0] === "1").map(r => r[1]));
const ONE = L.filter(r => r[0] === "1"), TWO = L.filter(r => r[0] === "2" && !oneW.has(r[1])), THREE = L.filter(r => r[0] === "3" && !oneW.has(r[1]));
const keep = []; // 没能删掉的派生词（常用词在那边找不到）
const baseOf = new Map(L.filter(r => r[0] === "1").map(r => [r[1], r[3]]));
const rep0 = { ...F.rep }; // 改之前 en.json 的词 → 题库代表词（词频表找常用词时用：drunk 归 drink 那一族）
const finalBase = b => { for (let i = 0; i < 9 && oneW.has(b); i++) b = baseOf.get(b); return oneW.has(b) ? null : b; }; // 常用词自己也是派生词时（outweigh → weigh → weight）一直往上找

// ===== 题库 =====
const byW = new Map(F.fam.map(f => [f[0], f]));
const need = w => { const f = byW.get(w); if (!f) throw new Error("题库里没有 " + w); return f; };
const touched = new Set();
// 第 2 类
const rnd = s => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; }; };
const han = s => new Set(String(s).replace(/^[a-z]+\.\s*/, "").replace(/[的地使得了，、（）()…\s]/g, ""));
function frameOf(sent, w) { // 和题源 en-test.json 的 frame 列一样：原句里第一个目标词换成 ____，大小写和标点不动
  const re = new RegExp("(^|[^A-Za-z'-])(" + w.replace(/[-]/g, "\\-") + ")(?=$|[^A-Za-z'-])", "i");
  return re.test(sent) ? sent.replace(re, "$1____") : "";
}
const two = TWO.filter(inBank), changed = new Set(two.map(r => r[1]));
for (const [, w, , nw, pos, sense, sent] of two) {
  const f = need(w); const frame = frameOf(sent, nw); if (!frame) throw new Error("短句里没有 " + nw + "：" + sent);
  if (byW.has(nw)) throw new Error(nw + " 已经是别的题");
  const mine = han(sense), lv = f[2], R = rnd(nw);
  const pool = F.fam.filter(g => g[5] === pos && !changed.has(g[0]) && !oneW.has(g[0]) && g[3] !== f[3] && Math.abs(g[2] - lv) <= 3 && g[6] && ![...han(g[6])].some(c => mine.has(c)));
  const pick = new Set(), used = new Set(); for (let k = 0; pick.size < 6 && k < 5000; k++) { const g = pool[Math.floor(R() * pool.length)][6]; const hs = han(g); if (pick.has(g) || [...hs].some(c => used.has(c))) continue; pick.add(g); hs.forEach(c => used.add(c)); }
  if (pick.size < 6) throw new Error(nw + " 干扰项不够（" + pool.length + "）");
  const d = [...pick]; byW.delete(w); byW.set(nw, f);
  f[0] = nw; f[5] = pos; f[6] = sense; f[7] = sent; f[8] = frame; f[9] = d.slice(0, 3); f[10] = d.slice(3); f[11] = 0;
  for (const [k, v] of Object.entries(F.rep)) if (v === w) F.rep[k] = nw; // en.json 的词 → 代表词
  delete F.rep[nw]; F.rep[w] = nw;
  F.der = F.der.filter(x => x !== nw); if (!F.der.includes(w)) F.der.push(w);
}
// 第 1 类：删掉，并进常用词的词族
const repOf = b => byW.has(b) && !oneW.has(b) ? b : F.rep[b] && byW.has(F.rep[b]) && !oneW.has(F.rep[b]) ? F.rep[b] : null;
const gone = new Set(); let n1 = 0;
for (const [, w, , base] of ONE.filter(inBank)) {
  const b = finalBase(base), f = need(w), to = b && repOf(b);
  const inOos = !to && b && O.oos.some(o => o[0] === b); // 常用词在题库范围外（teen → teenage）：照样删掉，只是没有词族可归
  if (!to && !inOos) { keep.push(`题库 ${w}（常用词 ${base} 不在题库里，只标成不出题）`); f[11] = 1; continue; }
  gone.add(w); touched.add(f[2]); F.levelN[f[2] - 1]--; n1++;
  if (to) for (const [k, v] of Object.entries(F.rep)) if (v === w) F.rep[k] = to;
  if (to) { F.rep[w] = to; /* 不在 en.json 的词（predestined）也记上，熟词筛除按词频表的卡找得到 */ if (!F.der.includes(w)) F.der.push(w); } else for (const [k, v] of Object.entries(F.rep)) if (v === w) delete F.rep[k];
}
// 第 0 类：人名、外语词等，直接删掉
const ZERO = L.filter(r => r[0] === "0" && inBank(r)); let n0 = 0;
for (const [, w] of ZERO) { const f = byW.get(w); if (!f) { keep.push(`题库 ${w}（第 0 类，题库里没有）`); continue; } gone.add(w); touched.add(f[2]); F.levelN[f[2] - 1]--; n0++; for (const [k, v] of Object.entries(F.rep)) if (v === w) delete F.rep[k]; }
F.fam = F.fam.filter(f => !gone.has(f[0])); for (const w of gone) byW.delete(w);
// 第 3 类
for (const [, w, , lv] of THREE.filter(inBank)) { const f = need(w), to = +lv; if (!(to >= 1 && to < f[2])) throw new Error(w + " 新级别不对：" + lv); touched.add(f[2]); touched.add(to); F.levelN[f[2] - 1]--; F.levelN[to - 1]++; f[2] = to; }
for (const lv of touched) {
  const rows = [...F.fam.filter(f => f[2] === lv).map(f => ({ f, fq: fqOf(f[3]), w: f[0] })), ...O.oos.filter(o => o[2] === lv).map(o => ({ o, fq: fqOf(o[0]), w: o[0] }))];
  rows.sort((a, b) => a.fq - b.fq || (a.w < b.w ? -1 : 1));
  const n = rows.length; if (n !== F.levelN[lv - 1]) throw new Error(`第 ${lv} 级词数对不上 ${n} / ${F.levelN[lv - 1]}`);
  if (n > 1000) console.log(`题库第 ${lv} 级 ${n} 个，级内位置按比例压进 1000 个名次（有并列）`);
  rows.forEach((x, i) => { const r = (lv - 1) * 1000 + (n > 1000 ? Math.floor(i * 1000 / n) + 1 : i + 1); if (x.f) x.f[1] = r; else x.o[1] = r; });
}
F.fam.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)); O.oos.sort((a, b) => a[1] - b[1]);
F.mislevel = { by: "wordgo/tools/apply-mislevel.mjs", ...(process.env.FREQ ? { freq: FREQ } : {}), zero: n0, one: n1, two: two.length, three: THREE.filter(inBank).length };

// ===== 词频表 =====
const row = new Map(B.rows.map(r => [r[0], r]));
const memOf = new Map(); for (const r of B.rows) for (const m of (r[2] || "").split(" ").filter(Boolean)) if (!memOf.has(m)) memOf.set(m, r[0]);
const key = new Map(B.rows.map(r => [r, { lv: r[1], rk: rkOf(r[0]), w: r[0] }])); // 排序按原来的词头和词频，换了词的卡不挪位置
let b2 = 0, b1 = 0, b3 = 0; const renamed = new Map(); // 词频表里换了常用形式的卡：旧词 → 新词
for (const [, w, , nw, pos, sense] of TWO.filter(inBook)) {
  const r = row.get(w); if (!r) throw new Error("词频表里没有 " + w); if (row.has(nw)) throw new Error(nw + " 已经是别的卡");
  const mem = (r[2] || "").split(" ").filter(x => x && x !== nw); mem.unshift(w);
  r[0] = nw; r[2] = mem.join(" "); r.length = 3;
  if (!EN.has(nw)) { if (!sense) throw new Error(nw + " 不在 en.json，要在清单里写释义"); r.push("", sense, pos, rkOf(w)); }
  const o = O.oos.find(o => o[0] === w); if (o) o[0] = nw; // 题库范围外的词族也换成常用形式的名字（熟词筛除按这个名字找词频表的卡）
  row.delete(w); row.set(nw, r); memOf.delete(nw); memOf.set(w, nw); renamed.set(w, nw); b2++;
}
const dead = new Set();
// 只写「题」的派生词如果词频表里也有卡，一样删掉并进常用词（创始人 2026-12-18 卡片「删，并进常用词的卡片」）
for (const [, w, where, base] of ONE.filter(r => inBook(r) || row.has(r[1]))) {
  const r = row.get(w); if (!r) throw new Error("词频表里没有 " + w);
  const b = finalBase(base); let to = !b ? null : row.has(b) ? b : memOf.get(b) || (row.has(rep0[b]) ? rep0[b] : null);
  if (to && oneW.has(to)) to = null;
  if (!to || to === w) { keep.push(`词频表 ${w}（常用词 ${base} 不在词频表里，没删）`); continue; }
  const t = row.get(to); const mem = new Set((t[2] || "").split(" ").filter(Boolean));
  for (const m of [w, ...(r[2] || "").split(" ").filter(Boolean)]) if (m !== to) mem.add(m);
  t[2] = [...mem].join(" "); dead.add(w); b1++;
}
B.rows = B.rows.filter(r => !dead.has(r[0]));
for (const [, w, , lv] of THREE.filter(inBook)) { const r = row.get(w); if (!r) throw new Error("词频表里没有 " + w); if (!(+lv >= 1 && +lv < r[1])) throw new Error(w + " 新级别不对"); r[1] = +lv; key.get(r).lv = +lv; b3++; }
B.rows.sort((a, b) => { const x = key.get(a), y = key.get(b); return x.lv - y.lv || x.rk - y.rk || (x.w < y.w ? -1 : 1); });
B.mislevel = { by: "wordgo/tools/apply-mislevel.mjs", ...(process.env.FREQ ? { freq: FREQ } : {}), one: b1, two: b2, three: b3 };

writeFileSync(new URL("data/en-families.json", root), JSON.stringify(F));
writeFileSync(new URL("data/en-families-oos.json", root), JSON.stringify(O));
writeFileSync(new URL("data/en-fam.json", root), JSON.stringify(B));
console.log(`题库：人名外语词等删掉 ${n0}，派生词删掉 ${n1}，少见形式换 ${two.length}，常用词挪级 ${F.mislevel.three}；可测词族 ${F.fam.length}，总数 ${F.levelN.reduce((a, b) => a + b, 0)}`);
console.log(`词频表：派生词删掉 ${b1}，少见形式换 ${b2}，常用词挪级 ${b3}；剩 ${B.rows.length} 张卡`);
if (keep.length) console.log("没删的派生词 " + keep.length + "：\n  " + keep.join("\n  "));

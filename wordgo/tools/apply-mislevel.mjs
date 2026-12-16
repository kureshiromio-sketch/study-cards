// 处理英语题库里「归错级别的词」（创始人 2026-12-17 定）：在 build-families.mjs 生成的 en-families.json / en-families-oos.json 上再改一遍。
// 用法：node wordgo/tools/apply-mislevel.mjs 题源en-test.json   （重新跑 build-families.mjs 以后要再跑一次本脚本）
// 清单：wordgo/tools/en_mislevel.tsv（来自「归错级别的词-清单」里在题库、判为「明确」的词），每行：类别<Tab>词<Tab>…
//   1  词                          第一类：认识常用的同族词就能看懂、却排得很靠后 → 不出题（标成易猜题 leak = 1，引擎不出；级别和每级词数不动）
//   2  词 常用形式 词性 释义 短句   第二类：词本身少见、族里常用的是另一个形式 → 题目换成常用形式（amaze → amazing），级别和排名不动
//   3  词 新级别                   第三类：词本身常用、却排在少见级别 → 挪到新级别，挪动涉及的级重新按题源词频排级内位置，每级词数跟着变
// 一个词同时在第一类和第二/三类时只按第一类处理（不出题就不再换词、挪级）。
// 第二类的干扰项：从题库里同词性、级别相近的其他词的释义里按词抽（固定种子），去掉和正确释义有相同汉字的。
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
const src = process.argv[2]; if (!src) { console.error("用法：node apply-mislevel.mjs 题源en-test.json"); process.exit(1); }
const F = JSON.parse(readFileSync(new URL("data/en-families.json", root)));
const O = JSON.parse(readFileSync(new URL("data/en-families-oos.json", root)));
if (F.mislevel) { console.error("en-families.json 已经处理过（mislevel 字段），请先重新跑 build-families.mjs"); process.exit(1); }
const T = JSON.parse(readFileSync(src)); const ci = n => T.cols.indexOf(n);
const [cW, cOf, cFrq, cBnc] = ["w", "of", "frq", "bnc"].map(ci);
const trow = new Map(); for (const r of T.rows) if (!r[cOf]) trow.set(r[cW], r); for (const r of T.rows) if (r[cOf] && !trow.has(r[cOf])) trow.set(r[cOf], r);
const fqOf = head => { const t = trow.get(head); return !t ? 1e7 : t[cFrq] > 0 ? t[cFrq] : t[cBnc] > 0 ? t[cBnc] + 1e6 : 1e7; }; // 和 build-families.mjs 的级内排序一样
const L = readFileSync(new URL("tools/en_mislevel.tsv", root), "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => l.split("\t"));
const one = new Set(L.filter(r => r[0] === "1").map(r => r[1]));
const byW = new Map(F.fam.map(f => [f[0], f]));
const need = w => { const f = byW.get(w); if (!f) throw new Error("题库里没有 " + w); return f; };
// 第一类
for (const w of one) need(w)[11] = 1;
// 第二类
const rnd = s => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; }; };
const han = s => new Set(String(s).replace(/^[a-z]+\.\s*/, "").replace(/[的地使得了，、（）()…\s]/g, ""));
function frameOf(sent, w) { // 和题源 en-test.json 的 frame 列一样：原句里第一个目标词换成 ____，大小写和标点不动
  const re = new RegExp("(^|[^A-Za-z'-])(" + w.replace(/[-]/g, "\\-") + ")(?=$|[^A-Za-z'-])", "i");
  return re.test(sent) ? sent.replace(re, "$1____") : "";
}
const two = L.filter(r => r[0] === "2" && !one.has(r[1]));
const changed = new Set(two.map(r => r[1]));
let n2 = 0;
for (const [, w, nw, pos, sense, sent] of two) {
  const f = need(w); const frame = frameOf(sent, nw); if (!frame) throw new Error("短句里没有 " + nw + "：" + sent);
  if (byW.has(nw)) throw new Error(nw + " 已经是别的题");
  const mine = han(sense), lv = f[2], R = rnd(nw);
  const pool = F.fam.filter(g => g[5] === pos && !changed.has(g[0]) && g[0] !== w && g[3] !== f[3] && Math.abs(g[2] - lv) <= 3 && g[6] && ![...han(g[6])].some(c => mine.has(c)));
  const pick = new Set(), used = new Set(); for (let k = 0; pick.size < 6 && k < 5000; k++) { const g = pool[Math.floor(R() * pool.length)][6]; const hs = han(g); if (pick.has(g) || [...hs].some(c => used.has(c))) continue; pick.add(g); hs.forEach(c => used.add(c)); } // 六个干扰项之间也不能有相同汉字
  if (pick.size < 6) throw new Error(nw + " 干扰项不够（" + pool.length + "）");
  const d = [...pick];
  byW.delete(w); byW.set(nw, f);
  f[0] = nw; f[5] = pos; f[6] = sense; f[7] = sent; f[8] = frame; f[9] = d.slice(0, 3); f[10] = d.slice(3); f[11] = 0;
  for (const [k, v] of Object.entries(F.rep)) if (v === w) F.rep[k] = nw; // en.json 的词 → 代表词
  delete F.rep[nw]; F.rep[w] = nw;
  F.der = F.der.filter(x => x !== nw); if (!F.der.includes(w)) F.der.push(w);
  n2++;
}
// 第三类
const three = L.filter(r => r[0] === "3" && !one.has(r[1]));
const touched = new Set();
for (const [, w, lv] of three) { const f = need(w), to = +lv; if (!(to >= 1 && to < f[2])) throw new Error(w + " 新级别不对：" + lv); touched.add(f[2]); touched.add(to); f[2] = to; }
for (const lv of touched) {
  const rows = [...F.fam.filter(f => f[2] === lv).map(f => ({ f, fq: fqOf(f[3]), w: f[0] })), ...O.oos.filter(o => o[2] === lv).map(o => ({ o, fq: fqOf(o[0]), w: o[0] }))];
  rows.sort((a, b) => a.fq - b.fq || (a.w < b.w ? -1 : 1));
  const n = rows.length; if (n > 1000) console.log(`第 ${lv} 级挪进来以后 ${n} 个，级内位置按比例压进 1000 个名次（有并列）`);
  rows.forEach((x, i) => { const r = (lv - 1) * 1000 + (n > 1000 ? Math.floor(i * 1000 / n) + 1 : i + 1); if (x.f) x.f[1] = r; else x.o[1] = r; });
  F.levelN[lv - 1] = n;
}
F.fam.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)); O.oos.sort((a, b) => a[1] - b[1]);
F.mislevel = { by: "wordgo/tools/apply-mislevel.mjs", one: one.size, two: n2, three: three.length };
writeFileSync(new URL("data/en-families.json", root), JSON.stringify(F));
writeFileSync(new URL("data/en-families-oos.json", root), JSON.stringify(O));
console.log(`第一类不出题 ${one.size}，第二类换成常用形式 ${n2}，第三类挪级 ${three.length}（涉及第 ${[...touched].sort((a, b) => a - b).join("、")} 级）`);

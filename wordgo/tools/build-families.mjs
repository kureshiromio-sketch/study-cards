// 生成英语词族表 wordgo/data/en-families.json（词汇量测评按词族计数用；学习词库不动）。
// 来源：Nation, I. S. P. (2017). The BNC/COCA Level 6 word family lists (Version 1.0.0). CC BY-SA 4.0（创始人 2026-12-13 定用这份表，教研要求见 #76）。
//   生成文件由这份表改出（只保留能对上 en.json 的词），同样按 CC BY-SA 4.0 授权；App 要在 设置 › 关于 › 数据来源 署名。
// 用法：node wordgo/tools/build-families.mjs 原表.json [--report 报告.md]
// 规则：
//   1. 分级和词族照 BNC/COCA：25 级，每级 1,000 个词族；词族 = 词头 + 全部成员。
//   2. 每个词族只考词头本身（题源 en-test.json 里有这一行、不是待审的 AI 补写、有短句列时要写了短句）；不拿别的成员顶替，没有的词族不进测试。
//   3. 词族排名 = (级别 − 1) × 1000 + 级内按题源 frq（没有就 bnc，再没有排最后）排序的位置，所以分段边界和级别对齐。
//   4. 学习词库 en.json 里对不上任何词族的词不进测试；人名表（supplementary.proper_names）里的词不进测试。
//   5. 一个词出现在两个以上词族里：记进 dup，归到先出现（级别最低）的词族。
//   6. 成员分「屈折」和「派生」：词头的屈折变化（en.json 的 forms 列，或规则 -s/-es/-ies/-ed/-d/-ied/-ing/-er/-est）算屈折，其余算派生（模拟里派生词有 5% 不认识用）。
// 输出：{ v, src, license, rep: {en.json 的词: 代表词}（只列和代表不同的）, der: [派生成员], excluded: [人名], dup: [[词, [词头…]]],
//         fam: [[代表词, 词族排名, 级别, 词头, 族里在 en.json 的词数, 词性, 正确项, 短句, 句式, 干扰项1, 干扰项2, 易猜]], levelN: 每级可测词族数（含范围外）, untestable: 不可测词族数 }
import { readFileSync, writeFileSync } from "node:fs";
import { sortKey } from "./freq-mode.mjs"; // FREQ=us/uk/avg 选级内排序用哪套词频（默认 us = 原来的做法）
const root = new URL("../", import.meta.url);
const src = process.argv[2]; if (!src || src.startsWith("--")) { console.error("用法：node build-families.mjs 原表.json [--report 报告.md]"); process.exit(1); }
const B = JSON.parse(readFileSync(src));
const d = JSON.parse(readFileSync(new URL("data/en.json", root)));
const row = new Map(); for (const r of d.rows) if (!row.has(r[0])) row.set(r[0], r);
const rank = w => row.get(w)?.[4] ?? Infinity;
const names = new Set((B.supplementary?.proper_names || []).map(s => String(s).toLowerCase()));
const lc = s => String(s).toLowerCase();
const inPop = r => r[0].length > 2 && !r[0].includes("-") && !["abbr", "int", "art"].includes(r[5]);
const where = new Map(); const dup = new Map();
for (let lv = 1; lv <= 25; lv++) for (const [head, mem] of Object.entries(B.bands[String(lv)])) for (const w0 of [head, ...mem]) {
  const w = lc(w0); const h = lc(head);
  if (!where.has(w)) where.set(w, { lv, head: h }); else if (where.get(w).head !== h) (dup.get(w) || dup.set(w, [where.get(w).head]).get(w)).push(h);
}
// 规则屈折：-s/-es 要词头是名词或动词，-ed/-d/-ing 要动词，-er/-est 要形容词（词头不在 en.json 时不查词性）
const INFL = [["s", "nv"], ["es", "nv"], ["ed", "v"], ["d", "v"], ["ing", "v"], ["er", "a"], ["est", "a"], ["r", "a"], ["st", "a"]];
const POS = { n: "n", v: "v", a: "adj" };
// 题源：wordgo/data/en-test.json（「导入完整 ECDICT」线程做的，每个 BNC/COCA 词头一行）。考词头本身；of 非空的行（being 等）只在词头没有行时才用
const T = JSON.parse(readFileSync(new URL("data/en-test.json", root)));
const ci = n => T.cols.indexOf(n);
const [cW, cLv, cPos, cShort, cFrq, cBnc, cForms, cOf, cSrc, cSent, cSense, cFrame, cScope, cD1, cD2, cLeak] = ["w", "lv", "pos", "short", "frq", "bnc", "forms", "of", "src", "sent", "sense", "frame", "scope", "d1", "d2", "leak"].map(ci);
// 题库范围：原来（创始人 2026-12-16 定）只出内置词库用到的词族 + 15～25 级每级补到 200 族（题源 scope 列）；--scope 词头列表文件（每行「词头<Tab>级别」）可以限范围
const si = process.argv.indexOf("--scope");
const scopeSet = si > 0 ? new Set(readFileSync(process.argv[si + 1], "utf8").split("\n").map(l => l.split("\t")[0].trim().toLowerCase()).filter(Boolean)) : null;
// 创始人 2026-12-17 定：所有词都要能出题（以后别的功能也要用），不再按 scope 限范围；--scope 文件仍可用来限范围（试验用）
const inScope = (head, t) => (scopeSet ? scopeSet.has(head) : true);
const allowAI = process.argv.includes("--allow-ai"); // src=ai 的补写释义要教研审过才出题，默认不用
const needSent = cSent >= 0; // 有短句列以后，没写短句的词不出题
const trow = new Map(); for (const r of T.rows) if (!r[cOf]) trow.set(r[cW], r); for (const r of T.rows) if (r[cOf] && !trow.has(r[cOf])) trow.set(r[cOf], r);
function isInfl(w, head) {
  const f = trow.get(head)?.[cForms] || row.get(head)?.[6]; if (f && String(f).split(/\s+/).includes(w)) return true;
  const hp = trow.get(head)?.[cPos] || row.get(head)?.[5];
  for (const [s, ps] of INFL) { if (!w.endsWith(s) || hp && ![...ps].some(x => POS[x] === hp)) continue; const b = w.slice(0, -s.length); if (b === head || b + "e" === head || (b.length > 2 && b.at(-1) === b.at(-2) && b.slice(0, -1) === head)) return true; }
  for (const [s, a] of [["ies", "y"], ["ied", "y"], ["ier", "y"], ["iest", "y"]]) if (w.endsWith(s) && w.slice(0, -s.length) + a === head) return true;
  return false;
}
// 句式：短句遮掉目标词（含它的变形），a/an 当作一样、不分大小写、去掉句末标点。干扰项从同一句式的其他词里抽（教研 2026-12-13）
function frameOf(sent, w, forms) {
  if (!sent) return "";
  const fs = new Set([w, ...String(forms || "").split(/\s+/).filter(Boolean)].map(x => x.toLowerCase()));
  let hit = false;
  const toks = sent.toLowerCase().replace(/[.?!]+$/, "").split(/\s+/).map(t => { const m = t.match(/^([^a-z']*)([a-z'-]+)([^a-z']*)$/); if (!m) return t; if (!hit && fs.has(m[2])) { hit = true; return m[1] + "_" + m[3]; } return m[1] + (m[2] === "an" ? "a" : m[2]) + m[3]; });
  return hit ? toks.join(" ") : "";
}
const fams = []; const rep = {}; const der = []; let untestable = 0, noHead = 0, noAI = 0, noSent = 0, noScope = 0; const levelN = [], oos = [];
for (let lv = 1; lv <= 25; lv++) {
  const lvl = [];
  for (const [h0, mem] of Object.entries(B.bands[String(lv)])) {
    const head = lc(h0);
    // 教研 2026-12-13：只考词头本身（词头两个字母以下时用题源给的屈折形，be → being），不拿别的成员顶替；题源里没有这一行的词族不出题
    const t = trow.get(head);
    if (!t || names.has(head)) { untestable++; noHead++; continue; }
    // 题源里有这一行的词族都算「可测词族」（进每级的总数 levelN、按级外推用）；出不了题的（范围外、补写释义未审、没有短句）进 oos，只在模拟里算真值
    const fq0 = sortKey(t[cFrq], t[cBnc]);
    // 有 scope 列时 scope = 1 就是教研复核过、要出题的（含补写释义的行）；没有时 src=ai 的行要 --allow-ai 才出题
    let why = !inScope(head, t) ? "scope" : cScope < 0 && t[cSrc] === "ai" && !allowAI ? "ai" : needSent && !t[cSent] ? "sent" : "";
    if (why) { untestable++; if (why === "scope") noScope++; else if (why === "ai") noAI++; else noSent++; lvl.push({ rep: t[cW], head, fq: fq0, oos: true }); continue; }
    const inEn = [head, ...mem.map(lc)].filter((w, i, a) => a.indexOf(w) === i && row.has(w) && !names.has(w) && where.get(w)?.head === head);
    const fq = sortKey(t[cFrq], t[cBnc]);
    lvl.push({ rep: t[cW], head, inEn, fq, t });
  }
  lvl.sort((a, b) => a.fq - b.fq || (a.rep < b.rep ? -1 : 1));
  levelN.push(lvl.length);
  lvl.forEach((f, i) => {
    if (f.oos) { oos.push([f.rep, (lv - 1) * 1000 + i + 1, lv]); return; }
    const sense = cSense >= 0 && f.t[cSense] ? f.t[cSense] : f.t[cShort];
    const sent = cSent >= 0 ? f.t[cSent] || "" : "";
    fams.push([f.rep, (lv - 1) * 1000 + i + 1, lv, f.head, f.inEn.length, f.t[cPos], sense, sent, cFrame >= 0 ? f.t[cFrame] || "" : frameOf(sent, f.rep, f.t[cForms]),
      cD1 >= 0 ? f.t[cD1] || null : null, cD2 >= 0 ? f.t[cD2] || null : null, cLeak >= 0 && f.t[cLeak] ? 1 : 0]); // 题源有 frame 列就用题源的；d1/d2 = 固定的两组干扰项，leak = 易猜题
    for (const w of f.inEn) { if (w !== f.rep) rep[w] = f.rep; if (w !== f.head && w !== f.rep && !isInfl(w, f.head)) der.push(w); }
  });
}
const excluded = [...row.keys()].filter(w => names.has(w) && !where.has(w));
const out = { v: 1, src: "Nation (2017) BNC/COCA Level 6 word family lists 1.0.0，按 wordgo/tools/build-families.mjs 对照题源 en-test.json（ECDICT，MIT）和 en.json 改出", license: "CC-BY-SA-4.0", rep, der, excluded, dup: [...dup.entries()], fam: fams, levelN, untestable, scope: cScope >= 0 ? "scope 列" : scopeSet ? "范围文件" : "不限" };
writeFileSync(new URL("data/en-families.json", root), JSON.stringify(out));
// 题库外的词族（词头、排名、级别）：供英语熟词筛除和模拟器使用，不加入出题池。
writeFileSync(new URL("data/en-families-oos.json", root), JSON.stringify({ v: 1, src: out.src, license: out.license, oos }));
const matched = new Set([...fams.map(f => f[0]), ...Object.keys(rep)].filter(w => row.has(w)));
console.log(`en.json ${row.size} 词，对上词族的 ${matched.size} 词；可测词族 ${fams.length}（不可测 ${untestable}，其中范围外 ${noScope}）；重复出现的词 ${dup.size}；派生成员 ${der.length}`);
const ri = process.argv.indexOf("--report");
if (ri > 0) {
  const per = Array.from({ length: 25 }, (_, i) => fams.filter(f => f[2] === i + 1).length);
  const L = ["# BNC/COCA 词族表对照题源 en-test.json 和学习词库 en.json 的结果", "", `- en.json ${row.size} 词，能对上词族的 ${matched.size} 词。`, `- 可测词族 ${fams.length} 个（词头在题源里能出题）；不可测 ${untestable} 个（题源里没有词头 ${noHead}、AI 补写待审 ${noAI}、没写短句 ${noSent}；不拿成员顶替）。`, `- 每级可测词族数：${per.map((n, i) => `${i + 1} 级 ${n}`).join("，")}`, `- 代表词不是词头的词族：${fams.filter(f => f[0] !== f[3]).length} 个，例：${fams.filter(f => f[0] !== f[3]).map(f => `${f[3]}→${f[0]}`).join("、")}`, "", `## 同时出现在两个以上词族里的词（${dup.size} 个，归到先出现、级别最低的词族）`, "", "| 词 | 词族（词头，第一个是归属） |", "|---|---|"];
  for (const [w, hs] of dup) L.push(`| ${w} | ${hs.join("、")} |`);
  writeFileSync(process.argv[ri + 1], L.join("\n")); console.log("报告：" + process.argv[ri + 1]);
}

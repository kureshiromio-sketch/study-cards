// 英语词频三选一（创始人 2026-12-17 定：英国 / 美国 / 平均，用户自己选）：一次生成三套数据
//   题库 data/en-families.{us,uk,avg}.json + en-families-oos.*.json、优化后词频表 data/en-fam.*.json、学习词典名次 data/en-rank.json
//   每套 = FREQ=<套> 依次跑 build-families → build-fam-books → apply-mislevel（排太后的常用词用 tools/en_move.<套>.tsv）→ apply-test-items
//   en-rank.json：cols us / uk / avg，行和 en.json 一一对应；每列 = 那一套的名次（缺的用另一套），再按那一套的优化改过：
//     排太后的常用词挪到新级别那一级词头名次的中位数（只往前挪），常用形式接少见形式的名次（只在更靠前时）
// 用法：node wordgo/tools/build-freq.mjs <en-test.json> <bnc_coca.json>
//   跑完 data/en-families.json、en-families-oos.json、en-fam.json 恢复成默认（不设 FREQ）的结果
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, renameSync, existsSync, unlinkSync } from "node:fs";
const root = new URL("../", import.meta.url), P = p => new URL(p, root).pathname;
const [src, bnc] = process.argv.slice(2); if (!src || !bnc) { console.error("用法：node build-freq.mjs <en-test.json> <bnc_coca.json>"); process.exit(1); }
const tmpTest = P("data/en-test.json"), hadTest = existsSync(tmpTest); if (!hadTest) copyFileSync(src, tmpTest); // build-families 从 data/en-test.json 读
const run = (env, ...a) => execFileSync("node", a, { stdio: "inherit", env: { ...process.env, ...env } });
const chain = env => {
  run(env, P("tools/build-families.mjs"), bnc);
  run(env, P("tools/build-fam-books.mjs"), src, bnc, P("data/en-fam.json"));
  run(env, P("tools/apply-mislevel.mjs"), src);
  run(env, P("tools/add-native-books.mjs"), src, bnc); // 词频书「母语者」第 15～25 级
  run(env, P("tools/apply-test-items.mjs"));
  run(env, P("tools/apply-noquiz.mjs")); // 做题时不出的词（tools/en_noquiz.tsv）
};
try {
  for (const m of ["us", "uk", "avg"]) {
    console.log(`\n===== ${m} =====`); chain({ FREQ: m });
    for (const f of ["en-families", "en-families-oos", "en-fam"]) renameSync(P(`data/${f}.json`), P(`data/${f}.${m}.json`));
  }
  console.log("\n===== 默认（不设 FREQ）====="); chain({ FREQ: "" });
} finally { if (!hadTest) unlinkSync(tmpTest); }

// ===== 学习词典名次 =====
const T = JSON.parse(readFileSync(src)); const ci = n => T.cols.indexOf(n); const [cW, cLv, cFrq, cBnc, cOf] = ["w", "lv", "frq", "bnc", "of"].map(ci);
const D = JSON.parse(readFileSync(P("data/en.json"))); if (D.rankBy) throw new Error("en.json 不是原来的（有 rankBy）");
const tr = new Map(T.rows.filter(r => !r[cOf]).map(r => [r[cW], r]));
const L = readFileSync(P("tools/en_mislevel.tsv"), "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => l.split("\t"));
const gone = new Set(L.filter(r => r[0] === "1" || r[0] === "0").map(r => r[1]));
const forms = L.filter(r => r[0] === "2" && !gone.has(r[1]));
const cols = ["us", "uk", "avg"], rk = {};
for (const m of cols) {
  const pick = (a, b) => m === "us" ? a || b : m === "uk" ? b || a : a && b ? Math.round((a + b) / 2) : a || b;
  const own = new Map(); for (const r of T.rows) { const a = r[cFrq] > 0 ? r[cFrq] : 0, b = r[cBnc] > 0 ? r[cBnc] : 0; if (!own.has(r[cW])) own.set(r[cW], pick(a, b) || 0); }
  // en.json 原来的 rank = 美国，缺的用英国；题源里有这个词就按所选那套重算，没有的照旧
  const r0 = new Map(D.rows.map(r => [r[0], own.get(r[0]) || r[4]]));
  const med = new Map(); for (let lv = 1; lv <= 25; lv++) { const a = [...tr.values()].filter(r => r[cLv] === lv).map(r => r0.get(r[cW])).filter(Boolean).sort((x, y) => x - y); med.set(lv, a[a.length >> 1]); }
  const mv = readFileSync(P(`tools/en_move.${m}.tsv`), "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => l.split("\t"));
  for (const [, w, , lv] of mv) { const to = med.get(+lv); if (r0.has(w) && to < r0.get(w)) r0.set(w, to); }
  for (const [, w, , nw] of forms) if (r0.has(w) && r0.has(nw) && r0.get(w) < r0.get(nw)) r0.set(nw, r0.get(w));
  rk[m] = r0;
}
writeFileSync(P("data/en-rank.json"), JSON.stringify({ by: "wordgo/tools/build-freq.mjs", cols, rows: D.rows.map(r => cols.map(m => rk[m].get(r[0]))) }));
const diff = m => D.rows.filter(r => rk[m].get(r[0]) !== r[4]).length;
console.log(`\nen-rank.json：${D.rows.length} 行；和 en.json 原名次不同的 us ${diff("us")}、uk ${diff("uk")}、avg ${diff("avg")}`);

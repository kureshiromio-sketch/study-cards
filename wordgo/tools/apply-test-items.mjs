// 英语词汇量测试题：换上重做的例句和干扰项池（「单词测试出题」，创始人 2026-12-17 定）。
// 用法：node wordgo/tools/apply-test-items.mjs   （顺序：build-families.mjs → apply-mislevel.mjs → 本脚本；重新生成以后要按顺序再跑）
// 数据：wordgo/tools/en_test_items.tsv，每行：词<Tab>短句<Tab>易猜(0/1)<Tab>干扰项（「|」分隔，带词性前缀）
//   - 易猜题（原 leak = 1）的短句重写过；其余题短句不变，只补干扰项
//   - 干扰项池：排名 12,000 以内每题 10 个，以后 6 个（创始人定）；出题时每次从池里随机抽 3 个（vocab-test-v21.js options()）
//   - 每题检查过：遮住单词、只看短句和选项盲猜，随机抽 3 次选项
// 写进 en-families.json：f[7] 短句、f[8] 句式、f[9] / f[10] 池的前 6 个（老格式两组，兼容）、f[11] 易猜、f[12] 池里剩下的
import { readFileSync, writeFileSync } from "node:fs";
import { overlaps } from "../core.js";
const root = new URL("../", import.meta.url);
const F = JSON.parse(readFileSync(new URL("data/en-families.json", root)));
if (!F.mislevel) { console.error("en-families.json 还没跑 apply-mislevel.mjs，请按顺序跑"); process.exit(1); }
if (F.items) { console.error("en-families.json 已经处理过（items 字段），请先重新生成"); process.exit(1); }
const noPos = x => String(x).replace(/^[a-z]+\.(\s*&\s*[a-z]+\.)?\s*/, "");
const frameOf = (s, w) => { // 短句里第一个目标词（含屈折形）换成 ____，a / an 合并成 a
  const st = /[ey]$/.test(w) && w.length > 3 ? w.slice(0, -1) : w;
  const re = new RegExp("(^|[^A-Za-z'-])(" + st.replace(/-/g, "\\-") + "[a-z]*)(?=$|[^A-Za-z'-])", "i");
  return re.test(s) ? s.replace(re, "$1____").replace(/\b(a|an) ____/i, "a ____") : "";
};
const T = new Map(readFileSync(new URL("tools/en_test_items.tsv", root), "utf8").split("\n").filter(l => l && !l.startsWith("#")).map(l => { const p = l.split("\t"); return [p[0], p]; }));
let n = 0; const miss = [], bad = [], offPool = [];
for (const f of F.fam) {
  const t = T.get(f[0]); if (!t) { miss.push(f[0]); continue; }
  const [, sent, leak, ds] = t; const d = ds.split("|"); const need0 = f[1] <= 12000 ? 10 : 6, need = process.env.FREQ && (d.length === 6 || d.length === 10) ? d.length : need0; if (need !== need0) offPool.push(f[0]); // 三种词频（FREQ）：干扰项池是按默认（美国）名次做的，换了词频跨过 12,000 名的词照用原来的池
  const right = noPos(f[6]); const ok = d.filter((x, i) => { const v = noPos(x); return v && v !== right && !overlaps(right, v) && !d.slice(0, i).some(y => noPos(y) === v || overlaps(noPos(y), v)); });
  if (ok.length !== d.length || d.length !== need) bad.push(`${f[0]}（${ok.length}/${d.length}/${need}）`);
  const fr = frameOf(sent, f[0]); if (!fr) { bad.push(f[0] + "（短句里没有目标词）"); continue; }
  f[7] = sent; f[8] = fr; f[9] = ok.slice(0, 3); f[10] = ok.slice(3, 6); f[11] = +leak ? 1 : 0; f[12] = ok.slice(6); n++;
}
if (bad.length) { console.error("有问题的题：" + bad.join("、")); process.exit(1); }
F.items = { by: "wordgo/tools/apply-test-items.mjs", n, miss: miss.length };
writeFileSync(new URL("data/en-families.json", root), JSON.stringify(F));
if (offPool.length) console.log(`按 ${process.env.FREQ} 词频跨过 12,000 名、干扰项池个数照旧的 ${offPool.length} 题：${offPool.slice(0, 20).join("、")}`);
console.log(`换了 ${n} 题；题库里没有重做数据的 ${miss.length} 题（保持原样）${miss.length ? "：" + miss.slice(0, 30).join("、") : ""}`);

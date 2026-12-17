// node wordgo/tests/removal-ranks.test.mjs
// 用固定测评结果检查筛除流程，不模拟答题，也不评价认识率准确度。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "../vocab-test-v21.js";

const data = name => JSON.parse(readFileSync(new URL("../data/" + name + ".json", import.meta.url)));
const F = data("en-families");
const { rows } = data("en-fam");
const { oos } = data("en-families-oos");
const bank = E.makeBank(F.fam.map(([w, r]) => ({ w, r })), F.levelN);
bank.itemOf = w => bank.by.get(F.rep[w] || w) || null;
const members = new Map(rows.filter(row => row[2]).map(([w, , m]) => [w, m.split(" ")]));
const lookup = E.removalLookup(bank, oos, members);
const segs = bank.segs.map(s => ({ a: s.a, b: s.b, N: s.ws.length, p: s.i === 5 ? 0.95 : 0.1 }));
const rec = { kind: "adv", segs, cv: [Math.log(7500), 2], log: [["intern", 1, 5]] };
const words = ["nostalgia", "lavender", "intern", "north", "unranked phrase"];

// 2026-12-17 创始人定所有词都出题，lavender 从题库范围外进了题库
assert.equal(lookup("lavender"), bank.itemOf("lavender"));
assert.equal(lookup("northward"), lookup("north"));
assert.equal(lookup("unranked phrase"), null);
assert.equal(lookup("nostalgia"), bank.itemOf("nostalgia"));
assert.equal(E.bookCover(words, bank.itemOf), 4); // 所有词都出题以后 lavender、north 也在题库里
assert.equal(E.bookUnits(words, bank.itemOf).has("lavender"), true);
// 第三类归错级别的词（apply-mislevel.mjs）在题库里挪了级，词频背单词的词表没跟着挪，这些词不比；
// 只在题库删掉的派生词、人名外语词（清单里第 1 / 0 类写「题」的）词频表还留着卡，也不比
const moved = new Set(readFileSync(new URL("../tools/en_mislevel.tsv", import.meta.url), "utf8").split("\n").map(l => l.split("\t")).filter(c => c[0] === "3" || ((c[0] === "1" || c[0] === "0") && c[2] === "题")).map(c => c[1]));
for (const [w, lv] of rows) if (!moved.has(w) && !moved.has(F.rep[w] || w)) assert.equal(Math.ceil(lookup(w).r / E.SEG), lv, w);
for (const [w, r] of oos) assert.equal(lookup(w).r, r, w);

for (const tier of Object.keys(E.TIERS)) {
  const picked = E.removable(rec, words, lookup, tier);
  assert.deepEqual(picked, ["nostalgia", "lavender"]);
  const preview = E.removeStats(rec, words, lookup, tier);
  assert.equal(preview.n, picked.length);
  assert.equal(preview.left, words.length - picked.length);
}
// 词库测试保留原来每 100 词的单位，题库外的词用所属词频段和原曲线。
const book = { ...rec, kind: "book", units: [{ p: 0.4 }], unitOfItem: { nostalgia: 0 } };
assert.deepEqual(E.removable(book, words, lookup, "保守"), ["lavender"]);
for (const o of [1, 2, 3]) {
  const neg = { ...rec, log: [["lavender", o, 5]] };
  assert.deepEqual(E.removable(neg, ["lavender"], lookup, "激进"), []);
}
const mid = { ...rec, segs: segs.map(s => ({ ...s, p: 0.8 })) };
assert.deepEqual(E.removable(mid, ["lavender"], lookup, "保守"), []);
assert.deepEqual(E.removable(mid, ["lavender"], lookup, "均衡"), ["lavender"]);
console.log("PASS 英语补充排名、三档预览与筛除、负面作答、原词库测试分组和出题范围");

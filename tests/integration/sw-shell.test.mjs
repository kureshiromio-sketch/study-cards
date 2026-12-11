// 各 App 的离线缓存清单（sw.js 的 SHELL）必须包含入口脚本直接或间接引用的全部 shared/ 模块，否则离线时打不开。
// 运行：node tests/integration/sw-shell.test.mjs
import { readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
const ROOT = new URL("../../", import.meta.url).pathname;
const APPS = [["", "app.js"], ["learn/", "learn.js"], ["reader/", "reader.js"], ["wordgo/", "wordgo.js"]];
const imports = file => [...readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+\.js)(?:\?[^"']*)?["']/g)].map(m => m[1]).filter(s => s.startsWith("."));
let fail = 0;
for (const [dir, entry] of APPS) {
  const seen = new Set(); const stack = [join(ROOT, dir, entry)];
  while (stack.length) { const f = stack.pop(); if (seen.has(f)) continue; seen.add(f); for (const s of imports(f)) stack.push(normalize(join(dirname(f), s))); }
  const shared = [...seen].filter(f => f.includes("/shared/")).map(f => relative(join(ROOT, dir), f));
  const shell = readFileSync(join(ROOT, dir, "sw.js"), "utf8");
  const missing = shared.filter(s => !shell.includes(`"${s}"`));
  console.log(`${missing.length ? "FAIL" : "PASS"}  ${dir || "root"} 离线缓存包含 ${shared.length} 个共用模块${missing.length ? "，缺少 " + missing.join(", ") : ""}`);
  if (missing.length) fail++;
}
process.exit(fail ? 1 : 0);

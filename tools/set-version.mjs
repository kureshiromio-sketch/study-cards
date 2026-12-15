// 改正式版本号（大版本更新时由架构统合运行）：知万物、书读、单词go 三个 App 统一为同一个 0.NN，并写进 version.json。
// 用法：node tools/set-version.mjs 0.01 [--root-cache 36]   在仓库根目录运行
//   --root-cache：刷题旧版的根 sw.js 缓存号（study-cards-v<数字>），只有改了刷题会用到的共用文件时才要加一
// 每个 App 的版本号写在：主 JS 的 VERSION、sw.js 的 CACHE、index.html 的 ?v=、App 目录里 JS 之间 import 的 ?v=（单词go 有）。
// 缓存名只按「是否相同」比较（不同就删旧建新），所以版本号从 1.06 改成 0.00 不会造成缓存倒退；数据库版本、迁移编号另外管理，和它无关。
// Demo 版的版本号不用这个工具，由 tools/demo/build-site.mjs 在发布时自动算。
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
const [v, ...rest] = process.argv.slice(2);
if (!/^0\.\d{2}$/.test(v || "")) { console.error("正式版本号格式应为 0.NN，例如 0.01"); process.exit(1); }
const rc = rest[0] === "--root-cache" ? rest[1] : null;
// 替换并核对次数（want 为 "+" 时至少一次，"*" 时可以没有）
const sub = (f, re, to, want) => {
  const s = readFileSync(f, "utf8"); let n = 0; const o = s.replace(re, () => (n++, to));
  if (want === "+" ? !n : want !== "*" && n !== want) { console.error(`${f}：应替换 ${want} 处，实际 ${n} 处`); process.exit(1); }
  writeFileSync(f, o);
};
const APPS = [["learn", "learn.js", "zhiwanwu"], ["reader", "reader.js", "shudu"], ["wordgo", "wordgo.js", "wordgo"]];
for (const [dir, js, cache] of APPS) {
  sub(`${dir}/${js}`, /^const VERSION = "[^"]+"/m, `const VERSION = "${v}"`, 1);
  sub(`${dir}/sw.js`, new RegExp(`const CACHE = "${cache}-[^"]+"`), `const CACHE = "${cache}-${v}"`, 1);
  sub(`${dir}/index.html`, /\?v=[0-9.]+[a-z]*"/g, `?v=${v}"`, "+");
  for (const f of readdirSync(dir).filter(f => f.endsWith(".js") && f !== "sw.js")) sub(`${dir}/${f}`, /\.js\?v=[0-9.]+[a-z]*"/g, `.js?v=${v}"`, "*");
}
if (rc) sub("sw.js", /const CACHE = "study-cards-v\d+"/, `const CACHE = "study-cards-v${rc}"`, 1);
writeFileSync("version.json", JSON.stringify({ release: v }) + "\n");
console.log(`正式版本号已改为 ${v}` + (rc ? `，刷题缓存 study-cards-v${rc}` : ""));

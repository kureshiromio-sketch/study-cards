// 检查 Markdown 文档里的相对链接是否指向存在的文件。在仓库根目录运行：node tools/check-doc-links.mjs
// 范围：根目录的 *.md、docs/、.github/ 下的 *.md。只查相对路径，不查网址和页内锚点。
// 有失效链接时退出码为 1。
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";

const root = process.cwd();
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".md")) out.push(p);
  }
  return out;
}
const files = [
  ...readdirSync(root).filter(n => n.endsWith(".md")).map(n => join(root, n)),
  ...["docs", ".github"].filter(d => existsSync(join(root, d))).flatMap(d => walk(join(root, d))),
];

let bad = 0, checked = 0;
for (const file of files) {
  // 去掉代码块和行内代码，里面的方括号不是链接
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = decodeURIComponent(target.split("#")[0]);
    if (!path) continue;
    checked++;
    if (!existsSync(resolve(dirname(file), path))) {
      bad++;
      console.log(`失效链接：${relative(root, file)} → ${target}`);
    }
  }
}
console.log(`检查了 ${files.length} 个文件、${checked} 个相对链接，失效 ${bad} 个`);
process.exit(bad ? 1 : 0);

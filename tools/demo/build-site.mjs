// 组装要发布到 GitHub Pages 的整个网站：正式版（main 分支，原样）+ Demo 版（demo 分支，放在 demo/ 下并做隔离改造）。
// 用法见文件末尾。demo 分支目录要有完整 git 历史（算版本号）。
// 由 .github/workflows/pages.yml 调用；本地测试见 tests/integration/demo.test.cjs。
// 改造内容（每一项都核对替换次数，对不上就报错退出，不发布半成品）：
//   - 三个 App 的 index.html 第一个脚本加载 demo-env.js（本地数据隔离），标题加「Demo」
//   - manifest：id 改成 /study-cards/demo/<App>/，名称加「 Demo」→ 和正式版是两个可以同时安装的应用
//   - service worker：缓存名全部加 "demo-" 前缀 → 和正式版的缓存互不删除
//   - config.js 换成 tools/demo/config.demo.js（测试用 Supabase 项目），不允许指向正式版的项目
//   - 图标加「DEMO」标记（tools/demo/badge.py）
//   - 版本号：0.NN 加字母，见 demoVersions()
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const APPS = [
  { dir: "wordgo", name: "单词go", js: "wordgo.js", cache: "wordgo" },
  { dir: "learn", name: "知万物", js: "learn.js", cache: "zhiwanwu" },
  { dir: "reader", name: "书读", js: "reader.js", cache: "shudu" },
];
// Demo 版要用到的根目录文件（App 之外）。改了这些，三个 App 的 Demo 版本号都会加一
const COMMON = ["shared", "vendor", "style.css", "config.js"];
const VERSION_PATHS = app => [app.dir, "shared", "vendor", "style.css", "config.js", "tools/demo"];
const SKIP_IN_DEMO = new Set(["tests", "tools"]);

const die = msg => { console.error("build-site: " + msg); process.exit(1); };
const read = p => readFileSync(p, "utf8");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// 替换并核对次数：want 为数字时必须正好这么多次，为 "+" 时至少一次
function sub(text, re, to, want, what) {
  let n = 0; const out = text.replace(re, (...m) => { n++; return typeof to === "function" ? to(...m) : to.replace(/\$(\d)/g, (_, i) => m[+i]); });
  if (want === "+" ? n < 1 : n !== want) die(`${what}：应替换 ${want} 处，实际 ${n} 处`);
  return out;
}

// 0 → ""，1 → a，26 → z，27 → aa，28 → ab …
export function letters(n) { let s = ""; while (n > 0) { n--; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); } return s; }

// Demo 版本号 = 正式版本号（demo 分支里 version.json 的 release）+ 字母。字母 = 正式版本号最近一次变化之后，
// demo 分支主线（第一父提交）上改到这个 App 的提交数。每次往 demo 合入一次算一次 Demo 更新；没改到这个 App 的合入不加。
// 正式版本号变化（大版本更新后 demo 合入了新的 main）时从 a 重新开始：合入 main 的那个提交本身，
// 如果这个 App 在 demo 里和新正式版不一样（有没上线的开发成果），算作 a。没有改动时不加字母（与正式版内容相同）。
export function demoVersions(repo) {
  const release = JSON.parse(read(join(repo, "version.json"))).release;
  if (!/^0\.\d{2}$/.test(release)) die(`version.json 的 release 格式应为 0.NN：${release}`);
  const anchor = git(repo, "log", "--first-parent", "-1", "--format=%H", "HEAD", "--", "version.json");
  if (!anchor) die("demo 分支的历史里找不到 version.json（要用完整历史检出）");
  const commits = git(repo, "rev-list", "--first-parent", "--reverse", `${anchor}..HEAD`).split("\n").filter(Boolean);
  const parents = c => git(repo, "rev-list", "--parents", "-n", "1", c).split(" ").slice(1);
  const changed = (a, b, app) => { try { execFileSync("git", ["diff", "--quiet", a, b, "--", ...VERSION_PATHS(app)], { cwd: repo }); return false; } catch (e) { if (e.status === 1) return true; throw e; } };
  const out = {};
  for (const app of APPS) {
    let n = 0;
    const ap = parents(anchor);
    if (ap.length > 1 && changed(ap[1], anchor, app)) n++;
    for (const c of commits) { const p = parents(c); if (p.length && changed(p[0], c, app)) n++; }
    out[app.dir] = release + letters(n);
  }
  return { release, versions: out };
}

function walk(dir, fn) { for (const f of readdirSync(dir)) { const p = join(dir, f); statSync(p).isDirectory() ? walk(p, fn) : fn(p); } }

export function buildDemo(mainDir, demoDir, outDemo) {
  const prodCfg = read(join(mainDir, "config.js"));
  const demoCfg = read(join(mainDir, "tools/demo/config.demo.js"));
  const prodUrl = (prodCfg.match(/SUPABASE_URL:\s*"([^"]*)"/) || [])[1];
  const demoUrl = (demoCfg.match(/SUPABASE_URL:\s*"([^"]*)"/) || [])[1];
  if (prodUrl === undefined || demoUrl === undefined) die("读不到 config.js 或 config.demo.js 里的 SUPABASE_URL");
  if (prodUrl && demoUrl && new URL(demoUrl).host === new URL(prodUrl).host) die("Demo 版不能使用正式版的 Supabase 项目");
  const { release, versions } = demoVersions(demoDir);
  const build = git(demoDir, "rev-parse", "--short=12", "HEAD"); // 构建号：每次 Demo 更新都不同，Demo 页面据此自动从头开始（#123）

  rmSync(outDemo, { recursive: true, force: true }); mkdirSync(outDemo, { recursive: true });
  for (const f of COMMON) if (existsSync(join(demoDir, f))) cpSync(join(demoDir, f), join(outDemo, f), { recursive: true });
  writeFileSync(join(outDemo, "config.js"), demoCfg);
  cpSync(join(mainDir, "tools/demo/demo-env.js"), join(outDemo, "demo-env.js"));
  const icons = [];
  for (const app of APPS) {
    const src = join(demoDir, app.dir), dst = join(outDemo, app.dir), v = versions[app.dir];
    cpSync(src, dst, { recursive: true, filter: p => !SKIP_IN_DEMO.has(relative(src, p).split(/[\\/]/)[0]) });
    // index.html
    const ip = join(dst, "index.html"); let h = read(ip);
    h = sub(h, /<meta charset="utf-8">/i, `<meta charset="utf-8">\n<script src="../demo-env.js" data-build="${build}"></script>`, 1, `${app.dir}/index.html 插入 demo-env.js`);
    h = sub(h, /<title>([^<]*)<\/title>/, "<title>$1 Demo</title>", 1, `${app.dir}/index.html 标题`);
    h = sub(h, /(name="apple-mobile-web-app-title" content=")([^"]*)"/, '$1$2 Demo"', 1, `${app.dir}/index.html 主屏幕名称`);
    h = sub(h, /\?v=[0-9.]+[a-z]*"/g, `?v=${v}"`, "+", `${app.dir}/index.html 版本参数`);
    writeFileSync(ip, h);
    // manifest（单词go 有两份：海鸥、小狗主题）
    for (const f of readdirSync(dst).filter(f => f.endsWith(".webmanifest"))) {
      const mp = join(dst, f); const m = JSON.parse(read(mp));
      if (typeof m.id !== "string" || !m.id.startsWith("/study-cards/")) die(`${app.dir}/${f} 的 id 应以 /study-cards/ 开头`);
      m.id = m.id.replace("/study-cards/", "/study-cards/demo/");
      m.name += " Demo"; m.short_name += " Demo";
      writeFileSync(mp, JSON.stringify(m, null, 2) + "\n");
    }
    // service worker：版本号、缓存名前缀
    const sp = join(dst, "sw.js"); let s = read(sp);
    s = sub(s, new RegExp(`const CACHE = "${app.cache}-[^"]+"`), `const CACHE = "${app.cache}-${v}"`, 1, `${app.dir}/sw.js 缓存版本`);
    s = sub(s, /"(study-cards|zhiwanwu|shudu|wordgo|vendor-kuromoji)-/g, '"demo-$1-', "+", `${app.dir}/sw.js 缓存名前缀`);
    if (/startsWith\("(study-cards|zhiwanwu|shudu|wordgo|vendor-kuromoji)-/.test(s)) die(`${app.dir}/sw.js 还有没加前缀的缓存清理`);
    writeFileSync(sp, s);
    // 主 JS 的 VERSION；App 目录里 JS 之间 import 的 ?v=（单词go 有）
    const jp = join(dst, app.js);
    writeFileSync(jp, sub(read(jp), /^const VERSION = "[^"]+"/m, `const VERSION = "${v}"`, 1, `${app.dir}/${app.js} VERSION`));
    for (const f of readdirSync(dst).filter(f => f.endsWith(".js") && f !== "sw.js")) writeFileSync(join(dst, f), read(join(dst, f)).replace(/\.js\?v=[0-9.]+[a-z]*"/g, `.js?v=${v}"`));
    walk(join(dst, "icons"), p => { if (/\.(png|svg)$/.test(p)) icons.push(p); });
  }
  if (icons.length) execFileSync(process.env.PYTHON || "python3", [join(mainDir, "tools/demo/badge.py"), ...icons], { stdio: "inherit" });
  const landing = read(join(mainDir, "tools/demo/landing.html"))
    .replace("{{LIST}}", APPS.map(a => `<li><a href="${a.dir}/">${a.name} Demo</a><span>${versions[a.dir]}</span></li>`).join("\n"))
    .replace("{{RELEASE}}", release).replace("{{BUILD}}", build);
  writeFileSync(join(outDemo, "index.html"), landing);
  writeFileSync(join(outDemo, "versions.json"), JSON.stringify({ release, ...versions, commit: git(demoDir, "rev-parse", "HEAD") }, null, 2) + "\n");
  return versions;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // 两步分开调用，Demo 那一步失败不影响正式版发布：
  //   正式版：--main <目录> --out <网站目录>        整个 main 分支原样复制（.git 除外），和以前「从 main 分支发布」相同
  //   Demo 版：--main <目录> --demo <目录> --out-demo <目录>   生成后由工作流移到 <网站目录>/demo
  const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const mainDir = arg("--main"), demoDir = arg("--demo"), out = arg("--out"), outDemo = arg("--out-demo");
  if (!mainDir || !(out || (demoDir && outDemo))) die("用法：--main <目录> --out <目录>，或 --main <目录> --demo <目录> --out-demo <目录>");
  if (out) {
    rmSync(out, { recursive: true, force: true });
    cpSync(mainDir, out, { recursive: true, filter: p => relative(mainDir, p).split(/[\\/]/)[0] !== ".git" });
    if (existsSync(join(out, "demo"))) die("main 分支里不能有 demo/ 目录（会和 Demo 版的位置冲突）");
    console.log("正式版已复制");
  }
  if (demoDir && outDemo) console.log("Demo 版本：" + JSON.stringify(buildDemo(mainDir, demoDir, outDemo)));
}

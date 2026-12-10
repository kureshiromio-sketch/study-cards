// 四个 App 的 PWA 清单：各自可安装、id 互不相同、任何一个 App 的范围都不覆盖另一个 App 的页面。
// id 按 W3C 清单规范计算：以 start_url 的「源」（协议+域名）为基准解析，所以 "./" 会变成网站根目录，
// 三个子 App 都写 "./" 时 id 全部相同，安卓 Chrome 会把知万物当成「已安装此应用」（2026-12-10 用户遇到）。
// 运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/manifest.test.cjs
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8765/';
const APPS = { 刷题: '', 知万物: 'learn/', 书读: 'reader/', 单词go: 'wordgo/' };
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext(); const out = {}; let fail = 0;
  for (const [name, path] of Object.entries(APPS)) {
    const p = await ctx.newPage(); await p.goto(BASE + path); await p.waitForLoadState('load');
    const cdp = await ctx.newCDPSession(p);
    const errs = (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.map(e => e.errorId);
    const href = await p.evaluate(() => document.querySelector('link[rel=manifest]').href);
    const m = await p.evaluate(u => fetch(u).then(r => r.json()), href);
    const start = new URL(m.start_url, href).href;
    const id = m.id !== undefined ? new URL(m.id, new URL(start).origin + '/').href.replace(/#.*/, '') : start; // 规范：以 start_url 的源为基准
    out[name] = { page: p.url(), id, scope: new URL(m.scope, href).href, start: new URL(m.start_url, href).href, errs };
    await p.close();
  }
  const log = (ok, msg) => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
  for (const [n, a] of Object.entries(out)) log(!a.errs.length && a.start.startsWith(a.scope), `${n} 可安装（${a.errs.join(',') || '无错误'}），id=${a.id}，scope=${a.scope}，start_url=${a.start}`);
  log(new Set(Object.values(out).map(a => a.id)).size === 4, '四个 App 的 id 互不相同');
  // 范围不能重叠：安卓 Chrome 按网址前缀找已安装的应用，刷题的范围如果是整个目录，就会把三个子目录的页面也算成「已安装」
  for (const [n, a] of Object.entries(out)) for (const [m, c] of Object.entries(out)) if (n !== m)
    log(!c.page.startsWith(a.scope) && !c.start.startsWith(a.scope), `${n} 的范围不覆盖 ${m} 的页面（${c.page}）`);
  // 刷题上线时没写 id（默认等于 start_url，即 /study-cards/）；现在 start_url 改了，必须显式写回同一个 id，已安装的刷题才会更新而不是变成另一个应用
  log(out['刷题'].id === new URL('/study-cards/', BASE).href, `刷题的 id 显式固定为 /study-cards/（${out['刷题'].id}），与上线时的默认 id 相同`);
  await b.close();
  console.log(`SUMMARY {"FAIL":${fail}}`); process.exit(fail ? 1 : 0);
})();

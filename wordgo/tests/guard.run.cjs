// 运行：在仓库根目录 python3 -m http.server 8765，然后 node wordgo/tests/guard.run.cjs（需要 Playwright）
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  p.on('pageerror', e => console.log('ERR', e.message));
  await p.goto('http://localhost:8765/wordgo/tests/guard.html');
  await p.waitForFunction(() => window.__results, null, { timeout: 30000 });
  const r = await p.evaluate(() => window.__results);
  for (const x of r) console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}  ${x.info || ''}`);
  console.log(`共 ${r.length} 项：PASS ${r.filter(x => x.ok).length} / FAIL ${r.filter(x => !x.ok).length}`);
  await b.close();
  process.exit(r.some(x => !x.ok) || !r.length ? 1 : 0); // 有失败时退出码非零（第四轮自审：原来总是 0，CI 拦不住）
})();

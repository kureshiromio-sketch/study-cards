// 运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/guard.test.cjs
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8765/';
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  await p.goto(BASE + 'tests/integration/guard.html');
  await p.waitForFunction(() => window.__results, null, { timeout: 60000 }).catch(() => {});
  const r = (await p.evaluate(() => window.__results)) || [];
  for (const x of r) console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}  ${x.info || ''}`);
  const s = { total: r.length, PASS: r.filter(x => x.ok).length, FAIL: r.filter(x => !x.ok).length };
  console.log('SUMMARY', JSON.stringify(s));
  if (process.env.OUT) require('fs').writeFileSync(process.env.OUT, JSON.stringify({ at: new Date().toISOString(), summary: s, results: r }, null, 1));
  await b.close(); process.exit(s.FAIL || !r.length ? 1 : 0);
})();

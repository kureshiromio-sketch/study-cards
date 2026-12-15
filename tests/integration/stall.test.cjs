// 启动卡住（同源别的页面一直占着数据库事务）：四个 App 在 stallMs 后显示占用提示；占用解除后自动继续、提示消失。
// 运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/stall.test.cjs
const { chromium } = require('playwright');
const fake = require('./fake-supabase.cjs');
const UID = '11111111-1111-4111-8111-111111111111';
const ROOT = 'http://localhost:8765/';
// 单词go 新用户第一次打开是新语言引导的欢迎页（#104）
const APPS = [['wordgo/', 'Hello, English'], ['learn/', '暂无学习项目'], ['reader/', '书架为空'], ['', '还没有项目']];
const ONLY = process.env.ONLY || ''; // ONLY=S4 只跑第 3 组
const results = []; const ok = (n, c, i = '') => { results.push({ n, c }); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}  ${i}`); };
async function setup(b) {
  const c = await b.newContext({ serviceWorkers: 'block' });
  const sb = fake.createState(); await fake.install(c, sb);
  const a = await c.newPage(); await a.goto(ROOT + 'wordgo/tests/blank.html');
  await a.evaluate(({ UID, s }) => new Promise(res => {
    localStorage.setItem('sb-cymouumznkfprjzrlhlp-auth-token', JSON.stringify(s));
    const r = indexedDB.open('study-cards', 2);
    r.onupgradeneeded = () => { r.result.createObjectStore('items', { keyPath: 'id' }); r.result.createObjectStore('meta'); };
    r.onsuccess = () => { const t = r.result.transaction('meta', 'readwrite'); t.objectStore('meta').put(UID, 'owner'); t.objectStore('meta').put(3, 'migrated'); t.oncomplete = () => { r.result.close(); res(); }; };
  }), { UID, s: sb.session('a@test') });
  return { c, a };
}
// 另一个页面一直占着 readwrite 事务（不断发新请求，事务永远不结束），模拟被冻结在后台的页面
const hold = a => a.evaluate(() => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const t = r.result.transaction(['items', 'meta'], 'readwrite'); const st = t.objectStore('meta'); const spin = () => { if (!window.__stop) st.get('owner').onsuccess = spin; }; spin(); }; });
const text = p => p.evaluate(() => document.body.innerText);
(async () => {
  const b = await chromium.launch();
  for (const [app, ready] of APPS) {
    const name = app || 'root';
    // 1) 没有占用：正常打开，不出现提示
    if (!ONLY) { const { c } = await setup(b); const p = await c.newPage(); await p.goto(ROOT + app);
      await p.waitForFunction(r => document.body.innerText.includes(r), ready, { timeout: 15000 }).catch(() => {});
      await p.waitForTimeout(9000);
      const t = await text(p);
      ok(`S1 ${name} 无占用：正常加载、无占用提示`, t.includes(ready) && !t.includes('正被其他页面占用'));
      await c.close(); }
    // 2) 有占用：8 秒后出现提示，页面停在加载；解除后自动继续，提示消失
    if (!ONLY) { const { c, a } = await setup(b); await hold(a); const p = await c.newPage(); await p.goto(ROOT + app);
      await p.waitForTimeout(10000);
      const t1 = await text(p);
      ok(`S2 ${name} 占用中：显示占用提示、不显示数据`, t1.includes('正被其他页面占用') && !t1.includes(ready));
      await a.close(); // 占用页面关掉 = 事务结束
      const done = await p.waitForFunction(r => document.body.innerText.includes(r), ready, { timeout: 15000 }).then(() => true, () => false);
      const t2 = await text(p);
      ok(`S3 ${name} 解除后：自动继续加载、提示消失`, done && !t2.includes('正被其他页面占用'));
      await c.close(); }
    // 3) 没有占用，只是库文件加载慢（R26-1）：不能说「被其他页面占用」；加载完成后正常显示
    if (!ONLY || ONLY === 'S4') { const { c } = await setup(b);
      await c.route('**/vendor/supabase.js', async r => { await new Promise(res => setTimeout(res, 12000)); await r.fallback(); });
      const p = await c.newPage(); await p.goto(ROOT + app);
      await p.waitForTimeout(10500);
      const t1 = await text(p);
      const done = await p.waitForFunction(r => document.body.innerText.includes(r), ready, { timeout: 15000 }).then(() => true, () => false);
      const t2 = await text(p);
      ok(`S4 ${name} 库文件 12 秒才加载完、没有别的页面：第 10 秒没有占用提示，加载完成后正常显示`, !t1.includes('正被其他页面占用') && done && !t2.includes('正被其他页面占用'), JSON.stringify({ notice10s: t1.includes('正被其他页面占用'), done }));
      await c.close(); }
  }
  await b.close();
  const fail = results.filter(r => !r.c).length;
  console.log(`\n${results.length - fail}/${results.length} passed`);
  process.exit(fail ? 1 : 0);
})();

// Demo 版和正式版的隔离（tools/demo/build-site.mjs、tools/demo/demo-env.js、.github/workflows/pages.yml 的组装方式）。
// 自带服务器（8771 端口），按 GitHub Pages 的路径 /study-cards/ 和 /study-cards/demo/ 组装网站；Demo 来源用本仓库的临时克隆（要加提交测版本号）。
// 运行：仓库根目录 node tests/integration/demo.test.cjs
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync('/tmp/demo-test-');
const SITE = path.join(TMP, 'www'), WEB = path.join(SITE, 'study-cards'), SRC = path.join(TMP, 'src');
const PORT = 8771, BASE = `http://localhost:${PORT}/study-cards/`;
const APPS = [['wordgo', 'wordgo'], ['learn', 'zhiwanwu'], ['reader', 'shudu']];
const REL = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).release; // 正式版现在的版本号（正式版缓存名用它，不写死）
let fail = 0; const log = (ok, msg) => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sh = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const build = (...args) => sh(ROOT, 'node', 'tools/demo/build-site.mjs', '--main', ROOT, ...args);
const buildDemo = () => { build('--demo', SRC, '--out-demo', path.join(TMP, 'demo-out')); fs.rmSync(path.join(WEB, 'demo'), { recursive: true, force: true }); fs.renameSync(path.join(TMP, 'demo-out'), path.join(WEB, 'demo')); return JSON.parse(fs.readFileSync(path.join(WEB, 'demo/versions.json'), 'utf8')); };
const git = (...a) => sh(SRC, 'git', ...a);
const commit = (file, text, msg) => { fs.appendFileSync(path.join(SRC, file), text); git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); };

(async () => {
  // ---------- 1. 版本号规则（git 历史上算，不用浏览器）----------
  sh(TMP, 'git', 'clone', '-q', ROOT, SRC);
  git('checkout', '-q', '-b', 'demo', sh(ROOT, 'git', 'rev-parse', 'HEAD'));
  // 起点：最近一次改 version.json 的提交（相当于刚发布完正式版），和仓库当前历史无关
  fs.writeFileSync(path.join(SRC, 'version.json'), '{ "release": "0.00" }\n'); git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '起点');
  const base = git('rev-parse', 'HEAD');
  const vers = () => { const o = JSON.parse(sh(ROOT, 'node', '-e', `import("${ROOT}/tools/demo/build-site.mjs").then(m => console.log(JSON.stringify(m.demoVersions(${JSON.stringify(SRC)}).versions)))`)); return o; };
  const v0 = vers(); log(v0.wordgo === '0.00' && v0.learn === '0.00' && v0.reader === '0.00', `没有 Demo 更新时与正式版同号：${JSON.stringify(v0)}`);
  commit('wordgo/wordgo.css', '\n/* t1 */\n', 'demo 更新 1：单词go');
  const v1 = vers(); log(v1.wordgo === '0.00a' && v1.learn === '0.00' && v1.reader === '0.00', `单词go 更新一次：只有单词go 变 0.00a（${JSON.stringify(v1)}）`);
  commit('shared/press.css', '\n/* t2 */\n', 'demo 更新 2：共用');
  const v2 = vers(); log(v2.wordgo === '0.00b' && v2.learn === '0.00a' && v2.reader === '0.00a', `改共用文件：三个 App 各加一（${JSON.stringify(v2)}）`);
  // 大版本更新：main 上 0.01（从当时的 main 开一条线），demo 合入新的 main
  git('checkout', '-q', '-b', 'rel', base); fs.writeFileSync(path.join(SRC, 'version.json'), '{ "release": "0.01" }\n'); fs.appendFileSync(path.join(SRC, 'learn/learn.css'), '\n/* released */\n');
  git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '0.01');
  git('checkout', '-q', 'demo'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'rel');
  const v3 = vers(); log(v3.wordgo === '0.01a' && v3.learn === '0.01a' && v3.reader === '0.01a', `大版本更新后：以 0.01 为基准、从 a 重新开始，还没上线的成果保留（${JSON.stringify(v3)}）`);
  commit('reader/reader.css', '\n/* t3 */\n', 'demo 更新 3：书读');
  const v4 = vers(); log(v4.reader === '0.01b' && v4.wordgo === '0.01a' && v4.learn === '0.01a', `下一次只改书读：只有书读加一（${JSON.stringify(v4)}）`);
  const L = (await import(path.join(ROOT, 'tools/demo/build-site.mjs'))).letters;
  log([1, 26, 27, 28, 52, 53].map(L).join(',') === 'a,z,aa,ab,az,ba', '字母序列 a…z、aa、ab…');

  // ---------- 2. 构建检查 ----------
  // Demo 配置不能指向正式版的 Supabase 项目
  const bad = path.join(TMP, 'badmain'); fs.mkdirSync(path.join(bad, 'tools/demo'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'config.js'), path.join(bad, 'config.js'));
  fs.copyFileSync(path.join(ROOT, 'config.js'), path.join(bad, 'tools/demo/config.demo.js'));
  let refused = false; try { sh(ROOT, 'node', 'tools/demo/build-site.mjs', '--main', bad, '--demo', SRC, '--out-demo', path.join(TMP, 'x')); } catch (e) { refused = /正式版的 Supabase/.test(e.stderr); }
  log(refused, 'Demo 配置填了正式版的 Supabase 项目时构建失败');
  // 回到只有一次单词go 更新的状态组装网站（后面测「Demo 更新」）
  git('checkout', '-q', '-B', 'demo', base); commit('wordgo/wordgo.css', '\n/* t1 */\n', 'demo 更新 1：单词go');
  build('--out', WEB);
  const vv = buildDemo();
  log(!fs.existsSync(path.join(WEB, 'demo/tests')) && fs.existsSync(path.join(WEB, 'demo/vendor/kuromoji')), 'Demo 版带上共用文件和分词库，不带测试目录');
  const prodSame = sh(ROOT, 'git', 'ls-files', '-z').split('\0').filter(f => f && !f.startsWith('.git')).every(f => fs.existsSync(path.join(WEB, f)) && fs.readFileSync(path.join(WEB, f)).equals(fs.readFileSync(path.join(ROOT, f))));
  log(prodSame, '正式版和仓库文件逐个相同（和以前从 main 分支发布的内容一样）');

  // ---------- 3. 浏览器：同时安装、独立运行、数据隔离 ----------
  const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: SITE, stdio: 'ignore' }); await new Promise(r => setTimeout(r, 800));
  const b = await chromium.launch(); const ctx = await b.newContext();
  await ctx.route(u => !u.href.startsWith(`http://localhost:${PORT}/`), r => r.abort()); // 不连外网（正式版会去连真实 Supabase）
  const errs = {};
  const open = async (url, key) => {
    const p = await ctx.newPage(); errs[key] = [];
    p.on('pageerror', e => errs[key].push(String(e)));
    await p.goto(url); await p.waitForLoadState('load');
    await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForTimeout(300); return p;
  };
  const manifest = async p => {
    const cdp = await ctx.newCDPSession(p);
    const ie = (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.map(e => e.errorId);
    const href = await p.evaluate(() => document.querySelector('link[rel=manifest]').href);
    const m = await p.evaluate(u => fetch(u).then(r => r.json()), href);
    return { ie, id: new URL(m.id, 'http://localhost:' + PORT + '/').href, scope: new URL(m.scope, href).href, name: m.name };
  };
  const prod = {}, demo = {};
  for (const [dir] of APPS) prod[dir] = await open(BASE + dir + '/', 'prod-' + dir);
  // 正式版先写数据：localStorage、IndexedDB 里的一条记录
  const P = prod.wordgo;
  await P.evaluate(() => { localStorage.setItem('probe', 'prod'); localStorage.setItem('wg_settings', JSON.stringify({ theme: 'dark', probe: 1 })); });
  await P.evaluate(() => new Promise((res, rej) => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const t = r.result.transaction('items', 'readwrite'); t.objectStore('items').put({ id: 'probe-prod', kind: 'probe' }); t.oncomplete = () => { r.result.close(); res(); }; t.onerror = rej; }; r.onerror = rej; }));
  const prodKeys = await P.evaluate(() => Object.keys(localStorage).sort());
  for (const [dir] of APPS) demo[dir] = await open(BASE + 'demo/' + dir + '/', 'demo-' + dir);
  const D = demo.wordgo;
  for (const [dir] of APPS) {
    const a = await manifest(prod[dir]), d = await manifest(demo[dir]);
    log(!a.ie.length && !d.ie.length, `${dir}：正式版、Demo 版都可安装（${a.ie.join(',') || '无错误'} / ${d.ie.join(',') || '无错误'}）`);
    log(a.id !== d.id && d.id.endsWith('/study-cards/demo/' + dir + '/') && / Demo$/.test(d.name), `${dir}：安装 id 不同（${a.id} / ${d.id}），Demo 名称「${d.name}」`);
    log(!d.scope.startsWith(a.scope) && !a.scope.startsWith(d.scope), `${dir}：两者的范围互不覆盖（${a.scope} / ${d.scope}）`);
    const sw = await demo[dir].evaluate(() => navigator.serviceWorker.controller?.scriptURL || (navigator.serviceWorker.getRegistration().then(r => r?.active?.scriptURL)));
    log(String(sw).includes('/study-cards/demo/' + dir + '/sw.js'), `${dir}：Demo 版由自己的 service worker 管（${sw}）`);
    const icons = ['icons/icon-192.png'].map(f => [path.join(WEB, dir, f), path.join(WEB, 'demo', dir, f)]).filter(([x]) => fs.existsSync(x));
    log(icons.every(([x, y]) => !fs.readFileSync(x).equals(fs.readFileSync(y))), `${dir}：Demo 图标和正式版不同（带 DEMO 标记）`);
    log(!errs['demo-' + dir].length, `${dir}：Demo 版启动没有脚本错误${errs['demo-' + dir].length ? '：' + errs['demo-' + dir][0] : ''}`);
  }
  { const du = await D.evaluate(() => window.APP_CONFIG.SUPABASE_URL), pu = await P.evaluate(() => window.APP_CONFIG.SUPABASE_URL);
    log(/supabase\.co/.test(pu) && du !== pu && !du.includes(new URL(pu).hostname), `Demo 版的云端配置不是正式版的项目（${du || '空'}）`); }
  // localStorage
  log(await D.evaluate(() => localStorage.getItem('probe') === null && localStorage.probe === undefined && !('probe' in localStorage)), 'Demo 版读不到正式版的 localStorage');
  const dk = (await D.evaluate(() => Object.keys(localStorage))).sort();
  const raw = (await P.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('demo:') && k !== 'demo:__build').map(k => k.slice(5)))).sort();
  log(JSON.stringify(dk) === JSON.stringify(raw) && !dk.includes('probe'), `Demo 版列出的只有它自己写的键（${dk.join(',') || '空'}）`);
  log(await D.evaluate(() => JSON.parse(localStorage.getItem('wg_settings') || '{}').probe === undefined), 'Demo 版的单词go 设置不是正式版的那份');
  await D.evaluate(() => { localStorage.setItem('probe', 'demo'); localStorage.other = 'x'; localStorage.removeItem('wg_settings'); localStorage.clear(); localStorage.setItem('probe', 'demo2'); });
  log(await P.evaluate(() => localStorage.getItem('probe') === 'prod' && JSON.parse(localStorage.getItem('wg_settings')).probe === 1), 'Demo 版写入、删除、清空都不影响正式版的 localStorage');
  log(await P.evaluate(() => localStorage.getItem('demo:probe') === 'demo2'), 'Demo 版的数据单独放在 demo: 前缀下');
  log(JSON.stringify(await P.evaluate(() => Object.keys(localStorage).filter(k => !k.startsWith('demo:')).sort())) === JSON.stringify(prodKeys), '正式版原有的键一个不少、一个不多');
  log(await D.evaluate(() => sessionStorage.setItem('s', '1') || sessionStorage.getItem('s') === '1'), 'Demo 版 sessionStorage 可用（同样加前缀）');
  // IndexedDB
  const names = await P.evaluate(() => indexedDB.databases().then(a => a.map(d => d.name).sort()));
  log(names.includes('study-cards') && names.includes('demo-study-cards'), `正式版、Demo 版各用一个数据库（${names.join(', ')}）`);
  log(await D.evaluate(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('items')) { db.close(); return res(true); } const q = db.transaction('items').objectStore('items').get('probe-prod'); q.onsuccess = () => { db.close(); res(q.result === undefined); }; }; r.onerror = () => res(true); })), 'Demo 版打开「study-cards」拿到的是自己的库，看不到正式版的记录');
  log(await P.evaluate(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').get('probe-prod'); q.onsuccess = () => { r.result.close(); res(q.result?.kind === 'probe'); }; }; })), '正式版数据库里的记录还在');
  // BroadcastChannel、Web Locks
  const heard = P.evaluate(() => new Promise(res => { const ch = new BroadcastChannel('study-cards-db'); let got = false; ch.onmessage = () => (got = true); setTimeout(() => { ch.close(); res(got); }, 700); }));
  await D.evaluate(() => { const ch = new BroadcastChannel('study-cards-db'); ch.postMessage({ x: 1 }); ch.close(); });
  log(!(await heard), 'Demo 版发的数据库通知，正式版收不到');
  const lockHeld = D.evaluate(() => navigator.locks.request('study-cards-sync', () => new Promise(r => setTimeout(r, 1500))));
  await D.waitForTimeout(200);
  log(await P.evaluate(() => navigator.locks.request('study-cards-sync', { ifAvailable: true }, l => !!l)), 'Demo 版拿着同步锁时，正式版照样能拿到自己的同步锁');
  await lockHeld;
  // 缓存
  const keys = await P.evaluate(() => caches.keys());
  for (const [dir, c] of APPS) log(keys.includes(`${c}-0.00`) && keys.includes(`demo-${c}-${vv[dir]}`), `${dir}：正式版缓存 ${c}-0.00、Demo 版缓存 demo-${c}-${vv[dir]} 同时存在`);
  log(keys.filter(k => k.startsWith('demo-')).every(k => /^demo-(zhiwanwu|shudu|wordgo|vendor-kuromoji)-/.test(k)), `Demo 版的缓存名都带 demo- 前缀（${keys.join(', ')}）`);

  // ---------- 4. Demo 更新：不用正式发布，不覆盖正式版 ----------
  commit('wordgo/wordgo.css', '\n/* t2 */\n', 'demo 更新 2：单词go');
  const vn = buildDemo();
  log(vn.wordgo === '0.00b' && vn.learn === vv.learn, `再合入一次单词go 更新：Demo 版本 ${vv.wordgo} → ${vn.wordgo}，其他 App 不变`);
  await D.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
  let k2 = []; for (let i = 0; i < 40; i++) { k2 = await P.evaluate(() => caches.keys()); if (k2.includes('demo-wordgo-0.00b') && !k2.includes('demo-wordgo-0.00a')) break; await P.waitForTimeout(250); }
  log(k2.includes('demo-wordgo-0.00b') && !k2.includes('demo-wordgo-0.00a'), 'Demo 版更新后换成新缓存，旧的 Demo 缓存删掉');
  log(k2.includes('wordgo-0.00') && k2.includes('zhiwanwu-0.00') && k2.includes('shudu-0.00'), '正式版三个 App 的缓存都还在（Demo 更新不覆盖正式版）');
  const prodCss = await P.evaluate(() => fetch('wordgo.css').then(r => r.text()));
  log(!prodCss.includes('/* t2 */') && !prodCss.includes('/* t1 */'), '正式版的文件没有变');
  // 正式版的缓存清理不会删 Demo 的缓存：再让正式版 sw 升级一次
  fs.appendFileSync(path.join(WEB, 'wordgo/sw.js'), '\n// bump\n');
  fs.writeFileSync(path.join(WEB, 'wordgo/sw.js'), fs.readFileSync(path.join(WEB, 'wordgo/sw.js'), 'utf8').replace('"wordgo-0.00"', '"wordgo-0.00-test"'));
  await P.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
  let k3 = []; for (let i = 0; i < 40; i++) { k3 = await P.evaluate(() => caches.keys()); if (k3.includes('wordgo-0.00-test')) break; await P.waitForTimeout(250); }
  await P.waitForTimeout(500); k3 = await P.evaluate(() => caches.keys());
  log(k3.includes('wordgo-0.00-test') && k3.includes('demo-wordgo-0.00b') && k3.includes('demo-wordgo-data-v1') === k2.includes('demo-wordgo-data-v1'), '正式版升级清理旧缓存时，Demo 版的缓存不受影响');
  log(await P.evaluate(() => localStorage.getItem('probe') === 'prod'), '全部操作之后，正式版的数据还在');


  // ---------- 5. 从头开始（模拟刚安装，#123）----------
  const rawDemo = () => P.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('demo:')).sort());
  const prodSW = async () => (await P.evaluate(() => navigator.serviceWorker.getRegistrations().then(a => a.map(r => r.scope)))).filter(s => !s.includes('/demo/')).sort();
  const sw0 = await prodSW();
  { const m = await P.evaluate(() => localStorage.getItem('demo:__build')), bd = await D.evaluate(() => window.__DEMO_ENV__.build);
    log(m === bd && /^[0-9a-f]{12}$/.test(bd), `第一次打开 Demo（刚安装）：只记下构建号，不重新载入（${m} / ${bd}）`); }
  await D.evaluate(() => { localStorage.setItem('probe', 'before-reset'); localStorage.setItem('sb-x-auth-token', '{"fake":1}'); });
  await D.evaluate(() => new Promise(res => { const r = indexedDB.open('reset-probe', 1); r.onupgradeneeded = () => r.result.createObjectStore('s'); r.onsuccess = () => { r.result.close(); res(); }; }));
  await D.evaluate(() => caches.open('demo-probe-cache').then(c => c.put('/x', new Response('1'))));
  await P.evaluate(() => caches.open('probe-prod-cache').then(c => c.put('/x', new Response('1'))));
  // 等页面重新载入完（section 4 已经换了构建，重新载入时还会再自动从头开始一次）
  const settle = async pg => { for (let i = 0; i < 40; i++) { const ok = await pg.evaluate(() => document.readyState === 'complete' && !!window.__DEMO_ENV__ && localStorage.getItem('__build') === window.__DEMO_ENV__.build && !/正在从头开始/.test(document.body?.textContent || '')).catch(() => false); if (ok) return true; await pg.waitForTimeout(250); } return false; };
  await Promise.all([D.waitForEvent('load'), D.evaluate(() => { window.__DEMO_ENV__.reset(); })]); await settle(D);
  const afterKeys = await rawDemo(), names2 = await P.evaluate(() => indexedDB.databases().then(a => a.map(d => d.name)));
  const ck = await P.evaluate(() => caches.keys());
  log(!afterKeys.includes('demo:probe') && !afterKeys.includes('demo:sb-x-auth-token'), `手动从头开始：Demo 的本地数据和登录凭证清掉（剩下 ${afterKeys.join(',')}）`);
  log(!names2.includes('demo-reset-probe') && names2.includes('study-cards'), `手动从头开始：Demo 的数据库删掉，正式版的还在（${names2.join(', ')}）`);
  log(!ck.includes('demo-probe-cache') && ck.includes('probe-prod-cache') && ck.includes(`zhiwanwu-${REL}`), `手动从头开始：Demo 的缓存删掉，正式版的缓存不动（${ck.join(', ')}）`);
  log(JSON.stringify(await prodSW()) === JSON.stringify(sw0), '手动从头开始：正式版的 service worker 一个不少');
  log(await P.evaluate(() => localStorage.getItem('probe') === 'prod' && JSON.parse(localStorage.getItem('wg_settings')).probe === 1), '手动从头开始：正式版的 localStorage 不受影响');
  log(await P.evaluate(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').get('probe-prod'); q.onsuccess = () => { r.result.close(); res(q.result?.kind === 'probe'); }; }; })), '手动从头开始：正式版数据库里的记录还在');
  log(!(await D.evaluate(() => location.hash)) && !errs['demo-wordgo'].filter(e => !/demo-reset/.test(e)).length, '手动从头开始后回到 App 首页，没有脚本错误');
  { const L2 = await ctx.newPage(); await L2.goto(BASE + 'demo/'); log(await L2.evaluate(() => !!document.querySelector('#reset') && /从头开始/.test(document.querySelector('#reset').textContent) && !!window.__DEMO_ENV__?.reset), 'Demo 总入口有「从头开始（模拟刚安装）」'); await L2.close(); }
  // 新的 Demo 版：第一次打开时自动从头开始
  await D.evaluate(() => localStorage.setItem('probe', 'before-update'));
  const b0 = await D.evaluate(() => window.__DEMO_ENV__.build);
  commit('wordgo/wordgo.css', '\n/* t3 */\n', 'demo 更新 3：单词go'); buildDemo();
  let b1 = b0;
  for (let i = 0; i < 6 && b1 === b0; i++) { await D.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r?.update())).catch(() => {}); await D.waitForTimeout(500); await D.goto(BASE + 'demo/wordgo/').catch(() => {}); await D.waitForLoadState('load'); await D.waitForTimeout(800); b1 = await D.evaluate(() => window.__DEMO_ENV__?.build).catch(() => b0); }
  log(b1 !== b0 && await P.evaluate(() => localStorage.getItem('demo:probe')) === null && await P.evaluate(() => localStorage.getItem('demo:__build')) === b1, `Demo 更新后第一次打开：自动从头开始（构建号 ${b0} → ${b1}）`);
  log(await P.evaluate(() => localStorage.getItem('probe') === 'prod'), '自动从头开始：正式版的数据还在');
  await D.goto(BASE + 'demo/wordgo/'); await D.waitForLoadState('load'); await D.evaluate(() => localStorage.setItem('probe', 'keep')); await D.reload(); await D.waitForTimeout(500);
  log(await P.evaluate(() => localStorage.getItem('demo:probe')) === 'keep', '同一个 Demo 版再打开不会再清');

  await b.close(); srv.kill(); fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`SUMMARY {"FAIL":${fail}}`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); console.log('SUMMARY {"FAIL":1}'); process.exit(1); });

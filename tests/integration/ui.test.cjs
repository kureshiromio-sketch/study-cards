// 运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/ui.test.cjs
// 共用界面组件（#43、#108、T-37、T-35）：shared/ui.js、shared/layer.js、shared/ui.css，在演示页 tests/integration/ui.html 上测
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8765/';
let pass = 0, fail = 0;
const ok = (id, c, info = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${id}  ${info}`); c ? pass++ : fail++; };
(async () => {
  const b = await chromium.launch();
  const open = async (opts = {}) => {
    const c = await b.newContext({ viewport: { width: opts.w || 390, height: 844 }, hasTouch: true, reducedMotion: opts.reduced ? 'reduce' : 'no-preference' });
    const p = await c.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + 'tests/integration/ui.html' + (opts.hash || '')); await p.waitForFunction(() => window.__ready);
    const cdp = await c.newCDPSession(p);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const log = () => p.evaluate(() => window.__log.splice(0));
    return { c, p, errs, touch, log };
  };
  const T = await open(); const { p, log } = T;
  const layers = () => p.evaluate(() => document.querySelectorAll('.ui-mask').length);

  // U01 ☰ 菜单：从 ☰ 展开（缩放 + 淡入，200ms 回弹曲线），贴在 ☰ 下方、右边对齐，原点在 ☰；aria-expanded
  { await p.click('#ui-menu-btn'); await p.waitForTimeout(30);
    const r = await p.evaluate(() => { const m = document.querySelector('.ui-menu'), cs = getComputedStyle(m), b = document.querySelector('#ui-menu-btn').getBoundingClientRect(), mr = m.getBoundingClientRect();
      return { an: cs.animationName, du: cs.animationDuration, tf: cs.animationTimingFunction, top: mr.top - b.bottom, right: Math.round(innerWidth - mr.right - (innerWidth - b.right)), origin: m.style.transformOrigin, exp: document.querySelector('#ui-menu-btn').getAttribute('aria-expanded'), mask: getComputedStyle(document.querySelector('.ui-mask')).animationName }; });
    ok('U01 ☰ 菜单从 ☰ 展开：缩放淡入 200ms 回弹，遮罩同时淡入', r.an === 'ui-menu-in' && r.du === '0.2s' && /cubic-bezier\(0\.3, 0\.7, 0\.4, 1\.5\)/.test(r.tf) && r.mask === 'ui-fade-in', JSON.stringify(r));
    ok('U01 菜单贴在 ☰ 下方、右边对齐，变换原点在 ☰，aria-expanded=true', r.top > 0 && r.top < 12 && Math.abs(r.right) <= 2 && / -\d+px$/.test(r.origin) && r.exp === 'true', JSON.stringify(r)); }

  await p.waitForTimeout(250);
  // U02 再点 ☰ 收起（反向动画），收起后元素移除；aria-expanded=false；浏览记录回到原来那条
  { const before = await p.evaluate(() => history.length);
    await p.click('#ui-menu-btn', { force: true }); await p.waitForTimeout(40);
    const an = await p.evaluate(() => getComputedStyle(document.querySelector('.ui-menu')).animationName);
    await p.waitForTimeout(250);
    const r = await p.evaluate(() => ({ n: document.querySelectorAll('.ui-mask').length, exp: document.querySelector('#ui-menu-btn').getAttribute('aria-expanded'), d: history.state?.uiLayer || 0, hash: location.hash }));
    const l = await log();
    ok('U02 再点 ☰ 收起：反向收回，移除，记录退回原来那条', an === 'ui-menu-out' && r.n === 0 && r.exp === 'false' && r.d === 0 && l.includes('menu:ui'), `${an} ${JSON.stringify(r)} ${l} len=${before}`); }

  // U03 系统返回（侧滑返回）只关菜单，留在原页面
  { await p.click('#ui-menu-btn'); await p.waitForTimeout(250);
    await p.goBack({ waitUntil: 'commit' }).catch(() => {}); await p.waitForTimeout(300);
    const r = await p.evaluate(() => ({ n: document.querySelectorAll('.ui-mask').length, hash: location.hash || '#/', home: !!document.querySelector('#card1') }));
    const l = await log();
    ok('U03 系统返回只关菜单，留在原页面', r.n === 0 && r.home && l.includes('menu:back'), JSON.stringify(r) + ' ' + l); }

  // U04 点遮罩、按 Esc 关闭
  { await p.click('#ui-menu-btn'); await p.waitForTimeout(250); await p.mouse.click(20, 700); await p.waitForTimeout(250);
    const a = await layers();
    await p.click('#ui-menu-btn'); await p.waitForTimeout(250); await p.keyboard.press('Escape'); await p.waitForTimeout(250);
    const b2 = await layers(); const l = await log();
    ok('U04 点遮罩、按 Esc 都能关菜单', a === 0 && b2 === 0 && l.join() === 'menu:ui,menu:esc', l.join()); }

  // U05 菜单里点链接跳页：菜单关掉，不回退；之后按返回回到原页面（只按一次）
  { await p.click('#ui-menu-btn'); await p.waitForTimeout(250); await p.click('#m-go'); await p.waitForTimeout(400);
    const r1 = await p.evaluate(() => ({ hash: location.hash, n: document.querySelectorAll('.ui-mask').length }));
    await p.goBack(); await p.waitForTimeout(300);
    const r2 = await p.evaluate(() => location.hash || '#/'); const l = await log();
    ok('U05 菜单里跳页：菜单关掉、停在新页面；按一次返回回到原页面', r1.hash === '#/settings/display' && r1.n === 0 && r2 === '#/' && l.includes('menu:nav'), `${JSON.stringify(r1)} ${r2} ${l}`); }

  // U06 close() 之后马上改 location.hash：停在新页面，不会被回退撤销
  { await p.click('#ui-menu-btn'); await p.waitForTimeout(250);
    await p.evaluate(() => { const m = document.querySelector('.ui-menu'); window.U.openMenu(); location.hash = '#/a'; });
    await p.waitForTimeout(400); const h = await p.evaluate(() => location.hash);
    await p.goBack(); await p.waitForTimeout(300); const h2 = await p.evaluate(() => location.hash || '#/'); await log();
    ok('U06 关菜单后马上跳页：停在新页面；返回一次回到原页面', h === '#/a' && h2 === '#/', `${h} ${h2}`); }

  // U07 底部弹层：遮罩 200ms 淡入，弹层 320ms 滑入（回弹曲线）；关闭 200ms 滑出
  { await p.click('#open-sheet'); await p.waitForTimeout(30);
    const r = await p.evaluate(() => { const s = getComputedStyle(document.querySelector('.ui-sheet')), m = getComputedStyle(document.querySelector('.ui-mask')); return { an: s.animationName, du: s.animationDuration, tf: s.animationTimingFunction, man: m.animationName, mdu: m.animationDuration }; });
    ok('U07 底部弹层：遮罩 200ms 淡入，弹层 320ms 回弹滑入', r.an === 'ui-sheet-in' && r.du === '0.32s' && /cubic-bezier\(0\.2, 0\.9, 0\.3, 1\.12\)/.test(r.tf) && r.man === 'ui-fade-in' && r.mdu === '0.2s', JSON.stringify(r));
    await p.waitForTimeout(350);
    const bottom = await p.evaluate(() => Math.round(document.querySelector('.ui-sheet').getBoundingClientRect().bottom));
    await p.evaluate(() => { window.__sheet.close(); }); await p.waitForTimeout(40);
    const out = await p.evaluate(() => getComputedStyle(document.querySelector('.ui-sheet')).animationName);
    await p.waitForTimeout(250); const n = await layers(); await log();
    ok('U07 弹层贴底；关闭时 200ms 滑出后移除', bottom === 844 && out === 'ui-sheet-out' && n === 0, `${bottom} ${out} ${n}`); }

  // U08 下滑关闭：拖不够 80px 弹回，拖过就关
  { await p.click('#open-sheet'); await p.waitForTimeout(400);
    const bar = await p.locator('.ui-sheet-bar').boundingBox(); const x = bar.x + 20, y = bar.y + 2;
    await T.touch('touchStart', x, y); for (let d = 10; d <= 50; d += 10) await T.touch('touchMove', x, y + d); await T.touch('touchEnd'); await p.waitForTimeout(300);
    const still = await layers();
    await T.touch('touchStart', x, y); for (let d = 20; d <= 160; d += 20) { await T.touch('touchMove', x, y + d); await p.waitForTimeout(30); } await T.touch('touchEnd'); await p.waitForTimeout(400);
    const after = await layers(); const l = await log(); const st = await p.evaluate(() => JSON.stringify(history.state) + location.hash);
    ok('U08 下滑不够 80px 弹回，超过就关闭；关闭后记录也退回', still === 1 && after === 0 && l.includes('sheet:ui') && !/uiLayer/.test(st), `${still} ${after} ${l} ${st}`); }

  // U09 弹层上再开菜单：系统返回先关最上面一层
  { await p.click('#open-sheet'); await p.waitForTimeout(400); await p.evaluate(() => document.querySelector('#ui-menu-btn').click()); await p.waitForTimeout(250);
    await p.goBack({ waitUntil: 'commit' }).catch(() => {}); await p.waitForTimeout(300); const a = await p.evaluate(() => [...document.querySelectorAll('.ui-mask')].map(m => m.className));
    await p.goBack({ waitUntil: 'commit' }).catch(() => {}); await p.waitForTimeout(300); const b2 = await layers(); const l = await log();
    ok('U09 两层：返回一次关上面的菜单，再一次关弹层，仍在原页面', a.length === 1 && /sheet/.test(a[0]) && b2 === 0 && l.join() === 'menu:back,sheet:back' && !!(await p.$('#card1')), `${JSON.stringify(a)} ${b2} ${l}`); }

  // U10 返回按钮：App 内来的回到来的地方
  { await p.click('#go-a'); await p.waitForTimeout(200); await p.click('#go-b'); await p.waitForTimeout(200);
    await p.click('.ui-back'); await p.waitForTimeout(300); const h1 = await p.evaluate(() => location.hash);
    await p.click('.ui-back'); await p.waitForTimeout(300); const h2 = await p.evaluate(() => location.hash || '#/');
    ok('U10 返回按钮回到来的地方：B → A → 首页', h1 === '#/a' && h2 === '#/', `${h1} ${h2}`); }

  // U11 设置首页顺序：App 专有在前（按传入顺序），然后显示、声音、账号与同步
  { await p.evaluate(() => { location.hash = '#/settings'; }); await p.waitForTimeout(200);
    const t = await p.$$eval('.ui-setrow', a => a.map(x => x.textContent.replace('›', '').trim()));
    ok('U11 设置首页顺序固定', t.join() === '学习,词库,显示,声音,账号与同步', t.join()); }

  // U12 显示页：顺序 字号、字体、深色模式、亮度；点按钮回调值类型正确；亮度显示带 %；深色模式写 data-theme
  { await p.evaluate(() => { location.hash = '#/settings/display'; }); await p.waitForTimeout(200); await log();
    const labels = await p.$$eval('.ui-display .ui-field-label, .ui-display .ui-slider-label', a => a.map(x => x.textContent));
    await p.click('#ui-d-size button[data-v="1.2"]'); await p.click('#ui-d-dark button[data-v="dark"]');
    await p.evaluate(() => { const r = document.querySelector('#ui-d-br'); r.value = 70; r.dispatchEvent(new Event('input')); });
    const l = await log(); const v = await p.textContent('#ui-d-br-v'); const th = await p.evaluate(() => document.documentElement.dataset.theme);
    const chk = await p.getAttribute('#ui-d-size button[data-v="1.2"]', 'aria-checked');
    ok('U12 显示页顺序：字号、字体、深色模式、亮度', labels.join() === '字号,字体,深色模式,亮度', labels.join());
    ok('U12 点按钮回调（字号是数字）、亮度显示 70%、深色模式生效、选中状态', l.join('|') === 'display:{"size":1.2}|display:{"dark":"dark"}|display:{"brightness":70}' && v === '70%' && th === 'dark' && chk === 'true', `${l.join('|')} ${v} ${th}`); }

  // U13 亮度遮罩：盖住页面内容和底部按钮条，不盖 ☰ 和底部标签
  { const r = await p.evaluate(() => { const at = (x, y) => document.elementFromPoint(x, y); const z = el => +getComputedStyle(el).zIndex || 0;
      const dim = document.querySelector('#ui-dim'); return { op: getComputedStyle(dim).opacity, zDim: z(dim), zBtn: z(document.querySelector('#ui-menu-btn')), zTabs: z(document.querySelector('#tabs')), zBar: z(document.querySelector('#bottom-bar')), pe: getComputedStyle(dim).pointerEvents }; });
    ok('U13 亮度 70%：遮罩 0.3，在内容和按钮条之上、☰ 和底部标签之下，不挡点击', Math.abs(+r.op - 0.3) < 0.01 && r.zDim > r.zBar && r.zBtn > r.zDim && r.zTabs > r.zDim && r.pe === 'none', JSON.stringify(r)); }

  // U14 二级页顶部：返回图标有不透明底色；滚动后仍在顶部、不和正文叠在一起（返回图标在最上层）
  { await p.evaluate(() => scrollTo(0, 600)); await p.waitForTimeout(100);
    const r = await p.evaluate(() => { const b = document.querySelector('.ui-back'), rb = b.getBoundingClientRect(); const hit = document.elementFromPoint(rb.left + rb.width / 2, rb.top + rb.height / 2); return { bg: getComputedStyle(b).backgroundColor, top: Math.round(rb.top), hit: hit === b || b.contains(hit), title: document.querySelector('.ui-subtitle').textContent }; });
    ok('U14 返回图标有底色，滚动后仍在顶部且在最上层，页名同一行', r.bg !== 'rgba(0, 0, 0, 0)' && r.top >= 0 && r.top < 20 && r.hit && r.title === '显示', JSON.stringify(r)); }

  // U15 同步失败提示：「同步失败，点按重试」，点按重试；同一次失败只提示一次，成功后再失败再提示
  { await p.evaluate(() => { scrollTo(0, 0); report('err'); report('err'); report('busy'); report('err'); }); await p.waitForTimeout(50);
    await p.click('#toast'); await p.evaluate(() => { report('ok'); report('err'); });
    const l = await log();
    ok('U15 同步失败只提示一次，点按重试；成功后再失败再提示', l.join('|') === 'toast:同步失败，点按重试|retry|toast:同步失败，点按重试', l.join('|')); }
  // U19 弹层开着时刷新：刷新后自动退回原来那条记录（不留空记录）
  { await p.evaluate(() => { location.hash = '#/'; }); await p.waitForTimeout(200); await p.click('#open-sheet'); await p.waitForTimeout(350);
    await p.reload(); await p.waitForFunction(() => window.__ready); await p.waitForTimeout(400);
    const st = await p.evaluate(() => JSON.stringify(history.state));
    ok('U19 弹层开着时刷新：自动退回，不留空记录', !/uiLayer/.test(st), st); }
  // U20 手指慢慢下拉（每步 3px，审核 R114-1）：弹层跟着走，过 80px 松手关闭；只拉 45px 弹回；内容滚下去后下拉是滚内容，不拖弹层
  { const sh = 'window.__s = window.U.openSheet({ title: "测试", content: "<p>一</p><p>二</p><p>三</p>" })';
    const slow = async (x, y, n) => { await T.touch('touchStart', x, y); for (let i = 1; i <= n; i++) { await T.touch('touchMove', x, y + i * 3); await p.waitForTimeout(12); } const tf = await p.evaluate(() => getComputedStyle(document.querySelector('.ui-sheet')).transform); await T.touch('touchEnd'); await p.waitForTimeout(500); return tf; };
    await p.evaluate(sh); await p.waitForTimeout(450); let sb = await p.locator('.ui-sheet').boundingBox();
    const tf1 = await slow(195, sb.y + 12, 15); const keep = await layers();
    const tf2 = await slow(195, sb.y + 40, 50); const gone = await layers();
    await p.evaluate(() => { window.__s = window.U.openSheet({ title: '长', content: Array.from({ length: 60 }, (_, i) => `<p>第 ${i} 行</p>`).join('') }); }); await p.waitForTimeout(450);
    await p.evaluate(() => { document.querySelector('.ui-sheet-body').scrollTop = 200; });
    const bb = await p.locator('.ui-sheet-body').boundingBox(); await slow(195, bb.y + 60, 30);
    const r3 = await p.evaluate(() => [document.querySelectorAll('.ui-mask').length, document.querySelector('.ui-sheet-body').scrollTop]);
    await p.keyboard.press('Escape'); await p.waitForTimeout(300); await log();
    ok('U20 手指慢慢下拉：45px 弹回、150px 关闭；内容滚下去时下拉滚内容', keep === 1 && /, 4[0-9]\)$/.test(tf1) && /, 150\)$/.test(tf2) && gone === 0 && r3[0] === 1 && r3[1] < 200, JSON.stringify([tf1, keep, tf2, gone, r3])); }

  // U21 弹层、菜单开着时在遮罩上滑，后面的页面不滚（R114-2）；弹层里能滚的内容照常滚
  { await p.evaluate(() => { document.body.style.minHeight = '3000px'; scrollTo(0, 300); }); await p.waitForTimeout(100);
    const swipe = async (x, y, d) => { await T.touch('touchStart', x, y); for (let i = 1; i <= 10; i++) { await T.touch('touchMove', x, y - i * d); await p.waitForTimeout(10); } await T.touch('touchEnd'); await p.waitForTimeout(300); };
    await p.evaluate(() => { window.U.openSheet({ title: '长', content: Array.from({ length: 60 }, (_, i) => `<p>第 ${i} 行</p>`).join('') }); }); await p.waitForTimeout(450);
    await swipe(195, 120, 20); const y1 = await p.evaluate(() => scrollY);
    const bb = await p.locator('.ui-sheet-body').boundingBox(); await swipe(195, bb.y + bb.height - 40, 20);
    const inner = await p.evaluate(() => document.querySelector('.ui-sheet-body').scrollTop);
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    await p.click('#ui-menu-btn'); await p.waitForTimeout(250); await swipe(60, 600, 20); const y2 = await p.evaluate(() => scrollY);
    await p.keyboard.press('Escape'); await p.waitForTimeout(300); await log();
    await p.evaluate(() => { document.body.style.minHeight = ''; scrollTo(0, 0); });
    ok('U21 遮罩上滑动不滚后面的页面；弹层内容照常滚', y1 === 300 && y2 === 300 && inner > 0, JSON.stringify([y1, inner, y2])); }
  // U22 菜单和底部弹层里的滑块能用手指横向拖动（R114-4）
  { const drag = async sel => { const r = await p.locator(sel).boundingBox(); const y = r.y + r.height / 2, x0 = r.x + r.width * 0.3; await T.touch('touchStart', x0, y); for (let i = 1; i <= 20; i++) { await T.touch('touchMove', x0 + i * r.width * 0.025, y); await p.waitForTimeout(10); } await T.touch('touchEnd'); await p.waitForTimeout(100); return p.evaluate(s => +document.querySelector(s).value, sel); };
    await p.click('#ui-menu-btn'); await p.waitForTimeout(250); const v1 = await drag('#m-vol');
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    await p.evaluate(() => { window.U.openSheet({ title: '滑块', content: window.U.sliderHTML({ id: 's-vol', label: '音量', value: 30 }) }); }); await p.waitForTimeout(450); const v2 = await drag('#s-vol');
    const open2 = await layers(); await p.keyboard.press('Escape'); await p.waitForTimeout(300); await log();
    ok('U22 菜单和底部弹层里的滑块能用手指拖动', v1 >= 70 && v2 >= 70 && open2 === 1, JSON.stringify([v1, v2, open2])); }
  ok('U16 没有脚本错误', !T.errs.length, T.errs.join(' | '));
  await T.c.close();

  // U17 减少动态效果：菜单、弹层直接显示、直接消失
  { const R = await open({ reduced: true });
    await R.p.click('#ui-menu-btn'); const an = await R.p.evaluate(() => getComputedStyle(document.querySelector('.ui-menu')).animationName);
    await R.p.keyboard.press('Escape'); const gone = await R.p.evaluate(() => document.querySelectorAll('.ui-mask').length);
    await R.p.click('#open-sheet'); const an2 = await R.p.evaluate(() => getComputedStyle(document.querySelector('.ui-sheet')).animationName);
    ok('U17 减少动态效果：直接显示、直接消失', an === 'none' && gone === 0 && an2 === 'none', `${an} ${gone} ${an2}`);
    await R.c.close(); }

  // U18 320 宽：菜单不超出屏幕；首页第一行让位 ☰，卡片保持整宽；直接打开二级页时返回去上级
  { const R = await open({ w: 320 });
    const r = await R.p.evaluate(() => { const h = document.querySelector('h1.home').getBoundingClientRect(), c = document.querySelector('#card1').getBoundingClientRect(), b = document.querySelector('#ui-menu-btn').getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(document.querySelector('h1.home')); const lines = [...range.getClientRects()]; return { textRight: Math.max(...lines.filter(l => l.top < h.top + 30).map(l => l.right)), btnLeft: b.left, cardW: Math.round(c.width), vw: innerWidth }; });
    await R.p.click('#ui-menu-btn'); await R.p.waitForTimeout(250);
    const m = await R.p.evaluate(() => { const r = document.querySelector('.ui-menu').getBoundingClientRect(); return { l: r.left, r: r.right }; });
    ok('U18 320 宽：第一行文字避开 ☰、卡片整宽、菜单在屏幕内', r.textRight <= r.btnLeft && r.cardW === r.vw - 32 && m.l >= 0 && m.r <= 320, JSON.stringify({ ...r, ...m }));
    await R.c.close();
    const D = await open({ hash: '#/b' }); await D.p.click('.ui-back'); await D.p.waitForTimeout(300);
    const h = await D.p.evaluate(() => [location.hash || '#/', history.length, JSON.stringify(history.state)]);
    ok('U18 直接打开的二级页：返回去上级地址（不是离开 App），换上来的那条仍是起点', h[0] === '#/' && /"uiNav":0/.test(h[2]), JSON.stringify(h));
    await D.p.click('#go-a'); await D.p.waitForTimeout(200); await D.p.click('.ui-back'); await D.p.waitForTimeout(300);
    const h2 = await D.p.evaluate(() => [location.hash || '#/', JSON.stringify(history.state)]);
    ok('U18 之后再进 A 页按返回：回到首页，仍在 App 里', h2[0] === '#/' && /"uiNav":0/.test(h2[1]), JSON.stringify(h2)); await D.c.close(); }

  console.log(`SUMMARY {"PASS":${pass},"FAIL":${fail}}`);
  await b.close(); process.exit(fail ? 1 : 0);
})();

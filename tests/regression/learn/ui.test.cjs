// 知万物 1.04a 界面：顶层页无标题栏、右上角 ☰ 菜单、一题一张卡左右滑、禁用下拉刷新、设置页入口
const { chromium } = require('playwright');
require('fs').mkdirSync('/tmp/t', { recursive: true });
const ROOT = process.env.BASE || 'http://localhost:8765/';
const B = ROOT + 'learn/';
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { if (c) { pass++; console.log('PASS ', m); } else { fail++; console.log('FAIL ', m, extra); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 820 }, hasTouch: true, isMobile: true });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => { if (m.type() === 'error' && !/favicon|net::ERR|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  const body = async () => pg.evaluate(() => document.body.innerText);
  const vis = sel => pg.locator(sel).first().isVisible().catch(() => false);
  // 在指定坐标横滑（目标取该点的元素）
  const swipeAt = async (x, y, dx) => pg.evaluate(([x, y, dx]) => {
    const el = document.elementFromPoint(x, y);
    const mk = (type, cx) => { const t = new Touch({ identifier: 1, target: el, clientX: cx, clientY: y }); el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
    mk('touchstart', x - dx / 2); mk('touchend', x + dx / 2); return el.tagName + '#' + el.id + '.' + el.className;
  }, [x, y, dx]);
  // 模拟手指横滑：dx<0 左滑
  const swipe = async (sel, dx) => pg.evaluate(([sel, dx]) => {
    const el = document.querySelector(sel); const r = el.getBoundingClientRect(); const x0 = r.left + r.width / 2 - dx / 2, y = r.top + Math.min(r.height / 2, 200);
    const mk = (type, x) => { const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y }); el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
    mk('touchstart', x0); mk('touchend', x0 + dx);
  }, [sel, dx]);

  await pg.goto(B + '#/'); await sleep(800);
  // 顶层页：无标题栏，☰ 在右上角，内容从顶部开始
  ok(!(await vis('#bar')) && await vis('#menu') && await pg.evaluate(() => document.body.classList.contains('no-bar')), '首页：不显示标题栏，右上角有 ☰');
  ok(await pg.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY === 'none' && getComputedStyle(document.body).overscrollBehaviorY === 'none'), '禁用浏览器下拉刷新（overscroll-behavior-y: none）');
  ok((await pg.locator('#sync-dot').count()) === 0, '没有同步状态点');
  // ☰ 菜单：字号、音量
  await pg.click('#menu'); await sleep(200);
  ok(await vis('.menu-card') && /正文字号/.test(await body()) && /音效音量/.test(await body()), '☰ 打开菜单：正文字号、音效音量');
  const fs0 = await pg.evaluate(() => +getComputedStyle(document.documentElement).getPropertyValue('--read-size').replace('px', ''));
  await pg.click('#fs-up'); await sleep(100);
  const fs1 = await pg.evaluate(() => +getComputedStyle(document.documentElement).getPropertyValue('--read-size').replace('px', ''));
  ok(fs1 === fs0 + 1 && (await pg.evaluate(() => localStorage.getItem('zw_fs'))) === String(fs1), '字号 + 1 并保存', `${fs0}→${fs1}`);
  await pg.locator('#snd').fill('30'); await sleep(100);
  ok((await pg.evaluate(() => JSON.parse(localStorage.getItem('sc_settings') || '{}').soundVolume)) === 30, '音量保存到 sc_settings.soundVolume');
  await pg.mouse.click(20, 700); await sleep(250); // 收起动画 160ms（#108）
  ok(!(await vis('.menu-card')), '点菜单外关闭');
  await pg.screenshot({ path: '/tmp/t/ui-1-home.png' });
  // 设置页：只有分类入口，字号和音量不再在设置里
  await pg.goto(B + '#/settings'); await sleep(400);
  ok(!(await vis('#bar')) && /账号与同步/.test(await body()) && /AI 服务/.test(await body()) && !/阅读|音效/.test(await body()), '设置页：无标题栏，入口只有账号与同步、AI 服务');
  // 示例项目 → 章节页（二级页）：小返回图标 + 标题 + ⋯
  await pg.goto(B + '#/'); await sleep(300); await pg.click('#demo'); await sleep(600);
  const pid = 'lp-demo-boki3', C1 = `#/c/${pid}/lc_${pid}_c1`;
  await pg.goto(B + C1); await sleep(500);
  ok(await vis('#bar') && await vis('#back') && await vis('#bar-more') && await vis('#menu') && !(await pg.evaluate(() => document.body.classList.contains('no-bar'))), '章节页：标题栏、返回图标、⋯ 和 ☰ 都在');
  // 小练习：示例每个知识点 1 题 → 无翻页；手动造一个 2 题的知识点验证一题一张卡
  await pg.evaluate(() => new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { const tx = q.result.transaction('items', 'readwrite'); const s = tx.objectStore('items'); const g = s.get('lk_lp-demo-boki3_c1-k1'); g.onsuccess = () => { const it = g.result; it.data.quiz = [it.data.quiz[0], { ...it.data.quiz[0], id: 'q1b', q: '第二题？' }]; it.updated_at = Date.now(); it.dirty = true; s.put(it); }; tx.oncomplete = () => r(); }; }));
  await pg.goto(B + '#/'); await sleep(300); await pg.reload(); await sleep(800); await pg.goto(B + C1); await sleep(600);
  const K1 = '#k-lk_lp-demo-boki3_c1-k1';
  ok((await pg.locator(K1 + ' .qbox').count()) === 1 && /1\/2/.test(await pg.locator(K1 + ' .mini-title').textContent()), '小练习：2 题只显示 1 张卡，标 1/2');
  await swipe(K1 + ' .mini-quiz', -120); await sleep(300);
  ok(/2\/2/.test(await pg.locator(K1 + ' .mini-title').textContent()) && /第二题/.test(await pg.locator(K1).textContent()), '左滑 → 第 2 题');
  await swipe(K1 + ' .mini-quiz', 120); await sleep(300);
  ok(/1\/2/.test(await pg.locator(K1 + ' .mini-title').textContent()), '右滑 → 回到第 1 题');
  await pg.click(K1 + ' [data-mn="1"]'); await sleep(200);
  ok(/2\/2/.test(await pg.locator(K1 + ' .mini-title').textContent()), '› 按钮 → 第 2 题');
  await pg.click(K1 + ' .opt >> nth=1'); await sleep(400);
  ok((await pg.locator(K1 + ' .verdict').count()) === 1, '卡片内作答后显示判定');
  await swipe(K1 + ' .mini-quiz', 120); await sleep(300);
  ok((await pg.locator(K1 + ' .verdict').count()) === 0 && /1\/2/.test(await pg.locator(K1 + ' .mini-title').textContent()), '右滑回第 1 题（未答）');
  await pg.screenshot({ path: '/tmp/t/ui-2-mini.png', fullPage: true });
  // 课后练习：左滑下一题（先作答）、右滑上一题
  await pg.goto(B + `#/prac/${pid}/lc_${pid}_c1`); await sleep(500);
  await swipe('#qwrap', -120); await sleep(300);
  ok(/第 1\//.test(await pg.locator('.q-meta').textContent()) && /请先作答/.test(await pg.locator('#toast').textContent()), '课后练习：未作答左滑 → 提示请先作答');
  await pg.click('.opt >> nth=0'); await sleep(300); await swipe('#qwrap', -120); await sleep(400);
  ok(/第 2\//.test(await pg.locator('.q-meta').textContent()), '作答后左滑 → 第 2 题');
  await swipe('#qwrap', 120); await sleep(400);
  ok(/第 1\//.test(await pg.locator('.q-meta').textContent()), '右滑 → 第 1 题');
  // 模拟考：左右滑
  await pg.goto(B + `#/exam/${pid}`); await sleep(500);
  await pg.click('#start'); await sleep(600);
  ok((await pg.locator('#qwrap .qbox').count()) === 1, '模拟考：一题一页');
  await swipe('#qwrap', -120); await sleep(400);
  ok(/第 2\//.test(await pg.locator('.exam-status').textContent()), '模拟考：左滑 → 第 2 题');
  await swipe('#qwrap', 120); await sleep(400);
  ok(/第 1\//.test(await pg.locator('.exam-status').textContent()), '模拟考：右滑 → 回到第 1 题');
  await pg.screenshot({ path: '/tmp/t/ui-3-exam.png' });
  // R28-11：题目下方空白处左右滑
  // 前面的模拟考还没交卷：离开时会问「离开此页面？」，选离开
  await pg.goto(B + `#/prac/${pid}/lc_${pid}_c1`); await sleep(500);
  if (await pg.locator('.modal').count()) { await pg.click('.modal .o'); await sleep(500); }
  const meta0 = await pg.locator('.q-meta').textContent();
  const tgt = await swipeAt(195, 700, -120); await sleep(400);
  ok(await pg.evaluate(() => document.querySelector('#view > .page').getBoundingClientRect().bottom) < 700 && /第 \d+\//.test(meta0) && (await pg.locator('.q-meta').textContent()) !== meta0, '课后练习：在题目下方空白处左滑也能翻页', tgt);
  await pg.goto(B + `#/exam/${pid}`); await sleep(500);
  const e0 = await pg.locator('.exam-status').textContent();
  await swipeAt(195, 740, -120); await sleep(400);
  ok((await pg.locator('.exam-status').textContent()) !== e0, '模拟考：在空白处左滑也能翻页');
  // R28-15：考试中连续离开两次，只有一个确认框
  await pg.evaluate(() => { location.hash = '#/'; }); await sleep(300);
  await pg.evaluate(() => { location.hash = '#/settings'; }); await sleep(300);
  ok((await pg.locator('.modal').count()) === 1, '考试中连续离开两次：只弹一个确认框', String(await pg.locator('.modal').count()));
  await pg.click('.modal .o'); await sleep(400);
  ok((await pg.locator('.modal').count()) === 0 && (await pg.evaluate(() => location.hash)) === '#/', '确认离开后到达第一次要去的页面，第二次离开被忽略');
  // R28-12：☰ 不压住第一张卡片（390 宽、320 宽）
  for (const w of [390, 320]) {
    await pg.setViewportSize({ width: w, height: 820 });
    for (const h of ['#/', '#/settings']) {
      await pg.goto(B + h); await sleep(400);
      const ov = await pg.evaluate(() => { const m = document.querySelector('#menu').getBoundingClientRect(); const c = document.querySelector('#view > .page > *').getBoundingClientRect(); return m.left < c.right && m.bottom > c.top && m.top < c.bottom; });
      ok(!ov, `☰ 不压住第一块内容（${w} 宽 ${h}）`);
    }
  }
  // R28-17：320 宽「＋ 新建学习项目」不折行
  await pg.goto(B + '#/'); await sleep(300);
  ok(await pg.evaluate(() => { const b = document.querySelector('#new-p'); const one = document.createElement('button'); one.className = b.className; one.id = 'tmp-one'; one.textContent = '一'; b.parentNode.append(one); const h1 = one.getBoundingClientRect().height; one.remove(); return Math.abs(b.getBoundingClientRect().height - h1) < 1 && b.scrollWidth <= b.clientWidth + 1; }), '320 宽：「＋ 新建学习项目」一行显示');
  await pg.screenshot({ path: '/tmp/t/ui-4-320.png' });
  await pg.setViewportSize({ width: 390, height: 820 });
  ok(errs.length === 0, '没有页面错误', errs.slice(0, 3).join(' | '));
  await b.close();
  console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

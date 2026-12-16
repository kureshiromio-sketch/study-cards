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
  // 同步失败：「同步失败，点按重试」，同一次失败只提示一次；点按重试，重试又失败再提示
  const sync = await pg.evaluate(async () => {
    const Z = window.__zw, t = document.querySelector('#toast'); let calls = 0; const orig = Z.store.syncNow;
    Z.store.syncNow = async () => { calls++; Z.setDot('busy'); Z.setDot('err'); return { ok: false }; };
    Z.setDot('err'); const first = { text: t.textContent, tap: t.classList.contains('tap') };
    t.classList.remove('show'); Z.setDot('err'); const dup = t.classList.contains('show');
    t.classList.add('show'); t.click(); await new Promise(r => setTimeout(r, 100));
    const second = { text: t.textContent, show: t.classList.contains('show'), tap: t.classList.contains('tap') };
    Z.store.syncNow = orig; Z.setDot('ok'); t.classList.remove('show', 'tap'); t.onclick = null;
    return { first, dup, second, calls };
  });
  ok(sync.first.text === '同步失败，点按重试' && sync.first.tap && !sync.dup && sync.calls === 1 && sync.second.show && sync.second.tap, '同步失败：提示「同步失败，点按重试」，不重复提示，点按重试', JSON.stringify(sync));
  // ☰ 菜单：字号、音量
  await pg.click('#menu'); await sleep(200);
  ok(await vis('.menu-card') && /字号/.test(await pg.locator('.menu-card').textContent()) && /音量/.test(await pg.locator('.menu-card').textContent()) && (await pg.locator('#m-size button').count()) === 4, '☰ 打开菜单：字号（四档）、音量');
  ok((await pg.locator('#m-size button.on').textContent()) === '标准', '字号默认「标准」');
  await pg.click('#m-size button[data-v="19"]'); await sleep(100);
  const fs1 = await pg.evaluate(() => +getComputedStyle(document.documentElement).getPropertyValue('--read-size').replace('px', ''));
  ok(fs1 === 19 && (await pg.evaluate(() => localStorage.getItem('zw_fs'))) === '19', '字号选「大」并保存', String(fs1));
  await pg.locator('#snd').fill('30'); await sleep(100);
  ok((await pg.evaluate(() => JSON.parse(localStorage.getItem('sc_settings') || '{}').soundVolume)) === 30 && (await pg.locator('#snd-v').textContent()) === '30%', '音量保存到 sc_settings.soundVolume，数值带 %');
  await pg.mouse.click(20, 700); await sleep(250); // 收起动画 160ms（#108）
  ok(!(await vis('.menu-card')), '点菜单外关闭');
  await pg.screenshot({ path: '/tmp/t/ui-1-home.png' });
  // 设置页：只有分类入口，字号和音量不再在设置里
  await pg.goto(B + '#/settings'); await sleep(400);
  const rows = await pg.$$eval('.ui-setrow', e => e.map(x => x.textContent.replace('›', '').trim()));
  ok(!(await vis('.ui-subtop')) && JSON.stringify(rows) === JSON.stringify(['AI 服务', '显示', '声音', '账号与同步']), '设置页：无页名，入口顺序 AI 服务 → 显示 → 声音 → 账号与同步', JSON.stringify(rows));
  // 显示页：字号、字体、深色模式、亮度；和 ☰ 里的字号是同一份设置
  await pg.goto(B + '#/settings/display'); await sleep(400);
  const labels = await pg.$$eval('.ui-field-label, .ui-slider-label', e => e.map(x => x.textContent));
  ok(JSON.stringify(labels) === JSON.stringify(['字号', '字体', '深色模式', '亮度']) && await vis('#back'), '显示页：字号、字体、深色模式、亮度，有返回图标', JSON.stringify(labels));
  ok((await pg.locator('#ui-d-size button.on').textContent()) === '大', '显示页的字号和 ☰ 里选的一致');
  await pg.click('#menu'); await sleep(250); await pg.click('#m-size button[data-v="15"]'); await sleep(150);
  ok((await pg.locator('#ui-d-size button.on').textContent()) === '小' && await vis('#menu-pop'), '在 ☰ 里改字号，显示页跟着变，菜单保持打开（R115-1）');
  await pg.mouse.click(20, 700); await sleep(250);
  await pg.click('#ui-d-size button[data-v="17"]'); await sleep(100);
  await pg.click('#ui-d-dark button[data-v="dark"]'); await sleep(100);
  ok(await pg.evaluate(() => document.documentElement.dataset.theme === 'dark' && getComputedStyle(document.body).backgroundColor === 'rgb(0, 0, 0)' && localStorage.getItem('zw_dark') === 'dark'), '深色模式：选深色后变深色并保存');
  await pg.click('#ui-d-font button[data-v="serif"]'); await sleep(100);
  ok(await pg.evaluate(() => document.documentElement.dataset.font === 'serif' && /serif/i.test(getComputedStyle(document.body).fontFamily)), '字体：宋体');
  await pg.locator('#ui-d-br').fill('80'); await sleep(100);
  ok(await pg.evaluate(() => Math.abs(+getComputedStyle(document.querySelector('#ui-dim')).opacity - 0.2) < 0.01 && localStorage.getItem('zw_bright') === '80') && (await pg.locator('#ui-d-br-v').textContent()) === '80%', '亮度 80%：页面变暗并保存');
  await pg.screenshot({ path: '/tmp/t/ui-5-display-dark.png' });
  await pg.reload(); await sleep(600);
  ok(await pg.evaluate(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.font === 'serif' && Math.abs(+getComputedStyle(document.querySelector('#ui-dim')).opacity - 0.2) < 0.01), '重开后显示设置还在');
  await pg.click('#ui-d-dark button[data-v="auto"]'); await pg.click('#ui-d-font button[data-v="sans"]'); await pg.locator('#ui-d-br').fill('100'); await sleep(100);
  // 声音页：音量带 %，和 ☰ 同一份
  await pg.goto(B + '#/settings/sound'); await sleep(400);
  ok((await pg.locator('#snd-p-v').textContent()) === '30%', '声音页：音量和 ☰ 里设的一致，带 %');
  await pg.locator('#snd-p').fill('45'); await sleep(100);
  await pg.click('#menu'); await sleep(250);
  ok((await pg.locator('#snd-v').textContent()) === '45%', '在声音页改音量，☰ 里跟着变');
  await pg.locator('#snd').fill('55'); await sleep(150);
  ok(await vis('#menu-pop') && (await pg.locator('#snd-p-v').textContent()) === '55%' && (await pg.locator('#snd-p').inputValue()) === '55', '在 ☰ 里拖音量：菜单保持打开，声音页跟着变（R115-1）');
  await pg.mouse.click(20, 700); await sleep(250);
  // 示例项目 → 章节页（二级页）：小返回图标 + 标题 + ⋯
  await pg.goto(B + '#/'); await sleep(300); await pg.click('#demo'); await sleep(600);
  const pid = 'lp-demo-boki3', C1 = `#/c/${pid}/lc_${pid}_c1`;
  await pg.goto(B + C1); await sleep(500);
  ok(!(await pg.$('#bar')) && await vis('.ui-subtop') && await vis('#back') && await vis('#bar-more') && await vis('#menu') && !(await pg.evaluate(() => document.body.classList.contains('no-bar'))), '章节页：二级页顶部（返回图标、页名、⋯）和 ☰ 都在，没有整条标题栏');
  ok(await pg.evaluate(() => { const r = s => document.querySelector(s).getBoundingClientRect(); const t = r('.ui-subtitle'), b = r('#back'), m = r('#menu'), mo = r('#bar-more'); return t.left >= b.right && mo.right <= m.left && Math.abs((t.top + t.bottom) / 2 - (b.top + b.bottom) / 2) < 6; }), '章节页：页名和返回图标同一行，⋯ 不压住 ☰');
  await pg.click('#back'); await sleep(400);
  ok((await pg.evaluate(() => location.hash)) === `#/p/${pid}`, '返回图标回到项目页');
  await pg.goto(B + C1); await sleep(400);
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
  if (await pg.locator('.ui-mask:not(.ui-out) .zw-ask').count()) { await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(500); }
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
  ok((await pg.locator('.ui-mask:not(.ui-out) .zw-ask').count()) === 1, '考试中连续离开两次：只弹一个确认框', String(await pg.locator('.ui-mask:not(.ui-out) .zw-ask').count()));
  await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(400);
  ok((await pg.locator('.ui-mask:not(.ui-out) .zw-ask').count()) === 0 && (await pg.evaluate(() => location.hash)) === '#/', '确认离开后到达第一次要去的页面，第二次离开被忽略');
  // R28-12：☰ 不压住第一张卡片（390 宽、320 宽）
  for (const w of [390, 320]) {
    await pg.setViewportSize({ width: w, height: 820 });
    for (const h of ['#/', '#/settings']) {
      await pg.goto(B + h); await sleep(400);
      const ov = await pg.evaluate(() => { const m = document.querySelector('#menu').getBoundingClientRect(); const c = document.querySelector('#view > .page > *').getBoundingClientRect(); return m.left < c.right && m.bottom > c.top && m.top < c.bottom; });
      ok(!ov, `☰ 不压住第一块内容（${w} 宽 ${h}）`);
    }
    for (const [h, n] of [['#/settings', 'settings'], ['#/settings/display', 'display'], ['#/settings/sound', 'sound'], [`#/p/${pid}`, 'project'], [C1, 'chapter']]) {
      await pg.goto(B + h); await sleep(400);
      const wide = await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      ok(wide, `${w} 宽 ${n}：没有横向溢出`);
      await pg.screenshot({ path: `/tmp/t/ui-w${w}-${n}.png` });
    }
  }
  // R28-17：320 宽「＋ 新建学习项目」不折行
  await pg.goto(B + '#/'); await sleep(300);
  ok(await pg.evaluate(() => { const b = document.querySelector('#new-p'); const one = document.createElement('button'); one.className = b.className; one.id = 'tmp-one'; one.textContent = '一'; b.parentNode.append(one); const h1 = one.getBoundingClientRect().height; one.remove(); return Math.abs(b.getBoundingClientRect().height - h1) < 1 && b.scrollWidth <= b.clientWidth + 1; }), '320 宽：「＋ 新建学习项目」一行显示');
  await pg.screenshot({ path: '/tmp/t/ui-4-320.png' });
  await pg.setViewportSize({ width: 390, height: 820 });
  // #123：「从头开始（模拟刚安装）」只在 Demo 版（有 window.__DEMO_ENV__）出现，确认后调用 reset
  await pg.goto(B + '#/settings'); await sleep(400);
  ok(!(await pg.locator('#demo-reset').count()), '正式版设置页没有「从头开始」');
  { const c2 = await b.newContext({ viewport: { width: 390, height: 820 } }); await c2.addInitScript(() => { window.__DEMO_ENV__ = { reset: () => { window.__resetCalls = (window.__resetCalls || 0) + 1; } }; });
    const p2 = await c2.newPage(); await p2.goto(B + '#/settings'); await sleep(800);
    ok((await p2.locator('#demo-reset').textContent()).includes('从头开始（模拟刚安装）'), 'Demo 版设置页有「从头开始（模拟刚安装）」');
    await p2.click('#demo-reset'); await sleep(300); await p2.click('.ui-mask:not(.ui-out) .zw-ask .c'); await sleep(300);
    const n0 = await p2.evaluate(() => window.__resetCalls || 0);
    await p2.click('#demo-reset'); await sleep(300); await p2.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(300);
    ok(n0 === 0 && (await p2.evaluate(() => window.__resetCalls || 0)) === 1, '点按先确认：取消不重置，确认后调用 reset');
    await c2.close(); }
  ok(errs.length === 0, '没有页面错误', errs.slice(0, 3).join(' | '));
  await b.close();
  console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

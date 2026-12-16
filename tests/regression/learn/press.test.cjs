// 知万物按钮按下反馈（#91，规格 D）：各类控件都标了类型；按下立刻有变化；滑出后松开不触发；不能点的没有反馈；一次点击只响一声
// 用法：先在仓库根目录 python3 -m http.server 8765，再 node tests/regression/learn/press.test.cjs
const { chromium } = require('playwright');
const ROOT = process.env.BASE || 'http://localhost:8765/';
const B = ROOT + 'learn/';
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { if (c) { pass++; console.log('PASS ', m, extra); } else { fail++; console.log('FAIL ', m, extra); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 820 } });
  // 数一数实际放出的音（每个音调一次 oscillator.start）
  await ctx.addInitScript(() => {
    localStorage.setItem('sc_settings', JSON.stringify({ soundVolume: 60 }));
    window.__tones = 0;
    const AC = window.AudioContext; if (!AC) return;
    const orig = AC.prototype.createOscillator;
    AC.prototype.createOscillator = function () { const o = orig.call(this); const s = o.start.bind(o); o.start = (...a) => { window.__tones++; return s(...a); }; return o; };
  });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  const type = sel => pg.evaluate(s => document.querySelector(s)?.dataset.press || '', sel);
  const tones = () => pg.evaluate(() => window.__tones);
  // 换页；考试没交卷时离开会弹确认框，点「离开」
  const nav = async h => { await pg.evaluate(x => { location.hash = x; }, h); await sleep(500); if (await pg.locator('.ui-mask:not(.ui-out) .zw-ask .o').count() && !h.includes('/exam/')) { await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(500); } };
  // 当前页面上可点但没标类型的元素（底部标签栏不在规格里）
  const untagged = () => pg.evaluate(() => [...document.querySelectorAll('#view button, #view a[href], #view .opt, #view label.chk, #view label.btn, #view summary, #view .ui-subtop button, #view .ui-subtop a, .ui-menu button, #menu, #tabs a, .zw-ask button')]
    .filter(el => (el.offsetParent !== null || el.closest('#tabs')) && !el.dataset.press).map(el => el.tagName + (el.id ? '#' + el.id : '') + '.' + el.className + '「' + el.textContent.trim().slice(0, 8) + '」'));

  await pg.goto(B + '#/'); await sleep(800);
  await pg.click('#demo'); await sleep(1200);
  await nav('#/');
  ok(await type('#menu') === 'icon' && await type('#new-p') === 'secondary' && await type('a.btn.cont') === 'primary' && await type('a.proj-main') === 'row' && await type('.quick a') === 'secondary',
    '首页：☰ 图标按钮、主按钮「开始学习」、次按钮、项目卡片列表行、快捷入口');
  ok(await pg.evaluate(() => [...document.querySelectorAll('#tabs a')].every(a => a.dataset.press === 'icon')), '底部标签：图标按钮（T-48 新补）');
  let un = await untagged(); ok(!un.length, '首页：可点的元素都有类型', un.join(' '));
  // 按下立刻有变化，松开复原
  const r = await pg.locator('a.btn.cont').boundingBox();
  await pg.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await pg.mouse.down();
  const pressed = await pg.evaluate(() => document.querySelector('a.btn.cont').classList.contains('is-pressed'));
  const tr = await pg.evaluate(() => getComputedStyle(document.querySelector('a.btn.cont')).transitionDuration);
  // 滑出 12px 以外再回来松开：不触发
  await pg.mouse.move(r.x + r.width / 2, r.y + r.height + 40, { steps: 3 });
  const cancelled = await pg.evaluate(() => !document.querySelector('a.btn.cont').classList.contains('is-pressed'));
  await pg.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 3 }); const h0 = await pg.evaluate(() => location.hash); const t0 = await tones();
  await pg.mouse.up(); await sleep(400);
  ok(pressed && cancelled, '主按钮：按下立刻加按下状态，手指滑出后取消', tr);
  ok(await pg.evaluate(() => location.hash) === h0 && await tones() === t0, '滑出后再回到按钮上松开：不跳转、不出声');
  // 正常点：跳转，只响一声
  let t1 = await tones(); await pg.click('a.proj-main'); await sleep(600);
  ok(/#\/p\//.test(await pg.evaluate(() => location.hash)) && await tones() === t1, '列表行（项目卡片）：点了进入下一页，不出声');
  ok(await type('#back') === 'icon', '二级页：返回是图标按钮');
  un = await untagged(); ok(!un.length, '项目页：可点的元素都有类型', un.join(' '));
  ok(await type('a.chap') === 'row', '章节目录：列表行');
  // 章节页：小题选项（当场判分）只响判分音，不先响点击音
  await pg.click('a.chap'); await sleep(800);
  un = await untagged(); ok(!un.length, '章节页：可点的元素都有类型', un.join(' '));
  const opt = pg.locator('.qbox[data-mode=instant] .opt[data-pick]').first();
  ok(await opt.count() && await opt.evaluate(el => el.dataset.press) === 'secondary', '小题选项：次按钮');
  t1 = await tones(); await opt.click(); await sleep(600);
  const d = await tones() - t1, right = await pg.locator('.qbox .verdict.ok').count() > 0;
  ok(d === (right ? 4 : 2), '当场判分的选项：只响判分音（答对 4 个音调、答错 2 个），不叠加点击音', `${d} 个音调，${right ? '答对' : '答错'}`);
  // 判分后选项不能点：没有按下反馈
  // #128 答题反馈：颜色从点的位置铺开，答对有勾号；其他选项变淡（答错时正确项不变淡），答错后正确项闪绿框
  await sleep(500);
  const fx = await pg.evaluate(() => { const q = document.querySelector('.qbox'); const host = q.querySelector('.opt.fx-host'); const others = [...q.querySelectorAll('.opt[data-pick]')].filter(o => o !== host);
    return { ripple: !!host?.querySelector('.fx-ripple'), on: host?.classList.contains('fx-on'), check: !!host?.querySelector('.fx-check'), dim: others.filter(o => o.classList.contains('fx-dim')).length, others: others.length, rightDim: !!q.querySelector('.opt.right.fx-dim:not(.fx-host)'), pulse: !!q.querySelector('.opt.right.fx-pulse'), color: host && getComputedStyle(host.querySelector('.fx-ripple')).backgroundColor }; });
  ok(fx.ripple && fx.on && (right ? fx.check && fx.dim === fx.others && fx.color === 'rgb(31, 169, 113)' : !fx.check && !fx.rightDim && fx.pulse && fx.color === 'rgb(194, 51, 61)'), '答题反馈：颜色铺开、文字变白；答对有勾号其他变淡，答错正确项不变淡并闪绿框（#128）', JSON.stringify(fx));
  const dis = pg.locator('.qbox .opt[disabled]:not(.fx-dim)').first();
  if (await dis.count()) {
    const rb = await dis.boundingBox(); await pg.mouse.move(rb.x + 10, rb.y + 10); await pg.mouse.down();
    const pr = await dis.evaluate(el => el.classList.contains('is-pressed')); await pg.mouse.up();
    ok(!pr && await dis.evaluate(el => getComputedStyle(el).opacity) === '1', '判分后的选项：按下没有反馈；仍按 App 原样完整显示对错（不变淡）', await dis.evaluate(el => getComputedStyle(el).opacity));
  } else ok(false, '判分后选项应为不能点');
  // ☰ 菜单：字号按钮一次只响一声
  await pg.click('#menu'); await sleep(200);
  ok(await type('#m-size button[data-v="19"]') === 'secondary', '☰ 菜单的字号按钮：次按钮');
  t1 = await tones(); await pg.click('#m-size button[data-v="19"]'); await sleep(300);
  ok(await tones() - t1 === 0, '字号按钮：不出声（#128）', `${await tones() - t1}`);
  await pg.mouse.click(10, 700); await sleep(250); // 点菜单外的遮罩（#43 共用 ☰ 外壳）
  // 项目设置页、弹窗
  const pid = 'lp-demo-boki3';
  ok(!(await pg.$('#menu-pop')), '点菜单外关闭菜单');
  await nav('#/pm/' + pid);
  un = await untagged(); ok(!un.length, '项目设置页：可点的元素都有类型', un.join(' '));
  ok(await type('a.list-item') === 'row' && await type('#del') === 'secondary', '项目设置：入口是列表行，删除是次按钮');
  const up0 = pg.locator('button[data-mv="0"][data-d="-1"]');
  { await up0.scrollIntoViewIfNeeded(); await pg.evaluate(() => window.scrollBy(0, 200)); const rb = await up0.boundingBox(); await pg.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2); await pg.mouse.down(); const pr = await up0.evaluate(el => el.classList.contains('is-pressed')); await pg.mouse.up();
    ok(await up0.isDisabled() && !pr && await up0.evaluate(el => getComputedStyle(el).opacity) === '0.45', '不能点的按钮（第一章「上移」）：按下没有反馈，透明度 45%'); }
  ok(await pg.evaluate(() => location.hash) === '#/pm/' + pid, '按不能点的按钮后仍在项目设置页');
  await pg.click('#add-c'); await sleep(300);
  ok(await type('.ui-mask:not(.ui-out) .zw-ask .o') === 'primary' && await type('.ui-mask:not(.ui-out) .zw-ask .c') === 'secondary', '弹窗：确定是主按钮，取消是次按钮');
  un = await untagged(); ok(!un.length, '弹窗：按钮都有类型', un.join(' '));
  await pg.click('.ui-mask:not(.ui-out) .zw-ask .c'); await sleep(300);
  // 模拟考：题号格、选项、主按钮
  await nav('#/exam/' + pid);
  const start = pg.locator('#start'); if (await start.count()) { await start.click(); await sleep(800); }
  un = await untagged(); ok(!un.length, '模拟考：可点的元素都有类型', un.join(' '));
  for (let i = 0; i < 15 && !(await pg.locator('.opt').count()); i++) { await pg.click('#next'); await sleep(400); }
  ok(await type('.opt') === 'secondary' && await type('#next') === 'primary', '模拟考：选项是次按钮，下一题是主按钮');
  t1 = await tones(); await pg.click('#next'); await sleep(400);
  ok(await tones() - t1 === 0, '模拟考「下一题」：不出声（#128）', `${await tones() - t1}`);
  await pg.click('#prev'); await sleep(400);
  t1 = await tones(); await pg.locator('.opt').first().click(); await sleep(300);
  ok(await tones() - t1 === 0, '模拟考选项：选中不出声（#128）', `${await tones() - t1}`);
  await nav('#/exam/' + pid + '/sheet');
  un = await untagged(); ok(!un.length && await type('.sheet a') === 'secondary', '答题卡：题号格是次按钮，可点的元素都有类型', un.join(' '));
  await nav('#/exam/' + pid);
  // 其他页面：可点的元素都有类型
  for (const h of ['#/settings', '#/settings/display', '#/settings/sound', '#/settings/account', '#/settings/ai', '#/import', `#/import/${pid}`, `#/wrong/${pid}`, `#/gen/${pid}`, `#/p/${pid}`]) {
    await nav(h); await sleep(300);
    ok(await pg.evaluate(() => location.hash) === h, `${h}：已打开`);
    un = await untagged(); ok(!un.length, `${h}：可点的元素都有类型`, un.join(' '));
    if (h.startsWith('#/wrong/')) ok(await pg.evaluate(() => { const bs = [...document.querySelectorAll('.seg button')]; return bs.length === 3 && bs.every(b => b.dataset.press === 'secondary'); }), '错题本筛选按钮：都是次按钮（1.06 时「全部」误标为主按钮）');
  }
  // 对照：正常时次按钮按下会缩放
  { await nav('#/'); const nb = pg.locator('#new-p'); const rr = await nb.boundingBox(); await pg.mouse.move(rr.x + 10, rr.y + 10); await pg.mouse.down(); await sleep(150);
    const tf = await nb.evaluate(el => getComputedStyle(el).transform); await pg.mouse.move(rr.x + 10, rr.y + 300, { steps: 3 }); await pg.mouse.up(); await sleep(300);
    ok(tf !== 'none', '正常时：次按钮按下缩放', tf); }
  // 减少动态效果：只变颜色
  await pg.emulateMedia({ reducedMotion: 'reduce' });
  // 用项目页的「新建学习项目」（次按钮，正常时按下缩到 97%）
  await nav('#/');
  const nb = pg.locator('#new-p'); const rr = await nb.boundingBox(); await pg.mouse.move(rr.x + 10, rr.y + 10); await pg.mouse.down(); await sleep(150);
  const st = await nb.evaluate(el => [getComputedStyle(el).transform, el.classList.contains('is-pressed')]); await pg.mouse.move(rr.x + 10, rr.y + 300, { steps: 3 }); await pg.mouse.up();
  ok(st[0] === 'none' && st[1], '减少动态效果：按下有按下状态但不缩放', JSON.stringify(st));
  await pg.emulateMedia({ reducedMotion: 'no-preference' });
  ok(errs.length === 0, '没有页面错误', errs.slice(0, 3).join(' | '));
  await b.close();
  console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

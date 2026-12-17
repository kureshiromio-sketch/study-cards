// 运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/press.test.cjs
// 按钮按下反馈（#91）：shared/press.css + shared/press.js，在演示页 tests/integration/press.html 上用触摸模拟测
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8765/';
let pass = 0, fail = 0;
const ok = (id, c, info = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${id}  ${info}`); c ? pass++ : fail++; };
(async () => {
  const b = await chromium.launch();
  const open = async (opts = {}) => {
    const c = await b.newContext({ viewport: { width: opts.w || 390, height: 844 }, hasTouch: true, reducedMotion: opts.reduced ? 'reduce' : 'no-preference' });
    const p = await c.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.addInitScript(() => { Object.defineProperty(navigator, 'vibrate', { value: ms => { (window.__vib ||= []).push(ms); return true; }, configurable: true }); });
    await p.goto(BASE + 'tests/integration/press.html'); await p.waitForFunction(() => window.__ready);
    const cdp = await c.newCDPSession(p);
    // 触摸：按下、移动、松开（用 CDP 发真实的触摸事件，浏览器自己合成 pointer 和 click）
    const center = async sel => { await p.locator(sel).scrollIntoViewIfNeeded(); await p.waitForTimeout(30); const r = await p.locator(sel).boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, r }; };
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
    const state = () => p.evaluate(() => ({ sounds: window.__sounds.slice(), clicks: window.__clicks.slice(), changes: window.__changes.slice(), vib: (window.__vib || []).slice() }));
    const reset = () => p.evaluate(() => { window.__appsfx.length = 0; window.__nchg.length = 0; window.__sounds.length = 0; window.__clicks.length = 0; window.__changes.length = 0; window.__vib = []; });
    return { c, p, errs, center, touch, state, reset };
  };
  const T = await open();
  const { p, center, touch, state, reset } = T;
  const pressed = sel => p.$eval(sel, el => el.classList.contains('is-pressed'));
  const css = (sel, prop) => p.$eval(sel, (el, pr) => getComputedStyle(el)[pr], prop);

  // P01 主按钮：按下立刻有反馈（34ms 内下沉 5px），松开后触发点击、出点击音、震动 10ms
  { const { x, y } = await center('#b-pri'); await reset();
    await touch('touchStart', x, y); await p.waitForTimeout(120);
    const on = await pressed('#b-pri'); const tf = await css('#b-pri', 'transform'); const sh = await css('#b-pri', 'boxShadow'); const du = await css('#b-pri', 'transitionDuration');
    await touch('touchEnd'); await p.waitForTimeout(350);
    const s = await state(); const tf2 = await css('#b-pri', 'transform');
    ok('P01 主按钮按下：过渡时长 34ms，下沉 5px、厚度边消失', on && /^0\.034s/.test(du) && /matrix\(1, 0, 0, 1, 0, (5|4\.9\d*)\)/.test(tf) && /0px 0(\.0\d*)?px 0px/.test(sh), `${tf} | ${sh}`);
    ok('P01 主按钮松开：触发点击、点击音、按下时安卓震动 8ms，弹回原位', s.clicks.includes('b-pri') && s.sounds.join() === 'click' && s.vib.join() === '8' && !(await pressed('#b-pri')) && /matrix\(1, 0, 0, 1, 0, 0\)|none/.test(tf2), JSON.stringify(s) + ' ' + tf2); }

  // P02 按住后手指移出 12px 以外再松开：不触发、不出声、不震动
  { const { x, y, r } = await center('#b-pri'); await reset();
    await touch('touchStart', x, y); await p.waitForTimeout(30);
    await touch('touchMove', x, r.y + r.height + 20); await p.waitForTimeout(30);
    const off = !(await pressed('#b-pri'));
    await touch('touchEnd'); await p.waitForTimeout(100);
    const s = await state();
    ok('P02 滑出 12px 以外：反馈取消，松开不触发、不出声（只有按下时的那一下震动）', off && !s.clicks.length && !s.sounds.length && s.vib.join() === '8', JSON.stringify(s)); }

  // P02b 按住小幅移动：仍算点击；移出 12px 以外再移回来松开：不算（浏览器自己会算，要 press.js 吃掉）。触摸时只要一拖动页面就开始滚动（浏览器发 pointercancel，见 P09），所以 12px 容差只对鼠标、触控笔生效，这里用鼠标测
  { const { x, r } = await center('#b-sec'); await reset();
    await p.mouse.move(x, r.y + r.height / 2); await p.mouse.down(); await p.mouse.move(x, r.y + r.height + 8, { steps: 3 });
    const still = await pressed('#b-sec'); await p.mouse.move(x, r.y + r.height + 20, { steps: 2 }); const off = !(await pressed('#b-sec'));
    await p.mouse.move(x, r.y + r.height / 2, { steps: 2 }); await p.mouse.up(); await p.waitForTimeout(100);
    const s1 = await state(); await reset();
    await p.mouse.move(x, r.y + r.height / 2); await p.mouse.down(); await p.mouse.move(x + 8, r.y + r.height / 2 + 6, { steps: 3 }); await p.mouse.up(); await p.waitForTimeout(100);
    const s = await state();
    ok('P02b 鼠标按住小幅移动：仍算点击；移出 12px 以外取消，移回来松开也不算', still && off && !s1.clicks.length && !s1.sounds.length && s.clicks.includes('b-sec') && s.sounds.join() === 'click', `${still} ${off} ${JSON.stringify(s1)} ${JSON.stringify(s)}`); }

  // P03 次按钮缩小变色、图标按钮缩小加光晕；声音：次按钮点击音，图标轻点音，都不震动
  { const s1 = await center('#b-sec'); await reset();
    await touch('touchStart', s1.x, s1.y); await p.waitForTimeout(100);
    const tf = await css('#b-sec', 'transform'), bg = await css('#b-sec', 'backgroundColor');
    await touch('touchEnd'); await p.waitForTimeout(250);
    const i1 = await center('#b-icon');
    await touch('touchStart', i1.x, i1.y); await p.waitForTimeout(100);
    const tfi = await css('#b-icon', 'transform'), shi = await css('#b-icon', 'boxShadow');
    await touch('touchEnd'); await p.waitForTimeout(250);
    const s = await state();
    ok('P03 次按钮按下：缩到 97%、底色变浅色', /matrix\(0\.97, 0, 0, 0\.97/.test(tf) && bg === 'rgb(234, 244, 255)', `${tf} ${bg}`);
    ok('P03 图标按钮按下：缩到 92%、外圈 6px 光晕', /matrix\(0\.92, 0, 0, 0\.92/.test(tfi) && /6px/.test(shi), `${tfi} ${shi}`);
    ok('P03 声音：次按钮点击音、图标轻点音；按下各震动 8ms', s.sounds.join() === 'click,tap' && s.vib.join() === '8,8', JSON.stringify(s)); }

  // P04 列表行、卡片：按下变色（卡片缩到 98%），松开进入，不出声
  { await reset(); const r1 = await center('#r-1');
    await touch('touchStart', r1.x, r1.y); await p.waitForTimeout(150); const bgr = await css('#r-1', 'backgroundColor'); await touch('touchEnd'); await p.waitForTimeout(250);
    const c1 = await center('#c-1'); await touch('touchStart', c1.x, c1.y); await p.waitForTimeout(150); const tfc = await css('#c-1', 'transform'); await touch('touchEnd'); await p.waitForTimeout(250);
    const s = await state();
    ok('P04 列表行按下变浅色；卡片缩到 98%；两者都触发点击、不出声', bgr === 'rgb(234, 244, 255)' && /matrix\(0\.98, 0, 0, 0\.98/.test(tfc) && s.clicks.includes('r-1') && s.clicks.includes('c-1') && !s.sounds.length, `${bgr} ${tfc} ${JSON.stringify(s)}`); }

  // P05 不能点的：透明度 45%，按下没有反馈、没声音
  { const d = await center('#b-pri-off'); await reset();
    await touch('touchStart', d.x, d.y); await p.waitForTimeout(60); const on = await pressed('#b-pri-off'); await touch('touchEnd'); await p.waitForTimeout(100);
    const s = await state();
    ok('P05 不能点的按钮：透明度 45%，按下无反馈、无声', (await css('#b-pri-off', 'opacity')) === '0.45' && !on && !s.sounds.length && !s.vib.length, JSON.stringify(s)); }

  // P06 开关整行：点文字也切换；开 / 关两种音、震动；派发 change；圆钮按下时拉长到 32px；整行高度 ≥ 48px
  { await reset();
    const lab = await p.locator('#s-zh .press-label').boundingBox();
    await touch('touchStart', lab.x + 5, lab.y + lab.height / 2); await p.waitForTimeout(100);
    const knob = await p.$eval('#s-zh .press-sw', el => getComputedStyle(el, '::after').width), bg = await css('#s-zh', 'backgroundColor');
    await touch('touchEnd'); await p.waitForTimeout(250);
    const on1 = await p.getAttribute('#s-zh', 'aria-checked');
    const sw = await center('#s-zh .press-sw'); await touch('touchStart', sw.x, sw.y); await touch('touchEnd'); await p.waitForTimeout(250);
    const on2 = await p.getAttribute('#s-zh', 'aria-checked'); const s = await state();
    const h = (await p.locator('#s-zh').boundingBox()).height;
    ok('P06 开关行：点文字部分也能切换；再点圆钮切回', on1 === 'true' && on2 === 'false', `${on1} ${on2}`);
    ok('P06 开关行按下：整行变浅色、圆钮拉长到 32px', bg === 'rgb(234, 244, 255)' && knob === '32px', `${bg} ${knob}`);
    ok('P06 开关行：开 / 关两种音、每次切换震动 6ms、派发 change', s.sounds.join() === 'on,off' && s.vib.join() === '6,6' && JSON.stringify(s.changes) === '[["s-zh",true],["s-zh",false]]', JSON.stringify(s));
    ok('P06 开关行高度不小于 48px；role=switch，圆钮 aria-hidden', h >= 48 && (await p.getAttribute('#s-zh', 'role')) === 'switch' && (await p.getAttribute('#s-zh .press-sw', 'aria-hidden')) === 'true', String(h)); }

  // P07 键盘：开关行空格、回车切换
  { await reset(); await p.focus('#s-auto'); await p.keyboard.press(' '); const a = await p.getAttribute('#s-auto', 'aria-checked'); await p.keyboard.press('Enter'); const b2 = await p.getAttribute('#s-auto', 'aria-checked');
    ok('P07 键盘：空格、回车都能切换开关', a === 'false' && b2 === 'true', `${a} ${b2}`); }

  // P08 不能改的开关：点了不变、没声音
  { await reset(); const d = await center('#s-off'); await touch('touchStart', d.x, d.y); await touch('touchEnd'); await p.waitForTimeout(150);
    const s = await state();
    ok('P08 不能改的开关：点了不变、没声音、没有 change', (await p.getAttribute('#s-off', 'aria-checked')) === 'false' && !s.sounds.length && !s.changes.length, JSON.stringify(s)); }

  // P09 页面滚动（触摸取消）：不触发
  { await reset(); const { x, y } = await center('#r-1');
    await touch('touchStart', x, y); await p.waitForTimeout(30); await touch('touchCancel'); await p.waitForTimeout(100);
    const s = await state();
    ok('P09 触摸被取消（开始滚动）：不触发、不出声，反馈消失', !s.clicks.length && !s.sounds.length && !(await pressed('#r-1')), JSON.stringify(s)); }

  // P10 取消之后再正常点同一个按钮：照常触发（不会被上一次的取消吃掉）。拖动会让页面滚动，所以重新取位置
  { let { x, y, r } = await center('#b-sec'); await reset();
    await touch('touchStart', x, y); await touch('touchMove', x, r.y - 30); await touch('touchEnd'); await p.waitForTimeout(300);
    ({ x, y } = await center('#b-sec'));
    await touch('touchStart', x, y); await touch('touchEnd'); await p.waitForTimeout(100);
    const s = await state();
    ok('P10 取消后再点同一个按钮：照常触发一次', s.clicks.filter(c => c === 'b-sec').length === 1 && s.sounds.join() === 'click', JSON.stringify(s)); }

  // P14 原生勾选框做的开关整行：点文字也切换、原生 change 照常、开 / 关音和震动只各一次；role=switch；高度 ≥ 48px；不能改的没反应
  { await reset();
    const lab = await p.locator('#n-a span').boundingBox();
    await touch('touchStart', lab.x + 5, lab.y + lab.height / 2); await p.waitForTimeout(150);
    const pr = await pressed('#n-a'); const knob = await p.$eval('#n-a-box', el => getComputedStyle(el, '::after').width);
    await touch('touchEnd'); await p.waitForTimeout(250);
    const on1 = await p.$eval('#n-a-box', el => el.checked);
    const bx = await center('#n-a-box'); await touch('touchStart', bx.x, bx.y); await touch('touchEnd'); await p.waitForTimeout(250);
    const on2 = await p.$eval('#n-a-box', el => el.checked);
    const off = await center('#n-off'); await touch('touchStart', off.x, off.y); await p.waitForTimeout(80); const offPr = await pressed('#n-off'); await touch('touchEnd'); await p.waitForTimeout(150);
    const s = await state(); const extra = await p.evaluate(() => ({ nchg: window.__nchg.slice() }));
    const h = (await p.locator('#n-a').boundingBox()).height, w = await css('#n-a-box', 'width');
    ok('P14 原生开关整行：点文字切换、再点开关切回，change 照常', on1 === true && on2 === false && JSON.stringify(extra.nchg) === '[true,false]', `${on1} ${on2} ${JSON.stringify(extra)}`);
    ok('P14 原生开关整行：按下整行反馈、圆钮拉长 32px；开 / 关音、震动各一次；不能改的无反馈无声', pr && knob === '32px' && s.sounds.join() === 'on,off' && s.vib.join() === '6,6' && !offPr, `${pr} ${knob} ${JSON.stringify(s)} ${offPr}`);
    ok('P14 原生开关：样子是 48px 宽的开关、整行高度 ≥ 48px、role=switch', w === '48px' && h >= 48 && (await p.getAttribute('#n-a-box', 'role')) === 'switch', `${w} ${h}`); }

  // P15 按选择器自动加 data-press（包括后来加到页面上的）；App 自己的点击音不和 press.js 的重复，行、卡片之后也不发
  { await reset();
    const attrs = await p.evaluate(() => [document.querySelector('#m-big').dataset.press, document.querySelector('#m-late')?.dataset.press, document.querySelector('#plain').dataset.press || '']);
    const m = await center('#m-big'); await touch('touchStart', m.x, m.y); await p.waitForTimeout(120); const sh = await css('#m-big', 'transform'); await touch('touchEnd'); await p.waitForTimeout(300);
    const pl = await center('#plain'); await touch('touchStart', pl.x, pl.y); await touch('touchEnd'); await p.waitForTimeout(250);
    const r1 = await center('#r-1'); await touch('touchStart', r1.x, r1.y); await touch('touchEnd'); await p.waitForTimeout(250);
    const s = await state(); const app = await p.evaluate(() => window.__appsfx.slice());
    ok('P15 按选择器自动加：已有的和后来加的都加上，没匹配的不加', attrs.join() === 'primary,secondary,', attrs.join());
    ok('P15 自动加的主按钮有下沉反馈；App 点击音只在没有 press 出声的按钮上响', /matrix\(1, 0, 0, 1, 0, (5|4\.9\d*)\)/.test(sh) && s.sounds.join() === 'click' && app.join() === 'click', `${sh} ${JSON.stringify(s)} ${JSON.stringify(app)}`); }

  // P17 quiet：有按下反馈，但不出点击音
  { await reset(); const q = await center('#q-btn'); await touch('touchStart', q.x, q.y); await p.waitForTimeout(150); const tf = await css('#q-btn', 'transform'); await touch('touchEnd'); await p.waitForTimeout(250);
    const s = await state(); ok('P17 quiet 选择器：照常缩小，不出点击音', /matrix\(0\.97/.test(tf) && !s.sounds.length && s.clicks.includes('q-btn'), `${tf} ${JSON.stringify(s)}`); }

  // P16 主题没有 --btn-edge（书读、知万物）：厚度边用主色加深，不用海鸥的蓝色
  { const edge = await p.evaluate(() => new Promise(res => { const r = document.documentElement; r.style.cssText = '--btn:initial;--btn-edge:initial;--accent:#c2410c'; setTimeout(() => { const v = getComputedStyle(document.querySelector('#b-pri')).boxShadow; r.style.cssText = ''; res(v); }, 300); }));
    ok('P16 没有 --btn-edge 时厚度边用主色加深', !/rgb\(15, 82, 186\)/.test(edge) && /rgb\(13[0-9], 4[0-9], [0-9]\)|color\(srgb 0\.5[0-9]* 0\.1[0-9]* 0\.0[0-9]*\)/.test(edge), edge); }
  ok('P11 没有脚本错误', !T.errs.length, T.errs.join(' | '));
  await T.c.close();

  // P12 系统「减少动态效果」：只变颜色，不位移、不缩放、不做过渡
  { const R = await open({ reduced: true });
    const m = await R.center('#b-pri'); await R.touch('touchStart', m.x, m.y); await R.p.waitForTimeout(20);
    const tf = await R.p.$eval('#b-pri', el => getComputedStyle(el).transform), fl = await R.p.$eval('#b-pri', el => getComputedStyle(el).filter), tr = await R.p.$eval('#b-pri', el => getComputedStyle(el).transitionDuration);
    await R.touch('touchEnd');
    const s1 = await R.center('#b-sec'); await R.touch('touchStart', s1.x, s1.y); await R.p.waitForTimeout(20);
    const tfs = await R.p.$eval('#b-sec', el => getComputedStyle(el).transform), bgs = await R.p.$eval('#b-sec', el => getComputedStyle(el).backgroundColor);
    await R.touch('touchEnd'); await R.p.waitForTimeout(30); const an = await R.p.$eval('#b-sec', el => getComputedStyle(el).animationName);
    ok('P12 减少动态效果：松手不回弹', an === 'none', an);
    ok('P12 减少动态效果：主按钮不下沉、只变暗，没有过渡', (tf === 'none' || /matrix\(1, 0, 0, 1, 0, 0\)/.test(tf)) && /brightness/.test(fl) && /^0s/.test(tr), `${tf} ${fl} ${tr}`);
    ok('P12 减少动态效果：次按钮不缩放、只变色', (tfs === 'none' || /matrix\(1, 0, 0, 1, 0, 0\)/.test(tfs)) && bgs === 'rgb(234, 244, 255)', `${tfs} ${bgs}`);
    await R.c.close(); }

  // P18 松手回弹（#128）：主、次、图标按钮松开后 scale .98 → 1.02 → 1（280ms）；滑出取消的不回弹；列表行不回弹
  { const R = await open(); const { p, center, touch } = R;
    const tap = async sel => { const { x, y } = await center(sel); await touch('touchStart', x, y); await p.waitForTimeout(100); await touch('touchEnd'); await p.waitForTimeout(40); return p.$eval(sel, el => [el.classList.contains('is-released'), getComputedStyle(el).animationName, getComputedStyle(el).animationDuration]); };
    const a = await tap('#b-pri'), b2 = await tap('#b-sec'), c2 = await tap('#b-icon');
    await p.waitForTimeout(400); const gone = await p.$eval('#b-sec', el => el.classList.contains('is-released'));
    const { x, y } = await center('#b-sec'); await touch('touchStart', x, y); await p.waitForTimeout(60); await touch('touchMove', x + 80, y + 80); await touch('touchEnd'); await p.waitForTimeout(40);
    const cancelled = await p.$eval('#b-sec', el => el.classList.contains('is-released'));
    ok('P18 松手回弹：主、次、图标按钮 280ms 回弹，结束后去掉；滑出取消的不回弹', [a, b2, c2].every(v => v[0] && v[1] === 'press-bounce' && v[2] === '0.28s') && !gone && !cancelled, JSON.stringify([a, b2, c2, gone, cancelled]));
    await R.c.close(); }

  // P13 320 宽、小狗主题、深色：颜色跟主题变量走
  { const R = await open({ w: 320 });
    await R.p.evaluate(() => { document.documentElement.dataset.skin = 'dog'; });
    const m = await R.center('#b-pri'); await R.p.waitForTimeout(300); const sh = await R.p.$eval('#b-pri', el => getComputedStyle(el).boxShadow);
    await R.p.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    const s1 = await R.center('#b-sec'); await R.touch('touchStart', s1.x, s1.y); await R.p.waitForTimeout(100);
    const bg = await R.p.$eval('#b-sec', el => getComputedStyle(el).backgroundColor); await R.touch('touchEnd');
    ok('P13 小狗主题厚度边用小狗的颜色；深色模式按下浅色用深色值', /rgb\(30, 111, 208\)/.test(sh) && bg === 'rgb(20, 58, 128)', `${sh} ${bg}`);
    await R.c.close(); }

  console.log(`SUMMARY {"PASS":${pass},"FAIL":${fail}}`);
  await b.close(); process.exit(fail ? 1 : 0);
})();

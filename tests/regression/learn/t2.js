// 来源：知万物线程的回归脚本（复制自 /mnt/project-files/知万物/测试/t2.js）。截图写到 /tmp/t/。
// 集成版改动：最后一项原来要求「没登录的另一个标签在本机数据换回账号 A 后显示 A 的项目」，
// 这正是 INT-05 要堵的泄露（未认证不可显示账号数据），改为要求该标签保持锁定、不显示。
const { chromium } = require('playwright');
require('fs').mkdirSync('/tmp/t', { recursive: true });
const ROOT = process.env.BASE || 'http://localhost:8765/';
const B = ROOT + 'learn/';
const log = (...a) => console.log(...a);
let fails = 0; const ok = (c, m) => { if (!c) { fails++; log('FAIL', m); } else log('ok  ', m); };
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 820 } });
  const pg = await ctx.newPage(); await pg.clock.install();
  const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const idb = (fn) => pg.evaluate(fn);
  const getItem = id => pg.evaluate(id => new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { const g = q.result.transaction('items').objectStore('items').get(id); g.onsuccess = () => r(g.result); }; }), id);
  const W = async ms => { await pg.clock.runFor(ms); await pg.waitForTimeout(Math.min(ms, 400)); };
  await pg.goto(B); await W(500);
  await pg.click('#demo'); await W(500);
  ok(await pg.evaluate(() => location.hash) === '#/p/lp-demo-boki3', 'demo added -> project page');
  await pg.screenshot({ path: '/tmp/t/a-proj.png', fullPage: true });
  // B03: enter chapter 3 times
  const C1 = '#/c/lp-demo-boki3/lc_lp-demo-boki3_c1';
  for (let i = 0; i < 3; i++) { await pg.goto(B + '#/'); await W(100); await pg.goto(B + C1); await W(200); }
  await pg.click('#k-lk_lp-demo-boki3_c1-k1 .opt >> nth=0'); await W(300);
  await W(9000);
  let st;
  const pr = (await getItem('p_lq_lp-demo-boki3_q1')).data;
  ok(pr.wrong === 1 && pr.right === 0 && pr.inBook && pr.src === 'zw', 'B03 answer counted once (shared prog): ' + JSON.stringify(pr));
  { const o = await ctx.newPage(); await o.goto(ROOT + '#/wrong'); await o.waitForTimeout(900);
    ok(await o.locator('text=知万物 · 示例').count() === 1, 'old app wrong book shows zhiwanwu group');
    await o.screenshot({ path: '/tmp/t/m-oldwrong.png', fullPage: true });
    await o.click('[data-out^="p_lq_"]'); await o.waitForTimeout(500); await o.close();
    await pg.goto(B + '#/wrong/lp-demo-boki3'); await W(400);
    ok(await pg.locator('.res').count() === 0, 'removed in old app -> gone from zhiwanwu wrong book');
    await pg.click('[data-f=all]'); await W(300); ok(await pg.locator('.res').count() === 1, 'still in all-wrong history'); await pg.click('[data-f=open]'); await W(200); }
  // B10 persisted mini
  await pg.goto(B + '#/'); await W(100); await pg.goto(B + C1); await W(300);
  ok(await pg.locator('#k-lk_lp-demo-boki3_c1-k1 .verdict').count() === 1, 'B10 mini answer shown after re-enter');
  await pg.screenshot({ path: '/tmp/t/b-chap.png', fullPage: true });
  await pg.click('#redo-mini'); await W(300);
  ok(await pg.locator('#k-lk_lp-demo-boki3_c1-k1 .verdict').count() === 0, 'redo mini clears');
  // practice c1: answer 1
  await pg.goto(B + '#/prac/lp-demo-boki3/lc_lp-demo-boki3_c1'); await W(300);
  await pg.click('.opt >> nth=2'); await W(100); await pg.click('#next'); await W(200);
  ok(await pg.evaluate(() => !!localStorage.getItem('zw_prac_lp-demo-boki3_lc_lp-demo-boki3_c1')), 'practice state saved');
  // B16: edit practice: delete first question, re-enter
  await pg.goto(B + '#/ce/lp-demo-boki3/lc_lp-demo-boki3_c1'); await W(300);
  await pg.screenshot({ path: '/tmp/t/c-pracedit.png', fullPage: true });
  await pg.click('.qform >> nth=0 >> .f-del'); await W(100); await pg.click('#save'); await W(500);
  await pg.goto(B + '#/prac/lp-demo-boki3/lc_lp-demo-boki3_c1'); await W(300);
  ok((await pg.textContent('.q-meta')).includes('1/2'), 'B16 practice restarted with 2 q: ' + await pg.textContent('.q-meta'));
  // B11 editor guard + draft
  await pg.goto(B + '#/k/lp-demo-boki3/lk_lp-demo-boki3_c1-k2'); await W(300);
  await pg.fill('[data-field=title]', '借方和贷方（改）'); await W(100);
  await pg.click('#back'); await W(300);
  ok(await pg.locator('.ui-mask:not(.ui-out) .zw-ask').count() === 1, 'B11 leave guard shown');
  await pg.click('.ui-mask:not(.ui-out) .zw-ask .c'); await W(200);
  ok((await pg.evaluate(() => location.hash)).startsWith('#/k/'), 'stayed on editor');
  const memTitle = await pg.evaluate(() => 1);
  await pg.click('#back'); await W(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await W(300);
  ok((await getItem('lk_lp-demo-boki3_c1-k2')).data.title === '借方和贷方', 'B11 original untouched after leaving');
  await pg.goto(B + '#/k/lp-demo-boki3/lk_lp-demo-boki3_c1-k2'); await W(300);
  ok(await pg.inputValue('[data-field=title]') === '借方和贷方（改）', 'draft restored');
  // change question type to multi and save with bad answer
  await pg.selectOption('.qform >> nth=0 >> .f-type', 'choice'); await W(200);
  await pg.screenshot({ path: '/tmp/t/d-edit.png', fullPage: true });
  await pg.click('#save'); await W(300);
  ok((await pg.textContent('#ferr')).length > 0, 'validation error shown: ' + (await pg.textContent('#ferr')).slice(0, 60));
  await pg.click('#cancel'); await W(300);
  // B08 reset
  await pg.goto(B + '#/pm/lp-demo-boki3'); await W(300);
  await pg.screenshot({ path: '/tmp/t/e-menu.png', fullPage: true });
  await pg.click('#reset'); await W(100); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await W(300);
  ok(!(await pg.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('zw_prac_lp-demo')))), 'B08 practice cache cleared');
  // Exam B12/B13/B04/B05/B09
  await pg.goto(B + '#/exam/lp-demo-boki3'); await W(300);
  ok(await pg.inputValue('#count') === '10', 'B12 default count applied: ' + await pg.inputValue('#count'));
  await pg.fill('#count', '3'); await pg.fill('#mins', '1');
  await pg.click('#start'); await W(300);
  await pg.screenshot({ path: '/tmp/t/f-exam.png' });
  const before = await pg.textContent('#es-ans');
  const opt = await pg.$('#qwrap .opt'); if (opt) await opt.click(); else { const t = await pg.$('#qwrap input, #qwrap textarea'); await t.fill('38000'); }
  await W(100);
  ok(await pg.textContent('#es-ans') === '1' && before === '0', 'B13 answered count updates instantly');
  await pg.goto(B + '#/exam/lp-demo-boki3/sheet'); await W(300);
  await pg.screenshot({ path: '/tmp/t/g-sheet.png' });
  await pg.click('#submit'); await W(200);
  ok(await pg.locator('.ui-mask:not(.ui-out) .zw-ask').count() === 1, 'confirm open');
  await W(62000);
  ok((await pg.evaluate(() => location.hash)).endsWith('/result'), 'B04 auto-submitted on sheet page');
  ok(await pg.locator('.ui-mask:not(.ui-out) .zw-ask').count() === 0, 'B05 confirm closed on auto submit');
  st = (await getItem('lst_lp-demo-boki3')).data;
  ok(st.exams.length === 1, 'B05 one exam record: ' + st.exams.length);
  await pg.screenshot({ path: '/tmp/t/h-result.png', fullPage: true });
  // B09 snapshot: delete chapter 2 then open history
  const exId = st.exams[0].id;
  await pg.goto(B + '#/pm/lp-demo-boki3'); await W(300);
  await pg.click('[data-del] >> nth=1'); await W(100); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await W(300);
  await pg.click('[data-del] >> nth=0'); await W(100); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await W(300);
  await pg.goto(B + '#/exam/lp-demo-boki3/h/' + exId); await W(300);
  ok(await pg.locator('.res').count() === 3, 'B09 history shows 3 questions after content deleted');
  // Import tests
  const imp = async (obj, pid) => { await pg.goto(B + '#/'); await W(100); await pg.goto(B + '#/import' + (pid ? '/' + pid : '')); await pg.screenshot({path:'/tmp/t/dbg.png'}); await W(200); await pg.fill('#txt', typeof obj === 'string' ? obj : JSON.stringify(obj)); await pg.click('#check'); await W(200); return pg.textContent('#out'); };
  let out = await imp({ name: 'X', chapters: [{ title: 'a', points: [{ title: 'p', quiz: [{ type: 'choice', q: 'x', options: ['1', '2'], answer: '⑥' }, { type: 'choice', q: 'y', options: '12', answer: 'A' }, { type: 'choice', q: 'z', options: ['1','2'], answer: 1.5 }] }] }] });
  ok(/发现 3 处错误/.test(out), 'B07 invalid answers/options rejected: ' + out.slice(0, 120));
  out = await imp({ name: 'X', chapters: [{ id: 'c', title: 'a' }, { id: 'c', title: 'b' }] });
  ok(/重复/.test(out), 'B01 duplicate chapter ids rejected');
  // B15 template import
  await pg.goto(B + '#/import'); await W(200); await pg.click('#tpl-use'); await pg.click('#check'); await W(200);
  ok(await pg.locator('#imp-go').count() === 1, 'B15 template valid');
  // B06 + types
  const T = { name: '题型测试', qtypes: [{ id: 'f', name: '填空', ui: 'fill' }, { id: 'm', name: '多选', ui: 'multi' }, { id: 'n', name: '数值', ui: 'num' }, { id: 'j', name: '仕訳', ui: 'journal' }, { id: 'e', name: '论述', ui: 'essay' }, { id: 'fe', name: '填空精确', ui: 'fill', match: 'exact' }],
    chapters: [{ id: 'c1', title: '一', points: [{ id: 'k1', title: '公式与代码', body: '公式 $a^2+b^2=c^2$\n\n```js\nconst x = 1;\n```\n\n$$\\frac{1}{2}$$', quiz: [
      { id: 'f1', type: 'f', q: '1/2 写成分数', answer: '1/2' },
      { id: 'm1', type: 'm', q: '多选', options: ['甲', '乙', '丙'], answer: ['A', 'C'], partial: true },
      { id: 'n1', type: 'n', q: '数值', answer: 100, tol: 0.5, unit: '円' },
      { id: 'j1', type: 'j', q: '分录', answer: { debit: [{ acct: '仕入', amt: 1000 }], credit: [{ acct: '現金', amt: 1000 }] } },
      { id: 'e1', type: 'e', q: '论述', answer: '参考', rubric: ['要点一', '要点二'] },
      { id: 'x1', type: 'fe', q: 'Case', answer: 'Abc' } ] }] }] };
  out = await imp(T); await pg.click('#imp-go'); await W(400);
  const tpid = (await pg.evaluate(() => location.hash)).split('/')[2];
  // B01: import second project with SAME chapter/point ids — first must be unaffected
  out = await imp({ ...T, name: '另一个' }); await pg.click('#imp-go'); await W(400);
  const p1c = await getItem(`lc_${tpid}_c1`);
  ok(p1c && p1c.data.projectId === tpid && !p1c.deleted, 'B01 first project chapter intact after importing same ids');
  await pg.goto(B + `#/c/${tpid}/lc_${tpid}_c1`); await W(1500);
  ok(await pg.locator('.katex').count() >= 2, 'formula rendered: ' + await pg.locator('.katex').count());
  // fill 1 -> wrong, 1/2 -> right
  const box = id => `.qbox[data-qid="${id}"]`;
  // 1.04a 起小练习一题一张卡：答完一题点 › 换下一张
  const nextMini = async () => { await pg.click('.mini-quiz [data-mn="1"]'); await W(100); };
  await pg.fill(box('f1') + ' .a-text', '1'); await pg.click(box('f1') + ' .q-submit'); await W(100);
  ok(await pg.locator(box('f1') + ' .verdict.bad').count() === 1, 'B06 "1" not accepted for 1/2');
  await nextMini();
  await pg.click(box('m1') + ' [data-multi="0"]'); await pg.click(box('m1') + ' .q-submit'); await W(100);
  ok((await pg.textContent(box('m1') + ' .verdict')).includes('50%'), 'multi partial 50%');
  await nextMini();
  await pg.fill(box('n1') + ' .a-text', '100.3'); await pg.click(box('n1') + ' .q-submit'); await W(100);
  ok(await pg.locator(box('n1') + ' .verdict.ok').count() === 1, 'num tolerance');
  await nextMini();
  await pg.fill(box('j1') + ' [data-side=debit][data-f=acct]', '仕入'); await pg.fill(box('j1') + ' [data-side=debit][data-f=amt]', '1,000');
  await pg.fill(box('j1') + ' [data-side=credit][data-f=acct]', '現金'); await pg.fill(box('j1') + ' [data-side=credit][data-f=amt]', '1000');
  await pg.click(box('j1') + ' .q-submit'); await W(100);
  ok(await pg.locator(box('j1') + ' .verdict.ok').count() === 1, 'journal graded');
  await nextMini();
  await pg.fill(box('e1') + ' .a-essay', '我的答案'); await pg.click(box('e1') + ' .q-submit'); await W(100);
  await pg.check(box('e1') + ' [data-r="0"]'); await pg.click(box('e1') + ' .rubric-go'); await W(100);
  ok((await pg.textContent(box('e1') + ' .verdict')).includes('50%'), 'essay rubric self-grade 50%');
  await nextMini();
  await pg.fill(box('x1') + ' .a-text', 'abc'); await pg.click(box('x1') + ' .q-submit'); await W(100);
  ok(await pg.locator(box('x1') + ' .verdict.bad').count() === 1, 'B14 exact match case-sensitive');
  await pg.screenshot({ path: '/tmp/t/i-types.png', fullPage: true });
  // update preview diff
  const T2 = JSON.parse(JSON.stringify(T)); T2.chapters.push({ id: 'c2', title: '二' }); T2.chapters[0].points[0].title = '改';
  out = await imp(T2, tpid);
  ok(/新增/.test(out) && /修改/.test(out), 'update preview diff');
  await pg.screenshot({ path: '/tmp/t/j-preview.png' });
  // wrong book
  await pg.goto(B + `#/wrong/${tpid}`); await W(300);
  ok(await pg.locator('.res').count() >= 2, 'wrong book lists');
  await pg.screenshot({ path: '/tmp/t/k-wrong.png', fullPage: true });
  await pg.click('#drill'); await W(300);
  ok((await pg.evaluate(() => location.hash)).endsWith('/wrong'), 'drill wrong practice');
  // home
  await pg.goto(B + '#/'); await W(300);
  await pg.screenshot({ path: '/tmp/t/l-home.png', fullPage: true });
  // B17 multi-tab
  const pg2 = await ctx.newPage(); await pg2.goto(B + '#/'); await pg2.waitForTimeout(800);
  const n0 = await pg2.locator('.proj').count();
  await pg.goto(B + '#/import'); await W(200); await pg.click('#tpl-use'); await pg.click('#check'); await W(100); await pg.click('#imp-go'); await W(300);
  await pg2.waitForTimeout(800);
  ok(await pg2.locator('.proj').count() === n0 + 1, `B17 other tab sees new project (${n0} -> ${await pg2.locator('.proj').count()})`);
  // old app in tab also loads and receives
  const pg3 = await ctx.newPage(); const e3 = []; pg3.on('pageerror', e => e3.push(e.message));
  await pg3.goto(ROOT + '#/settings'); await pg3.waitForTimeout(1000);
  ok(e3.length === 0 && await pg3.locator('text=知万物').count() === 0, 'old app OK, no shortcut to 知万物 ' + e3.join());
  // B02 owner logic via module
  const r = await pg3.evaluate(async () => {
    const g = await import('/shared/db-guard.js');
    const db = await new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => r(q.result); });
    const count = () => new Promise(r => { const c = db.transaction('items').objectStore('items').count(); c.onsuccess = () => r(c.result); });
    const a = await g.ensureOwner(db, 'userA', { confirmClaim: async () => true }); const n1 = await count();
    const a2 = await g.ensureOwner(db, 'userA'); const b = await g.ensureOwner(db, 'userB'); const n2 = await count();
    return { a, a2, b, n1, n2 };
  });
  ok(r.a === true && r.a2 === false && r.b === true && r.n1 > 0 && r.n2 === 0, 'B02 owner switch wipes local: ' + JSON.stringify(r));
  await pg.waitForTimeout(500);
  ok(await pg2.evaluate(() => document.querySelectorAll('.proj').length) === 0, 'other tab cleared after wipe');
  const n3 = await pg3.evaluate(async () => { const g = await import('/shared/db-guard.js'); const db = await new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => r(q.result); }); await g.ensureOwner(db, 'userA'); return new Promise(r => { const c = db.transaction('items').objectStore('items').count(); c.onsuccess = () => r(c.result); }); });
  await pg.waitForTimeout(500);
  ok(n3 === r.n1 && await pg2.evaluate(() => document.querySelectorAll('.proj').length) === 0, 'stash restored on re-login; other tab without a session stays locked (' + n3 + ')');
  log('ERRORS', errs.concat(e3));
  log('FAILS', fails);
  await b.close();
  process.exit(fails ? 1 : 0); // 有失败时退出码非零（第四轮自审）
})().catch(e => { console.error(e); process.exit(1); });

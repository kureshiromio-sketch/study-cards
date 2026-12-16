// 运行：在仓库根目录 python3 -m http.server 8765，然后 node wordgo/tests/ui.test.cjs（需要 Playwright）
// 单词go 界面测试：模拟 AI（不发真实请求），Supabase 用假服务器（不连真实数据库）。
// AI 必须登录、经云端代理（shared/ai.js）：预先登录 a@test，服务器上放好密钥；「服务商」的回答由代理调用下面的 sb.aiRoute
const { chromium } = require('playwright');
const fake = require('../../tests/integration/fake-supabase.cjs');
const UID = '11111111-1111-4111-8111-111111111111';
const BASE = 'http://localhost:8765/wordgo/';
const results = []; const ok = (n, c, i = '') => { results.push({ n, c, i }); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}  ${i}`); };
const BANDS = [[1, 500], [501, 1000], [1001, 2000], [2001, 3000], [3001, 4000], [4001, 5000], [5001, 6000], [6001, 8000], [8001, 10000], [10001, 12000], [12001, 15000], [15001, 20000], [20001, 25000], [25001, 30000]];
const wgt = (maxRank) => ({ est: maxRank, lo: maxRank - 300, hi: maxRank + 300, quality: 'ok', bands: BANDS.map(([a, b]) => ({ a, b, N: 1, n: 4, k: b <= maxRank ? 4 : 0, p: b <= maxRank ? 1 : 0, tested: true })), yes: [], no: [], at: 1 });
const item = (kind, id, data) => ({ id, kind, data, updated_at: Date.now(), deleted: false, dirty: true });
const TPL = ['I want to {w} it now.', 'We can {w} this today.', 'They will {w} that again.', 'You should {w} more often.', 'She did not {w} it then.'];
let browser;
async function ctx(opts = {}) {
  const c = await browser.newContext({ viewport: opts.mobile ? { width: opts.mobile, height: 780 } : { width: 400, height: 860 }, ...(opts.mobile ? { isMobile: true, hasTouch: true } : {}), serviceWorkers: opts.sw ? 'allow' : 'block' }); // mobile：手机模式 + 真实触摸（R55-6、R55-7 只在这种模式下出现）
  const st = { calls: 0, noteCalls: 0, trCalls: 0, mode: opts.mode || 'normal', bodies: [], hold: null };
  const sb = fake.createState(); await fake.install(c, sb);
  if (!opts.noKey) sb.aiKey('a@test', 'openai', 'sk-test-server-key');
  st.sb = sb;
  // 机器翻译（云端代理 /translate）：st.trMode = 'ok' | '404' | '503' | 'limit'；不设时交给假服务器（没有翻译密钥 → 不可用）
  st.mtCalls = 0;
  await c.route(/\/functions\/v1\/ai-proxy\/translate$/, async r => {
    if (!st.trMode) return r.fallback();
    st.mtCalls++;
    const cors = { 'access-control-allow-origin': '*' };
    if (st.trMode === '404') return r.fulfill({ status: 404, headers: cors, contentType: 'application/json', body: '{"code":"NOT_FOUND","message":"Requested function was not found"}' });
    if (st.trMode === '503') return r.fulfill({ status: 503, headers: cors, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"翻译服务暂不可用"}}' });
    if (st.trMode === 'limit') return r.fulfill({ status: 429, headers: cors, contentType: 'application/json', body: '{"error":{"code":"limit","reason":"chars","message":"已达到每日翻译上限（200000 字符）"}}' });
    const q = JSON.parse(r.request().postData()).q;
    return r.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ translations: q.map(t => '机：' + t) }) });
  });
  await c.route(/api\.(openai|anthropic)\.com/, r => { st.direct = (st.direct || 0) + 1; r.fulfill({ status: 500, body: 'direct AI request blocked' }); });
  sb.aiRoute = async r => {
    if (st.holdAny) { const u0 = JSON.parse(r.request().postData()).messages[1].content; (st.held ||= []).push(u0.includes('"ety"') ? 'note' : u0.startsWith('Translate each sentence') ? 'tr' : 'sent'); await st.holdAny; } // 所有 AI 请求（例句、单词解析、译文）都等它（#60 晚到结果测试）
    const body = JSON.parse(r.request().postData());
    const u = body.messages[1].content; const words = [...u.matchAll(/^\d+\. (.+?)(?: — | \(|$)/gm)].map(m => m[1].trim());
    if (u.includes('"ety"')) { // 单词解析请求：单独计数，不算进例句请求次数
      st.noteCalls++;
      const items = words.map(w => ({ word: w, ety: st.noteEty ?? `${w} 的词源`, root: st.noteRoot ?? `${w} 的词根`, mem: `${w} 的记忆方法` }));
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 50, completion_tokens: 30 } }) });
    }
    if (u.startsWith('Translate each sentence')) { // 译文请求（云端还没有机器翻译接口时的退回做法）：单独计数
      st.trCalls++;
      if (st.trFail) return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"upstream down"}}' });
      const t = [...u.matchAll(/^\d+\. (.+)$/gm)].map(m => '译：' + m[1]);
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ t }) } }], usage: { prompt_tokens: 20, completion_tokens: 20 } }) });
    }
    st.calls++; st.bodies.push(body);
    if (st.hold) await st.hold;
    if (st.sentFn) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(st.sentFn(u, body)) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }) }); // 日韩：测试自己给回答
    if (st.mode === '429') return r.fulfill({ status: 429, contentType: 'application/json', body: '{"error":{"message":"rate limited"}}' });
    if (st.mode === 'badjson') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: 'not json at all' } }] }) });
    const items = words.map(w => ({ word: w, s: st.mode === 'hard'
      ? [{ en: `The ostentatious philatelist will ${w} quickly.`, m: '意思' }, { en: `A meticulous archivist can ${w} it.`, m: '意思' }]
      : TPL.map((t, i) => ({ en: t.replace('{w}', w), m: `义${i + 1}` })) }));
    if (st.mode === 'normal' && st.calls > 1) items.forEach(x => x.s = x.s.map((s, i) => ({ ...s, en: s.en.replace(/\.$/, ` ${['again', 'here', 'there', 'soon', 'too'][(st.calls + i) % 5]}.`) })));
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }) });
  };
  const p = await c.newPage(); p.errors = []; p.on('pageerror', e => p.errors.push(e.message));
  await p.goto(BASE + 'tests/blank.html');
  await p.evaluate(({ items, meta, ls }) => new Promise(res => {
    for (const [k, v] of Object.entries(ls || {})) localStorage.setItem(k, JSON.stringify(v));
    const r = indexedDB.open('study-cards');
    r.onupgradeneeded = () => { r.result.createObjectStore('items', { keyPath: 'id' }); r.result.createObjectStore('meta'); };
    r.onsuccess = () => { const t = r.result.transaction(['items', 'meta'], 'readwrite'); for (const it of items || []) t.objectStore('items').put(it); for (const [k, v] of Object.entries(meta || {})) t.objectStore('meta').put(v, k); t.oncomplete = () => { r.result.close(); res(); }; };
  }), { items: opts.items, meta: { ...(opts.anon ? {} : { owner: UID, migrated: 3 }), ...(opts.meta || {}) }, ls: { ...(opts.anon ? {} : { 'sb-cymouumznkfprjzrlhlp-auth-token': sb.session('a@test') }), wg_settings: { keyMode: 'inherit', autoSay: false, autoSayV: 1, showEty: false, ...(opts.settings || {}) }, ...(opts.vtIntro ? {} : { wg_vt_intro: { en: 1 } }) } }); // 默认当作看过测试介绍（#120）；要测介绍时传 vtIntro: true
  return { c, p, st };
}
const idbAll = p => p.evaluate(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').getAll(); q.onsuccess = () => res(q.result); }; }));
// 词汇量测试作答一题（#131 起每题有对错反馈、点任意处进下一题、下一题头 300ms 不接受点击）：等到新题，点选项，再点一下屏幕进下一题
const tAns = async (p, sel) => { await p.waitForSelector('.test-card:not([data-done]), .est-big, #t-again', { timeout: 20000 }); if (!(await p.$('.test-card:not([data-done])'))) return false; await p.waitForTimeout(320); await p.click(sel); await p.waitForTimeout(30); await p.evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))); return true; };
const base = (extra = [], daily = 3, book = 'tag:cet4') => [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book, daily, qtypes: { choice: false, rate: true }, maxExtra: 0 }), ...extra];
// 学习段（每词一张卡）：一直点「下一个 / 开始练习」到刷题段
async function toQuiz(p) { await p.waitForSelector('#st-next, #qbox button, .done-big', { timeout: 20000 }); while (await p.$('#st-next')) { await p.click('#st-next'); await p.waitForTimeout(20); } }
// 例句栏默认收起：点眼睛展开（释义和译文）。sel 限定卡片
async function openEyes(p, sel = '.study-card') { for (const b of await p.$$(`${sel} .all-sents .s-eye[aria-expanded="false"]`)) await b.click(); }
async function answer(p, g) { await toQuiz(p); await p.waitForSelector('#qbox button[data-g]', { timeout: 20000 }); await p.click(`#qbox button[data-g="${g}"]`); await p.waitForSelector('#next'); }
const callsFor = (st, w) => st.bodies.filter(b => new RegExp(`^\\d+\\. ${w}(?: — | \\(|$)`, 'm').test(b.messages[1].content)).length;
const swipe = (p, dx) => p.evaluate(dx => { const el = document.querySelector('.word-card') || document.querySelector('#view'); const r = el.getBoundingClientRect(); const x0 = r.left + r.width / 2, y = r.top + 40;
  const mk = x => new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
  el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [mk(x0)], changedTouches: [mk(x0)] }));
  el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [mk(x0 + dx)] })); }, dx);

(async () => {
  // T15 测试做到一半刷新：从头开始（T-30 不保留进度）；背单词做到一半刷新：能接着做
  { const { c, p } = await ctx({ items: [] });
    await p.goto(BASE + '#/test/adv'); await p.waitForSelector('.test-card .opt', { timeout: 20000 });
    for (let i = 0; i < 6; i++) await tAns(p, '.test-card button[data-o="3"]');
    await p.reload(); await p.waitForSelector('.test-card .opt', { timeout: 20000 });
    ok('T15 测试刷新后从头开始：不问是否继续，进度为 0', !(await p.$('.menu')) && await p.evaluate(() => document.querySelector('.progress div').style.width) === '0%');
    await c.close(); }
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#st-next'); await p.click('#st-next'); await p.waitForFunction(() => /2 \/ 3/.test(document.querySelector('.meta-row')?.textContent || ''));
    await p.reload(); await p.waitForSelector('#st-next');
    ok('T15 学习段刷新后停在同一张卡（2 / 3）', /2 \/ 3/.test(await p.textContent('.meta-row')), await p.textContent('.meta-row'));
    await answer(p, 3); await p.click('#next'); await p.waitForSelector('#qbox button[data-g]');
    await p.goto(BASE); await p.reload(); await p.waitForSelector('#go-learn');
    const t = await p.textContent('#view');
    ok('T15 刷题段刷新后：首页显示「继续学习（剩余 2）」', /继续学习（剩余 2）/.test(t));
    const progs = (await idbAll(p)).filter(x => x.kind === 'wgw').length;
    await p.click('#go-learn'); await answer(p, 3); await p.click('#next');
    ok('T15 接着背不重复计分（进度记录 1→2 条），也不再回到学习段', progs === 1 && (await idbAll(p)).filter(x => x.kind === 'wgw').length === 2);
    await c.close(); }

  // T93 词汇量测试介绍（#120）：英语第一次点「词汇量测试」直接打开 6 页介绍；按钮和真实触摸横滑翻页、只出翻页音；跳过；最后一页直接开始测试；之后直接进选择页、底部可再打开；系统返回只关介绍；日语不出
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' }, mobile: 390, vtIntro: true });
    const cdp = await c.newCDPSession(p);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    const cur = () => p.evaluate(() => { const sl = [...document.querySelectorAll('#vt-intro .vti-slide')]; const i = sl.findIndex(x => x.classList.contains('cur')); return { i, h: sl[i]?.querySelector('h2').textContent, n: sl.length, dots: document.querySelectorAll('#vt-intro .vti-dots i').length }; });
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.click('.est-card a[href="#/test"]');
    await p.waitForSelector('#vt-intro.on'); await p.waitForTimeout(450);
    const c0 = await cur();
    ok('T93 第一次点「词汇量测试」：直接打开测试介绍第 1 页「测试方法」，共 6 页，右上有「跳过」', c0.i === 0 && c0.h === '测试方法' && c0.n === 6 && c0.dots === 6 && (await p.textContent('#vi-skip')) === '跳过' && (await p.isDisabled('#vi-prev')), JSON.stringify(c0));
    await p.screenshot({ path: '/tmp/wordgo-vti-1.png' });
    await p.evaluate(() => { window.__sfx = []; });
    await p.tap('#vi-next'); await p.waitForTimeout(500);
    const c1 = await cur(), s1 = await p.evaluate(() => window.__sfx.slice());
    ok('T93 「下一页」翻到第 2 页「按词族计数」，只出翻页「刷刷」声、不出按钮声（#128 例外）', c1.i === 1 && c1.h === '按词族计数' && s1.includes('page') && !s1.includes('click') && !s1.includes('tap'), JSON.stringify({ c1, s1 }));
    const vb = await (await p.$('#vi-vp')).boundingBox(); const y = vb.y + vb.height / 2;
    await touch('touchStart', vb.x + vb.width * 0.8, y); for (let k = 1; k <= 8; k++) { await touch('touchMove', vb.x + vb.width * (0.8 - k * 0.06), y); await p.waitForTimeout(16); } await touch('touchEnd'); await p.waitForTimeout(500);
    const c2 = await cur();
    ok('T93 手指向左滑：翻到第 3 页「自适应出题」', c2.i === 2 && c2.h === '自适应出题', JSON.stringify(c2));
    await touch('touchStart', vb.x + vb.width * 0.5, y); for (let k = 1; k <= 4; k++) { await touch('touchMove', vb.x + vb.width * (0.5 - k * 0.03), y); await p.waitForTimeout(16); } await touch('touchEnd'); await p.waitForTimeout(500);
    ok('T93 滑得不够远（12%）：弹回原页', (await cur()).i === 2);
    for (let k = 0; k < 3; k++) { await p.tap('#vi-next'); await p.waitForTimeout(450); }
    const c5 = await cur();
    const last = await p.evaluate(() => ({ next: getComputedStyle(document.querySelector('#vi-next')).visibility, picks: [...document.querySelectorAll('#vt-intro .vti-slide.cur [data-m]')].map(b => b.textContent) }));
    await p.screenshot({ path: '/tmp/wordgo-vti-6.png' });
    ok('T93 最后一页「开始测试」：「下一页」隐藏，直接给「开始基础测试」「开始进阶测试」', c5.i === 5 && c5.h === '开始测试' && last.next === 'hidden' && last.picks.join() === '开始基础测试,开始进阶测试', JSON.stringify({ c5, last }));
    await p.goBack(); await p.waitForTimeout(500);
    ok('T93 介绍开着按系统返回：只关介绍，留在测试选择页', !(await p.$('#vt-intro')) && (await p.evaluate(() => location.hash)) === '#/test' && !!(await p.$('#t-basic')));
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.click('.est-card a[href="#/test"]'); await p.waitForSelector('#t-basic'); await p.waitForTimeout(500);
    const sel = await p.evaluate(() => ({ intro: !!document.querySelector('#vt-intro'), cards: [...document.querySelectorAll('.vt-sel .vti-pick b')].map(x => x.textContent), re: document.querySelector('#vt-reintro')?.textContent, title: document.querySelector('#page-title').textContent }));
    ok('T93 第二次点「词汇量测试」：直接进选择页（基础测试、进阶测试），底部「查看测试介绍」', !sel.intro && sel.cards.join() === '基础测试,进阶测试' && sel.re === '查看测试介绍' && sel.title === '词汇量测试', JSON.stringify(sel));
    await p.tap('#vt-reintro'); await p.waitForSelector('#vt-intro.on'); await p.waitForTimeout(450);
    await p.tap('#vi-skip'); await p.waitForTimeout(500);
    ok('T93 「查看测试介绍」可再打开；「跳过」关掉后回到选择页', !(await p.$('#vt-intro')) && !!(await p.$('#t-basic')));
    await p.tap('#vt-reintro'); await p.waitForSelector('#vt-intro.on'); await p.waitForTimeout(450);
    for (let k = 0; k < 5; k++) { await p.tap('#vi-next'); await p.waitForTimeout(420); }
    await p.tap('#vt-intro .vti-slide.cur [data-m="basic"]'); await p.waitForTimeout(800);
    ok('T93 最后一页点「开始基础测试」：关掉介绍，直接进基础测试第 1 题', !(await p.$('#vt-intro')) && (await p.evaluate(() => location.hash)) === '#/test/basic' && !!(await p.$('.test-word')));
    ok('T93 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' }, vtIntro: true, reduce: true });
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.goto(BASE + '#/test'); await p.waitForSelector('#vt-intro.on');
    const r = await p.evaluate(() => ({ still: document.querySelector('#vt-intro').classList.contains('still'), ok: !!document.querySelector('#vt-intro .vti-slide.cur [data-ok].ok') }));
    ok('T93 减少动态效果：介绍直接出现，插图直接显示结果（不做动画）', r.still && r.ok, JSON.stringify(r));
    await c.close(); }
  // T45 Claude：默认会先思考，思考算在 max_tokens 里。请求要放大额度、下拉里的型号带 effort low；只有思考块被截断时加大额度重试一次，仍截断给明确提示；拒绝单独提示
  { const claudeCase = async (model, mode) => {
      const { c, p, st } = await ctx({ items: base([], 1), noKey: true, settings: { showZh: false } }); // 和创始人一样只有 Claude 的密钥
      st.sb.aiKey('a@test', 'claude', 'sk-ant-test-server-key'); st.sb.ai.prefs[UID] = { ...(st.sb.ai.prefs[UID] || {}), provider: 'claude', models: { claude: model } };
      const sent = []; let n = 0;
      st.sb.aiRoute = async r => {
        const body = JSON.parse(r.request().postData()); const u = body.messages[0].content;
        const words = [...u.matchAll(/^\d+\. (.+?)(?: — | \(|$)/gm)].map(m => m[1].trim());
        const usage = { input_tokens: 100, output_tokens: 50 };
        if (/"ety"/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ items: words.map(w => ({ word: w, ety: 'e', root: 'r' })) }) }], stop_reason: 'end_turn', usage }) });
        sent.push(body); n++;
        const m = typeof mode === 'function' ? mode(n) : mode;
        if (m === 'think') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens', usage }) });
        if (m === 'refusal') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: null }, usage }) });
        const items = words.map(w => ({ word: w, s: TPL.map((t, i) => ({ en: t.replace('{w}', w), m: `义${i + 1}`, p: 'v' })) }));
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ items }) }], stop_reason: 'end_turn', usage }) });
      };
      // 老用户：本机已有 AI 设置缓存（服务商 Claude）。首次打开、设置还没读到时按默认服务商处理，和这次要测的无关
      await p.evaluate(([uid, model]) => localStorage.setItem('ai_cache', JSON.stringify({ uid, provider: 'claude', models: { claude: model }, daily_requests: 2000, hourly_requests: 400, daily_tokens: 0, hasPrefs: true, keys: { claude: { last4: 'tkey', base: '', len: 22 } } })), [UID, model]);
      await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
      await p.waitForFunction(() => { const t = document.querySelector('.study-card .all-sents')?.textContent || ''; return document.querySelectorAll('.study-card .all-sents .s').length >= 3 || /失败|拒绝|截断/.test(t); }, null, { timeout: 30000 }).catch(() => {});
      const w = (await p.textContent('.study-card .w')).trim();
      const mine = sent.filter(b => new RegExp('^\\d+\\. ' + w + '(?: — | \\(|$)', 'm').test(b.messages[0].content)); // 只看当前词的请求（缓冲区同时在给别的词生成）
      const out = { sent: mine, text: (await p.textContent('.study-card .all-sents')).replace(/\s+/g, ' ').trim(), n: (await p.$$('.study-card .all-sents .s')).length, errors: p.errors };
      await c.close(); return out; };
    let r = await claudeCase('claude-haiku-5-5', 'think');
    const b0 = r.sent[0] || {}, b1 = r.sent[1] || {};
    ok('T45 Claude 下拉型号：请求带 effort low，额度放大到至少 4000', b0.output_config?.effort === 'low' && b0.max_tokens >= 4000, JSON.stringify({ max: b0.max_tokens, oc: b0.output_config }));
    ok('T45 只有思考块、被截断：加大额度重试一次，仍截断时提示「AI 输出超出长度上限」，不再说「未返回内容」', r.sent.length === 2 && b1.max_tokens === b0.max_tokens * 2 && /AI 输出超出长度上限/.test(r.text) && !/未返回内容/.test(r.text), JSON.stringify({ calls: r.sent.length, max: r.sent.map(b => b.max_tokens), text: r.text }));
    r = await claudeCase('claude-haiku-5-5', n => (n === 1 ? 'think' : 'ok'));
    ok('T45 第一次被截断、加大额度后正常：例句照常显示', r.n === 3 && r.sent.length === 2, JSON.stringify({ calls: r.sent.length, n: r.n, text: r.text.slice(0, 120) }));
    r = await claudeCase('claude-haiku-5-5', 'refusal');
    ok('T45 AI 拒绝（stop_reason=refusal）：提示「AI 拒绝处理此请求」，不重试', /AI 拒绝处理此请求/.test(r.text) && r.sent.length === 1, JSON.stringify({ calls: r.sent.length, text: r.text }));
    r = await claudeCase('claude-haiku-4-5', 'ok');
    ok('T45 自定义的旧型号：只放大额度，不带 effort', r.n === 3 && !r.sent[0]?.output_config && r.sent[0]?.max_tokens >= 4000, JSON.stringify({ oc: r.sent[0]?.output_config, max: r.sent[0]?.max_tokens, n: r.n, calls: r.sent.length, text: r.text }));
    ok('T45 没有脚本错误', !r.errors.length, r.errors.join(';')); }

  // T40 双主题：海鸥（默认）和小狗；配色、底栏、App 内图标、favicon、manifest 一起换；深色以皇家蓝为底
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off', theme: 'light' } });
    const look = () => p.evaluate(() => { const cs = e => getComputedStyle(document.querySelector(e)); return { skin: document.documentElement.dataset.skin, theme: document.documentElement.dataset.theme, bg: cs('body').backgroundColor, tabs: cs('#tabs').backgroundColor, tabsR: cs('#tabs').borderRadius, tabsB: cs('#tabs').bottom, on: cs('#tabs a.on').color, icon: document.querySelector('link[rel="icon"]').getAttribute('href'), touch: document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'), manifest: document.querySelector('link[rel="manifest"]').getAttribute('href'), tc: document.querySelector('meta[name="theme-color"]').content, btn: document.querySelector('#go-learn') ? cs('#go-learn').backgroundColor : '' }; });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    const g = await look();
    ok('T40 默认主题是海鸥：悬浮深蓝底栏、当前页黄色、主按钮亮蓝', g.skin === 'gull' && g.theme === 'light' && g.tabs === 'rgb(0, 35, 102)' && g.tabsR === '32px' && parseFloat(g.tabsB) >= 14 && g.on === 'rgb(255, 197, 49)' && g.btn === 'rgb(30, 144, 255)', JSON.stringify(g));
    ok('T40 海鸥：favicon、主屏幕图标、manifest 用海鸥图标', /gull\/icon-192/.test(g.icon) && /gull\/icon-180/.test(g.touch) && g.manifest === 'manifest.webmanifest' && g.tc === '#0F52BA', JSON.stringify(g));
    const hero = await p.evaluate(() => ({ est: getComputedStyle(document.querySelector('.est-card .est b')).color, before: getComputedStyle(document.body, '::before').backgroundImage.slice(0, 20), menu: getComputedStyle(document.querySelector('#menu-btn')).color }));
    ok('T40 海鸥首页：深蓝顶区（书页弧线），词汇量白字写在顶区上', hero.est === 'rgb(255, 255, 255)' && /^url\(/.test(hero.before) && hero.menu === 'rgb(255, 255, 255)', JSON.stringify(hero));
    await p.goto(BASE + '#/settings/display'); await p.waitForSelector('#d-skin');
    const segs = await p.$$eval('#d-skin button', b => b.map(x => x.textContent + (x.classList.contains('on') ? '*' : '')));
    ok('T40 设置「显示」页有「主题」：海鸥（当前）、小狗', JSON.stringify(segs) === JSON.stringify(['海鸥*', '小狗']), JSON.stringify(segs));
    await p.click('#d-skin button[data-v="dog"]'); await p.waitForTimeout(100);
    const d = await look();
    ok('T40 切换到小狗：浅蓝白底、普通白色底栏、当前页亮蓝', d.skin === 'dog' && d.bg === 'rgb(234, 244, 255)' && d.tabs === 'rgb(255, 255, 255)' && d.tabsR === '0px' && d.on === 'rgb(30, 144, 255)', JSON.stringify(d));
    ok('T40 小狗：favicon、主屏幕图标、manifest 一起换成小狗', /dog\/icon-192/.test(d.icon) && /dog\/icon-180/.test(d.touch) && d.manifest === 'manifest-dog.webmanifest' && d.tc === '#EAF4FF', JSON.stringify(d));
    const files = await p.evaluate(async () => { const out = {}; for (const m of ['manifest.webmanifest', 'manifest-dog.webmanifest']) { const j = await (await fetch(m)).json(); out[m] = { id: j.id, start: j.start_url, icons: [] }; for (const i of j.icons) out[m].icons.push((await fetch(i.src)).status + ' ' + i.src); } for (const f of ['icons/gull/icon.svg', 'icons/dog/icon.svg', 'icons/gull/icon-180.png', 'icons/dog/icon-180.png']) out[f] = (await fetch(f)).status; return out; });
    ok('T40 两个 manifest 的 id 和入口相同（同一个 App），图标文件都存在', files['manifest.webmanifest'].id === files['manifest-dog.webmanifest'].id && files['manifest.webmanifest'].start === files['manifest-dog.webmanifest'].start && [...files['manifest.webmanifest'].icons, ...files['manifest-dog.webmanifest'].icons].every(x => x.startsWith('200')) && files['icons/gull/icon.svg'] === 200 && files['icons/dog/icon.svg'] === 200 && files['icons/dog/icon-180.png'] === 200, JSON.stringify(files));
    await p.reload(); await p.waitForSelector('#d-skin');
    ok('T40 重新打开后仍是小狗', (await look()).skin === 'dog' && (await p.$eval('#d-skin button.on', b => b.textContent)) === '小狗');
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.click('#next'); await p.waitForSelector('.done-big .mascot');
    await p.waitForFunction(() => { const i = document.querySelector('.done-big .mascot'); return i.complete && i.naturalWidth > 0; }, null, { timeout: 10000 }).catch(() => {});
    ok('T40 App 内图标（本轮完成页）跟随主题', /icons\/dog\/icon\.svg$/.test(await p.getAttribute('.done-big .mascot', 'src')) && (await p.$eval('.done-big .mascot', i => i.complete && i.naturalWidth > 0)));
    await p.goto(BASE + '#/settings/display'); await p.waitForSelector('#ui-d-dark'); await p.click('#ui-d-dark button[data-v="dark"]'); await p.waitForTimeout(100);
    const dk = await look();
    await p.click('#d-skin button[data-v="gull"]'); await p.waitForTimeout(100);
    const gk = await look();
    ok('T40 深色模式：两套主题都以皇家蓝 #001A4A 为底，当前页黄色', dk.bg === 'rgb(0, 26, 74)' && gk.bg === 'rgb(0, 26, 74)' && gk.on === 'rgb(255, 197, 49)' && gk.tc === '#001A4A' && gk.skin === 'gull', JSON.stringify({ dk: dk.bg, gk: gk.bg, on: gk.on, tc: gk.tc }));
    await c.close(); }
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' } });
    await c.close();
    const c2 = await browser.newContext({ viewport: { width: 400, height: 860 }, colorScheme: 'dark', serviceWorkers: 'block' });
    const p2 = await c2.newPage(); await p2.goto(BASE + 'tests/blank.html'); await p2.goto(BASE);
    await p2.waitForFunction(() => document.documentElement.dataset.theme);
    ok('T40 深色模式「跟随系统」：系统是深色时自动用深色', (await p2.evaluate(() => document.documentElement.dataset.theme + '|' + getComputedStyle(document.body).backgroundColor)) === 'dark|rgb(0, 26, 74)');
    await c2.close(); }
  // T41 对比度：正文、次要文字、主按钮文字在两套主题、浅色深色下都清晰可读
  { const lum = c => { const [r, g, b] = c.match(/\d+/g).slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const bad = [];
    for (const [skin, theme] of [['gull', 'light'], ['dog', 'light'], ['gull', 'dark'], ['dog', 'dark']]) {
      const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off', skin, theme } });
      await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow');
      const v = await p.evaluate(() => { const cs = e => getComputedStyle(document.querySelector(e)); return { card: cs('.bookrow').backgroundColor, h3: cs('.bookrow h3').color, muted: cs('.bookrow .stats').color, tag: document.querySelector('.bookrow .tag') ? cs('.bookrow .tag').color : null, tagBg: document.querySelector('.bookrow .tag') ? cs('.bookrow .tag').backgroundColor : null, bg: cs('body').backgroundColor, title: cs('.section-title').color }; });
      const rs = { h3: ratio(v.h3, v.card), muted: ratio(v.muted, v.card), ...(v.tag ? { tag: ratio(v.tag, v.tagBg) } : {}), title: ratio(v.title, v.bg) }; // #126 起选择词库页没有标签
      for (const [k, r] of Object.entries(rs)) if (r < 4.5) bad.push(`${skin}/${theme} ${k} ${r.toFixed(2)}`);
      await c.close();
    }
    ok('T41 文字对比度都不低于 4.5:1（标题、次要文字、「选择」按钮、分组标题）', bad.length === 0, bad.join(' ; '));
  }

  // T23 小屏布局：没有横向溢出
  { const { c, p } = await ctx({ items: base([], 1) });
    for (const h of ['', '#/books', '#/learn', '#/lex', '#/plan', '#/settings', '#/settings/study', '#/settings/display', '#/settings/ai', '#/settings/account']) { await p.goto(BASE + h); await p.waitForTimeout(1500); const ov = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); if (ov) { ok('T23 小屏无横向溢出 ' + h, false); } }
    ok('T23 小屏（400px）各页面无横向溢出', true);
    await c.close(); }

  // T47b 长按后一直按着很久（超过 1 秒）再松手：刚选中的行不会被松手那次点击取消（之前按进入编辑起算 400ms，按久了会被取消）
  { const vb = (w, order) => item('card', 'vocab_' + w, { type: 'flash', q: w, a: '释义' + w, deckId: 'vocabulary-book', order });
    const { c, p } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' }), vb('apple', 1), vb('book', 2)], 3), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/books'); await p.waitForSelector('.vb-row');
    const b = await p.$eval('.vb-row[data-w="book"]', x => { const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await p.mouse.move(b.x, b.y); await p.mouse.down(); await p.waitForTimeout(1600); await p.mouse.up(); await p.waitForTimeout(100);
    await p.click('.vb-row[data-w="book"]');
    const sel = await p.$$eval('.vb-row.sel', r => r.map(x => x.dataset.w));
    ok('T47b 按住 1.6 秒再松手：仍在编辑模式，长按的行保持选中', !!(await p.$('.vb.editing')) && JSON.stringify(sel) === '["book"]', JSON.stringify(sel));
    await p.waitForTimeout(500); await p.click('.vb-row[data-w="apple"]');
    ok('T47b 松手后过一会儿再点别的行：正常选中', JSON.stringify(await p.$$eval('.vb-row.sel', r => r.map(x => x.dataset.w))) === '["apple","book"]');
    ok('T47b 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T47 单词本编辑模式（#51）：长按进入、多选、全选、取消、系统返回、确认后移出；只改单词本，不动进度和例句
  { const vb = (w, order, q = w) => item('card', 'vocab_' + w, { type: 'flash', q, a: '释义' + w, deckId: 'vocabulary-book', order });
    const items = base([item('deck', 'vocabulary-book', { name: '单词本' }), vb('apple', 1), vb('book', 2), vb('cat', 3), vb('Cat2', 4, 'Cat'),
      item('wgw', 'wgw_en_apple', { n: 1, iv: 3, ef: 2.5, lap: 0, first: 1, due: Date.now() + 86400000, cw: 1, wr: 1 }),
      item('wgs', 'wgs_en_apple', { s: [{ en: 'I like the apple.', m: '苹果', v: 2, src: 't' }], at: 1 })], 3);
    const { c, p } = await ctx({ items, settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/books'); await p.waitForSelector('.vb-row');
    const longPress = async sel => { const b = await p.$eval(sel, x => { const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }); await p.mouse.move(b.x, b.y); await p.mouse.down(); await p.waitForTimeout(700); await p.mouse.up(); await p.waitForTimeout(150); };
    await p.click('.vb-row[data-w="book"] .vb-w'); await p.waitForTimeout(300);
    ok('T47 普通点按：进入单词卡片页（原有行为不变）', /#\/word\/book/.test(p.url()), p.url());
    await p.goBack(); await p.waitForSelector('.vb-row');
    await p.mouse.move(10, 10); await p.mouse.down(); await p.mouse.up();
    const b0 = await p.$eval('.vb-row[data-w="book"]', x => { const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await p.mouse.move(b0.x, b0.y); await p.mouse.down(); await p.waitForTimeout(200); await p.mouse.move(b0.x, b0.y + 40); await p.waitForTimeout(600); await p.mouse.up(); await p.waitForTimeout(150);
    ok('T47 按住后移动（滚动）不进入编辑模式', !(await p.$('.vb.editing')));
    await longPress('.vb-row[data-w="book"]');
    const sel = () => p.$$eval('.vb-row.sel', r => r.map(x => x.dataset.w));
    ok('T47 长按进入编辑模式，被长按的一行已选中；底部标签栏隐藏', !!(await p.$('.vb.editing')) && JSON.stringify(await sel()) === '["book"]' && !(await p.isVisible('#tabs')), JSON.stringify(await sel()));
    await p.click('.vb-row[data-w="book"]');
    ok('T47 长按松手后紧接着的一次点击不会取消刚选中的行', JSON.stringify(await sel()) === '["book"]', JSON.stringify(await sel()));
    ok('T47 长按松手后停留在单词本页，不进入单词卡片', /#\/books$/.test(p.url()), p.url());
    ok('T47 底部按钮显示已选数量', /移出单词本（1）/.test(await p.textContent('#vb-remove')) && !(await p.$eval('#vb-remove', b => b.disabled)));
    await p.waitForTimeout(400);
    await p.click('.vb-row[data-w="apple"]'); await p.click('.vb-row[data-w="book"]');
    ok('T47 点按行切换选中', JSON.stringify(await sel()) === '["apple"]' && /#\/books$/.test(p.url()), JSON.stringify(await sel()));
    await p.click('#vb-pick-all');
    ok('T47 全选', (await sel()).length === 3 && /取消全选/.test(await p.textContent('#vb-pick-all')));
    await p.click('#vb-pick-all');
    ok('T47 取消全选后没有选中，移出按钮不可点', (await sel()).length === 0 && await p.$eval('#vb-remove', b => b.disabled));
    await p.click('#vb-cancel'); await p.waitForTimeout(200);
    ok('T47 「取消」退出编辑模式，显示原列表和标签栏', !(await p.$('.vb.editing')) && !!(await p.$('#vb-all')) && await p.isVisible('#tabs'));
    await longPress('.vb-row[data-w="cat"]'); await p.goBack(); await p.waitForTimeout(300);
    ok('T47 系统返回键退出编辑模式，仍在单词本页', !(await p.$('.vb.editing')) && /#\/books$/.test(p.url()), p.url());
    await longPress('.vb-row[data-w="cat"]'); await p.waitForTimeout(400); await p.click('.vb-row[data-w="apple"]');
    await p.click('#vb-remove'); await p.waitForSelector('.menu');
    ok('T47 移出前先确认', /确定将选中的 2 个单词移出单词本/.test(await p.textContent('.menu')));
    await p.click('.menu button:has-text("取消")'); await p.waitForTimeout(150);
    ok('T47 确认框点取消：不移出，仍在编辑模式', (await sel()).length === 2 && (await p.$$('.vb-row')).length === 3);
    await p.click('#vb-remove'); await p.waitForSelector('.menu'); await p.click('.menu button:has-text("移出")'); await p.waitForTimeout(400);
    const rows = await p.$$eval('.vb-row', r => r.map(x => x.dataset.w));
    ok('T47 移出后退出编辑模式，列表只剩未选的词', JSON.stringify(rows) === '["book"]' && !(await p.$('.vb.editing')) && /#\/books$/.test(p.url()), JSON.stringify(rows));
    ok('T47 移出有提示', (await p.evaluate(() => window.__toasts || [])).some(t => /已移出 2 个单词/.test(t)) || /已移出 2 个单词/.test(await p.textContent('#toast')));
    await p.waitForTimeout(600);
    const all = await idbAll(p); const by = id => all.find(x => x.id === id);
    ok('T47 同一个词的几张卡（cat、Cat）都移出（deleted），其他卡不动', by('vocab_cat').deleted && by('vocab_Cat2').deleted && by('vocab_apple').deleted && !by('vocab_book').deleted, JSON.stringify(['vocab_cat', 'vocab_Cat2', 'vocab_apple', 'vocab_book'].map(i => [i, by(i).deleted])));
    ok('T47 学习进度和例句不受影响', by('wgw_en_apple') && !by('wgw_en_apple').deleted && by('wgw_en_apple').data.iv === 3 && by('wgs_en_apple') && !by('wgs_en_apple').deleted);
    ok('T47 移出的卡片标记为待同步', by('vocab_cat').dirty && by('vocab_apple').dirty);
    ok('T47 无脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }

  // T48 练习题上方不再显示多余的提问（#72）
  { const { c, p } = await ctx({ items: base([item('wgconf', 'wgconf', { book: 'tag:cet4', daily: 1, qtypes: { choice: false, rate: true }, maxExtra: 0 })], 1) });
    await p.goto(BASE + '#/learn'); await toQuiz(p); await p.waitForSelector('#qbox button[data-g]', { timeout: 20000 });
    const txt = await p.textContent('#qbox');
    ok('T48 「认识 / 模糊 / 不认识」上方没有提问文字', !/是否认识/.test(txt) && !(await p.$('#qbox .ask')), txt.replace(/\s+/g, ' ').slice(0, 80));
    await p.screenshot({ path: '/tmp/wordgo-u-rate.png' });
    await c.close(); }
  { const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'wordgo.js'), 'utf8');
    ok('T48 选择释义题也不再有「选择加粗单词的释义」', !/选择加粗单词的释义|是否认识加粗的单词/.test(src)); }

  // T49 图标：定稿的蜡笔版无字版（#69，#92 换回无字版）；两个主题的 App 内图标、favicon、manifest 都指向它
  { const fs = require('fs'), path = require('path'), crypto = require('crypto');
    const md5 = f => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
    const NEW = '/mnt/project-files/单词go/主题图标/定稿-无文字版/';
    const pairs = [['gull', '海鸥'], ['dog', '小狗']];
    if (fs.existsSync(NEW)) ok('T49 仓库图标与定稿无字版素材一致（svg、180、192、512）', pairs.every(([a, b]) => ['icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'].every(f => md5(path.join(__dirname, '..', 'icons', a, f)) === md5(path.join(NEW, b, f)))));
    const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off', skin: 'dog' } });
    await p.goto(BASE); await p.waitForSelector('.est-card');
    const dog = await p.evaluate(() => ({ fav: document.querySelector('link[rel="icon"]').getAttribute('href'), touch: document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href') }));
    ok('T49 小狗主题：favicon、apple-touch-icon 用小狗图标', dog.fav === 'icons/dog/icon-192.png' && dog.touch === 'icons/dog/icon-180.png', JSON.stringify(dog));
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest-dog.webmanifest'), 'utf8')); const mg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.webmanifest'), 'utf8'));
    ok('T49 manifest 图标路径：海鸥 gull、小狗 dog', JSON.stringify(m).includes('icons/dog/icon-512.png') && JSON.stringify(mg).includes('icons/gull/icon-512.png'));
    await c.close(); }

  // ---------- T50 语言切换和按语言分开存储（#60）----------
  { const JA = { rows: Array.from({ length: 40 }, (_, i) => [['ねこ', 'いぬ', 'みず', 'やま', 'かわ', 'そら', 'はな', 'くるま', 'ほん', 'いえ'][i % 10] + (i >= 10 ? i : ''), '', 'n. 词' + i, 0, i + 1, 'n', '']) };
    const jaRoute = async c => { await c.route(/\/wordgo\/data\/ja\.json/, r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(JA) })); await c.route(/\/wordgo\/data\/ja-fake\.json/, r => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' })); await c.route(/\/wordgo\/data\/ko(-fake)?\.json/, r => r.fulfill({ status: 404, body: '' })); };
    // #104：新语言第一次进入先出欢迎页和 4 个问题，没有语言按钮；先全部跳过回主页
    const skipOnb = async p => { const el = await p.waitForSelector('.hello, .onb-skip, #lang-btn', { timeout: 15000 }).catch(() => null); if (!el) return;
      if (await p.$('.hello')) { await p.click('#hello-start'); await p.waitForSelector('.onb-skip'); } if (await p.$('.onb-skip')) await p.click('.onb-skip'); };
    // 左上角语言按钮 → 三页欢迎页（#121）：拖到目标语言页，点 Start
    const helloTo = async (p, name) => { const want = ['英语', '日语', '韩语'].indexOf(name);
      for (let k = 0; k < 4; k++) { const cur = await p.evaluate(() => [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on'))); if (cur === want) break;
        const vw = await p.evaluate(() => innerWidth), [a, b] = cur < want ? [vw * 0.8, vw * 0.1] : [vw * 0.1, vw * 0.8];
        await p.mouse.move(a, 300); await p.mouse.down(); for (let i = 1; i <= 8; i++) await p.mouse.move(a + (b - a) * i / 8, 300); await p.mouse.up(); await p.waitForTimeout(800); }
      await p.click('#hello-start'); };
    const pickLang = async (p, name) => { await skipOnb(p); await p.waitForSelector('#lang-btn'); await p.click('#lang-btn'); await p.waitForSelector('.hello'); await helloTo(p, name); await p.waitForTimeout(900); };
    const lsGet = (p, k) => p.evaluate(k => localStorage.getItem(k), k);
    const wgcJ = item('wgc', 'wgc_j1', { name: '日语自建', lang: 'ja', words: ['ねこ', 'いぬ', 'みず'], m: {}, at: 2 });
    const wgcE = item('wgc', 'wgc_e1', { name: '英语自建', lang: 'en', words: ['apple', 'book'], m: {}, at: 1 });
    const wgcOld = item('wgc', 'wgc_o1', { name: '旧自建', words: ['cat'], m: {}, at: 0 }); // 1.05 以前没写 lang

    // 升级：英语数据、设置、未完成学习段原样可用；首页显示当前语言
    { const sess = { owner: UID, book: 'tag:cet4', kind: 'learn', day: (d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`)(new Date()), created: 1, q: [{ w: 'abandon', isNew: true }], words: ['abandon'], newWords: ['abandon'], study: [], phase: 'quiz', si: 0, tries: {}, first: {}, res: {} };
      const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off' } }); await jaRoute(c);
      await p.goto(BASE + 'tests/blank.html'); await p.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [`wg_sess_${UID}_tag:cet4`, sess]);
      await p.goto(BASE); await p.waitForSelector('.est-card');
      ok('T50 升级后：没有 wg_lang 时是英语，首页最上方显示「英语」', (await p.textContent('#lang-btn')).includes('英语') && (await lsGet(p, 'wg_lang')) === null);
      ok('T50 升级后：1.05 留下的未完成学习段（旧键）照常可以继续', /继续学习（剩余 1）/.test(await p.textContent('#go-learn')), await p.textContent('#go-learn'));
      await pickLang(p, '日语');
      // #104 起新语言第一次进入先出欢迎页和 4 个问题：全部跳过后回主页
      await skipOnb(p); await p.waitForSelector('#lang-btn');
      ok('T50 切到日语：wg_lang=ja，按钮显示「日语」；没有日语测试结果时先提示词汇量测试', (await lsGet(p, 'wg_lang')) === 'ja' && (await p.textContent('#lang-btn')).includes('日语') && /词汇量测试|还未测试/.test(await p.textContent('#view')));
      ok('T50 左上角语言按钮：回到欢迎页、停在当前语言（日语）页；返回回到主页、语言不变（#121）', await (async () => { await p.click('#lang-btn'); await p.waitForSelector('.hello'); const on = await p.evaluate(() => [location.hash, [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on'))]); await p.goBack(); await p.waitForSelector('#lang-btn'); return on[0] === '#/hello/pick' && on[1] === 1 && (await lsGet(p, 'wg_lang')) === 'ja' && !(await p.$('.hello')); })());
      await pickLang(p, '韩语');
      ok('T50 还没有词库的语言（韩语）：显示「暂无词库」，不报错', /暂无词库/.test(await p.textContent('#view')) && !p.errors.length, p.errors.join('|'));
      await pickLang(p, '英语'); await p.waitForSelector('.est-card');
      ok('T50 切回英语：未完成学习段还在', /继续学习（剩余 1）/.test(await p.textContent('#go-learn')));
      await p.reload(); await p.waitForSelector('#lang-btn');
      ok('T50 重新打开：停在上次的语言', (await p.textContent('#lang-btn')).includes('英语'));
      ok('T50 无脚本错误（升级、切换）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }

    // 学习计划按语言分开；题型共用；自建词库按语言筛选；词库失效退回默认
    { const items = base([wgcJ, wgcE, wgcOld, item('wgt', 'wgt_ja', wgt(30)), item('wgconf', 'wgconf_ja', { book: 'wgc_e1', round: 7 })], 3);
      const { c, p } = await ctx({ items, settings: { keyMode: 'off' } }); await jaRoute(c);
      await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
      await p.goto(BASE); await p.waitForSelector('.est-card');
      ok('T50 日语设置里的词库指向英语自建词库：退回日语的默认词库（JLPT N5），不改写设置', /JLPT N5/.test(await p.textContent('.book-name')), await p.textContent('.book-name'));
      ok('T50 日语用自己的每轮词数（wgconf_ja.round=7）', /每轮\s*7/.test(await p.textContent('#view')));
      await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow');
      const jaBooks = await p.$$eval('.bookrow h3', h => h.map(x => x.textContent.trim()));
      ok('T50 日语词库列表：日语的分级、常用词库和日语自建词库（没有英语考试词库、英语自建、旧自建）', jaBooks.some(x => /^JLPT N5/.test(x)) && jaBooks.some(x => /^常用 1,000 词/.test(x)) && jaBooks.filter(x => /自建/.test(x)).length === 1 && /日语自建/.test(jaBooks.find(x => /自建/.test(x))) && !jaBooks.some(x => /四级|六级|英语/.test(x)), JSON.stringify(jaBooks));
      await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#maxextra');
      await p.selectOption('#maxextra', '2'); await p.uncheck('input[data-q="choice"]'); await p.waitForTimeout(600);
      let all = await idbAll(p); let by = id => all.find(x => x.id === id);
      ok('T50 日语里改例句生词上限：写 wgconf_ja，英语的不变', by('wgconf_ja').data.maxExtra === 2 && by('wgconf').data.maxExtra === 0, JSON.stringify([by('wgconf_ja').data, by('wgconf').data]));
      ok('T50 日语里改题型：写共用的 wgconf.qtypes，英语的词库、每轮词数不变', by('wgconf').data.qtypes.choice === false && by('wgconf').data.book === 'tag:cet4' && by('wgconf').data.daily === 3 && !('qtypes' in by('wgconf_ja').data), JSON.stringify(by('wgconf').data));
      ok('T50 退回默认词库时没有改写 wgconf_ja.book', by('wgconf_ja').data.book === 'wgc_e1');
      await p.goto(BASE); await pickLang(p, '英语'); await p.waitForSelector('.est-card');
      ok('T50 切回英语：英语的词库和每轮词数照旧', /四级词汇/.test(await p.textContent('.book-name')) && /每轮\s*3/.test(await p.textContent('#view')));
      await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#maxextra');
      ok('T50 英语：例句生词上限仍是 0，题型和日语共用（选择释义已关）', (await p.$eval('#maxextra', s => s.value)) === '0' && !(await p.isChecked('input[data-q="choice"]')));
      await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow');
      const enBooks = await p.$$eval('.bookrow h3', h => h.map(x => x.textContent.trim()).join('|'));
      ok('T50 英语词库列表：有英语自建和没写语言的旧自建，没有日语自建', /英语自建/.test(enBooks) && /旧自建/.test(enBooks) && !/日语自建/.test(enBooks), enBooks);
      await p.goto(BASE); await pickLang(p, '日语'); await p.goto(BASE + '#/lex'); await p.waitForSelector('#cb-name');
      await p.fill('#cb-name', '日语新建'); await p.fill('#cb-words', 'やま\nかわ'); await p.click('#cb-add'); await p.waitForTimeout(600);
      all = await idbAll(p); const nb = all.find(x => x.kind === 'wgc' && x.data.name === '日语新建');
      ok('T50 日语里新建的自建词库记为 lang=ja，设为日语当前词库（写 wgconf_ja）', nb && nb.data.lang === 'ja' && all.find(x => x.id === 'wgconf_ja').data.book === nb.id && all.find(x => x.id === 'wgconf').data.book === 'tag:cet4');
      ok('T50 无脚本错误（设置、词库）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }

    // 未完成的测试按语言各自保留；日语模式只读写日语单词本（#65），英语单词本里的词不出现、不改
    { const vbc = item('card', 'vocab_ねこ', { type: 'flash', q: 'ねこ', a: '中文单词本里的释义', deckId: 'vocabulary-book', order: 1 });
      const { c, p } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' }), vbc, wgcJ, item('wgt', 'wgt_ja', wgt(30))], 3), settings: { keyMode: 'off' } }); await jaRoute(c);
      await p.goto(BASE + 'tests/blank.html'); await p.evaluate(([u]) => { localStorage.setItem('wg_test_ko_' + u, JSON.stringify({ T: { ans: [], sizes: [] } })); localStorage.setItem('wg_lang', 'ja'); }, [UID]);
      await p.goto(BASE + '#/books'); await p.waitForTimeout(800);
      ok('T50 日语模式：单词本页为空（不显示英语单词本里的词）', /暂无单词/.test(await p.textContent('#view')) && !(await p.$('.vb-row')));
      await p.goto(BASE + '#/word/' + encodeURIComponent('ねこ')); await p.waitForSelector('.word-card');
      ok('T50 日语模式：单词卡片的「加入单词本」是日语单词本的（未加入），释义不取英语单词本里的', !!(await p.$('#w-vb:not(.on)')) && !/中文单词本里的释义/.test(await p.textContent('.word-card')), await p.textContent('.ws-mean'));
      await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow');
      ok('T50 日语模式：词库列表没有「我的单词本」', !/我的单词本/.test(await p.textContent('#view')));
      await pickLang(p, '韩语').catch(() => {}); await p.goto(BASE); await pickLang(p, '英语'); await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow');
      ok('T50 英语模式：「我的单词本」照常', /我的单词本/.test(await p.textContent('#view')));
      ok('T50 未完成测试的本机键按语言分开：韩语的测试存档没被英语、日语读走或清掉', (await lsGet(p, 'wg_test_ko_' + UID)) !== null && (await lsGet(p, 'wg_test_' + UID)) === null);
      const all = await idbAll(p);
      ok('T50 日语模式下没有写英语单词本', all.filter(x => x.kind === 'card').length === 1 && !all.find(x => x.id === 'vocab_ねこ').deleted);
      ok('T50 无脚本错误（单词本、测试存档）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }

    // 切换语言时，正在进行的请求结果不写进另一种语言，也不写回原语言（例句、单词解析、译文）
    { const seed = w => item('wgs', 'wgs_en_' + w, { s: TPL.slice(0, 2).map((t, i) => ({ en: t.replace('{w}', w), m: '义' + i, v: 2, src: 't' })), at: 1 });
      const { c, p, st } = await ctx({ items: base([seed('abandon')], 3), settings: { showEty: true, showZh: true } }); await jaRoute(c);
      let release; st.holdAny = new Promise(r => { release = r; });
      await p.goto(BASE + '#/word/abandon'); await p.waitForSelector('.all-sents .s-eye');
      await p.click('.all-sents .s:nth-child(1) .s-eye').catch(() => {});
      await p.waitForTimeout(1500);
      const held = st.held || []; const pending = { sent: held.filter(x => x === 'sent').length, note: held.filter(x => x === 'note').length, tr: held.filter(x => x === 'tr').length };
      await p.goto(BASE); await pickLang(p, '日语');
      release(); st.holdAny = null; await p.waitForTimeout(2500);
      const all = await idbAll(p); const wg = all.filter(x => /^wg[snw]_/.test(x.id));
      ok('T50 晚到结果：切换前已发出例句、单词解析、译文请求', pending.sent >= 1 && pending.note >= 1 && pending.tr >= 1, JSON.stringify(pending));
      ok('T50 晚到结果：不写进日语的任何记录', !wg.some(x => /_ja_/.test(x.id)), JSON.stringify(wg.map(x => x.id)));
      const ab = all.find(x => x.id === 'wgs_en_abandon');
      ok('T50 晚到结果：也不写回英语（例句没被更换、没有译文、没有新的单词解析）', ab.data.s.length === 2 && ab.data.s[0].en === TPL[0].replace('{w}', 'abandon') && ab.data.s.every(s => !s.zh) && !all.some(x => x.id === 'wgn_en_abandon'), JSON.stringify(ab.data.s.map(s => [s.en, s.zh])));
      await pickLang(p, '英语'); await p.goto(BASE + '#/word/abandon'); await p.waitForTimeout(2500);
      const all2 = await idbAll(p);
      ok('T50 切回英语后可以正常重新请求（单词解析写入英语）', all2.some(x => x.id === 'wgn_en_abandon'));
      ok('T50 无脚本错误（晚到结果）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
  }

  // T60～T63 词汇量测评 V2.1（#94）：四选一 +「不确定」「不认识」、基础 / 进阶 / 词库测试、不保留进度、可信度低不出结果、三档去除、学新词顺序
  {
    const fs = require('fs'); const E = await import('../vocab-test-v21.js?v=1.06'); const C = await import('../core.js?v=1.06');
    const F = JSON.parse(fs.readFileSync(__dirname + '/../data/en-families.json'));
    const items = F.fam.map(f => ({ w: f[0], r: f[1], pos: f[5], sense: f[6], sent: f[7], frame: f[8], d: f[9] ? [f[9], f[10]] : null, leak: f[11] ? 1 : 0 }));
    const fnv = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };
    const bank = E.makeBank(items, F.levelN); const bankHash = fnv(items.map(x => x.w + ':' + x.r).join('|'));
    const itemOf = w => bank.by.get(F.rep[w] || w) || null;
    // 合成的进阶测试记录：前 6000 个词族都认识（答对），其余不认识（选「不认识」）；另把 4 个四级词的词族记成答错
    const T = E.newTest(bank, 'adv', { seed: 77 }); let it;
    while ((it = E.next(bank, T))) E.answer(bank, T, it, it.r <= 6000 ? 0 : 3, 6);
    const cet4 = JSON.parse(fs.readFileSync(__dirname + '/../data/en.json')).rows.filter(r => r[3] & 4).map(r => r[0]);
    const wrongW = cet4.filter(w => itemOf(w) && itemOf(w).r <= 3000 && !T.ans.has(itemOf(w).w)).slice(50, 54);
    for (const w of wrongW) E.answer(bank, T, itemOf(w), 1, 6);
    const res = E.result(bank, T);
    const advRec = (extra = {}) => ({ v: 3, testId: 'adv1', kind: 'adv', alg: E.ALGORITHM, bank: bankHash, book: null, bh: null, grouped: false, startedAt: Date.now() - 4000, completedAt: Date.now() - 3600000, est: res.est, lo: res.lo, hi: res.hi, total: res.total,
      segs: res.segs.map(s => [s.N, s.p, s.sd]), units: null, th: res.th, cv: res.cv, guess: res.guess, fast: res.fastShare, n: res.n, used: res.used, unsure: res.unsure, sec: res.sec, obs: T.log.map(x => x.join('\t')).join('\n'), ...extra });
    const conf0 = { book: 'tag:cet4', daily: 3, qtypes: { choice: false, rate: true }, maxExtra: 0 };
    const noTestBase = [item('wgconf', 'wgconf', conf0)];
    // 自动点击太快会被当成「作答过快」（可信度低）：让页面里的时钟每读一次走 3.5 秒
    const slow = p => p.addInitScript(() => { let t = 0; performance.now = () => (t += 3500); });
    const clickUntil = async (p, sel, done, max = 400) => { for (let i = 0; i < max; i++) { await p.waitForSelector(`.test-card:not([data-done]), ${done}`, { timeout: 20000 }).catch(() => {}); if (await p.$(done) || !(await p.$('.test-card:not([data-done])'))) return i; await tAns(p, sel); } return max; };
    // T60 没测过：入口、基础测试、写记录
    { const { c, p } = await ctx({ items: noTestBase }); await slow(p);
      await p.goto(BASE); await p.waitForSelector('#no-test');
      ok('T60 没测过：首页有「开始测试」和「跳过」', /开始测试/.test(await p.textContent('#view')) && /跳过/.test(await p.textContent('#view')));
      await p.goto(BASE + '#/test'); await p.waitForSelector('#t-basic');
      const v = await p.textContent('#view');
      ok('T60 测试入口：「基础测试」「进阶测试」两个按钮，下面各有一句介绍，没有「继续」', !!(await p.$('#t-adv')) && /题目较少，快速估算大致词汇量/.test(v) && /约 100 题，结果更准确/.test(v) && !/继续/.test(v), v.replace(/\s+/g, ' ').slice(0, 120));
      await p.click('#t-adv'); await p.waitForSelector('.test-card .opt');
      const q = await p.textContent('.test-card');
      ok('T60 每题：四个选项 +「不确定」「不认识」，英语有短句', (await p.$$('.test-card .opt')).length === 4 && /不确定/.test(q) && /不认识/.test(q) && !!(await p.$('.test-sent b')), q.replace(/\s+/g, ' ').slice(0, 120));
      for (let i = 0; i < 5; i++) await tAns(p, '.test-card button[data-o="3"]');
      const w5 = await p.textContent('.progress div').catch(() => '');
      await p.goto(BASE); await p.waitForSelector('#no-test');
      await p.goto(BASE + '#/test/adv'); await p.waitForSelector('.test-card');
      const pct = await p.evaluate(() => document.querySelector('.progress div').style.width);
      ok('T60 中途离开不保留进度（T-30）：再进来从头开始、不问是否继续', pct === '0%' && !(await p.$('.menu')), pct + ' ' + w5);
      await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card');
      const n = await clickUntil(p, '.test-card button[data-o="3"]', '.est-big');
      const r = await p.textContent('#view');
      ok('T60 基础测试：全选「不认识」也能出结果，15～50 题结束，结果页标明「基础测试」，显示词汇量数字和估计范围（创始人 2026-12-16）', n >= 15 && n <= 50 && /基础测试/.test(r) && /^\s*[\d,]+\s*$/.test(await p.textContent('.est-big')) && /估计范围/.test(r), `题数=${n} ${r.replace(/\s+/g, ' ').slice(0, 80)}`);
      const all = await idbAll(p); const v3 = all.filter(x => x.kind === 'wgv');
      ok('T60 完成后写一条 wgv_en_<id>（v:3，kind=basic，带作答记录，不存测验状态）', v3.length === 1 && /^wgv_en_/.test(v3[0].id) && v3[0].data.v === 3 && v3[0].data.kind === 'basic' && v3[0].data.obs.split('\n').length === n && !('T' in v3[0].data), JSON.stringify(v3.map(x => [x.id, x.data.kind])));
      ok('T60 本机没有测试草稿', await p.evaluate(() => !Object.keys(localStorage).some(k => /^wg_test/.test(k))));
      await p.goto(BASE); await p.waitForSelector('.est-card');
      ok('T60 首页显示最近一次测试并标明「基础测试」，词汇量显示数字和估计范围', /基础测试/.test(await p.textContent('.est-card')) && /估计范围/.test(await p.textContent('.est-card')) && /^\s*[\d,]+\s*$/.test(await p.textContent('.est-card b')), (await p.textContent('.est-card')).replace(/\s+/g, ' '));
      ok('T60 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T61 可信度判定已关闭（创始人 2026-12-16）：一直点第一个选项（多半答错）也照常出结果、写记录
    { const { c, p } = await ctx({ items: noTestBase }); await slow(p);
      await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card');
      const n = await clickUntil(p, '.test-card .opt', '.est-big, #t-again');
      ok('T61 乱答也出结果：显示数字，不出「测试结果不够可靠」', !!(await p.$('.est-big')) && !(await p.$('#t-again')) && n <= 50, `题数=${n}`);
      ok('T61 写了测试记录', (await idbAll(p)).some(x => x.kind === 'wgv'));
      ok('T61 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T62 进阶测试结果：学新词顺序（#75）、学新词难度、学习计划页的去除入口
    { const { c, p } = await ctx({ items: [...noTestBase, item('wgv', 'wgv_en_adv1', advRec())] });
      await p.goto(BASE); await p.waitForSelector('.est-card');
      ok('T62 首页标明「进阶测试」', /进阶测试 · 估计范围/.test(await p.textContent('.est-card')), (await p.textContent('.est-card')).replace(/\s+/g, ' '));
      await p.waitForTimeout(1500); // 等题库下载（学新词顺序要用）
      await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card, #st-next', { timeout: 20000 });
      const q = await p.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('wg_sess_'))[1]).words);
      ok('T62 答错的词最先学（不管哪一档）', wrongW.slice(0, 3).every(w => q.includes(w)), JSON.stringify({ q, wrongW }));
      await p.goto(BASE + '#/plan'); await p.waitForSelector('#pl-remove');
      ok('T62 学习计划页「当前词库」卡片里有「按测验结果去除」，还有「学新词难度」三档（默认适中）', !!(await p.$('#pl-tier button.on[data-v="适中"]')) && (await p.$$('#pl-tier button')).length === 3);
      await p.click('#pl-tier button[data-v="挑战"]');
      ok('T62 改成「挑战」存进学习计划', (await idbAll(p)).find(x => x.id === 'wgconf').data.learnTier === '挑战');
      await p.click('#pl-remove'); await p.waitForSelector('.tier-row');
      const t = await p.textContent('#view');
      ok('T62 去除页：保守 / 均衡 / 激进三档，各写去除多少、约多少可能不认识、剩余多少；依据写「进阶测试」', (await p.$$('.tier-row')).length === 3 && /保守/.test(t) && /均衡/.test(t) && /激进/.test(t) && /去除 [\d,]+ 个，其中约 [\d,]+ 个可能不认识；剩余 [\d,]+ 个/.test(t) && /依据：进阶测试/.test(t), t.replace(/\s+/g, ' ').slice(0, 200));
      await p.click('[data-tier="均衡"]'); await p.waitForSelector('.menu');
      ok('T62 只做了进阶测试：去除前提示先做词库测试', /先做词库测试/.test(await p.textContent('.menu')));
      await p.click('.menu button[data-v="0"]'); await p.waitForSelector('#toast.show');
      const rec = (await idbAll(p)).find(x => x.kind === 'wgk');
      const expect = E.removable({ ...advRec(), segs: res.segs, log: T.log }, cet4.filter(w => true), itemOf, '均衡');
      ok('T62 直接去除：写 wgk_en_tag:cet4，去除的词里没有答错的词', rec && rec.id === 'wgk_en_tag:cet4' && rec.data.words.length > 0 && !wrongW.some(w => rec.data.words.includes(w)), rec && rec.data.words.length + ' / 预计约 ' + expect.length);
      await p.goto(BASE + '#/book/' + encodeURIComponent('tag:cet4')); await p.waitForSelector('.chips');
      ok('T62 词库页显示「已去除 N」', new RegExp('已去除 ' + rec.data.words.length).test(await p.textContent('.chips')), await p.textContent('.chips'));
      ok('T62 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T63 词库测试：接着进阶测试，题数 = 词库 4%（100～300），完成后去除不再提示
    { const { c, p } = await ctx({ items: [...noTestBase, item('wgv', 'wgv_en_adv1', advRec())] }); await slow(p);
      await p.goto(BASE + '#/book/' + encodeURIComponent('tag:cet4') + '/remove'); await p.waitForSelector('#rm-book');
      ok('T63 去除页有「词库测试」和「按教育体系分段」开关，写明约多少题', /约 \d+ 题，结果更准确/.test(await p.textContent('#view')) && !!(await p.$('#rm-edu')));
      await p.click('#rm-book'); await p.waitForSelector('.test-card');
      // 和进阶测试一样作答：前 6000 个词族选对的意思，其余选「不认识」
      let n = 0; const byW = new Map(items.map(x => [x.w, x]));
      while (n < 400 && !(await p.$('.est-big'))) { await p.waitForSelector('.test-card:not([data-done]), .est-big'); if (await p.$('.est-big')) break;
        const w = (await p.textContent('.test-word')).trim(); const x = byW.get(w); const opts = await p.$$eval('.test-card .opt', bs => bs.map(b => b.textContent));
        const i = x && x.r <= 6000 ? opts.indexOf(E.noPos(x.sense)) : -1;
        await tAns(p, i >= 0 ? `.test-card .opt[data-i="${i}"]` : '.test-card button[data-o="3"]'); n++; }
      const v = (await idbAll(p)).filter(x => x.kind === 'wgv' && x.data.kind === 'book');
      const budget = E.bookBudget(E.bookCover(cet4, itemOf));
      ok('T63 词库测试题数 = 题库范围内词数的 4%（100～300），完成写一条 kind=book 的记录（带词库 id）', n === budget && v.length === 1 && v[0].data.book === 'tag:cet4', `题数=${n} 应为 ${budget}`);
      await p.click('#to-remove'); await p.waitForSelector('.tier-row');
      ok('T63 去除页依据改为「词库测试」', /依据：词库测试/.test(await p.textContent('#view')));
      await p.click('[data-tier="保守"]'); await p.waitForTimeout(400);
      ok('T63 有词库测试：直接去除，不再提示', !(await p.$('.menu')) && (await idbAll(p)).some(x => x.kind === 'wgk'));
      ok('T63 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    const roundBase = [item('wgconf', 'wgconf', { ...conf0, daily: 10, round: 10 })];
    // T85 返回和浏览记录（#105）：点词库名拉出清单（筛选、去除入口）；返回 = 回到来的地方，一次就回；弹层开着时系统返回只关弹层；App 返回和系统返回交替不打转；底部弹层有滑入动效
    { const { c, p } = await ctx({ items: [...roundBase, item('wgv', 'wgv_en_adv1', advRec({ completedAt: Date.now() - 3600000 }))] });
      const hs = () => p.evaluate(() => ({ hash: location.hash || '#/', sheet: history.state?.sheet || 0, i: history.state?.i }));
      await p.goto(BASE); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
      await p.click('.book-name a'); await p.waitForSelector('.lsheet .ls-chips'); await p.waitForTimeout(400);
      const s1 = await p.evaluate(() => ({ title: document.querySelector('.lsheet .vb-head b').textContent, chips: [...document.querySelectorAll('.ls-chips .chip')].map(x => x.textContent.replace(/\s*\d+$/, '')), rm: !!document.querySelector('#ls-remove'), rows: document.querySelectorAll('.lsheet .lrow').length, n: document.querySelector('#ls-n').textContent, hash: location.hash, anim: getComputedStyle(document.querySelector('.lsheet')).animationName }));
      ok('T85 主页点词库名：不跳页，从底部拉出该词库清单（全部/未学习/学习中/已掌握、按测验结果去除）', /^(#\/)?$/.test(s1.hash) && /四级/.test(s1.title) && s1.chips.join() === '全部,未学习,学习中,已掌握' && s1.rm && s1.rows > 0 && /\d+ 个单词/.test(s1.n) && s1.anim === 'ws-in', JSON.stringify(s1));
      await p.click('.ls-chips .chip[data-f="mastered"]'); await p.waitForTimeout(150);
      const s2 = await p.evaluate(() => ({ rows: document.querySelectorAll('.lsheet .lrow').length, empty: !!document.querySelector('.lsheet .ls-list .empty'), n: document.querySelector('#ls-n').textContent, on: document.querySelector('.ls-chips .chip.on')?.dataset.f }));
      await p.click('.ls-chips .chip[data-f="all"]'); await p.waitForTimeout(150);
      const rowsAll = await p.$$eval('.lsheet .lrow', a => a.length);
      ok('T85 筛选「已掌握」（没有）→ 暂无单词、0 个；切回「全部」列表回来', s2.rows === 0 && s2.empty && s2.n === '0 个单词' && s2.on === 'mastered' && rowsAll === s1.rows, JSON.stringify({ s2, rowsAll }));
      await p.goBack(); await p.waitForTimeout(500);
      const s3 = { ...(await hs()), sheet: !!(await p.$('.lsheet')), home: !!(await p.$('.est-card')) };
      ok('T85 清单开着按系统返回：只关清单，留在主页', !s3.sheet && s3.home && s3.hash === '#/', JSON.stringify(s3));
      await p.click('.book-name a'); await p.waitForSelector('.lsheet'); await p.waitForTimeout(400);
      await p.mouse.click(200, 30); await p.waitForTimeout(600);
      const s4 = await hs();
      ok('T85 点遮罩关闭清单后，弹层那条记录也退掉（再按返回不会白按一次）', !(await p.$('.lsheet')) && s4.sheet === 0 && s4.hash === '#/', JSON.stringify(s4));
      // 去除：清单 → 按测验结果去除 → 返回一次回主页；去除完成也回主页
      await p.click('.book-name a'); await p.waitForSelector('#ls-remove'); await p.waitForTimeout(400);
      await p.click('#ls-remove'); await p.waitForSelector('.tier-row');
      const s5 = await hs();
      await p.click('#back'); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
      const s6 = await hs();
      ok('T85 从清单进「按测验结果去除」，左上返回一次就回主页', /\/remove$/.test(s5.hash) && s6.hash === '#/' && s6.sheet === 0 && !(await p.$('.lsheet')), JSON.stringify({ s5, s6 }));
      await p.click('.book-name a'); await p.waitForSelector('#ls-remove'); await p.waitForTimeout(400); await p.click('#ls-remove'); await p.waitForSelector('.tier-row');
      await p.click('[data-tier="均衡"]'); await p.waitForSelector('.menu'); await p.click('.menu button[data-v="0"]'); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
      ok('T85 去除完成回到来的页面（主页）', (await hs()).hash === '#/');
      // 学习计划 → 词库列表 → 返回 → 返回：每次一步；App 返回后再用系统返回，不会跳回刚离开的页面
      await p.click('#book-more'); await p.waitForSelector('#pl-book'); await p.click('#pl-book'); await p.waitForSelector('.bookrow');
      await p.click('#back'); await p.waitForSelector('#pl-book'); const a1 = (await hs()).hash;
      await p.goBack(); await p.waitForSelector('.est-card'); await p.waitForTimeout(200); const a2 = (await hs()).hash;
      ok('T85 主页 → 学习计划 → 词库列表：App 返回回学习计划，接着系统返回回主页（不打转）', a1 === '#/plan' && a2 === '#/', JSON.stringify({ a1, a2 }));
      // 词库列表选完：直接回主页（#126，创始人 2026-12-16），记录里不留学习计划页、词库列表
      await p.click('#book-more'); await p.waitForSelector('#pl-book'); await p.click('#pl-book'); await p.waitForSelector('.bookrow');
      await p.click('.bookrow:has-text("六级词汇")'); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
      const h6 = await p.evaluate(() => ({ h: location.hash, i: history.state?.i }));
      ok('T85 学习计划「更换」选完词库直接回主页，浏览记录退回到主页那一条', ['', '#/'].includes(h6.h) && !h6.i && /六级/.test(await p.textContent('.book-name')), JSON.stringify(h6));
      // 每轮新词数：底部弹层滑入；系统返回只关弹层
      await p.click('#round-edit'); await p.waitForSelector('.menu button[data-i]'); await p.waitForTimeout(100);
      const an = await p.$eval('.menu .box', e => getComputedStyle(e).animationName);
      await p.goBack(); await p.waitForTimeout(500);
      ok('T85 每轮新词数弹层从底部滑入；系统返回只关弹层、留在主页', an === 'ws-in' && !(await p.$('.menu')) && (await hs()).hash === '#/' && !!(await p.$('.est-card')), an);
      await p.click('#round-edit'); await p.waitForSelector('.menu button[data-i]'); await p.click('.menu button[data-i="2"]'); await p.waitForTimeout(500);
      ok('T85 选了每轮数量：弹层滑出关闭，记录退掉，数字更新', !(await p.$('.menu')) && (await hs()).sheet === 0 && (await p.textContent('#round-edit b')) === '20');
      // ☰ 菜单：系统返回只关菜单
      await p.click('#menu-btn'); await p.waitForSelector('.opts-sheet'); const shell = await p.evaluate(() => ({ box: !!document.querySelector('.ui-menu.opts-box > .box'), exp: document.querySelector('#menu-btn').getAttribute('aria-expanded') })); await p.goBack(); await p.waitForTimeout(400);
      ok('T85 ☰ 菜单用共用外壳（#43、#108）', shell.box && shell.exp === 'true', JSON.stringify(shell));
      ok('T85 ☰ 菜单开着按系统返回：只关菜单，留在原页面', !(await p.$('.opts-sheet')) && (await hs()).hash === '#/' && !!(await p.$('.est-card')));
      // 直接打开的页面（没有来源）：返回去上级页面
      await p.goto(BASE + 'tests/blank.html'); await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow'); await p.click('#back'); await p.waitForSelector('#pl-book');
      ok('T85 直接打开词库列表：返回去学习计划（没有来源时去上级）', (await hs()).hash === '#/plan');
      ok('T85 没有脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T85b 手机：清单下滑关闭；减少动态效果时弹层直接出现
    { const { c, p } = await ctx({ items: [...roundBase, item('wgv', 'wgv_en_adv1', advRec())], mobile: 390 });
      await p.goto(BASE); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
      await p.tap('.book-name a'); await p.waitForSelector('.lsheet'); await p.waitForTimeout(450);
      const cdp = await c.newCDPSession(p); const bar = await p.$eval('.lsheet .wsheet-bar', e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + 4]; });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: bar[0], y: bar[1], id: 1 }] });
      for (let k = 1; k <= 6; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: bar[0], y: bar[1] + k * 30, id: 1 }] }); await p.waitForTimeout(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(700);
      ok('T85b 手机：词库清单下滑关闭，记录退掉，留在主页', !(await p.$('.lsheet')) && (await p.evaluate(() => (history.state?.sheet || 0) === 0 && /^(#\/)?$/.test(location.hash))));
      await p.emulateMedia({ reducedMotion: 'reduce' });
      await p.tap('#round-edit'); await p.waitForSelector('.menu .box');
      ok('T85b 减少动态效果：底部弹层直接出现（无动效）', (await p.$eval('.menu .box', e => getComputedStyle(e).animationName)) === 'none');
      ok('T85b 没有脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T88 小问题（#101）：「详情」文字垂直居中；清单弹层小横条居中；估计范围一行不贴波浪边；可信度低的完整测试不列分段明细
    {
      for (const skin of ['gull', 'dog']) {
        const { c, p } = await ctx({ items: [...roundBase, item('wgv', 'wgv_en_adv1', advRec({ completedAt: Date.now() - 3600000 }))], settings: { skin, theme: 'light' }, mobile: 390 });
        await p.goto(BASE); await p.waitForSelector('.est-card .small'); await p.waitForTimeout(300);
        const g = await p.evaluate(() => { const h = parseFloat(getComputedStyle(document.body, '::before').height); const sm = document.querySelector('.est-card .small').getBoundingClientRect(); return { h, smB: sm.bottom + scrollY, edge: h * 236 / 300, book: document.querySelector('.book-card').getBoundingClientRect().top + scrollY }; });
        ok(`T88 ${skin} 浅色：估计范围一行离波浪边至少 8px，当前词库卡片仍压在波浪上（R100-4）`, g.edge - g.smB >= 8 && g.book < g.h, JSON.stringify(g));
        if (skin === 'gull') {
          await p.tap('[data-list="total"]'); await p.waitForSelector('.lsheet .wsheet-bar'); await p.waitForTimeout(400);
          const bar = await p.evaluate(() => { const b = document.querySelector('.lsheet .wsheet-bar').getBoundingClientRect(), s = document.querySelector('.lsheet').getBoundingClientRect(); return { mid: b.left + b.width / 2, smid: s.left + s.width / 2 }; });
          ok('T88 清单弹层顶部小横条居中（R100-3）', Math.abs(bar.mid - bar.smid) < 2, JSON.stringify(bar));
          await p.goto(BASE + 'tests/blank.html'); await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow .bk-pick:not(:disabled)');
          const d = await p.$eval('.bookrow .bk-pick:not(:disabled)', a => { const r = a.getBoundingClientRect(), rg = document.createRange(); rg.selectNodeContents(a); const t = rg.getBoundingClientRect(); return { b: r.top + r.height / 2, t: t.top + t.height / 2 }; });
          ok('T88 词库列表「选择」文字垂直居中（R100-2）', Math.abs(d.b - d.t) < 2, JSON.stringify(d));
        }
        await c.close();
      }
      // V2.1 的记录可信度低时不保存（T61），这里看正常记录：词汇量清单是按 BNC/COCA 级别的表格，不展开单词
      const { c, p } = await ctx({ items: [...roundBase, item('wgv', 'wgv_en_adv1', advRec())], mobile: 390 });
      await p.goto(BASE); await p.waitForSelector('.est-card');
      await p.tap('[data-list="vocab"]'); await p.waitForSelector('.lsheet .band-table');
      const sheet = (await p.textContent('.lsheet')).replace(/\s+/g, ' ');
      ok('T88 词汇量清单：按词族级别列表格（第 N 级、估计认识、约多少个），不展开单词', /词族级别/.test(sheet) && /第 1 级/.test(sheet) && /约 [\d,]+ 个/.test(sheet) && !(await p.$('.lsheet [data-band]')), sheet.slice(0, 160));
      await c.close(); }
  }

  // T64 日语、韩语也是四选一（T-32）：日语有汉字的词随机出读音题或意思题，题面不注假名；韩语出意思题；不出假词
  for (const L of ['ja', 'ko']) {
    const { c, p } = await ctx({ items: [] }); await p.evaluate(L => localStorage.setItem('wg_lang', L), L);
    await p.addInitScript(() => { let t = 0; performance.now = () => (t += 3500); });
    await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card .opt', { timeout: 30000 });
    const seen = { read: 0, sense: 0, ruby: 0 }; let n = 0;
    while (n < 80 && !(await p.$('.est-big'))) { await p.waitForSelector('.test-card:not([data-done]), .est-big'); if (await p.$('.est-big')) break;
      const ask = await p.textContent('.test-card .ask'); if (/读音/.test(ask)) seen.read++; else seen.sense++; if (await p.$('.test-word ruby')) seen.ruby++;
      await tAns(p, '.test-card button[data-o="3"]'); n++; }
    ok(`T64 ${L}：基础测试能做完，四个选项 +「不确定」「不认识」，题面不注读音`, !!(await p.$('.est-big')) && seen.ruby === 0 && n >= 20 && n <= 50, JSON.stringify({ n, ...seen }));
    ok(`T64 ${L}：${L === 'ja' ? '读音题和意思题都有' : '只有意思题'}`, L === 'ja' ? seen.read > 0 && seen.sense > 0 : seen.read === 0, JSON.stringify(seen));
    const v = (await idbAll(p)).filter(x => x.kind === 'wgv');
    ok(`T64 ${L}：记录写在 wgv_${L}_ 下`, v.length === 1 && v[0].id.startsWith(`wgv_${L}_`), JSON.stringify(v.map(x => x.id)));
    ok(`T64 ${L}：无脚本错误`, !p.errors.length, p.errors.join(' | '));
    await c.close();
  }

  const f = results.filter(r => !r.c);
  console.log(`\n共 ${results.length} 项：PASS ${results.length - f.length} / FAIL ${f.length}`);
  await browser.close();
  process.exit(f.length || !results.length ? 1 : 0); // 有失败时退出码非零（第四轮自审）
})().catch(async e => { console.log('SCRIPT ERROR', e.message); await browser?.close(); process.exit(1); });

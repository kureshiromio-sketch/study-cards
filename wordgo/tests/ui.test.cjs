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
  // #137 本轮清单页：旧测试默认自动点「逐个学习」（没有新词时点「直接做题」），roundList: true 时不自动点
  if (!opts.roundList) await c.addInitScript(() => { const seen = new WeakSet(); new MutationObserver(() => { const b = document.getElementById('ls-study') || document.getElementById('ls-quiz'); if (b && !seen.has(b)) { seen.add(b); setTimeout(() => b.isConnected && b.click(), 0); } }).observe(document, { childList: true, subtree: true }); });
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
const tAns = async (p, sel) => { await p.waitForSelector('.test-card:not([data-done]), .est-big, #t-again, #ans-next', { timeout: 20000 }); if (await p.$('#ans-next')) { await p.click('#ans-next'); await p.waitForSelector('.est-big'); return false; } if (!(await p.$('.test-card:not([data-done])'))) return false; await p.waitForTimeout(320); await p.click(sel); await p.waitForTimeout(30); await p.evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))); return true; };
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
  browser = await chromium.launch();
  const wgsCount = async p => (await idbAll(p)).filter(x => x.kind === 'wgs' && x.data.s.length >= 4).length;
  // T12 例句缓冲区：首页空闲时为接下来要学的词备好例句（备量 = max(10, 每轮词数)）；进入学习不用再等
  { const { c, p, st } = await ctx({ items: base() });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    await p.waitForFunction(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').getAll(); q.onsuccess = () => res(q.result.filter(x => x.kind === 'wgs' && x.data.s.length >= 4).length >= 10); }; }), null, { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(1500);
    const n = await wgsCount(p);
    ok('T12 打开首页：后台为接下来 10 个新词备好例句，另给刷词下一组前 12 个词备好（每词至少 4 句）', n === 12, `wgs=${n} calls=${st.calls}`);
    ok('T12 按批请求（每批最多 4 个词），同一次写出整句译文（12-19 创始人）', st.calls >= 3 && st.bodies.every(b => (b.messages[1].content.match(/^\d+\. /gm) || []).length <= 4 && /"zh"/.test(b.messages[1].content) && !/Do not translate/.test(b.messages[1].content)), `calls=${st.calls}`);
    const saved = (await idbAll(p)).find(x => x.kind === 'wgs');
    ok('T12 存下来的例句没有译文字段（显示时才翻译）', saved.data.s.every(x => x.zh === undefined), JSON.stringify(saved.data.s[0]));
    const c0 = st.calls;
    await p.click('#go-learn'); await p.waitForSelector('.study-card .all-sents .s');
    ok('T12 进入学习：例句已备好，直接显示，不再请求', !(await p.$('.gen-wait')) && st.calls === c0 && (await p.$$('.study-card .all-sents .s')).length === 3, `calls ${c0}→${st.calls}`);
    await p.screenshot({ path: '/tmp/wordgo-u-study.png' });
    await p.goto(BASE); await p.reload(); await p.waitForSelector('#go-learn'); await p.waitForTimeout(1500);
    ok('T12 备好的不少于备量一半时不再请求', st.calls === c0, `calls ${c0}→${st.calls}`);
    await c.close(); }
  // T36 换词库：立即为新词库接下来的词准备例句
  { const { c, p, st } = await ctx({ items: base() });
    await p.goto(BASE); await p.waitForSelector('#go-learn'); await p.waitForTimeout(2500);
    const before = st.bodies.length;
    await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow'); await p.click('.bookrow[data-id="tag:gre"]');
    await p.waitForFunction(() => !/lex/.test(location.hash)); await p.goto(BASE); await p.waitForSelector('#go-learn'); await p.waitForTimeout(2500); // 选完回到来的页面（#105），不再固定回学习计划页
    const words = st.bodies.slice(before).flatMap(b => [...b.messages[1].content.matchAll(/^\d+\. (.+?)(?: — | \(|$)/gm)].map(m => m[1]));
    const gre = await p.evaluate(async ws => { const d = await (await fetch('data/en.json')).json(); const m = new Map(d.rows.map(x => [x[0], x[3]])); return ws.filter(w => (m.get(w) & (1 << 7)) > 0).length; }, words);
    ok('T36 换词库后立即为新词库的词请求例句（和旧词库重合、已备好的不重复请求）', words.length >= 5 && gre === words.length, `${gre}/${words.length}`);
    await c.close(); }

  // T06 一个词一直答「不认识」：最多出 3 次，这一轮能结束，词进待复习；连续答错 3 次自动加入单词本
  { const { c, p } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn');
    for (let i = 0; i < 3; i++) { await answer(p, 1); await p.click('#next'); }
    await p.waitForSelector('.done-big', { timeout: 10000 });
    const txt = await p.textContent('#view');
    ok('T06 一直答错：出满 3 次后结束这一轮', /待复习\s*1/.test(txt), txt.replace(/\s+/g, ' ').slice(0, 120));
    const all = await idbAll(p);
    const prog = all.filter(x => x.kind === 'wgw');
    ok('T06 错词保留待复习（due 在 10 分钟内）', prog.length === 1 && prog[0].data.due - Date.now() < 11 * 60000);
    const w = prog[0].id.replace('wgw_en_', '');
    ok('T06 连续答错 3 次：自动加入单词本，记录连错 3 次、累计错 3 次', all.some(x => x.id === 'vocab_' + w && !x.deleted && x.data.deckId === 'vocabulary-book') && prog[0].data.cw === 3 && prog[0].data.wr === 3, JSON.stringify(prog[0].data));
    await c.close(); }

  // T07 先错后对、模糊、跳过、太简单：统计分开记
  { const { c, p } = await ctx({ items: base([], 4) });
    await p.goto(BASE + '#/learn');
    await answer(p, 1); await p.click('#next');        // 词1 不认识
    await answer(p, 2); await p.click('#next');        // 词2 模糊
    await p.waitForSelector('#qbox [data-x="skip"]'); await p.click('#qbox [data-x="skip"]'); // 词3 跳过
    await answer(p, 3); await p.click('#too-easy');     // 词4 认识后标太简单
    // 词1 再出一次，这次认识
    await answer(p, 3); await p.click('#next');
    await p.waitForSelector('.done-big', { timeout: 10000 });
    const t = (await p.textContent('#view')).replace(/\s+/g, ' ');
    ok('T07 自评第一次：认识/模糊/不认识 = 1/1/1（先错后对的词仍记为「不认识」）', t.includes('首次自评（认识 / 模糊 / 不认识）1 / 1 / 1'), t.slice(0, 200));
    ok('T07 最后记住 2、跳过 1、标为已掌握 1、待复习 0', /已记住2/.test(t) && /已跳过1/.test(t) && /已标记为已掌握1/.test(t) && /待复习0/.test(t));
    ok('T07 四选一没出现时显示「—」，不把自评当正确率', /首次选择正确—/.test(t));
    const vb = (await idbAll(p)).filter(x => x.kind === 'card' && !x.deleted);
    ok('T07 只错 1 次的词不会自动加入单词本', vb.length === 0, `cards=${vb.length}`);
    await p.screenshot({ path: '/tmp/wordgo-u-finish.png', fullPage: true });
    await c.close(); }

  // T08 换词库：会话按词库分开，换回去能接着背
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.click('#next');
    await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow'); await p.click('.bookrow[data-id="tag:gre"]');
    await p.waitForFunction(() => !/lex/.test(location.hash)); await p.goto(BASE); await p.waitForSelector('#go-learn'); await p.click('#go-learn'); await p.waitForSelector('.study-card .w'); // 选完回到来的页面（#105），不再固定回学习计划页
    const word = (await p.textContent('.study-card .w')).toLowerCase();
    const isGre = await p.evaluate(async w => { const d = await (await fetch('data/en.json')).json(); const r = d.rows.find(x => x[0] === w); return !!r && (r[3] & (1 << 7)) > 0; }, word);
    ok('T08 换到 GRE 后，新一轮的词来自 GRE（不混入四级的旧一轮）', isGre, word);
    await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow'); await p.click('.bookrow[data-id="tag:cet4"]');
    await p.waitForFunction(() => !/lex/.test(location.hash)); await p.goto(BASE); await p.waitForSelector('#go-learn'); // 选完回到来的页面（#105），不再固定回学习计划页
    ok('T08 换回四级：显示「继续学习」，接着上次那一轮', (await p.textContent('#go-learn')).includes('继续学习'));
    await c.close(); }

  // T09 AI 只给超难句：一句都不缓存为合格句，明确告诉用户
  { const { c, p, st } = await ctx({ items: base([], 1), mode: 'hard' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    const w = await p.textContent('.study-card .w');
    await p.waitForFunction(() => /暂无符合难度要求的例句/.test(document.querySelector('.all-sents')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    const t = await p.textContent('.all-sents');
    const wgs = (await idbAll(p)).find(x => x.id === 'wgs_en_' + w);
    ok('T09 超难句不进合格缓存（s 为空）', !!wgs && wgs.data.s.length === 0, JSON.stringify(wgs?.data).slice(0, 120));
    ok('T09 告诉用户原因，卡片其他内容照常显示', /暂无符合难度要求的例句/.test(t) && await p.isVisible('.study-card .ws-mean'), t.replace(/\s+/g, ' ').slice(0, 100));
    ok('T09 重写有上限（同一个词最多 3 次请求）', callsFor(st, w) === 3, `calls(${w})=${callsFor(st, w)}`);
    const second = st.bodies.filter(b => new RegExp(`\\d+\\. ${w} `).test(b.messages[1].content))[1]?.messages[1].content || '';
    ok('T09 重写时只补缺的句数，并告知避开的难词', /do NOT use these words/.test(second) && /\(write \d sentences\)/.test(second), second.split('\n').pop().slice(0, 140));
    await c.close(); }

  // T11/T10 自建词库：词库外的词和短语不丢
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE + '#/lex'); await p.waitForSelector('#cb-words');
    await p.fill('#cb-name', '测试本'); await p.fill('#cb-words', "abandon\ngive up = 放弃\nzorblaxian = 测试释义\nrock'n'roll\nabandon");
    await p.click('#cb-add'); await p.waitForSelector('#pl-book, .est-card'); // 新建后直接设为当前词库、回到来的页面（#126 取消详情页入口）
    const cid = (await idbAll(p)).find(x => x.kind === 'wgc').id; await p.goto(BASE + '#/book/' + encodeURIComponent(cid)); await p.waitForSelector('.chips');
    const t = (await p.textContent('#view')).replace(/\s+/g, ' ');
    ok('T11 4 条不同的词都保留（重复的 abandon 合并）', /全部 4/.test(t), t.slice(0, 80));
    ok('T11 词库外条目原样保留并显示自己写的释义', t.includes('zorblaxian') && t.includes('测试释义') && t.includes("rock'n'roll") && /词库外 3/.test(t));
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    let found = false;
    for (let i = 0; i < 4 && !found; i++) {
      await p.waitForSelector('.study-card .all-sents .s', { timeout: 20000 }).catch(() => {});
      if ((await p.$$eval('.all-sents b', a => a.map(x => x.textContent))).includes('give up')) found = true;
      if ((await p.textContent('#st-next')) === '开始练习') break; await p.click('#st-next');
    }
    ok('T11 短语 give up 能学，例句里整段加粗', found);
    ok('T11 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T51 学习卡片（#70 v2）：方案四相连细框，不显示栏名；每个词性一行；词根词源（词源眼睛全局保持）；3 个例句、点读、眼睛、长按查词；书签按钮加入 / 移出单词本；没有喇叭和「更换」
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { showZh: false, showEty: true } });
    await p.goto(BASE + '#/learn'); await answer(p, 3);
    await p.waitForFunction(() => document.querySelectorAll('#reveal .all-sents .s').length === 3, null, { timeout: 15000 }).catch(() => {});
    const lay = await p.evaluate(() => { const g = document.querySelector('#reveal .wgrp'); const secs = [...g.querySelectorAll('.wsec')]; const cs = e => getComputedStyle(e);
      const gaps = secs.slice(1).map((e, i) => Math.round(e.getBoundingClientRect().top - secs[i].getBoundingClientRect().bottom));
      const ss = [...document.querySelectorAll('#reveal .all-sents .s')];
      return { grpBorder: cs(g).borderTopWidth, radius: cs(g).borderTopLeftRadius, bgs: [...new Set(secs.map(e => cs(e).backgroundColor))].length, gaps, order: secs.map(e => [...e.classList].find(k => /^ws-/.test(k))),
        chips: document.querySelectorAll('#reveal .chip-h').length, sents: ss.length, firstCur: ss[0]?.classList.contains('cur'), curEn: document.querySelector('#reveal .all-sents .s.cur .s-txt')?.textContent.trim(), noSent: !document.querySelector('.sent-card'), firstEn: ss[0]?.querySelector('.s-txt').textContent.trim(),
        speakers: document.querySelectorAll('#reveal .say1, #reveal button.say-w').length, swap: !!document.querySelector('.swap'), tag: !!document.querySelector('#reveal .all-sents .tag'),
        vb: !!document.querySelector('#reveal .wline #to-vb'), actsVb: !!document.querySelector('#reveal .word-acts #to-vb, #reveal .word-acts .act-vb'), acts: document.querySelectorAll('#reveal .word-acts button').length }; });
    ok('T51 分栏组：1px 外框、圆角 14、栏紧贴（无空隙）、只用一种底色；顺序 释义（首行本句）→ 词根词源 → 例句（卡片 v3）', lay.grpBorder === '1px' && lay.radius === '14px' && lay.bgs === 1 && lay.gaps.every(g => g <= 0) && JSON.stringify(lay.order) === JSON.stringify(['ws-mean', 'ws-ety', 'ws-ex']), JSON.stringify(lay));
    ok('T51 不显示任何栏名标签；答题后也是 3 个例句，第 1 句是本题句子', lay.chips === 0 && lay.sents === 3 && lay.firstCur && lay.firstEn === lay.curEn && lay.noSent, JSON.stringify(lay));
    ok('T51 没有喇叭图标、「更换」按钮和词义小标签', lay.speakers === 0 && !lay.swap && !lay.tag, JSON.stringify(lay));
    ok('T51 单词行右上角是书签按钮；卡片下方只有「标记为已掌握」', lay.vb && !lay.actsVb && lay.acts === 1, JSON.stringify(lay));
    const eye0 = await p.$eval('#reveal .s-eye', e => ({ exp: e.getAttribute('aria-expanded'), label: e.getAttribute('aria-label'), hidden: e.closest('.s').querySelector('.s-more').hidden }));
    await p.waitForTimeout(600);
    ok('T51 例句眼睛默认收起，收起时不请求翻译', eye0.exp === 'false' && eye0.label === '显示释义和译文' && eye0.hidden && st.trCalls === 0, JSON.stringify({ eye0, tr: st.trCalls }));
    await p.click('#reveal .s-eye');
    await p.waitForFunction(() => /^译：/.test(document.querySelector('#reveal .s-more .s-zh')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
    const eye1 = await p.$eval('#reveal .s', e => ({ exp: e.querySelector('.s-eye').getAttribute('aria-expanded'), vis: !e.querySelector('.s-more').hidden, m: e.querySelector('.s-m')?.textContent || '', zh: e.querySelector('.s-zh')?.textContent || '' }));
    ok('T51 点眼睛展开：「本句：…」和整句译文，只为这一句请求翻译；其他句仍收起', eye1.exp === 'true' && eye1.vis && /^本句：/.test(eye1.m) && /^译：/.test(eye1.zh) && st.trCalls === 1 && (await p.$$eval('#reveal .s-more', a => a.filter(x => x.hidden).length)) === 2, JSON.stringify({ eye1, tr: st.trCalls }));
    await p.click('#reveal .s-eye');
    ok('T51 再点一次收起', await p.$eval('#reveal .s', e => e.querySelector('.s-more').hidden));
    // 点读：点单词、点句子朗读，朗读中底色变浅
    await p.evaluate(() => { window.__said = []; speechSynthesis.speak = u => { window.__said.push(u.text); setTimeout(() => u.onend && u.onend(), 300); }; });
    await p.click('#reveal .say-w'); const hiW = await p.$eval('#reveal .say-w', e => e.classList.contains('speaking'));
    await p.click('#reveal .all-sents .s:nth-child(2) .s-txt'); const hiS = await p.$eval('#reveal .all-sents .s:nth-child(2) .s-txt', e => e.classList.contains('speaking'));
    await p.waitForTimeout(500); const said = await p.evaluate(() => window.__said); const off = await p.$$eval('.speaking', a => a.length);
    ok('T51 点单词读单词、点句子读整句，朗读中底色变浅，读完恢复', said.length === 2 && said[1] === (await p.$eval('#reveal .all-sents .s:nth-child(2) .s-txt', e => e.textContent.trim())) && hiW && hiS && off === 0, JSON.stringify({ said, hiW, hiS, off }));
    // 书签：加入 / 移出单词本
    const w = (await p.textContent('#reveal .w')).trim(); const has = async () => (await idbAll(p)).some(x => x.id === 'vocab_' + w && !x.deleted);
    await p.click('#reveal #to-vb'); const b1 = await p.$eval('#reveal #to-vb', e => [e.classList.contains('on'), e.getAttribute('aria-label')]); const h1 = await has();
    await p.click('#reveal #to-vb'); const b2 = await p.$eval('#reveal #to-vb', e => [e.classList.contains('on'), e.getAttribute('aria-label')]); const h2 = await has();
    ok('T51 书签按钮：点一下加入单词本（实心、「移出单词本」），再点移出', b1[0] && b1[1] === '移出单词本' && h1 && !b2[0] && b2[1] === '加入单词本' && !h2, JSON.stringify({ b1, h1, b2, h2 }));
    // 词源眼睛：默认只显示词根，点开显示词源；全局保持
    const e0 = await p.$eval('#reveal .ws-ety', e => ({ root: e.querySelector('.ety-root')?.textContent, hid: e.querySelector('.ety-txt')?.hidden, eye: !!e.querySelector('.ety-eye') }));
    await p.click('#reveal .ety-eye'); const e1 = await p.$eval('#reveal .ws-ety .ety-txt', e => !e.hidden);
    ok('T51 词根词源：默认只显示词根，点眼睛显示词源', /的词根/.test(e0.root) && e0.hid === true && e0.eye && e1, JSON.stringify(e0));
    await p.click('#next'); await p.waitForTimeout(300);
    await p.evaluate(() => { location.hash = '#/word/apple'; }); await p.waitForSelector('.study-card .ws-ety .ety-txt', { timeout: 15000, state: 'attached' });
    const e2 = await p.$eval('.study-card .ws-ety .ety-txt', e => !e.hidden);
    const saved1 = await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings') || '{}').etyOpen);
    await p.click('.study-card .ety-eye'); await p.waitForTimeout(100);
    const e3 = await p.$eval('.study-card .ws-ety .ety-txt', e => e.hidden); const saved2 = await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings') || '{}').etyOpen);
    ok('T51 词源眼睛是全局开关：换到别的卡片仍展开；开关存进设置（下次打开保持）', e2 && e3 && saved1 === true && saved2 === false, JSON.stringify({ e2, e3, saved1, saved2 }));
    ok('T51 没有脚本错误（答题后）', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { showZh: false, showEty: true } });
    st.noteRoot = '单一词根'; st.noteEty = '源自古英语';
    await p.goto(BASE + '#/word/apple'); await p.waitForSelector('.study-card .ws-ety .ety-txt', { timeout: 15000, state: 'attached' });
    const ety = await p.$eval('.study-card .ws-ety', e => ({ t: e.textContent, root: !!e.querySelector('.ety-root'), eye: !!e.querySelector('.ety-eye'), vis: !e.querySelector('.ety-txt').hidden }));
    ok('T51 词根拆不开：不显示「单一词根」，直接显示词源，不放眼睛', !/单一词根/.test(ety.t) && !ety.root && !ety.eye && ety.vis && /古英语/.test(ety.t), JSON.stringify(ety));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { showZh: false, showEty: true } });
    st.noteRoot = ''; st.noteEty = '';
    await p.goto(BASE + '#/word/apple'); await p.waitForSelector('.study-card .all-sents .s', { timeout: 20000 }); await p.waitForTimeout(800);
    await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .s').length === 3, null, { timeout: 15000 }).catch(() => {});
    const t = await p.evaluate(() => ({ ety: !!document.querySelector('.study-card .ws-ety'), n: document.querySelectorAll('.study-card .all-sents .s').length, cur: !!document.querySelector('.study-card .ws-cur') }));
    ok('T51 学习卡片：没有「本句」栏；没有词根也没有词源时整栏不显示；3 句例句', !t.cur && !t.ety && t.n === 3, JSON.stringify(t));
    await p.click('.study-card .all-sents .s:nth-child(2) .s-eye');
    const open = await p.$$eval('.study-card .all-sents .s', a => a.map(e => !e.querySelector('.s-more').hidden));
    ok('T51 每句单独展开，互不影响', JSON.stringify(open) === JSON.stringify([false, true, false]), JSON.stringify(open));
    const btn = await p.$eval('.study-card .all-sents .s .s-eye', e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    ok('T51 眼睛按钮点击区 40×40', btn[0] === 40 && btn[1] === 40, JSON.stringify(btn));
    // 长按查词：选中并弹出小卡片；长按不朗读
    await p.evaluate(() => { window.__said = []; speechSynthesis.speak = u => window.__said.push(u.text); });
    const tk = await p.$('.study-card .all-sents .s:nth-child(1) .tk'); const tkText = (await tk.textContent()).trim();
    const bb = await tk.boundingBox(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down(); await p.waitForTimeout(600); await p.mouse.up();
    await p.waitForSelector('.wsheet', { timeout: 3000 }).catch(() => {});
    const sh = await p.evaluate(() => ({ open: !!document.querySelector('.wsheet'), sel: document.querySelector('.tk.sel')?.textContent, w: document.querySelector('.wsheet .w')?.textContent, more: document.querySelector('.wsheet .sheet-more')?.getAttribute('href') || '', none: document.querySelector('.wsheet .sheet-none')?.textContent || '', vb: !!document.querySelector('.wsheet #sh-vb'), said: window.__said.length }));
    ok('T51 长按例句里的词：选中并从底部弹出这个词的小卡片（单词、书签、查看完整卡片；查不到时提示），长按不朗读', sh.open && sh.sel === tkText && sh.said === 0 && ((sh.w && sh.vb && /^#\/word\//.test(sh.more)) || sh.none === '词库中没有这个词'), JSON.stringify(sh));
    await p.screenshot({ path: '/tmp/wordgo-u-sheet.png' });
    await p.mouse.click(200, 40); await p.waitForTimeout(200);
    ok('T51 点遮罩关闭小卡片，取消选中', !(await p.$('.wsheet')) && !(await p.$('.tk.sel')));
    for (const width of [390, 320]) { await p.setViewportSize({ width, height: 800 }); await p.waitForTimeout(200); await p.screenshot({ path: `/tmp/wordgo-u-card-${width}.png`, fullPage: true }); }
    ok('T51 320 宽不出现横向滚动', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    ok('T51 没有脚本错误（学习卡片）', !p.errors.length, p.errors.join(' | '));
    await c.close(); }

  // T56 手机模式 + 真实触摸（审核 R55-6～9）：翻页时页面不被撑宽；长按查词松手后弹层不关；查词后再点句子照常朗读；弹层开着按返回一起关
  for (const W of [390, 320]) { const { c, p } = await ctx({ items: base([], 3), settings: { showZh: false }, mobile: W });
    const cdp = await c.newCDPSession(p);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    const center = async sel => { const b = await (await p.$(sel)).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    const tap = async sel => { const [x, y] = await center(sel); await touch('touchStart', x, y); await p.waitForTimeout(40); await touch('touchEnd'); await p.waitForTimeout(150); };
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s'); await p.waitForTimeout(300);
    const geo = () => p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, next: Math.round(document.querySelector('#st-next').getBoundingClientRect().right), menu: Math.round(document.querySelector('#menu-btn')?.getBoundingClientRect().right ?? 0) }));
    const g0 = await geo(); const gs = [];
    { const [x, y] = await center('#st-next'); await touch('touchStart', x, y); await p.waitForTimeout(40); await touch('touchEnd'); for (const t of [30, 60, 100, 300]) { await p.waitForTimeout(t === 30 ? 30 : 40); gs.push(await geo()); } }
    ok(`T56 ${W} 宽：点「下一个」翻页时和翻页后页面不变宽，下一个和 ☰ 不出屏幕`, /2 \/ 3/.test(await p.textContent('.meta-row')) && gs.every(g => g.sw <= g0.iw && g.iw === g0.iw && g.next <= g0.iw && g.menu <= g0.iw), JSON.stringify({ g0, gs }));
    { const b = await (await p.$('.study-card')).boundingBox(); const y = b.y + 60; await touch('touchStart', b.x + b.width * 0.8, y); for (let k = 1; k <= 8; k++) { await touch('touchMove', b.x + b.width * 0.8 - 30 * k, y); await p.waitForTimeout(16); } gs.length = 0; gs.push(await geo()); await touch('touchEnd'); for (let k = 0; k < 3; k++) { await p.waitForTimeout(60); gs.push(await geo()); } }
    ok(`T56 ${W} 宽：左滑跟手和滑入时页面不变宽`, gs.every(g => g.sw <= g0.iw && g.next <= g0.iw), JSON.stringify(gs));
    await p.evaluate(() => { window.__said = []; speechSynthesis.speak = u => { window.__said.push(u.text); setTimeout(() => u.onend && u.onend(), 50); }; });
    await p.waitForTimeout(500);
    const [tx, ty] = await p.evaluate(() => { const b = document.querySelectorAll('.study-card .all-sents .s')[0].querySelectorAll('.tk')[1].getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; });
    await p.evaluate(() => { window.__ev = []; for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'click']) document.addEventListener(t, e => window.__ev.push(t + '→' + String(e.target.className || e.target.tagName).split(' ')[0]), true); });
    await touch('touchStart', tx, ty); await p.waitForTimeout(700); await touch('touchEnd'); await p.waitForTimeout(300);
    { const r = { open: !!(await p.$('.wsheet')), said: await p.evaluate(() => window.__said), ev: await p.evaluate(() => (window.__ev || []).join(' ')) }; ok(`T56 ${W} 宽：长按查词松手后弹层还开着，没有朗读`, r.open && !r.said.length, JSON.stringify(r)); }
    await p.waitForTimeout(300); await touch('touchStart', W / 2, 40); await p.waitForTimeout(40); await touch('touchEnd'); await p.waitForTimeout(200); // 点遮罩上方空白处
    ok(`T56 ${W} 宽：之后点遮罩照常关闭`, !(await p.$('.wsheet')));
    await p.waitForTimeout(300); await tap('.study-card .all-sents .s:nth-child(1) .s-txt'); await p.waitForTimeout(100);
    ok(`T56 ${W} 宽：查词后第一次点同一句照常朗读（R55-8）`, (await p.evaluate(() => window.__said.length)) === 1, JSON.stringify(await p.evaluate(() => window.__said)));
    await touch('touchStart', tx, ty); await p.waitForTimeout(700); await touch('touchEnd'); await p.waitForTimeout(300);
    const had = !!(await p.$('.wsheet')); await p.goBack(); await p.waitForTimeout(500);
    ok(`T56 ${W} 宽：弹层开着按返回，弹层一起关掉（R55-9）`, had && !(await p.$('.wsheet')) && !(await p.$('.wsheet-mask')));
    ok(`T56 ${W} 宽：没有脚本错误`, !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T52 学习段翻页（#71）：翻页按钮固定悬浮、位置不随卡片变化；标记按钮在大单词正下方；跳过学习（确认后进入练习）；跟手滑动；滚动时不和返回 / ☰ 重叠；提示条不盖按钮
  const drag = (p, dx, end = true) => p.evaluate(([dx, end]) => { const el = document.querySelector('.study-card'); const r = el.getBoundingClientRect(); const x0 = r.left + r.width / 2, y = r.top + 40;
    const mk = x => new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [mk(x0)], changedTouches: [mk(x0)] }));
    for (let k = 1; k <= 4; k++) el.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [mk(x0 + dx * k / 4)], changedTouches: [mk(x0 + dx * k / 4)] }));
    const moved = getComputedStyle(el).transform;
    if (end) el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [mk(x0 + dx)] }));
    return moved; }, [dx, end]);
  { const { c, p, st } = await ctx({ items: base([], 3), settings: { showZh: false } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s');
    const pos = () => p.evaluate(() => { const r = e => { const b = document.querySelector(e).getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width)]; }; return { prev: r('#st-prev'), next: r('#st-next'), skip: r('#st-skip'), fixed: getComputedStyle(document.querySelector('.study-nav')).position }; });
    const p1 = await pos(); const w1 = await p.textContent('.study-card .w');
    await openEyes(p); await p.waitForTimeout(200); const p1b = await pos();
    await p.click('#st-next'); await p.waitForFunction(() => /2 \/ 3/.test(document.querySelector('.meta-row').textContent)); await p.waitForTimeout(250);
    const p2 = await pos();
    ok('T52 「上一个」「下一个」是固定悬浮的图标按钮，长卡片、短卡片、换卡后位置完全一样', p1.fixed === 'fixed' && JSON.stringify(p1) === JSON.stringify(p1b) && JSON.stringify(p1.prev) === JSON.stringify(p2.prev) && JSON.stringify(p1.next) === JSON.stringify(p2.next), JSON.stringify({ p1, p1b, p2 }));
    const under = await p.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); return r('#too-easy').top >= r('.study-card .wline').bottom - 1 && r('#too-easy').bottom <= r('.study-card .wgrp').top + 1; });
    ok('T52 学习卡片：两个标记按钮在大单词正下方', under);
    // 跟手：拖动中卡片跟着移动；拖得不够远松手后回到原位；拖够远滑出换卡
    const mv = await drag(p, -40); await p.waitForTimeout(300);
    const still = /2 \/ 3/.test(await p.textContent('.meta-row'));
    const mv2 = await drag(p, -150); await p.waitForFunction(() => /3 \/ 3/.test(document.querySelector('.meta-row').textContent), null, { timeout: 3000 }).catch(() => {});
    ok('T52 左滑跟手：拖动时卡片跟着移动，拖得不够远回原位，够远滑出到下一张', /matrix/.test(mv) && still && /matrix/.test(mv2) && /3 \/ 3/.test(await p.textContent('.meta-row')), JSON.stringify({ mv, still, mv2 }));
    await p.waitForTimeout(250);
    ok('T52 最后一张：「下一个」变「开始练习」，「跳过学习」隐藏但不改变按钮位置', (await p.textContent('#st-next')) === '开始练习' && !(await p.isVisible('#st-skip')) && JSON.stringify((await pos()).prev) === JSON.stringify(p1.prev), JSON.stringify(await pos()));
    await drag(p, 150); await p.waitForFunction(() => /2 \/ 3/.test(document.querySelector('.meta-row').textContent), null, { timeout: 3000 }).catch(() => {});
    ok('T52 右滑跟手：回到上一张', /2 \/ 3/.test(await p.textContent('.meta-row')));
    await p.click('#st-prev'); await p.waitForFunction(() => /1 \/ 3/.test(document.querySelector('.meta-row').textContent)); await p.waitForTimeout(250);
    await drag(p, 150); await p.waitForTimeout(400);
    ok('T52 第一张右滑：不翻页，卡片回原位', /1 \/ 3/.test(await p.textContent('.meta-row')) && await p.$eval('.study-card', e => !e.style.transform));
    // 滚动：两个标记按钮滚到顶部时，返回和 ☰ 仍是最上面的元素（被同色横条挡住，不重叠）
    await p.setViewportSize({ width: 390, height: 560 }); await openEyes(p); await p.waitForTimeout(200);
    await p.evaluate(() => { const b = document.querySelector('#too-easy').getBoundingClientRect(); window.scrollBy(0, b.top - 20); }); await p.waitForTimeout(150);
    const top = await p.evaluate(() => { const hit = sel => { const b = document.querySelector(sel).getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!e?.closest(sel); }; const t = document.querySelector('#too-easy').getBoundingClientRect(); return { back: hit('#back'), menu: hit('#menu-btn'), actsTop: Math.round(t.top), scrolled: scrollY > 0 }; });
    ok('T52 卡片往上滚：标记按钮不和左上返回、右上 ☰ 重叠', top.back && top.menu && top.scrolled, JSON.stringify(top));
    await p.screenshot({ path: '/tmp/wordgo-u-71-scroll.png' });
    await p.evaluate(() => scrollTo(0, 0)); await p.setViewportSize({ width: 390, height: 844 });
    // 提示条不盖按钮
    await p.evaluate(() => { const t = document.querySelector('#toast'); t.textContent = '已标记为已掌握'; t.classList.add('show'); });
    const tov = await p.evaluate(() => { const a = document.querySelector('#toast').getBoundingClientRect(); return [...document.querySelectorAll('.study-nav button')].filter(b => getComputedStyle(b).visibility !== 'hidden').every(b => { const r = b.getBoundingClientRect(); return a.bottom <= r.top || a.top >= r.bottom || a.right <= r.left || a.left >= r.right; }); });
    ok('T52 提示条不盖住底部按钮', tov);
    for (const width of [390, 320]) { await p.setViewportSize({ width, height: 760 }); await p.evaluate(() => document.querySelector('#toast').classList.remove('show')); await p.waitForTimeout(150); await p.screenshot({ path: `/tmp/wordgo-u-71-${width}.png` }); }
    // 跳过学习：取消不变；确认后进入练习，3 个词都出题
    await p.click('#st-skip'); await p.waitForSelector('.menu .confirm-text');
    const dlg = await p.evaluate(() => ({ t: document.querySelector('.menu .confirm-text').textContent, b: [...document.querySelectorAll('.menu button')].map(x => x.textContent) }));
    ok('T52 「跳过学习」弹确认：「跳过本轮学习，直接开始练习？」，按钮「跳过」「取消」', dlg.t === '跳过本轮学习，直接开始练习？' && dlg.b.includes('跳过') && dlg.b.includes('取消'), JSON.stringify(dlg));
    await p.click('.menu button[data-v="0"]'); await p.waitForTimeout(200);
    ok('T52 取消：留在学习段', !!(await p.$('#st-next')) && /1 \/ 3/.test(await p.textContent('.meta-row')));
    await p.click('#st-skip'); await p.click('.menu button[data-v="1"]'); await p.waitForSelector('#qbox button[data-g]');
    const seen = new Set();
    for (let k = 0; k < 3; k++) { await p.waitForSelector('#qbox button[data-g]'); await p.click('#qbox button[data-g="3"]'); await p.waitForSelector('#next'); seen.add((await p.textContent('#reveal .w')).trim()); await p.click('#next'); }
    ok('T52 确认跳过：直接进入练习，跳过的词都出题', seen.size === 3 && seen.has(w1.trim()), JSON.stringify([...seen]));
    ok('T52 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T53 数据来源页（#67）：设置 › 关于 › 数据来源，列出各来源、用途、许可和署名文字
  { const { c, p } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/settings'); await p.click('.ui-setlist a[href="#/settings/about"]');
    await p.waitForSelector('a[href="#/settings/sources"]'); await p.click('a[href="#/settings/sources"]'); await p.waitForSelector('.src-card');
    const cards = await p.$$eval('.src-card', a => a.map(x => ({ h: x.querySelector('h3').textContent, t: x.innerText, links: [...x.querySelectorAll('a')].map(l => l.href) })));
    const groups = await p.$$eval('#view .section-title', a => a.map(x => x.textContent));
    const need = ['ECDICT', 'BNC/COCA', 'JMdict', '中文维基词典', 'zh-ja-dict', 'KANJIDIC2', 'OpenCC', 'JLPT', '日语词库', 'kuromoji', 'mecab-ipadic', '한국어기초사전', '韩语词库', 'wordfreq'];
    ok('T53 数据来源页按英语、日语、韩语、词频分组，列出全部来源（含英语 ECDICT），每项有署名，有许可的附许可链接', JSON.stringify(groups) === JSON.stringify(['英语', '日语', '韩语', '词频']) && need.every(k => cards.some(x => x.h.includes(k))) && cards.every(x => x.t.length > x.h.length) && cards.filter(x => /CC BY-SA/.test(x.t)).every(x => x.links.some(l => /creativecommons\.org/.test(l))), JSON.stringify({ groups, h: cards.map(x => x.h) }));
    ok('T53 JMdict 署名用 EDRDG 规定文字', cards.some(x => /Electronic Dictionary Research and Development Group/.test(x.t)));
    ok('T53 有返回（回到「关于」）', await p.isVisible('#back'));
    await p.click('#back'); await p.waitForTimeout(300);
    ok('T53 返回到「关于」', /#\/settings\/about$/.test(p.url()), p.url());
    ok('T53 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T54 词键：自建词库录入时去掉反斜杠和双引号；拼进 id 前统一成 NFC（架构统合 #59 词键核对）
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/lex'); await p.waitForSelector('#cb-words');
    await p.fill('#cb-name', '键测试'); await p.fill('#cb-words', 'qu"ux\nfo\\obar = 测试'); await p.click('#cb-add'); await p.waitForSelector('#pl-book, .est-card');
    const wgc = (await idbAll(p)).filter(x => x.kind === 'wgc').map(x => JSON.stringify(x.data)).join('');
    ok('T54 自建词库录入时去掉反斜杠和双引号', /quux/.test(wgc) && /foobar/.test(wgc), wgc.slice(0, 200));
    const nfc = await p.evaluate(() => { const d = '가'; return d.normalize('NFC') === '가'; });
    ok('T54 环境支持 NFC（idOf 用 normalize("NFC")）', nfc && /normalize\("NFC"\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../wordgo.js'), 'utf8')));
    await c.close(); }
  // T55 日语、韩语正式开放：不用本机开关，首页就有语言切换（去掉 1.05 的 wg_lang_open 开关）
  { const { c, p } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/'); await p.waitForSelector('.est-card');
    const open = await p.evaluate(() => localStorage.getItem('wg_lang_open'));
    ok('T55 没有本机开关也显示语言按钮', open === null && !!(await p.$('#lang-btn')), JSON.stringify({ open }));
    ok('T55 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T57 日语、韩语的词头显示（#62/#63）：日语汉字词注假名读音、习惯写假名的词正文写假名并把汉字注在上面；韩语原语汉字注在谚文上、标准发音写在 [] 里；分级词库和常用词库
  { const { c, p } = await ctx({ items: base([item('wgt', 'wgt_ja', wgt(3000)), item('wgt', 'wgt_ko', wgt(3000))], 1) });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    const card = async key => { await p.goto(BASE + '#/word/' + encodeURIComponent(key)); await p.waitForSelector('.study-card .w'); return p.$eval('.study-card .wc-head', el => ({ w: el.querySelector('.w').innerHTML, base: [...el.querySelector('.w').childNodes].map(n => n.nodeName === 'RUBY' ? n.firstChild.textContent : n.textContent).join(''), rt: [...el.querySelectorAll('.w rt')].map(r => r.textContent).join(','), ph: el.querySelector('.ws-ph')?.textContent || '' })); };
    const a = await card('思う|おもう');
    ok('T57 日语汉字词：显示「思う」，「思」上方注「おも」，不另写读音行', a.base === '思う' && a.rt === 'おも' && !a.ph, JSON.stringify(a));
    const b = await card('出来る|できる');
    ok('T57 日语习惯写假名的词：正文写「できる」，上方注汉字「出来」', b.base === 'できる' && b.rt === '出来', JSON.stringify(b));
    await card('図書館|としょかん'); await p.waitForSelector('.ws-kanji .kj', { timeout: 5000 }).catch(() => {});
    const kj = await p.$$eval('.ws-kanji .kj', a => a.map(x => ({ c: x.querySelector('.kj-c').textContent, zh: x.querySelector('.kj-zh')?.textContent || '', on: x.querySelector('.kj-on')?.textContent || '' })));
    ok('T57 日语卡片的汉字构成：図・書・館 各一行，図 的简体「图」、音读', kj.map(x => x.c).join('') === '図書館' && kj[0].zh === '图' && /ト/.test(kj[0].on) && kj[1].zh === '书', JSON.stringify(kj));
    await p.screenshot({ path: '/tmp/wordgo-ja-kanji.png' });
    await p.goto(BASE + '#/lex'); await p.waitForSelector('#view .card');
    const names = await p.textContent('#view');
    ok('T57 日语词库：JLPT N5～N1 和常用 1,000～10,000 词', ['JLPT N5', 'JLPT N1', '常用 1,000 词', '常用 10,000 词'].every(k => names.includes(k)), names.slice(0, 300));
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ko'));
    const k = await card('학교#0');
    ok('T57 韩语：显示「학교」，上方注原语汉字「學校」，标准发音写 [학꾜]', k.base === '학교' && k.rt === '學校' && k.ph === '[학꾜]', JSON.stringify(k));
    const k2 = await card('존경하다#0');
    ok('T57 韩语汉字词加하다：只在「존경」上注「尊敬」', k2.base === '존경하다' && k2.rt === '尊敬', JSON.stringify(k2));
    await p.goto(BASE + '#/lex'); await p.waitForSelector('#view .card');
    const kn = await p.textContent('#view');
    ok('T57 韩语词库：初级、中级、高级词汇和常用词', ['初级词汇', '中级词汇', '高级词汇', '常用 5,000 词'].every(x => kn.includes(x)), kn.slice(0, 300));
    ok('T57 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T58 日语例句（#62）：请求用日语提示、目标词标词键；收下时用 kuromoji 分词，存 t 和 k（不存 en）；显示时有汉字的词注假名、目标词连同助动词加粗；长按句中的词弹出这个词的小卡片
  { const { c, p, st } = await ctx({ items: base([item('wgt', 'wgt_ja', wgt(3000)), item('wgconf', 'wgconf_ja', { maxExtra: 3 })], 1) });
    st.sentFn = u => ({ items: [...u.matchAll(/\[id: (.+?)\]/g)].map(m => ({ word: m[1], s: ['私はそう思います。', '明日は雨だと思う。', 'それはいいと思いました。', '母も同じことを思った。', '友達もそう思っています。'].map((t, i) => ({ t, m: '想', p: 'v' })) })) });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    await p.goto(BASE + '#/word/' + encodeURIComponent('思う|おもう')); await p.waitForSelector('.study-card .all-sents .s', { timeout: 60000 });
    const b0 = st.bodies.find(b => (b.messages[1]?.content || '').includes('[id: 思う|おもう]')) || st.bodies[0]; // 后台可能先为别的词备例句：取请求这个词的那一次
    const sys = b0?.messages[0].content || '', u = b0?.messages[1].content || '';
    ok('T58 请求：日语提示，目标写词头和读音、标出词键', /Japanese vocabulary app/.test(sys) && u.includes('思う') && u.includes('[id: 思う|おもう]') && /"t"/.test(u), u.slice(0, 200));
    const v = await p.$$eval('.study-card .all-sents .s .s-txt', a => a.map(x => ({ b: (y => y ? [...y.childNodes].map(function g(n) { return n.nodeName === 'RT' ? '' : n.childNodes.length ? [...n.childNodes].map(g).join('') : n.textContent; }).join('') : '')(x.querySelector('b')), rt: [...x.querySelectorAll('rt')].map(r => r.textContent), tk: x.querySelectorAll('.tk').length, txt: [...x.childNodes].map(function f(n) { return n.nodeName === 'RT' ? '' : n.childNodes.length ? [...n.childNodes].map(f).join('') : n.textContent; }).join('') })));
    ok('T58 显示 3 句；目标词加粗（思います / 思う / 思いました）', v.length === 3 && v.every(x => /^思/.test(x.b)) && v.some(x => x.b === '思います'), JSON.stringify(v));
    ok('T58 有汉字的词注假名（私 → わたし、思 → おも），去掉注音后文字和原句一样', v.some(x => x.rt.includes('わたし')) && v.every(x => x.rt.includes('おも')) && v.every(x => ['私はそう思います。', '明日は雨だと思う。', 'それはいいと思いました。', '母も同じことを思った。', '友達もそう思っています。'].includes(x.txt)), JSON.stringify(v.map(x => [x.txt, x.rt])));
    await p.screenshot({ path: '/tmp/wordgo-ja-card.png' });
    const rec = (await idbAll(p)).find(x => x.id === 'wgs_ja_思う|おもう');
    ok('T58 存储：wgs_ja_<词键>，句子字段 t 和分词结果 k，没有 en', !!rec && rec.data.s.length >= 3 && rec.data.s.every(x => typeof x.t === 'string' && Array.isArray(x.k) && x.k.length > 2 && !('en' in x)), JSON.stringify(rec?.data.s?.[0]).slice(0, 200));
    // 长按句中的「私」：弹出「私」的小卡片
    const box = await p.evaluate(() => { const t = [...document.querySelectorAll('.study-card .all-sents .s .tk')].find(x => x.dataset.b === '私'); if (!t) return null; const b = t.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2, t.dataset.k]; });
    if (box) { await p.mouse.move(box[0], box[1]); await p.mouse.down(); await p.waitForTimeout(600); await p.mouse.up(); await p.waitForTimeout(300); }
    const sh = await p.evaluate(() => ({ w: document.querySelector('.wsheet .w')?.textContent || '', none: !!document.querySelector('.wsheet .sheet-none') }));
    ok('T58 长按「私」弹出「私」的小卡片', !!box && /私/.test(sh.w) && !sh.none && /^私\|/.test(box[2]), JSON.stringify({ box, sh }));
    // 回答成英语句子（或夹很多英文）的不算合格
    st.sentFn = u => ({ items: [...u.matchAll(/\[id: (.+?)\]/g)].map(m => ({ word: m[1], s: ['I want to 書く it now.', 'We can 書く this today.', 'They will 書く that again.', 'She did not 書く it.'].map(t => ({ t, m: '写', p: 'v' })) })) });
    await p.goto(BASE + '#/word/' + encodeURIComponent('書く|かく')); await p.waitForSelector('.study-card'); await p.waitForTimeout(2500);
    ok('T58 英语句子不算合格日语例句', !(await p.$('.study-card .all-sents .s')) && !((await idbAll(p)).find(x => x.id === 'wgs_ja_書く|かく')?.data.s || []).length);
    ok('T58 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T58b 日语词典下载失败：提示「日语词典加载失败」和「重试」；恢复后点重试能生成；下载期间提示正在下载
  { const { c, p, st } = await ctx({ items: base([item('wgt', 'wgt_ja', wgt(3000)), item('wgconf', 'wgconf_ja', { maxExtra: 3 })], 1) });
    st.sentFn = u => ({ items: [...u.matchAll(/\[id: (.+?)\]/g)].map(m => ({ word: m[1], s: ['私はそう思います。', '明日は雨だと思う。', 'それはいいと思いました。', '母も同じことを思った。'].map(t => ({ t, m: '想', p: 'v' })) })) });
    let block = true, slow = null; await c.route(/\/vendor\/kuromoji\//, async r => { if (block) return r.abort(); if (slow) await slow; return r.fallback(); });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    await p.goto(BASE + '#/word/' + encodeURIComponent('思う|おもう')); await p.waitForSelector('.study-card .retry-gen', { timeout: 20000 }).catch(() => {});
    const why = await p.textContent('.study-card .all-sents').catch(() => '');
    ok('T58b 日语词典下载失败：显示「日语词典加载失败」和「重试」，没有发例句请求', /日语词典加载失败/.test(why) && !!(await p.$('.study-card .retry-gen')) && st.calls === 0, why);
    block = false; let go; slow = new Promise(r => (go = r));
    await p.click('.study-card .retry-gen'); await p.waitForTimeout(400);
    const wait = await p.textContent('.study-card .all-sents').catch(() => '');
    go(); await p.waitForSelector('.study-card .all-sents .s', { timeout: 60000 }).catch(() => {});
    ok('T58b 下载期间提示正在下载日语词典；恢复后点「重试」生成出例句', /正在下载日语词典/.test(wait) && (await p.$$('.study-card .all-sents .s')).length === 3, wait);
    ok('T58b 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T59 韩语例句（#63）：提示要求列出原形 w；存 t 和 b；按原形核对（原形在句中找不到、漏报的句子不要）；目标词所在的整个词加粗；长按句中的词查到它的原形
  { const { c, p, st } = await ctx({ items: base([item('wgt', 'wgt_ko', wgt(3000)), item('wgconf', 'wgconf_ko', { maxExtra: 3 })], 1) });
    st.sentFn = u => ({ items: [...u.matchAll(/\[id: (.+?)\]/g)].map(m => ({ word: m[1], s: [
      { t: '저는 매일 학교에 가요.', m: '去', p: 'v', w: ['저', '매일', '학교', '가다'] },
      { t: '주말에 친구와 바다에 갔어요.', m: '去', p: 'v', w: ['주말', '친구', '바다', '가다'] },
      { t: '버스를 타고 회사에 갑니다.', m: '去', p: 'v', w: ['버스', '타다', '회사', '가다'] },
      { t: '내일 병원에 같이 갈까요?', m: '去', p: 'v', w: ['내일', '가다'] }, // 漏报：不要
      { t: '어제 공원에 갔어요.', m: '去', p: 'v', w: ['어제', '공원', '가다', '우유'] }, // 多报：不要
    ] })) });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ko'));
    await p.goto(BASE + '#/word/' + encodeURIComponent('가다#0')); await p.waitForSelector('.study-card .all-sents .s', { timeout: 20000 });
    const u = st.bodies[0]?.messages[1].content || '';
    ok('T59 请求：韩语提示，要求列出原形 w', /Korean vocabulary app/.test(st.bodies[0]?.messages[0].content || '') && /"w"/.test(u) && u.includes('[id: 가다#0]'), u.slice(0, 160));
    const v = await p.$$eval('.study-card .all-sents .s .s-txt', a => a.map(x => ({ t: x.textContent, b: x.querySelector('b')?.textContent || '' })));
    ok('T59 只收核对通过的 3 句；目标词所在的整个词加粗（가요、갔어요、갑니다）', v.length === 3 && JSON.stringify(v.map(x => x.b).sort()) === JSON.stringify(['가요', '갑니다', '갔어요'].sort()), JSON.stringify(v));
    const rec = (await idbAll(p)).find(x => x.id === 'wgs_ko_가다#0');
    ok('T59 存储：句子字段 t 和原形 b，没有 en；没核对通过的两句没存', !!rec && rec.data.s.length === 3 && rec.data.s.every(x => typeof x.t === 'string' && Array.isArray(x.b) && !('en' in x)) && !rec.data.s.some(x => /갈까요|공원/.test(x.t)), JSON.stringify(rec?.data.s));
    const box = await p.evaluate(() => { const t = [...document.querySelectorAll('.study-card .all-sents .tk')].find(x => x.textContent === '학교에'); if (!t) return null; const b = t.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2, t.dataset.k]; });
    if (box) { await p.mouse.move(box[0], box[1]); await p.mouse.down(); await p.waitForTimeout(600); await p.mouse.up(); await p.waitForTimeout(300); }
    const sh = await p.evaluate(() => document.querySelector('.wsheet .w')?.textContent || '');
    ok('T59 长按「학교에」弹出「학교」的小卡片', !!box && /^학교#/.test(box[2]) && /학교/.test(sh), JSON.stringify({ box, sh }));
    ok('T59 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T44b 流式中途的错误事件、没有结束标记就断开（R55-1）：和断网一样自动再请求一次补缺的，不提示「格式错误」
  for (const how of ['error', 'cut']) { const { c, p } = await ctx({ items: base([], 1), settings: { showZh: false } });
    await p.addInitScript(() => {
      const of = window.fetch; window.__sx = [];
      window.fetch = (u, o) => {
        const body = typeof o?.body === 'string' ? o.body : '';
        if (!/\/functions\/v1\/ai-proxy\/p\//.test(String(u)) || !/"stream":true/.test(body) || !/example sentences/.test(body)) return of(u, o);
        let ctl; const enc = new TextEncoder();
        const rs = new ReadableStream({ start(c) { ctl = c; } });
        const r = { body: JSON.parse(body).messages[1].content, push: t => ctl.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: t } }] }) + '\n\n')), raw: t => ctl.enqueue(enc.encode(t)), end: () => { ctl.enqueue(enc.encode('data: [DONE]\n\n')); ctl.close(); }, close: () => ctl.close() };
        window.__sx.push(r);
        return Promise.resolve(new Response(rs, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      };
    });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    const w = (await p.textContent('.study-card .w')).trim();
    const re = '^\\d+\\. ' + w + '(?: — | \\(|$)';
    const reqFor = async () => { await p.waitForFunction(([re]) => window.__sx.some(r => new RegExp(re, 'm').test(r.body) && !r.used), [re], { timeout: 15000 }); return p.evaluate(([re]) => window.__sx.findIndex(r => new RegExp(re, 'm').test(r.body) && !r.used), [re]); };
    const s1 = `I want to ${w} it now.`, s2 = `We can ${w} this today.`, s3 = `They will ${w} that again.`, s4 = `You should ${w} more often.`;
    let i = await reqFor();
    await p.evaluate(([i, t]) => { window.__sx[i].used = true; window.__sx[i].push(t); }, [i, `{"items":[{"word":"${w}","s":[{"en":"${s1}","m":"义1","p":"v"},`]);
    await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .s').length === 1, null, { timeout: 5000 }).catch(() => {});
    if (how === 'error') await p.evaluate(i => { window.__sx[i].raw('event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'); window.__sx[i].close(); }, i);
    else await p.evaluate(i => window.__sx[i].close(), i);
    const j = await reqFor().catch(() => -1);
    ok(`T44b（${how === 'error' ? '错误事件' : '没有结束标记就断开'}）：自动再请求一次`, j > i, String(j));
    if (j > 0) { await p.evaluate(([j, t]) => { window.__sx[j].used = true; window.__sx[j].push(t); window.__sx[j].end(); }, [j, `{"items":[{"word":"${w}","s":[{"en":"${s2}","m":"义2","p":"v"},{"en":"${s3}","m":"义3","p":"v"},{"en":"${s4}","m":"义4","p":"v"}]}]}`]);
      await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .s').length === 3, null, { timeout: 8000 }).catch(() => {}); }
    const txt = await p.textContent('.study-card .all-sents');
    ok(`T44b（${how}）：补齐 3 句，第一句不变，没有「格式错误」`, (await p.$$('.study-card .all-sents .s')).length === 3 && txt.includes(s1) && !/格式错误/.test(txt), txt.slice(0, 200));
    ok(`T44b（${how}）：没有脚本错误`, !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T15 测试做到一半刷新：从头开始（T-30 不保留进度）；背单词做到一半刷新：能接着做
  { const { c, p } = await ctx({ items: [] });
    await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card .opt', { timeout: 20000 }); // 没做过基础测试时进阶先出提示页（2026-12-17），这里用基础测试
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

  // T16 掌握水平下降后，缓存的例句重新校验；AI 关闭时不发请求
  { const sents = { s: [{ en: 'I saw a magnificent apple today.', zh: 'x', v: 2 }, { en: 'The magnificent apple was red.', zh: 'x', v: 2 }, { en: 'This magnificent apple is mine.', zh: 'x', v: 2 }], at: 1 };
    const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:zk', daily: 1, qtypes: { choice: false, rate: true }, maxExtra: 0 }), item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_apple', sents)];
    const { c, p, st } = await ctx({ items, settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/review'); await p.waitForSelector('.sent-card');
    const hi = await p.textContent('.sent-card');
    await p.evaluate(w => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const t = r.result.transaction('items', 'readwrite'); t.objectStore('items').put({ id: 'wgt_en', kind: 'wgt', data: w, updated_at: Date.now() + 5, deleted: false, dirty: true }); t.oncomplete = res; }; }), wgt(3000));
    await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('wg_sess_')) localStorage.removeItem(k); });
    await p.goto(BASE); await p.reload(); await p.goto(BASE + '#/review'); await p.waitForSelector('.sent-card');
    const lo = await p.textContent('.sent-card');
    ok('T16 词汇量高时：含 magnificent 的句子合格、显示', /magnificent/.test(hi));
    ok('T16 词汇量变低后：这些句子不再显示', !/magnificent/.test(lo), lo.replace(/\s+/g, ' ').slice(0, 80));
    ok('T16 AI 关闭时 0 次请求（例句、译文、解析都不请求）', st.calls === 0 && st.trCalls === 0 && st.noteCalls === 0);
    await c.close(); }

  // T17 标为掌握后撤销
  { const { c, p } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn'); await answer(p, 3);
    const w = (await p.textContent('.word-card .w')).trim();
    await p.click('#too-easy');
    await p.goto(BASE + '#/book/tag%3Acet4'); await p.waitForSelector('.chips');
    await p.click('[data-f="mastered"]'); await p.waitForSelector(`[data-w="${w}"]`);
    await p.click(`[data-w="${w}"]`); await p.click('.menu button[data-i="0"]');
    await p.waitForTimeout(300);
    const prog = (await idbAll(p)).find(x => x.id === 'wgw_en_' + w).data;
    ok('T17 撤销后恢复原来的复习安排（iv=1、不再是已掌握）', !prog.known && prog.iv === 1, JSON.stringify(prog));
    await p.reload(); await p.waitForSelector('.chips'); await p.click('[data-f="learning"]');
    ok('T17 刷新后仍是「学习中」', !!(await p.$(`[data-w="${w}"]`)));
    await c.close(); }

  // T18 AI 一直 429 / 返回坏 JSON：自动重试一次后给出明确的错误，可以继续学
  { const { c, p, st } = await ctx({ items: base([], 1), mode: '429' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    const w = await p.textContent('.study-card .w');
    ok('T18 例句还没好：卡片其他内容先显示，例句处显示「生成中」', await p.isVisible('.study-card .ws-mean') && /生成中/.test(await p.textContent('.all-sents')), await p.textContent('.all-sents'));
    await p.waitForSelector('.all-sents .retry-gen', { timeout: 60000 });
    const t = await p.textContent('.all-sents');
    ok('T18 429：同一个词自动重试一次（共 2 次请求）后停止', callsFor(st, w) === 2, `calls(${w})=${callsFor(st, w)} all=${st.calls}`);
    ok('T18 429：提示原因并提供「重试」，不带服务商英文原文（R25-8），仍可继续', /例句生成失败/.test(t) && /429/.test(t) && /请求过于频繁或额度不足/.test(t) && !/rate limited/.test(t) && !!(await p.$('#st-next')), t.replace(/\s+/g, ' ').slice(0, 100));
    st.mode = 'normal'; await p.click('.all-sents .retry-gen'); await p.waitForSelector('.all-sents .s', { timeout: 20000 });
    ok('T18 点「重试」后生成成功，例句自动填入', (await p.$$('.all-sents .s')).length === 3);
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), mode: 'badjson' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    const w = await p.textContent('.study-card .w');
    await p.waitForSelector('.all-sents .retry-gen', { timeout: 30000 });
    ok('T18 坏 JSON：1 次后停止并提示', callsFor(st, w) === 1 && /AI 返回格式错误/.test(await p.textContent('.all-sents')), `calls=${callsFor(st, w)}`);
    await c.close(); }
  // 刷题段：例句没好时先出单词和题目；例句好了且还没作答就换成例句
  { const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:zk', round: 0, qtypes: { choice: false, rate: true }, maxExtra: 0 }), item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 })];
    const { c, p, st } = await ctx({ items });
    let release; st.hold = new Promise(r => release = r);
    await p.goto(BASE + '#/review'); await p.waitForSelector('#qbox button[data-g]');
    const t0 = await p.textContent('.sent-card');
    ok('T18 刷题段例句未就绪：先显示单词和题目，例句处显示「例句生成中」', /apple/.test(t0) && /例句生成中/.test(t0), t0.replace(/\s+/g, ' '));
    release(); await p.waitForFunction(() => /apple/.test(document.querySelector('.sent-en')?.textContent || '') && document.querySelector('.sent-en').textContent.length > 12, null, { timeout: 20000 }).catch(() => {});
    ok('T18 生成完成后例句自动填入', (await p.textContent('.sent-en')).split(' ').length >= 4 && !!(await p.$('#qbox button[data-g]')), await p.textContent('.sent-en'));
    await c.close(); }
  // 离开学习页：后台生成继续，结果照常保存
  { const { c, p, st } = await ctx({ items: base([], 1) });
    let release; st.hold = new Promise(r => release = r);
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.gen-wait');
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#ai-on'); release(); await p.waitForTimeout(1500);
    ok('T18 离开学习页：进行中的生成不取消，结果保存', (await idbAll(p)).filter(x => x.kind === 'wgs').length > 0);
    await c.close(); }

  // T20 AI 关闭：不发请求；云端上限：到了就停
  { const { c, p, st } = await ctx({ items: base([], 3), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w'); await p.waitForTimeout(500);
    ok('T20 AI 关闭：0 次请求，例句处说明 AI 未启用', st.calls === 0 && /AI 未启用/.test(await p.textContent('.all-sents')));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), noKey: true });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    await p.waitForFunction(() => /未设置 API 密钥/.test(document.querySelector('.all-sents')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
    ok('T20 账号里没有密钥：不发请求，提示未设置 API 密钥', st.calls === 0 && /未设置 API 密钥/.test(await p.textContent('.all-sents')), await p.textContent('.all-sents'));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s'); await p.waitForTimeout(500);
    const up = st.sb.ai.upstream[0];
    ok('T20 例句请求经云端代理：浏览器不直连服务商，服务商收到服务器端密钥', st.calls > 0 && !st.direct && up?.headers.authorization === 'Bearer sk-test-server-key', `calls=${st.calls} direct=${st.direct || 0}`);
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), mode: 'hard' });
    st.sb.ai.prefs[UID] = { daily_requests: 2 };
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    await p.waitForFunction(() => /上限/.test(document.querySelector('.all-sents')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(1500);
    ok('T12 云端每日上限 2 次：到上限后不再请求、不重试，并显示云端的提示', st.calls === 2 && /已达到每日请求上限（2 次）/.test(await p.textContent('.all-sents')), `calls=${st.calls} ${await p.textContent('.all-sents')}`);
    await p.goto(BASE + '#/settings/account'); await p.waitForSelector('#ai-save');
    const t = await p.textContent('#view');
    ok('T12 AI 服务页不再有本机的例句请求上限、预加载数、今日例句请求', !/例句每日请求上限|例句预加载数|今日例句请求/.test(t) && !(await p.$('#cap')) && !(await p.$('#prefetch')));
    await p.screenshot({ path: '/tmp/wordgo-u-settings.png', fullPage: true });
    await c.close(); }

  // T03 例句请求还没返回时，另一个页面清空了本机数据（退出/换账号）：结果不写入
  { const { c, p, st } = await ctx({ items: base([], 1) });
    let release; st.hold = new Promise(r => release = r);
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.gen-wait');
    const p2 = await c.newPage(); await p2.goto(BASE + 'tests/blank.html');
    await p2.evaluate(async () => { const G = await import('../../shared/db-guard.js'); const r = indexedDB.open('study-cards'); const db = await new Promise(res => r.onsuccess = () => res(r.result)); await G.wipeLocal(db); });
    release(); await p.waitForTimeout(1500);
    const all = await idbAll(p);
    ok('T03 别的页面清库后，迟到的例句结果不写入', all.filter(x => x.kind === 'wgs').length === 0, `items=${all.length}`);
    await c.close(); }

  // T02 本机数据属于已退出的账号：不显示，要求登录
  { const { c, p } = await ctx({ items: base([], 1), meta: { owner: 'user-x' }, anon: true });
    await p.goto(BASE); await p.waitForSelector('.hero');
    const t = await p.textContent('#view');
    ok('T02 没登录时不显示别的账号的数据，提示先登录', /请先登录/.test(t) && !/词汇量/.test(t));
    await p.goto(BASE + '#/books'); await p.waitForSelector('.hero');
    ok('T02 其他页面同样锁住', /请先登录/.test(await p.textContent('#view')));
    await c.close(); }

  // T21 词库下载后离线可用
  { const { c, p } = await ctx({ items: base([], 1), sw: true });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(() => {});
    await p.reload(); await p.waitForSelector('#go-learn'); await p.waitForTimeout(1000);
    await c.setOffline(true);
    await p.reload(); await p.waitForSelector('#go-learn', { timeout: 15000 }).catch(() => {});
    ok('T21 下载过一次后离线打开仍能用', !!(await p.$('#go-learn')));
    await c.close(); }

  // T80 词库更新（1.06 换日语词库）：已缓存的旧日语词库文件在新版激活时删掉（下次用到再下载），英语词库缓存保留不重下；只做一次
  { const { c, p } = await ctx({ items: base([], 1), sw: true });
    await p.goto(BASE + 'tests/blank.html');
    await p.evaluate(async () => { const d = await caches.open('wordgo-data-v1'); await d.put('/wordgo/data/ja.json', new Response('{"stale":1}')); await d.put('/wordgo/data/ja-kanji.json', new Response('{"stale":1}')); await d.put('/wordgo/data/ko.json', new Response('{"keep":1}')); await d.put('/wordgo/data/en-test.json', new Response('{"keep":1}')); });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(() => {});
    await p.waitForTimeout(800);
    const r = await p.evaluate(async () => { const d = await caches.open('wordgo-data-v1'); const ks = (await d.keys()).map(x => new URL(x.url).pathname); const rev = await (await d.match('/wordgo/data/.rev'))?.json(); return { ks, rev }; });
    ok('T80 新版激活：旧日语词库缓存删掉，韩语、英语词库缓存保留，记下日语词库版本', !r.ks.some(k => /data\/ja(-kanji)?\.json$/.test(k)) && r.ks.some(k => /data\/ko\.json$/.test(k)) && r.ks.some(k => /data\/en-test\.json$/.test(k)) && r.rev?.ja === '2', JSON.stringify(r));
    // 同一版本再激活（例如重新打开）不会再删：放一份日语词库进去，仍然在
    await p.evaluate(async () => { const d = await caches.open('wordgo-data-v1'); await d.put('/wordgo/data/ja.json', new Response('{"new":1}')); });
    await p.reload(); await p.waitForSelector('#go-learn'); await p.waitForTimeout(500);
    const kept = await p.evaluate(async () => !!(await (await caches.open('wordgo-data-v1')).match('/wordgo/data/ja.json')));
    ok('T80 版本记过之后不再删日语词库', kept);
    await c.close(); }

  // T24 设置首页只有分类入口；不显示版本号、不放其他 App 的链接
  { const { c, p } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/settings'); await p.waitForSelector('.ui-setlist');
    const entries = await p.$$eval('.ui-setlist a', a => a.map(x => x.textContent.replace('›', '').trim()));
    ok('T24 设置首页分类入口：学习 → 显示 → 声音 → 账号与同步 → 关于（#46 共用顺序；#67 加「关于」；#30 AI 服务并入账号与同步）', JSON.stringify(entries) === JSON.stringify(['学习', '显示', '声音', '账号与同步', '关于']), JSON.stringify(entries));
    ok('T24 设置首页没有输入控件', (await p.$$('#view input, #view select')).length === 0);
    let bad = [];
    for (const h of ['#/settings', '#/settings/study', '#/settings/display', '#/settings/sound', '#/settings/ai', '#/settings/account', '#/settings/about', '', '#/books', '#/lex', '#/plan']) {
      await p.goto(BASE + h); await p.waitForTimeout(600);
      const t = await p.evaluate(() => document.body.innerText);
      if (/1\.0\d[a-z]?|版本|刷题|书读|当前生效|测试一下/.test(t)) bad.push(h);
      if (await p.$('a[href^="../"]')) bad.push(h + ' link');
    }
    ok('T24 各页面不显示版本号、其他 App 名称或跳转链接', bad.length === 0, bad.join(','));
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#maxextra');
    ok('T24 「学习」设置页不再放学习计划', !/学习计划|每轮|每日新词上限/.test(await p.textContent('#view')));
    await p.goto(BASE + '#/settings'); await p.waitForSelector('.ui-setlist'); await p.screenshot({ path: '/tmp/wordgo-u-settings.png' });
    await p.goto(BASE + '#/settings/ai'); await p.waitForSelector('#ai-save'); await p.screenshot({ path: '/tmp/wordgo-u-settings-ai.png', fullPage: true });
    // T90 AI 服务并入「账号与同步」（#30）：账号页有共用的「AI 服务」一节；旧网址跳到账号页；「启用 AI 例句」在学习设置里
    { const acc = await p.evaluate(() => ({ hash: location.hash, title: [...document.querySelectorAll('.acc-ai .acc-title')].map(x => x.textContent), email: /a@test/.test(document.querySelector('#view').textContent) }));
      ok('T90 旧网址 #/settings/ai 跳到「账号与同步」，账号页下面有「AI 服务」一节', acc.hash === '#/settings/account' && acc.title.join() === 'AI 服务' && acc.email, JSON.stringify(acc)); }
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#ai-on');
    const on0 = await p.isChecked('#ai-on'); await p.click('label:has(#ai-on)'); await p.waitForTimeout(200);
    const k1 = await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings')).keyMode);
    await p.click('label:has(#ai-on)'); await p.waitForTimeout(200);
    const k2 = await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings')).keyMode);
    ok('T90 学习设置里「启用 AI 例句」开关：关掉存 off，再打开恢复', on0 && k1 === 'off' && k2 !== 'off', JSON.stringify({ on0, k1, k2 }));
    ok('T90 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T25 音效：答对、答错、下一题、本轮完成；音量 0 时不发声
  { const { c, p } = await ctx({ items: base([], 2) });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.waitForTimeout(200);
    let k = await p.evaluate(() => window.__sfx || []);
    ok('T25 自评「认识」播放正确音效', k.includes('correct'), JSON.stringify(k));
    await p.click('#next'); await answer(p, 1); await p.waitForTimeout(200);
    k = await p.evaluate(() => window.__sfx || []);
    ok('T25 「下一个」不出声（#128），「不认识」播放错误音效', !k.includes('navigate') && k.includes('wrong'), JSON.stringify(k));
    await p.click('#next'); await answer(p, 3); await p.click('#next'); await p.waitForSelector('#more'); await p.waitForTimeout(500);
    k = await p.evaluate(() => window.__sfx || []);
    ok('T25 本轮完成播放完成音效', k.includes('done'), JSON.stringify(k));
    await c.close(); }
  { const { c, p } = await ctx({ items: base([], 1), settings: { soundVolume: 0 } });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.waitForTimeout(300);
    ok('T25 音效音量为 0 时不播放', (await p.evaluate(() => (window.__sfx || []).length)) === 0);
    await p.click('#menu-btn'); await p.waitForSelector('#o-vol');
    await p.fill('#o-vol', '50'); await p.dispatchEvent('#o-vol', 'input');
    ok('T25 右上角菜单里调音效音量，立即保存', (await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings')).soundVolume)) === 50);
    await c.close(); }
  // T155c 随身听真人音（他 12-19 21:30 定：Chirp 3 HD 美音 Aoede、英音 Puck；口音默认跟词频，英国→英音，美国/平均→美音；没有音频的句子改用手机语音）
  { const now = Date.now(); const MP3 = require('fs').readFileSync(__dirname + '/fixtures/tts-beep.mp3'); const sha = t => require('crypto').createHash('sha1').update(t.normalize('NFC').trim()).digest('hex');
    const its = base([item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: now - 86400000, due: now - 1000 }), item('wgs', 'wgs_en_apple', { s: [{ en: 'I ate an apple after lunch.', zh: '我午饭后吃了一个苹果。', m: '苹果', v: 2 }], at: 1 })]);
    for (const freq of ['avg', 'uk']) {
      const { c, p } = await ctx({ items: its.map(x => x.id === 'wgconf' ? { ...x, data: { ...x.data, freq } } : x), settings: { keyMode: 'off' }, mobile: 390, roundList: true });
      await c.addInitScript(() => { new MutationObserver(() => { const m = document.querySelector('.it-mask'); if (m) { m.remove(); document.body.classList.remove('gd-on'); } }).observe(document, { childList: true, subtree: true });
        window.__say = []; const sp = speechSynthesis.speak.bind(speechSynthesis); speechSynthesis.speak = u => { window.__say.push(u.text); setTimeout(() => u.onend?.(), 50); }; });
      const got = []; await c.route(/\/storage\/v1\/object\/public\/tts\//, r => { const u = r.request().url(); got.push(u); return u.includes(sha('I ate an apple after lunch.')) && (freq === 'uk' || u.includes('Aoede')) ? r.fulfill({ status: 200, contentType: 'audio/mpeg', headers: { 'access-control-allow-origin': '*' }, body: MP3 }) : r.fulfill({ status: 404, body: '' }); });
      await p.goto(BASE); await p.waitForSelector('#bk-learn, .est-card', { timeout: 30000 }); await p.waitForTimeout(1200);
      await p.click('#menu-btn'); await p.waitForSelector('.wk-sheet'); await p.waitForTimeout(500);
      await p.click('#wk-play'); await p.waitForFunction(() => !document.querySelector('#wk-play').classList.contains('on'), null, { timeout: 8000 }).catch(() => {}); await p.waitForTimeout(200);
      const v = freq === 'uk' ? 'en-GB-Chirp3-HD-Puck' : 'en-US-Chirp3-HD-Aoede', h = sha('I ate an apple after lunch.');
      const say = await p.evaluate(() => window.__say);
      ok(`T155c 词频${freq}：例句按地址规则取 ${v}，单词没音频改用手机语音`, got.some(u => u.endsWith(`/tts/${v}/${h.slice(0, 2)}/${h}.mp3`)) && say.includes('apple') && !say.includes('I ate an apple after lunch.'), JSON.stringify({ got, say }));
      if (freq === 'avg') {
        await p.click('#wk-ot'); await p.waitForTimeout(400); got.length = 0;
        await p.click('.wk-seg[data-o="acc"] button[data-v="uk"]'); await p.click('#wk-play'); await p.waitForFunction(() => !document.querySelector('#wk-play').classList.contains('on'), null, { timeout: 8000 }).catch(() => {}); await p.waitForTimeout(200);
        const say2 = await p.evaluate(() => window.__say);
        ok('T155c 播放设置改「英音」：改取 en-GB-Chirp3-HD-Puck；没生成的句子（404）退回手机语音', got.some(u => u.includes('/tts/en-GB-Chirp3-HD-Puck/')) && !got.some(u => u.includes('Aoede')) && say2.includes('I ate an apple after lunch.'), JSON.stringify({ got, say2 }));
        const rows = await p.evaluate(() => [...document.querySelectorAll('.wk-row > span:first-child')].map(x => x.textContent));
        ok('T155c 英语播放设置最下面有「口音」一行（他 22:14 定）：跟词频 / 美音 / 英音', rows[rows.length - 1] === '口音' && await p.evaluate(() => [...document.querySelectorAll('.wk-seg[data-o="acc"] button')].map(b => b.textContent).join('/')) === '跟词频/美音/英音', JSON.stringify(rows));
      }
      await c.close();
    }
  }
  // T155 主页随身听（#155，创始人 2026-12-19）：主页右上角耳机、底部弹层、到期复习在前学习中在后、播放设置、关弹层不停、空状态、其他页面仍是 ☰
  { const now = Date.now(); const OUT = '/tmp/shots/';
    const its = (on) => base(on ? [item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: now - 86400000, due: now - 1000 }), item('wgw', 'wgw_en_water', { n: 1, iv: 1, ef: 2.5, lap: 0, first: now - 86400000, due: now - 500 }),
      item('wgs', 'wgs_en_apple', { s: [{ en: 'I ate an apple after lunch.', zh: '我午饭后吃了一个苹果。', m: '苹果', v: 2 }], at: 1 }), item('wgs', 'wgs_en_house', { s: [{ en: 'Their house is near the river.', m: '房子', v: 2 }], at: 1 }),
      item('deck', 'vocabulary-book', { name: '单词本' }), item('card', 'vocab_house', { type: 'flash', q: 'house', a: 'x', deckId: 'vocabulary-book', order: 1 }), item('card', 'vocab_river', { type: 'flash', q: 'river', a: 'x', deckId: 'vocabulary-book', order: 2 })] : [], 1);
    for (const [theme, on, w] of [['light', 1, 390], ['dark', 1, 390], ['light', 0, 390], ['light', 1, 360]]) {
      const { c, p } = await ctx({ items: its(on), settings: { keyMode: 'off', theme }, mobile: w, roundList: true });
      await c.addInitScript(() => { new MutationObserver(() => { const m = document.querySelector('.it-mask'); if (m) { m.remove(); document.body.classList.remove('gd-on'); } }).observe(document, { childList: true, subtree: true }); });
      const tag = `${theme}-${on ? 'words' : 'empty'}-${w}`;
      await p.goto(BASE); await p.waitForSelector('#bk-learn, .est-card', { timeout: 30000 }); await p.waitForTimeout(1200);
      const b0 = await p.evaluate(() => { const b = document.querySelector('#menu-btn'); return { wk: b.classList.contains('wk-btn'), hp: !!b.querySelector('.wk-hp'), pos: getComputedStyle(b).position, al: b.getAttribute('aria-label') }; });
      await p.click('#menu-btn'); await p.waitForSelector('.wk-sheet'); await p.waitForTimeout(600);
      const s1 = await p.evaluate(() => ({ hd: document.querySelector('.wk-hd').textContent.replace(/\s+/g, ' '), tag: document.querySelector('#wk-tag')?.textContent, w: document.querySelector('#wk-w')?.textContent, ph: document.querySelector('#wk-ph')?.textContent, en: document.querySelector('#wk-en')?.innerHTML, zh: document.querySelector('#wk-zh')?.textContent, pos: document.querySelector('#wk-pos')?.textContent, none: document.querySelector('.wk-none')?.textContent, dis: document.querySelector('#wk-play').disabled, sw: document.documentElement.scrollWidth, sfx: (window.__sfx || []).join(), ob: document.querySelector('#wk-ob')?.hidden, ex: document.querySelector('#wk-ot')?.getAttribute('aria-expanded') }));
      ok(`T155 ${tag} 播放设置默认收起（第二版）`, s1.ob === true && s1.ex === 'false', JSON.stringify(s1));
      ok(`T155 ${tag} 主页右上角是耳机按钮（钉在主页顶部）`, b0.wk && b0.hp && b0.pos === 'absolute' && b0.al === '随身听', JSON.stringify(b0));
      ok(`T155 ${tag} 打开随身听：标题、个数、开弹层音；${on ? '第一个是到期复习的词，单词、音标·释义、例句加粗、译文、1 / 4' : '没有词时写「暂无可播放的词」、播放键置灰'}；不横向溢出`, s1.hd.includes('随身听') && s1.hd.includes(on ? '4 个词' : '0 个词') && s1.sfx === 'wkOpen' && s1.sw <= w && (on ? s1.tag === '复习' && s1.w === 'apple' && /苹果/.test(s1.ph) && s1.en.includes('<b>apple</b>') && s1.zh && s1.pos === '1 / 4' && !s1.dis : s1.none === '暂无可播放的词' && s1.dis), JSON.stringify(s1));
      await p.screenshot({ path: OUT + `弹层-${tag}.png` });
      if (on && w === 390) {
        await p.click('#wk-play'); await p.waitForTimeout(400);
        const s2 = await p.evaluate(() => ({ say: document.querySelector('.wk-now .say')?.id, on: document.querySelector('#wk-play').classList.contains('on') }));
        await p.screenshot({ path: OUT + `播放中-${tag}.png` });
        await p.mouse.click(195, 40); await p.waitForTimeout(500);
        await p.waitForTimeout(300); const s3 = await p.evaluate(() => ({ sheet: !!document.querySelector('.wk-sheet'), eq: document.querySelector('#menu-btn').classList.contains('mp'), bw: Math.round(document.querySelector('#menu-btn').getBoundingClientRect().width), mb: document.querySelectorAll('#menu-btn.mp .wk-mb').length, sfx: (window.__sfx || []).join() }));
        await p.screenshot({ path: OUT + `关弹层播放中-${tag}.png`, clip: { x: 0, y: 0, width: 390, height: 120 } });
        const lpress = async () => { const bb = await p.evaluate(() => { const r = document.querySelector('#menu-btn').getBoundingClientRect(); return [r.left + 48, r.top + 20]; }); await p.mouse.move(bb[0], bb[1]); await p.mouse.down(); await p.waitForTimeout(650); await p.mouse.up(); };
        await lpress(); await p.waitForSelector('.wk-sheet'); await p.waitForTimeout(500);
        const s4 = await p.evaluate(() => ({ w: document.querySelector('#wk-w')?.textContent, on: document.querySelector('#wk-play').classList.contains('on') }));
        const sw = async dx => { const cdp = await p.context().newCDPSession(p); const r = await p.evaluate(() => { const b = document.querySelector('.wk-now').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r[0], y: r[1] }] });
          for (let k = 1; k <= 8; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: r[0] + dx * k / 8, y: r[1] + k }] }); await p.waitForTimeout(25); }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(450); return p.evaluate(() => document.querySelector('#wk-pos').textContent); };
        await p.click('#wk-play'); await p.waitForTimeout(200); const p0 = await p.evaluate(() => parseInt(document.querySelector('#wk-pos').textContent));
        const sa = await sw(-160), sb = await sw(160), sc = await sw(-20); await p.click('#wk-play'); await p.waitForTimeout(200);
        ok(`T155 ${tag} 卡片左滑下一个、右滑上一个，拖得不够弹回（第二版）`, parseInt(sa) === p0 % 4 + 1 && parseInt(sb) === p0 && parseInt(sc) === p0 && await p.evaluate(() => !document.querySelector('.wk-now').style.transform), JSON.stringify({ p0, sa, sb, sc }));
        await p.click('#wk-next'); await p.waitForTimeout(300); const s5 = await p.evaluate(() => document.querySelector('#wk-w').textContent + ' ' + document.querySelector('#wk-pos').textContent);
        await p.click('#wk-ot'); await p.waitForTimeout(400); await p.click('.wk-seg[data-o="end"] button[data-v="loop"]'); const so = await p.evaluate(() => [document.querySelector('#wk-ob').hidden, document.querySelector('#wk-ot').getAttribute('aria-expanded'), Math.round(document.querySelector('#wk-ob').getBoundingClientRect().height)]);
        ok(`T155 ${tag} 点「播放设置」展开四行`, so[0] === false && so[1] === 'true' && so[2] > 150, JSON.stringify(so));
        await p.click('.wk-seg[data-o="lang"] button[data-v="en"]'); await p.waitForTimeout(200); await p.waitForTimeout(300); const s6 = await p.evaluate(() => [getComputedStyle(document.querySelector('#wk-zh')).opacity, document.querySelector('#wk-zh').className, document.querySelector('.wk-seg[data-o="lang"] .on').dataset.v]);
        const q0 = await p.evaluate(() => parseInt(document.querySelector('#wk-pos').textContent)); await p.mouse.click(195, 40); await p.waitForTimeout(800);
        await p.click('#menu-btn .wk-mb[data-a="next"]'); await p.waitForTimeout(200); const q1 = [!!(await p.$('.wk-sheet')), await p.evaluate(() => document.querySelector('#menu-btn').classList.contains('mp'))];
        await p.click('#menu-btn .wk-mb[data-a="pause"]'); await p.waitForTimeout(500); const q2 = await p.evaluate(() => [document.querySelector('#menu-btn').classList.contains('on'), document.querySelector('#menu-btn').classList.contains('mp'), Math.round(document.querySelector('#menu-btn').getBoundingClientRect().width), !!document.querySelector('.wk-sheet')]);
        await p.click('#menu-btn'); await p.waitForSelector('.wk-sheet'); await p.waitForTimeout(300); const q4 = await p.evaluate(() => [parseInt(document.querySelector('#wk-pos').textContent), document.querySelector('#wk-play').classList.contains('on')]);
        ok(`T155 ${tag} 播放条：⏭ 换词不开弹层；⏸ 暂停并收回耳机`, !q1[0] && q1[1] && !q2[0] && !q2[1] && q2[2] === 40 && !q2[3] && q4[0] === q0 % 4 + 1 && !q4[1], JSON.stringify({ q0, q1, q2, q4 }));
        await p.mouse.click(195, 40); await p.waitForTimeout(500);
        await p.click('#menu-btn'); await p.waitForSelector('.wk-sheet'); await p.waitForTimeout(300); await p.click('#wk-play'); await p.waitForTimeout(200); await p.mouse.click(195, 40); await p.waitForTimeout(800);
        const bb = await p.evaluate(() => { const r = document.querySelector('#menu-btn').getBoundingClientRect(); return [r.left + 48, r.top + 20, r.width]; });
        await p.mouse.move(bb[0], bb[1]); await p.mouse.down(); await p.waitForTimeout(650); await p.mouse.up(); await p.waitForTimeout(500);
        const q3 = await p.evaluate(() => [!!document.querySelector('.wk-sheet'), document.querySelector('#wk-play')?.classList.contains('on')]);
        ok(`T155 ${tag} 长按播放条打开弹层，照旧在播`, q3[0] && q3[1], JSON.stringify(q3));
        await p.click('#wk-play'); await p.waitForTimeout(200); await p.mouse.click(195, 40); await p.waitForTimeout(500);
        await p.evaluate(() => window.scrollTo(0, 300)); await p.waitForTimeout(200); const s7 = await p.evaluate(() => [document.querySelector('#menu-btn').getBoundingClientRect().top, scrollY, document.documentElement.scrollHeight, innerHeight]);
        await p.evaluate(() => window.scrollTo(0, 0));
        await p.click('#tabs a[data-tab="settings"]'); await p.waitForTimeout(900);
        const s8 = await p.evaluate(() => ({ wk: document.querySelector('#menu-btn').classList.contains('wk-btn'), al: document.querySelector('#menu-btn').getAttribute('aria-label') }));
        await p.click('#menu-btn'); await p.waitForTimeout(500); const s9 = !!(await p.$('.opts-box #o-rate'));
        ok(`T155 ${tag} 播放：依次变蓝，播放键变暂停；关弹层不停、右上角展开成播放条（96px、3 个钮）、出关弹层音；再点打开仍在播`, s2.on && !!s2.say && !s3.sheet && s3.eq && s3.bw === 96 && s3.mb === 3 && s3.sfx === 'wkOpen,wkClose' && s4.on, JSON.stringify({ s2, s3, s4 }));
        ok(`T155 ${tag} 下一句换词；只英语时译文变淡（.45）`, /\d \/ 4$/.test(s5) && s6[0] === '0.45', JSON.stringify({ s5, s6 }));
        ok(`T155 ${tag} 其他页面右上角仍是 ☰，点开是原来的菜单`, !s8.wk && s8.al === '菜单' && s9, JSON.stringify({ s8, s9 }));
      }
      ok(`T155 ${tag} 没有脚本错误`, !p.errors.length, p.errors.join('|')); await c.close();
    } }
  // T26 没有标题栏；右上角「☰」菜单：音效音量、字号、自动朗读、语速、例句翻译、生词释义、卡片显示项；字体、主题、亮度在设置「显示」页
  { const { c, p } = await ctx({ items: base([], 2), settings: { autoSay: false, autoSayV: undefined } });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    const shell = await p.evaluate(() => { const r = document.querySelector('#menu-btn').getBoundingClientRect(); const v = document.querySelector('#view > *').getBoundingClientRect();
      return { bar: !!document.querySelector('#bar, #title, #sync-dot'), fixed: getComputedStyle(document.querySelector('#menu-btn')).position, right: innerWidth - r.right, top: r.top, viewTop: v.top, back: document.querySelector('#back').hidden, osb: getComputedStyle(document.documentElement).overscrollBehaviorY, osb2: getComputedStyle(document.body).overscrollBehaviorY }; });
    ok('T26 没有标题栏和同步状态点；主页右上角是随身听按钮（#155，钉在主页顶部跟着滚走），页面内容从顶部开始', !shell.bar && shell.fixed === 'absolute' && shell.right <= 28 && shell.top <= 24 && shell.viewTop < 24, JSON.stringify(shell));
    ok('T26 底部 tab 页不显示返回按钮', shell.back === true);
    ok('T38 禁用浏览器下拉刷新（html、body 都是 overscroll-behavior-y: contain）', shell.osb === 'contain' && shell.osb2 === 'contain', `${shell.osb}/${shell.osb2}`);
    await p.screenshot({ path: '/tmp/wordgo-u-home.png' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#st-next');
    const ls = await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings')));
    ok('T26 旧设置里关着的自动朗读：升级后默认开启', ls.autoSay === true && ls.autoSayV === 1, JSON.stringify({ a: ls.autoSay, v: ls.autoSayV }));
    ok('T26 二级页面左上角有返回图标，右上角仍是「☰」', await p.isVisible('#back') && await p.isVisible('#menu-btn'));
    await answer(p, 3);
    const fit = await p.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); return { sent: !document.querySelector('.sent-card'), next: r('#next').bottom <= innerHeight, word: r('.word-card').top < innerHeight, qbox: document.querySelector('#qbox').hidden }; });
    ok('T26 答题后不用滚动：只留单词卡片（题目句卡片去掉，#111），「下一个」在一屏内，题目收起', fit.sent && fit.next && fit.word && fit.qbox, JSON.stringify(fit));
    await p.waitForSelector('#reveal .s.cur .sent-zh:not(.zh-wait)', { timeout: 10000 }).catch(() => {});
    ok('T26 题目句译文显示在单词卡片第 1 句下方', await p.isVisible('#reveal .s.cur .sent-zh') && /译：/.test(await p.textContent('#reveal .s.cur .sent-zh')), await p.textContent('#reveal .s.cur .sent-zh').catch(() => ''));
    const acts = await p.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); return { inWord: !!document.querySelector('#reveal .word-card #too-easy') && !!document.querySelector('#reveal .word-card #to-vb'), underWord: r('#too-easy').top >= r('#reveal .wline').bottom - 1 && r('#too-easy').bottom <= r('#reveal .wgrp').top + 1, gap: r('#next').top - r('#to-vb').bottom, diff: getComputedStyle(document.querySelector('#too-easy')).color !== getComputedStyle(document.querySelector('#to-vb')).color }; });
    ok('T26 「标记为已掌握」在大单词正下方（#71），书签按钮在单词行（#70 v2），都远离「下一个」', acts.inWord && acts.underWord && acts.gap > 60, JSON.stringify(acts));
    await p.screenshot({ path: '/tmp/wordgo-u-learn-reveal.png' });
    await p.click('#menu-btn'); await p.waitForSelector('.opts-sheet');
    await p.screenshot({ path: '/tmp/wordgo-u-opts.png' });
    const menu = await p.evaluate(() => ({ text: document.querySelector('.opts-sheet .box').innerText.replace(/\s+/g, ' '), h: document.querySelector('.opts-sheet .box').getBoundingClientRect().height, rows: [...document.querySelectorAll('.opts-sheet label.chk')].map(l => l.innerText.trim()) }));
    ok('T26 菜单内容：音效音量、字号、自动朗读、语速、例句翻译、生词释义、四个卡片显示项（每项一行开关）', ['音效音量', '字号', '语速'].every(k => menu.text.includes(k)) && JSON.stringify(menu.rows) === JSON.stringify(['自动朗读', '例句翻译', '生词释义', '音标', '词性与释义', '词根与词源', '例句']) && !/记忆方法|字体|主题|亮度/.test(menu.text), JSON.stringify(menu));
    ok('T26 菜单不超过屏幕高度的 60%', menu.h < 860 * 0.6, `h=${menu.h}`);
    await p.uncheck('#o-zh');
    ok('T26 关闭例句翻译后译文隐藏', !(await p.isVisible('#reveal .s.cur .sent-zh')));
    const fs0 = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#reveal .s-txt')).fontSize));
    await p.click('#o-fs button[data-v="1.4"]');
    const fs1 = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#reveal .s-txt')).fontSize));
    ok('T26 字号「特大」生效', fs1 > fs0 * 1.3, `${fs0}→${fs1}`);
    await p.mouse.click(20, 500); await p.waitForTimeout(250); // 收起动画 160ms（#108）
    ok('T26 点菜单以外的地方关闭菜单', !(await p.$('.opts-sheet')));
    await p.goto(BASE + '#/settings/display'); await p.waitForSelector('#ui-d-dark');
    await p.click('#ui-d-dark button[data-v="dark"]');
    const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    ok('T26 设置「显示」页：深色模式以皇家蓝为底', bg === 'rgb(0, 26, 74)', bg);
    await p.fill('#ui-d-br', '60'); await p.dispatchEvent('#ui-d-br', 'input');
    const dim = await p.evaluate(() => ({ o: +getComputedStyle(document.getElementById('dim')).opacity, min: document.querySelector('#ui-d-br').min, z: +getComputedStyle(document.getElementById('dim')).zIndex, tabs: +getComputedStyle(document.getElementById('tabs')).zIndex }));
    ok('T26 设置「显示」页：亮度 60% 时页面变暗；下限 60%，遮罩不盖底栏（R25-12）', Math.abs(dim.o - 0.4) < 0.01 && dim.min === '60' && dim.z < dim.tabs, JSON.stringify(dim));
    const nb = await p.evaluate(() => { const d = document.createElement('div'); d.className = 'next-bar'; document.getElementById('view').appendChild(d); const z = +getComputedStyle(d).zIndex; d.remove(); return { bar: z, dim: +getComputedStyle(document.getElementById('dim')).zIndex, o: +getComputedStyle(document.getElementById('dim')).opacity }; });
    ok('R25-16 亮度 60% 时学习页底部按钮栏也被压暗', nb.bar < nb.dim && nb.o > 0.3, JSON.stringify(nb));
    await p.click('#ui-d-font button[data-v="serif"]');
    await p.screenshot({ path: '/tmp/wordgo-u-display.png' });
    await p.reload(); await p.waitForSelector('#ui-d-dark');
    const kept = await p.evaluate(() => ({ th: document.documentElement.dataset.theme, zh: document.documentElement.classList.contains('no-zh'), serif: document.documentElement.classList.contains('serif') }));
    ok('T26 重新打开后设置保留', kept.th === 'dark' && kept.zh && kept.serif, JSON.stringify(kept));
    await c.close(); }
  // T27 单词卡片：音标、词性与释义、词根与词源、例句，各自可开关；词根与词源由 AI 生成并缓存；没有「记忆方法」
  // 词性在词典释义行里，词典释义默认收在眼睛里（卡片 v3）；这里先把眼睛设为展开（#107 起 hidden 一律不显示）
  { const { c, p, st } = await ctx({ items: base([], 2), settings: { showEty: true, meanOpen: true } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 15000 });
    await p.waitForSelector('.study-card .all-sents .s');
    const t = await p.textContent('.study-card');
    ok('T27 同一张卡片：释义、词根词源（合并为一栏）、例句；没有记忆方法', !!(await p.$('.study-card .ws-mean .pl')) && !!(await p.$('.study-card .ws-ety')) && /的词根/.test(t) && /的词源/.test(t) && !/记忆方法/.test(t), t.replace(/\s+/g, ' ').slice(0, 160));
    const saved = (await idbAll(p)).filter(x => x.kind === 'wgn');
    ok('T27 解析结果缓存为 wgn 记录（不再有 mem）', saved.length >= 1 && !!saved[0].data.ety && !!saved[0].data.root && saved[0].data.mem === undefined, JSON.stringify(saved[0]?.data).slice(0, 100));
    await p.screenshot({ path: '/tmp/wordgo-u-notes.png' });
    await p.click('#menu-btn'); await p.uncheck('.opts-sheet input[data-show="Ety"]'); await p.uncheck('.opts-sheet input[data-show="Mean"]');
    const vis = { ety: await p.isVisible('.ws-ety'), mean: await p.isVisible('.ws-mean'), pos: await p.isVisible('.study-card .pos'), ex: await p.isVisible('.ws-ex .s') };
    ok('T27 关闭词根与词源、词性与释义后只隐藏这两部分', !vis.ety && !vis.mean && !vis.pos && vis.ex, JSON.stringify(vis));
    for (const k of ['Ety', 'Mean']) await p.check(`.opts-sheet input[data-show="${k}"]`);
    const parts = { ph: await p.isVisible('.ws-ph'), pos: await p.isVisible('.study-card .pos'), ex: await p.isVisible('.ws-ex .s') };
    ok('T27 同一张卡片里有音标、词性、3 个例句', parts.ph && parts.pos && parts.ex && (await p.$$('.study-card .ws-ex .s')).length === 3, JSON.stringify(parts));
    await p.uncheck('.opts-sheet input[data-show="Ex"]'); await p.uncheck('.opts-sheet input[data-show="Ph"]');
    ok('T27 关闭例句、音标后隐藏', !(await p.isVisible('.ws-ex')) && !(await p.isVisible('.ws-ph')));
    await p.check('.opts-sheet input[data-show="Ex"]'); await p.check('.opts-sheet input[data-show="Ph"]');
    await p.mouse.click(20, 500);
    await p.waitForTimeout(1500);
    const n1 = st.noteCalls; await p.reload(); await p.waitForSelector('.study-card .ws-ety'); await p.waitForTimeout(800);
    ok('T27 已缓存的词不再重复请求解析', st.noteCalls === n1, `${n1}→${st.noteCalls}`);
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.waitForTimeout(800);
    ok('T27 词根与词源关闭时不请求解析', st.noteCalls === 0 && !(await p.$('.ws-ety')));
    await c.close(); }
  // T28 学习计划：首页「⋯」→ 学习计划；每轮新词数、固定 / 自适应（低 20%、中 30%、高 50%，模糊算半个）、每日新词上限
  const planItems = cf => [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', qtypes: { choice: false, rate: true }, maxExtra: 0, ...cf })];
  const answerAll = async (p, g, n) => { for (let i = 0; i < n; i++) { await answer(p, g); await p.click('#next'); } };
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    await p.click('#book-more'); await p.waitForSelector('#pl-round');
    ok('T28 首页当前词库右侧的「⋯」直接打开学习计划页，不弹菜单（#73）', /#\/plan$/.test(p.url()) && !(await p.$('.menu')) && !(await p.$('#edit-plan')), p.url());
    ok('T28 学习计划页最上面是当前词库和「更换」（#73）', /当前词库/.test(await p.textContent('.plan-book')) && /四级词汇/.test(await p.textContent('.plan-book')) && /更换/.test(await p.textContent('#pl-book')));
    ok('T28 每日新词上限默认不限，显示「—」（#73）', (await p.$eval('#pl-max', i => i.value)) === '' && (await p.$eval('#pl-max', i => i.placeholder)) === '—');
    await p.click('#pl-round button[data-v="30"]');
    await p.click('#pl-mode button[data-v="adaptive"]'); await p.click('#pl-level button[data-v="high"]');
    await p.fill('#pl-max', '80'); await p.dispatchEvent('#pl-max', 'change');
    let cf = (await idbAll(p)).find(x => x.id === 'wgconf').data;
    ok('T28 学习计划保存每轮 30、自适应高、每日上限 80', cf.round === 30 && cf.mode === 'high' && cf.dailyCap === 80 && cf.book === 'tag:cet4', JSON.stringify(cf));
    await p.fill('#pl-max', ''); await p.dispatchEvent('#pl-max', 'change');
    cf = (await idbAll(p)).find(x => x.id === 'wgconf').data;
    ok('T28 每日新词上限清空 = 不限（#73）', cf.dailyCap === null && (await p.$eval('#pl-max', i => i.value)) === '', JSON.stringify(cf));
    await p.click('#pl-book'); await p.waitForSelector('.bookrow'); await p.click('.bookrow:has-text("六级词汇")'); await p.waitForSelector('#go-learn'); // 选完直接回主页（#126）
    await p.click('#book-more'); await p.waitForSelector('#pl-round');
    ok('T28 「更换」选别的词库后回到学习计划页，显示新词库（#73）', /#\/plan$/.test(p.url()) && /六级词汇/.test(await p.textContent('.plan-book')) && (await idbAll(p)).find(x => x.id === 'wgconf').data.book === 'tag:cet6', p.url());
    await p.click('#pl-round button[data-v="custom"]'); await p.fill('#pl-round-n', '25'); await p.dispatchEvent('#pl-round-n', 'change');
    await p.click('#pl-mode button[data-v="fixed"]');
    cf = (await idbAll(p)).find(x => x.id === 'wgconf').data;
    ok('T28 自定义每轮 25、改回固定（强度选项隐藏）', cf.round === 25 && cf.mode === 'fixed' && !(await p.isVisible('#pl-level')), JSON.stringify(cf));
    await p.screenshot({ path: '/tmp/wordgo-u-plan.png' });
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 5, mode: 'low' }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 2, 5); await p.waitForSelector('#home');
    const t = await p.textContent('#view');
    ok('T28 自适应低：刷题段一轮全部「模糊」（50%，算 2.5 个）→ 停止并提示已达学习上限', /今日新词已达学习上限/.test(t) && !!(await p.$('#more')), t.replace(/\s+/g, ' ').slice(0, 80));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 4, mode: 'high' }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 3, 4); await p.waitForSelector('#st-next');
    const s = await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('wg_sess_')) return JSON.parse(localStorage.getItem(k)); });
    ok('T28 自适应高：一轮全部认识 → 自动进入下一轮（新的 4 个新词，从学习段开始）', s && s.newWords.length === 4 && Object.keys(s.res).length === 0 && s.phase === 'study', JSON.stringify(s?.newWords));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 5, mode: 'mid' }) });
    await p.goto(BASE + '#/learn');
    await answer(p, 2); await p.click('#next'); await answer(p, 3); await p.click('#next'); await answerAll(p, 3, 3);
    await p.waitForSelector('#st-next');
    ok('T28 自适应中：只有 1 个模糊（不足 2 个不认识）→ 不停止', !(await p.$('#home')));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 3, mode: 'high', dailyCap: 3 }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 3, 3); await p.waitForSelector('#home');
    const t = await p.textContent('#view');
    ok('T28 达到每日新词上限：停止且不再提供「继续学习」', /今日新词已达每日上限/.test(t) && !(await p.$('#more')), t.replace(/\s+/g, ' ').slice(0, 60));
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    ok('T28 首页按钮显示已达每日上限并禁用', await p.isDisabled('#go-learn') && /已达每日上限/.test(await p.textContent('#go-learn')));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 3, mode: 'high', dailyMax: 3 }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 3, 3); await p.waitForSelector('#st-next');
    ok('T28 已有用户保存过的旧每日上限（dailyMax）不再生效，改为不限（#73）', !(await p.$('#home')));
    await p.goto(BASE + '#/plan'); await p.waitForSelector('#pl-max');
    ok('T28 已有用户的每日新词上限显示「—」（#73）', (await p.$eval('#pl-max', i => i.value)) === '');
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 3, mode: 'fixed' }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 1, 9).catch(() => {}); await p.waitForSelector('#home', { timeout: 20000 });
    ok('T28 固定：全部不认识也只出一轮，不自动停止提示', /本轮学习完成/.test(await p.textContent('#view')));
    await c.close(); }
  // T51 答题后本题句刚出满次数退役：卡片第 1 句照样显示这一句（共 3 句），译文只请求一次（不会反复请求）
  { const S = ['I ate an apple today.', 'This apple is red.', 'She gave me an apple.', 'We bought an apple there.'];
    const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:zk', daily: 0, round: 0, qtypes: { choice: false, rate: true }, maxExtra: 0 }),
      item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_apple', { s: S.map((en, i) => ({ en, m: '苹果' + i, v: 2 })), u: Object.fromEntries(S.map(x => [x, 2])), at: 1 })];
    const { c, p, st } = await ctx({ items, settings: { showZh: true } });
    await p.goto(BASE + '#/review'); await p.waitForSelector('.sent-card .sent-en'); await answer(p, 3);
    let d; for (let i = 0; i < 40; i++) { await p.waitForTimeout(200); d = (await idbAll(p)).find(x => x.id === 'wgs_en_apple').data; if (i >= 12 && d.hidden?.length) break; } // 至少等 2.5 秒（译文请求），机器忙时最多等 8 秒写入
    const top = await p.textContent('#reveal .s.cur .sent-zh').catch(() => '');
    const n = await p.$$eval('#reveal .all-sents .s', a => a.length); const first = await p.$eval('#reveal .all-sents .s .s-txt', e => e.textContent.trim());
    await p.click('#reveal .s-eye'); await p.waitForTimeout(600);
    const z = await p.textContent('#reveal .s-more .s-zh');
    ok('T51 本题句退役后：卡片第 1 句仍是这一句（共 3 句），顶部和眼睛展开都有译文，译文只请求 1 次', (d.hidden || []).includes(S[0]) && n === 3 && first === S[0] && /^译：/.test(top) && /^译：/.test(z) && st.trCalls === 1, JSON.stringify({ hidden: d.hidden, n, top, z, tr: st.trCalls }));
    await c.close(); }
  // T29 例句轮换：先出出现次数最少的句子；出现满 3 次退役，合格句不足时后台补新句，不等待
  const rotItems = (sents, u, extra = {}) => [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:zk', daily: 0, round: 0, qtypes: { choice: false, rate: true }, maxExtra: 0 }),
    item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_apple', { s: sents.map(en => ({ en, zh: 'x', v: 2 })), u, at: 1, ...extra })];
  const S3 = ['I ate an apple today.', 'This apple is red.', 'She gave me an apple.'];
  { const { c, p } = await ctx({ items: rotItems(S3, { [S3[0]]: 2, [S3[1]]: 0, [S3[2]]: 1 }), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/review'); await p.waitForSelector('.sent-card .sent-en');
    ok('T29 先出出现次数最少的例句', (await p.textContent('.sent-card .sent-en')).includes('This apple is red'), await p.textContent('.sent-card .sent-en'));
    await answer(p, 3); await p.waitForTimeout(300);
    const d = (await idbAll(p)).find(x => x.id === 'wgs_en_apple').data;
    ok('T29 答题后该句出现次数加 1', d.u[S3[1]] === 1, JSON.stringify(d.u));
    await c.close(); }
  { const S4 = [...S3, 'We bought an apple there.'];
    const { c, p } = await ctx({ items: rotItems(S4, { [S4[0]]: 2, [S4[1]]: 2, [S4[2]]: 2, [S4[3]]: 2 }), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/review'); await p.waitForSelector('.sent-card .sent-en'); await answer(p, 3); await p.waitForTimeout(300);
    const d = (await idbAll(p)).find(x => x.id === 'wgs_en_apple').data;
    ok('T29 出现满 3 次的句子退役（移入 hidden，不再出现）', d.s.length === 3 && !d.s.some(x => x.en === S4[0]) && d.hidden.includes(S4[0]), JSON.stringify({ s: d.s.map(x => x.en), h: d.hidden }));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: rotItems(S3, { [S3[0]]: 2, [S3[1]]: 2, [S3[2]]: 2 }) });
    await p.goto(BASE + '#/review'); await p.waitForSelector('.sent-card .sent-en'); await p.waitForTimeout(800);
    ok('T29 有合格句时直接显示，不等待生成，也不为这个词请求', !/生成中/.test(await p.textContent('.sent-card')) && callsFor(st, 'apple') === 0, `calls(apple)=${callsFor(st, 'apple')}`);
    await answer(p, 3);
    await p.waitForFunction(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').get('wgs_en_apple'); q.onsuccess = () => res((q.result?.data.s || []).length >= 3 && (q.result.data.s || []).some(x => /apple/.test(x.en) && !/^(I ate|This apple|She gave)/.test(x.en))); }; }), null, { timeout: 15000 }).catch(() => {});
    const d = (await idbAll(p)).find(x => x.id === 'wgs_en_apple').data;
    ok('T29 合格句不足 3 句时后台补新句（退役句不再生成）', callsFor(st, 'apple') >= 1 && d.s.length >= 3 && d.s.length <= 5 && !d.s.some(x => x.en === S3[0]), JSON.stringify({ calls: callsFor(st, 'apple'), s: d.s.map(x => x.en) }));
    const prompt = st.bodies.find(b => /\d+\. apple /.test(b.messages[1].content))?.messages[1].content || '';
    ok('T29 补句请求只要缺的句数，并要求避开已用句、换用法', prompt.includes(S3[0]) && /different meaning, usage or collocation/.test(prompt) && /apple[^\n]*\(write 2 sentences\)/.test(prompt), (prompt.match(/\d+\. apple[^\n]*/) || [''])[0].slice(0, 120));
    await c.close(); }
  // T30 四选一：四个选项同一来源、同一格式（同一词性，显示时去掉词性，创始人 2026-12-16）；全 App 不再出现 a. / ad. 这类缩写
  { const { c, p } = await ctx({ items: [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', round: 14, qtypes: { choice: true, rate: false }, maxExtra: 0 })] });
    await p.goto(BASE + '#/learn'); await toQuiz(p);
    let bad = [], seen = 0, rightOk = true;
    for (let i = 0; i < 14; i++) {
      await p.waitForSelector('#qbox .opt, #qbox button[data-g]', { timeout: 20000 });
      const opts = await p.$$eval('#qbox .opt span:last-child', a => a.map(x => x.textContent));
      if (opts.length === 4) {
        seen++;
        const tags = await p.$$eval('#qbox .opt', a => a.map(x => x.dataset.pos));
        if (!tags.every(Boolean) && tags.some(Boolean)) bad.push('混用：' + JSON.stringify(tags));
        if (tags.some(t => /^(a|ad|interj)$/.test(t))) bad.push('旧缩写：' + JSON.stringify(tags));
        if (opts.some(o => /^[a-z]+\.\s/.test(o))) bad.push('选项还带词性：' + JSON.stringify(opts));
        if (new Set(opts).size !== 4) bad.push('去掉词性后重复：' + JSON.stringify(opts));
        await p.click('#qbox [data-x="dunno"]'); await p.waitForSelector('#next');
        const right = await p.$$eval('#qbox .opt.right span:last-child', a => a.map(x => x.textContent));
        const mean = await p.textContent('.ws-mean .mean');
        if (right.length !== 1 || !mean.replace(/\s+/g, '').includes(right[0].replace(/\s+/g, ''))) rightOk = false;
      } else { await p.click('#qbox button[data-g="3"]'); await p.waitForSelector('#next'); }
      await p.click('#next');
    }
    ok('T30 四选一出现过：四个选项同一来源、词性一致，只显示中文意思（不带词性）且互不重复', seen >= 3 && bad.length === 0, `seen=${seen} ${bad.join(' | ').slice(0, 300)}`);
    ok('T30 正确项就是词典释义里的一行（和干扰项同一来源）', rightOk);
    await p.goto(BASE + '#/book/tag%3Acet4'); await p.waitForSelector('.wl .list-item');
    const list = await p.$$eval('.wl .list-item .muted', a => a.map(x => x.textContent));
    ok('T30 词库列表不再出现 a. / ad. 缩写，有 adj. / adv.', !list.some(x => /^(a|ad)\.\s/.test(x)) && list.some(x => /^adj\.\s/.test(x)), list.slice(0, 5).join(' / '));
    await c.close(); }

  // R25-1/R25-2 四选一的正确项和例句用法一致；答错后能看到自己选的和正确的
  { const mk = (w, s) => [item('wgw', 'wgw_en_' + w, { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_' + w, { s: [s], at: 1 })];
    const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:cet4', round: 0, qtypes: { choice: true, rate: false }, maxExtra: 2 }),
      ...mk('pile', { en: 'I want to pile it now.', m: '义1', p: 'v', v: 2 })];
    const { c, p } = await ctx({ items, settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/review'); await p.waitForSelector('#qbox .opt');
    const opts = await p.$$eval('#qbox .opt span:last-child', a => a.map(x => x.textContent));
    const tg1 = await p.$$eval('#qbox .opt', a => a.map(x => x.dataset.pos));
    ok('R25-1 例句里 pile 是动词：四个选项都是动词释义', opts.length === 4 && tg1.every(t => /^v[ti]?$/.test(t)), JSON.stringify({ opts, tg1 }));
    const mean = await p.evaluate(async () => (await (await fetch('data/en.json')).json()).rows.find(x => x[0] === 'pile')[2]);
    const verbLines = mean.split('\n').filter(l => /^v[ti]?\.\s/.test(l));
    const vl0 = verbLines.map(l => l.replace(/^[a-z]+\.\s*/, ''));
    const wrong = opts.find(o => !vl0.includes(o));
    await p.click(`#qbox .opt:has-text("${wrong.slice(0, 12)}")`); await p.waitForSelector('#next');
    const right = await p.textContent('.mean-right').catch(() => '');
    ok('R25-1 正确项是词典里的动词行（不再退回第一行的名词）', verbLines.some(l => l.replace(/\s+/g, '') === right.replace(/\s+/g, '')), `${right} | ${mean.replace(/\n/g, ' / ')}`);
    const pk = (await p.textContent('.next-info').catch(() => '')).replace(/\s+/g, '');
    ok('R25-2 答错后：底部红色「回答错误」写出正确答案（#111），词典释义里标出正确项', /回答错误/.test(pk) && vl0.some(l => l.replace(/\s+/g, '').includes(pk.split('正确答案：')[1] || '-')) && !!(await p.$('.mean-right')) && !(await p.$('.my-pick')), pk); // 词典释义默认收起（眼睛），正确项在展开后标出
    const fit = await p.evaluate(() => document.querySelector('#next').getBoundingClientRect().bottom <= innerHeight && !document.querySelector('.sent-card'));
    ok('R25-2 仍然一屏显示，不用滚动', fit);
    await p.screenshot({ path: '/tmp/wordgo-u-picked.png' });
    await c.close(); }
  { const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:cet4', round: 0, qtypes: { choice: true, rate: false }, maxExtra: 2 }),
      item('wgw', 'wgw_en_pile', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_pile', { s: [{ en: 'I want to pile it now.', m: '义1', v: 2 }], at: 1 })];
    const { c, p } = await ctx({ items, settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/review'); await p.waitForSelector('#qbox button');
    ok('R25-1 旧例句没有词性信息、意思又对不上：不出四选一，改为判断是否认识', !(await p.$('#qbox .opt')) && !!(await p.$('#qbox button[data-g]')));
    await c.close(); }
  // R25-3 启动超时提示：中性文案，没有解释性小字
  { const { c, p } = await ctx({ items: base([], 1) });
    await c.route(/vendor\/supabase\.js/, async r => { await new Promise(res => setTimeout(res, 13000)); r.continue(); });
    await p.goto(BASE); await p.waitForSelector('.stall, [data-kind="stall"]', { timeout: 12000 }).catch(() => {});
    const t = (await p.textContent('#view')).replace(/\s+/g, ' ');
    ok('R25-3 网络慢导致启动超过 10 秒：只说「加载超时」和「重试」，不断言是数据库被占用', /加载超时/.test(t) && /重试/.test(t) && !/占用|关闭/.test(t) && !(await p.$('.stall .muted')) && !(await p.$('.stall [style]')), t);
    await p.waitForSelector('#go-learn', { timeout: 15000 }).catch(() => {});
    ok('R25-3 加载完成后自动进入首页', !!(await p.$('#go-learn')));
    await c.close(); }
  // R25-4 释义里的「...」
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/book/tag%3Acet4'); await p.waitForSelector('.wl .list-item');
    const r = await p.evaluate(async () => { const d = await (await fetch('data/en.json')).json(); return { raw: d.rows.filter(x => /\.\.\./.test(x[2])).length, shown: [...document.querySelectorAll('.wl .list-item .muted')].filter(x => /\.\.\./.test(x.textContent)).length, ell: [...document.querySelectorAll('.wl .list-item .muted')].filter(x => /…/.test(x.textContent)).length }; });
    ok('R25-4 词典原文里的「...」显示为省略号「…」', r.raw > 0 && r.shown === 0, JSON.stringify(r));
    await c.close(); }

  // R25-6 四选一：例句里 book 是动词时，四个选项都是动词
  { const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:cet4', round: 0, qtypes: { choice: true, rate: false }, maxExtra: 2 }),
      item('wgw', 'wgw_en_book', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_book', { s: [{ en: 'I want to book a room now.', m: '预订', p: 'v', v: 2 }], at: 1 })];
    let bad = [];
    for (let i = 0; i < 4; i++) {
      const { c, p } = await ctx({ items, settings: { keyMode: 'off' } });
      await p.goto(BASE + '#/review'); await p.waitForSelector('#qbox .opt, #qbox button[data-g]');
      const opts = await p.$$eval('#qbox .opt', a => a.map(x => x.dataset.pos));
      if (opts.length !== 4 || !opts.every(o => /^v[ti]?$/.test(o))) bad.push(JSON.stringify(opts));
      await c.close();
    }
    ok('R25-6 例句里 book 是动词：四个选项都是动词释义（vt. vi. v.），连续 4 次', bad.length === 0, bad.join(' | ')); }
  // R25-9 加入单词本后按钮变成「移出单词本」，再点移出
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#to-vb');
    await p.click('#to-vb'); const t1 = await p.getAttribute('#to-vb', 'aria-label');
    const w = await p.textContent('.study-card .w');
    const has = async () => (await idbAll(p)).some(x => x.id === 'vocab_' + w && !x.deleted);
    const h1 = await has();
    await p.click('#to-vb'); const t2 = await p.getAttribute('#to-vb', 'aria-label'); const h2 = await has();
    ok('R25-9 加入后按钮变成「移出单词本」，再点移出并恢复「加入单词本」', t1 === '移出单词本' && h1 && /加入单词本/.test(t2) && !h2, `${t1}/${h1} → ${t2}/${h2}`);
    await c.close(); }
  // R25-10 / R25-13 窄屏：按钮不折行；☰ 不压在第一张卡片上
  { const { c, p } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' }), item('card', 'vocab_apple', { type: 'flash', q: 'apple', a: 'x', deckId: 'vocabulary-book', order: 1 })], 1), settings: { keyMode: 'off' } });
    await p.setViewportSize({ width: 320, height: 640 });
    await p.goto(BASE + '#/learn'); await answer(p, 3);
    const lines = await p.$$eval('.word-acts .act', b => b.map(x => Math.round(x.getBoundingClientRect().height / parseFloat(getComputedStyle(x).lineHeight || 18))));
    const one = await p.$$eval('.word-acts .act', b => b.every(x => x.scrollHeight <= x.clientHeight + 1 && getComputedStyle(x).whiteSpace === 'nowrap' && x.scrollWidth <= x.clientWidth + 1));
    ok('R25-10 320 宽：「✓ 标记为已掌握」「加入单词本」都在一行内', one, JSON.stringify(lines));
    const gap = [];
    for (const h of ['#/settings', '#/books', '']) {
      await p.goto(BASE + h); await p.waitForTimeout(500);
      const r = await p.evaluate(() => { const m = document.querySelector('#menu-btn').getBoundingClientRect(); const card = document.querySelector('#view .card, #view .ui-setlist'); const k = card.getBoundingClientRect(); return { overlap: m.bottom > k.top && m.left < k.right, est: !!card.querySelector('.est') }; });
      if (r.overlap && !r.est) gap.push(h || 'home');
    }
    ok('R25-13 ☰ 不压在设置首页、单词本页的第一张卡片上', gap.length === 0, gap.join(','));
    await c.close(); }
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' } });
    await p.setViewportSize({ width: 320, height: 640 });
    await p.goto(BASE + '#/books'); await p.waitForSelector('#view .card.empty');
    const r = await p.evaluate(() => { const m = document.querySelector('#menu-btn').getBoundingClientRect(); const k = document.querySelector('#view .card').getBoundingClientRect(); return { mb: m.bottom, top: k.top, ov: m.bottom > k.top && m.left < k.right }; });
    ok('R25-13 单词本为空时 ☰ 不压在「暂无单词」卡片上', !r.ov, JSON.stringify(r));
    await c.close(); }
  { const { c, p } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' }), item('card', 'vocab_apple', { type: 'flash', q: 'apple', a: 'x', deckId: 'vocabulary-book', order: 1 })], 1), settings: { keyMode: 'off' } });
    ok('R25-14 单词本表头写明「N 个单词」', /^1 个单词$/.test((await (async () => { await p.goto(BASE + '#/books'); await p.waitForSelector('.vb-head'); return (await p.textContent('.vb-head')).trim(); })())));
    await c.close(); }

  // T31 首页整理（第 10 项）
  { const { c, p } = await ctx({ items: base([item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 })], 3) });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    const h = await p.evaluate(() => { const q = s => document.querySelector(s); const lines = [...document.querySelectorAll('.big-stats')].map(x => x.innerText.replace(/\s+/g, ' ').trim());
      return { lines, text: q('#view').innerText.replace(/\s+/g, ' '), noReview: !q('#go-review'), more: q('#book-more').textContent, moreRight: q('#book-more').getBoundingClientRect().left > q('.book-name').getBoundingClientRect().right - 1 }; });
    ok('T31 第一行只有「待复习 N」「今日新词 N」（没有「/ 50」），「每轮 N」在下一行', h.lines[0] === '待复习 1 今日新词 0' && h.lines[1] === '每轮 3', JSON.stringify(h.lines));
    ok('T31 没有「固定数量」「已跳过」「放弃本轮」「编辑」', !/固定数量|已跳过|放弃本轮|编辑/.test(h.text) && !(await p.$('#new-sess')), h.text.slice(0, 200));
    ok('T31 → #137 主页没有「开始复习」，只有「开始学习」', h.noReview && !/开始复习/.test(h.text) && /开始学习/.test(h.text));
    ok('T31 当前词库右侧是「⋯」图标', h.more === '⋯' && h.moreRight);
    const st0 = await p.evaluate(() => [...document.querySelectorAll('.card .stats')][0].innerText.replace(/\s+/g, ' '));
    const total = +st0.match(/总数 (\d+)/)[1], sum = ['学习中', '已掌握', '未学习'].reduce((a, k) => a + +st0.match(new RegExp(k + ' (\\d+)'))[1], 0);
    ok('T31 词库统计：学习中 + 已掌握 + 未学习 = 总数（原来「已跳过」的计入未学习）', total === sum && total > 0, st0);
    // T32 → #137：复习词并进「开始学习」这一轮（新词 3 + 到期 1），学习段只看新词
    await p.click('#go-learn'); await p.waitForSelector('#st-next');
    const s = await p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('wg_sess_')).map(k => JSON.parse(localStorage.getItem(k))));
    const L = s.find(x => x.kind === 'learn');
    ok('T32 一轮 = 3 个新词 + 到期的 apple；学习卡片只有新词', L && L.words.length === 4 && L.words.includes('apple') && L.study.length === 3 && !L.study.includes('apple') && L.q.find(x => x.w === 'apple').isNew === false && !s.some(x => x.kind === 'review'), JSON.stringify(L && { w: L.words, st: L.study }));
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    ok('T32 首页显示「继续学习（剩余 4）」', /继续学习（剩余 4）/.test(await p.textContent('#go-learn')), await p.textContent('#go-learn'));
    await c.close(); }

  // T33 每轮分两段（第 2 项）：学习段逐词看卡片、左右滑；刷题段只用学习段没出现过的例句
  { const { c, p, st } = await ctx({ items: base([], 3) });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s');
    const w1 = await p.textContent('.study-card .w');
    const card = await p.evaluate(() => ({ ph: !!document.querySelector('.study-card .ws-ph'), say: !!document.querySelector('.study-card .say-w'), mean: document.querySelector('.study-card .ws-mean').innerText, n: document.querySelectorAll('.study-card .all-sents .s').length, prevOff: document.querySelector('#st-prev').disabled, meta: document.querySelector('.meta-row').innerText.replace(/\s+/g, ' '), qbox: !!document.querySelector('#qbox') }));
    ok('T33 学习段：一词一张卡（读音、音标、词性与释义、3 个例句），不出题', card.ph && card.say && /\S/.test(card.mean) && card.n === 3 && !card.qbox && /1 \/ 3/.test(card.meta), JSON.stringify(card).slice(0, 200));
    await openEyes(p); await p.waitForSelector('.study-card .all-sents .zh:not(.zh-wait)', { timeout: 10000 }).catch(() => {});
    ok('T33 例句带译文（点眼睛展开时才翻译）', /译：/.test(await p.textContent('.study-card .all-sents')) && st.trCalls >= 1, `trCalls=${st.trCalls}`);
    const shown = {};
    shown[w1] = await p.$$eval('.study-card .all-sents .s', els => els.map(e => e.querySelector('.s-txt').textContent.trim()));
    await swipe(p, -120); await p.waitForFunction(() => /2 \/ 3/.test(document.querySelector('.meta-row').textContent));
    const w2 = await p.textContent('.study-card .w');
    ok('T33 左滑：下一张', w2 !== w1 && /2 \/ 3/.test(await p.textContent('.meta-row')), `${w1}→${w2}`);
    await swipe(p, 120); await p.waitForFunction(() => /1 \/ 3/.test(document.querySelector('.meta-row').textContent));
    ok('T33 右滑：上一张', (await p.textContent('.study-card .w')) === w1);
    await swipe(p, 30); await p.waitForTimeout(100);
    ok('T33 滑动距离太短不翻页', (await p.textContent('.study-card .w')) === w1);
    await p.click('#st-next'); await p.waitForSelector('.study-card .all-sents .s');
    shown[w2] = await p.$$eval('.study-card .all-sents .s', els => els.map(e => e.firstElementChild.textContent.replace('🔊', '').trim()));
    await p.click('#st-next'); await p.waitForFunction(() => document.querySelector('#st-next')?.textContent === '开始练习');
    await p.waitForSelector('.study-card .all-sents .s');
    const w3 = await p.textContent('.study-card .w');
    shown[w3] = await p.$$eval('.study-card .all-sents .s', els => els.map(e => e.firstElementChild.textContent.replace('🔊', '').trim()));
    await p.screenshot({ path: '/tmp/wordgo-u-study3.png' });
    await swipe(p, -120); await p.waitForSelector('#qbox button[data-g]');
    ok('T33 最后一张左滑（或点「开始练习」）进入刷题段', !(await p.$('#st-next')));
    let freshOk = true, order = [];
    for (let i = 0; i < 3; i++) {
      await p.waitForSelector('#qbox button[data-g]');
      const en = (await p.textContent('.sent-card .sent-en')).trim(); const w = [w1, w2, w3].find(x => new RegExp(`\\b${x}`, 'i').test(en)); order.push(w);
      if (!w || shown[w].includes(en)) freshOk = false;
      await p.click('#qbox button[data-g="3"]'); await p.waitForSelector('#next');
      if (i === 0) { await swipe(p, -120); } else await p.click('#next');
    }
    ok('T33 刷题段：三个词各出一题，用的都是学习段没出现过的例句', freshOk && new Set(order).size === 3, JSON.stringify(order));
    await p.waitForSelector('.done-big');
    ok('T33 答题后左滑进入下一个；一轮结束', true);
    const d = (await idbAll(p)).find(x => x.id === 'wgs_en_' + w1).data;
    ok('T33 学习段展示过的句子记在 st 里，出题的句子记出现次数', d.st.length === 3 && Object.keys(d.u).length === 1 && !d.st.includes(Object.keys(d.u)[0]), JSON.stringify({ st: d.st, u: d.u }));
    ok('T33 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T34 单词本页（第 11 项）
  { const vb = (w, order) => item('card', 'vocab_' + w, { type: 'flash', q: w, a: '释义' + w, deckId: 'vocabulary-book', order });
    const pg = (w, d) => item('wgw', 'wgw_en_' + w, { n: 1, iv: 30, ef: 2.5, lap: 0, first: 1, due: Date.now() + 30 * 86400000, ...d });
    const items = base([item('deck', 'vocabulary-book', { name: '单词本' }), vb('green', 1), vb('yellow', 2), vb('red', 3), vb('orange', 4), vb('black', 5), vb('white', 6),
      pg('green', { cr: 3, wr: 9 }), pg('yellow', { cw: 1, wr: 2 }), pg('red', { cw: 3, wr: 4 }), pg('orange', { cw: 5, wr: 7 }), pg('black', { cr: 2, wr: 5 })], 3);
    const { c, p } = await ctx({ items, settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/books'); await p.waitForSelector('.vb-row');
    const rows = await p.$$eval('.vb-row', r => r.map(x => ({ w: x.dataset.w, c: [...x.classList].find(k => k.startsWith('c-')), vis: getComputedStyle(x.querySelector('.vb-m span')).visibility, eye: !!x.querySelector('.eye'), eyeLeft: x.querySelector('.eye').getBoundingClientRect().left < x.querySelector('.vb-w').getBoundingClientRect().left })));
    ok('T34 底部「单词本」直接打开自己的单词本，只有自己的词；没有返回按钮和词库列表', rows.length === 6 && !(await p.isVisible('#back')) && !(await p.$('.bookrow')) && !/四级|新建/.test(await p.textContent('#view')), `rows=${rows.length}`);
    ok('T34 顺序和颜色：红（连错≥3）→ 黄 → 绿（连对≥3），组内按累计答错从多到少', JSON.stringify(rows.map(r => r.w + ':' + r.c)) === JSON.stringify(['orange:c-red', 'red:c-red', 'black:c-yellow', 'yellow:c-yellow', 'white:c-yellow', 'green:c-green']), JSON.stringify(rows.map(r => r.w + ':' + r.c)));
    ok('T34 每行最左侧有眼睛开关；右侧释义默认隐藏', rows.every(r => r.eye && r.eyeLeft && r.vis === 'hidden'));
    const colors = await p.$$eval('.vb-row', r => [0, 2, 5].map(i => getComputedStyle(r[i]).borderLeftColor));
    ok('T34 三种颜色互不相同', new Set(colors).size === 3, colors.join(' | '));
    const vis = sel => p.$eval(sel, x => getComputedStyle(x).visibility);
    await p.click('.vb-row[data-w="red"] .vb-m');
    ok('T34 点右侧：翻出释义和词性', (await vis('.vb-row[data-w="red"] .vb-m span')) === 'visible' && /^(adj|n)\./.test(await p.textContent('.vb-row[data-w="red"] .vb-m')), await p.textContent('.vb-row[data-w="red"] .vb-m'));
    await p.click('.vb-row[data-w="red"] .eye');
    await p.click('.vb-row[data-w="black"] .eye');
    ok('T34 每行的眼睛开关：单独显示 / 隐藏这一行', (await vis('.vb-row[data-w="red"] .vb-m span')) === 'hidden' && (await vis('.vb-row[data-w="black"] .vb-m span')) === 'visible');
    await p.click('#vb-all'); await p.waitForTimeout(100);
    ok('T34 表头的全部开关：全部显示', (await p.$$eval('.vb-row .vb-m span', a => a.map(x => getComputedStyle(x).visibility))).every(v => v === 'visible'));
    await p.screenshot({ path: '/tmp/wordgo-u-vb.png' });
    await p.click('#vb-all'); await p.waitForTimeout(100);
    ok('T34 再点一次：全部隐藏', (await p.$$eval('.vb-row .vb-m span', a => a.map(x => getComputedStyle(x).visibility))).every(v => v === 'hidden'));
    await p.click('.vb-row[data-w="orange"] .vb-w'); await p.waitForSelector('.study-card .w');
    const t = await p.textContent('.study-card');
    ok('T34 点行其他位置：进入该词的卡片页（左上角有返回）', (await p.textContent('.study-card .w')) === 'orange' && !!(await p.$('.study-card .ws-mean')) && await p.isVisible('#back') && /#\/word\/orange$/.test(p.url()), p.url());
    await p.screenshot({ path: '/tmp/wordgo-u-word.png' });
    await p.click('#back'); await p.waitForSelector('.vb-row');
    ok('T34 返回后回到单词本', /#\/books$/.test(p.url()));
    for (const h of ['', '#/books', '#/settings']) { await p.goto(BASE + h); await p.waitForTimeout(300); if (await p.isVisible('#back')) ok('T34 tab 页不应有返回按钮 ' + h, false); }
    ok('T34 学习、单词本、设置三个 tab 页都没有返回按钮', true);
    ok('T34 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T35 例句翻译和生成分开（第 8 项）；#70 起卡片例句默认收起；12-19 起（创始人）：单词卡一出来就在后台先翻好这张卡（和下一张）的句子，点眼睛立刻显示；「例句翻译」开关只管答题后顶部题目句
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { showZh: true } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s');
    const w = await p.textContent('.study-card .w');
    const zhN = w => p.evaluate(w => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').get('wgs_en_' + w); q.onsuccess = () => res((q.result?.data.st || []).filter(en => (q.result.data.s || []).some(x => x.en === en && x.zh)).length); }; }), w);
    await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .zh-wait').length === 0, null, { timeout: 15000 }).catch(() => {});
    await p.waitForTimeout(800);
    const n0 = st.trCalls;
    ok('T35 卡片例句收起时也在后台先翻好（不用点开）：这张卡 3 句都有译文，写回例句记录', n0 >= 1 && n0 <= 3 && (await zhN(w)) === 3, `trCalls=${n0} zh=${await zhN(w)}`);
    await p.click('.study-card .all-sents .s:nth-child(1) .s-eye'); await p.waitForTimeout(150);
    ok('T35 点第 1 句的眼睛：马上显示译文，不再请求', st.trCalls === n0 && /^译：/.test(await p.textContent('.study-card .all-sents .s.open .zh')), `trCalls=${st.trCalls}`);
    await p.reload(); await p.waitForSelector('.study-card .all-sents .s'); await p.waitForTimeout(1500); await p.click('.study-card .all-sents .s:nth-child(1) .s-eye'); await p.waitForTimeout(300);
    ok('T35 已有译文的句子不再请求', /译：/.test(await p.textContent('.study-card .all-sents .s.open')) && st.trCalls <= n0 + 1, `trCalls=${st.trCalls}`);
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { showZh: false } });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.waitForTimeout(800);
    ok('T35 「例句翻译」关闭：答题后顶部题目句不显示译文、不请求', st.trCalls === 0 && !(await p.isVisible('#reveal .s.cur .sent-zh')), `trCalls=${st.trCalls}`);
    await p.click('#menu-btn'); await p.check('#o-zh'); await p.mouse.click(20, 500);
    await p.waitForFunction(() => /^译：/.test(document.querySelector('#reveal .s.cur .sent-zh')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
    ok('T35 打开「例句翻译」：顶部题目句显示译文；卡片例句仍收起', /^译：/.test(await p.textContent('#reveal .s.cur .sent-zh')) && (await p.$$eval('#reveal .s-more', a => a.every(x => x.hidden))), `trCalls=${st.trCalls}`);
    await c.close(); }

  // T37 不显示同步状态；同步失败时提示一次
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { keyMode: 'off' } });
    st.sb.failUpsert = 99;
    await p.addInitScript(() => { window.__toasts = []; const t = setInterval(() => { const el = document.querySelector('#toast'); if (!el) return; clearInterval(t); new MutationObserver(() => { if (el.textContent) window.__toasts.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true }); }, 20); });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    await p.waitForFunction(() => (window.__toasts || []).some(t => /同步失败/.test(t)), null, { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(6000);
    const ts = (await p.evaluate(() => window.__toasts)).filter(t => /^同步失败，点按重试$/.test(t));
    ok('T37 同步连续失败：只提示一次「同步失败，点按重试」（#46 共用文字）', ts.length === 1, JSON.stringify(await p.evaluate(() => window.__toasts)));
    await c.close(); }
  // T39 译文请求失败：显示原因，点一下重试
  { const { c, p, st } = await ctx({ items: base([], 1) });
    st.trFail = true;
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s:nth-child(3)', { timeout: 20000 }); await openEyes(p); await p.waitForSelector('.study-card .all-sents .zh-fail', { timeout: 20000 });
    const t = await p.textContent('.study-card .all-sents .zh-fail');
    ok('T39 译文请求失败（自动重试一次后）：例句照常显示，译文处显示「翻译失败，点击重试」', /翻译失败，点击重试/.test(t) && st.trCalls === 2 && (await p.$$('.study-card .all-sents .s')).length === 3, `${t} trCalls=${st.trCalls}`);
    st.trFail = false; await p.click('.study-card .all-sents .zh-fail');
    await p.waitForFunction(() => [...document.querySelectorAll('.study-card .all-sents .zh')].every(x => /^译：/.test(x.textContent)), null, { timeout: 10000 }).catch(() => {});
    ok('T39 点失败的译文可重试，成功后填入', (await p.$$eval('.study-card .all-sents .zh', a => a.filter(x => /^译：/.test(x.textContent)).length)) === 3);
    await c.close(); }

  // T42 机器翻译（ai.translate，云端代理 /translate）：成功、不可用（404 / 503）时改用 AI 翻译、额度用完时提示不改用 AI
  if (!require('fs').readFileSync(require('path').join(__dirname, '../../shared/ai.js'), 'utf8').includes('ai-proxy/translate')) console.log('NOT RUN  T42 机器翻译：shared/ai.js 还没有 ai.translate（架构统一的翻译接口未合入）');
  else {
    { const { c, p, st } = await ctx({ items: base([], 1) }); st.trMode = 'ok';
      await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s:nth-child(3)', { timeout: 20000 }); await openEyes(p); await p.waitForSelector('.study-card .all-sents .zh:not(.zh-wait)', { timeout: 20000 }); await p.waitForTimeout(300);
      const z = await p.$$eval('.study-card .all-sents .zh', a => a.map(x => x.textContent));
      ok('T42 机器翻译可用：译文来自翻译接口，不用 AI 翻译', z.length === 3 && z.every(t => /^机：/.test(t)) && st.mtCalls >= 1 && st.trCalls === 0, JSON.stringify({ z, mt: st.mtCalls, ai: st.trCalls }));
      await c.close(); }
    for (const mode of ['404', '503']) {
      const { c, p, st } = await ctx({ items: base([], 2) }); st.trMode = mode;
      await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s:nth-child(3)', { timeout: 20000 }); await openEyes(p); await p.waitForSelector('.study-card .all-sents .zh:not(.zh-wait)', { timeout: 20000 }); await p.waitForTimeout(300);
      const z1 = await p.$$eval('.study-card .all-sents .zh', a => a.map(x => x.textContent));
      await p.click('#st-next'); await p.waitForSelector('.study-card .all-sents .s:nth-child(3)', { timeout: 20000 }); await openEyes(p); await p.waitForSelector('.study-card .all-sents .zh:not(.zh-wait)', { timeout: 20000 }); await p.waitForTimeout(300);
      const z2 = await p.$$eval('.study-card .all-sents .zh', a => a.map(x => x.textContent));
      ok(`T42 机器翻译不可用（${mode}）：改用 AI 翻译；之后不再每批都去试翻译接口`, [...z1, ...z2].every(t => /^译：/.test(t)) && st.mtCalls === 1 && st.trCalls >= 2, JSON.stringify({ z1, z2, mt: st.mtCalls, ai: st.trCalls }));
      await c.close(); }
    { const { c, p, st } = await ctx({ items: base([], 1) }); st.trMode = 'limit';
      await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s:nth-child(3)', { timeout: 20000 }); await openEyes(p); await p.waitForSelector('.study-card .all-sents .zh-fail', { timeout: 20000 });
      const t = await p.$eval('.study-card .all-sents .zh-fail', e => e.textContent + '|' + e.title);
      ok('T42 翻译额度用完：显示原因，不改用 AI 翻译，例句照常显示', /已达到每日翻译上限/.test(t) && st.trCalls === 0 && (await p.$$('.study-card .all-sents .s')).length === 3, JSON.stringify({ t, mt: st.mtCalls, ai: st.trCalls }));
      await c.close(); }
  }

  // T43 启动时询问「是否归入当前账户」：等待回答期间不显示「加载超时」，回答后正常进入（#41）
  { const { c, p } = await ctx({ items: base([], 1), meta: { 'stash:unclaimed': [item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, due: 0 })] }, settings: { keyMode: 'off' } });
    await p.goto(BASE); await p.waitForSelector('text=是否归入当前账户', { timeout: 15000 });
    await p.waitForTimeout(11500);
    const stall = !!(await p.$('.stall'));
    await p.click('button:has-text("归入")'); await p.waitForSelector('#go-learn', { timeout: 15000 }).catch(() => {});
    ok('T43 启动询问超过 10 秒不回答：背后不显示「加载超时」；回答后正常进入首页', !stall && !!(await p.$('#go-learn')) && !(await p.$('.stall')), JSON.stringify({ stall }));
    await c.close(); }

  // T44 例句逐句显示（#42）：流式返回时写完一句就显示一句；不合格的不显示、后面的句子接着排；中途断开时已显示的保留，缺的有提示，重试只补缺的
  { const { c, p } = await ctx({ items: base([], 1), settings: { showZh: false } });
    // 页面里接管流式例句请求：由测试一段一段推送（假服务器只能整段返回，测不出逐句）
    await p.addInitScript(() => {
      const of = window.fetch; window.__sx = [];
      window.fetch = (u, o) => {
        const body = typeof o?.body === 'string' ? o.body : '';
        if (!/\/functions\/v1\/ai-proxy\/p\//.test(String(u)) || !/"stream":true/.test(body) || !/example sentences/.test(body)) return of(u, o);
        let ctl; const enc = new TextEncoder();
        const rs = new ReadableStream({ start(c) { ctl = c; } });
        const r = { body: JSON.parse(body).messages[1].content, push: t => ctl.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: t } }] }) + '\n\n')), end: () => { ctl.enqueue(enc.encode('data: [DONE]\n\n')); ctl.close(); }, fail: () => ctl.error(new TypeError('network error')) };
        window.__sx.push(r);
        return Promise.resolve(new Response(rs, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      };
    });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    const w = (await p.textContent('.study-card .w')).trim();
    const reqFor = async () => { await p.waitForFunction(w => window.__sx.some(r => new RegExp('^\\d+\\. ' + w + '(?: — | \\(|$)', 'm').test(r.body)), w, { timeout: 15000 }); return p.evaluate(w => window.__sx.findIndex(r => new RegExp('^\\d+\\. ' + w + '(?: — | \\(|$)', 'm').test(r.body) && !r.used), w); };
    const push = (i, t) => p.evaluate(([i, t]) => window.__sx[i].push(t), [i, t]);
    const shown = () => p.$$eval('.study-card .all-sents .s', a => a.map(x => x.firstElementChild.textContent.replace('🔊', '').trim()));
    const s1 = `I want to ${w} it now.`, s2 = `We can ${w} this today.`, s3 = `They will ${w} that again.`, s4 = `You should ${w} more often.`;
    let i = await reqFor();
    await push(i, `{"items":[{"word":"${w}","s":[{"en":"${s1}","m":"义1","p":"v"},{"en":"We c`);
    await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .s').length === 1, null, { timeout: 5000 }).catch(() => {});
    const a1 = await shown(); const wait1 = !!(await p.$('.study-card .gen-wait'));
    ok('T44 第一句写完就显示，不等后面的句子；下面显示「生成中」', a1.length === 1 && a1[0] === s1 && wait1, JSON.stringify({ a1, wait1 }));
    await push(i, `an never ${w} the ostentatious philatelist.","m":"x","p":"v"},{"en":"${s2}","m":"义2","p":"v"},`);
    await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .s').length === 2, null, { timeout: 5000 }).catch(() => {});
    const a2 = await shown();
    ok('T44 不合格的句子不显示，下一句合格的接在后面，已显示的不换位置', JSON.stringify(a2) === JSON.stringify([s1, s2]), JSON.stringify(a2));
    await p.evaluate(i => { window.__sx[i].used = true; window.__sx[i].fail(); }, i);
    // 断开后自动再请求一次（只补缺的）；这一次也连不上（连同请求本身的一次重试）才显示失败
    let auto = 0;
    for (let t = 0; t < 60 && !(await p.$('.study-card .all-sents .retry-gen')); t++) {
      const n = await p.evaluate(w => { let n = 0; for (const r of window.__sx) if (!r.used && new RegExp('^\\d+\\. ' + w + '(?: — | \\(|$)', 'm').test(r.body)) { r.used = true; r.fail(); n++; } return n; }, w);
      auto += n; await p.waitForTimeout(250);
    }
    const a3 = await shown(); const why = await p.textContent('.study-card .all-sents').catch(() => '');
    ok('T44 中途断开：自动再请求一次；仍失败时已显示的两句保留，缺的一句提示失败原因并可重试', auto >= 1 && JSON.stringify(a3) === JSON.stringify([s1, s2]) && /例句生成失败：/.test(why) && !!(await p.$('.study-card .all-sents .retry-gen')), JSON.stringify({ auto, a3, why }));
    await p.click('.study-card .all-sents .retry-gen');
    i = await reqFor();
    const body2 = await p.evaluate(i => window.__sx[i].body, i);
    await push(i, `{"items":[{"word":"${w}","s":[{"en":"${s3}","m":"义3","p":"v"},{"en":"${s4}","m":"义4","p":"v"}]}]}`); await p.evaluate(i => window.__sx[i].end(), i);
    await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .s').length === 3 && !document.querySelector('.study-card .gen-wait'), null, { timeout: 10000 }).catch(() => {});
    const a4 = await shown();
    ok('T44 重试只补缺的句子（请求里带上已有的两句），补上后共 3 句，前两句顺序不变', JSON.stringify(a4) === JSON.stringify([s1, s2, s3]) && body2.includes(s1) && body2.includes(s2) && /\(write [1-3] sentences\)/.test(body2), JSON.stringify({ a4, body2: body2.slice(-300) }));
    ok('T44 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T44c 逐句显示时不逐句请求译文（R55-2）：例句收起时 3 句流式到达也不请求翻译；点开哪句只翻译那一句
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { showZh: true } });
    await p.addInitScript(() => {
      const of = window.fetch; window.__sx = [];
      window.fetch = (u, o) => {
        const body = typeof o?.body === 'string' ? o.body : '';
        if (!/\/functions\/v1\/ai-proxy\/p\//.test(String(u)) || !/"stream":true/.test(body) || !/example sentences/.test(body)) return of(u, o);
        let ctl; const enc = new TextEncoder();
        const rs = new ReadableStream({ start(c) { ctl = c; } });
        window.__sx.push({ body: JSON.parse(body).messages[1].content, push: t => ctl.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: t } }] }) + '\n\n')), end: () => { ctl.enqueue(enc.encode('data: [DONE]\n\n')); ctl.close(); } });
        return Promise.resolve(new Response(rs, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      };
    });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    const w = (await p.textContent('.study-card .w')).trim();
    await p.waitForFunction(w => window.__sx.some(r => new RegExp('^\\d+\\. ' + w + '(?: — | \\(|$)', 'm').test(r.body)), w, { timeout: 15000 });
    const i = await p.evaluate(w => window.__sx.findIndex(r => new RegExp('^\\d+\\. ' + w + '(?: — | \\(|$)', 'm').test(r.body)), w);
    const S = [`I want to ${w} it now.`, `We can ${w} this today.`, `They will ${w} that again.`];
    for (let k = 0; k < 3; k++) {
      await p.evaluate(([i, t]) => window.__sx[i].push(t), [i, (k ? ',' : `{"items":[{"word":"${w}","s":[`) + `{"en":"${S[k]}","m":"义${k}","p":"v"}`]);
      await p.waitForFunction(n => document.querySelectorAll('.study-card .all-sents .s').length === n, k + 1, { timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(400);
    }
    const tr0 = (st.trCalls || 0) + (st.mtCalls || 0);
    await p.evaluate(i => { window.__sx[i].push(']}]}'); window.__sx[i].end(); }, i);
    await p.waitForFunction(() => !document.querySelector('.study-card .gen-wait'), null, { timeout: 10000 }).catch(() => {});
    await p.waitForTimeout(500);
    const tr1 = (st.trCalls || 0) + (st.mtCalls || 0);
    await p.click('.study-card .all-sents .s:nth-child(2) .s-eye');
    await p.waitForFunction(() => /译：/.test(document.querySelector('.study-card .all-sents .s:nth-child(2) .s-zh')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
    const tr2 = (st.trCalls || 0) + (st.mtCalls || 0);
    const zh2 = await p.textContent('.study-card .all-sents .s:nth-child(2) .s-zh').catch(() => '');
    ok('T44c 例句流式逐句到达（3 句）：不逐句请求翻译，后台一次翻好（例句收起也翻，12-19 创始人）；点开第 2 句马上显示、不再请求', tr0 <= 1 && tr1 === 1 && tr2 === 1 && /^译：/.test(zh2), JSON.stringify({ tr0, tr1, tr2, zh2 }));
    ok('T44c 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T44d 新设备首次打开（本机没有 AI 设置）：设置读到之前按默认服务商请求、得到「未设置 API 密钥」；读到后正在显示的卡片自动恢复（R55-4）
  { const { c, p, st } = await ctx({ items: base([], 1), noKey: true, settings: { showZh: false } });
    st.sb.aiKey('a@test', 'claude', 'sk-ant-test-server-key'); st.sb.ai.prefs[UID] = { ...(st.sb.ai.prefs[UID] || {}), provider: 'claude' };
    st.sb.aiRoute = async r => {
      const body = JSON.parse(r.request().postData()); const u = body.messages[0].content;
      const words = [...u.matchAll(/^\d+\. (.+?)(?: — | \(|$)/gm)].map(m => m[1].trim());
      const items = words.map(w => ({ word: w, s: TPL.map((t, i) => ({ en: t.replace('{w}', w), m: `义${i + 1}`, p: 'v' })) }));
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ items }) }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }) });
    };
    let slow = true; // 读取 AI 设置的两个请求晚 3 秒才回来
    await c.route(/\/rest\/v1\/(ai_prefs|rpc\/ai_key_status)/, async r => { if (slow) await new Promise(f => setTimeout(f, 3000)); return r.fallback(); });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .w');
    await p.waitForFunction(() => /未设置 API 密钥/.test(document.querySelector('.study-card .all-sents')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
    const t0 = (await p.textContent('.study-card .all-sents')).replace(/\s+/g, ' ');
    await p.waitForFunction(() => document.querySelectorAll('.study-card .all-sents .s').length >= 3, null, { timeout: 15000 }).catch(() => {});
    const n = (await p.$$('.study-card .all-sents .s')).length; const t1 = (await p.textContent('.study-card .all-sents')).replace(/\s+/g, ' ');
    ok('T44d 新设备：设置读到前显示「未设置 API 密钥」，读到后不用点重试，自动出 3 句例句', /未设置 API 密钥/.test(t0) && n === 3 && !/未设置/.test(t1), JSON.stringify({ t0: t0.slice(0, 80), n, t1: t1.slice(0, 80) }));
    ok('T44d 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T70 单词本书签（R55-D2）：同一个词有两张卡时，点一次两张都移出、按钮变回「加入」；提示条在查词弹层之上（R55-10）
  { const { c, p, st } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' }), item('card', 'vocab_apple', { type: 'flash', q: 'apple', a: 'x', deckId: 'vocabulary-book', order: 1 }), item('card', 'c_apple2', { type: 'flash', q: 'Apple', a: 'y', deckId: 'vocabulary-book', order: 2 })], 1), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/word/apple'); await p.waitForSelector('#w-vb.on', { timeout: 15000 });
    await p.click('#w-vb'); await p.waitForTimeout(300);
    const r = await p.evaluate(() => ({ on: document.querySelector('#w-vb').classList.contains('on'), label: document.querySelector('#w-vb').getAttribute('aria-label'), toast: document.querySelector('#toast').textContent }));
    await p.waitForTimeout(800);
    await p.goto(BASE + '#/books'); await p.waitForTimeout(800);
    const vbText = await p.textContent('#view');
    ok('T70 同一个词有两张卡：点一次书签都移出，按钮变回「加入单词本」，单词本里没有这个词了', !r.on && r.label === '加入单词本' && r.toast === '已移出单词本' && !/apple/i.test(vbText.replace(/单词本/g, '')), JSON.stringify({ r, vbText: vbText.slice(0, 120) }));
    const z = await p.evaluate(() => { const m = document.createElement('div'); m.className = 'wsheet-mask'; document.body.appendChild(m); const a = +getComputedStyle(document.querySelector('#toast')).zIndex, b = +getComputedStyle(m).zIndex; m.remove(); return { a, b }; });
    ok('T70 提示条叠在查词弹层上面（R55-10）', z.a > z.b, JSON.stringify(z));
    ok('T70 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T71 学习中长按查词 →「查看完整卡片」→ 左上角返回：回到学习中的同一张卡（R55-11）；从单词本打开的照旧回单词本
  { const { c, p } = await ctx({ items: base([], 3), settings: { showZh: false } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s'); await p.waitForTimeout(300);
    await p.click('#st-next'); await p.waitForTimeout(600); await p.waitForSelector('.study-card .all-sents .s .tk');
    const w0 = (await p.textContent('.study-card .w')).trim(), m0 = await p.textContent('.meta-row');
    const bb = await p.evaluate(w => { const t = [...document.querySelectorAll('.study-card .all-sents .s:nth-child(1) .tk')].find(x => x.textContent.trim().toLowerCase() === w.toLowerCase()); const r = t.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }, w0);
    await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down(); await p.waitForTimeout(600); await p.mouse.up();
    await p.waitForSelector('.wsheet .sheet-more', { timeout: 3000 }); await p.waitForTimeout(200);
    await p.click('.wsheet .sheet-more'); await p.waitForSelector('#w-vb', { timeout: 8000 }); await p.waitForTimeout(300);
    await p.click('#back'); await p.waitForSelector('.study-card .w', { timeout: 8000 }); await p.waitForTimeout(400);
    const r = { hash: await p.evaluate(() => location.hash), w: (await p.textContent('.study-card .w')).trim(), m: await p.textContent('.meta-row') };
    ok('T71 学习中查看完整卡片后按左上角返回：回到学习，还是刚才那张卡', /^#\/learn/.test(r.hash) && r.w === w0 && r.m === m0, JSON.stringify({ r, w0, m0 }));
    await p.goto(BASE + '#/books'); await p.waitForTimeout(500); await p.goto(BASE + '#/word/apple'); await p.waitForSelector('#w-vb'); await p.click('#back'); await p.waitForTimeout(500);
    ok('T71 从单词本或直接打开的完整卡片：返回到单词本', (await p.evaluate(() => location.hash)) === '#/books');
    ok('T71 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T72 练习题题目句：不放喇叭，点句子朗读整句（R55-12，设计师定）
  { const { c, p } = await ctx({ items: base([], 3), settings: { showZh: false } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s'); await p.waitForTimeout(300);
    await p.click('#st-skip'); await p.click('.menu button:has-text("跳过"), .confirm button:has-text("跳过"), button:text-is("跳过")'); await p.waitForSelector('.sent-card .sent-en', { timeout: 15000 }); await p.waitForTimeout(400);
    await p.evaluate(() => { window.__said = []; speechSynthesis.speak = u => window.__said.push(u.text); });
    const en = (await p.textContent('.sent-card .sent-en')).trim();
    await p.click('.sent-card .sent-en'); await p.waitForTimeout(200);
    const r = await p.evaluate(() => ({ said: window.__said, btn: !!document.querySelector('.sent-card #say-s, .sent-card .say-btn'), spk: /🔊/.test(document.querySelector('.sent-card').textContent) }));
    ok('T72 题目句没有喇叭；点句子朗读整句', !r.btn && !r.spk && r.said.length === 1 && r.said[0] === en, JSON.stringify({ r, en }));
    ok('T72 题目句前面有播放点（卡片 v3）', !!(await p.$('.sent-card .sent-en > .pdot')));
    await p.waitForSelector('#qbox button[data-g]', { timeout: 20000 }); await p.click('#qbox button[data-g="3"]'); await p.waitForSelector('#next');
    const mf = await p.evaluate(() => document.querySelector('#reveal .mean-first')?.textContent || '');
    ok('T72 答题后卡片：释义首行是本句释义（义N），版式和学习段相同', /^义\d$/.test(mf) && !!(await p.$('#reveal .mean-eye')) && !!(await p.$('#reveal .say-w .pdot')), mf);
    ok('T72 答题后卡片：释义眼睛关着时词典释义看不见（#107）', await p.evaluate(() => { const m = document.querySelector('#reveal .mean-more'); return !!m && getComputedStyle(m).display === 'none'; }));
    ok('T72 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T73 学习卡片的悬浮按钮：第一张卡上不可点的「上一个」和「跳过学习」底色不透明，压在正文上时字不会透出来（R55-13）
  { const { c, p } = await ctx({ items: base([], 3), settings: { showZh: false } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s'); await p.waitForTimeout(400);
    const r = await p.evaluate(() => { const f = el => { const cs = getComputedStyle(el); return { op: cs.opacity, bg: cs.backgroundColor }; }; return { prev: f(document.querySelector('#st-prev')), dis: document.querySelector('#st-prev').disabled, skip: f(document.querySelector('#st-skip')) }; });
    const solid = c => !/rgba\(.*,\s*0(\.\d+)?\)$/.test(c.bg) && c.bg !== 'transparent';
    ok('T73 第一张卡：「上一个」不可点但不透明，「跳过学习」底色不透明', r.dis && r.prev.op === '1' && solid(r.prev) && r.skip.op === '1' && solid(r.skip), JSON.stringify(r));
    await c.close(); }

  // T74 例句里的缩写长按查词（R55-15）：It's → it，don't → do，won't → will
  { const S = ["It's an apple on the table.", "I don't want this apple now.", "She won't eat the green apple."];
    const { c, p } = await ctx({ items: base([item('wgs', 'wgs_en_apple', { s: S.map((en, i) => ({ en, m: '苹果' + i, v: 2 })), at: 1 })], 1), settings: { keyMode: 'off', showZh: false } });
    await p.goto(BASE + '#/word/apple'); await p.waitForSelector('.study-card .all-sents .s .tk'); await p.waitForTimeout(500);
    const look = async txt => {
      const box = await p.evaluate(t => { const x = [...document.querySelectorAll('.study-card .all-sents .tk')].find(e => e.textContent.trim() === t); if (!x) return null; const b = x.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, txt);
      if (!box) return { miss: txt };
      await p.mouse.move(box[0], box[1]); await p.mouse.down(); await p.waitForTimeout(600); await p.mouse.up(); await p.waitForTimeout(300);
      const r = await p.evaluate(() => ({ w: document.querySelector('.wsheet .w')?.textContent.trim() || '', none: !!document.querySelector('.wsheet .sheet-none') }));
      await p.mouse.click(200, 40); await p.waitForTimeout(250); return r;
    };
    const r = { its: await look("It's"), dont: await look("don't"), wont: await look("won't") };
    ok('T74 长按缩写查到去掉缩写后的词（It\'s → it、don\'t → do、won\'t → will），不再显示「词库中没有这个词」', !r.its.none && /^it/i.test(r.its.w) && !r.dont.none && /^do/.test(r.dont.w) && !r.wont.none && /^will/.test(r.wont.w), JSON.stringify(r));
    ok('T74 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T75 单词本按语言分开（#65）：日语模式加的词进「日语单词本」（vocab_ja_<写法>，存词键 k）；书读那样只写写法的卡也认得；英语单词本不受影响
  { const items = base([item('wgt', 'wgt_ja', wgt(3000)), item('deck', 'vocabulary-book', { name: '单词本' }), item('card', 'vocab_apple', { type: 'flash', q: 'apple', a: 'x', deckId: 'vocabulary-book', order: 1 }),
      item('deck', 'vocabulary-book-ja', { name: '日语单词本' }), item('card', 'vocab_ja_' + encodeURIComponent('図書館'), { type: 'flash', q: '図書館', a: 'としょかん 图书馆', deckId: 'vocabulary-book-ja', order: 2, from: '书读' })], 1);
    const { c, p } = await ctx({ items, settings: { keyMode: 'off' } });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    await p.goto(BASE + '#/word/' + encodeURIComponent('思う|おもう')); await p.waitForSelector('#w-vb', { timeout: 15000 });
    await p.click('#w-vb'); await p.waitForTimeout(400);
    await p.goto(BASE + '#/word/' + encodeURIComponent('出来る|できる')); await p.waitForSelector('#w-vb'); await p.click('#w-vb'); await p.waitForTimeout(400);
    const all = await idbAll(p);
    const omou = all.find(x => x.id === 'vocab_ja_' + encodeURIComponent('思う')), dekiru = all.find(x => x.id === 'vocab_ja_' + encodeURIComponent('できる'));
    ok('T75 日语模式加入单词本：卡片 vocab_ja_<写法>（习惯写假名的词用假名），在 vocabulary-book-ja 里，存词键；原单词本没多出卡', !!omou && omou.data.deckId === 'vocabulary-book-ja' && omou.data.q === '思う' && omou.data.k === '思う|おもう' && !!dekiru && dekiru.data.q === 'できる' && all.filter(x => x.kind === 'card' && x.data.deckId === 'vocabulary-book' && !x.deleted).length === 1, JSON.stringify({ omou: omou?.data, dekiru: dekiru?.data }));
    await p.goto(BASE + '#/books'); await p.waitForSelector('.vb-row', { timeout: 8000 }).catch(() => {});
    const ja = await p.$$eval('.vb-row .vb-w', a => a.map(x => [...x.childNodes].map(n => n.nodeName === 'RUBY' ? [...n.childNodes].filter(k => k.nodeName !== 'RT').map(k => k.textContent).join('') : n.nodeName === 'RT' ? '' : n.textContent).join('')));
    ok('T75 日语单词本：显示日语单词本里的 3 个词（含书读加的「図書館」），不显示英语的 apple', ja.length === 3 && ja.includes('図書館') && ja.includes('思う') && ja.includes('できる') && !ja.some(x => /apple/.test(x)), JSON.stringify(ja));
    await p.goto(BASE + '#/word/' + encodeURIComponent('図書館|としょかん')); await p.waitForSelector('#w-vb');
    ok('T75 书读加的卡（只有写法）：词卡上书签显示已加入', await p.$eval('#w-vb', b => b.classList.contains('on')));
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'en'));
    await p.goto(BASE + '#/books'); await p.waitForSelector('.vb-row', { timeout: 8000 }).catch(() => {});
    const en = await p.$$eval('.vb-row .vb-w', a => a.map(x => x.textContent));
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ko'));
    await p.goto(BASE + '#/word/' + encodeURIComponent('학교#0')); await p.waitForSelector('#w-vb', { timeout: 15000 }); await p.click('#w-vb'); await p.waitForTimeout(400);
    const all2 = await idbAll(p); const hk = all2.find(x => x.id === 'vocab_ko_' + encodeURIComponent('학교')), dk = all2.find(x => x.id === 'vocabulary-book-ko');
    ok('T75 韩语模式：新建「韩语单词本」（vocabulary-book-ko），卡片 vocab_ko_<谚文>（不带同形号）', !!hk && hk.data.deckId === 'vocabulary-book-ko' && hk.data.q === '학교' && hk.data.k === '학교#0' && dk?.data.name === '韩语单词本', JSON.stringify({ hk: hk?.data, dk: dk?.data }));
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'en'));
    await p.goto(BASE + '#/books'); await p.waitForSelector('.vb-row', { timeout: 8000 }).catch(() => {});
    ok('T75 英语单词本内容和以前一样（只有 apple）', JSON.stringify(en) === '["apple"]', JSON.stringify(en));
    ok('T75 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T76 学习卡片 v3（#90）：释义首行 + 眼睛（全局记住）；播放点；朗读中再点停止；长按 560ms 动效、提前松手朗读、移动取消；旧解析补构词类型
  { const { c, p, st } = await ctx({ items: base([item('wgn', 'wgn_en_satisfy', { root: '', ety: '旧的词源说明', at: 1 })], 3), settings: { showZh: false, showEty: true } });
    st.noteRoot = '拟声词'; st.noteEty = '模拟声音';
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .all-sents .s .tk'); await p.waitForTimeout(500);
    const w = (await p.textContent('.study-card .w')).trim();
    const m0 = await p.evaluate(() => ({ first: document.querySelector('.study-card .mean-first')?.textContent || '', brief: !!document.querySelector('.study-card .mean-first.mean-brief'), hid: document.querySelector('.study-card .mean-more')?.hidden && getComputedStyle(document.querySelector('.study-card .mean-more')).display === 'none', eye: !!document.querySelector('.study-card .mean-eye') }));
    ok('T76 学习段释义栏：首行浓缩释义（带词性）或最常用释义，词典释义默认收起（看不见，#107），右侧有眼睛', !!m0.first && (m0.brief || !/[a-z]+\./.test(m0.first)) && m0.hid === true && m0.eye, JSON.stringify(m0));
    await p.click('.study-card .mean-eye'); await p.waitForTimeout(200);
    const open1 = await p.evaluate(() => !document.querySelector('.study-card .mean-more').hidden && getComputedStyle(document.querySelector('.study-card .mean-more')).display !== 'none' && JSON.parse(localStorage.getItem('wg_settings') || '{}').meanOpen === true);
    await p.click('#st-next'); await p.waitForTimeout(700);
    const open2 = await p.evaluate(() => !document.querySelector('.study-card .mean-more')?.hidden);
    ok('T76 点释义眼睛：展开词典释义并记住，翻到下一张仍展开', open1 && open2, JSON.stringify({ open1, open2 }));
    await p.click('#st-prev'); await p.waitForTimeout(700);
    const dots = await p.evaluate(() => ({ w: !!document.querySelector('.study-card .say-w .pdot'), s: [...document.querySelectorAll('.study-card .s-txt')].every(x => x.firstElementChild?.classList.contains('pdot')), n: document.querySelectorAll('.study-card .s-txt').length }));
    ok('T76 大单词和每句例句前面都有播放点', dots.w && dots.s && dots.n === 3, JSON.stringify(dots));
    // 朗读：点播放点读，朗读中变暂停，再点停止
    await p.evaluate(() => { window.__said = []; window.__cancel = 0; speechSynthesis.speak = u => window.__said.push(u.text); const oc = speechSynthesis.cancel.bind(speechSynthesis); speechSynthesis.cancel = () => { window.__cancel++; oc(); }; });
    await p.click('.study-card .all-sents .s:nth-child(2) .pdot'); await p.waitForTimeout(150);
    const r1 = await p.evaluate(() => ({ said: window.__said.slice(), spk: document.querySelector('.study-card .all-sents .s:nth-child(2) .s-txt').classList.contains('speaking'), pause: getComputedStyle(document.querySelector('.study-card .all-sents .s:nth-child(2) .pd-pause')).display }));
    await p.click('.study-card .all-sents .s:nth-child(2) .pdot'); await p.waitForTimeout(150);
    const r2 = await p.evaluate(() => ({ said: window.__said.length, spk: document.querySelector('.study-card .all-sents .s:nth-child(2) .s-txt').classList.contains('speaking') }));
    ok('T76 点播放点朗读这一句，播放点变暂停；再点一次停止', r1.said.length === 1 && r1.spk && r1.pause !== 'none' && r2.said === 1 && !r2.spk, JSON.stringify({ r1, r2 }));
    // 长按：按住 300ms 时正在缩小、还没弹卡片；按满 560ms 弹出
    const box = await p.evaluate(w => { const t = [...document.querySelectorAll('.study-card .all-sents .s:nth-child(1) .tk')].find(x => x.textContent.trim().toLowerCase() === w); const b = t.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, w);
    await p.mouse.move(box[0], box[1]); await p.mouse.down(); await p.waitForTimeout(300);
    const mid = await p.evaluate(() => ({ pressing: !!document.querySelector('.tk.pressing'), sheet: !!document.querySelector('.wsheet') }));
    await p.waitForTimeout(400); await p.mouse.up(); await p.waitForTimeout(400);
    const end = await p.evaluate(() => ({ sheet: !!document.querySelector('.wsheet'), sel: !!document.querySelector('.tk.sel') }));
    ok('T76 长按：按住 300ms 正在缩小、还没弹出；按满后弹出小卡片并选中', mid.pressing && !mid.sheet && end.sheet && end.sel, JSON.stringify({ mid, end }));
    await p.mouse.click(200, 40); await p.waitForTimeout(300);
    ok('T76 点遮罩关闭（滑出后移除）', !(await p.$('.wsheet')) && !(await p.$('.wsheet-mask')));
    await p.waitForTimeout(300); await p.evaluate(() => { window.__said = []; });
    await p.mouse.move(box[0], box[1]); await p.mouse.down(); await p.waitForTimeout(250); await p.mouse.up(); await p.waitForTimeout(300);
    const short = await p.evaluate(() => ({ said: window.__said.length, sheet: !!document.querySelector('.wsheet'), pressing: !!document.querySelector('.tk.pressing') }));
    ok('T76 不到 560ms 松手：不弹卡片，朗读整句，单词复原', short.said === 1 && !short.sheet && !short.pressing, JSON.stringify(short));
    await p.evaluate(() => { window.__said = []; speechSynthesis.cancel(); document.querySelectorAll('.speaking').forEach(x => x.classList.remove('speaking')); });
    await p.mouse.move(box[0], box[1]); await p.mouse.down(); await p.waitForTimeout(100); await p.mouse.move(box[0] + 30, box[1] + 2, { steps: 3 }); await p.waitForTimeout(600); await p.mouse.up(); await p.waitForTimeout(300);
    const moved = await p.evaluate(() => ({ said: window.__said.length, sheet: !!document.querySelector('.wsheet') }));
    ok('T76 按住时手指移动超过 10px：取消，不弹卡片也不朗读', moved.said === 0 && !moved.sheet, JSON.stringify(moved));
    // 旧解析（root 为空）重新生成，首行写构词类型
    await p.goto(BASE + '#/word/satisfy'); await p.waitForSelector('.study-card .ws-ety .ety-root', { timeout: 15000 }).catch(() => {});
    const ety = await p.evaluate(() => ({ root: document.querySelector('.study-card .ety-root')?.textContent || '', eye: !!document.querySelector('.study-card .ety-eye') }));
    ok('T76 1.05 的旧解析拆不出词根：重新生成一次，首行写构词类型（拟声词）并有眼睛', ety.root === '拟声词' && ety.eye && st.noteCalls >= 1, JSON.stringify({ ety, calls: st.noteCalls }));
    ok('T76 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T77 小狗主页（#106）：结构和海鸥一样（顶区词汇量 → 当前词库白卡片 → 待复习 / 今日新词 + 开始学习 / 复习），只换配色和插画；小狗在菜单按钮左边
  for (const [skin, theme] of [['gull', 'light'], ['gull', 'dark']]) { // #138 小狗暂停，只测海鸥
    const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off', skin, theme } });
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 844 }); await p.goto(BASE); await p.waitForSelector('.est-card'); await p.waitForTimeout(400);
      const r = await p.evaluate(() => { const R = s => document.querySelector(s).getBoundingClientRect(); const y = s => R(s).top; const m = document.querySelector('.est-mascot'); const on = !!m && getComputedStyle(m).display !== 'none'; const mr = on ? m.getBoundingClientRect() : null, b = R('#menu-btn');
        return { est: y('.est-card'), go: y('.go-card'), book: y('.book-card'), mascot: on, left: on ? mr.right <= b.left + 2 && mr.bottom > b.top && mr.top < b.bottom : null, goBg: getComputedStyle(document.querySelector('.go-card')).backgroundColor, bookBg: getComputedStyle(document.querySelector('.book-card')).backgroundColor, tiles: [...document.querySelectorAll('.big-stats:not(.round-line) span')].map(s => getComputedStyle(s).backgroundColor), sw: document.documentElement.scrollWidth, iw: innerWidth }; });
      const card = theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(11, 45, 107)';
      const same = r.est < r.book && r.book < r.go && r.goBg === card && r.bookBg === card && r.tiles.length === 2 && r.tiles[0] !== r.tiles[1] && r.sw <= r.iw;
      if (skin === 'dog') ok(`T77 小狗 ${theme} ${width} 宽：顶区 → 当前词库白卡片 → 待复习 / 今日新词色块和按钮（同海鸥）；小狗在菜单按钮左边；不出现横向滚动`, same && r.mascot && r.left, JSON.stringify(r));
      else ok(`T77 海鸥 ${theme} ${width} 宽：主页结构不变，没有小狗插画`, same && !r.mascot, JSON.stringify(r));
      if (width === 390) await p.screenshot({ path: `/tmp/wordgo-home-${skin}-${theme}.png` });
    }
    ok(`T77 ${skin} ${theme} 没有脚本错误`, !p.errors.length, p.errors.join(';'));
    await c.close(); }

  // T78 主页数字可点开清单（#95）：底部拉出列表弹层、数量和主页一致、点行显示释义、下滑或点遮罩关闭不跳转；词汇量分段清单；点「每轮」直接改
  { const now = Date.now();
    const { c, p } = await ctx({ items: base([item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: now, due: 1 }), item('wgw', 'wgw_en_water', { n: 1, iv: 3, ef: 2.5, lap: 0, first: 1, due: now + 5 * 86400000 })], 3), settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
    const num = k => p.$eval(`[data-list="${k}"] b`, e => +e.textContent);
    const openList = async k => { await p.click(`[data-list="${k}"]`); await p.waitForSelector('.lsheet'); await p.waitForTimeout(350); return p.evaluate(() => ({ n: document.querySelectorAll('.lsheet .lrow').length, head: document.querySelector('.lsheet .vb-head').textContent, words: [...document.querySelectorAll('.lsheet .lrow')].map(r => r.dataset.w) })); };
    const closeMask = async () => { await p.mouse.click(195, 40); await p.waitForTimeout(300); return !(await p.$('.lsheet')); };
    const hash0 = await p.evaluate(() => location.hash);
    const due = await openList('due');
    ok('T78 点「待复习」：底部拉出清单，词和数量与主页一致', due.n === await num('due') && due.words.includes('apple') && /待复习/.test(due.head), JSON.stringify(due));
    await p.click('.lsheet .lrow'); const opened = await p.$eval('.lsheet .lrow', r => r.classList.contains('open') && getComputedStyle(r.querySelector('.vb-m span')).visibility === 'visible');
    ok('T78 点清单的一行显示释义（只看，不跳转）', opened && await p.evaluate(() => location.hash) === hash0, '');
    ok('T78 点遮罩关闭清单，留在主页', await closeMask() && await p.evaluate(() => location.hash) === hash0 && !!(await p.$('.est-card')), '');
    const fresh = await openList('fresh'); await closeMask();
    ok('T78 点「今日新词」：数量一致', fresh.n === await num('fresh') && fresh.words.includes('apple') && !fresh.words.includes('water'), JSON.stringify(fresh));
    for (const k of ['learning', 'mastered']) { const r = await openList(k); const n = await num(k); ok(`T78 点「${k === 'learning' ? '学习中' : '已掌握'}」：数量一致`, r.n === n || (n > 200 && r.n === 200), `${r.n}/${n}`); await closeMask(); }
    // 几千个词：分批画，先画 200 行，滑到底再加
    const t0 = Date.now(); const left = await openList('left'); const ms = Date.now() - t0; const nLeft = await num('left');
    const head = await p.$eval('.lsheet .vb-head', e => e.textContent);
    await p.$eval('.ls-body', e => { e.scrollTop = e.scrollHeight; }); await p.waitForTimeout(200);
    const more = await p.$$eval('.lsheet .lrow', r => r.length);
    ok('T78 「未学习」几千个词：标题数和主页一致，先画 200 行，滑到底再加载，打开不卡', nLeft > 1000 && head.includes(`${nLeft} 个单词`) && left.n === 200 && more === 400 && ms < 3000, `${nLeft} ${left.n} ${more} ${ms}ms`);
    // 下滑关闭（真实触摸）
    const cdp = await c.newCDPSession(p);
    const tp = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195, y }] });
    const top = await p.$eval('.lsheet', e => e.getBoundingClientRect().top + 8);
    await tp('touchStart', top); for (let d = 20; d <= 160; d += 20) await tp('touchMove', top + d); await tp('touchEnd'); await p.waitForTimeout(350);
    ok('T78 从顶部向下滑关闭清单', !(await p.$('.lsheet')) && !(await p.$('.wsheet-out')), '');
    await p.click('[data-list="left"]'); await p.waitForSelector('.lsheet'); await p.waitForTimeout(350);
    await tp('touchStart', top); await tp('touchMove', top + 30); await tp('touchEnd'); await p.waitForTimeout(350);
    ok('T78 只下滑一点：弹回，不关闭', !!(await p.$('.lsheet')) && await p.$eval('.lsheet', e => e.style.transform === ''), '');
    await closeMask();
    // 词汇量：分段清单
    for (const W of [390, 320]) {
      await p.setViewportSize({ width: W, height: 780 }); await p.waitForTimeout(100);
      await p.click('[data-list="vocab"]'); await p.waitForSelector('.lsheet .band-row'); await p.waitForTimeout(400);
      const r = await p.evaluate(() => { const sh = document.querySelector('.ls-body').getBoundingClientRect(); const rows = [...document.querySelectorAll('.lsheet .band-row:not(.band-th)')];
        return { n: rows.length, txt: rows.slice(0, 2).map(x => x.textContent), maxH: Math.max(...rows.map(x => x.getBoundingClientRect().height)), lineH: Math.max(...rows.flatMap(x => [...x.children].map(c => c.getBoundingClientRect().height))), wRatio: rows[0].getBoundingClientRect().width / sh.width, words: document.querySelectorAll('.lsheet .lrow').length, sw: document.documentElement.scrollWidth, iw: innerWidth }; });
      ok(`T78 ${W} 宽「词汇量」分段清单：每段一行（名次段、认识率、约多少个）、不折行、占满宽度，不展开单词（#107）`, r.n > 3 && /^1–[\d,]+\d+%约 [\d,]+ 个$/.test(r.txt[0]) && r.maxH < 50 && r.lineH < 26 && r.wRatio > 0.95 && r.words === 0 && r.sw <= r.iw, JSON.stringify(r));
      await closeMask();
    }
    await p.setViewportSize({ width: 390, height: 780 });
    // 每轮：直接改，学习计划一致
    await p.click('#round-edit'); await p.waitForSelector('.menu button[data-i]');
    await p.click('.menu button[data-i="3"]'); await p.waitForTimeout(300);
    const r1 = await p.$eval('#round-edit b', e => e.textContent);
    await p.goto(BASE + '#/plan'); await p.waitForSelector('#pl-round'); const on = await p.$eval('#pl-round button.on', e => e.dataset.v);
    ok('T78 点「每轮」直接改成 30，主页和学习计划一致', r1 === '30' && on === '30', `${r1} ${on}`);
    ok('T78 没有脚本错误', !p.errors.length, p.errors.join(';'));
    await c.close(); }

  // T79 日语「选择读音」题型（#96）：看写法选读音；作答前题目句里目标词不显示假名；四个读音各不相同、只有一个正确；纯假名词不出；英语设置里没有这个题型
  { const W = '思う|おもう';
    const { c, p, st } = await ctx({ items: base([item('wgt', 'wgt_ja', wgt(3000)), item('wgconf', 'wgconf_ja', { maxExtra: 3, book: 'jlpt:n5' }), item('wgw', 'wgw_ja_' + W, { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 })], 1).map(x => x.id === 'wgconf' ? { ...x, data: { ...x.data, qtypes: { choice: false, rate: false, reading: true } } } : x), settings: { autoSay: true } });
    await p.addInitScript(() => { window.__said = []; speechSynthesis.speak = u => window.__said.push(u.text); });
    st.sentFn = u => ({ items: [...u.matchAll(/\[id: (.+?)\]/g)].map(m => ({ word: m[1], s: ['私はそう思います。', '明日は雨だと思う。', 'それはいいと思いました。', '母も同じことを思った。', '友達もそう思っています。'].map(t => ({ t, m: '想', p: 'v' })) })) });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    await p.goto(BASE + '#/review'); await toQuiz(p);
    await p.waitForSelector('.sent-card .sent-en .tk', { timeout: 60000 }); await p.waitForSelector('#qbox .opt'); await p.waitForTimeout(300); // 等例句到了再看题（例句生成完会换题面）
    const q = await p.evaluate(() => ({ head: document.querySelector('#qbox .q-head')?.textContent, opts: [...document.querySelectorAll('#qbox .opt span:last-child')].map(x => x.textContent),
      rtHidden: [...document.querySelectorAll('.sent-card .sent-en b rt')].every(r => getComputedStyle(r).visibility === 'hidden'), nRt: document.querySelectorAll('.sent-card .sent-en b rt').length }));
    ok('T79 日语汉字词出「选择读音」：题目写「思う」，四个读音各不相同、只有一个是おもう，都是平假名', q.head === '思う' && q.opts.length === 4 && new Set(q.opts).size === 4 && q.opts.filter(x => x === 'おもう').length === 1 && q.opts.every(x => /^[ぁ-ゖ]+$/.test(x)) && q.opts.every(x => x.endsWith('う')), JSON.stringify(q)); // 干扰项不带「ー」、保留送假名（#101）
    ok('T79 作答前题目句里目标词的假名注音看不到', q.nRt > 0 && q.rtHidden, JSON.stringify(q));
    await p.click('.sent-card .sent-en'); await p.waitForTimeout(100);
    const said0 = await p.evaluate(() => window.__said.slice());
    ok('T79 开了自动朗读：读音题作答前不朗读，点题目句子也不读（读出来就是答案）', said0.length === 0, JSON.stringify(said0));
    await p.click('#qbox .opt:has-text("おもう")'); await p.waitForTimeout(560);
    const fb = await p.evaluate(() => { const b = document.querySelector('#qbox .opt.ok-pick'); const f = b?.querySelector('.fill'); return b && { txt: b.textContent, fill: f && getComputedStyle(f).backgroundColor, fillT: f && getComputedStyle(f).transform, white: b.classList.contains('okw'), ck: !!b.querySelector('.ck path'), ckOff: b.querySelector('.ck path') && getComputedStyle(b.querySelector('.ck path')).strokeDashoffset, dim: document.querySelectorAll('#qbox .opt.dim2').length, sent: !!document.querySelector('.sent-card'), vib: window.__vib }; });
    ok('T87 选对（读音题）：绿色从点的位置铺开、文字变白、勾号画完、其他选项变淡；反馈放完才换题（#128）', fb && /おもう/.test(fb.txt) && fb.fill === 'rgb(31, 169, 113)' && fb.white && fb.ck && parseFloat(fb.ckOff) < 1 && fb.dim === 3 && fb.sent, JSON.stringify(fb));
    await p.waitForTimeout(1100);
    const after = await p.evaluate(() => ({ card: !!document.querySelector('#reveal .word-card'), next: !!document.querySelector('#next'), done: !!document.querySelector('.done-big') }));
    const prog = (await idbAll(p)).find(x => x.id === 'wgw_ja_' + W)?.data;
    ok('T79 答对（读音题）：不出单词卡，直接进下一题（这里只有一题 → 本轮完成），复习间隔照常推进（#127）', !after.card && !after.next && after.done && prog.iv > 1, JSON.stringify({ after, prog }));
    const said1 = await p.evaluate(() => window.__said.slice());
    ok('T79 作答后按设置自动朗读题目句', said1.length === 1 && /思/.test(said1[0]), JSON.stringify(said1));
    // 纯假名词、写法和读音相同的词不出这种题
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('input[data-q]');
    const jaQ = await p.$$eval('input[data-q]', a => a.map(x => x.dataset.q));
    const jaN = await p.$$eval('label:has(input[data-q]) span', a => a.map(x => x.textContent));
    await p.evaluate(() => localStorage.setItem('wg_lang', 'en')); await p.goto(BASE + 'tests/blank.html'); await p.goto(BASE + '#/settings/study'); await p.waitForSelector('input[data-q]');
    const enQ = await p.$$eval('input[data-q]', a => a.map(x => x.dataset.q));
    { const names = { ja: jaN, en: await p.$$eval('label:has(input[data-q]) span', a => a.map(x => x.textContent)) };
      ok('T86 题型名改成一看就懂的说法（#110）：选择释义、选择读音（日语）、判断是否认识；下面没有说明小字', names.ja.join() === '选择释义,选择读音,判断是否认识' && names.en.join() === '选择释义,判断是否认识' && !(await p.$('label:has(input[data-q]) .muted')), JSON.stringify(names)); }
    ok('T79 日语题型设置里有「选择读音」，英语没有', jaQ.includes('reading') && !enQ.includes('reading') && enQ.includes('choice'), JSON.stringify({ jaQ, enQ }));
    // 英语设置里改题型不会把日语的「选择读音」开关冲掉
    await p.click('label:has(input[data-q="choice"])'); await p.waitForTimeout(200);
    const qt = (await idbAll(p)).find(x => x.id === 'wgconf')?.data.qtypes;
    ok('T79 英语改题型后日语的「选择读音」设置保留', qt.reading === true && qt.choice === true, JSON.stringify(qt));
    ok('T79 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T79c 只写假名的词（词库 hz="-"，如 丈|だけ）：词头只显示假名、不注汉字、不显示汉字构成、不出读音题
  { const W = '丈|だけ';
    const { c, p, st } = await ctx({ items: base([item('wgt', 'wgt_ja', wgt(3000)), item('wgconf', 'wgconf_ja', { maxExtra: 3 }), item('wgw', 'wgw_ja_' + W, { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 })], 1).map(x => x.id === 'wgconf' ? { ...x, data: { ...x.data, qtypes: { choice: false, rate: true, reading: true } } } : x) });
    await p.route('**/wordgo/data/ja.json*', async r => { const res = await r.fetch(); const j = await res.json(); const ci = j.cols.indexOf('hz'); for (const row of j.rows) if (row[0] === W) row[ci] = '-'; await r.fulfill({ response: res, body: JSON.stringify(j) }); });
    st.sentFn = u => ({ items: [...u.matchAll(/\[id: (.+?)\]/g)].map(m => ({ word: m[1], s: ['これだけです。', '少しだけ食べた。', '私だけが行く。', '一つだけ買った。'].map(t => ({ t, m: '只', p: 'part' })) })) });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    await p.goto(BASE + '#/word/' + encodeURIComponent(W)); await p.waitForSelector('.word-card .w');
    const head = await p.evaluate(() => ({ html: document.querySelector('.word-card .w').innerHTML, txt: document.querySelector('.word-card .w').textContent, kanji: !!document.querySelector('.ws-kanji') }));
    ok('T79c 词头只显示「だけ」，不注汉字，不显示汉字构成', head.txt.trim() === 'だけ' && !/ruby|丈/.test(head.html) && !head.kanji, JSON.stringify(head));
    await p.goto(BASE + '#/review'); await toQuiz(p); await p.waitForSelector('#qbox button', { timeout: 60000 });
    ok('T79c 不出读音题', !(await p.$('#qbox .q-head')), '');
    ok('T79c 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T79b 纯假名词不出「选择读音」，换成其他题型
  { const W = 'いる|いる';
    const { c, p, st } = await ctx({ items: base([item('wgt', 'wgt_ja', wgt(3000)), item('wgconf', 'wgconf_ja', { maxExtra: 3, book: 'jlpt:n5' }), item('wgw', 'wgw_ja_' + W, { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 })], 1).map(x => x.id === 'wgconf' ? { ...x, data: { ...x.data, qtypes: { choice: false, rate: true, reading: true } } } : x) });
    st.sentFn = u => ({ items: [...u.matchAll(/\[id: (.+?)\]/g)].map(m => ({ word: m[1], s: ['私は家にいる。', '猫がいる。', '母は部屋にいました。', '友達もいた。'].map(t => ({ t, m: '在', p: 'v' })) })) });
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    await p.goto(BASE + '#/review'); await toQuiz(p); await p.waitForSelector('#qbox button', { timeout: 60000 });
    ok('T79 纯假名词（いる）不出「选择读音」', !(await p.$('#qbox .q-head')) && !!(await p.$('#qbox button[data-g]')), '');
    await c.close(); }

  // T81 一次操作只响一声（R100-1）：手机触摸点学习段「下一个」、刷题段「认识」「下一题」，按下反馈不再加点击音（#109 起是 880Hz 起的三角波），只有 App 自己的翻页音或结果音
  { const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off', soundVolume: 30 }, mobile: 390 });
    await p.addInitScript(() => { window.__f = []; const O = (window.AudioContext || window.webkitAudioContext).prototype; const co = O.createOscillator; O.createOscillator = function () { const o = co.call(this); const sv = o.frequency.setValueAtTime.bind(o.frequency); o.frequency.setValueAtTime = (f, t) => { window.__f.push(f); return sv(f, t); }; return o; }; });
    const cdp = await c.newCDPSession(p);
    const tap = async sel => { const b = await p.$eval(sel, e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }); await p.evaluate(() => { window.__f = []; });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b[0], y: b[1], id: 1 }] }); await p.waitForTimeout(60); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(400); return p.evaluate(() => window.__f.slice()); };
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#st-next');
    const f1 = await tap('#st-next');
    ok('T81 点「下一个」不出声（#128 起翻页不出声）', f1.length === 0, JSON.stringify(f1));
    while (await p.$('#st-next')) { await p.click('#st-next'); await p.waitForTimeout(30); }
    await p.waitForSelector('#qbox button[data-g="3"]');
    const f2 = await tap('#qbox button[data-g="3"]');
    ok('T81 点「认识」只响答对音', f2.length >= 1 && !f2.includes(880), JSON.stringify(f2));
    await p.waitForSelector('#next'); const f3 = await tap('#next');
    ok('T81 点「下一题」不出声（#128 起翻页不出声）', f3.length === 0, JSON.stringify(f3));
    ok('T81 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }

  // T83 主页能点的地方都有按下反馈（#112）：数字块、每轮、词汇量、词库名按卡片类（缩到 98% + 变色），底部标签按图标类；按住时有可见变化
  { const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.waitForTimeout(400);
    const types = await p.evaluate(() => Object.fromEntries([['due', '[data-list="due"]'], ['fresh', '[data-list="fresh"]'], ['total', '[data-list="total"]'], ['round', '#round-edit'], ['vocab', '[data-list="vocab"]'], ['book', '.book-name a'], ['tab', '#tabs a']].map(([k, s]) => [k, document.querySelector(s)?.dataset.press || null])));
    ok('T83 主页数字块、每轮、词汇量、词库名是卡片类，底部标签是图标类', ['due', 'fresh', 'total', 'round', 'vocab', 'book'].every(k => types[k] === 'card') && types.tab === 'icon', JSON.stringify(types));
    const cdp = await c.newCDPSession(p);
    const held = async sel => { const b = await p.$eval(sel, e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }); const before = await p.$eval(sel, e => getComputedStyle(e).transform + '|' + getComputedStyle(e).backgroundColor);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b[0], y: b[1], id: 1 }] }); await p.waitForTimeout(150);
      const during = await p.$eval(sel, e => getComputedStyle(e).transform + '|' + getComputedStyle(e).backgroundColor);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }); await p.waitForTimeout(250); return before !== during; };
    const changed = {}; for (const [k, s] of [['due', '[data-list="due"]'], ['total', '[data-list="total"]'], ['round', '#round-edit'], ['book', '.book-name a'], ['tab', '#tabs a']]) changed[k] = await held(s);
    ok('T83 按住时有可见变化（缩放或变色）', Object.values(changed).every(Boolean), JSON.stringify(changed));
    ok('T83 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }

  // T84 新语言首次进入（#104）：欢迎页（两句轮流）→ 4 个问题 → 主页「还未测试」，按回答设词库和每轮；全部跳过用默认；只出现一次；老用户不出
  { const { c, p } = await ctx({ items: [], settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 });
    const h0 = await p.evaluate(() => ({ hash: location.hash, lines: [...document.querySelectorAll('.h-l')].map(x => x.textContent), on: document.querySelector('.h-l.on')?.textContent, tabs: getComputedStyle(document.querySelector('#tabs')).display }));
    await p.screenshot({ path: '/tmp/wordgo-hello-en.png' });
    await p.waitForTimeout(2800); const on2 = await p.$eval('.h-l.on', e => e.textContent);
    ok('T84 英语第一次进入：欢迎页「Hello, English」/「你好，英语」轮流出现，不显示底栏', h0.hash === '#/hello' && h0.lines.join('|') === 'Hello, English|你好，英语' && h0.on === 'Hello, English' && on2 === '你好，英语' && h0.tabs === 'none', JSON.stringify({ h0, on2 }));
    await p.click('#hello-start'); await p.waitForSelector('.onb h2');
    ok('T84 问题一：基础，5 个选项 + 「以后再说」', /英语基础/.test(await p.textContent('.onb h2')) && (await p.$$('.onb-opt:not(.onb-later)')).length === 5 && (await p.$$('.onb-later')).length === 1);
    await p.click('.onb-opt[data-i="3"]'); await p.waitForSelector('.onb h2:has-text("为了")');
    await p.click('.onb-opt[data-i="0"]'); await p.waitForSelector('.onb-exams .chip');
    const exams = await p.$$eval('.onb-exams .chip', a => a.map(x => x.textContent));
    await p.click('.onb-exams .chip:has-text("六级")'); await p.click('.onb-opt[data-i="3"]');
    await p.screenshot({ path: '/tmp/wordgo-onb-q2.png' });
    ok('T84 问题二：多选，选「考试」后展开具体考试', exams.join() === '中考,高考,四级,六级,考研,雅思,托福' && (await p.$$('.onb-opt.on')).length === 2, exams.join());
    await p.click('#onb-next'); await p.waitForSelector('.onb h2:has-text("时间")');
    await p.click('.onb-opt[data-i="2"]'); await p.waitForSelector('.onb h2:has-text("学习阶段")');
    await p.click('.onb-skip'); await p.waitForSelector('.est-card', { timeout: 20000 });
    const home = await p.evaluate(() => ({ est: document.querySelector('.est-card').textContent.replace(/\s+/g, ' '), book: document.querySelector('.book-name').textContent, rec: !!document.querySelector('.rec-tag'), round: document.querySelector('#round-edit b')?.textContent, hash: location.hash, test: !!document.querySelector('.test-word, #test-ask') }));
    const cf = (await idbAll(p)).find(x => x.id === 'wgconf')?.data;
    ok('T84 答完进主页：词汇量「还未测试」、不自动测试；选了六级 → 六级词库，20 分钟 → 每轮 20，标「按你的回答推荐」', /还未测试/.test(home.est) && /开始测试/.test(home.est) && /六级/.test(home.book) && home.rec && home.round === '20' && !home.test && cf.book === 'tag:cet6' && cf.round === 20 && cf.onb?.level === 3 && cf.onb.stage === null, JSON.stringify({ home, cf }));
    await p.reload(); await p.waitForSelector('.est-card'); ok('T84 第二次打开不再出引导', !(await p.$('.hello')) && (await p.evaluate(() => location.hash)) !== '#/hello');
    // 日语第一次：全部跳过 → 默认 N5、每轮 10，不标推荐；英语设置不变
    await p.evaluate(() => localStorage.setItem('wg_lang', 'ja')); await p.goto(BASE + 'tests/blank.html'); await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 });
    const ja = await p.$$eval('.h-l', a => a.map(x => x.textContent));
    await p.click('#hello-start'); await p.waitForSelector('.onb-skip'); await p.click('.onb-skip');
    await p.waitForSelector('.est-card', { timeout: 20000 });
    const all = await idbAll(p); const cj = all.find(x => x.id === 'wgconf_ja')?.data, ce = all.find(x => x.id === 'wgconf')?.data;
    ok('T84 日语：欢迎页「こんにちは、日本語」/「你好，日语」；全部跳过 → N5、每轮 10、不标推荐；英语设置不受影响', ja.join('|') === 'こんにちは、日本語|你好，日语' && cj?.book === 'tag:n5' && cj.round === 10 && cj.onb && !cj.onb.rec && !(await p.$('.rec-tag')) && ce.book === 'tag:cet6', JSON.stringify({ ja, cj, ce: ce?.book }));
    ok('T84 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T84c 日语基础「中级」推荐 N2、「高级」推荐 N1（教研抽查 1.07）
  for (const [i, tag] of [[3, 'tag:n2'], [4, 'tag:n1']]) { const { c, p } = await ctx({ items: [], settings: { keyMode: 'off' } });
    await p.evaluate(() => localStorage.setItem('wg_lang', 'ja')); await p.goto(BASE + 'tests/blank.html'); await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 });
    await p.click('#hello-start'); await p.waitForSelector('.onb-opt'); await p.click(`.onb-opt[data-i="${i}"]`); await p.waitForSelector('.onb h2:has-text("为了")');
    await p.waitForSelector('.onb-skip'); await p.click('.onb-skip');
    await p.waitForSelector('.est-card', { timeout: 20000 });
    const cj = (await idbAll(p)).find(x => x.id === 'wgconf_ja')?.data;
    ok(`T84c 日语基础选「${i === 3 ? '中级' : '高级'}」→ 推荐 ${tag.slice(4).toUpperCase()}`, cj?.book === tag, JSON.stringify(cj?.book));
    await c.close(); }
  // T94 欢迎页三页（#121）：英日韩左右滑、页码点、翻页音+震动、停在哪页 Start 学哪种语言；问题页「以后再说」、右上「跳过」跳过全部
  { const { c, p } = await ctx({ items: [], settings: { keyMode: 'off' }, mobile: 390 });
    await p.addInitScript(() => { window.__vib = []; navigator.vibrate = a => { window.__vib.push(a); return true; }; });
    await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 });
    const st0 = await p.evaluate(() => ({ n: document.querySelectorAll('.hl-pg').length, on: [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on')), txt: document.querySelector('.hl-pg[data-l="en"] .h-l.on')?.textContent, names: [...document.querySelectorAll('.hl-name')].map(x => x.textContent).join(), startTop: document.elementFromPoint(195, document.querySelector('#hello-start').getBoundingClientRect().top + 20)?.id }));
    const one = await p.evaluate(() => { const box = document.querySelector('.hl-pg[data-l="en"] .hello-txt'); const sp = box.querySelector('.h-l'); const r = sp.getBoundingClientRect(); return { fs: getComputedStyle(box).fontSize, h: r.height, w: r.width, vw: innerWidth }; });
    ok('T94 欢迎词单行、统一字号（最宽的「こんにちは、日本語」也放得下）', parseFloat(one.fs) <= 38 && one.h < parseFloat(one.fs) * 1.6 && one.w <= one.vw - 40, JSON.stringify(one));
    ok('T94 三页 英语/日语/韩语，打开停在当前语言（英语）页，Start 在页面层上方能点到', st0.n === 3 && st0.on === 0 && st0.txt === 'Hello, English' && st0.names === 'ENGLISH,日本語,한국어' && st0.startTop === 'hello-start', JSON.stringify(st0));
    const bgs = await p.$$eval('.hl-bg', a => a.map(x => x.style.background));
    ok('T94 三页背景配色各不相同', new Set(bgs).size === 3, bgs.join(' | '));
    const cdp = await c.newCDPSession(p);
    const drag = async (x0, x1, steps = 8) => { const y = 300; await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y, id: 1 }] }); for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / steps, y, id: 1 }] }); await p.waitForTimeout(16); } await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); };
    // 拖一小段（不到 20%、慢）→ 回弹
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 300, id: 1 }] });
    for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 300 - i * 8, y: 300, id: 1 }] }); await p.waitForTimeout(40); }
    const mid = await p.$eval('.hl-pg[data-l="ja"]', e => ({ op: +e.style.opacity, f: e.style.filter, v: e.style.visibility }));
    const midBar = await p.evaluate(() => [document.querySelector('.hl-pill').style.transform, document.querySelector('meta[name="theme-color"]').content]);
    ok('T94 → 模糊淡入：拖动不到一半时页码长条不动，状态栏颜色按比例过渡', midBar[0] === 'translateX(2px)' && !['#1e90ff', '#0b2a6b'].includes(midBar[1].toLowerCase()), JSON.stringify(midBar));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(500);
    const back = await p.evaluate(() => ({ on: [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on')), sfx: (window.__sfx || []).filter(x => x === 'hello-page').length }));
    ok('T94 跟手：拖动时下一页原地模糊淡入（半透明、模糊）；拖得不够松手退回，不翻页、不响翻页音', mid.op > 0 && mid.op < 0.5 && /blur\(/.test(mid.f) && mid.v === 'visible' && back.on === 0 && back.sfx === 0, JSON.stringify({ mid, back }));
    await drag(320, 120); await p.waitForTimeout(800);
    const chime0 = await p.evaluate(() => (window.__sfx || []).filter(x => x === 'hello-chime').length);
    const s1 = await p.evaluate(() => ({ on: [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on')), txt: document.querySelector('.hl-pg[data-l="ja"] .h-l.on')?.textContent, en: document.querySelector('.hl-pg[data-l="en"] .hello-txt').textContent, en2: document.querySelector('.hl-pg[data-l="en"]').style.filter, sfx: (window.__sfx || []).filter(x => x === 'hello-page').length, land: (window.__sfx || []).filter(x => x === 'hello-land').length, vib: window.__vib }));
    await p.screenshot({ path: '/tmp/wordgo-hello-ja.png' });
    await p.waitForTimeout(2800); const chime1 = await p.evaluate(() => (window.__sfx || []).filter(x => x === 'hello-chime').length);
    ok('T94 翻页后第一句欢迎词不响风铃，第二句淡入时响', chime1 === chime0 + 1, JSON.stringify({ chime0, chime1 }));
    ok('T94 左滑翻到日语页：页码第 2 个点亮、日语欢迎词、上一页淡出不留模糊；翻页「呼」一次、震动 18ms、不响落定音（创始人去掉）', s1.on === 1 && s1.land === 0 && s1.txt === 'こんにちは、日本語' && s1.en === '' && s1.en2 === 'none' && s1.sfx === 1 && s1.vib.includes(18), JSON.stringify(s1));
    const chrome = await p.evaluate(() => [document.querySelector('meta[name="theme-color"]').content, document.documentElement.style.backgroundColor]);
    ok('T94 状态栏颜色和页面底色跟当前页（日语）换，上下不露别的颜色', chrome[0].toUpperCase() === '#0B2A6B' && /rgb\(4, 20, 58\)/.test(chrome[1]), JSON.stringify(chrome));
    // 逐帧检查：英语→日语、循环（韩语→英语）、往回翻时，除当前页和正在翻进来 / 退后的页以外，没有别的页露出来
    const frames = async run => { await p.evaluate(() => { window.__fr = []; const f = () => { const vis = [...document.querySelectorAll('.hl-pg')].filter(x => x.style.visibility !== 'hidden'); window.__fr.push(vis.length); if (window.__fr.length < 120) requestAnimationFrame(f); }; requestAnimationFrame(f); }); await run(); await p.waitForTimeout(900); return p.evaluate(() => Math.max(...window.__fr)); };
    const fA = await frames(() => drag(320, 100)), fB = await frames(() => drag(320, 100)), fC = await frames(() => drag(100, 320));
    ok('T94 翻页时同一时刻最多两页可见（不会闪出第三页）', fA <= 2 && fB <= 2 && fC <= 2, JSON.stringify([fA, fB, fC]));
    await drag(320, 100); await p.waitForTimeout(800);
    const s2 = await p.evaluate(() => ({ on: [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on')), sfx: (window.__sfx || []).filter(x => x === 'hello-page').length }));
    ok('T94 三页循环：韩语页再左滑回到英语页（创始人 2026-12-16）', s2.on === 0 && s2.sfx === 5 && await p.evaluate(() => document.querySelector('.hl-pg[data-l="en"] .h-l.on')?.textContent) === 'Hello, English', JSON.stringify(s2));
    await drag(80, 300); await p.waitForTimeout(800);
    ok('T94 英语页右滑到韩语页', await p.evaluate(() => [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on'))) === 2);
    await drag(80, 300); await p.waitForTimeout(800);
    ok('T94 右滑回到日语页', await p.evaluate(() => [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on'))) === 1);
    // 转过一圈后方向不反（创始人 09:27）：往前连翻 4 次页码 1→2→0→1→2，每次新页都从右边盖上来；往后连翻 4 次反过来
    const seq = []; for (const [a, b2] of [[320, 100], [320, 100], [320, 100], [320, 100], [100, 320], [100, 320], [100, 320], [100, 320]]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a, y: 300, id: 1 }] }); for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a + (b2 - a) * i / 8, y: 300, id: 1 }] }); await p.waitForTimeout(16); }
      const inc = await p.evaluate(() => [...document.querySelectorAll('.hl-pg')].filter(x => x.style.visibility !== 'hidden' && x.style.zIndex === '20').length);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(800);
      seq.push([await p.evaluate(() => [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on'))), inc === 1]); }
    ok('T94 转过一圈后再翻方向不反：往前 2→0→1→2→0、往后 2→1→0→2', seq.map(x => x[0]).join() === '2,0,1,2,1,0,2,1' && seq.every(x => x[1]), JSON.stringify(seq));
    await p.click('#hello-start'); await p.waitForSelector('.onb h2', { timeout: 20000 });
    const q1 = await p.evaluate(() => ({ h: document.querySelector('.onb h2').textContent, lang: localStorage.getItem('wg_lang'), n: document.querySelectorAll('.onb-opt').length, last: document.querySelector('.onb-opt:last-of-type')?.textContent }));
    ok('T94 在日语页点 Start：换成日语，直接进日语的问题（不再出一次欢迎页）；每题最后一项「以后再说」', /日语基础/.test(q1.h) && q1.lang === 'ja' && q1.n === 6 && /以后再说/.test(q1.last), JSON.stringify(q1));
    await p.click('.onb-later'); await p.waitForSelector('.onb h2:has-text("为了")');
    const q2 = await p.evaluate(() => ({ later: [...document.querySelectorAll('.onb-opt')].pop()?.textContent, next: !!document.querySelector('#onb-next') }));
    await p.click('.onb-opt[data-i="0"]'); await p.waitForSelector('.onb-exams .chip'); await p.click('.onb-later'); await p.waitForSelector('.onb h2:has-text("时间")');
    await p.click('.onb-opt[data-i="2"]'); await p.waitForSelector('.onb h2:has-text("学习阶段")');
    ok('T94 「以后再说」不回答这一题，直接到下一题（多选题也有，在「下一步」上面）', /以后再说/.test(q2.later) && q2.next);
    await p.click('.onb-back'); await p.waitForSelector('.onb h2:has-text("时间")'); await p.click('.onb-skip'); await p.waitForSelector('.est-card', { timeout: 20000 });
    const chrome2 = await p.evaluate(() => [document.querySelector('meta[name="theme-color"]').content, document.documentElement.style.backgroundColor]);
    ok('T94 离开欢迎页：状态栏颜色恢复、页面底色不再是欢迎页的', chrome2[0].toUpperCase() !== '#0B2A6B' && !chrome2[1], JSON.stringify(chrome2));
    const cj = (await idbAll(p)).find(x => x.id === 'wgconf_ja')?.data;
    ok('T94 右上「跳过」：跳过全部问题，直接进主页；已答的照用（每轮 20），没答的按默认（N5），「以后再说」的题不记答案', cj?.book === 'tag:n5' && cj.round === 20 && cj.onb.level === null && cj.onb.goals.length === 0 && cj.onb.stage === null, JSON.stringify(cj));
    ok('T94 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T94b 欢迎页：在已经设置过的语言页点 Start → 直接到它的主页；跟随小狗浅色主题；减少动态时不做位移
  { const { c, p } = await ctx({ items: [item('wgconf', 'wgconf_ko', { book: 'tag:beg', round: 10, onb: { v: 1, book: 'tag:beg', at: 1 } })], settings: { keyMode: 'off', skin: 'dog', theme: 'light' }, mobile: 390 });
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 });
    const d = await p.evaluate(() => ({ light: document.querySelector('.hello').classList.contains('lightpg'), bg: document.querySelector('.hl-pg[data-l="en"] .hl-bg').style.background, still: document.querySelectorAll('.hl-pg[data-l="en"] .h-l.on.still').length }));
    ok('T94b → #138 设置里是小狗也按海鸥显示（饱和配色）；减少动态时欢迎词直接显示', !d.light && d.still === 2, JSON.stringify(d));
    const cdp = await c.newCDPSession(p);
    for (let k = 0; k < 2; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 330, y: 300, id: 1 }] }); for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 330 - i * 40, y: 300, id: 1 }] }); await p.waitForTimeout(16); } await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(400); }
    const r = await p.evaluate(() => ({ on: [...document.querySelectorAll('.hello-dots i')].findIndex(x => x.classList.contains('on')), tf: document.querySelector('.hl-pg[data-l="ko"]').style.transform }));
    ok('T94b 减少动态：照样能翻页，页面不做位移缩放', r.on === 2 && r.tf === 'none', JSON.stringify(r));
    await p.click('#hello-start'); await p.waitForSelector('.est-card, .book-name', { timeout: 20000 });
    ok('T94b 韩语已经设置过：点 Start 直接进韩语主页', await p.evaluate(() => localStorage.getItem('wg_lang')) === 'ko' && !(await p.$('.onb')));
    ok('T94b 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T153 欢迎页 Start：没登录先从底部弹出登录弹层（账号页的登录区 +「以游客身份使用」），游客或登录后进问题页；关掉回欢迎页（创始人 2026-12-18）
  for (const theme of ['light', 'dark']) { const { c, p } = await ctx({ items: [], anon: true, settings: { keyMode: 'off', theme }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 }); await p.waitForTimeout(400);
    await p.click('#hello-start'); await p.waitForSelector('.lg-mask.on'); await p.waitForTimeout(500);
    const s1 = await p.evaluate(() => ({ t: document.querySelector('.lg-sheet h3')?.textContent, g: !!document.querySelector('.lg-sheet #acc-google'), em: !!document.querySelector('.lg-sheet #em'), guest: document.querySelector('.lg-guest')?.textContent, hello: !!document.querySelector('.hello') }));
    await p.screenshot({ path: `/tmp/shots/login-sheet-${theme}.png` });
    ok(`T153 ${theme} 没登录点 Start：弹出「登录」弹层（Google、邮箱密码），最下面「以游客身份使用」`, s1.t === '登录' && s1.g && s1.em && s1.guest === '以游客身份使用' && s1.hello, JSON.stringify(s1));
    if (theme === 'light') {
      // 真实触摸点 Start（松手就触发，随后补发的 click 落在遮罩上）：弹层不能马上收回
      await p.mouse.click(195, 40); await p.waitForTimeout(500);
      const tb = await p.$eval('#hello-start', e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
      const cdp = await p.context().newCDPSession(p); const T = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      await T('touchStart', tb[0], tb[1]); await p.waitForTimeout(80); await T('touchEnd'); await p.waitForTimeout(900);
      const tst = await p.evaluate(() => document.querySelector('#toast.show')?.textContent || '');
      ok('T153 手机触摸点 Start：弹层留着，不会一出来就收回，也没有误点到弹层里的按钮（没有出错提示）', !!(await p.$('.lg-mask.on')) && !tst, tst);
      const hs = () => p.evaluate(() => ({ on: document.querySelector('.hl-pg .hello-txt .on')?.textContent || '', ch: (window.__sfx || []).filter(x => x === 'hello-chime').length }));
      const h0 = await hs(); await p.waitForTimeout(6000); const h1 = await hs();
      ok('T153 弹层开着：问候语不切换，风铃不响', h0.on && h0.on === h1.on && h1.ch === h0.ch, JSON.stringify([h0, h1]));
      await p.mouse.click(195, 40); await p.waitForTimeout(500);
      await p.waitForTimeout(6000); const h2 = await hs();
      ok('T153 关掉弹层：问候语照常切换、风铃照常响', h2.ch > h1.ch, JSON.stringify([h1, h2]));
      ok('T153 点遮罩关掉：回到欢迎页，还没进问题页', !(await p.$('.lg-mask')) && !!(await p.$('.hello')) && !(await p.$('.onb')));
      await p.click('#hello-start'); await p.waitForSelector('.lg-guest'); await p.waitForTimeout(650); await p.click('.lg-guest'); await p.waitForSelector('.onb h2', { timeout: 10000 });
      ok('T153 以游客身份使用：进问题页', !(await p.$('.lg-mask')));
    } else {
      await p.fill('.lg-sheet #em', 'a@test'); await p.fill('.lg-sheet #pw', 'pw-aaaa'); await p.click('.lg-sheet #login');
      await p.waitForSelector('.onb h2', { timeout: 15000 }); await p.waitForTimeout(800);
      const s2 = await p.evaluate(() => ({ mask: !!document.querySelector('.lg-mask'), onb: !!document.querySelector('.onb h2'), flag: localStorage.getItem('wg_hello_login') }));
      ok('T153 邮箱登录成功：弹层关掉、进问题页', !s2.mask && s2.onb && !s2.flag, JSON.stringify(s2));
    }
    ok(`T153 ${theme} 没有脚本错误`, !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T146 词根与词源全站共用（#146）：设备甲生成后写进共用表；设备乙（没有个人记录）直接读表，不再请求 AI；
  // 共用表里读到的只存本机、不上传成个人记录；登录但没设 AI 也能看到表里已有的；未登录照旧提示登录、不读表
  { const shared = new Map(); const W = 'apple';
    const items = () => [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', daily: 1, qtypes: { choice: false, rate: true }, maxExtra: 0 }),
      item('wgs', 'wgs_en_apple', { s: [{ en: 'I ate an apple today.', m: '苹果', v: 2 }], at: 1 })];
    { const { c, p, st } = await ctx({ items: items(), settings: { showEty: true } }); st.sb.wordNotes = shared;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 20000 });
      const t = await p.textContent('.study-card');
      ok('T146 设备甲：经云端函数生成并显示', /apple 的词根/.test(t) && st.sb.wordNotesCalls >= 1 && st.noteCalls === 1, `${st.sb.wordNotesCalls} ${st.noteCalls}`);
      ok('T146 写进共用表（键：语言 + 词 + 内容语言）', shared.has('en|apple|zh-CN') && shared.get('en|apple|zh-CN').root === 'apple 的词根');
      const up = (await idbAll(p)).find(x => x.id === 'wgn_en_apple');
      ok('T146 本机留一份（local，带 hl、shared）', !!up?.local && up.data.hl === 'zh-CN' && up.data.shared === true && up.data.v === 3, JSON.stringify(up));
      await p.waitForTimeout(1500);
      ok('T146 不上传成个人记录', !st.sb.uploads().some(r => r.kind === 'wgn'), JSON.stringify(st.sb.uploads().map(r => r.id)));
      const prompt = st.sb.ai.upstream.map(x => JSON.parse(x.body)).find(b => /"ety"/.test(b.messages?.[1]?.content || ''));
      ok('T146 服务器端发的指令和以前 App 发的相同（含词库释义）', !!prompt && /^1\. apple — n\. /m.test(prompt.messages[1].content) && /write in Simplified Chinese/.test(prompt.messages[1].content), prompt?.messages[1].content.slice(-80));
      ok('T146 没有脚本错误（甲）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    { const { c, p, st } = await ctx({ items: items(), settings: { showEty: true } }); st.sb.wordNotes = shared;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 20000 });
      ok('T146 设备乙：直接读共用表显示，不请求 AI、不调云端函数', /apple 的词根/.test(await p.textContent('.study-card')) && st.noteCalls === 0 && !st.sb.wordNotesCalls && st.sb.wordNotesReads >= 1, `${st.noteCalls} ${st.sb.wordNotesCalls} ${st.sb.wordNotesReads}`);
      const r0 = st.sb.wordNotesReads; await p.reload(); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 20000 }); await p.waitForTimeout(600);
      ok('T146 读过一次后用本机那份，不再查表', st.sb.wordNotesReads === r0, `${r0}→${st.sb.wordNotesReads}`);
      await c.close(); }
    { const { c, p, st } = await ctx({ items: items(), settings: { showEty: true }, noKey: true }); st.sb.wordNotes = shared;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 20000 });
      ok('T146 登录但没设 AI 密钥：也能看到共用表里已有的', /apple 的词根/.test(await p.textContent('.study-card')) && st.noteCalls === 0);
      await p.goto(BASE + '#/word/banana'); await p.waitForTimeout(1500);
      const r1 = st.sb.wordNotesReads; await p.evaluate(() => window.dispatchEvent(new Event('focus'))); await p.waitForTimeout(800);
      ok('T146 表里没有、又不能请 AI 的词：不报错，也不反复查表', st.noteCalls === 0 && st.sb.wordNotesReads === r1 && !p.errors.length, `${r1}→${st.sb.wordNotesReads} ${p.errors.join('|')}`);
      await c.close(); }
    { const { c, p, st } = await ctx({ items: items(), anon: true, settings: { showEty: true } }); st.sb.wordNotes = shared;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .ws-notes .login-row', { timeout: 20000 }); await p.waitForTimeout(500);
      ok('T146 未登录：照旧提示登录，不读共用表', /未登录，无法显示词根与词源/.test(await p.textContent('.study-card')) && !st.sb.wordNotesReads && !/apple 的词根/.test(await p.textContent('.study-card')));
      await c.close(); }
    { const own = new Map(); const { c, p, st } = await ctx({ items: [...items(), item('wgn', 'wgn_en_apple', { root: '个人的词根', ety: '个人的词源', src: 'm', at: 1, v: 3 })], settings: { showEty: true } }); st.sb.wordNotes = own;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 20000 }); await p.waitForTimeout(600);
      ok('T146 已有个人记录的词：照旧显示个人的，不查表、不生成', /个人的词根/.test(await p.textContent('.study-card')) && !st.sb.wordNotesReads && !st.sb.wordNotesCalls && !own.size);
      await c.close(); }
  }
  // T146c 词根块下面的整体解释 sum（007）：本机旧的共用缓存没有 sum 时重新读一次共用表（不请 AI），读到的 sum 存进本机
  { const shared = new Map([['en|apple|zh-CN', { lang: 'en', word: 'apple', hl: 'zh-CN', root: 'app（果）+ -le（小）', ety: '古英语', sum: '果 + 小 → 小果子 → 苹果', model: 'm' }]]);
    const old = { ...item('wgn', 'wgn_en_apple', { root: 'app（果）+ -le（小）', ety: '古英语', src: 'm', at: 1, v: 3, hl: 'zh-CN', shared: true }), local: true, dirty: false };
    const { c, p, st } = await ctx({ items: [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', daily: 1, qtypes: { choice: false, rate: true }, maxExtra: 0 }), item('wgs', 'wgs_en_apple', { s: [{ en: 'I ate an apple today.', m: '苹果', v: 2 }], at: 1 }), old], settings: { showEty: true } }); st.sb.wordNotes = shared;
    await p.goto(BASE + '#/word/apple'); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 20000 }); await p.waitForTimeout(1500);
    const up = (await idbAll(p)).find(x => x.id === 'wgn_en_apple');
    ok('T146c 旧缓存没有 sum：重新读共用表补上，不请 AI', up?.data.sum === '果 + 小 → 小果子 → 苹果' && st.sb.wordNotesReads >= 1 && st.noteCalls === 0 && !st.sb.wordNotesCalls, JSON.stringify({ sum: up?.data.sum, r: st.sb.wordNotesReads, n: st.noteCalls }));
    const r0 = st.sb.wordNotesReads; await p.reload(); await p.waitForSelector('.study-card .ws-ety:not(.ws-notes)', { timeout: 20000 }); await p.waitForTimeout(800);
    ok('T146c 补上之后不再反复查表', st.sb.wordNotesReads === r0, `${r0}→${st.sb.wordNotesReads}`);
    ok('T146c 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T146b 英语例句全站共用（006）：设备甲经云端函数生成、写进共用表；只存本机、不上传成个人记录；译文经函数翻译一次存进表；
  // 设备乙直接读表（不请求 AI、不翻译）；登录但没设 AI 也能看到；未登录照旧提示登录、不读表
  { const sents = new Map(); const W = 'apple';
    const items = () => [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', daily: 1, qtypes: { choice: false, rate: true }, maxExtra: 0 })];
    const shown = p => p.$$eval('.study-card .all-sents .s', a => a.map(x => x.dataset.en));
    { const { c, p, st } = await ctx({ items: items(), settings: { showZh: true } }); st.sb.wordNotes = new Map(); st.sb.wordSents = sents;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .all-sents .s', { timeout: 30000 }); await p.waitForTimeout(500);
      const row = sents.get('en|apple|zh-CN') || [];
      const ss = await shown(p);
      ok('T146b 设备甲：经云端函数生成，写进共用表并显示（只要这次缺的几句）', st.sb.wordSentsCalls?.sents >= 1 && row.length >= 3 && row.length <= 5 && ss.length >= 3 && ss.every(en => row.some(r => r.en === en)), `${JSON.stringify(st.sb.wordSentsCalls)} ${row.length} ${JSON.stringify(ss)}`);
      ok('T146b 表里的句子带统一难度标记（hl、校验版本、型号）', row.every(r => r.hl === 'zh-CN' && r.v >= 1 && r.src), JSON.stringify(row[0]));
      const up = (await idbAll(p)).find(x => x.id === 'wgp_en_apple');
      ok('T146b 本机留一份（local）', !!up?.local && up.data.hl === 'zh-CN' && up.data.s.length === row.length, JSON.stringify(up && { local: up.local, n: up.data.s.length }));
      await openEyes(p); await p.waitForTimeout(1500);
      const row2 = sents.get('en|apple|zh-CN');
      ok('T146b 译文经云端函数翻译并存进共用表', st.trCalls === 1 && st.sb.wordSentsCalls?.zh >= 1 && row2.filter(r => /^译：/.test(r.zh || '')).length >= 3 && /译：/.test(await p.textContent('.study-card .all-sents')), `${st.trCalls} ${JSON.stringify(row2.map(r => r.zh))}`);
      await p.waitForTimeout(1500);
      const wgsUp = st.sb.uploads().filter(r => r.kind === 'wgs');
      ok('T146b 共用的句子不上传成个人记录', wgsUp.every(r => !(r.data.s || []).length) && !st.sb.uploads().some(r => r.kind === 'wgp'), JSON.stringify(wgsUp.map(r => r.data)));
      ok('T146b 没有脚本错误（甲）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    { const { c, p, st } = await ctx({ items: items(), settings: { showZh: true } }); st.sb.wordNotes = new Map(); st.sb.wordSents = sents;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .all-sents .s', { timeout: 30000 }); await openEyes(p); await p.waitForTimeout(1200);
      ok('T146b 设备乙：直接读共用表，不请求 AI、不翻译、不调函数', (await shown(p)).length >= 3 && st.calls === 0 && st.trCalls === 0 && !st.sb.wordSentsCalls && st.sb.wordSentsReads >= 1 && /译：/.test(await p.textContent('.study-card .all-sents')), `${st.calls} ${st.trCalls} ${JSON.stringify(st.sb.wordSentsCalls)} ${st.sb.wordSentsReads}`);
      ok('T146b 没有脚本错误（乙）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    { const { c, p, st } = await ctx({ items: items(), noKey: true }); st.sb.wordNotes = new Map(); st.sb.wordSents = sents;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .all-sents .s', { timeout: 30000 });
      ok('T146b 登录但没设 AI 密钥：也能看到共用表里已有的例句', (await shown(p)).length >= 3 && st.calls === 0);
      await c.close(); }
    { const old = (sents.get('en|apple|zh-CN') || []).map(({ zh, ...r }) => r); // 本机缓存是表补译文之前存的（没有 zh）
      const { c, p, st } = await ctx({ items: [...items(), item('wgp', 'wgp_en_apple', { s: old, hl: 'zh-CN', at: Date.now() })], noKey: true, settings: { showZh: true } }); st.sb.wordNotes = new Map(); st.sb.wordSents = sents;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .all-sents .s', { timeout: 30000 }); await openEyes(p); await p.waitForTimeout(1500);
      const up = (await idbAll(p)).find(x => x.id === 'wgp_en_apple');
      ok('T146b 本机缓存的共用句缺译文：重新读表取到译文、存回本机（没设 AI 也能看到），不请求翻译', /译：/.test(await p.textContent('.study-card .all-sents')) && st.calls === 0 && st.trCalls === 0 && up.data.s.filter(x => x.zh).length >= 3, `${st.calls} ${st.trCalls} ${up && up.data.s.filter(x => x.zh).length}`);
      await c.close(); }
    { const { c, p, st } = await ctx({ items: items(), anon: true }); st.sb.wordNotes = new Map(); st.sb.wordSents = sents;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .all-sents .login-row', { timeout: 20000 }); await p.waitForTimeout(500);
      ok('T146b 未登录：照旧提示登录，不读共用表', !st.sb.wordSentsReads && !(await shown(p)).length);
      await c.close(); }
    { const own = new Map([['en|apple|zh-CN', [{ en: 'I like this apple.', m: '苹果', hl: 'zh-CN', v: 2, src: 'm' }]]]);
      const { c, p, st } = await ctx({ items: [...items(), item('wgs', 'wgs_en_apple', { s: [{ en: 'I ate an apple today.', m: '苹果', v: 2 }], at: 1, hidden: ['I like this apple.'] })] }); st.sb.wordNotes = new Map(); st.sb.wordSents = own;
      await p.goto(BASE + '#/word/' + W); await p.waitForSelector('.study-card .all-sents .s', { timeout: 30000 }); await p.waitForTimeout(2500);
      const ss = await shown(p);
      ok('T146b 自己的句子照旧显示；退役过的共用句不再出现', ss[0] === 'I ate an apple today.' && !ss.includes('I like this apple.'), JSON.stringify(ss));
      await c.close(); }
  }
  // T95 未登录时显示不了的地方写明是什么（#122）：例句、例句翻译、词根与词源；整行可点去账号页，返回回到原来的卡片
  { const items = [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', daily: 1, qtypes: { choice: false, rate: true }, maxExtra: 0 }),
      item('wgs', 'wgs_en_apple', { s: [{ en: 'I ate an apple today.', m: '苹果', v: 2 }], at: 1 })];
    const { c, p } = await ctx({ items, anon: true, settings: { showZh: true, showEty: true }, mobile: 390 });
    await p.goto(BASE + '#/word/apple'); await p.waitForSelector('.study-card .login-row', { timeout: 20000 });
    await openEyes(p); await p.waitForTimeout(400);
    const rows = await p.$$eval('.study-card .login-row', a => a.map(x => x.textContent.replace('›', '')));
    await p.screenshot({ path: '/tmp/wordgo-login-rows.png' });
    ok('T95 未登录：写明「未登录，无法显示例句翻译」「未登录，无法显示词根与词源」，不再只写「请先登录」', rows.includes('未登录，无法显示例句翻译') && rows.includes('未登录，无法显示词根与词源') && !/请先登录/.test(await p.textContent('.study-card')), JSON.stringify(rows));
    await p.click('.study-card .ws-notes .login-row'); await p.waitForSelector('#acc', { timeout: 10000 });
    ok('T95 点一下打开账号（登录）页', await p.evaluate(() => location.hash) === '#/settings/account');
    await p.goBack(); await p.waitForSelector('.study-card .login-row', { timeout: 10000 });
    ok('T95 返回回到刚才那张卡片', await p.evaluate(() => location.hash) === '#/word/apple');
    // 学习：没有例句的新词 → 「未登录，无法显示例句」
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card', { timeout: 20000 }); await p.waitForTimeout(400);
    const w = await p.evaluate(() => ({ t: [...document.querySelectorAll('.study-card .login-row')].map(x => x.textContent.replace('›', '')), h: location.hash }));
    ok('T95 学习卡片没有例句时写「未登录，无法显示例句」', w.t.includes('未登录，无法显示例句') || w.t.includes('未登录，无法显示例句翻译'), JSON.stringify(w));
    ok('T95 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T96 Demo 版「从头开始（模拟刚安装）」（#123）：只有 window.__DEMO_ENV__ 时在设置首页显示；先确认再调用 reset()
  for (const demo of [true, false]) { const { c, p } = await ctx({ items: base(), mobile: 390 });
    if (demo) await p.addInitScript(() => { window.__resets = 0; window.__DEMO_ENV__ = { reset: () => { window.__resets++; } }; });
    await p.goto(BASE + '#/settings'); await p.waitForSelector('.ui-setlist', { timeout: 20000 });
    const row = await p.$('#demo-reset');
    if (!demo) { ok('T96 正式版（没有 __DEMO_ENV__）不显示「从头开始」', !row); await c.close(); continue; }
    ok('T96 Demo 版设置首页最后一行「从头开始（模拟刚安装）」', /从头开始（模拟刚安装）/.test(await row.textContent()));
    await row.click(); await p.waitForSelector('.menu .confirm-text', { timeout: 5000 });
    const before = await p.evaluate(() => window.__resets);
    await p.click('.menu button[data-v="1"]'); await p.waitForTimeout(600);
    ok('T96 点按先确认，确认后调用 reset()', before === 0 && await p.evaluate(() => window.__resets) === 1);
    ok('T96 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T97 英语考试词库去掉更基础的考试已有的词（创始人 2026-12-16）：考研、托福、雅思、GRE 去掉中考、高考词；六级再去掉四级词；中考、高考、四级不变；学习进度不动
  { const { c, p } = await ctx({ items: base([item('wgw', 'wgw_en_school', { n: 2, iv: 3, ef: 2.5, lap: 0, first: 1, due: 9e12 })]), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow');
    const n = await p.$$eval('.bookrow', a => Object.fromEntries(a.map(r => [r.dataset.id, +r.querySelector('.stats b').textContent])));
    const ok1 = n['tag:zk'] === 1552 && n['tag:gk'] === 3576 && n['tag:cet4'] === 3810 && n['tag:cet6'] === 1743 && n['tag:ky'] === 2521 && n['tag:toefl'] === 5482 && n['tag:ielts'] === 3278 && n['tag:gre'] === 6908;
    ok('T97 词库词数：六级 1743、考研 2521、托福 5482、雅思 3278、GRE 6908；中考、高考、四级不变', ok1, JSON.stringify(n));
    const w = (await idbAll(p)).find(x => x.id === 'wgw_en_school');
    ok('T97 学习进度不动', w?.data.n === 2 && w.data.iv === 3);
    await c.close(); }
  // T99 选择词库（#126）：最上面「当前词库」（使用中、不能点），下面「其他词库」（选择）；没有「详情」；点「选择」换词库并回到来的页面
  { const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.evaluate(() => { location.hash = '#/lex'; }); await p.waitForSelector('.bookrow');
    const v = await p.evaluate(() => ({ heads: [...document.querySelectorAll('.section-title')].map(x => x.textContent), cur: [...document.querySelectorAll('.bookrow.cur')].map(x => [x.querySelector('h3').textContent.trim(), x.querySelector('.bk-pick').textContent, x.querySelector('.bk-pick').disabled]), first: document.querySelector('.bookrow').dataset.id, dup: document.querySelectorAll('.bookrow[data-id="tag:cet4"]').length, detail: /详情/.test(document.querySelector('#view').textContent), pick: document.querySelector('.bookrow:not(.cur) .bk-pick').textContent }));
    await p.screenshot({ path: '/tmp/wordgo-lex.png' });
    ok('T99 「当前词库」单独一块在最上面（使用中、不能点），下面「其他词库」不重复；没有「详情」', v.heads.slice(0, 2).join() === '当前词库,其他词库' && v.cur.length === 1 && v.cur[0][0] === '四级词汇' && v.cur[0][1] === '使用中' && v.cur[0][2] && v.first === 'tag:cet4' && v.dup === 1 && !v.detail && v.pick === '选择', JSON.stringify(v));
    await p.click('.bookrow[data-id="tag:cet6"] .bk-pick'); await p.waitForSelector('.est-card');
    const cf = (await idbAll(p)).find(x => x.id === 'wgconf')?.data;
    ok('T99 点「选择」：换成该词库，回到主页', cf.book === 'tag:cet6' && /六级/.test(await p.textContent('.book-name')) && ['', '#/'].includes(await p.evaluate(() => location.hash)), JSON.stringify({ book: cf.book, name: await p.textContent('.book-name'), h: await p.evaluate(() => location.hash) }));
    // 从学习计划页「更换」进来：选完也直接回主页，返回键不回到学习计划页、选择词库页
    await p.click('#book-more'); await p.waitForSelector('#pl-book'); await p.click('#pl-book'); await p.waitForSelector('.bookrow[data-id="tag:cet4"] .bk-pick:not(:disabled)');
    await p.click('.bookrow[data-id="tag:cet4"] .bk-pick'); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
    const h2 = await p.evaluate(() => ({ h: location.hash, i: history.state?.i }));
    ok('T99 从学习计划页「更换」选完：直接回主页，浏览记录里没有学习计划页、选择词库页（返回不再回去）', ['', '#/'].includes(h2.h) && !h2.i && /四级/.test(await p.textContent('.book-name')), JSON.stringify(h2));
    ok('T99 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T99b 原来词库详情页的功能搬到主页词库清单（#126）：每个词「⋯」改掌握状态；「已去除」可单个、按词频段、全部恢复；自建词库「词库外」可看；学习计划页可删除自建词库
  { const items = base([item('wgk', 'wgk_en_tag:cet4', { v: 1, words: ['abandon', 'ability'], at: 1 }), item('wgc', 'wgc_z1', { name: '自建本', lang: 'en', words: ['apple', 'zorblaxian'], m: { zorblaxian: '测试释义' }, at: 1 })], 3);
    const { c, p } = await ctx({ items, settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.est-card');
    await p.click('.book-name a'); await p.waitForSelector('.lsheet .lrow');
    const chips = await p.$$eval('.ls-chips .chip', a => a.map(x => x.textContent.trim()));
    ok('T99b 词库清单有「已去除 2」分组', chips.some(x => /已去除 2/.test(x)) && !chips.some(x => /词库外/.test(x)), chips.join());
    await p.click('.lrow .ls-act'); await p.waitForSelector('.menu .confirm-text, .menu button:has-text("朗读")');
    const acts = await p.$$eval('.menu button', a => a.map(x => x.textContent));
    await p.click('.menu button:has-text("标记为已掌握")'); await p.waitForTimeout(500);
    const w1 = (await idbAll(p)).filter(x => x.kind === 'wgw' && x.data.known).map(x => x.id);
    ok('T99b 单词「⋯」：标记为已掌握', acts.includes('标记为已掌握') && acts.includes('朗读') && w1.length === 1, JSON.stringify({ acts, w1 }));
    await p.click('.ls-chips .chip:has-text("已去除")'); await p.waitForSelector('#ls-rest-all');
    const rest = await p.$$eval('.ls-rest [data-rb]', a => a.map(x => x.textContent));
    await p.click('.lrow[data-w="abandon"] .ls-act'); await p.waitForSelector('.menu'); await p.click('.menu button:has-text("恢复")'); await p.waitForTimeout(400);
    const k1 = (await idbAll(p)).find(x => x.id === 'wgk_en_tag:cet4')?.data.words;
    await p.click('#ls-rest-all'); await p.waitForTimeout(400);
    const k2 = (await idbAll(p)).find(x => x.id === 'wgk_en_tag:cet4')?.data.words;
    ok('T99b 已去除：单个恢复、按词频段恢复入口、全部恢复', rest.length >= 1 && k1.join() === 'ability' && k2.length === 0, JSON.stringify({ rest, k1, k2 }));
    await p.goBack(); await p.waitForTimeout(400);
    // 自建词库：词库外条目在清单里能看；学习计划页删除
    await p.evaluate(() => { location.hash = '#/lex'; }); await p.waitForSelector('.bookrow[data-id="wgc_z1"] .bk-pick'); await p.click('.bookrow[data-id="wgc_z1"] .bk-pick'); await p.waitForSelector('.est-card');
    await p.click('.book-name a'); await p.waitForSelector('.lsheet .lrow');
    await p.click('.ls-chips .chip:has-text("词库外")'); await p.waitForTimeout(300);
    const out = await p.$$eval('.lsheet .lrow', a => a.map(x => x.textContent));
    ok('T99b 自建词库：「词库外」条目能看到（含自己写的释义）', out.length === 1 && /zorblaxian/.test(out[0]) && /测试释义/.test(out[0]), JSON.stringify(out));
    await p.goBack(); await p.waitForTimeout(400);
    await p.click('#book-more'); await p.waitForSelector('#pl-del'); await p.click('#pl-del'); await p.waitForSelector('.menu .confirm-text'); await p.click('.menu button[data-v="1"]'); await p.waitForTimeout(500);
    const left = (await idbAll(p)).filter(x => x.kind === 'wgc' && !x.deleted && !x.data?.deleted).length, cf = (await idbAll(p)).find(x => x.id === 'wgconf')?.data;
    ok('T99b 学习计划页（主页词库卡「⋯」）：删除自建词库，回到默认词库', !(await p.$('#pl-del')) && cf.book !== 'wgc_z1' && /四级|中考/.test(await p.textContent('.plan-book .book-name')), JSON.stringify({ left, book: cf.book }));
    ok('T99b 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T151 几本词库一起学：选择词库页「加入」留在本页、当前几本都列在上面、每本「移出」（至少留一本）；主页名字合起来、总数去重；学新词从合起来的词池出；点「选择」照旧只学这一本并回主页
  { const { c, p } = await ctx({ items: base([], 5), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow');
    const tot = id => p.$eval(`.bookrow[data-id="${id}"] .bk-st b`, e => +e.textContent.split('/')[1]);
    const t4 = await tot('tag:cet4'), tz = await tot('tag:zk');
    await p.click('.bookrow[data-id="tag:zk"] .bk-add'); await p.waitForTimeout(300);
    const L = await p.evaluate(() => ({ cur: [...document.querySelectorAll('.bookrow.cur')].map(r => r.dataset.id), outs: document.querySelectorAll('.bookrow.cur .bk-out').length, hash: location.hash }));
    ok('T151 点「加入」：留在选择词库页，四级、中考都列在「当前词库」，各有「移出」', L.cur.join() === 'tag:cet4,tag:zk' && L.outs === 2 && L.hash === '#/lex', JSON.stringify(L));
    await p.goto(BASE); await p.waitForSelector('.bk2 .bk-cover');
    const H = await p.evaluate(() => ({ name: [...document.querySelectorAll('.bk2 .bk-cover')].map(e => e.getAttribute('aria-label')).join(' + '), total: +(/总数\s*(\d+)/.exec(document.querySelector('.book-card').innerText) || [])[1] }));
    ok('T151 主页排出四级、中考两本封面，总数是两本去重后的数', H.name === '四级词汇 + 中考词汇' && H.total >= Math.max(t4, tz) && H.total <= t4 + tz, JSON.stringify({ H, t4, tz }));
    { // 主页词库卡头部（2026-12-18 设计定稿）：封面 + 小箭头 + 学词库（不换行）；多本点封面出已选清单，点一本打开这本的单词清单
      const hd = await p.evaluate(() => { const b = document.querySelector('#bk-learn'); return { n: document.querySelectorAll('.bk2 .bk-cover').length, h: Math.round(b.getBoundingClientRect().height), down: !!document.querySelector('.bk2 #bk-change'), cur: !/当前词库/.test(document.querySelector('.book-card').textContent) }; });
      const cls = await p.$$eval('.bk2 .bk-cover', es => es.map(e => [e.className, Math.round(e.getBoundingClientRect().width)]));
      ok('T151 主页封面类名正确（bk-cover … on），宽 48', cls.length === 2 && cls.every(([c, w]) => /^bk-cover( cjk)? on$/.test(c) && w === 48), JSON.stringify(cls));
      ok('T151 词库卡头部：两本封面、更换箭头、学词库一行高 40、没有「当前词库」字样', hd.n === 2 && hd.h === 40 && hd.down && hd.cur, JSON.stringify(hd));
      await p.click('.bk2 .bk-cover'); await p.waitForSelector('.bks-row'); await p.waitForTimeout(300);
      const rows = await p.$$eval('.bks-row', es => es.map(e => e.dataset.id).join());
      await p.click('.bks-row[data-id="tag:zk"]'); await p.waitForSelector('.lsheet .ls-chips'); await p.waitForTimeout(300);
      const ttl = await p.textContent('.lsheet .vb-head b');
      ok('T151 点封面：列出已选的两本；点中考打开中考的单词清单', rows === 'tag:cet4,tag:zk' && ttl === '中考词汇', JSON.stringify({ rows, ttl }));
      await p.goto(BASE); await p.waitForSelector('#round-edit'); await p.waitForTimeout(300);
      await p.click('#round-edit'); await p.waitForSelector('.rd-grid'); await p.waitForTimeout(300);
      await p.click('.rd-grid button[data-v="c"]'); await p.fill('#rd-in', '60'); await p.click('#rd-ok'); await p.waitForTimeout(200);
      const err = await p.textContent('.rd-err');
      await p.fill('#rd-in', '17'); await p.click('#rd-ok'); await p.waitForTimeout(700);
      const rv = await p.evaluate(() => ({ chip: document.querySelector('#round-edit').textContent.trim(), menu: !!document.querySelector('.rd-box') }));
      ok('T151 每轮：自定义超出 5～50 提示，输入 17 后变成 17', /5～50/.test(err) && rv.chip === '17' && !rv.menu, JSON.stringify({ err, rv }));
      await p.click('#round-edit'); await p.waitForSelector('.rd-grid'); await p.waitForTimeout(300); await p.click('.rd-grid button[data-v="5"]'); await p.waitForTimeout(700);
    }
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card, #qbox', { timeout: 20000 });
    const S = await p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('wg_sess_')).map(k => [k, JSON.parse(localStorage.getItem(k)).words.length]));
    ok('T151 学新词：这一轮按合起来的词库保存（5 个新词）', S.some(([k, n]) => /mix/.test(decodeURIComponent(k)) && n === 5), JSON.stringify(S));
    await p.goto(BASE); await p.waitForSelector('#bk-learn');
    ok('T151 学到一半：按钮仍只写「学词库」（创始人 2026-12-18 定）', (await p.textContent('#bk-learn')).trim() === '学词库', await p.textContent('#bk-learn'));
    await p.goto(BASE + '#/lex'); await p.waitForSelector('.bookrow .bk-out');
    await p.click('.bookrow[data-id="tag:cet4"] .bk-out'); await p.waitForTimeout(300);
    const O = await p.evaluate(() => ({ cur: [...document.querySelectorAll('.bookrow.cur')].map(r => r.dataset.id), outs: document.querySelectorAll('.bk-out').length, pick: document.querySelectorAll('.bk-pick').length }));
    ok('T151 「移出」四级：只剩中考，也还有「移出」；整页没有「选择」按钮（创始人 2026-12-18）', O.cur.join() === 'tag:zk' && O.outs === 1 && !O.pick, JSON.stringify(O));
    await p.click('.bookrow[data-id="tag:gre"] h3'); await p.waitForTimeout(300);
    const R = await p.evaluate(() => ({ cur: [...document.querySelectorAll('.bookrow.cur')].map(r => r.dataset.id).join(), hash: location.hash }));
    ok('T151 点卡片本身：不换词库、留在本页', R.cur === 'tag:zk' && R.hash === '#/lex', JSON.stringify(R));
    await p.click('.bookrow[data-id="tag:zk"] .bk-out'); await p.waitForTimeout(300);
    const E = await p.evaluate(() => ({ cur: document.querySelectorAll('.bookrow.cur').length, none: document.querySelector('.lex-none')?.textContent, book: document.querySelector('.section-title')?.nextElementSibling?.className }));
    ok('T151 最后一本也能移出：「当前词库」写「尚未选择词库」', !E.cur && E.none === '尚未选择词库', JSON.stringify(E));
    await p.goto(BASE); await p.waitForSelector('#bk-none'); await p.waitForTimeout(300);
    const HN = await p.evaluate(() => ({ t: document.querySelector('#bk-none').textContent.trim(), learn: !!document.querySelector('#bk-learn'), go: !!document.querySelector('#go-go'), vb: !!document.querySelector('#vb-open') }));
    ok('T151 空词库主页：词库卡写「尚未选择词库」，没有学词库按钮；单词go、学习中照常', HN.t === '尚未选择词库' && !HN.learn && HN.go && HN.vb, JSON.stringify(HN));
    await p.goto(BASE + '#/learn'); await p.waitForTimeout(800);
    const LH = await p.evaluate(() => location.hash);
    await p.goto(BASE + '#/brush'); await p.waitForTimeout(800);
    const BH = await p.evaluate(() => location.hash);
    ok('T151 空词库：直接打开学新词、刷词都转到选择词库页', LH === '#/lex' && BH === '#/lex', JSON.stringify({ LH, BH }));
    await p.goto(BASE + '#/plan'); await p.waitForSelector('#pl-book'); await p.goto(BASE + '#/go'); await p.waitForTimeout(800);
    await p.goto(BASE); await p.waitForSelector('#bk-none'); await p.click('#bk-none'); await p.waitForTimeout(500);
    ok('T151 点「尚未选择词库」去选择词库页', /#\/lex$/.test(p.url()), p.url());
    await p.click('.bookrow[data-id="tag:cet4"] .bk-add'); await p.waitForTimeout(300);
    const A = await p.evaluate(() => ({ cur: [...document.querySelectorAll('.bookrow.cur')].map(r => r.dataset.id).join(), hash: location.hash, book: JSON.parse(localStorage.getItem('wg_settings') || '{}') && null }));
    await p.goto(BASE); await p.waitForSelector('.bk2 .bk-cover');
    ok('T151 空的时候「加入」一本：它成为当前词库，主页照常', A.cur === 'tag:cet4' && await p.$$eval('.bk2 .bk-cover', es => es.map(e => e.getAttribute('aria-label')).join()) === '四级词汇', JSON.stringify(A));
    ok('T151 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T137 本轮清单：一轮 = 新词 + 到期复习；先出清单（例句 + 单词，复习标「复习」），点行看单词卡片；「逐个学习」/「直接做题」；刷词卡片有例句
  { const { c, p } = await ctx({ roundList: true, items: base([item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 })], 3) });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    ok('T137 主页没有「开始复习」', !(await p.$('#go-review')));
    await p.click('#go-learn'); await p.waitForSelector('.rl-row');
    await p.waitForFunction(() => document.querySelectorAll('.rl-row .rl-s b').length >= 4, null, { timeout: 15000 }).catch(() => {});
    const L = await p.evaluate(() => ({ n: document.querySelectorAll('.rl-row').length, rev: [...document.querySelectorAll('.rl-row')].filter(r => /复习/.test(r.querySelector('.rl-w').textContent)).map(r => r.dataset.k), bold: document.querySelectorAll('.rl-row .rl-s b').length, meta: document.querySelector('.meta-row').innerText, btn: [...document.querySelectorAll('.rl-nav button')].map(b => b.textContent).join('|') }));
    ok('T137 清单 4 行（新词 3 + 复习 apple），复习行标「复习」，例句里目标词加粗', L.n === 4 && JSON.stringify(L.rev) === '["apple"]' && L.bold >= 4 && /新词 3 · 复习 1/.test(L.meta), JSON.stringify(L));
    ok('T137 底部「逐个学习」「直接做题」', L.btn === '逐个学习|直接做题', L.btn);
    await p.click('.rl-row[data-k="apple"]'); await p.waitForSelector('.wsheet');
    ok('T137 点一行打开该词卡片', /apple/.test(await p.textContent('.wsheet')));
    await p.evaluate(() => history.back()); await p.waitForTimeout(600);
    ok('T137 关掉卡片回到清单', !!(await p.$('.rl-row')) && !(await p.$('.wsheet')));
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    ok('T137 回主页后显示「继续学习」', /继续学习/.test(await p.textContent('#go-learn')));
    await p.click('#go-learn'); await p.waitForSelector('#ls-study');
    await p.click('#ls-study'); await p.waitForSelector('.study-card');
    ok('T137 「逐个学习」进新词卡片（1 / 3）', /1 \/ 3/.test(await p.textContent('.meta-row')));
    await p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('wg_sess_')).forEach(k => { const s = JSON.parse(localStorage.getItem(k)); s.phase = 'list'; localStorage.setItem(k, JSON.stringify(s)); }));
    await p.goto(BASE); await p.reload(); await p.click('#go-learn'); await p.waitForSelector('#ls-quiz');
    await p.click('#ls-quiz'); await p.waitForSelector('#qbox button, #qbox .opt');
    ok('T137 「直接做题」跳过卡片直接出题', !(await p.$('.study-card')) && !(await p.$('.rl-row')));
    await p.goto(BASE + '#/brush'); await p.waitForSelector('.brush-card');
    await p.waitForFunction(() => !document.querySelector('.br-sent').hidden, null, { timeout: 15000 }).catch(() => {});
    const bs = await p.evaluate(() => { const e = document.querySelector('.br-sent'); return { h: e.hidden, b: e.querySelector('b')?.textContent, w: document.querySelector('.br-wline .w').textContent.trim() }; });
    ok('T137 刷词卡片有一句例句，目标词加粗', !bs.h && bs.b && bs.w.includes(bs.b), JSON.stringify(bs));
    ok('T137 没有报错', !p.errors.length, p.errors.join('; '));
    await c.close(); }
  // T134 刷词：主页第三个按钮；只出没学过的词；点卡翻释义；认识 = 已掌握，不认识 = 排到学新词最前；撤销；右滑认识、左滑不认识；一组完成页
  { const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('#go-brush');
    ok('T134 主页有「刷词」，在开始学习后面', await p.evaluate(() => [...document.querySelectorAll('.go-card button.big')].map(b => b.id).join() === 'go-learn,go-brush' && !document.querySelector('#go-brush').disabled));
    await p.click('#go-brush'); await p.waitForSelector('.brush-card');
    const first = await p.textContent('.brush-card .say-w');
    const s0 = await p.evaluate(() => ({ n: document.querySelector('.meta-row .muted').textContent, mean: document.querySelector('.br-mean').hidden, undo: document.querySelector('#br-undo').disabled, ex: !!document.querySelector('.brush-card .all-sents') }));
    ok('T134 每组 50 个，只显示单词和音标，释义先收起，没有例句，撤销先不能点', s0.n === '1 / 50' && s0.mean && s0.undo && !s0.ex, JSON.stringify(s0));
    await p.click('.brush-card .br-wline .ph'); await p.waitForTimeout(100);
    ok('T134 点卡片翻出释义', await p.evaluate(() => !document.querySelector('.br-mean').hidden && document.querySelector('.br-mean').textContent.length > 0));
    await p.click('#br-yes'); await p.waitForTimeout(150);
    const k1 = (await idbAll(p)).find(x => x.kind === 'wgw' && x.id === 'wgw_en_' + first.trim());
    ok('T134 认识：记为已掌握（同「标记为已掌握」），换下一个词', !!k1?.data.known && (await p.textContent('.meta-row .muted')) === '2 / 50' && (await p.textContent('.brush-card .say-w')) !== first, JSON.stringify(k1?.data));
    await p.click('#br-undo'); await p.waitForTimeout(150);
    ok('T134 撤销：回到上一个词，已掌握记录撤掉', (await p.textContent('.brush-card .say-w')) === first && !(await idbAll(p)).some(x => x.kind === 'wgw' && x.id === 'wgw_en_' + first.trim() && !x.deleted && x.data?.known));
    await p.click('#br-no'); await p.waitForTimeout(150);
    const k2 = (await idbAll(p)).find(x => x.kind === 'wgw' && x.id === 'wgw_en_' + first.trim());
    ok('T134 不认识：排进学新词（want），不算今天的新词', !!k2?.data.want && !k2.data.known, JSON.stringify(k2?.data));
    // 手机滑动：右滑认识、左滑不认识
    const sw = async dx => { const b = await p.$eval('.brush-card', e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      const cdp = await p.context().newCDPSession(p); const pt = x => [{ x, y: b.y }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(b.x) });
      for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(b.x + dx * i / 6) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(200); };
    const lay = await p.evaluate(() => [...document.querySelectorAll('.br-btns button')].map(b => [b.textContent, Math.round(b.getBoundingClientRect().top), Math.round(b.getBoundingClientRect().width)]));
    ok('T134 按钮从上到下：认识 / 不确定 / 不认识，同宽整行', lay.map(x => x[0]).join() === '认识,不确定,不认识' && lay[0][1] < lay[1][1] && lay[1][1] < lay[2][1] && new Set(lay.map(x => x[2])).size === 1, JSON.stringify(lay));
    const wu = (await p.textContent('.brush-card .say-w')).trim(); await p.click('#br-unsure'); await p.waitForTimeout(150);
    const ku = (await idbAll(p)).find(x => x.kind === 'wgw' && x.id === 'wgw_en_' + wu)?.data;
    ok('T134 不确定：不标掌握，排进学新词（标 unsure）', !!ku?.want && !!ku.unsure && !ku.known, JSON.stringify(ku));
    await p.click('#br-undo'); await p.waitForTimeout(150);
    ok('T134 撤销能撤回不确定', (await p.textContent('.brush-card .say-w')).trim() === wu && !(await idbAll(p)).some(x => x.kind === 'wgw' && x.id === 'wgw_en_' + wu && !x.deleted && x.data?.want));
    await p.click('#br-unsure'); await p.waitForTimeout(150);
    { const k = await p.evaluate(() => (window.__sfx || []).filter(x => /^brush/.test(x)));
      ok('T134 刷词三键各出一声轻音（认识/不认识/不确定），撤销不响', JSON.stringify(k) === JSON.stringify(['brushKnown', 'brushUnknown', 'brushUnsure', 'brushUnsure']), JSON.stringify(k)); }
    const w2 = (await p.textContent('.brush-card .say-w')).trim(); await sw(160);
    const w3 = (await p.textContent('.brush-card .say-w')).trim(); await sw(-160);
    const all = await idbAll(p); const g = w => all.find(x => x.kind === 'wgw' && x.id === 'wgw_en_' + w)?.data;
    ok('T134 右滑认识、左滑不认识', !!g(w2)?.known && !!g(w3)?.want && (await p.textContent('.meta-row .muted')) === '5 / 50', `${w2}:${JSON.stringify(g(w2))} ${w3}:${JSON.stringify(g(w3))}`);
    for (let i = 0; i < 46; i++) await p.click(i % 2 ? '#br-no' : '#br-yes');
    await p.waitForSelector('.done-num');
    const d = (await p.textContent('#view')).replace(/\s+/g, ' ');
    ok('T134 一组完成：认识 N 个 · 不认识 M 个，「再刷一组」「返回」', /认识 24 · 不确定 1 · 不认识 25/.test(d) && !!(await p.$('#br-more')) && !!(await p.$('#home')), d.slice(0, 120));
    await p.click('#br-more'); await p.waitForSelector('.brush-card');
    const seen = new Set(all.filter(x => x.kind === 'wgw').map(x => x.id.slice(7)));
    ok('T134 再刷一组：刷过的词不再出现', !seen.has((await p.textContent('.brush-card .say-w')).trim()) && (await p.textContent('.meta-row .muted')) === '1 / 50');
    await p.click('#back'); await p.waitForSelector('#go-learn'); await p.click('#go-learn'); await p.waitForSelector('.study-card .say-w');
    ok('T134 不认识的词下次「开始学习」先学', (await p.textContent('.study-card .say-w')).trim() === first.trim(), await p.textContent('.study-card .say-w'));
    ok('T134 无脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T100 词频背单词（#130）：选择词库页顶部切换「考试背单词 / 词频背单词」；词频 13 册分四个阶段；选了以后一个词族一张卡、卡上列同族词
  { const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.evaluate(() => { location.hash = '#/lex'; }); await p.waitForSelector('.lex-tabs');
    const t0 = await p.evaluate(() => ({ tabs: [...document.querySelectorAll('.lex-tabs button')].map(x => x.textContent + ':' + x.getAttribute('aria-selected')), fam: document.querySelectorAll('.bookrow[data-id^="fam:"]').length, exam: document.querySelectorAll('.bookrow[data-id^="tag:"]').length }));
    ok('T100 选择词库页顶部有「考试背单词 / 词频背单词」，默认考试背单词，不列词频词库', t0.tabs.join() === '考试背单词:true,词频背单词:false' && t0.fam === 0 && t0.exam >= 7, JSON.stringify(t0));
    await p.click('.lex-tabs button[data-t="fam"]'); await p.waitForSelector('.bookrow[data-id^="fam:"]');
    const t1 = await p.evaluate(() => ({ heads: [...document.querySelectorAll('.section-title')].map(x => x.textContent), names: [...document.querySelectorAll('.bookrow[data-id^="fam:"] h3')].map(x => x.textContent), range: document.querySelector('.bookrow[data-id="fam:1"] .bk-range')?.textContent, total: document.querySelector('.bookrow[data-id="fam:1"] .stats b')?.textContent, exam: document.querySelectorAll('.bookrow[data-id^="tag:"]:not(.cur)').length, src: document.querySelector('.lex-src')?.textContent }));
    ok('T100 词频背单词：四个阶段 13 册（基础 2、进阶 4、高阶 5、超高手 2），每册写词频范围', t1.names.length === 13 && JSON.stringify(t1.heads.slice(1)) === JSON.stringify(['基础阶段', '进阶阶段', '高阶阶段', '超高手阶段']) && t1.names[0] === '基础阶段 1' && t1.names[12] === '超高手阶段 2' && t1.range === '词频第 1–1,500 个词族' && +t1.total > 1400 && +t1.total <= 1500 && t1.exam === 0 && /BNC\/COCA/.test(t1.src), JSON.stringify(t1));
    await p.click('.bookrow[data-id="fam:1"] .bk-pick'); await p.waitForSelector('.est-card');
    const cf = (await idbAll(p)).find(x => x.id === 'wgconf')?.data;
    ok('T100 选「基础阶段 1」：换成该词库，回到主页', cf.book === 'fam:1' && /基础阶段 1/.test(await p.textContent('.book-name')), JSON.stringify({ book: cf.book }));
    await p.evaluate(() => { location.hash = '#/lex'; }); await p.waitForSelector('.lex-tabs');
    ok('T100 当前词库是词频词库时，打开选择词库页停在「词频背单词」', (await p.getAttribute('.lex-tabs button[data-t="fam"]', 'aria-selected')) === 'true' && !!(await p.$('.bookrow.cur[data-id="fam:1"]')));
    await p.evaluate(() => { location.hash = '#/learn'; }); await p.waitForSelector('#st-next');
    let fam = null, words = [];
    for (let i = 0; i < 12 && !fam; i++) { words.push(await p.evaluate(() => document.querySelector('.study-card .w')?.textContent.trim())); fam = await p.evaluate(() => document.querySelector('.study-card .ws-fam')?.textContent || null); if (!fam) { if (!(await p.$('#st-next'))) break; await p.click('#st-next'); await p.waitForTimeout(450); } }
    ok('T100 学习卡片：一个词族一张卡，卡片列出同族词（新词顺序照 #75）', !!fam && /^同族词：/.test(fam), JSON.stringify({ words, fam }));
    ok('T100 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T94c 欢迎页刚翻完页、动画没停稳时点 Start（100ms 内），第一下就进入目标页语言（创始人 2026-12-16 报 bug）
  { const { c, p } = await ctx({ items: [], settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 }); await p.waitForTimeout(600);
    const cdp = await c.newCDPSession(p); const T = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    await T('touchStart', 300, 300); for (let i = 1; i <= 6; i++) { await T('touchMove', 300 - i * 30, 302); await p.waitForTimeout(16); } await T('touchEnd');
    await p.waitForTimeout(100);
    const b = await p.$eval('#hello-start', e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await T('touchStart', b[0], b[1]); await p.waitForTimeout(70); await T('touchEnd'); await p.waitForTimeout(700);
    const txt = await p.evaluate(() => document.querySelector('.hello') ? 'still hello' : document.querySelector('#view')?.textContent.slice(0, 40));
    ok('T94c 翻页动画中点 Start 第一下就生效，进入日语的问题页', /日语/.test(txt), txt);
    ok('T94c 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T84b 减少动态效果：欢迎页两句直接显示，不轮换
  { const { c, p } = await ctx({ items: [], settings: { keyMode: 'off' } });
    await p.emulateMedia({ reducedMotion: 'reduce' }); await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 });
    ok('T84 减少动态效果：两句都直接显示', (await p.$$('.h-l.on.still')).length === 2);
    await c.close(); }

  // T87 答题后只留单词卡片（#111）：选对绿色反馈（方案 2），选错摇一下、底部红色写出正确答案；390 宽一屏放得下；减少动态效果时只变色
  { const mk = (w, s) => [item('wgw', 'wgw_en_' + w, { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_' + w, { s: [s], at: 1 })];
    const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:cet4', round: 0, qtypes: { choice: true, rate: false }, maxExtra: 2 }),
      ...mk('pile', { en: 'I want to pile it now.', m: '义1', p: 'v', v: 2 })];
    for (const reduce of [false, true]) {
      const { c, p } = await ctx({ items, settings: { keyMode: 'off' }, mobile: 390 });
      await p.addInitScript(() => { window.__vib = []; navigator.vibrate = a => { window.__vib.push(a); return true; }; });
      if (reduce) await p.emulateMedia({ reducedMotion: 'reduce' });
      await p.goto(BASE + '#/review'); await p.waitForSelector('#qbox .opt');
      const mean = await p.evaluate(async () => (await (await fetch('data/en.json')).json()).rows.find(x => x[0] === 'pile')[2]);
      const verbLines = mean.split('\n').filter(l => /^v[ti]?\.\s/.test(l)).map(l => l.replace(/^[a-z]+\.\s*/, '').replace(/\s+/g, ''));
      const opts = await p.$$eval('#qbox .opt span:last-child', a => a.map(x => x.textContent));
      const good = opts.find(o => verbLines.includes(o.replace(/\s+/g, '')));
      await p.tap(`#qbox .opt:has-text("${good.slice(0, 12)}")`); await p.waitForTimeout(560);
      const fb = await p.evaluate(() => { const b = document.querySelector('#qbox .opt.ok-pick'); const f = b?.querySelector('.fill'); return b && { txt: b.textContent, fill: f && getComputedStyle(f).backgroundColor, fillT: f && getComputedStyle(f).transform, white: b.classList.contains('okw'), ck: !!b.querySelector('.ck path'), ckOff: b.querySelector('.ck path') && getComputedStyle(b.querySelector('.ck path')).strokeDashoffset, dim: document.querySelectorAll('#qbox .opt.dim2').length, sent: !!document.querySelector('.sent-card'), vib: window.__vib }; });
      if (!reduce) ok('T87 选对（选择释义）：绿色从点的位置铺开、文字变白、勾号描线画完、其他三项变淡，安卓轻震两下（#128 ⑤）', fb && fb.fill === 'rgb(31, 169, 113)' && fb.white && fb.ck && parseFloat(fb.ckOff) < 1 && fb.dim === 3 && JSON.stringify(fb.vib) === '[[12,40,12]]', JSON.stringify(fb));
      else ok('T87 减少动态效果：选对直接变色、勾号直接显示（没有铺开动画）', fb && fb.fill === 'rgb(31, 169, 113)' && fb.fillT === 'none' && fb.white && parseFloat(fb.ckOff) === 0, JSON.stringify(fb));
      await p.waitForTimeout(1100);
      const r = await p.evaluate(() => ({ card: !!document.querySelector('#reveal .word-card'), next: !!document.querySelector('#next'), done: !!document.querySelector('.done-big') }));
      ok(`T87 ${reduce ? '减少动态效果：' : ''}答对后不出单词卡，约 0.8 秒后直接进下一题（只有一题 → 本轮完成）（#127）`, !r.card && !r.next && r.done, JSON.stringify(r));
      ok('T87 没有脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close();
    }
    // 选错：选的那项变红摇一下，然后只留卡片，底部红色写出正确答案；「不认识」也写出正确答案
    { const { c, p } = await ctx({ items, settings: { keyMode: 'off' }, mobile: 390 });
      await p.goto(BASE + '#/review'); await p.waitForSelector('#qbox .opt');
      const mean = await p.evaluate(async () => (await (await fetch('data/en.json')).json()).rows.find(x => x[0] === 'pile')[2]);
      const verbLines = mean.split('\n').filter(l => /^v[ti]?\.\s/.test(l)).map(l => l.replace(/^[a-z]+\.\s*/, '').replace(/\s+/g, ''));
      const opts = await p.$$eval('#qbox .opt span:last-child', a => a.map(x => x.textContent));
      const bad = opts.find(o => !verbLines.includes(o.replace(/\s+/g, '')));
      await p.tap(`#qbox .opt:has-text("${bad.slice(0, 12)}")`); await p.waitForTimeout(420);
      const shx = await p.evaluate(() => { const b = document.querySelector('#qbox .opt.wrong'), r = document.querySelector('#qbox .opt.right'); return { fill: getComputedStyle(b.querySelector('.fill')).backgroundColor, white: b.classList.contains('badw'), hint: r.classList.contains('hint'), rdim: r.classList.contains('dim2'), dim: document.querySelectorAll('#qbox .opt.dim2').length, pulse: getComputedStyle(r).animationName }; });
      const sh = shx.fill === 'rgb(194, 51, 61)' && shx.white && shx.hint && !shx.rdim && shx.dim === 2 && shx.pulse === 'opt-pulse' ? 'bad-shake' : JSON.stringify(shx);
      await p.waitForSelector('#next');
      const r = await p.evaluate(() => ({ sent: !!document.querySelector('.sent-card'), info: document.querySelector('.next-info').textContent.replace(/\s+/g, ''), color: getComputedStyle(document.querySelector('.res.bad')).color, fit: document.querySelector('#next').getBoundingClientRect().bottom <= innerHeight }));
      ok('T87 选错：红色从点的位置铺开、正确项绿框闪光圈（正确项不变淡），之后只留单词卡片，底部红色「回答错误 正确答案：…」', sh === 'bad-shake' && !r.sent && /^回答错误正确答案：/.test(r.info) && verbLines.some(l => r.info.includes(l)) && r.color === 'rgb(194, 51, 61)' && r.fit, JSON.stringify({ sh, r }));
      await p.screenshot({ path: '/tmp/wordgo-bad-after.png' });
      ok('T87 选错没有脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
  }
  // T87c 答对后点任意处立即进下一题；下一题出现头 300ms 点选项无效（防连点误选，#127）
  { const mk = (w, s) => [item('wgw', 'wgw_en_' + w, { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_' + w, { s: [s], at: 1 })];
    const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:cet4', round: 0, qtypes: { choice: true, rate: false }, maxExtra: 2 }),
      ...mk('pile', { en: 'I want to pile it now.', m: '义1', p: 'v', v: 2 }), ...mk('state', { en: 'They state it now.', m: '义2', p: 'v', v: 2 })];
    const { c, p } = await ctx({ items, settings: { keyMode: 'off' }, mobile: 390 });
    await p.goto(BASE + '#/review'); await p.waitForSelector('#qbox .opt');
    const rows = await p.evaluate(async () => (await (await fetch('data/en.json')).json()).rows.filter(x => x[0] === 'pile' || x[0] === 'state').map(x => [x[0], x[2]]));
    const goodOf = async () => { const w = await p.evaluate(() => document.querySelector('.sent-en b')?.textContent.trim().toLowerCase()); const m = rows.find(x => w.startsWith(x[0]))[1]; const lines = m.split('\n').filter(l => /^v[ti]?\.\s/.test(l)).map(l => l.replace(/^[a-z]+\.\s*/, '').replace(/\s+/g, '')); const opts = await p.$$eval('#qbox .opt span:last-child', a => a.map(x => x.textContent)); return { w, good: opts.find(o => lines.includes(o.replace(/\s+/g, ''))) }; };
    const q1 = await goodOf(); const t0 = Date.now();
    await p.tap(`#qbox .opt:has-text("${q1.good.slice(0, 12)}")`); await p.waitForTimeout(120);
    await p.mouse.click(195, 300); await p.waitForSelector('#qbox:not([data-done]) .opt'); const dt = Date.now() - t0;
    const q2w = await p.evaluate(() => document.querySelector('.sent-en b')?.textContent.trim().toLowerCase());
    ok('T87c 答对后点任意处立即进下一题（不等 0.8 秒、不出单词卡）', q2w && q2w !== q1.w && dt < 700 && !(await p.$('#reveal .word-card')), JSON.stringify({ q1: q1.w, q2w, dt }));
    await p.click('#qbox .opt'); await p.waitForTimeout(100);
    ok('T87c 下一题出现头 300ms 点选项无效（防连点误选）', !(await p.$('#qbox[data-done]')));
    await p.waitForTimeout(350); const q2 = await goodOf(); await p.click('#qbox [data-x="dunno"]'); await p.waitForSelector('#next');
    ok('T87c 答错 / 不认识照旧出单词卡和「下一个」', !!(await p.$('#reveal .word-card')), q2.w);
    ok('T87c 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T89 音效（#128）：只在学习结果处出声；按钮、图标、开关、「下一个」都不出声；答对音不变
  { const { c, p } = await ctx({ items: base([], 3), settings: { keyMode: 'off', soundVolume: 60 }, mobile: 390 });
    await p.addInitScript(() => { window.__osc = []; const O = (window.AudioContext || window.webkitAudioContext).prototype; const co = O.createOscillator, cg = O.createGain;
      O.createOscillator = function () { const o = co.call(this); const rec = { f: [], r: [] }; window.__osc.push(rec); const sv = o.frequency.setValueAtTime.bind(o.frequency), er = o.frequency.exponentialRampToValueAtTime.bind(o.frequency);
        o.frequency.setValueAtTime = (f, t) => { rec.f.push(f); return sv(f, t); }; o.frequency.exponentialRampToValueAtTime = (f, t) => { rec.r.push(f); return er(f, t); };
        const ty = Object.getOwnPropertyDescriptor(OscillatorNode.prototype, 'type'); Object.defineProperty(o, 'type', { set(v) { rec.type = v; ty.set.call(o, v); }, get() { return ty.get.call(o); } }); return o; };
      O.createGain = function () { const g = cg.call(this); const sv = g.gain.setValueAtTime.bind(g.gain), er = g.gain.exponentialRampToValueAtTime.bind(g.gain); const rec = { s: [], r: [] }; (window.__gain ||= []).push(rec);
        g.gain.setValueAtTime = (v, t) => { rec.s.push(+v.toFixed(4)); return sv(v, t); }; g.gain.exponentialRampToValueAtTime = (v, t) => { rec.r.push(+v.toFixed(4)); return er(v, t); }; return g; }; });
    const cdp = await c.newCDPSession(p);
    const hit = async sel => { const b = await p.$eval(sel, e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }); await p.evaluate(() => { window.__sfxLog = []; window.__osc = []; window.__gain = []; });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b[0], y: b[1], id: 1 }] }); await p.waitForTimeout(60); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(400);
      return p.evaluate(() => ({ log: window.__sfxLog.map(x => x.kind), lg: window.__sfxLog.map(x => x.gain && +x.gain.toFixed(2)), osc: window.__osc, gain: window.__gain })); };
    await p.goto(BASE); await p.waitForSelector('#go-learn'); await p.waitForTimeout(300);
    const tapS = await hit('#menu-btn'); await p.waitForSelector('.opts-sheet');
    ok('T89 图标按钮（☰）不出声（#128：只在学习结果处出声）', tapS.log.length === 0 && tapS.osc.length === 0, JSON.stringify(tapS));
    const st0 = await p.isChecked('#o-say'); const sw1 = await hit('label:has(#o-say)'); const sw2 = await hit('label:has(#o-say)');
    const onS = st0 ? sw2 : sw1, offS = st0 ? sw1 : sw2;
    ok('T89 开关打开、关闭都不出声（#128）', onS.log.length === 0 && onS.osc.length === 0 && offS.log.length === 0 && offS.osc.length === 0, JSON.stringify({ onS, offS }));
    await p.mouse.click(20, 600); await p.waitForTimeout(300);
    const clk = await hit('#go-learn'); await p.waitForSelector('#st-next');
    ok('T89 主按钮不出声（#128）', clk.log.length === 0 && clk.osc.length === 0, JSON.stringify(clk));
    while (await p.$('#st-next')) { await p.click('#st-next'); await p.waitForTimeout(30); }
    await p.waitForSelector('#qbox button[data-g="3"]');
    const ok3 = await hit('#qbox button[data-g="3"]');
    ok('T89 答对音：三角波 784 / 988 / 1175 / 1568Hz 往上跳（欢快三连跳），峰值 0.2、0.2、0.2、0.22 × 2', JSON.stringify(ok3.osc.filter(o => o.type === 'triangle').map(o => o.f[0])) === '[784,988,1175,1568]' && JSON.stringify(ok3.gain.map(g => g.r[0])) === '[0.4,0.4,0.4,0.44]', JSON.stringify(ok3));
    await p.waitForSelector('#next'); const nav = await hit('#next');
    ok('T89 「下一个」不出翻页音（#128）', nav.log.length === 0 && nav.osc.length === 0, JSON.stringify(nav));
    ok('T89 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T91 共用界面组件（#46）：设置首页顺序、「声音」页、「显示」页、数值带 %、☰ 和设置两处同步、二级页页名、返回图标底色、同步失败点按重试
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { keyMode: 'off', rate: 0.9, soundVolume: 30 } });
    await p.goto(BASE + '#/settings'); await p.waitForSelector('.ui-setlist');
    ok('T91 设置首页用共用列表（.ui-setlist），没有方框勾选', (await p.$$('.ui-setlist .ui-setrow')).length === 5 && !(await p.$('#view input[type=checkbox]:not([role=switch])')));
    await p.goto(BASE + '#/settings/sound'); await p.waitForSelector('#s-vol');
    const snd = await p.evaluate(() => ({ vol: document.querySelector('#s-vol-v').textContent, rate: document.querySelector('#s-rate-v').textContent, say: !!document.querySelector('#s-say[role=switch]'), title: document.querySelector('#page-title').textContent, tv: !document.querySelector('#page-title').hidden }));
    ok('T91 「声音」页：音效音量、自动朗读、语速，数值带 %；顶部页名「声音」', snd.vol === '30%' && snd.rate === '90%' && snd.say && snd.title === '声音' && snd.tv, JSON.stringify(snd));
    await p.fill('#s-rate', '110'); await p.dispatchEvent('#s-rate', 'input');
    await p.fill('#s-vol', '50'); await p.dispatchEvent('#s-vol', 'input');
    const saved = await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('wg_settings')); return { rate: s.rate, vol: s.soundVolume, v: document.querySelector('#s-rate-v').textContent }; });
    ok('T91 拖动语速、音量：立即保存（110% → 1.1）', Math.abs(saved.rate - 1.1) < 1e-9 && saved.vol === 50 && saved.v === '110%', JSON.stringify(saved));
    await p.click('#menu-btn'); await p.waitForSelector('.opts-box #o-rate');
    const m = await p.evaluate(() => ({ vol: document.querySelector('#o-vol-v').textContent, rate: document.querySelector('#o-rate-v').textContent }));
    ok('T91 ☰ 里的音量、语速和「声音」页一致，带 %', m.vol === '50%' && m.rate === '110%', JSON.stringify(m));
    await p.click('label:has(#o-zh)'); await p.waitForTimeout(100);
    await p.mouse.click(20, 500); await p.waitForTimeout(250);
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#st-zh');
    const sd = await p.evaluate(() => ({ zh: document.querySelector('#st-zh').checked, parts: [...document.querySelectorAll('#view input[data-show]')].length, title: document.querySelector('#page-title').textContent }));
    ok('T91 ☰ 关掉「例句翻译」后，「学习」设置里同一开关也是关的；单词卡片各部分在设置里也有', !sd.zh && sd.parts === 4 && sd.title === '学习', JSON.stringify(sd));
    await p.click('label:has(#st-zh)'); await p.waitForTimeout(100);
    ok('T91 在设置里打开「例句翻译」，☰ 同步', !(await p.evaluate(() => document.documentElement.classList.contains('no-zh'))) && (await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings')).showZh)) === true);
    await p.goto(BASE + '#/settings/display'); await p.waitForSelector('#ui-d-size');
    const dp = await p.evaluate(() => ({ labels: [...document.querySelectorAll('.ui-display .ui-field-label, .ui-display .ui-slider-label')].map(x => x.textContent), sizes: [...document.querySelectorAll('#ui-d-size button')].map(b => b.textContent), on: document.querySelector('#ui-d-size button.on')?.textContent, br: document.querySelector('#ui-d-br-v').textContent }));
    ok('T91 「显示」页：字号（四档）→ 字体 → 深色模式 → 亮度（#138 只剩海鸥，主题一行不显示）', JSON.stringify(dp.labels) === JSON.stringify(['字号', '字体', '深色模式', '亮度']) && dp.sizes.join() === '小,标准,大,特大' && dp.on === '标准' && dp.br === '100%', JSON.stringify(dp));
    await p.click('#ui-d-size button[data-v="1.2"]'); await p.waitForTimeout(100);
    const fs = await p.evaluate(() => ({ v: getComputedStyle(document.documentElement).getPropertyValue('--fs').trim(), s: JSON.parse(localStorage.getItem('wg_settings')).fontScale }));
    await p.click('#menu-btn'); await p.waitForSelector('.opts-box #o-fs');
    const mfs = await p.$eval('#o-fs button.on', b => b.textContent);
    ok('T91 「显示」页改字号「大」：立即生效，☰ 里也是「大」', fs.v === '1.2' && fs.s === 1.2 && mfs === '大', JSON.stringify({ fs, mfs }));
    await p.mouse.click(20, 500); await p.waitForTimeout(250);
    const back = await p.evaluate(() => { const b = getComputedStyle(document.querySelector('#back')); return { bg: b.backgroundColor, r: b.borderRadius, w: b.width }; });
    ok('T91 返回图标有底色（圆底）', back.bg !== 'rgba(0, 0, 0, 0)' && back.r === '50%' && back.w === '40px', JSON.stringify(back));
    await p.goto(BASE + '#/plan'); await p.waitForSelector('#pl-round');
    ok('T91 学习计划页顶部页名「学习计划」', (await p.textContent('#page-title')) === '学习计划');
    await p.goto(BASE + '#/settings'); await p.waitForSelector('.ui-setlist');
    ok('T91 一级页面没有页名', await p.$eval('#page-title', e => e.hidden));
    ok('T91 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { keyMode: 'off' } });
    st.sb.failUpsert = 99;
    await p.addInitScript(() => { window.__toasts = []; const t = setInterval(() => { const el = document.querySelector('#toast'); if (!el) return; clearInterval(t); new MutationObserver(() => { if (el.textContent) window.__toasts.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true }); }, 20); });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    await p.waitForFunction(() => document.querySelector('#toast.show.tap'), null, { timeout: 20000 }).catch(() => {});
    const t0 = await p.evaluate(() => ({ text: document.querySelector('#toast').textContent, tap: document.querySelector('#toast').classList.contains('tap'), pe: getComputedStyle(document.querySelector('#toast')).pointerEvents }));
    st.sb.failUpsert = 0; const posts = () => st.sb.log.filter(x => x.method === 'POST' && /items/.test(x.path)).length; const up0 = posts();
    await p.click('#toast'); await p.waitForTimeout(1500);
    const t1 = await p.evaluate(() => ({ show: document.querySelector('#toast').classList.contains('show') && /同步失败/.test(document.querySelector('#toast').textContent), tap: document.querySelector('#toast').classList.contains('tap') }));
    ok('T91 同步失败提示「同步失败，点按重试」，可以点按', t0.text === '同步失败，点按重试' && t0.tap && t0.pe === 'auto', JSON.stringify(t0));
    ok('T91 点按提示：提示收起并立即重试（这次成功，不再提示）', !t1.show && !t1.tap && posts() > up0, JSON.stringify({ t1, up0, up1: posts() }));
    ok('T91 同步失败点按重试：没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T92 审核 R116-1：设置页开着时在 ☰ 里改设置，关菜单后页面跟着变；R116-2：320 宽深色主页「词汇量」不竖排
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off', soundVolume: 30, autoSay: false } });
    const closeMenu = async () => { await p.mouse.click(20, 500); await p.waitForTimeout(300); };
    await p.goto(BASE + '#/settings/sound'); await p.waitForSelector('#s-vol');
    await p.click('#menu-btn'); await p.waitForSelector('.opts-box #o-vol');
    await p.fill('#o-vol', '85'); await p.dispatchEvent('#o-vol', 'input'); await p.click('label:has(#o-say)'); await closeMenu();
    const snd = await p.evaluate(() => ({ v: document.querySelector('#s-vol').value, t: document.querySelector('#s-vol-v').textContent, say: document.querySelector('#s-say').checked }));
    ok('T92 声音页开着时 ☰ 改音量、自动朗读：关菜单后页面显示 85%、自动朗读开', snd.v === '85' && snd.t === '85%' && snd.say, JSON.stringify(snd));
    await p.goto(BASE + '#/settings/display'); await p.waitForSelector('#ui-d-size');
    await p.click('#menu-btn'); await p.waitForSelector('.opts-box #o-fs'); await p.click('#o-fs button[data-v="1.4"]'); await closeMenu();
    ok('T92 显示页开着时 ☰ 选「特大」：页面字号也选中「特大」', (await p.$eval('#ui-d-size button.on', b => b.textContent)) === '特大');
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#st-zh');
    await p.click('#menu-btn'); await p.waitForSelector('.opts-box #o-zh'); await p.click('label:has(#o-zh)'); await closeMenu();
    ok('T92 学习设置开着时 ☰ 关「例句翻译」：页面开关也关了', !(await p.isChecked('#st-zh')));
    ok('T92 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T92b 320 宽主页顶部（R116-2）
  for (const [skin, theme] of [['gull', 'dark'], ['gull', 'light']]) { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off', skin, theme }, mobile: 320 });
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.waitForTimeout(300);
    const r = await p.evaluate(() => { const s = document.querySelector('.est-card .est span'), a = document.querySelector('.est-card .ht-re'), bx = document.querySelector('.ht-box').getBoundingClientRect(), ar = a.getBoundingClientRect(), num = document.querySelector('.est-card .est b').getBoundingClientRect(); const lh = x => parseFloat(getComputedStyle(x).fontSize) * 1.8; return { span: s.getBoundingClientRect().height < lh(s), inBox: ar.right <= bx.right && ar.left >= bx.left, apart: num.right <= ar.left, w: Math.round(ar.width) }; });
    ok(`T92 320 宽 ${skin} ${theme} 主页：「词汇量」一行；竖排「重新测试」在词汇量卡里、不压数字`, r.span && r.inBox && r.apart && r.w === 64, JSON.stringify(r));
    await c.close(); }
  // T93 词汇量测试介绍（#120）：英语第一次点「词汇量测试」直接打开 8 页介绍；按钮和真实触摸横滑翻页、只出翻页音；跳过；最后一页直接开始测试；之后直接进选择页、底部可再打开；系统返回只关介绍；日语不出
  { const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off' }, mobile: 390, vtIntro: true });
    const cdp = await c.newCDPSession(p);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    const cur = () => p.evaluate(() => { const sl = [...document.querySelectorAll('#vt-intro .vti-slide')]; const i = sl.findIndex(x => x.classList.contains('cur')); return { i, h: sl[i]?.querySelector('h2').textContent, n: sl.length, dots: document.querySelectorAll('#vt-intro .vti-dots i').length }; });
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.click('.est-card a[href="#/test"]');
    await p.waitForSelector('#vt-intro.on'); await p.waitForTimeout(450);
    const c0 = await cur();
    ok('T93 第一次点「词汇量测试」：直接打开测试介绍第 1 页「测试方法」，共 8 页，右上有「跳过」', c0.i === 0 && c0.h === '测试方法' && c0.n === 8 && c0.dots === 8 && (await p.textContent('#vi-skip')) === '跳过' && (await p.isDisabled('#vi-prev')), JSON.stringify(c0));
    await p.screenshot({ path: '/tmp/wordgo-vti-1.png' });
    await p.evaluate(() => { window.__sfx = []; });
    await p.tap('#vi-next'); await p.waitForTimeout(500);
    const c1 = await cur(), s1 = await p.evaluate(() => window.__sfx.slice());
    ok('T93 「下一页」翻到第 2 页「按词族计数」，只出翻页「刷刷」声、不出按钮声（#128 例外）', c1.i === 1 && c1.h === '按词族计数' && s1.includes('page') && !s1.includes('click') && !s1.includes('tap'), JSON.stringify({ c1, s1 }));
    const vb = await (await p.$('#vi-vp')).boundingBox(); const y = vb.y + vb.height / 2;
    await touch('touchStart', vb.x + vb.width * 0.8, y); for (let k = 1; k <= 8; k++) { await touch('touchMove', vb.x + vb.width * (0.8 - k * 0.06), y); await p.waitForTimeout(16); } await touch('touchEnd'); await p.waitForTimeout(500);
    const c2 = await cur();
    ok('T93 手指向左滑：翻到第 3 页「基础测试」', c2.i === 2 && c2.h === '基础测试', JSON.stringify(c2));
    await touch('touchStart', vb.x + vb.width * 0.5, y); for (let k = 1; k <= 4; k++) { await touch('touchMove', vb.x + vb.width * (0.5 - k * 0.03), y); await p.waitForTimeout(16); } await touch('touchEnd'); await p.waitForTimeout(500);
    ok('T93 滑得不够远（12%）：弹回原页', (await cur()).i === 2);
    for (let k = 0; k < 5; k++) { await p.tap('#vi-next'); await p.waitForTimeout(450); }
    const c5 = await cur();
    const last = await p.evaluate(() => ({ next: getComputedStyle(document.querySelector('#vi-next')).visibility, picks: [...document.querySelectorAll('#vt-intro .vti-slide.cur [data-m]')].map(b => b.textContent) }));
    await p.screenshot({ path: '/tmp/wordgo-vti-6.png' });
    ok('T93 最后一页「开始测试」：「下一页」隐藏，直接给「开始基础测试」「开始进阶测试」', c5.i === 7 && c5.h === '开始测试' && last.next === 'hidden' && last.picks.join() === '开始基础测试,开始进阶测试', JSON.stringify({ c5, last }));
    await p.goBack(); await p.waitForTimeout(500);
    ok('T93 介绍开着按系统返回：只关介绍，留在测试选择页', !(await p.$('#vt-intro')) && (await p.evaluate(() => location.hash)) === '#/test' && !!(await p.$('#t-basic')));
    await p.goto(BASE); await p.waitForSelector('.est-card'); await p.click('.est-card a[href="#/test"]'); await p.waitForSelector('#t-basic'); await p.waitForTimeout(500);
    const sel = await p.evaluate(() => ({ intro: !!document.querySelector('#vt-intro'), cards: [...document.querySelectorAll('.vt-sel .vti-pick b')].map(x => x.textContent), re: document.querySelector('#vt-reintro')?.textContent, title: document.querySelector('#page-title').textContent }));
    ok('T93 第二次点「词汇量测试」：直接进选择页（基础测试、进阶测试），底部「查看测试介绍」', !sel.intro && sel.cards.join() === '基础测试,进阶测试' && sel.re === '查看测试介绍' && sel.title === '词汇量测试', JSON.stringify(sel));
    await p.tap('#vt-reintro'); await p.waitForSelector('#vt-intro.on'); await p.waitForTimeout(450);
    await p.tap('#vi-skip'); await p.waitForTimeout(500);
    ok('T93 「查看测试介绍」可再打开；「跳过」关掉后回到选择页', !(await p.$('#vt-intro')) && !!(await p.$('#t-basic')));
    await p.tap('#vt-reintro'); await p.waitForSelector('#vt-intro.on'); await p.waitForTimeout(450);
    for (let k = 0; k < 7; k++) { await p.tap('#vi-next'); await p.waitForTimeout(420); }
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
    await p.goto(BASE + '#/settings/display'); await p.waitForSelector('#ui-d-dark');
    ok('T40 → #138 设置「显示」页不再有「主题」一行（只剩海鸥）', !(await p.$('#d-skin')) && !/小狗/.test(await p.textContent('#view')));
    await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('wg_settings') || '{}'); s.skin = 'dog'; localStorage.setItem('wg_settings', JSON.stringify(s)); });
    await p.reload(); await p.waitForSelector('#ui-d-dark');
    const d = await look();
    ok('T40 → #138 原来用小狗的：打开后自动换成海鸥（配色、图标、manifest），设置里也改成海鸥', d.skin === 'gull' && /gull\/icon-192/.test(d.icon) && d.manifest === 'manifest.webmanifest' && JSON.parse(await p.evaluate(() => localStorage.getItem('wg_settings'))).skin === 'gull', JSON.stringify(d));
    await p.goto(BASE + '#/settings/display'); await p.waitForSelector('#ui-d-dark'); await p.click('#ui-d-dark button[data-v="dark"]'); await p.waitForTimeout(100);
    const dk = await look();
    const gk = dk;
    ok('T40 深色模式：以皇家蓝 #001A4A 为底，当前页黄色', dk.bg === 'rgb(0, 26, 74)' && gk.bg === 'rgb(0, 26, 74)' && gk.on === 'rgb(255, 197, 49)' && gk.tc === '#001A4A' && gk.skin === 'gull', JSON.stringify({ dk: dk.bg, gk: gk.bg, on: gk.on, tc: gk.tc }));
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
    for (const [skin, theme] of [['gull', 'light'], ['gull', 'dark']]) {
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
    // 2026-12-16 海鸥桌面图标换成「Go 单词卡」（icons/gull/icon.svg 仍是 App 内海鸥插图，不换）；小狗仍是无字版
    const GO = '/mnt/project-files/单词go/主题图标/新图标-Go卡片/';
    if (fs.existsSync(NEW)) ok('T49 小狗图标与定稿无字版一致；海鸥 App 内插图 icon.svg 仍是无字版', ['icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'].every(f => md5(path.join(__dirname, '..', 'icons', 'dog', f)) === md5(path.join(NEW, '小狗', f))) && md5(path.join(__dirname, '..', 'icons', 'gull', 'icon.svg')) === md5(path.join(NEW, '海鸥', 'icon.svg')));
    if (fs.existsSync(GO)) ok('T49 海鸥桌面图标（180、192、512、512-maskable）和根目录 192、512 都是新「Go 单词卡」', ['icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-512-maskable.png'].every(f => md5(path.join(__dirname, '..', 'icons', 'gull', f)) === md5(path.join(GO, f))) && ['icon-192.png', 'icon-512.png'].every(f => md5(path.join(__dirname, '..', 'icons', f)) === md5(path.join(GO, f))));
    const { c, p } = await ctx({ items: base([], 1), settings: { keyMode: 'off', skin: 'dog' } });
    await p.goto(BASE); await p.waitForSelector('.est-card');
    const dog = await p.evaluate(() => ({ fav: document.querySelector('link[rel="icon"]').getAttribute('href'), touch: document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href') }));
    ok('T49 → #138 设置是小狗也用海鸥图标', dog.fav === 'icons/gull/icon-192.png' && dog.touch === 'icons/gull/icon-180.png', JSON.stringify(dog));
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest-dog.webmanifest'), 'utf8')); const mg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.webmanifest'), 'utf8'));
    ok('T49 manifest 图标路径：海鸥 gull、小狗 dog', JSON.stringify(m).includes('icons/dog/icon-512.png') && JSON.stringify(mg).includes('icons/gull/icon-512.png'));
    ok('T49 海鸥 manifest：192 any、512 any、512-maskable maskable 三项', JSON.stringify(mg.icons.map(i => [i.src, i.purpose])) === JSON.stringify([['icons/gull/icon-192.png', 'any'], ['icons/gull/icon-512.png', 'any'], ['icons/gull/icon-512-maskable.png', 'maskable']]) && fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8').includes('"icons/gull/icon-512-maskable.png"'));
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
    const F = JSON.parse(fs.readFileSync(__dirname + '/../data/en-families.avg.json'));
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
    const clickUntil = async (p, sel, done, max = 400) => { for (let i = 0; i < max; i++) { await p.waitForSelector(`.test-card:not([data-done]), ${done}, #ans-next`, { timeout: 20000 }).catch(() => {}); if (await p.$('#ans-next')) { await p.click('#ans-next'); await p.waitForSelector(done).catch(() => {}); return i; } if (await p.$(done) || !(await p.$('.test-card:not([data-done])'))) return i; await tAns(p, sel); } return max; };
    // T60 没测过：入口、基础测试、写记录
    { const { c, p } = await ctx({ items: noTestBase }); await slow(p);
      await p.goto(BASE); await p.waitForSelector('#no-test');
      ok('T60 没测过：首页有「开始测试」和「跳过」', /开始测试/.test(await p.textContent('#view')) && /跳过/.test(await p.textContent('#view')));
      await p.goto(BASE + '#/test'); await p.waitForSelector('#t-basic');
      const v = await p.textContent('#view');
      ok('T60 测试入口：「基础测试」「进阶测试」两个按钮，下面各有一句介绍，没有「继续」', !!(await p.$('#t-adv')) && /题目较少，快速估算大致词汇量/.test(v) && /需先完成基础测试\s*约 4～7 分钟，结果更准确/.test(v) && !/继续/.test(v), v.replace(/\s+/g, ' ').slice(0, 120));
      await p.click('#t-adv'); await p.waitForSelector('#t-need-basic');
      ok('T60 没做过基础测试点「开始进阶测试」：不出题，提示「请先完成基础测试」（创始人 2026-12-17）', /请先完成基础测试/.test(await p.textContent('#view')) && !(await p.$('.test-card')));
      await p.click('#t-need-basic'); await p.waitForSelector('.test-card .opt');
      const q = await p.textContent('.test-card');
      ok('T60 每题：四个选项 +「不确定」「不认识」，英语有短句', (await p.$$('.test-card .opt')).length === 4 && /不确定/.test(q) && /不认识/.test(q) && !!(await p.$('.test-sent b')), q.replace(/\s+/g, ' ').slice(0, 120));
      for (let i = 0; i < 5; i++) await tAns(p, '.test-card button[data-o="3"]');
      const w5 = await p.textContent('.progress div').catch(() => '');
      await p.goto(BASE); await p.waitForSelector('#no-test');
      await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card');
      const pct = await p.evaluate(() => document.querySelector('.progress div').style.width);
      ok('T60 中途离开不保留进度（T-30）：再进来从头开始、不问是否继续', pct === '0%' && !(await p.$('.menu')), pct + ' ' + w5);
      await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card');
      const n = await clickUntil(p, '.test-card button[data-o="3"]', '.est-big');
      const r = await p.textContent('#view');
      ok('T60 基础测试：全选「不认识」也能出结果，15～50 题结束，结果页标明「基础测试」，显示词汇量数字和估计范围（创始人 2026-12-16）', n >= 15 && n <= 50 && /基础测试/.test(r) && /^\s*[\d,]+\s*$/.test(await p.textContent('.est-big')) && /估计范围/.test(r), `题数=${n} ${r.replace(/\s+/g, ' ').slice(0, 80)}`);
      // T133 水平解读（#133）：数字下面一张卡，能做到什么 → 国内学段 → 考试 → 相当于 → 了解更多；详情页 8 档、自己那档高亮、[n] 展开参考资料、返回回结果页
      { const lv = await p.$('.card.lv'); const kv = lv ? await p.$$eval('.lv .lvkv span', a => a.map(x => x.textContent)) : [];
        ok('T133 结果页有水平解读卡：国内学段、考试、相当于，最后「了解更多」', !!lv && kv.join('|') === '国内学段|考试|相当于' && /雅思 .* · 托福 .* · 欧标/.test(await p.textContent('.lv')) && /了解更多/.test(await p.textContent('#lv-more')), kv.join('|'));
        await p.click('#lv-more'); await p.waitForSelector('.lvd .lvband.me'); await p.waitForTimeout(700);
        const d = await p.evaluate(() => ({ n: document.querySelectorAll('.lvd .lvband').length, me: document.querySelectorAll('.lvd .lvband.me').length, tag: document.querySelector('.lvd .lvband.me .lvtag')?.textContent, refs: document.querySelectorAll('.lvd .ref').length }));
        ok('T133 详情页：8 档、自己那一档标「你的水平」、9 条参考资料', d.n === 8 && d.me === 1 && d.tag === '你的水平' && d.refs === 9, JSON.stringify(d));
        await p.click('.lvd sup.rf[data-r="3"]'); await p.waitForTimeout(900);
        ok('T133 点 [3] 跳到参考资料并展开', await p.evaluate(() => document.querySelector('#lvr3').classList.contains('open') && document.querySelector('#lvr3 .body').offsetHeight > 20));
        await p.click('#lvr3 > button'); await p.waitForTimeout(450);
        ok('T133 再点收起', await p.evaluate(() => !document.querySelector('#lvr3').classList.contains('open')));
        await p.goBack(); await p.waitForTimeout(500);
        ok('T133 返回键回到结果页', !(await p.$('.lvd')) && !!(await p.$('.est-big')) && /#\/test/.test(p.url()), p.url());
        await p.click('#lv-more'); await p.waitForSelector('.lvd'); await p.click('.lvd-back'); await p.waitForTimeout(500);
        ok('T133 左上返回也回到结果页', !(await p.$('.lvd')) && !!(await p.$('.est-big')));
      }
      const all = await idbAll(p); const v3 = all.filter(x => x.kind === 'wgv');
      ok('T60 完成后写一条 wgv_en_<id>（v:3，kind=basic，带作答记录，不存测验状态）', v3.length === 1 && /^wgv_en_/.test(v3[0].id) && v3[0].data.v === 3 && v3[0].data.kind === 'basic' && v3[0].data.obs.split('\n').length === n && !('T' in v3[0].data), JSON.stringify(v3.map(x => [x.id, x.data.kind])));
      ok('T60 本机没有测试草稿', await p.evaluate(() => !Object.keys(localStorage).some(k => /^wg_test/.test(k))));
      await p.goto(BASE); await p.waitForSelector('.est-card');
      ok('T60 首页显示最近一次测试并标明「基础测试」，词汇量显示数字和估计范围', /基础测试/.test(await p.textContent('.est-card')) && /[\d,]+–[\d,]+/.test(await p.textContent('.est-card .ht-meta')) && /^\s*[\d,]+\s*$/.test(await p.textContent('.est-card b')), (await p.textContent('.est-card')).replace(/\s+/g, ' '));
      ok('T60 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T61 可信度判定已关闭（创始人 2026-12-16）：一直点第一个选项（多半答错）也照常出结果、写记录
    { const { c, p } = await ctx({ items: noTestBase }); await slow(p);
      await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card');
      const n = await clickUntil(p, '.test-card .opt', '.est-big, #t-again');
      const capB = E.KINDS.basic.fresh.on ? E.KINDS.basic.fresh.cap : E.KINDS.basic.cap; // 第一次测最多 80 题（创始人 2026-12-17 定）；开关关掉时照原来最多 50 题
      ok(`T61 乱答也出结果：显示数字，不出「测试结果不够可靠」（不超过基础测试的题数上限 ${capB}）`, !!(await p.$('.est-big')) && !(await p.$('#t-again')) && n <= capB, `题数=${n}`);
      ok('T61 写了测试记录', (await idbAll(p)).some(x => x.kind === 'wgv'));
      ok('T61 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T136 作答情况：测完先看每段几题、答对几题，点开看每个词，一键加入单词本；「下一步」进结果页，返回回到作答情况；主页明细能再看
    { const { c, p } = await ctx({ items: noTestBase, mobile: 390 }); await slow(p);
      await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card');
      let n = 0; while (n < 90) { await p.waitForSelector('.test-card:not([data-done]), #ans-next'); if (await p.$('#ans-next')) break;
        await p.waitForTimeout(320); await p.click(n % 3 === 2 ? '.test-card button[data-o="3"]' : '.test-card .opt'); await p.waitForTimeout(30); await p.evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))); n++; }
      const g = await p.$$eval('.ans-h', a => a.map(h => [h.querySelector('b').textContent, h.querySelector('.ans-n').textContent]));
      const tot = g.reduce((t, x) => t + +x[1].match(/^(\d+) 题/)[1], 0);
      ok('T136 测完先出作答情况：按词频背单词分册分行，「N 题 · 答对 M」，题数合计 = 作答数', g.length > 0 && tot === n && g.every(x => /^\d+ 题 · 答对 \d+$/.test(x[1])) && /阶段/.test(g[0][0]) && /#\/test\/done\//.test(p.url()), JSON.stringify(g) + ' n=' + n);
      await p.click('.ans-h'); await p.waitForTimeout(100);
      const w = await p.$$eval('.ans-grp:first-child .ans-w', a => a.map(r => [r.querySelector('b').textContent, r.querySelector('.grow .muted').textContent, r.querySelector('.ans-o').textContent, !!r.querySelector('.vb-mark')]));
      ok('T136 点开列出每个词：单词、正确意思、作答，答错写你选的；每个词有单词本书签', w.length > 0 && w.every(x => x[1] && /答对|答错|不确定|不认识/.test(x[2]) && x[3]) && w.filter(x => /答错/.test(x[2])).every(x => /你选：/.test(x[2])), JSON.stringify(w.slice(0, 3)));
      const btn = await p.textContent('#ans-add'); const bad = +btn.match(/（(\d+) 个）/)[1];
      await p.click('#ans-add');
      const cards = (await idbAll(p)).filter(x => x.kind === 'card' && !x.deleted);
      ok('T136 一键把答错、不确定、不认识的词加入单词本，按钮变「已加入 N 个」', bad > 0 && (await p.textContent('#ans-add')) === `已加入 ${bad} 个` && cards.length === bad, `${btn} cards=${cards.length}`);
      await p.click('#ans-next'); await p.waitForSelector('.est-big');
      ok('T136 「下一步」进结果页', /#\/test\/result\//.test(p.url()));
      await p.goBack(); await p.waitForSelector('#ans-next');
      ok('T136 结果页返回回到作答情况', /#\/test\/done\//.test(p.url()));
      await p.goto(BASE); await p.waitForSelector('.est-card'); await p.tap('[data-list="vocab"]'); await p.waitForSelector('.lsheet .ans-link'); await p.waitForTimeout(400);
      await p.tap('.lsheet .ans-link'); await p.waitForSelector('#ans-next');
      ok('T136 主页词汇量明细「查看作答情况」看最近一次', (await p.$$('.ans-h')).length === g.length);
      ok('T136 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T62 进阶测试结果：学新词顺序（#75）、学新词难度、学习计划页的去除入口
    { const { c, p } = await ctx({ items: [...noTestBase, item('wgv', 'wgv_en_adv1', advRec())] });
      await p.goto(BASE); await p.waitForSelector('.est-card');
      ok('T62 首页标明「进阶测试」（小标签 + 范围）', (await p.textContent('.est-card .ht-tag')) === '进阶测试' && /[\d,]+–[\d,]+/.test(await p.textContent('.est-card .ht-rng')), (await p.textContent('.est-card')).replace(/\s+/g, ' '));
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
    // T152 选择词库页一键去除（创始人 2026-12-18 定稿）：切换栏右边筛选图标 →「所有词库」；每本卡上 ⋯ → 查看清单 / 按测试去除 / 恢复；档位在同一页底部弹层；去除后可撤回；重新测过后黄点 + 重新去除（按测试去除、现在判断不会的放回，手动去除的不动）
    { const { c, p } = await ctx({ items: [...noTestBase, item('wgv', 'wgv_en_adv1', advRec())], mobile: 360 });
      await p.goto(BASE + '#/lex'); await p.waitForSelector('.tabs-wrap .tab-ic'); await p.waitForTimeout(1500);
      const a0 = await p.evaluate(() => ({ dot: !!document.querySelector('.tab-ic .ndot'), more: document.querySelectorAll('.bookrow .bk-more').length, rows: document.querySelectorAll('.bookrow').length, bar: !!document.querySelector('.rm-all') }));
      ok('T152 切换栏右边有筛选图标（平时没有黄点），每本卡上都有 ⋯', !a0.dot && a0.more === a0.rows && a0.rows > 5, JSON.stringify(a0));
      await p.click('.bookrow[data-id="tag:cet4"] .bk-more'); await p.waitForSelector('.rm-sheet .ui-setrow'); await p.waitForTimeout(300);
      const m1 = await p.$$eval('.rm-sheet .ui-setrow', es => es.map(e => e.textContent.trim() + (e.classList.contains('off') ? ':off' : '')));
      ok('T152 ⋯：查看单词清单 / 按词汇量测试去除已会的词 / 恢复已去除的词（没去除过是灰的）', m1.length === 3 && /查看单词清单/.test(m1[0]) && /按词汇量测试去除/.test(m1[1]) && /恢复已去除的词:off$/.test(m1[2]), JSON.stringify(m1));
      await p.click('.rm-sheet .ui-setrow[data-i="1"]'); await p.waitForSelector('.tier-sheet .tier-row', { timeout: 20000 }); await p.waitForTimeout(400);
      const t1 = await p.evaluate(() => ({ n: document.querySelectorAll('.tier-sheet .tier-row').length, scope: document.querySelector('.tier-sheet .rm-scope').textContent, hash: location.hash, wrap: [...document.querySelectorAll('.tier-sheet [data-tier]')].map(b => Math.round(b.getBoundingClientRect().height)) }));
      ok('T152 选档位是同一页的底部弹层：三档、范围写这本、依据进阶测试，去除按钮不折行', t1.n === 3 && /范围：四级词汇/.test(t1.scope) && /进阶测试/.test(t1.scope) && t1.hash === '#/lex' && t1.wrap.every(h => h < 44), JSON.stringify(t1));
      await p.click('.tier-sheet [data-tier="均衡"]'); await p.waitForSelector('#toast.act.show'); await p.waitForTimeout(300);
      const k1 = (await idbAll(p)).find(x => x.id === 'wgk_en_tag:cet4')?.data;
      const toastT = await p.textContent('#toast');
      const rmd = await p.textContent('.bookrow[data-id="tag:cet4"] .bk-rmd').catch(() => '');
      ok('T152 去除：写入去除记录（都记作按测试去除），没有答错的词；toast「已从「四级词汇」去除 N 个词 撤回」；卡上写已去除数', k1 && k1.words.length > 0 && k1.t.length === k1.words.length && !wrongW.some(w => k1.words.includes(w)) && toastT.includes('已从「四级词汇」去除 ' + k1.words.length.toLocaleString() + ' 个词') && /撤回/.test(toastT) && rmd === '已去除 ' + k1.words.length.toLocaleString(), JSON.stringify({ n: k1?.words.length, t: k1?.t.length, toastT, rmd }));
      const tw = await p.$eval('#toast', e => Math.round(e.getBoundingClientRect().height));
      ok('T152 toast 在 360 宽下一行', tw < 60, String(tw));
      await p.click('#toast b'); await p.waitForTimeout(500);
      const k2 = (await idbAll(p)).find(x => x.id === 'wgk_en_tag:cet4')?.data;
      ok('T152 撤回：去除的全部还原，toast「已撤回」，卡上没有已去除数', k2 && !k2.words.length && (await p.textContent('#toast')) === '已撤回' && !(await p.$('.bookrow[data-id="tag:cet4"] .bk-rmd')), JSON.stringify(k2));
      // 全部去除 → 全部恢复
      await p.click('.tab-ic'); await p.waitForSelector('.rm-sheet .ui-setrow'); await p.waitForTimeout(300);
      const m2 = await p.$$eval('.rm-sheet .ui-setrow', es => es.map(e => e.textContent.trim() + (e.classList.contains('off') ? ':off' : '')));
      ok('T152 图标弹「所有词库」：按测试去除 + 恢复所有（没去除过是灰的）', m2.length === 2 && /按词汇量测试去除/.test(m2[0]) && /恢复所有已去除的词:off$/.test(m2[1]) && /所有词库/.test(await p.textContent('.rm-sheet')), JSON.stringify(m2));
      await p.click('.rm-sheet .ui-setrow[data-i="0"]'); await p.waitForSelector('.tier-sheet .tier-row', { timeout: 20000 }); await p.waitForTimeout(400);
      ok('T152 范围写「所有词库（N 本）」', /范围：所有词库（\d+ 本）/.test(await p.textContent('.tier-sheet .rm-scope')));
      await p.click('.tier-sheet [data-tier="保守"]'); await p.waitForSelector('#toast.act.show'); await p.waitForTimeout(300);
      const ks = (await idbAll(p)).filter(x => x.kind === 'wgk' && x.data.words.length);
      const tt = await p.textContent('#toast');
      ok('T152 全部去除：几本词库都写了去除记录，toast「已从 N 个词库去除 X 个词」', ks.length > 1 && new RegExp('已从 ' + ks.length + ' 个词库去除').test(tt), JSON.stringify({ n: ks.length, tt }));
      const conf1 = (await idbAll(p)).find(x => x.id === 'wgconf').data.rmLast;
      await p.waitForTimeout(6200);
      await p.click('.tab-ic'); await p.waitForSelector('.rm-sheet .ui-setrow'); await p.waitForTimeout(300);
      const sub = await p.textContent('.rm-sheet .ui-setrow[data-i="1"] .sub');
      await p.click('.rm-sheet .ui-setrow[data-i="1"]'); await p.waitForTimeout(600);
      const ks2 = (await idbAll(p)).filter(x => x.kind === 'wgk' && x.data.words.length);
      ok('T152 恢复所有：右边写词数，点了全部恢复，toast「已恢复 N 个词」；去除时记下档位和依据', /\d+ 词/.test(sub) && !ks2.length && /已恢复 [\d,]+ 个词/.test(await p.textContent('#toast')) && conf1.tier === '保守' && conf1.ids.length > 1 && conf1.at > Date.now() - 3700000 && conf1.at < Date.now() - 3500000, JSON.stringify({ sub, left: ks2.length, conf1: { ...conf1, ids: conf1.ids.length } }));
      await p.click('.bookrow[data-id="tag:cet4"] .bk-more'); await p.waitForSelector('.rm-sheet .ui-setrow'); await p.waitForTimeout(300);
      await p.click('.rm-sheet .ui-setrow[data-i="0"]'); await p.waitForSelector('.lsheet .ls-chips'); await p.waitForTimeout(300);
      ok('T152 ⋯「查看单词清单」打开这本的单词清单', (await p.textContent('.lsheet .vb-head b')) === '四级词汇');
      ok('T152 无脚本错误', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T152 重新测过：黄点 + 按新结果重新去除（手动去除的不放回，按测试去除、现在判断不会的放回）
    { const known = E.removable({ ...advRec(), segs: res.segs, log: T.log }, cet4, itemOf, '均衡').filter(w => !wrongW.includes(w)).slice(0, 5);
      const manual = known[0], testW = known.slice(1, 3), back = wrongW[0];
      const conf2 = { ...conf0, rmLast: { tier: '均衡', at: advRec().completedAt - 86400000, ids: ['tag:cet4'] } };
      const { c, p } = await ctx({ items: [item('wgconf', 'wgconf', conf2), item('wgv', 'wgv_en_adv1', advRec()), item('wgk', 'wgk_en_tag:cet4', { v: 1, words: [manual, back, ...testW], t: [back, ...testW], at: Date.now() - 86400000 })], mobile: 360 });
      await p.goto(BASE + '#/lex'); await p.waitForSelector('.tab-ic .ndot', { timeout: 20000 });
      await p.click('.tab-ic'); await p.waitForSelector('.rm-sheet .ui-setrow'); await p.waitForTimeout(300);
      const m3 = await p.$$eval('.rm-sheet .ui-setrow', es => es.map(e => e.textContent.trim()));
      ok('T152 重新测过：图标有黄点，「所有词库」第一行是带黄点的「按新词汇量重新去除」', m3.length === 3 && m3[0] === '按新词汇量重新去除' && !!(await p.$('.rm-sheet .ui-setrow[data-i="0"] .ndot')), JSON.stringify(m3));
      await p.click('.rm-sheet .ui-setrow[data-i="0"]'); await p.waitForSelector('#toast.act.show', { timeout: 20000 }); await p.waitForTimeout(300);
      const k3 = (await idbAll(p)).find(x => x.id === 'wgk_en_tag:cet4').data, rt = await p.textContent('#toast');
      ok('T152 重新去除：手动去除的留着，答错的词放回来，新判断会的去除；toast「新去除 X 个，放回 1 个」；黄点消失', k3.words.includes(manual) && !k3.t.includes(manual) && !k3.words.includes(back) && testW.every(w => k3.words.includes(w)) && k3.words.length > 10 && /新去除 [\d,]+ 个，放回 1 个/.test(rt) && !(await p.$('.tab-ic .ndot')), JSON.stringify({ n: k3.words.length, rt, manual: k3.words.includes(manual), back: k3.words.includes(back) }));
      await p.click('#toast b'); await p.waitForTimeout(500);
      const k4 = (await idbAll(p)).find(x => x.id === 'wgk_en_tag:cet4').data;
      ok('T152 撤回重新去除：回到原来的记录，黄点回来', k4.words.length === 4 && k4.words.includes(back) && !!(await p.$('.tab-ic .ndot')), JSON.stringify(k4));
      ok('T152 无脚本错误（重新去除）', !p.errors.length, p.errors.join(' | '));
      await c.close(); }
    // T63 词库测试：接着进阶测试，题数 = 词库 4%（100～300），完成后去除不再提示
    { const { c, p } = await ctx({ items: [...noTestBase, item('wgv', 'wgv_en_adv1', advRec())] }); await slow(p);
      await p.goto(BASE + '#/book/' + encodeURIComponent('tag:cet4') + '/remove'); await p.waitForSelector('#rm-book');
      ok('T63 去除页有「词库测试」和「按教育体系分段」开关，写明约多少分钟', /约 \d+ 分钟，结果更准确/.test(await p.textContent('#view')) && !!(await p.$('#rm-edu')));
      await p.click('#rm-book'); await p.waitForSelector('.test-card');
      // 和进阶测试一样作答：前 6000 个词族选对的意思，其余选「不认识」
      let n = 0; const byW = new Map(items.map(x => [x.w, x]));
      while (n < 400 && !(await p.$('.est-big'))) { await p.waitForSelector('.test-card:not([data-done]), .est-big, #ans-next'); if (await p.$('#ans-next')) { await p.click('#ans-next'); await p.waitForSelector('.est-big'); } if (await p.$('.est-big')) break;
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
    // T150 没做过基础测试的人点进阶 → 提示先做基础 → 基础结果页主按钮「继续进阶测试」→ 进阶把这次基础测试的题算进来（创始人 2026-12-17）
    { const { c, p } = await ctx({ items: noTestBase }); await slow(p);
      const byW = new Map(items.map(x => [x.w, x])), truth = F.levelN.slice(0, 6).reduce((a, b) => a + b, 0), rows = t => String(t || '').split('\n').filter(Boolean);
      // 前 6000 个词族选对的意思，其余选「不认识」，一直答到作答情况页；返回出过的词
      const play = async () => { const ws = []; while (ws.length < 200) { await p.waitForSelector('.test-card:not([data-done]), #ans-next'); if (await p.$('#ans-next')) break;
        const w = (await p.textContent('.test-word')).trim(), x = byW.get(w), opts = await p.$$eval('.test-card .opt', bs => bs.map(b => b.textContent)), i = x && x.r <= 6000 ? opts.indexOf(E.noPos(x.sense)) : -1;
        ws.push(w); await tAns(p, i >= 0 ? `.test-card .opt[data-i="${i}"]` : '.test-card button[data-o="3"]'); } return ws; };
      const btns = () => p.$$eval('#to-adv, #to-books, #to-remove', bs => bs.map(x => `${x.id}:${x.className}:${x.textContent.trim()}`).join('|'));
      await p.goto(BASE + '#/test'); await p.waitForSelector('#t-adv'); await p.click('#t-adv'); await p.waitForSelector('#t-need-basic');
      ok('T150 没有基础测试结果：点「开始进阶测试」不出题，只有「请先完成基础测试」和「开始基础测试」按钮', (await p.evaluate(() => document.querySelector('#view').innerText)).replace(/\s+/g, ' ').trim() === '请先完成基础测试 开始基础测试' && !(await p.$('.test-card')));
      await p.click('#t-need-basic'); await p.waitForSelector('.test-card .opt');
      const wb = await play(); await p.waitForTimeout(450); await p.click('#ans-next'); await p.waitForSelector('.est-big');
      const b1 = await btns();
      ok('T150 这样做完基础测试：结果页主按钮是「继续进阶测试」，「选择词库」是次要按钮', b1 === 'to-adv:big:继续进阶测试|to-books:ghost:选择词库', b1);
      await p.click('#to-adv'); await p.waitForSelector('.test-card .opt');
      const wa = await play(); const ansN = await p.$$eval('.ans-n', xs => xs.map(x => parseInt(x.textContent)).reduce((a, b) => a + b, 0));
      await p.waitForTimeout(450); await p.click('#ans-next'); await p.waitForSelector('.est-big');
      const recs = (await idbAll(p)).filter(x => x.kind === 'wgv').map(x => x.data), rb = recs.find(x => x.kind === 'basic'), ra = recs.find(x => x.kind === 'adv');
      ok('T150 进阶算进基础测试的题：基础答过的词不再出，最多 80 题，结果和前 6,000 个词族的实数相差 300 以内', wa.length <= 80 && wa.every(w => !wb.includes(w)) && Math.abs(ra.est - truth) <= 300, `基础 ${wb.length} 题，进阶 ${wa.length} 题，${ra.est}（实数 ${truth}）`);
      ok('T150 进阶的记录：作答只存进阶自己的题，算进来的基础作答另存；作答情况页只列进阶的题', rows(ra.obs).length === wa.length && rows(ra.pre).length === wb.length && ra.pv[0] === 1 && ra.base === rb.testId && ansN === wa.length && ra.used === wa.length, `obs ${rows(ra.obs).length} pre ${rows(ra.pre).length} 页面 ${ansN} pv ${JSON.stringify(ra.pv)}`);
      const b2 = await btns();
      await p.goto(BASE + '#/test/done/' + encodeURIComponent(rb.testId)); await p.waitForSelector('#ans-next'); await p.waitForTimeout(450); await p.click('#ans-next'); await p.waitForSelector('.est-big');
      const b3 = await btns();
      ok('T150 进阶结果页按钮照旧；做过进阶后再看那次基础结果，「进阶测试」回到次要按钮', b2 === 'to-remove:big:按测验结果去除|to-books:ghost:选择词库' && b3 === 'to-books:big:选择词库|to-adv:ghost:进阶测试', b2 + ' / ' + b3);
      ok('T150 无脚本错误', !p.errors.length, p.errors.join(' | '));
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
      for (const skin of ['gull']) {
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
      ok('T88 词汇量清单：表格（分册、估计认识、约多少个），不展开单词', /分册/.test(sheet) && /约 [\d,]+ 个/.test(sheet) && !(await p.$('.lsheet [data-band]')), sheet.slice(0, 160));
      // #132 按「词频背单词」13 册分组：名称、范围和选择词库页一致；14,000 以上合一行；各行个数加起来 = 各级加起来
      const fam = await p.evaluate(() => [...document.querySelectorAll('.lsheet .band-fam')].map(r => [r.querySelector('b').textContent, r.querySelector('small').textContent, +r.querySelector('.b-n').textContent.replace(/[^\d]/g, '')]));
      const rec = advRec(); const lvSum = rec.segs.reduce((a, [N, pp, , F]) => a + (N ? (F ?? N) * (pp || 0) : 0), 0);
      ok('T132 词汇量明细按 13 册分：基础阶段 1～超高手阶段 2 + 14,000 以上，范围同选择词库页', fam.length === 14 && fam[0][0] === '基础阶段 1' && fam[0][1] === '词频第 1–1,500 个词族' && fam[2][0] === '进阶阶段 1' && fam[2][1] === '词频第 3,001–3,750 个词族' && fam[12][0] === '超高手阶段 2' && fam[13][0] === '14,000 以上', JSON.stringify(fam.map(x => x[0] + ' ' + x[1])));
      ok('T132 各册个数加起来和按级加起来一致（只改显示）', Math.abs(fam.reduce((a, x) => a + x[2], 0) - lvSum) <= 14, `${fam.reduce((a, x) => a + x[2], 0)} vs ${Math.round(lvSum)}`);
      // T135 推荐词库、分册「学习」、主页「更换」「学推荐」
      { const rowsP = await p.$$eval('.lsheet .band-fam', a => a.map(r => [r.querySelector('b').textContent, +r.querySelector('.b-p').textContent.replace(/[^\d]/g, ''), !!r.querySelector('.b-go')]));
        const exp = rowsP.slice(0, 13).find(r => r[1] < 60) || rowsP[12];
        ok('T135 明细每册有「学习」，14,000 以上没有', rowsP.slice(0, 13).every(r => r[2]) && !rowsP[13][2], JSON.stringify(rowsP.map(r => r[2])));
        await p.tap('.lsheet .band-fam .b-go[data-book="fam:2"]'); await p.waitForURL(/#\/learn/); await p.waitForSelector('.study-card, .card.empty');
        const cf = (await idbAll(p)).find(x => x.id === 'wgconf')?.data;
        ok('T135 点「学习」：换成这一册并直接开始学习', cf?.book === 'fam:2' && !!(await p.$('.study-card')), JSON.stringify(cf?.book));
        await p.evaluate(() => { location.hash = '#/plan'; }); await p.waitForSelector('#pl-rec');
        ok('T135 学习计划页有「按测验结果推荐」', (await p.textContent('#pl-rec')) === '按测验结果推荐');
        await p.tap('#pl-rec'); await p.waitForSelector('.rec-box');
        const box = (await p.textContent('.rec-box')).replace(/\s+/g, ' ');
        ok('T135 推荐：第一个估计认识 <60% 的册，写范围、认识率、约多少个不认识的词', new RegExp('推荐：' + exp[0]).test(box) && /估计认识 \d+%/.test(box) && /约有 [\d,]+ 个你可能不认识的词/.test(box), box + ' 期望 ' + exp[0]);
        await p.tap('.rec-box button[data-v="1"]'); await p.waitForSelector('#bk-rec');
        ok('T135 使用这个词库：换成推荐的册并回主页', (await p.textContent('.book-card .book-name')).trim() === exp[0], await p.textContent('.book-card .book-name'));
        await p.tap('#bk-rec'); await p.waitForURL(/#\/learn/);
        ok('T135 主页「学推荐」：当前就是推荐的册，直接开始学习', /#\/learn/.test(p.url()));
        await p.goto(BASE); await p.waitForSelector('#bk-change'); await p.tap('#bk-change'); await p.waitForSelector('.lex-tabs');
        ok('T135 主页「更换」打开选择词库页', /#\/lex/.test(p.url()));
        ok('T135 无脚本错误', !p.errors.length, p.errors.join(' | ')); }
      await c.close(); }
  }

  // T64 日语、韩语也是四选一（T-32）：日语有汉字的词随机出读音题或意思题，题面不注假名；韩语出意思题；不出假词
  for (const L of ['ja', 'ko']) {
    const { c, p } = await ctx({ items: [] }); await p.evaluate(L => localStorage.setItem('wg_lang', L), L);
    await p.addInitScript(() => { let t = 0; performance.now = () => (t += 3500); });
    await p.goto(BASE + '#/test/basic'); await p.waitForSelector('.test-card .opt', { timeout: 30000 });
    const seen = { read: 0, sense: 0, ruby: 0 }; let n = 0;
    while (n < 80 && !(await p.$('.est-big'))) { await p.waitForSelector('.test-card:not([data-done]), .est-big, #ans-next'); if (await p.$('#ans-next')) { await p.click('#ans-next'); await p.waitForSelector('.est-big'); } if (await p.$('.est-big')) break;
      const ask = await p.textContent('.test-card .ask'); if (/读音/.test(ask)) seen.read++; else seen.sense++; if (await p.$('.test-word ruby')) seen.ruby++;
      await tAns(p, '.test-card button[data-o="3"]'); n++; }
    ok(`T64 ${L}：基础测试能做完，四个选项 +「不确定」「不认识」，题面不注读音`, !!(await p.$('.est-big')) && seen.ruby === 0 && n >= 20 && n <= 50, JSON.stringify({ n, ...seen }));
    ok(`T64 ${L}：${L === 'ja' ? '读音题和意思题都有' : '只有意思题'}`, L === 'ja' ? seen.read > 0 && seen.sense > 0 : seen.read === 0, JSON.stringify(seen));
    { const kv = await p.$$eval('.lv .lvkv span', a => a.map(x => x.textContent)).catch(() => []);
      ok(`T133 ${L}：结果页也有水平解读（${L === 'ja' ? '考试为日语能力考试' : '只有 TOPIK'}）`, !!(await p.$('.card.lv')) && (L === 'ja' ? /日语能力考试/.test(await p.textContent('.lv')) : kv.join() === '考试' && /TOPIK/.test(await p.textContent('.lv'))), kv.join());
      await p.click('#lv-more'); await p.waitForSelector('.lvd .lvband.me');
      const d = await p.evaluate(() => ({ n: document.querySelectorAll('.lvd .lvband').length, refs: document.querySelectorAll('.lvd .ref').length, note: document.querySelector('.lvd .note').textContent, dash: /—/.test(document.querySelector('.lvd').textContent) }));
      ok(`T133 ${L}：详情页 7 档、参考资料 ${L === 'ja' ? 4 : 2} 条、按单词计、不显示「—」`, d.n === 7 && d.refs === (L === 'ja' ? 4 : 2) && /按单词计/.test(d.note) && !d.dash, JSON.stringify(d));
      await p.goBack(); await p.waitForTimeout(400); }
    const v = (await idbAll(p)).filter(x => x.kind === 'wgv');
    ok(`T64 ${L}：记录写在 wgv_${L}_ 下`, v.length === 1 && v[0].id.startsWith(`wgv_${L}_`), JSON.stringify(v.map(x => x.id)));
    ok(`T64 ${L}：无脚本错误`, !p.errors.length, p.errors.join(' | '));
    await c.close();
  }

  // T150 英语词频三选一（创始人 2026-12-17）：新语言引导第 5 题选词频；学习设置里可改，改后读对应那套文件；老用户默认英美平均
  { const { c, p } = await ctx({ items: [], settings: { keyMode: 'off' }, mobile: 390 });
    const got = []; p.on('request', r => { const m = /\/data\/(en-[a-z-]+(?:\.[a-z]+)?\.json)/.exec(r.url()); if (m) got.push(m[1]); });
    await p.goto(BASE); await p.waitForSelector('.hello', { timeout: 30000 });
    await p.click('#hello-start'); await p.waitForSelector('.onb h2');
    for (let i = 0; i < 4; i++) { const h = await p.textContent('.onb h2'); await p.click('.onb-later'); await p.waitForFunction(h => document.querySelector('.onb h2')?.textContent !== h, h); }
    const q5 = await p.evaluate(() => ({ h: document.querySelector('.onb h2').textContent, opts: [...document.querySelectorAll('.onb-opt:not(.onb-later) b')].map(x => x.textContent), later: !!document.querySelector('.onb-later'), bar: document.querySelector('.onb-bar div').style.width }));
    await p.screenshot({ path: '/tmp/wordgo-onb-freq.png' });
    ok('T150 英语引导第 5 题：词频标准三选一 + 「以后再说」，进度条满', /词频/.test(q5.h) && q5.opts.join() === '英国词频,美国词频,英美平均词频' && q5.later && q5.bar === '100%', JSON.stringify(q5));
    await p.click('.onb-opt[data-i="0"]'); await p.waitForSelector('.est-card', { timeout: 20000 });
    const cf = (await idbAll(p)).find(x => x.id === 'wgconf')?.data;
    ok('T150 选英国 → wgconf.freq = uk，读英国那套词频表和名次', cf?.freq === 'uk' && cf.onb?.freq === 'uk' && got.includes('en-fam.uk.json') && got.includes('en-rank.json') && !got.includes('en-fam.json'), JSON.stringify({ freq: cf?.freq, got }));
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#st-freq');
    const seg = await p.$$eval('#st-freq button', a => a.map(b => b.textContent + (b.classList.contains('on') ? '*' : '')));
    await p.screenshot({ path: '/tmp/wordgo-set-freq.png' });
    await p.click('#st-freq button[data-v="us"]'); await p.waitForTimeout(200);
    got.length = 0; await p.goto(BASE + '#/'); await p.waitForSelector('.est-card', { timeout: 20000 }); await p.waitForTimeout(300);
    const cf2 = (await idbAll(p)).find(x => x.id === 'wgconf')?.data;
    ok('T150 学习设置：词频标准 英国/美国/英美平均，改成美国后存下并改读美国那套', seg.join() === '英国*,美国,英美平均' && cf2?.freq === 'us' && got.includes('en-fam.us.json'), JSON.stringify({ seg, freq: cf2?.freq, got }));
    ok('T150 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  { const { c, p } = await ctx({ items: base() });
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#st-freq');
    const on = await p.$eval('#st-freq button.on', b => b.dataset.v);
    await p.evaluate(() => localStorage.setItem('wg_lang', 'ja')); await p.goto(BASE + 'tests/blank.html'); await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#maxextra');
    ok('T150 老用户（没选过）默认英美平均；日语没有词频标准', on === 'avg' && !(await p.$('#st-freq')), on);
    await c.close(); }
  // T150 换词频后单词go 重新摸底（创始人 2026-12-17 卡片）：本机摸完底的进度清掉，学过的词不动；当前词频下的记录才算
  { const UIDK = '11111111-1111-4111-8111-111111111111';
    const goSt = { v: 1, owner: UIDK, lang: 'en', seed: 1, phase: 'edge', elog: [], alog: [['make', 1, 2, 1]], seen: { make: 1 }, wrong: {}, gno: 3, grp: null, sinceEval: 5, ansX: {} };
    const rec = { v: 3, testId: 't1', kind: 'adv', bank: 'x', est: 6000, lo: 5500, hi: 6500, segs: [], completedAt: Date.now() };
    const { c, p } = await ctx({ items: [...base(), item('wgv', 'wgv_t1', rec)] });
    await p.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), ['wg_go_' + UIDK, goSt]);
    await p.goto(BASE + '#/settings/study'); await p.waitForSelector('#st-freq');
    const recsAvg = await p.evaluate(() => document.querySelector('#st-freq button.on').dataset.v);
    await p.click('#st-freq button[data-v="uk"]'); await p.waitForTimeout(200);
    const got = []; p.on('request', r => { const m = /\/data\/(en-families[a-z-]*\.[a-z]+\.json)/.exec(r.url()); if (m) got.push(m[1]); });
    await p.goto(BASE + '#/go'); await p.waitForSelector('.test-card, .go-card, #qbox, .opt', { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(500);
    const g = await p.evaluate(k => JSON.parse(localStorage.getItem(k)), 'wg_go_' + UIDK);
    ok('T150 换成英国后打开单词go：读英国题库，摸底从头来（alog 清空、phase 不是 edge），已出过的词记录保留', got.includes('en-families.uk.json') && g.freq === 'uk' && g.phase !== 'edge' && !g.alog.length && g.seen.make === 1 && recsAvg === 'avg', JSON.stringify({ got, phase: g.phase, alog: g.alog.length, freq: g.freq, seen: g.seen, gno: g.gno, recsAvg }));
    ok('T150 单词go 没有脚本错误', !p.errors.length, p.errors.join(' | '));
    await c.close(); }
  // T154 查单词（主页搜索栏 → 全屏搜索层 → 单词卡）
  for (const theme of ['light', 'dark']) {
    const { c, p } = await ctx({ items: base() }); await p.emulateMedia({ colorScheme: theme }); await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID); // 不弹主页介绍
    await p.goto(BASE); await p.waitForSelector('#ht-search');
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/主页-${theme}.png` });
    await p.click('#ht-search'); await p.waitForSelector('.wsl #wsl-q');
    const foc = await p.evaluate(() => document.activeElement?.id);
    ok(`T154 ${theme} 点搜索栏打开搜索层并聚焦输入框`, foc === 'wsl-q', foc);
    await p.fill('#wsl-q', 'went'); await p.waitForSelector('.wsl-row');
    const r1 = await p.$$eval('.wsl-row', rs => rs.map(r => r.dataset.k));
    ok(`T154 ${theme} 输入变形词 went 第一条是 go`, r1[0] === 'go', r1.join(','));
    await p.fill('#wsl-q', 'appl'); await p.waitForTimeout(150);
    const r2 = await p.$$eval('.wsl-row', rs => rs.map(r => [r.dataset.k, r.querySelector('.wsl-m').textContent]));
    ok(`T154 ${theme} 输入开头 appl 立即出候选（最多 8 条，含 apple），停 0.4 秒前不展开`, r2.length > 0 && r2.length <= 8 && r2.some(x => x[0] === 'apple') && !(await p.$('.wsl-card')), JSON.stringify(r2.slice(0, 3)));
    await p.waitForSelector('.wsl-card .all-sents', { timeout: 3000 }).catch(() => {});
    const order = () => p.$$eval('.wsl-list [data-k]', els => els.map(e => (e.classList.contains('wsl-card') ? '*' : '') + e.dataset.k));
    const o1 = await order();
    ok(`T154 ${theme} 停止输入后第一条展开成完整单词卡（含例句区），其余一行一行`, o1[0] === '*apply' && o1.filter(x => x[0] === '*').length === 1 && o1.length === 8 && !!(await p.$('.wsl-card .all-sents')), o1.join(','));
    if (process.env.SHOT) { await p.waitForTimeout(800); await p.screenshot({ path: `${process.env.SHOT}/搜索层-首条展开-${theme}.png` }); }
    const w4 = o1[3];
    await p.click(`.wsl-row[data-k="${w4}"]`); await p.waitForTimeout(110);
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/搜索层-动画中间-${theme}.png` });
    await p.waitForTimeout(500);
    const o2 = await order();
    ok(`T154 ${theme} 点第 4 条：原来那张收起，第 4 条原地展开，顺序不变、只有一张卡`, o2.join(',') === o1.map((x, i) => i === 3 ? '*' + x : x.replace('*', '')).join(',') && (await p.$$('.wsl-grp')).length === 2 && !(await p.$('.wsl-closing')), o2.join(','));
    if (process.env.SHOT) { await p.waitForTimeout(600); await p.screenshot({ path: `${process.env.SHOT}/搜索层-点第4条-${theme}.png` }); }
    await p.click('.wsl-card .wc-head', { timeout: 2000 }).catch(() => p.click('.wsl-card'));
    await p.waitForTimeout(350);
    ok(`T154 ${theme} 点已展开的卡本身不收起`, (await order()).join(',') === o2.join(','));
    await p.fill('#wsl-q', 'zzqqxx'); await p.waitForTimeout(200);
    const none = await p.$eval('.wsl-list', l => l.textContent);
    ok(`T154 ${theme} 查不到写「没有找到」`, none.trim() === '没有找到', none);
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/搜索层-没结果-${theme}.png` });
    await p.click('.wsl-x'); const cl = await p.evaluate(() => ({ q: document.querySelector('#wsl-q').value, f: document.activeElement?.id, rows: document.querySelector('.wsl-list').children.length }));
    ok(`T154 ${theme} 清除按钮清空、不失焦、列表空`, cl.q === '' && cl.f === 'wsl-q' && cl.rows === 0, JSON.stringify(cl));
    await p.goBack(); await p.waitForTimeout(500);
    const back2 = await p.evaluate(() => ({ wsl: !!document.querySelector('.wsl'), home: !!document.querySelector('#ht-search') }));
    ok(`T154 ${theme} 再返回关掉搜索层回主页`, !back2.wsl && back2.home, JSON.stringify(back2));
    ok(`T154 ${theme} 无页面报错`, p.errors.length === 0, p.errors.join(' | '));
    await c.close();
  }
  // T154 日语、韩语：汉字、假名读音、片假名、韩文都能查
  { const { c, p } = await ctx({ items: base([item('wgt', 'wgt_ja', wgt(3000)), item('wgt', 'wgt_ko', wgt(3000))], 1) });
    const q = async s => { await p.fill('#wsl-q', s); await p.waitForTimeout(250); return p.$$eval('.wsl-row', rs => rs.map(r => r.dataset.k)); };
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ja'));
    await p.goto(BASE); await p.waitForSelector('#ht-search'); await p.click('#ht-search'); await p.waitForSelector('#wsl-q');
    const j1 = await q('思う'), j2 = await q('おもう'), j3 = await q('おも'), j4 = await q('コーヒー');
    ok('T154 日语：汉字「思う」、假名「おもう」第一条都是 思う|おもう；「おも」开头有候选；片假名「コーヒー」能查到', j1[0] === '思う|おもう' && j2[0] === '思う|おもう' && j3.length === 8 && j3.includes('思う|おもう') && j4.length > 0, JSON.stringify({ j1: j1[0], j2: j2[0], j3: j3.slice(0, 3), j4: j4.slice(0, 2) }));
    if (process.env.SHOT) { await q('おも'); await p.screenshot({ path: `${process.env.SHOT}/搜索层-日语.png` }); }
    await p.goto(BASE + 'tests/blank.html'); await p.evaluate(() => localStorage.setItem('wg_lang', 'ko'));
    await p.goto(BASE); await p.waitForSelector('#ht-search'); await p.click('#ht-search'); await p.waitForSelector('#wsl-q');
    const k1 = await q('학교'), k2 = await q('학');
    ok('T154 韩语：「학교」第一条是 학교，「학」开头有候选', /^학교(#|$)/.test(k1[0] || '') && k2.length === 8, JSON.stringify({ k1: k1.slice(0, 2), k2: k2.slice(0, 3) }));
    ok('T154 日韩 无页面报错', p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  // T155 学习中清单（主页「学习中 N」）：浓缩释义、词频名次；点单词读音；左滑两次移出；单词本页同样显示浓缩释义和词频
  { const vc = (w, i) => item('card', 'vocab_' + w, { type: 'flash', q: w, a: 'x', deckId: 'vocabulary-book', order: i });
    const { c, p } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' }), vc('apply', 1), vc('tacit', 2), vc('jolly', 3), item('wgb', 'wgb_en_apply', { w: 'apply', at: 2 }), item('wgb', 'wgb_en_tacit', { w: 'tacit', at: 1 })], 1), mobile: 390 });
    await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID);
    await p.goto(BASE); await p.waitForSelector('#vb-open');
    await p.evaluate(() => { window.__said = []; speechSynthesis.speak = u => { window.__said.push(u.text); }; });
    await p.click('#vb-open'); await p.waitForSelector('.lsheet .go-sw'); await p.waitForTimeout(800);
    const rows = await p.$$eval('.lsheet .lrow', rs => rs.map(r => ({ w: r.dataset.w, rk: r.querySelector('.vb-rk')?.textContent || '', m: r.querySelector('.vb-m').textContent, dots: !!r.querySelector('.ls-act'), x: !!r.querySelector('.go-x') })));
    ok('T155 学习中清单：每行有词频名次和浓缩释义，没有「⋯」，右边是 ×', rows.length === 3 && rows.every(r => /第 [\d,]+ 位$/.test(r.rk) && r.m && !r.dots && r.x) && rows.find(r => r.w === 'tacit').m === 'adj. 心照不宣的', JSON.stringify(rows));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/学习中清单.png` });
    await p.tap('.lsheet .lrow[data-w="tacit"] .vb-w'); await p.waitForTimeout(500);
    const card = await p.evaluate(() => ({ w: document.querySelector('.wsheet-card .w')?.textContent || '', vb2: !!document.querySelector('.wsheet-card .vb2'), list: !!document.querySelector('.lsheet'), open: document.querySelector('.lsheet .lrow[data-w="tacit"]').classList.contains('open') }));
    ok('T155 点单词打开单词卡（叠在清单上，带两个按钮），不展开释义', /tacit/.test(card.w) && card.vb2 && card.list && !card.open, JSON.stringify(card));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/学习中点单词.png` });
    await p.goBack(); await p.waitForTimeout(600);
    const back = await p.evaluate(() => ({ card: !!document.querySelector('.wsheet-card'), list: !!document.querySelector('.lsheet'), n: document.querySelectorAll('.lsheet .lrow').length }));
    ok('T155 返回关掉单词卡，回到学习中清单', !back.card && back.list && back.n === 3, JSON.stringify(back));
    const sw = async (w, dx, steps, ms) => { const b = await (await p.$(`.lsheet .lrow[data-w="${w}"]`)).boundingBox(); const y = b.y + b.height / 2, x0 = b.x + b.width * 0.7;
      const cdp = await c.newCDPSession(p); const t = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      await t('touchStart', x0); for (let i = 1; i <= steps; i++) { await t('touchMove', x0 + dx * i / steps); await p.waitForTimeout(ms); } await t('touchEnd'); };
    await sw('jolly', -70, 7, 16); await p.waitForTimeout(400);
    const armed = await p.$eval('.lsheet .lrow[data-w="jolly"]', r => r.classList.contains('armed'));
    ok('T155 第一次左滑：出现红色方框 ×，词还在', armed && (await p.$$('.lsheet .lrow')).length === 3, String(armed));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/学习中清单-左滑一次.png` });
    await sw('jolly', -160, 4, 8); await p.waitForTimeout(800);
    const left = await p.$$eval('.lsheet .lrow', rs => rs.map(r => r.dataset.w));
    const inVb = (await idbAll(p)).filter(x => x.kind === 'card' && !x.deleted && x.data.deckId === 'vocabulary-book').map(x => x.data.q);
    ok('T155 第二次快速左滑：移出学习中（清单和数据都没有 jolly 了）', !left.includes('jolly') && left.length === 2 && !inVb.includes('jolly'), JSON.stringify({ left, inVb }));
    await p.goto(BASE + '#/books'); await p.waitForSelector('#view .vb-row');
    const br = await p.$$eval('#view .vb-row', rs => rs.map(r => ({ w: r.dataset.w, rk: r.querySelector('.vb-rk')?.textContent || '', m: r.querySelector('.vb-m').textContent })));
    ok('T155 单词本页（收藏，和学习中分开）：只列收藏的词，每行有词频名次和浓缩释义', br.length === 2 && br.every(r => /第 [\d,]+ 位$/.test(r.rk)) && br.find(r => r.w === 'tacit')?.m === 'adj. 心照不宣的', JSON.stringify(br));
    if (process.env.SHOT) { await p.evaluate(() => document.querySelector('#vb-all')?.click()); await p.waitForTimeout(200); await p.screenshot({ path: `${process.env.SHOT}/单词本页.png` }); }
    ok('T155 无页面报错', p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  // T155b 复习中清单：点单词打开单词卡
  { const { c, p } = await ctx({ items: base([item('wgw', 'wgw_en_tacit', { n: 2, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 })], 1), mobile: 390 });
    await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID);
    await p.goto(BASE); await p.waitForSelector('[data-list="due"]');
    await p.click('[data-list="due"]'); await p.waitForSelector('.lsheet .lrow'); await p.waitForTimeout(500);
    await p.tap('.lsheet .lrow[data-w="tacit"] .vb-w'); await p.waitForTimeout(500);
    const card = await p.evaluate(() => ({ w: document.querySelector('.wsheet-card .w')?.textContent || '', list: !!document.querySelector('.lsheet') }));
    ok('T155b 复习中清单点单词打开单词卡（叠在清单上）', /tacit/.test(card.w) && card.list, JSON.stringify(card));
    ok('T155b 无页面报错', p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  // T158 单词卡改版（#156）：词频在单词左上、自动字号、右边整块按钮对齐、同族词展开、词根词源块、词缀卡
  for (const [theme, W] of [['light', 393], ['dark', 393], ['light', 360]]) {
    const notes = [item('wgn', 'wgn_en_believe', { root: 'be-（加强）+ lieve（珍爱、相信）', ety: '来自古英语 belȳfan。', src: 'm', at: 1, v: 3, hl: 'zh-CN' }), item('wgn', 'wgn_en_internationalization', { root: 'inter-（之间）+ nation（国家）+ -al（……的）+ -iz（使……化）+ -ation（名词）', ety: '', src: 'm', at: 1, v: 3, hl: 'zh-CN' })];
    const { c, p } = await ctx({ items: base(notes, 1), settings: { theme, showEty: true }, mobile: W });
    await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID);
    const geo = () => p.evaluate(() => { const R = s => document.querySelector(s)?.getBoundingClientRect(); const rk = R('.wc-rk'), w = R('.wc-l > .say-w'), fb = R('.famx-btn'), r = R('.wc-r'), kn = R('.wc-r .b-kn'), vb = R('.wc-r .b-vb');
      return { rkTop: rk && Math.round(rk.top), rTop: Math.round(r.top), rBot: Math.round(r.bottom), end: Math.round((fb || w).bottom), wRight: Math.round(w.right), rLeft: Math.round(r.left), fs: parseFloat(getComputedStyle(document.querySelector('.wc-l > .say-w')).fontSize), wrap: document.querySelector('.wc-l > .say-w').classList.contains('wl-wrap'), kn: document.querySelector('.wc-r .b-kn')?.textContent, vb: document.querySelector('.wc-r .b-vb')?.textContent, knH: Math.round(kn?.height || 0), vbH: Math.round(vb.height), ph: !!document.querySelector('.word-card .ws-ph'), pdot: !!document.querySelector('.word-card .say-w .pdot, .word-card .s-txt .pdot'), n: document.querySelector('.famx-n')?.textContent, chips: [...document.querySelectorAll('.ety-chips .ec')].map(e => e.dataset.t + ':' + e.textContent) }; });
    await p.goto(BASE + '#/word/believe'); await p.waitForSelector('.wc-head'); await p.waitForTimeout(700);
    const g1 = await geo();
    ok(`T158 ${theme} ${W} believe：词频在单词上面，右边整块顶对词频、底对同族词，按钮和单词不重叠`, Math.abs(g1.rTop - g1.rkTop) <= 2 && Math.abs(g1.rBot - g1.end) <= 2 && g1.wRight <= g1.rLeft && g1.fs === 38 && g1.kn === '熟词' && g1.vb === '加入学习中' && g1.n === '6', JSON.stringify(g1));
    ok(`T158 ${theme} ${W} 没有音标和播放点；词根词源是一块块（前缀 be + 词根 lieve）`, !g1.ph && !g1.pdot && g1.chips.join(',') === 'pre:be,root:lieve', JSON.stringify(g1));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/${theme}-${W}-believe.png` });
    await p.tap('.famx-btn'); await p.waitForTimeout(700);
    const fam = await p.evaluate(() => ({ open: document.querySelector('.famx-btn').getAttribute('aria-expanded'), rows: [...document.querySelectorAll('.ws-famx .fx-row')].map(r => [...r.querySelectorAll('.fx-wd > *:not(.fx-dot)')].map(x => (x.classList.contains('fx-a') ? '[' + x.textContent + ']' : x.textContent)).join('') + ' ' + r.querySelector('.fx-zh').textContent), firstIsFam: document.querySelector('.wgrp > .wsec').classList.contains('ws-famx') }));
    ok(`T158 ${theme} ${W} 点同族词：释义上面展开，词缀拆开标出，右边有中文`, fam.open === 'true' && fam.firstIsFam && fam.rows.length === 6 && fam.rows[0].startsWith('believ[able]') && fam.rows.some(r => r.startsWith('[un]believ[able]')) && fam.rows.every(r => / \S/.test(r)), JSON.stringify(fam));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/${theme}-${W}-believe-展开同族词.png` });
    await p.tap('.ws-famx .fx-a'); await p.waitForSelector('.afx-card'); await p.waitForTimeout(400);
    const afx = await p.evaluate(() => ({ k: document.querySelector('.afx-k').textContent, m: document.querySelector('.afx-m')?.textContent, fam: [...document.querySelectorAll('.afx-exs:last-of-type .afx-ex')].map(x => x.textContent) }));
    ok(`T158 ${theme} ${W} 点词缀出词缀卡（意思 + 例词 + 这个词族里）`, afx.k === '-able' && /能/.test(afx.m) && afx.fam.includes('unbelievable'), JSON.stringify(afx));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/${theme}-${W}-词缀卡.png` });
    await p.goBack(); await p.waitForTimeout(500);
    await p.tap('.ws-famx .fx-row[data-go="believer"] .fx-r'); await p.waitForTimeout(800);
    ok(`T158 ${theme} ${W} 点同族词一行进那个词的单词卡，同族词仍展开`, (await p.evaluate(() => location.hash)) === '#/word/believer' && (await p.$eval('.famx-btn', b => b.getAttribute('aria-expanded'))) === 'true');
    await p.tap('.famx-btn'); await p.waitForTimeout(400);
    await p.goto(BASE + '#/word/internationalization'); await p.waitForSelector('.wc-head'); await p.waitForTimeout(700);
    const g2 = await geo();
    ok(`T158 ${theme} ${W} 特长单词：缩到 24px 还放不下就折行，不占右边按钮`, g2.fs === 24 && g2.wrap && g2.wRight <= g2.rLeft && Math.abs(g2.rBot - g2.end) <= 2, JSON.stringify(g2));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/${theme}-${W}-internationalization.png` });
    await p.goto(BASE + '#/word/go'); await p.waitForSelector('.wc-head'); await p.waitForTimeout(500);
    const g3 = await geo();
    ok(`T158 ${theme} ${W} 短词（无词根块时）右边整块不被压扁：两排都至少 30px`, g3.knH >= 30 && g3.vbH >= 32 && Math.abs(g3.rBot - g3.end) <= 2, JSON.stringify(g3));
    ok(`T158 ${theme} ${W} 无页面报错`, p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  // T159 词根块下写意思、整体解释、熟词撤回、学习模式排版对调（创始人 2026-12-19）
  { const notes = [item('wgn', 'wgn_en_believe', { root: 'be-（加强；使）+ lieve（相信）', ety: '来自古英语。', sum: '加强 + 相信 → 真心相信 → 相信', src: 'm', at: 1, v: 3, hl: 'zh-CN' }), item('wgn', 'wgn_en_agree', { root: 'a-（向）+ gree（喜欢、乐意）', ety: '来自古法语。', src: 'm', at: 1, v: 3, hl: 'zh-CN' })];
    const { c, p } = await ctx({ items: base(notes, 2), settings: { showEty: true }, mobile: 393 });
    await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID);
    await p.goto(BASE + '#/word/believe'); await p.waitForSelector('.ety-chips'); await p.waitForTimeout(400);
    const e1 = await p.evaluate(() => ({ ms: [...document.querySelectorAll('.ety-chips .ec-b')].map(b => b.querySelector('.ec').textContent + '/' + (b.querySelector('.ec-m')?.textContent || '')), sum: document.querySelector('.ety-sum')?.textContent || '', kn: document.querySelector('#w-known').textContent }));
    ok('T159 词根块下面写意思（遇到「；」截断），下一行整体解释；按钮写「熟词」', e1.ms.join(',') === 'be/加强,lieve/相信' && e1.sum === '加强 + 相信 → 真心相信 → 相信' && e1.kn === '熟词', JSON.stringify(e1));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/词根块-意思.png` });
    await p.goto(BASE + '#/word/agree'); await p.waitForSelector('.ety-chips'); await p.waitForTimeout(300);
    const e2 = await p.evaluate(() => ({ ms: [...document.querySelectorAll('.ety-chips .ec-m')].map(x => x.textContent), sum: !!document.querySelector('.ety-sum') }));
    ok('T159 没有整体解释数据就不显示那一行；「、」保留', e2.ms.join(',') === '向,喜欢、乐意' && !e2.sum, JSON.stringify(e2));
    await p.tap('#w-known'); await p.waitForTimeout(300);
    const t1 = await p.evaluate(() => ({ t: document.querySelector('#toast').textContent, act: document.querySelector('#toast').classList.contains('act'), on: document.querySelector('#w-known').classList.contains('is-on') }));
    ok('T159 点「熟词」：变绿，底部「已标为熟词 撤回」', /已标为熟词/.test(t1.t) && /撤回/.test(t1.t) && t1.act && t1.on, JSON.stringify(t1));
    await p.tap('#toast b'); await p.waitForTimeout(400);
    const t2 = await p.evaluate(() => document.querySelector('#w-known').classList.contains('is-on'));
    const pg = (await idbAll(p)).find(x => x.id === 'wgw_en_agree');
    ok('T159 点撤回：恢复原状（原来没有进度记录就删掉）', !t2 && (!pg || pg.deleted), JSON.stringify(pg));
    await p.tap('#w-known'); await p.waitForTimeout(4300);
    ok('T159 撤回提示停 4 秒后消失', !(await p.evaluate(() => document.querySelector('#toast').classList.contains('show'))));
    await p.tap('#w-known'); await p.waitForTimeout(300);
    ok('T159 已是熟词再点 = 取消，不出撤回', !(await p.evaluate(() => /已标为熟词/.test(document.querySelector('#toast').textContent) && document.querySelector('#toast').classList.contains('show'))));
    // 学习模式
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .wc-head.flip'); await p.waitForTimeout(800);
    const L = await p.evaluate(() => { const q = s => document.querySelector('.study-card ' + s), R = s => q(s)?.getBoundingClientRect();
      const secs = [...document.querySelectorAll('.study-card .wgrp > .wsec, .study-card .wgrp > .wnotes')].map(x => x.className.replace('wsec ', '').split(' ')[0]);
      return { grpAbove: R('.wgrp').bottom <= R('.wc-head').top, secs, famAbove: !q('.famx-btn') || R('.famx-btn').bottom <= R('.say-w').top + 1, rkBelow: !q('.wc-rk') || R('.wc-rk').top >= R('.say-w').bottom - 1, vbAbove: R('.b-vb').bottom <= R('.b-kn').top, w: q('.say-w').textContent }; });
    ok('T159 学习模式：小卡在上（例句 → 释义 → 词根词源 → 同族词），卡头在下；同族词在单词上、词频在下，「加入学习中」在上、「熟词」在下', L.grpAbove && L.secs[0] === 'ws-ex' && L.secs[1] === 'ws-mean' && L.famAbove && L.rkBelow && L.vbAbove, JSON.stringify(L));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/学习模式.png` });
    ok('T159 学习模式例句下面没有「＋ 展开」', !(await p.$('.study-card .more-sent, .study-card .ex-row')));
    await p.tap('#too-easy'); await p.waitForTimeout(500);
    const w2 = await p.$eval('.study-card .say-w', x => x.textContent);
    await p.tap('#toast b'); await p.waitForTimeout(600);
    const w3 = await p.$eval('.study-card .say-w', x => x.textContent);
    ok('T159 学习模式标熟词换下一张，撤回回到这张', w2 !== L.w && w3 === L.w, JSON.stringify({ a: L.w, b: w2, c: w3 }));
    ok('T159 无页面报错', p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  // T160 学习卡片左右滑手感 B「稍稳一点」（创始人 2026-12-19）：拖过卡宽 25% 换；或拖过 30px 且松手前快速一甩也换；慢慢拖一点弹回
  { const { c, p } = await ctx({ items: base([], 4), mobile: 393 });
    await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID);
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .wc-head'); await p.waitForTimeout(800);
    const cdp = await c.newCDPSession(p);
    const tch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    const pos = () => p.$eval('.meta-row', x => (x.textContent.match(/(\d+) \/ \d+/) || [])[1]);
    // 从 x0 拖 steps 步、每步 px、间隔 ms，返回飞出时长
    const drag = async (px, steps, ms) => { const b = await (await p.$('.study-card')).boundingBox(); const x0 = b.x + b.width / 2, y = b.y + 80;
      await p.evaluate(() => { window.__dur = null; const o = Element.prototype.animate; Element.prototype.animate = function (k, opt) { if (this.classList.contains('fly-out')) window.__dur = opt.duration; return o.call(this, k, opt); }; });
      await tch('touchStart', x0, y); for (let k = 1; k <= steps; k++) { await p.waitForTimeout(ms); await tch('touchMove', x0 + px * k, y); } await tch('touchEnd'); await p.waitForTimeout(500); return p.evaluate(() => window.__dur); };
    const W = (await (await p.$('.study-card')).boundingBox()).width;
    const n0 = await pos();
    await drag(-8, 5, 60); // 40px，慢（约 0.13 px/ms）
    ok('T160 慢慢拖 40px 松手：弹回不换', (await pos()) === n0, n0);
    const d1 = await drag(-25, 3, 0); // 75px（不到卡宽 25%），快
    const n1 = await pos();
    ok('T160 拖过 30px 快速一甩：换下一张，飞出时长 170～300ms', n1 === String(+n0 + 1) && d1 >= 170 && d1 <= 300, JSON.stringify({ n0, n1, d1 }));
    const step = Math.ceil(W * 0.26 / 10);
    const d2 = await drag(-step, 10, 60); // 拖过 25%，慢
    ok('T160 慢慢拖过卡宽 25%：换下一张，慢放时长 300ms', (await pos()) === String(+n1 + 1) && d2 === 300, JSON.stringify({ d2, W }));
    await drag(25, 3, 0);
    ok('T160 往右快甩：回上一张', (await pos()) === n1);
    await drag(25, 3, 0); // 回到第 1 张
    const f = await pos(); await drag(25, 3, 0);
    ok('T160 第一张往右甩：不翻页', (await pos()) === f && f === '1', f);
    ok('T160 无页面报错', p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  // T156 单词卡两个按钮（学习中 / 单词本）和单独的单词本（收藏）
  { const { c, p } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' })], 1), mobile: 390 });
    await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID);
    await p.goto(BASE); await p.waitForSelector('#ht-search'); await p.tap('#ht-search'); await p.waitForSelector('#wsl-q');
    await p.fill('#wsl-q', 'tacit'); await p.waitForSelector('.wsl-card .vb2', { timeout: 3000 });
    const fq = await p.$$eval('.wsl-row .wsl-w', ws => ws.map(w => [w.textContent, !!w.querySelector('.fq')]));
    const s0 = await p.$eval('.wsl-card', c => ({ vb: c.querySelector('.b-vb')?.textContent, vbOn: c.querySelector('.b-vb')?.classList.contains('on'), nb: !!c.querySelector('.b-nb'), nbOn: c.querySelector('.b-nb')?.classList.contains('on'), oldMark: !!c.querySelector('.vb-mark'), known: !!c.querySelector('.wc-r .act-known') }));
    ok('T156 展开卡右上是「加入学习中」大按钮和单词本书签钮，没有旧书签；「认识」在右上整块里（#156）', s0.vb === '加入学习中' && !s0.vbOn && s0.nb && !s0.nbOn && !s0.oldMark && s0.known, JSON.stringify(s0));
    ok('T156 查单词候选行单词后面有词频书标签', fq.length === 0 || fq.some(x => x[1]), JSON.stringify(fq));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/展开卡-两个按钮.png` });
    await p.tap('.wsl-card .b-nb'); await p.waitForTimeout(200);
    await p.tap('.wsl-card .b-vb'); await p.waitForTimeout(300);
    const items = await idbAll(p);
    const has = { nb: items.some(x => x.kind === 'wgb' && x.id === 'wgb_en_tacit' && !x.deleted), vb: items.some(x => x.kind === 'card' && !x.deleted && x.data.q === 'tacit' && x.data.deckId === 'vocabulary-book') };
    const s1 = await p.$eval('.wsl-card', c => ({ vbOn: c.querySelector('.b-vb').classList.contains('on'), nbOn: c.querySelector('.b-nb').classList.contains('on') }));
    ok('T156 点书签加进单词本（wgb），点「学习中」加进学习中，两个按钮都变成已加入', has.nb && has.vb && s1.vbOn && s1.nbOn, JSON.stringify({ has, s1 }));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/展开卡-两个都加入.png` });
    await p.tap('.wsl-card .b-vb'); await p.waitForTimeout(300);
    const items2 = await idbAll(p);
    ok('T156 再点「学习中」只移出学习中，单词本里还在', !items2.some(x => x.kind === 'card' && !x.deleted && x.data.q === 'tacit') && items2.some(x => x.id === 'wgb_en_tacit' && !x.deleted));
    await p.goto(BASE + '#/books'); await p.waitForSelector('#view .vb-row');
    const rows = await p.$$eval('#view .vb-row', rs => rs.map(r => r.dataset.w));
    ok('T156 底部「单词本」只列收藏的词', rows.join(',') === 'tacit', rows.join(','));
    await p.tap('#view .vb-row[data-w="tacit"] .vb-w'); await p.waitForSelector('.wsheet .vb2');
    const sh = await p.$eval('.wsheet', s => ({ nbOn: s.querySelector('.b-nb').classList.contains('on'), known: !!s.querySelector('.act-known'), ex: !!s.querySelector('.all-sents') }));
    ok('T156 单词本点一行：底部单词卡带两个按钮，没有「标记为已掌握」和例句', sh.nbOn && !sh.known && !sh.ex, JSON.stringify(sh));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/单词本-底部卡.png` });
    await p.tap('.wsheet .b-nb'); await p.waitForTimeout(200); await p.goBack(); await p.waitForTimeout(700);
    const after = await p.evaluate(() => ({ sheet: !!document.querySelector('.wsheet-mask'), rows: document.querySelectorAll('#view .vb-row').length }));
    ok('T156 在底部卡里移出单词本，关掉后单词本里没有了', !after.sheet && after.rows === 0, JSON.stringify(after));
    await p.goto(BASE + '#/word/tacit'); await p.waitForSelector('#w-known');
    const wv = await p.evaluate(() => ({ vb2: !!document.querySelector('.study-card .vb2'), inRk: !!document.querySelector('.study-card .wc-r #w-known') }));
    await p.tap('#w-known'); await p.waitForTimeout(400);
    const kn = await p.$eval('#w-known', b => ({ t: b.textContent, on: b.classList.contains('is-on') }));
    ok('T156 #/word 单词卡：两个按钮，「认识」在右上整块里，点了变已掌握（浅绿，读屏「取消已掌握」）', wv.vb2 && wv.inRk && kn.t === '熟词' && kn.on, JSON.stringify({ wv, kn }));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/单词卡页.png` });
    ok('T156 无页面报错', p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  // T157 学习卡、做题后的卡也是两个按钮（创始人 2026-12-19「所有卡片都改成俩按钮」）
  { const { c, p } = await ctx({ items: base([item('deck', 'vocabulary-book', { name: '单词本' })], 2), mobile: 390 });
    await p.evaluate(u => localStorage.setItem('wg_homeintro_' + u, JSON.stringify({ done: 1 })), UID);
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.study-card .vb2', { timeout: 20000 });
    await p.waitForTimeout(800);
    const s = await p.evaluate(() => ({ vb2: !!document.querySelector('.study-card .vb2'), old: !!document.querySelector('.study-card .vb-mark'), easy: !!document.querySelector('.study-card .wc-r #too-easy') }));
    ok('T157 学习卡：两个按钮，没有旧书签', s.vb2 && !s.old && s.easy, JSON.stringify(s));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/学习卡.png` });
    await p.tap('.study-card .b-nb'); await p.waitForTimeout(300);
    ok('T157 学习卡点书签加进单词本', (await idbAll(p)).some(x => x.kind === 'wgb' && !x.deleted));
    await toQuiz(p); await p.waitForSelector('button[data-x="dunno"]', { timeout: 20000 }); await p.click('button[data-x="dunno"]'); await p.waitForSelector('#reveal .vb2', { timeout: 8000 }).catch(() => {});
    const r = await p.evaluate(() => ({ vb2: !!document.querySelector('#reveal .vb2'), old: !!document.querySelector('#reveal .vb-mark') }));
    ok('T157 做题后的卡：两个按钮', r.vb2 && !r.old, JSON.stringify(r));
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/做题后卡.png` });
    ok('T157 无页面报错', p.errors.length === 0, p.errors.join(' | '));
    await c.close(); }
  const f = results.filter(r => !r.c);
  console.log(`\n共 ${results.length} 项：PASS ${results.length - f.length} / FAIL ${f.length}`);
  await browser.close();
  process.exit(f.length || !results.length ? 1 : 0); // 有失败时退出码非零（第四轮自审）
})().catch(async e => { console.log('SCRIPT ERROR', e.message); await browser?.close(); process.exit(1); });

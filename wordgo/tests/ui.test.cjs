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
  const c = await browser.newContext({ viewport: { width: 400, height: 860 }, serviceWorkers: opts.sw ? 'allow' : 'block' });
  const st = { calls: 0, noteCalls: 0, mode: opts.mode || 'normal', bodies: [], hold: null };
  const sb = fake.createState(); await fake.install(c, sb);
  if (!opts.noKey) sb.aiKey('a@test', 'openai', 'sk-test-server-key');
  st.sb = sb;
  await c.route(/api\.(openai|anthropic)\.com/, r => { st.direct = (st.direct || 0) + 1; r.fulfill({ status: 500, body: 'direct AI request blocked' }); });
  sb.aiRoute = async r => {
    const body = JSON.parse(r.request().postData());
    const u = body.messages[1].content; const words = [...u.matchAll(/^\d+\. (.+?)(?: — | \(|$)/gm)].map(m => m[1].trim());
    if (u.includes('"ety"')) { // 单词解析请求：单独计数，不算进例句请求次数
      st.noteCalls++;
      const items = words.map(w => ({ word: w, ety: `${w} 的词源`, root: `${w} 的词根`, mem: `${w} 的记忆方法` }));
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 50, completion_tokens: 30 } }) });
    }
    st.calls++; st.bodies.push(body);
    if (st.hold) await st.hold;
    if (st.mode === '429') return r.fulfill({ status: 429, contentType: 'application/json', body: '{"error":{"message":"rate limited"}}' });
    if (st.mode === 'badjson') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: 'not json at all' } }] }) });
    const items = words.map(w => ({ word: w, s: st.mode === 'hard'
      ? [{ en: `The ostentatious philatelist will ${w} quickly.`, zh: '难', m: '意思' }, { en: `A meticulous archivist can ${w} it.`, zh: '难', m: '意思' }]
      : TPL.map((t, i) => ({ en: t.replace('{w}', w) + (st.calls > 1 ? '' : ''), zh: `译文${i + 1}`, m: `义${i + 1}` })) }));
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
  }), { items: opts.items, meta: { ...(opts.anon ? {} : { owner: UID, migrated: 3 }), ...(opts.meta || {}) }, ls: { ...(opts.anon ? {} : { 'sb-cymouumznkfprjzrlhlp-auth-token': sb.session('a@test') }), wg_settings: { keyMode: 'inherit', prefetch: 1, dailyCap: 40, autoSay: false, autoSayV: 1, showEty: false, showRoot: false, showMem: false, ...(opts.settings || {}) } } });
  return { c, p, st };
}
const idbAll = p => p.evaluate(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').getAll(); q.onsuccess = () => res(q.result); }; }));
const base = (extra = [], daily = 3, book = 'tag:cet4') => [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book, daily, qtypes: { choice: false, rate: true }, maxExtra: 0 }), ...extra];
async function answer(p, g) { await p.waitForSelector('#qbox button[data-g]', { timeout: 20000 }); await p.click(`#qbox button[data-g="${g}"]`); await p.waitForSelector('#next'); }

(async () => {
  browser = await chromium.launch();
  // T12 打开首页不发 AI 请求
  { const { c, p, st } = await ctx({ items: base() });
    await p.goto(BASE); await p.waitForSelector('#go-learn'); await p.waitForTimeout(3000);
    ok('T12 只打开首页：0 次 AI 请求', st.calls === 0, `calls=${st.calls}`);
    await p.click('#go-learn'); await p.waitForSelector('#qbox button', { timeout: 20000 });
    ok('T12 进入背单词才请求，且按预生成数量（当前+1 个词）', st.calls >= 1 && st.bodies.every(b => (b.messages[1].content.match(/^\d+\. /gm) || []).length <= 2), `calls=${st.calls}`);
    await p.screenshot({ path: '/tmp/wordgo-u-card.png' });
    await c.close(); }

  // T06 一个词一直答「不认识」：最多出 3 次，这一轮能结束，词进待复习
  { const { c, p } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn');
    for (let i = 0; i < 3; i++) { await answer(p, 1); await p.click('#next'); }
    await p.waitForSelector('.done-big', { timeout: 10000 });
    const txt = await p.textContent('#view');
    ok('T06 一直答错：出满 3 次后结束这一轮', /待复习\s*1/.test(txt), txt.replace(/\s+/g, ' ').slice(0, 120));
    const prog = (await idbAll(p)).filter(x => x.kind === 'wgw');
    ok('T06 错词保留待复习（due 在 10 分钟内）', prog.length === 1 && prog[0].data.due - Date.now() < 11 * 60000);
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
    await p.screenshot({ path: '/tmp/wordgo-u-finish.png', fullPage: true });
    await c.close(); }

  // T08 换词本：会话按词本分开，换回去能接着背
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.click('#next');
    const w1 = (await idbAll(p)).find(x => x.kind === 'wgw').id;
    await p.goto(BASE + '#/books'); await p.waitForSelector('.bookrow'); await p.click('.bookrow[data-id="tag:gre"]');
    await p.waitForSelector('#go-learn'); await p.click('#go-learn'); await p.waitForSelector('#qbox button[data-g]');
    const word = (await p.textContent('.sent-en b')).toLowerCase();
    const isGre = await p.evaluate(async w => { const d = await (await fetch('data/en.json')).json(); const r = d.rows.find(x => x[0] === w); return !!r && (r[3] & (1 << 7)) > 0; }, word);
    ok('T08 换到 GRE 后，新一轮的词来自 GRE（不混入四级的旧一轮）', isGre, word);
    await p.goto(BASE + '#/books'); await p.waitForSelector('.bookrow'); await p.click('.bookrow[data-id="tag:cet4"]');
    await p.waitForSelector('#go-learn');
    ok('T08 换回四级：显示「继续学习」，接着上次那一轮', (await p.textContent('#go-learn')).includes('继续学习'));
    await c.close(); }

  // T09 AI 只给超难句：一句都不缓存为合格句，明确告诉用户
  { const { c, p, st } = await ctx({ items: base([], 1), mode: 'hard' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]', { timeout: 30000 });
    const t = await p.textContent('.sent-card');
    const wgs = (await idbAll(p)).filter(x => x.kind === 'wgs');
    ok('T09 超难句不进合格缓存（s 为空）', wgs.length === 1 && wgs[0].data.s.length === 0, JSON.stringify(wgs[0]?.data).slice(0, 120));
    ok('T09 告诉用户原因、改为只看单词', /暂无符合难度要求的例句/.test(t), t.replace(/\s+/g, ' ').slice(0, 100));
    ok('T09 重写有上限（3 轮 = 3 次请求）', st.calls === 3, `calls=${st.calls}`);
    await c.close(); }

  // T11/T10 自建单词本：词库外的词和短语不丢
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE + '#/books'); await p.waitForSelector('#cb-words');
    await p.fill('#cb-name', '测试本'); await p.fill('#cb-words', "abandon\ngive up = 放弃\nzorblaxian = 测试释义\nrock'n'roll\nabandon");
    await p.click('#cb-add'); await p.waitForSelector('.chips');
    const t = (await p.textContent('#view')).replace(/\s+/g, ' ');
    ok('T11 4 条不同的词都保留（重复的 abandon 合并）', /全部 4/.test(t), t.slice(0, 80));
    ok('T11 词库外条目原样保留并显示自己写的释义', t.includes('zorblaxian') && t.includes('测试释义') && t.includes("rock'n'roll") && /词库外 3/.test(t));
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]', { timeout: 20000 });
    let found = false;
    for (let i = 0; i < 4 && !found; i++) { const h = await p.innerHTML('.sent-en'); if (h.includes('<b>give up</b>')) found = true; await answer(p, 3); await p.click('#next'); if (await p.$('.done-big')) break; await p.waitForSelector('#qbox button[data-g]', { timeout: 20000 }).catch(() => {}); }
    ok('T11 短语 give up 能学，例句里整段加粗', found);
    ok('T11 没有脚本错误', p.errors.length === 0, p.errors.join(';'));
    await c.close(); }

  // T14 连续换两句：按钮都在，各自生效
  { const { c, p, st } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn'); await answer(p, 3);
    await p.evaluate(() => { const d = document.querySelector('details.more-sents'); if (d) d.open = true; }); await p.waitForSelector('.all-sents .swap');
    const before = await p.$$eval('.all-sents .s', els => els.map(e => e.firstElementChild.textContent));
    await p.click('.all-sents .s:nth-child(1) .swap'); await p.waitForFunction(() => !document.querySelector('.all-sents .swap[disabled]'), null, { timeout: 15000 });
    const n1 = await p.$$eval('.all-sents .swap', b => b.length);
    await p.click('.all-sents .s:nth-child(2) .swap'); await p.waitForFunction(() => !document.querySelector('.all-sents .swap[disabled]'), null, { timeout: 15000 });
    const after = await p.$$eval('.all-sents .s', els => els.map(e => e.firstElementChild.textContent));
    ok('T14 换句后「换一句」按钮都还在', n1 === before.length && n1 >= 3, `${n1}/${before.length}`);
    ok('T14 连续换两句都生效', after.filter(x => !before.includes(x)).length === 2, JSON.stringify(after).slice(0, 160));
    await p.screenshot({ path: '/tmp/wordgo-u-reveal.png', fullPage: true });
    await c.close(); }

  // T15 测试做到一半刷新、背单词做到一半刷新：都能接着做
  { const { c, p } = await ctx({ items: [] });
    await p.goto(BASE + '#/test'); await p.waitForSelector('#test-ask button');
    for (let i = 0; i < 6; i++) { await p.waitForSelector('#test-ask button'); if (await p.$('#test-ask .opt')) await p.click('#test-ask .opt'); else await p.click('#test-ask button[data-y="0"]'); }
    const w = await p.textContent('.test-word');
    await p.reload(); await p.waitForSelector('.menu button');
    const t = await p.textContent('.menu');
    await p.click('.menu button[data-v="1"]'); await p.waitForSelector('.test-word');
    ok('T15 测试刷新后接着做：同一题、已完成 6 题', (await p.textContent('.test-word')) === w && /已完成 6 题/.test(t), w + ' | ' + t);
    await c.close(); }
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.click('#next'); await p.waitForSelector('#qbox button[data-g]');
    await p.goto(BASE); await p.reload(); await p.waitForSelector('#go-learn');
    const t = await p.textContent('#view');
    ok('T15 背单词刷新后：首页显示「继续学习（剩余 2）」', /继续学习（剩余 2）/.test(t));
    const progs = (await idbAll(p)).filter(x => x.kind === 'wgw').length;
    await p.click('#go-learn'); await answer(p, 3); await p.click('#next');
    ok('T15 接着背不重复计分（进度记录 1→2 条）', progs === 1 && (await idbAll(p)).filter(x => x.kind === 'wgw').length === 2);
    await c.close(); }

  // T16 掌握水平下降后，缓存的例句重新校验；不自动付费重生成
  { const sents = { s: [{ en: 'I saw a magnificent apple today.', zh: 'x', v: 2 }, { en: 'The magnificent apple was red.', zh: 'x', v: 2 }, { en: 'This magnificent apple is mine.', zh: 'x', v: 2 }], at: 1 };
    const items = [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:zk', daily: 1, qtypes: { choice: false, rate: true }, maxExtra: 0 }), item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_apple', sents)];
    const { c, p, st } = await ctx({ items, settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.sent-card');
    const hi = await p.textContent('.sent-card');
    await p.evaluate(w => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const t = r.result.transaction('items', 'readwrite'); t.objectStore('items').put({ id: 'wgt_en', kind: 'wgt', data: w, updated_at: Date.now() + 5, deleted: false, dirty: true }); t.oncomplete = res; }; }), wgt(3000));
    await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('wg_sess_')) localStorage.removeItem(k); });
    await p.goto(BASE); await p.reload(); await p.goto(BASE + '#/learn'); await p.waitForSelector('.sent-card');
    const lo = await p.textContent('.sent-card');
    ok('T16 词汇量高时：含 magnificent 的句子合格、显示', /magnificent/.test(hi));
    ok('T16 词汇量变低后：这些句子不再显示', !/magnificent/.test(lo), lo.replace(/\s+/g, ' ').slice(0, 80));
    ok('T16 不自动发起付费请求（AI 关闭时 0 次）', st.calls === 0);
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

  // T18 AI 一直 429 / 返回坏 JSON：有限重试后给出可理解的错误，可以继续学
  { const { c, p, st } = await ctx({ items: base([], 1), mode: '429' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]', { timeout: 60000 });
    const t = await p.textContent('.sent-card');
    ok('T18 429：最多 3 次请求后停止', st.calls === 3, `calls=${st.calls}`);
    ok('T18 429：提示原因，仍可只看单词继续', /429/.test(t) && /请求过于频繁或额度不足/.test(t), t.replace(/\s+/g, ' ').slice(0, 100));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), mode: 'badjson' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]', { timeout: 30000 });
    ok('T18 坏 JSON：1 次后停止并提示', st.calls === 1 && /AI 返回格式错误/.test(await p.textContent('.sent-card')), `calls=${st.calls}`);
    await c.close(); }
  // 离开页面时取消进行中的请求
  { const { c, p, st } = await ctx({ items: base([], 1) });
    let release; st.hold = new Promise(r => release = r);
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#skip-wait');
    await p.goto(BASE + '#/settings/ai'); await p.waitForSelector('#ai-on'); release(); await p.waitForTimeout(800);
    ok('T18 离开背单词页：进行中的请求被取消，结果不写入', (await idbAll(p)).filter(x => x.kind === 'wgs').length === 0);
    await c.close(); }

  // T20 AI 关闭：不发请求；每日上限：到了就停
  { const { c, p, st } = await ctx({ items: base([], 3), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]');
    ok('T20 AI 关闭：0 次请求，界面说明只显示单词', st.calls === 0 && /AI 未启用/.test(await p.textContent('.sent-card')));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), noKey: true });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]'); await p.waitForTimeout(800);
    ok('T20 账号里没有密钥：不发请求，提示未设置 API 密钥', st.calls === 0 && /未设置 API 密钥/.test(await p.textContent('.sent-card')), await p.textContent('.sent-card'));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]'); await p.waitForTimeout(1500);
    const up = st.sb.ai.upstream[0];
    ok('T20 例句请求经云端代理：浏览器不直连服务商，服务商收到服务器端密钥', st.calls > 0 && !st.direct && up?.headers.authorization === 'Bearer sk-test-server-key', `calls=${st.calls} direct=${st.direct || 0}`);
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1), settings: { dailyCap: 2 }, mode: 'hard' });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]', { timeout: 30000 });
    ok('T12 每天上限 2 次：第 3 轮不再请求，并提示', st.calls === 2 && /每日请求上限/.test(await p.textContent('.sent-card')), `calls=${st.calls}`);
    await p.goto(BASE + '#/settings/ai'); await p.waitForSelector('#ai-save');
    ok('T12 AI 服务设置页显示今日请求次数', /今日例句请求\s*2/.test(await p.textContent('#view')));
    await p.screenshot({ path: '/tmp/wordgo-u-settings.png', fullPage: true });
    await c.close(); }

  // T03 例句请求还没返回时，另一个页面清空了本机数据（退出/换账号）：结果不写入
  { const { c, p, st } = await ctx({ items: base([], 1) });
    let release; st.hold = new Promise(r => release = r);
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#skip-wait');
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

  // T24 设置首页只有分类入口；不显示版本号、不放其他 App 的链接
  { const { c, p } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/settings'); await p.waitForSelector('.setlist');
    const entries = await p.$$eval('.setlist a', a => a.map(x => x.textContent.replace('›', '').trim()));
    ok('T24 设置首页只有 4 个分类入口', JSON.stringify(entries) === JSON.stringify(['学习', '声音', 'AI 服务', '账户与同步']), JSON.stringify(entries));
    ok('T24 设置首页没有输入控件', (await p.$$('#view input, #view select')).length === 0);
    let bad = [];
    for (const h of ['#/settings', '#/settings/study', '#/settings/speech', '#/settings/ai', '#/settings/account', '', '#/books']) {
      await p.goto(BASE + h); await p.waitForTimeout(600);
      const t = await p.evaluate(() => document.body.innerText);
      if (/1\.0\d[a-z]?|版本|刷题|书读|当前生效|测试一下/.test(t)) bad.push(h);
      if (await p.$('a[href^="../"]')) bad.push(h + ' link');
    }
    ok('T24 各页面不显示版本号、其他 App 名称或跳转链接', bad.length === 0, bad.join(','));
    await p.screenshot({ path: '/tmp/wordgo-u-settings.png' });
    await p.goto(BASE + '#/settings/ai'); await p.waitForSelector('#ai-save'); await p.screenshot({ path: '/tmp/wordgo-u-settings-ai.png', fullPage: true });
    await c.close(); }
  // T25 音效：答对、答错、下一题、本轮完成；音量 0 时不发声
  { const { c, p } = await ctx({ items: base([], 2) });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.waitForTimeout(200);
    let k = await p.evaluate(() => window.__sfx || []);
    ok('T25 自评「认识」播放正确音效', k.includes('correct'), JSON.stringify(k));
    await p.click('#next'); await answer(p, 1); await p.waitForTimeout(200);
    k = await p.evaluate(() => window.__sfx || []);
    ok('T25 「下一个」播放翻页音效，「不认识」播放错误音效', k.includes('navigate') && k.includes('wrong'), JSON.stringify(k));
    await p.click('#next'); await answer(p, 3); await p.click('#next'); await p.waitForSelector('#more'); await p.waitForTimeout(500);
    k = await p.evaluate(() => window.__sfx || []);
    ok('T25 本轮完成播放完成音效', k.includes('done'), JSON.stringify(k));
    await c.close(); }
  { const { c, p } = await ctx({ items: base([], 1), settings: { soundVolume: 0 } });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.waitForTimeout(300);
    ok('T25 音效音量为 0 时不播放', (await p.evaluate(() => (window.__sfx || []).length)) === 0);
    await p.goto(BASE + '#/settings/speech'); await p.waitForSelector('#sfxvol');
    ok('T25 「声音」设置页有音效音量', /音效音量/.test(await p.textContent('#view')));
    await c.close(); }
  // T26 学习页「⋯」菜单：自动朗读默认开启、例句翻译开关、字号、主题、亮度；答题后一屏显示
  { const { c, p } = await ctx({ items: base([], 2), settings: { autoSay: false, autoSayV: undefined } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('#qbox button[data-g]');
    const ls = await p.evaluate(() => JSON.parse(localStorage.getItem('wg_settings')));
    ok('T26 旧设置里关着的自动朗读：升级后默认开启', ls.autoSay === true && ls.autoSayV === 1, JSON.stringify({ a: ls.autoSay, v: ls.autoSayV }));
    ok('T26 学习页右上角显示「⋯」', await p.isVisible('#opts-btn'));
    await p.click('#qbox button[data-g="3"]'); await p.waitForSelector('#next');
    const fit = await p.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); return { sent: r('.sent-card').top >= 0, next: r('#next').bottom <= innerHeight, word: r('.word-card').top < innerHeight, qbox: document.querySelector('#qbox').hidden }; });
    ok('T26 答题后不用滚动：例句、单词卡、「下一个」都在一屏内，题目收起', fit.sent && fit.next && fit.word && fit.qbox, JSON.stringify(fit));
    ok('T26 例句译文显示在例句下方', await p.isVisible('.sent-card .zh'));
    const acts = await p.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); return { inSent: !!document.querySelector('.sent-card #too-easy') && !!document.querySelector('.sent-card #to-vb'), gap: r('#next').top - r('#to-vb').bottom, diff: getComputedStyle(document.querySelector('#too-easy')).color !== getComputedStyle(document.querySelector('#to-vb')).color }; });
    ok('T26 「标记为已掌握」「加入单词本」在例句卡片里，远离「下一个」，两者颜色不同', acts.inSent && acts.gap > 150 && acts.diff, JSON.stringify(acts));
    await p.screenshot({ path: '/tmp/wordgo-u-learn-reveal.png' });
    await p.click('#opts-btn'); await p.waitForSelector('.opts-sheet');
    await p.screenshot({ path: '/tmp/wordgo-u-opts.png' });
    await p.uncheck('#o-zh');
    ok('T26 关闭例句翻译后译文隐藏', !(await p.isVisible('.sent-card .zh')));
    const fs0 = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.sent-en')).fontSize));
    await p.click('#o-fs button[data-v="1.4"]');
    const fs1 = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.sent-en')).fontSize));
    ok('T26 字号「特大」生效', fs1 > fs0 * 1.3, `${fs0}→${fs1}`);
    await p.click('#o-th button[data-v="dark"]');
    const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    ok('T26 主题切换为深色', bg === 'rgb(0, 0, 0)', bg);
    await p.fill('#o-br', '60'); await p.dispatchEvent('#o-br', 'input');
    ok('T26 亮度 60% 时页面变暗', Math.abs(+(await p.evaluate(() => getComputedStyle(document.getElementById('dim')).opacity)) - 0.4) < 0.01);
    await p.click('#o-close'); await p.reload(); await p.waitForSelector('#qbox button[data-g]');
    const kept = await p.evaluate(() => ({ th: document.documentElement.dataset.theme, zh: document.documentElement.classList.contains('no-zh') }));
    ok('T26 重新打开后设置保留', kept.th === 'dark' && kept.zh, JSON.stringify(kept));
    await p.goto(BASE + '#/'); await p.waitForSelector('#go-learn');
    ok('T26 「⋯」只在学习页显示', !(await p.isVisible('#opts-btn')));
    await c.close(); }
  // T27 单词信息分为释义、词源、词根、记忆方法，各自可开关；词源等由 AI 生成并缓存
  { const { c, p, st } = await ctx({ items: base([], 2), settings: { showEty: true, showRoot: true, showMem: true } });
    await p.goto(BASE + '#/learn'); await answer(p, 3);
    await p.waitForSelector('.ws-mem', { timeout: 15000 });
    const t = await p.textContent('.word-card');
    ok('T27 显示释义、词源、词根、记忆方法四部分', /释义/.test(t) && /的词源/.test(t) && /的词根/.test(t) && /的记忆方法/.test(t), t.replace(/\s+/g, ' ').slice(0, 160));
    const saved = (await idbAll(p)).filter(x => x.kind === 'wgn');
    ok('T27 解析结果缓存为 wgn 记录', saved.length >= 1 && !!saved[0].data.ety, JSON.stringify(saved[0]?.data).slice(0, 100));
    await p.click('#opts-btn'); await p.uncheck('.opts-sheet input[data-show="Root"]'); await p.uncheck('.opts-sheet input[data-show="Mean"]');
    const vis = { root: await p.isVisible('.ws-root'), mean: await p.isVisible('.ws-mean'), ety: await p.isVisible('.ws-ety') };
    ok('T27 关闭词根、释义后只隐藏这两部分', !vis.root && !vis.mean && vis.ety, JSON.stringify(vis));
    for (const k of ['Root', 'Mean']) await p.check(`.opts-sheet input[data-show="${k}"]`);
    const parts = { ph: await p.isVisible('.ws-ph'), pos: await p.isVisible('.word-card .pos'), ex: await p.isVisible('.ws-ex .s') };
    ok('T27 同一张卡片里有音标、词性、例句', parts.ph && parts.pos && parts.ex && (await p.$$('.word-card .ws-ex .s')).length >= 3, JSON.stringify(parts));
    await p.uncheck('.opts-sheet input[data-show="Ex"]'); await p.uncheck('.opts-sheet input[data-show="Pos"]');
    ok('T27 关闭例句、词性后隐藏', !(await p.isVisible('.ws-ex')) && !(await p.isVisible('.word-card .pos')));
    await p.check('.opts-sheet input[data-show="Ex"]'); await p.check('.opts-sheet input[data-show="Pos"]');
    await p.click('#o-close');
    await p.screenshot({ path: '/tmp/wordgo-u-notes.png' });
    const n1 = st.noteCalls; await p.reload(); await p.waitForSelector('#qbox button[data-g]'); await p.waitForTimeout(800);
    ok('T27 已缓存的词不再重复请求解析', st.noteCalls === n1, `${n1}→${st.noteCalls}`);
    await c.close(); }
  { const { c, p, st } = await ctx({ items: base([], 1) });
    await p.goto(BASE + '#/learn'); await answer(p, 3); await p.waitForTimeout(800);
    ok('T27 词源、词根、记忆方法都关闭时不请求解析', st.noteCalls === 0 && !(await p.$('.ws-ety')));
    await c.close(); }
  // T28 学习计划：首页「编辑」、每轮新词数、固定 / 自适应（低 20%、中 30%、高 50%，模糊算半个）、每日新词上限
  const planItems = cf => [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', qtypes: { choice: false, rate: true }, maxExtra: 0, ...cf })];
  const answerAll = async (p, g, n) => { for (let i = 0; i < n; i++) { await answer(p, g); await p.click('#next'); } };
  { const { c, p } = await ctx({ items: base([], 3) });
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    ok('T28 首页当前单词本右侧有「编辑」，不再单独显示「更换」', !!(await p.$('#edit-plan')) && !(await p.$('.book-name .small-link')));
    await p.click('#edit-plan'); await p.waitForSelector('#pl-round');
    await p.click('#pl-round button[data-v="30"]');
    await p.click('#pl-mode button[data-v="adaptive"]'); await p.click('#pl-level button[data-v="high"]');
    await p.fill('#pl-max', '80'); await p.dispatchEvent('#pl-max', 'change');
    await p.selectOption('#pl-book', 'tag:gre');
    let cf = (await idbAll(p)).find(x => x.id === 'wgconf').data;
    ok('T28 编辑页保存每轮 30、自适应高、每日上限 80、单词本', cf.round === 30 && cf.mode === 'high' && cf.dailyMax === 80 && cf.book === 'tag:gre', JSON.stringify(cf));
    await p.click('#pl-round button[data-v="custom"]'); await p.fill('#pl-round-n', '25'); await p.dispatchEvent('#pl-round-n', 'change');
    await p.click('#pl-mode button[data-v="fixed"]');
    cf = (await idbAll(p)).find(x => x.id === 'wgconf').data;
    ok('T28 自定义每轮 25、改回固定数量（强度选项隐藏）', cf.round === 25 && cf.mode === 'fixed' && !(await p.isVisible('#pl-level')), JSON.stringify(cf));
    await p.screenshot({ path: '/tmp/wordgo-u-plan.png' });
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 5, mode: 'low' }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 2, 5); await p.waitForSelector('#home');
    const t = await p.textContent('#view');
    ok('T28 自适应低：一轮全部「模糊」（50%，算 2.5 个）→ 停止并提示已达学习上限', /今日新词已达学习上限/.test(t) && !!(await p.$('#more')), t.replace(/\s+/g, ' ').slice(0, 80));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 4, mode: 'high' }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 3, 4); await p.waitForSelector('#qbox button[data-g]');
    const s = await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('wg_sess_')) return JSON.parse(localStorage.getItem(k)); });
    ok('T28 自适应高：一轮全部认识 → 自动进入下一轮（新的 4 个新词）', s && s.newWords.length === 4 && Object.keys(s.res).length === 0, JSON.stringify(s?.newWords));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 5, mode: 'mid' }) });
    await p.goto(BASE + '#/learn');
    await answer(p, 2); await p.click('#next'); await answer(p, 3); await p.click('#next'); await answerAll(p, 3, 3);
    await p.waitForSelector('#qbox button[data-g]');
    ok('T28 自适应中：只有 1 个模糊（不足 2 个不认识）→ 不停止', !(await p.$('#home')));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 3, mode: 'high', dailyMax: 3 }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 3, 3); await p.waitForSelector('#home');
    const t = await p.textContent('#view');
    ok('T28 达到每日新词上限：停止且不再提供「继续学习」', /今日新词已达每日上限/.test(t) && !(await p.$('#more')), t.replace(/\s+/g, ' ').slice(0, 60));
    await p.goto(BASE); await p.waitForSelector('#go-learn');
    ok('T28 首页按钮显示已达每日上限并禁用', await p.isDisabled('#go-learn') && /已达每日上限/.test(await p.textContent('#go-learn')));
    await c.close(); }
  { const { c, p } = await ctx({ items: planItems({ round: 3, mode: 'fixed' }) });
    await p.goto(BASE + '#/learn'); await answerAll(p, 1, 9).catch(() => {}); await p.waitForSelector('#home', { timeout: 20000 });
    ok('T28 固定数量：全部不认识也只出一轮，不自动停止提示', /本轮学习完成/.test(await p.textContent('#view')));
    await c.close(); }
  // T29 例句轮换：先出出现次数最少的句子；出现满 3 次退役，合格句不足时后台补新句，不等待
  const rotItems = (sents, u) => [item('wgt', 'wgt_en', wgt(30000)), item('wgconf', 'wgconf', { book: 'tag:zk', daily: 0, round: 0, qtypes: { choice: false, rate: true }, maxExtra: 0 }),
    item('wgw', 'wgw_en_apple', { n: 1, iv: 1, ef: 2.5, lap: 0, first: 1, due: 1 }), item('wgs', 'wgs_en_apple', { s: sents.map(en => ({ en, zh: 'x', v: 2 })), u, at: 1 })];
  const S3 = ['I ate an apple today.', 'This apple is red.', 'She gave me an apple.'];
  { const { c, p } = await ctx({ items: rotItems(S3, { [S3[0]]: 2, [S3[1]]: 0, [S3[2]]: 1 }), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.sent-card .sent-en');
    ok('T29 先出出现次数最少的例句', (await p.textContent('.sent-card .sent-en')).includes('This apple is red'), await p.textContent('.sent-card .sent-en'));
    await answer(p, 3); await p.waitForTimeout(300);
    const d = (await idbAll(p)).find(x => x.id === 'wgs_en_apple').data;
    ok('T29 答题后该句出现次数加 1', d.u[S3[1]] === 1, JSON.stringify(d.u));
    await c.close(); }
  { const S4 = [...S3, 'We bought an apple there.'];
    const { c, p } = await ctx({ items: rotItems(S4, { [S4[0]]: 2, [S4[1]]: 2, [S4[2]]: 2, [S4[3]]: 2 }), settings: { keyMode: 'off' } });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.sent-card .sent-en'); await answer(p, 3); await p.waitForTimeout(300);
    const d = (await idbAll(p)).find(x => x.id === 'wgs_en_apple').data;
    ok('T29 出现满 3 次的句子退役（移入 hidden，不再出现）', d.s.length === 3 && !d.s.some(x => x.en === S4[0]) && d.hidden.includes(S4[0]), JSON.stringify({ s: d.s.map(x => x.en), h: d.hidden }));
    await c.close(); }
  { const { c, p, st } = await ctx({ items: rotItems(S3, { [S3[0]]: 2, [S3[1]]: 2, [S3[2]]: 2 }) });
    await p.goto(BASE + '#/learn'); await p.waitForSelector('.sent-card .sent-en');
    ok('T29 有合格句时直接显示，不等待生成', !(await p.$('#skip-wait')) && st.calls === 0, `calls=${st.calls}`);
    await answer(p, 3);
    await p.waitForFunction(() => new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').get('wgs_en_apple'); q.onsuccess = () => res((q.result?.data.s || []).length >= 3 && (q.result.data.s || []).some(x => /again|here|there|soon|too|now|today|often|then/.test(x.en) && /apple/.test(x.en) && !/^(I ate|This apple|She gave)/.test(x.en))); }; }), null, { timeout: 15000 }).catch(() => {});
    const d = (await idbAll(p)).find(x => x.id === 'wgs_en_apple').data;
    ok('T29 合格句不足 3 句时后台补新句（仍不超过 4 句，退役句不再生成）', st.calls >= 1 && d.s.length >= 3 && d.s.length <= 4 && !d.s.some(x => x.en === S3[0]), JSON.stringify({ calls: st.calls, s: d.s.map(x => x.en) }));
    const prompt = st.bodies[0]?.messages[1].content || '';
    ok('T29 补句请求要求避开已用句并换用法', prompt.includes(S3[0]) && /different meaning, usage or collocation/.test(prompt));
    await c.close(); }
  // T30 四选一：四个选项同一来源、同一格式（都带标准词性）；全 App 不再出现 a. / ad. 这类缩写
  { const { c, p } = await ctx({ items: [item('wgt', 'wgt_en', wgt(3000)), item('wgconf', 'wgconf', { book: 'tag:cet4', round: 6, qtypes: { choice: true, rate: false }, maxExtra: 0 })] });
    await p.goto(BASE + '#/learn');
    let bad = [], seen = 0, rightOk = true;
    for (let i = 0; i < 6; i++) {
      await p.waitForSelector('#qbox .opt, #qbox button[data-g]', { timeout: 20000 });
      const opts = await p.$$eval('#qbox .opt span:last-child', a => a.map(x => x.textContent));
      if (opts.length === 4) {
        seen++;
        const tags = opts.map(o => (o.match(/^([a-z]+)\.\s/) || [])[1] || '');
        if (!tags.every(Boolean) && tags.some(Boolean)) bad.push('混用：' + JSON.stringify(opts));
        if (opts.some(o => /^(a|ad|interj)\.\s/.test(o))) bad.push('旧缩写：' + JSON.stringify(opts));
        await p.click('#qbox [data-x="dunno"]'); await p.waitForSelector('#next');
        const right = await p.$$eval('#qbox .opt.right span:last-child', a => a.map(x => x.textContent));
        const mean = await p.textContent('.ws-mean .mean');
        if (right.length !== 1 || !mean.replace(/\s+/g, '').includes(right[0].replace(/\s+/g, ''))) rightOk = false;
      } else { await p.click('#qbox button[data-g="3"]'); await p.waitForSelector('#next'); }
      await p.click('#next');
    }
    ok('T30 四选一出现过，且每题四个选项格式一致、都带标准词性', seen >= 3 && bad.length === 0, `seen=${seen} ${bad.join(' | ').slice(0, 300)}`);
    ok('T30 正确项就是词典释义里的一行（和干扰项同一来源）', rightOk);
    await p.goto(BASE + '#/book/tag%3Acet4'); await p.waitForSelector('.wl .list-item');
    const list = await p.$$eval('.wl .list-item .muted', a => a.map(x => x.textContent));
    ok('T30 单词本列表不再出现 a. / ad. 缩写，有 adj. / adv.', !list.some(x => /^(a|ad)\.\s/.test(x)) && list.some(x => /^adj\.\s/.test(x)), list.slice(0, 5).join(' / '));
    await c.close(); }
  // T23 小屏布局：没有横向溢出
  { const { c, p } = await ctx({ items: base([], 1) });
    for (const h of ['', '#/books', '#/learn', '#/settings', '#/settings/study', '#/settings/ai', '#/settings/account']) { await p.goto(BASE + h); await p.waitForTimeout(1500); const ov = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); if (ov) { ok('T23 小屏无横向溢出 ' + h, false); } }
    ok('T23 小屏（400px）各页面无横向溢出', true);
    await c.close(); }

  const f = results.filter(r => !r.c);
  console.log(`\n共 ${results.length} 项：PASS ${results.length - f.length} / FAIL ${f.length}`);
  await browser.close();
  process.exit(f.length || !results.length ? 1 : 0); // 有失败时退出码非零（第四轮自审）
})().catch(async e => { console.log('SCRIPT ERROR', e.message); await browser?.close(); process.exit(1); });

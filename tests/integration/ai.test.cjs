// AI 密钥「只写不读」+ 云端代发 的联合测试（Playwright + 假 Supabase + 真实的 ai-proxy handler.js）。
// 运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/ai.test.cjs
// 假 Supabase 模拟 002 迁移的表和函数；服务商（OpenAI / Anthropic）由测试提供回答。真实 Supabase、真实 Vault、真实 AI 服务不在范围内。
const L = require('./lib.cjs');
const { record, newCtx, open, idb, login, sleep, it, rdAsk } = L;
const A = { email: 'a@test', pw: 'pw-aaaa' }, B = { email: 'b@test', pw: 'pw-bbbb' };
const AID = '11111111-1111-4111-8111-111111111111';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const tests = []; const T = (id, name, fn) => tests.push({ id, name, fn });
const KEY = 'sk-live-SECRET-key-for-test-7788';
// 掩码（待推送清单第 12 项、审核 R26-2）：圆点 + 末四位；一行放得下时圆点数 = 密钥长度 - 4，放不下时是能放下的最多个数。
// 一行能放几个圆点取决于字体（本机和 CI 的字体不同），所以不和固定字符串比较，而是在页面里按实际排版核对。
// 正确时返回 MASK，否则返回实际的占位文字（便于在失败信息里看到）。不是掩码的占位文字（如「sk-…」）原样返回。
const MASK = 'MASK:7788';
const readMask = (p, sel = '#ai-key') => p.evaluate(({ sel, full }) => {
  const i = document.querySelector(sel); if (!i) return null;
  const m = /^(•+)(.{4})$/.exec(i.placeholder); if (!m) return i.placeholder;
  const cs = getComputedStyle(i), room = i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const width = t => { const sp = document.createElement('span'); sp.textContent = t; sp.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily};letter-spacing:${cs.letterSpacing}`; document.body.appendChild(sp); const w = sp.getBoundingClientRect().width; sp.remove(); return w; };
  const n = m[1].length, fits = width(i.placeholder) <= room + 0.5, most = n === full || (n < full && width('•'.repeat(n + 2) + m[2]) > room);
  return fits && most && n >= 4 ? 'MASK:' + m[2] : `${i.placeholder}（${n} 个圆点，文字 ${Math.round(width(i.placeholder))}px / 可用 ${Math.round(room)}px）`;
}, { sel, full: KEY.length - 4 });
// 书读 1.07 起 AI 服务在「账号与同步」页里（#30），「测试连接」在「翻译」页
const AI_APPS = { root: '#/settings', reader: '#/settings/account', wordgo: '#/settings/ai' };
const NB = 'bbbbbbbbbbbb';
const book = () => [
  it('rb_' + NB, 'rb', { title: '普通书', lang: 'ja', n: 1, localOnly: false, usage: {}, trMode: 'ondemand' }),
  it('rbt_' + NB, 'rbt', { s: [[0, '今日はいい天気ですね。', 1]], nx: 1, v: 0 }),
];
// 浏览器里能看到的一切：页面 HTML、输入框的值、localStorage、IndexedDB
async function visible(p) {
  return p.evaluate(async () => {
    const vals = [...document.querySelectorAll('input,textarea')].map(x => x.value).join('\n');
    const ls = Object.keys(localStorage).map(k => k + '=' + localStorage.getItem(k)).join('\n');
    const db = await new Promise(res => { const r = indexedDB.open('study-cards'); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').getAll(); q.onsuccess = () => res(JSON.stringify(q.result)); }; r.onerror = () => res(''); });
    return document.documentElement.outerHTML + '\n' + vals + '\n' + ls + '\n' + db;
  });
}
const openaiReply = content => r => r.fulfill({ json: { choices: [{ message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } });
const browserAI = st => st.log.filter(x => /^AI /.test(x.path)); // 浏览器直接发给服务商的请求（应为 0）

// AI01 未登录：三个 App 都不能用 AI，设置页提示登录；不发任何 AI 请求
T('AI01', '未登录：AI 设置页提示登录，没有密钥输入框，不发 AI 请求', async b => {
  const { ctx, st } = await newCtx(b); const out = {};
  for (const [app, h] of Object.entries(AI_APPS)) { const p = await open(ctx, app, h); await sleep(800); out[app] = { login: /未登录，无法设置 AI 服务/.test(await p.innerText('body')) || !!(await p.$('#acc #em')), keyInput: !!(await p.$('#ai-key')) }; await p.close(); }
  await ctx.close();
  const ok = Object.values(out).every(x => x.login && !x.keyInput) && !browserAI(st).length && !st.ai.proxyCalls;
  return { ok, info: out };
});

// AI02 在书读里填写密钥：只显示末四位；页面、输入框、本机存储里都没有明文；服务器收到密钥
T('AI02', '书读填写密钥：只显示末四位，本机任何地方都没有明文', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  await p.goto(L.BASE + 'reader/#/settings/account'); await sleep(1000);
  await p.fill('#ai-key', KEY); await p.click('#ai-box #ai-save'); await sleep(1200);
  const ph = await readMask(p); const val = await p.inputValue('#ai-key');
  await p.reload(); await sleep(1500);
  const ph2 = await readMask(p);
  const all = await visible(p);
  await ctx.close();
  const server = st.ai.keys[AID]?.openai?.key;
  const ok = server === KEY && ph === MASK && val === '' && ph2 === MASK && !all.includes(KEY) && !all.includes('SECRET-key');
  return { ok, info: { server: server === KEY, ph, val, ph2, leak: all.includes(KEY) } };
});

// AI03 同一账号：书读里填的密钥，刷题和单词go 也显示已设置（末四位），换设备（新浏览器）登录也一样
T('AI03', '一处填写，三个 App 和另一台设备登录后都显示已设置', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  await p.goto(L.BASE + 'reader/#/settings/account'); await sleep(1000); await p.fill('#ai-key', KEY); await p.click('#ai-box #ai-save'); await sleep(1200);
  const out = {};
  for (const app of ['root', 'wordgo']) { const q = await open(ctx, app, AI_APPS[app]); await sleep(1500); out[app] = await readMask(q).catch(() => null); await q.close(); }
  // 另一台设备：新的浏览器上下文、同一个假服务器状态
  const ctx2 = await b.newContext(); await L.fake.install(ctx2, st);
  const q2 = await ctx2.newPage(); await q2.goto(L.BASE + 'wordgo/'); await sleep(800); await login(q2, A.email, A.pw, 'wordgo');
  await q2.goto(L.BASE + 'wordgo/#/settings/ai'); await sleep(1500); out.device2 = await readMask(q2).catch(() => null);
  await ctx.close(); await ctx2.close();
  return { ok: Object.values(out).every(v => v === MASK), info: out };
});

// AI04 书读翻译经代理：浏览器不直接连服务商；浏览器发出的请求里没有密钥；服务商收到的是服务器端的密钥
T('AI04', '书读查词经代理：浏览器请求不含密钥，服务商收到服务器端密钥', async b => {
  const { ctx, st } = await newCtx(b);
  st.aiKey(A.email, 'openai', KEY);
  st.aiRoute = openaiReply({ reading: 'てんき', pos: '名词', base: '天気', def: '[中文]天气', note: '' });
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  const sent = []; p.on('request', r => sent.push(r.url() + ' ' + JSON.stringify(r.headers()) + ' ' + (r.postData() || '')));
  await p.goto(L.BASE + 'reader/#/settings/translate'); await sleep(1000); await p.click('#ai-test'); await sleep(2500);
  const toast = await p.innerText('#toast').catch(() => '');
  await ctx.close();
  const up = st.ai.upstream[0];
  const ok = /连接成功/.test(toast) && up?.url === 'https://api.openai.com/v1/chat/completions' && up.headers.authorization === 'Bearer ' + KEY
    && !browserAI(st).length && !sent.some(s => s.includes(KEY)) && sent.some(s => s.includes('/functions/v1/ai-proxy/p/openai/chat/completions'));
  return { ok, info: { toast, upstream: up?.url, browserDirect: browserAI(st).length, leak: sent.some(s => s.includes(KEY)) } };
});

// AI05 旧版本机明文密钥：登录后询问上传，同意 → 上传、本机明文删除、其他设置保留
T('AI05', '旧版明文密钥：登录后同意上传 → 服务器有、本机明文删除、其他设置保留', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root');
  await p.evaluate(k => {
    localStorage.setItem('sc_settings', JSON.stringify({ provider: 'deepseek', keys: { deepseek: k + '-ds', claude: k + '-cl' }, models: { deepseek: 'deepseek-v4-pro' }, soundVolume: 55, effort: 'high' }));
    localStorage.setItem('sd_settings', JSON.stringify({ keys: { openai: k + '-oa' }, keySrc: { openai: 'own' }, target: 'en', trMode: 'manual' }));
    localStorage.setItem('wg_settings', JSON.stringify({ keys: { qwen: k + '-qw' }, prefetch: 5, keyMode: 'inherit' }));
  }, KEY);
  ctx.onDialog = d => d.accept();
  await login(p, A.email, A.pw); await sleep(500);
  const modal = await p.$('.modal'); if (modal) { await p.click('.modal [data-a="1"]'); }
  await sleep(2000);
  const keys = st.ai.keys[AID] || {}; const prefs = st.ai.prefs[AID];
  const ls = await p.evaluate(() => ['sc_settings', 'sd_settings', 'wg_settings'].map(k => JSON.parse(localStorage.getItem(k))));
  const all = await visible(p);
  await ctx.close();
  const ok = !!modal && keys.deepseek?.key === KEY + '-ds' && keys.claude?.key === KEY + '-cl' && keys.openai?.key === KEY + '-oa' && keys.qwen?.key === KEY + '-qw'
    && prefs?.provider === 'deepseek' && prefs?.models?.deepseek === 'deepseek-v4-pro'
    && !all.includes(KEY) && ls[0].soundVolume === 55 && ls[0].effort === 'high' && ls[1].target === 'en' && ls[1].trMode === 'manual' && ls[2].prefetch === 5;
  return { ok, info: { asked: !!modal, uploaded: Object.keys(keys), prefs, localLeft: all.includes(KEY), kept: [ls[0].soundVolume, ls[1].target, ls[2].prefetch] } };
});

// AI06 不同意上传：本机保留，不上传；设置页有「上传到账号」入口，点了才上传
T('AI06', '旧版明文密钥：暂不上传 → 不上传、本机保留；设置页可再上传', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'reader');
  await p.evaluate(k => localStorage.setItem('sd_settings', JSON.stringify({ keys: { openai: k }, target: 'zh' })), KEY);
  const asked = []; // 书读的「是否上传」是 App 自己的底部弹层（2026-12-17 设计走查 2）
  await login(p, A.email, A.pw, 'reader'); await rdAsk(p, 'dismiss', asked, null, 6000); await sleep(1500);
  const before = Object.keys(st.ai.keys[AID] || {}).length;
  const kept = (await p.evaluate(() => localStorage.getItem('sd_settings'))).includes('SECRET');
  await p.goto(L.BASE + 'reader/#/settings/account'); await sleep(1200);
  const btn = !!(await p.$('#ai-up'));
  if (btn) { await p.click('#ai-up'); await sleep(1500); }
  const after = st.ai.keys[AID]?.openai?.key;
  const left = (await p.evaluate(() => localStorage.getItem('sd_settings'))).includes('SECRET');
  await ctx.close();
  const ok = asked.some(m => /上传到账号/.test(m)) && before === 0 && kept && btn && after === KEY && !left;
  return { ok, info: { asked, before, kept, btn, uploaded: after === KEY, left } };
});

// AI07 退出登录 / 换账号：本机缓存清除，B 看不到 A 的密钥，AI 不可用直到登录
T('AI07', '退出登录后 AI 不可用、缓存清除；账号 B 看不到 A 的密钥', async b => {
  const { ctx, st } = await newCtx(b);
  st.aiKey(A.email, 'openai', KEY);
  const p = await open(ctx, 'wordgo'); await login(p, A.email, A.pw, 'wordgo');
  await p.goto(L.BASE + 'wordgo/#/settings/ai'); await sleep(1200);
  const a = await readMask(p).catch(() => null);
  await p.evaluate(() => window.__stores.wordgo.logout()); await sleep(1500);
  const cache = await p.evaluate(() => localStorage.getItem('ai_cache'));
  await p.goto(L.BASE + 'wordgo/#/settings/ai'); await sleep(1000);
  const outText = (/请先登录/.test(await p.innerText('body')) || !!(await p.$('#acc #em'))) && !(await p.$('#ai-key')); // 单词go 的 AI 服务在账号页里（#30），未登录只显示登录方式
  await login(p, B.email, B.pw, 'wordgo'); await p.goto(L.BASE + 'wordgo/#/settings/ai'); await sleep(1500);
  const bPh = await readMask(p).catch(() => null);
  await ctx.close();
  const ok = a === MASK && cache === null && outText && bPh !== MASK && /sk-/.test(bPh || '');
  return { ok, info: { a, cache, outText, bPh } };
});

// AI08 每日上限：设成 1，第 2 次请求被代理拒绝并提示
T('AI08', '每日请求上限：第 2 次被拒绝，提示上限', async b => {
  const { ctx, st } = await newCtx(b);
  st.aiKey(A.email, 'openai', KEY); st.aiRoute = openaiReply({ reading: 'x', pos: 'n', base: 'x', def: 'd', note: '' });
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  await p.goto(L.BASE + 'reader/#/settings/account'); await sleep(1000);
  await p.fill('#ai-lim', '1'); await p.click('#ai-box #ai-save'); await sleep(1000);
  await p.goto(L.BASE + 'reader/#/settings/translate'); await sleep(800);
  await p.click('#ai-test'); await sleep(1500); const t1 = await p.innerText('#toast').catch(() => '');
  await p.click('#ai-test'); await sleep(1500); const t2 = await p.innerText('#toast').catch(() => '');
  await ctx.close();
  const ok = st.ai.prefs[AID]?.daily_requests === 1 && /连接成功/.test(t1) && /每日请求上限（1 次）/.test(t2) && st.ai.upstream.length === 1;
  return { ok, info: { t1, t2, upstream: st.ai.upstream.length } };
});

// AI09 刷题用 Claude 官方 SDK 经代理流式解析
T('AI09', '刷题：Claude 解析经代理流式返回，密钥不经浏览器', async b => {
  const { ctx, st } = await newCtx(b);
  st.put(AID, { id: 'bank-x', kind: 'deck', data: { name: '测试题库' }, updated_at: 1 });
  st.put(AID, { id: 'proj-x', kind: 'deck', data: { name: '测试项目', project: true, sources: ['bank-x'] }, updated_at: 1 });
  st.put(AID, { id: 'cx0', kind: 'card', data: { type: 'choice', q: '题目0', options: ['对', '错A', '错B', '错C'], answer: 0, deckId: 'bank-x', order: 0 }, updated_at: 1 });
  st.aiKey(A.email, 'claude', 'sk-ant-' + KEY); st.ai.prefs[AID] = { provider: 'claude', models: {}, daily_requests: 50, daily_tokens: 0 };
  const ev = (e, d) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
  st.aiRoute = r => r.fulfill({ contentType: 'text/event-stream', body:
    ev('message_start', { type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 30, output_tokens: 1 } } }) +
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '这是代理返回的解析' } }) +
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }) +
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } }) +
    ev('message_stop', { type: 'message_stop' }) });
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw);
  const sent = []; p.on('request', r => sent.push(r.url() + ' ' + JSON.stringify(r.headers())));
  await p.goto(L.BASE + '#/project/proj-x'); await sleep(800); await p.click('#go'); await sleep(800);
  await p.click('.opt:not([data-i="0"])'); await sleep(600); await p.click('#ai-btn'); await sleep(3000);
  const text = await p.innerText('#ai').catch(() => '');
  await ctx.close();
  const up = st.ai.upstream[0];
  const ok = /这是代理返回的解析/.test(text) && /api\.anthropic\.com\/v1\/messages/.test(up?.url || '') && up.headers['x-api-key'] === 'sk-ant-' + KEY
    && !sent.some(s => s.includes(KEY)) && !browserAI(st).length && st.ai.usage[AID]?.tokens === 42;
  return { ok, info: { text: text.slice(0, 60), upstream: up?.url, tokens: st.ai.usage[AID]?.tokens, leak: sent.some(s => s.includes(KEY)) } };
});

// AI10 单词go 例句经代理；服务器还没执行迁移时提示「AI 服务暂不可用」而不是「未设置密钥」
T('AI10', '服务器还没执行迁移：提示「AI 服务暂不可用」，不误报未设置密钥', async b => {
  const { ctx, st } = await newCtx(b);
  st.ai.missing = true;
  const p = await open(ctx, 'wordgo');
  await p.evaluate(k => localStorage.setItem('wg_settings', JSON.stringify({ keys: { openai: k } })), KEY);
  await login(p, A.email, A.pw, 'wordgo'); await sleep(1000);
  const asked = !!(await p.$('.confirm-text')) || (ctx.dialogs || []).length > 0;
  await p.goto(L.BASE + 'wordgo/#/settings/ai'); await sleep(1200);
  const missing = await p.innerText('body');
  const kept = (await p.evaluate(() => localStorage.getItem('wg_settings'))).includes(KEY);
  await ctx.close();
  const ok = /AI 服务暂不可用/.test(missing) && !(missing.includes('未设置 API 密钥')) && !asked && kept;
  return { ok, info: { text: missing.slice(0, 120), asked, keptLocal: kept } };
});

// AI11 账号页的 AI 服务区：从服务器读状态较慢时，用户已经在填密钥，读完后不能把输入清掉
T('AI11', '刷题账号页：服务器响应慢时正在输入的密钥不被重画清掉；保存后正常显示掩码', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw, 'root');
  await p.goto(L.BASE + '#/'); await sleep(5300); // 超过 5 秒：再进设置页时会重新向服务器读取状态
  let delayed = 0;
  await ctx.route('**/rest/v1/rpc/ai_key_status', async r => { delayed++; await sleep(1500); await r.fallback(); });
  await p.goto(L.BASE + '#/settings'); await p.waitForSelector('#acc #ai-key');
  await p.fill('#acc #ai-key', KEY); await sleep(2600); // 输入完成后，延迟的读取才返回
  const kept = await p.inputValue('#acc #ai-key').catch(() => null);
  await p.click('#acc #ai-save'); await sleep(1200);
  const ph = await readMask(p, '#acc #ai-key'); const val = await p.inputValue('#acc #ai-key');
  await ctx.close();
  const ok = delayed >= 1 && kept === KEY && st.ai.keys[AID]?.openai?.key === KEY && ph === MASK && val === '';
  return { ok, info: { delayed, kept: kept === KEY, saved: st.ai.keys[AID]?.openai?.key === KEY, ph } };
});

// AI12 清单第 1 项（刷题）：AI 设置在账号区里，「AI 解析」卡片只留刷题自己的选项
T('AI12', '刷题：服务商、密钥、模型、上限在账号区的「AI 服务」一节；「AI 解析」卡片里没有这些', async b => {
  const { ctx } = await newCtx(b);
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw, 'root');
  await p.goto(L.BASE + '#/settings'); await p.waitForSelector('#acc #ai-key'); await sleep(600);
  const info = await p.evaluate(() => {
    const acc = document.querySelector('#acc'), card = document.querySelector('#ai-card');
    const has = (root, ids) => ids.map(i => !!root?.querySelector(i));
    return { inAcc: has(acc, ['#ai-prov', '#ai-key', '#ai-model', '#ai-lim', '#ai-hour', '#ai-tok', '#ai-save']), inCard: has(card, ['#ai-prov', '#ai-key', '#ai-model', '#ai-lim', '#ai-save']), title: acc?.querySelector('.acc-ai .acc-title')?.textContent, boxes: document.querySelectorAll('#ai-key').length,
      lims: ['#ai-lim', '#ai-hour', '#ai-tok'].map(i => document.querySelector(i)?.value), tokPh: document.querySelector('#ai-tok')?.placeholder };
  });
  await ctx.close();
  const ok = info.inAcc.every(Boolean) && !info.inCard.some(Boolean) && info.title === 'AI 服务' && info.boxes === 1 && info.lims.join() === '2000,400,' && info.tokPh === '—';
  return { ok, info };
});

// ---------- 审核第 1 轮（R26-2～R26-7） ----------
const LONGKEY = 'sk-proj-' + 'A'.repeat(46) + '7788'; // 58 个字符
// 占位文字实际排出来有多宽、输入框里能放多宽（用页面排版量，不用和实现相同的算法）
const maskFit = p => p.evaluate(() => {
  const i = document.querySelector('#ai-key'); const cs = getComputedStyle(i);
  const sp = document.createElement('span'); sp.textContent = i.placeholder;
  sp.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily};letter-spacing:${cs.letterSpacing}`;
  document.body.appendChild(sp); const text = sp.getBoundingClientRect().width; sp.remove();
  return { ph: i.placeholder, dots: (i.placeholder.match(/•/g) || []).length, text: Math.round(text), room: Math.round(i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) };
});
T('AI13', 'R26-2 密钥 58 个字符：390 和 320 宽下掩码都放得下，末四位看得见；短密钥仍按实际长度显示', async b => {
  const { ctx, st } = await newCtx(b); const out = {};
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw, 'root');
  await p.goto(L.BASE + '#/settings'); await p.waitForSelector('#acc #ai-key');
  await p.fill('#acc #ai-key', LONGKEY); await p.click('#acc #ai-save'); await sleep(1200);
  for (const w of [390, 320]) { await p.setViewportSize({ width: w, height: 800 }); await p.reload(); await p.waitForSelector('#acc #ai-key'); await sleep(900); out['root' + w] = await maskFit(p); }
  const r = await open(ctx, 'reader', '#/settings/account'); await r.setViewportSize({ width: 320, height: 800 }); await r.reload(); await r.waitForSelector('#ai-key'); await sleep(900); out.reader320 = await maskFit(r);
  await ctx.close();
  const ok = st.ai.keys[AID]?.openai?.key === LONGKEY && Object.values(out).every(x => x.ph.endsWith('7788') && x.dots >= 4 && x.dots <= 54 && x.text <= x.room);
  return { ok, info: Object.fromEntries(Object.entries(out).map(([k, x]) => [k, `${x.dots} 个圆点，文字 ${x.text}px / 可用 ${x.room}px`])) };
});

// #68 起三栏名称加了「上限」，最长的一个约 96px（字号 12px）。账号区够宽（约 375 宽及以上的手机）时三栏并排，
// 不够宽时三栏各占一行，不缩小字号、不折行、不互相压住。
const LIM_NAMES = ['每日请求数上限', '每小时请求数上限', '每日 token 数上限'];
T('AI14', 'R26-3、#68 三栏上限在 320/360/375/390 宽：名称是新名称、一行放得下、互不压住；并排时输入框对齐，放不下时各占一行（这时名称字号、输入框内边距和同页其他栏目一样，R80-2）；「2000」显示完整、「用量」不折行；不刷新改变宽度也跟着变', async b => {
  const { ctx } = await newCtx(b); const out = {};
  const measure = p => p.evaluate(() => {
    const box = document.querySelector('.ai-lims').getBoundingClientRect();
    const Ls = [...document.querySelectorAll('.ai-lims label')], Is = [...document.querySelectorAll('.ai-lims input')];
    const text = Ls.map(l => { const r = document.createRange(); r.selectNodeContents(l); return r.getBoundingClientRect(); });
    const ir = Is.map(i => i.getBoundingClientRect()), ws = ir.map(r => r.width);
    const row = new Set(ir.map(r => Math.round(r.top))).size === 1;
    const stack = new Set(ir.map(r => Math.round(r.left))).size === 1 && ir.every((r, i) => !i || r.top >= ir[i - 1].bottom) && ir.every(r => Math.abs(r.width - box.width) <= 1);
    const lim = document.querySelector('#ai-lim'), kv = document.querySelector('#ai-used').previousElementSibling;
    // 和同页的普通栏目比：名称比「模型」，输入框比「API 密钥」
    const css = (e, ks) => { const c = getComputedStyle(e); return ks.map(k => c[k]).join(' '); };
    const LK = ['fontSize', 'letterSpacing', 'fontWeight'], IK = ['paddingLeft', 'paddingRight', 'fontSize'];
    const refL = css(document.querySelector('label[for="ai-model"]'), LK), refI = css(document.querySelector('#ai-key'), IK);
    return { names: Ls.map(l => l.textContent), mode: row ? 'row' : stack ? 'stack' : 'other',
      plain: Ls.every(l => css(l, LK) === refL) && Is.every(i => css(i, IK) === refI), labelCss: css(Ls[0], LK), refL, inputCss: css(Is[0], IK), refI,
      labelH: Ls.map(l => Math.round(l.getBoundingClientRect().height)), labelFit: Ls.map(l => l.scrollWidth <= l.clientWidth + 1),
      textInBox: text.every(r => r.left >= box.left - 1 && r.right <= box.right + 1),
      textApart: text.every((r, i) => text.every((q, j) => i >= j || r.right <= q.left || q.right <= r.left || r.bottom <= q.top || q.bottom <= r.top)),
      sameW: Math.max(...ws) - Math.min(...ws) <= 1,
      limClipped: lim.scrollWidth > lim.clientWidth + 1, used: Math.round(kv.getBoundingClientRect().height), usedFont: parseFloat(getComputedStyle(kv).fontSize), wide: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  const WANT = { 320: ['stack'], 360: ['row', 'stack'], 375: ['row'], 390: ['row'] };
  let first = true;
  for (const [app, h, sel] of [['root', '#/settings', '#acc #ai-lim'], ['reader', '#/settings/account', '#acc #ai-lim'], ['wordgo', '#/settings/ai', '#ai-lim'], ['learn', '#/settings/ai', '#ai-lim']]) {
    const p = await open(ctx, app); if (first) { await login(p, A.email, A.pw, app); first = false; } // 同一浏览器里登录一次，四个 App 共用
    for (const w of Object.keys(WANT).map(Number)) {
      await p.setViewportSize({ width: w, height: 800 }); await p.goto(L.BASE + L.APPS[app] + h); await p.reload(); await p.waitForSelector(sel); await sleep(900);
      out[app + w] = { w, ...(await measure(p)) };
    }
    // 不刷新，直接改变宽度（转屏、分屏）：390 → 320 → 390
    for (const [w, tag] of [[320, 'to320'], [390, 'to390']]) { await p.setViewportSize({ width: w, height: 800 }); await sleep(400); out[app + tag] = { w, ...(await measure(p)) }; }
    // 样式表的写法：一条容器声明、一段「容器够宽时」、一段「浏览器不支持容器查询时」，后两段各两条规则
    const sheet = await p.evaluate(() => { const st = document.querySelector('.ai-lims').previousElementSibling; return st && st.tagName === 'STYLE' ? [...st.sheet.cssRules].map(r => r.constructor.name + (r instanceof CSSStyleRule ? '' : ':' + r.cssRules.length)) : null; });
    out[app + 'sheet'] = { w: 0, sheet };
    // 模拟不支持容器查询的旧浏览器（本机的浏览器关不掉这个功能，只能模拟）：容器那段不生效，「不支持时」那段生效。结果应当和改动前一样：任何宽度都放得下、不互相压住
    await p.evaluate(() => { const st = document.querySelector('.ai-lims').previousElementSibling; st.textContent = st.textContent.replace('@supports not (container-type:inline-size)', '@supports not (no-such-property:1)').replace(/@container [^{]*\{/, '@media not all{'); });
    for (const [w, tag] of [[390, 'old390'], [320, 'old320']]) { await p.setViewportSize({ width: w, height: 800 }); await sleep(400); out[app + tag] = { w, old: true, ...(await measure(p)) }; }
    await p.close();
  }
  await ctx.close();
  // 各占一行时样式和普通栏目一样（plain）；并排时不要求（用小一号的名称才放得下）
  const SHEET = JSON.stringify(['CSSStyleRule', 'CSSContainerRule:2', 'CSSSupportsRule:2']);
  const good = x => x.sheet !== undefined ? JSON.stringify(x.sheet) === SHEET
    : JSON.stringify(x.names) === JSON.stringify(LIM_NAMES) && WANT[x.w].includes(x.mode) && (x.mode !== 'stack' || x.plain || x.old) && (!x.old || x.labelCss.startsWith('12px ')) && new Set(x.labelH).size === 1 && x.labelFit.every(Boolean) && x.textInBox && x.textApart && x.sameW && !x.limClipped && x.used < x.usedFont * 2 && !x.wide;
  const bad = Object.entries(out).filter(([, x]) => !good(x));
  return { ok: Object.keys(out).length === 36 && !bad.length, info: bad.length ? Object.fromEntries(bad.map(([k, x]) => [k, x.sheet !== undefined ? x.sheet : { mode: x.mode, plain: x.plain, labelCss: x.labelCss, refL: x.refL, inputCss: x.inputCss, refI: x.refI, labelFit: x.labelFit, textApart: x.textApart, sameW: x.sameW, wide: x.wide }])) : Object.fromEntries(Object.entries(out).filter(([, x]) => x.sheet === undefined).map(([k, x]) => [k, x.mode + (x.plain ? '/plain' : '')])) };
});

T('AI15', 'R26-4 先填密钥再切换服务商：已填内容保留；R26-5 token 数上限提示写明范围', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw, 'root');
  await p.goto(L.BASE + '#/settings'); await p.waitForSelector('#acc #ai-key');
  await p.fill('#acc #ai-key', 'sk-typed-first-12345678'); await p.selectOption('#acc #ai-prov', 'deepseek'); await sleep(1200);
  const kept = await p.inputValue('#acc #ai-key'); const prov = await p.inputValue('#acc #ai-prov');
  await p.fill('#acc #ai-tok', '-5'); await p.click('#acc #ai-save'); await sleep(500);
  const msg = await p.innerText('body');
  await p.fill('#acc #ai-tok', ''); await p.click('#acc #ai-save'); await sleep(1200);
  await ctx.close();
  const ok = kept === 'sk-typed-first-12345678' && prov === 'deepseek' && /每日 token 数上限须在 0–100000000 之间/.test(msg) && st.ai.keys[AID]?.deepseek?.key === 'sk-typed-first-12345678' && !st.ai.keys[AID]?.openai;
  return { ok, info: { kept, prov, rangeMsg: /每日 token 数上限须在 0–100000000 之间/.test(msg), savedAs: Object.keys(st.ai.keys[AID] || {}) } };
});

T('AI16', 'R26-7 书读在「翻译」页点「测试连接」后回到账号页，用量一行不刷新页面就更新', async b => {
  const { ctx } = await newCtx(b);
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  await p.goto(L.BASE + 'reader/#/settings/account'); await p.waitForSelector('#ai-key');
  await p.fill('#ai-key', KEY); await p.click('#ai-box #ai-save'); await sleep(1200);
  const before = await p.innerText('#ai-used');
  await p.evaluate(() => { location.hash = '#/settings/translate'; }); await p.waitForSelector('#ai-test');
  await p.click('#ai-test'); await sleep(4500);
  await p.evaluate(() => { location.hash = '#/settings/account'; }); await p.waitForSelector('#ai-used'); await sleep(1500);
  const after = await p.innerText('#ai-used');
  await ctx.close();
  return { ok: /今日 0 次/.test(before) && /本小时 1 次 · 今日 1 次/.test(after), info: { before, after } };
});

T('AI17', '自定义接口地址：内网地址在页面上直接提示、不保存；合法的第三方地址照常保存（模拟环境的校验和迁移 004 一致）', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw, 'root');
  await p.goto(L.BASE + '#/settings'); await p.waitForSelector('#acc #ai-key');
  await p.selectOption('#acc #ai-prov', 'custom'); await p.waitForSelector('#acc #ai-base'); await sleep(600);
  const tries = {};
  for (const u of ['https://192.168.1.10/v1', 'https://localhost/v1', 'https://api.example.com:8443/v1']) {
    await p.fill('#acc #ai-base', u); await p.fill('#acc #ai-key', 'sk-custom-12345678'); await p.fill('#acc #ai-model-custom', 'm1'); await p.click('#acc #ai-save'); await sleep(700);
    tries[u] = { msg: (/接口地址须[^\n]*/.exec(await p.innerText('body')) || [''])[0].slice(0, 20), saved: !!st.ai.keys[AID]?.custom }; await sleep(4200); // 等提示消失
  }
  // 绕过页面直接调接口：模拟的服务器端也拒绝
  const direct = await p.evaluate(async () => { const s = JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => /^sb-.*-auth-token$/.test(k)))); const r = await fetch('https://cymouumznkfprjzrlhlp.supabase.co/rest/v1/rpc/ai_key_set', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.access_token }, body: JSON.stringify({ p_provider: 'custom', p_key: 'sk-custom-12345678', p_base: 'https://192.168.1.10/v1' }) }); return r.status; });
  await p.fill('#acc #ai-base', 'https://openrouter.ai/api/v1'); await p.fill('#acc #ai-key', 'sk-custom-12345678'); await p.fill('#acc #ai-model-custom', 'm1'); await p.click('#acc #ai-save'); await sleep(1200);
  await ctx.close();
  const ok = Object.values(tries).every(t => /接口地址须/.test(t.msg) && !t.saved) && direct === 400 && st.ai.keys[AID]?.custom?.base === 'https://openrouter.ai/api/v1';
  return { ok, info: { tries, direct, savedBase: st.ai.keys[AID]?.custom?.base } };
});

// #68 三栏的范围提示也用新名称；填错时不保存
T('AI18', '#68 每日、每小时请求数上限填错：提示用新名称并写明范围，不保存；页面上不再出现旧名称的提示', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw, 'root');
  await p.goto(L.BASE + '#/settings'); await p.waitForSelector('#acc #ai-lim'); await sleep(600);
  const before = JSON.stringify(st.ai.prefs[AID] || null); const seen = {};
  await p.fill('#acc #ai-lim', '0'); await p.click('#acc #ai-save'); await sleep(500); seen.daily = await p.innerText('body'); await sleep(4200); // 等提示消失
  await p.fill('#acc #ai-lim', '2000'); await p.fill('#acc #ai-hour', '10001'); await p.click('#acc #ai-save'); await sleep(500); seen.hourly = await p.innerText('body');
  const after = JSON.stringify(st.ai.prefs[AID] || null);
  await ctx.close();
  const old = /请求数须在|token 数须在/;
  const r = { daily: /每日请求数上限须在 1–10000 之间/.test(seen.daily), hourly: /每小时请求数上限须在 1–10000 之间/.test(seen.hourly), noOld: !old.test(seen.daily) && !old.test(seen.hourly), notSaved: before === after };
  return { ok: Object.values(r).every(Boolean), info: r };
});

(async () => {
  const b = await L.chromium.launch();
  for (const t of tests) {
    if (ONLY.length && !ONLY.some(o => t.id.startsWith(o))) continue;
    try { const r = await t.fn(b); record(t.id, t.name, r.status || (r.ok ? 'PASS' : 'FAIL'), r.info); }
    catch (e) { record(t.id, t.name, 'FAIL', 'exception: ' + (e.message || e).split('\n')[0]); }
  }
  await b.close();
  const s = L.summary(); console.log('SUMMARY', JSON.stringify(s));
  if (process.env.OUT) require('fs').writeFileSync(process.env.OUT, JSON.stringify({ at: new Date().toISOString(), summary: s, results: L.results }, null, 1));
  process.exit(s.FAIL ? 1 : 0);
})();

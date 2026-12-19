const { chromium } = require('playwright');
const fs = require('fs');
const fake = require('../../integration/fake-supabase.cjs');
// 用法：在仓库根目录起服务器 python3 -m http.server 8765，然后 FIX=<fixtures 目录>/ node regression-suite.js
// big.txt（21MB 的 a）不放在这里，运行前会自动生成
const FIX = process.env.FIX || __dirname + '/fixtures/';
if (!fs.existsSync(FIX + 'big.txt')) fs.writeFileSync(FIX + 'big.txt', Buffer.alloc(21 * 1024 * 1024, 97));
const BASE = process.env.BASE ? process.env.BASE + 'reader/' : 'http://localhost:8765/reader/';
const results = [];
const ok = (id, pass, detail) => { results.push({ id, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + id + ' ' + (detail || '')); };
let browser;
async function fresh(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, ...(opts.noSW ? { serviceWorkers: 'block' } : {}) });
  const ai = { calls: [], mode: 'ok', delay: 0, gate: null };
  // AI 必须登录、经云端代理（shared/ai.js）：装上假 Supabase（含真实的 ai-proxy handler），预先登录 a@test 并在服务器上放好密钥；
  // 下面的「服务商」回答逻辑不变，只是由代理调用（st.aiRoute），不再拦截浏览器直连 api.openai.com
  const st = fake.createState(); await fake.install(ctx, st);
  if (!opts.noKey) st.aiKey('a@test', 'openai', 'sk-test-server-key');
  if (opts.claude) { st.aiKey('a@test', 'claude', 'sk-ant-test-server-key'); st.ai.prefs[st.users['a@test'].id] = { provider: 'claude', models: { claude: opts.claude } }; }
  if (!opts.anon) await ctx.addInitScript(s => { const k = 'sb-cymouumznkfprjzrlhlp-auth-token'; if (!localStorage.getItem(k) && !sessionStorage.getItem('__out')) localStorage.setItem(k, s); }, JSON.stringify(st.session('a@test')));
  await ctx.route(/api\.(openai|anthropic)\.com/, r => { ai.direct = (ai.direct || 0) + 1; r.fulfill({ status: 500, body: 'direct AI request blocked' }); });
  st.aiRoute = async r => {
    const body = JSON.parse(r.request().postData()); const u = body.messages[1].content; ai.calls.push(u);
    if (ai.gate) await ai.gate;
    if (ai.delay) await new Promise(res => setTimeout(res, ai.delay));
    if (ai.mode.startsWith('status:')) return r.fulfill({ status: +ai.mode.slice(7), json: { error: { message: 'mock error' } } });
    if (ai.mode === 'badjson') return r.fulfill({ json: { choices: [{ message: { content: 'not json at all' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });
    let out;
    if (u.includes('逐句翻译')) { const arr = JSON.parse(u.slice(u.lastIndexOf('\n') + 1)); const tgt = /翻译成(\S+?)，/.exec(u)[1]; out = Object.fromEntries(arr.map(([id, t]) => [id, `[${tgt}]` + t.slice(0, 6)])); }
    else { const tgt = /这句话里的(\S+?)意思/.exec(u)?.[1]; out = { reading: 'よみ', pos: '名词', base: 'B', def: `[${tgt}]释义`, note: '' }; }
    await r.fulfill({ json: { choices: [{ message: { content: JSON.stringify(out) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } } });
  };
  const pg = await ctx.newPage(); const errs = [];
  pg.on('dialog', d => d.accept().catch(() => {}));
  // 确认和输入改成 App 自己的底部弹层（设计走查 2）：和原来自动点「确定」一样，弹层一出现就点主按钮
  if (!opts.manualAsk) await ctx.addInitScript(() => { new MutationObserver(() => { const b = document.querySelector('.ui-mask:not(.ui-out) .rd-menu [data-ok]'); if (b && !b.dataset.auto) { b.dataset.auto = 1; setTimeout(() => b.click(), 30); } }).observe(document, { childList: true, subtree: true }); });
  pg.on('pageerror', e => errs.push(e.message));
  await pg.goto(BASE);
  await pg.evaluate(s => localStorage.setItem('sd_settings', JSON.stringify(s)), Object.assign({ target: 'zh', trMode: 'ondemand', budget: 200000, aiOn: true }, opts.settings || {}));
  if (opts.sc) await pg.evaluate(s => localStorage.setItem('sc_settings', JSON.stringify(s)), opts.sc);
  await pg.reload(); await pg.waitForTimeout(300);
  return { ctx, pg, ai, errs, st };
}
async function importText(pg, text, { mode, title } = {}) {
  await pg.goto(BASE + '#/import'); await pg.waitForTimeout(200);
  await pg.fill('#paste', text); if (title) await pg.fill('#ttl', title);
  if (mode) await pg.selectOption('#trmode', mode);
  await pg.click('#go'); await pg.waitForURL(/#\/read\//); await pg.waitForTimeout(300);
  return pg.url().split('/').pop();
}
const items = pg => pg.evaluate(() => window.__shudu.idbAll());
const JA = Array.from({ length: 60 }, (_, i) => `これは${i}番目の文です。`).join('');
(async () => {
  browser = await chromium.launch();
  // ---- T01 account isolation (db-guard v2) ----
  { const { ctx, pg } = await fresh({ anon: true }); // 直接测 db-guard：页面不登录，免得 App 自己的归属切换干扰
    const r = await pg.evaluate(async () => {
      const g = await import('/shared/db-guard.js');
      const idb = await new Promise(res => { const q = indexedDB.open('study-cards'); q.onsuccess = () => res(q.result); });
      const put = (list) => new Promise(res => { const tx = idb.transaction('items', 'readwrite'); list.forEach(i => tx.objectStore('items').put(i)); tx.oncomplete = res; });
      const all = async () => (await new Promise(res => { const q = idb.transaction('items').objectStore('items').getAll(); q.onsuccess = () => res(q.result); })).map(i => i.id + (i.dirty ? '*' : '')).sort();
      const out = {};
      await put([{ id: 'rb_anonanonanon', kind: 'rb', data: {}, updated_at: 1, dirty: true }]);
      await g.ensureOwner(idb, 'A', { confirmClaim: async () => false }); out.afterA = await all();
      await put([{ id: 'rb_aaaaaaaaaaaa', kind: 'rb', data: {}, updated_at: 2, dirty: true }, { id: 'rb_asyncedaaaa', kind: 'rb', data: {}, updated_at: 2, dirty: false }]);
      await g.ensureOwner(idb, 'B', { confirmClaim: async () => false }); out.afterB = await all();
      await put([{ id: 'rb_bbbbbbbbbbbb', kind: 'rb', data: {}, updated_at: 3, dirty: true }]);
      await g.ensureOwner(idb, 'A', { confirmClaim: async () => false }); out.backA = await all();
      await g.wipeLocal(idb); out.logout = await all();
      await g.ensureOwner(idb, 'B', { confirmClaim: async () => true }); out.B2 = await all();
      return out;
    });
    const pass = r.afterA.length === 0 && r.afterB.length === 0 && JSON.stringify(r.backA) === '["rb_aaaaaaaaaaaa*"]' && r.logout.length === 0 && r.B2.includes('rb_bbbbbbbbbbbb*') && r.B2.includes('rb_anonanonanon*');
    ok('T01 账号隔离/暂存恢复（db-guard 第二版）', pass, JSON.stringify(r)); await ctx.close(); }
  // ---- T03 encodings ----
  { const { ctx, pg } = await fresh(); const exp = JSON.parse(fs.readFileSync(FIX + 'expected.json'));
    const bad = [];
    for (const [f, t] of Object.entries(exp)) {
      await pg.goto(BASE + '#/import'); await pg.waitForTimeout(150);
      await pg.setInputFiles('#file', FIX + f); await pg.waitForTimeout(300);
      const pv = await pg.textContent('#pv'); const enc = await pg.isVisible('#encrow') ? await pg.inputValue('#enc') : '';
      if (pv.replace('…', '') !== t.slice(0, 400)) bad.push(`${f}→${enc}:${pv.slice(0, 15)}`);
    }
    // manual switch
    await pg.goto(BASE + '#/import'); await pg.waitForTimeout(150);
    await pg.setInputFiles('#file', FIX + 'zh_gb.txt'); await pg.waitForTimeout(300);
    await pg.selectOption('#enc', 'big5'); const wrong = await pg.textContent('#pv'); await pg.selectOption('#enc', 'gb18030'); const right = await pg.textContent('#pv');
    ok('T03 编码识别 10 个样本', !bad.length, bad.join(' | ') || 'all correct');
    ok('T03 手动切换编码', wrong !== right && right.startsWith('我们'), right.slice(0, 10));
    // docx order
    await pg.goto(BASE + '#/import'); await pg.waitForTimeout(150);
    await pg.setInputFiles('#file', FIX + 'neko.docx'); await pg.waitForTimeout(400);
    ok('T03 docx 段落顺序', (await pg.textContent('#pv')).startsWith('吾輩は猫である。名前はまだ無い。\n「どこで'));
    await ctx.close(); }
  // ---- T04 bad files ----
  { const { ctx, pg } = await fresh(); const msgs = {};
    for (const f of ['empty.txt', 'broken.docx', 'big.txt', 'noimg.docx']) {
      await pg.goto(BASE + '#/import'); await pg.waitForTimeout(150);
      await pg.setInputFiles('#file', FIX + f); await pg.waitForTimeout(500);
      msgs[f] = await pg.textContent('#toast');
    }
    // double click import
    await pg.goto(BASE + '#/import'); await pg.waitForTimeout(150); await pg.fill('#paste', 'Hello world. Second line.');
    await pg.evaluate(() => { document.querySelector('#go').click(); document.querySelector('#go').click(); document.querySelector('#go').click(); });
    await pg.waitForTimeout(800);
    const books = (await items(pg)).filter(i => i.kind === 'rb').length;
    ok('T04 空/损坏/超大/无文字文件', /为空/.test(msgs['empty.txt']) && /损坏/.test(msgs['broken.docx']) && /超过/.test(msgs['big.txt']) && /没有文本/.test(msgs['noimg.docx']), JSON.stringify(msgs));
    ok('T04 连点导入只建一本', books === 1, 'books=' + books);
    await ctx.close(); }
  // ---- T05 gloss dedupe, switch book ----
  { const { ctx, pg, ai } = await fresh({ settings: { trMode: 'none' } });
    const A = await importText(pg, '今日はいい天気ですね。明日も晴れるでしょう。', { mode: 'none', title: 'A' });
    await pg.waitForSelector('.sent .t'); ai.delay = 1500;
    const t = pg.locator('.sent[data-sid="0"] .t').nth(3);
    for (let i = 0; i < 5; i++) await t.click();
    await pg.waitForTimeout(2000);
    const n1 = ai.calls.length;
    await t.click(); await pg.waitForTimeout(300); const n2 = ai.calls.length;
    ok('T05 同一个词连点 5 次只发 1 个请求，之后用缓存', n1 === 1 && n2 === 1, `${n1},${n2}`);
    // click word in A, switch to B before reply
    await pg.locator('.sent[data-sid="1"] .t').nth(0).click();
    const B = await importText(pg, '吾輩は猫である。名前はまだ無い。', { mode: 'none', title: 'B' });
    await pg.waitForTimeout(2500);
    const its = await items(pg);
    const bG = its.filter(i => i.id.startsWith('rbg_' + B)); const aG = its.filter(i => i.id.startsWith('rbg_' + A));
    const glText = await pg.textContent('.sent[data-sid="1"] .gl');
    ok('T05 换书后旧响应不写入新书、不显示', bG.length === 0 && aG.length === 2 && !glText.includes('释义'), `B=${bG.length} A=${aG.length} gl="${glText}"`);
    await ctx.close(); }
  // ---- T06 target language ----
  { const { ctx, pg, ai } = await fresh();
    const id = await importText(pg, JA, { mode: 'ondemand' }); await pg.waitForTimeout(1500);
    const zh = await pg.textContent('.sent[data-sid="0"] .tr');
    await pg.evaluate(() => { const s = JSON.parse(localStorage.sd_settings); s.target = 'en'; localStorage.sd_settings = JSON.stringify(s); });
    await pg.reload(); await pg.waitForTimeout(1500);
    const en = await pg.textContent('.sent[data-sid="0"] .tr');
    const c1 = ai.calls.length;
    await pg.evaluate(() => { const s = JSON.parse(localStorage.sd_settings); s.target = 'zh'; localStorage.sd_settings = JSON.stringify(s); });
    await pg.reload(); await pg.waitForTimeout(1500);
    const zh2 = await pg.textContent('.sent[data-sid="0"] .tr');
    ok('T06 中/英译文分开缓存，切回不重复请求', zh.startsWith('[简体中文]') && en.startsWith('[英语]') && zh2 === zh && ai.calls.length === c1, `${zh} | ${en} | ${zh2} calls ${c1}->${ai.calls.length}`);
    await ctx.close(); }
  // ---- T07 modes & budget ----
  { const { ctx, pg, ai } = await fresh();
    await importText(pg, JA, { mode: 'none' }); await pg.waitForTimeout(1500);
    ok('T07 只看原文：0 个请求', ai.calls.length === 0, 'calls=' + ai.calls.length);
    const id2 = await importText(pg, JA, { mode: 'ondemand' }); await pg.waitForTimeout(2000);
    const tr1 = (await items(pg)).filter(i => i.id.startsWith('rbx_' + id2)).length;
    ok('T07 按需：只翻译可见附近', tr1 > 0 && tr1 < 60, 'translated=' + tr1 + ' calls=' + ai.calls.length);
    const c0 = ai.calls.length;
    const id3 = await importText(pg, JA, { mode: 'manual' }); await pg.waitForTimeout(1000);
    const cm = ai.calls.length - c0;
    await pg.click('.sent[data-sid="2"] .tr'); await pg.waitForTimeout(800);
    const m2 = (await items(pg)).filter(i => i.id.startsWith('rbx_' + id3)).map(i => i.id.split('_').pop());
    ok('T07 手动：不点不翻，点哪句翻哪句', cm === 0 && m2.length === 1 && m2[0] === '2', `before=${cm} got=${m2}`);
    const c1 = ai.calls.length;
    const id4 = await importText(pg, JA, { mode: 'full' }); await pg.waitForTimeout(3000);
    const full = (await items(pg)).filter(i => i.id.startsWith('rbx_' + id4)).length;
    ok('T07 全文：确认后全部翻译', full === 60, 'translated=' + full + ' reqs=' + (ai.calls.length - c1));
    // budget: each request reports 150 tokens; budget 300 → 2 requests
    await pg.evaluate(() => { const s = JSON.parse(localStorage.sd_settings); s.budget = 300; localStorage.sd_settings = JSON.stringify(s); });
    await pg.reload(); await pg.waitForTimeout(300);
    const c2 = ai.calls.length;
    const id5 = await importText(pg, JA, { mode: 'full' }); await pg.waitForTimeout(3000);
    const st = await pg.textContent('#rstat');
    ok('T07 预算到了就停', ai.calls.length - c2 === 2 && /已达上限/.test(st), `reqs=${ai.calls.length - c2} stat=${st}`);
    // pause
    await pg.evaluate(() => { const s = JSON.parse(localStorage.sd_settings); s.budget = 1e9; localStorage.sd_settings = JSON.stringify(s); });
    await pg.emulateMedia({ reducedMotion: 'reduce' }); // 弹层不做出场动画，免得点「暂停」比第一批回答晚（只影响测试的时间）
    await pg.reload(); await pg.waitForTimeout(300); ai.delay = 800;
    const c3 = ai.calls.length;
    const id6 = await importText(pg, JA, { mode: 'full' }); await pg.waitForTimeout(500);
    await pg.click('#trctl'); await pg.click('.rd-menu button:has-text("暂停翻译")'); await pg.waitForTimeout(2500);
    ok('T07 暂停后不再开新批次', ai.calls.length - c3 === 1 && /已暂停/.test(await pg.textContent('#rstat')), 'reqs=' + (ai.calls.length - c3));
    await ctx.close(); }
  // ---- T08 errors ----
  for (const [mode, expect, maxReq] of [['status:401', /API 密钥无效/, 1], ['status:429', /429/, 3], ['status:500', /500/, 3], ['badjson', /格式错误/, 3]]) {
    const { ctx, pg, ai } = await fresh(); ai.mode = mode;
    await importText(pg, JA, { mode: 'ondemand' }); await pg.waitForTimeout(10000);
    const st = await pg.getAttribute('#rstat', 'title'); const n = ai.calls.length;
    await pg.waitForTimeout(3000);
    ok(`T08 ${mode}：可读错误、有限重试`, expect.test(st) && n === maxReq && ai.calls.length === n, `title=${st} reqs=${n}`);
    await ctx.close();
  }
  { const { ctx, pg, ai } = await fresh();
    await ctx.setOffline(true); await importText(pg, JA, { mode: 'ondemand' }); await pg.waitForTimeout(800);
    const st = await pg.textContent('#rstat'); ok('T08 离线：不请求、显示离线', ai.calls.length === 0 && /离线/.test(st), st);
    await ctx.setOffline(false); await pg.evaluate(() => dispatchEvent(new Event('online'))); await pg.waitForTimeout(1500);
    ok('T08 恢复联网后继续', ai.calls.length > 0, 'calls=' + ai.calls.length);
    await ctx.close(); }
  // ---- T09 delete / edit during translate ----
  { const { ctx, pg, ai } = await fresh(); ai.delay = 1500;
    const id = await importText(pg, JA, { mode: 'full' }); await pg.waitForTimeout(400);
    await pg.goto(BASE + '#/'); await pg.click(`.book-row[data-id="${id}"] .more-btn`); await pg.click('.rd-menu button:has-text("删除")');
    await pg.waitForTimeout(2500);
    const left = (await items(pg)).filter(i => i.id.includes(id) && !i.deleted);
    ok('T09 翻译中删书：不留孤立记录', left.length === 0, 'live=' + left.map(i => i.id).join(','));
    ai.delay = 1500;
    const id2 = await importText(pg, 'One. Two. Three. Four.', { mode: 'full' }); await pg.waitForTimeout(300);
    await pg.click('.sent[data-sid="0"] .smore'); await pg.click('.rd-menu button:has-text("与下一句合并")');
    await pg.waitForTimeout(4000);
    const its = (await items(pg)).filter(i => i.id.startsWith('rbx_' + id2) && !i.deleted).map(i => i.id.split('_').pop()).sort();
    ok('T09 翻译中合并句子：旧句不写入，新句重新翻译', JSON.stringify(its) === JSON.stringify(['2', '3', '4']), its.join(','));
    await ctx.close(); }
  // ---- T10 edit re-render, position ----
  { const { ctx, pg } = await fresh({ settings: { trMode: 'none' } });
    const id = await importText(pg, JA, { mode: 'none' }); await pg.waitForSelector('.sent[data-sid="0"] .t');
    await pg.click('.sent[data-sid="0"] .smore'); await pg.click('.rd-menu button:has-text("与下一句合并")'); await pg.waitForTimeout(800);
    const clickable = await pg.locator('.sent').first().locator('.t').count();
    ok('T10 编辑后重渲染，词仍可点', clickable > 0, 'tokens=' + clickable);
    await pg.locator('.sent').nth(30).scrollIntoViewIfNeeded(); await pg.evaluate(() => window.scrollBy(0, 100)); await pg.waitForTimeout(1500);
    const top = await pg.evaluate(() => window.__shudu.reader.topSid);
    const B = await importText(pg, 'Alpha. Beta. Gamma.', { mode: 'none' });
    const bTop = await pg.evaluate(() => window.__shudu.reader.topSid);
    await pg.goto(BASE + '#/read/' + id); await pg.waitForTimeout(800);
    const back = await pg.evaluate(() => window.__shudu.reader.topSid);
    await pg.reload(); await pg.waitForTimeout(1200);
    const afterReload = await pg.evaluate(() => window.__shudu.reader.topSid);
    ok('T10 各书独立续读（含刷新）', bTop === 0 && back === top && afterReload === top && top > 20, `A=${top} B=${bTop} back=${back} reload=${afterReload}`);
    await pg.goto(BASE + '#/'); await pg.waitForTimeout(300);
    const pct = await pg.$$eval('.book-row', r => r.map(x => x.querySelector('.rp').textContent + '|' + x.querySelector('.trp').textContent));
    ok('T16 书架：阅读进度和翻译分开', pct.some(p => p.startsWith('0%')) && pct.some(p => !p.startsWith('0%')), pct.join(' ; '));
    await ctx.close(); }
  // ---- T11 密钥只写不读：旧版本机密钥登录后上传并删除明文；删除密钥 / 关闭 AI → 不调用 ----
  { const { ctx, pg, ai, st } = await fresh({ noKey: true, sc: { keys: { openai: 'sk-fromsc1234' }, models: { openai: 'gpt-from-sc' } } });
    await pg.waitForTimeout(1500); // 启动后询问上传（对话框自动接受）
    const up = st.ai.keys['11111111-1111-4111-8111-111111111111']?.openai?.key;
    const local = await pg.evaluate(() => localStorage.getItem('sc_settings'));
    await pg.goto(BASE + '#/settings/account'); await pg.waitForTimeout(800);
    const eff = { ph: await pg.getAttribute('#ai-key', 'placeholder'), val: await pg.inputValue('#ai-key'), ksrc: await pg.$('#ksrc') };
    await pg.click('#ai-del'); await pg.waitForTimeout(600);
    await importText(pg, JA, { mode: 'ondemand' }); await pg.waitForTimeout(1200);
    const n1 = ai.calls.length; const eff2 = await pg.textContent('#rstat');
    await pg.goto(BASE + '#/settings/account'); await pg.waitForTimeout(600); await pg.fill('#ai-key', 'sk-new5678abcd'); await pg.click('#ai-box #ai-save'); await pg.waitForTimeout(600);
    await pg.goto(BASE + '#/settings/ai'); await pg.waitForTimeout(400); await pg.uncheck('#aion'); await pg.waitForTimeout(300);
    await pg.goto(BASE + '#/'); await pg.click('.book'); await pg.waitForTimeout(1200);
    const n2 = ai.calls.length;
    await pg.goto(BASE + '#/settings/ai'); await pg.waitForTimeout(400); await pg.check('#aion'); await pg.click('#ai-test'); await pg.waitForTimeout(1200);
    const n3 = ai.calls.length; const testMsg = await pg.textContent('#toast');
    ok('T11 旧版刷题卡片的密钥登录后上传到账号，本机明文删除；设置页只显示末四位，没有「密钥来源」选项', up === 'sk-fromsc1234' && !local.includes('sk-fromsc1234') && eff.ph === '•'.repeat('sk-fromsc1234'.length - 4) + '1234' /* 按实际长度显示圆点 + 末四位 */ && eff.val === '' && !eff.ksrc, JSON.stringify({ up, ph: eff.ph, ksrc: !!eff.ksrc }));
    ok('T11 删除密钥 → 不调用', /未设置/.test(eff2) && n1 === 0, `${eff2} calls=${n1}`);
    ok('T11 关闭 AI → 不调用；测试只发 1 个请求；浏览器从不直连服务商', n2 === 0 && n3 === 1 && /连接成功/.test(testMsg) && !ai.direct, `n2=${n2} n3=${n3} direct=${ai.direct || 0}`);
    await ctx.close(); }
  // ---- T12 speech mock ----
  { const { ctx, pg } = await fresh({ settings: { trMode: 'none' } });
    await pg.addInitScript(() => {});
    await importText(pg, 'One. Two. Three.', { mode: 'none' });
    const r = await pg.evaluate(async () => {
      const log = []; let failAt = 1, n = 0;
      window.speechSynthesis.speak = u => { const i = n++; log.push(u.text); setTimeout(() => { if (i === failAt) u.onerror({ error: 'synthesis-failed' }); else u.onend(); }, 50); };
      window.speechSynthesis.cancel = () => {};
      document.querySelector('#play').click();
      await new Promise(r => setTimeout(r, 500));
      const afterFail = { btn: document.querySelector('#play').textContent, toast: document.querySelector('#toast').textContent, playing: document.querySelectorAll('.sent.playing').length };
      failAt = -1; document.querySelector('#play').click();
      await new Promise(r => setTimeout(r, 500));
      return { log, afterFail, end: document.querySelector('#toast').textContent };
    });
    ok('T12 朗读出错会暂停并提示，可继续', /继续/.test(r.afterFail.btn) && /朗读失败/.test(r.afterFail.toast) && r.afterFail.playing === 0 && JSON.stringify(r.log) === '["One.","Two.","Two.","Three."]' && /朗读完毕/.test(r.end), JSON.stringify(r));
    await ctx.close(); }
  // ---- T13 perf ----
  { const { ctx, pg } = await fresh({ settings: { trMode: 'none' } });
    await pg.goto(BASE + '#/import'); await pg.waitForTimeout(200);
    await pg.setInputFiles('#file', FIX + 'long_ja.txt'); await pg.waitForTimeout(300);
    await pg.selectOption('#trmode', 'none');
    const t0 = Date.now(); await pg.click('#go'); await pg.waitForURL(/#\/read\//); await pg.waitForSelector('.sent'); const tImport = Date.now() - t0;
    const n = await pg.evaluate(() => window.__shudu.reader.order.length);
    const dom = await pg.$$eval('.sent', e => e.length);
    const t1 = Date.now();
    for (let i = 0; i < 40; i++) { await pg.mouse.wheel(0, 3000); await pg.waitForTimeout(60); }
    const tScroll = Date.now() - t1;
    const dom2 = await pg.$$eval('.sent', e => e.length); const top = await pg.evaluate(() => window.__shudu.reader.topSid);
    const mem = await pg.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1);
    await pg.click('#close'); await pg.click('.book'); await pg.waitForTimeout(800);
    const back = await pg.evaluate(() => window.__shudu.reader.topSid);
    ok('T13 1.2 万句：导入、分段渲染、滚动、续读', n === 12000 && dom <= 400 && dom2 <= 400 && top > 100 && back === top, `sents=${n} import=${tImport}ms dom=${dom}/${dom2} scroll40=${tScroll}ms top=${top} back=${back} heap=${mem}MB`);
    await ctx.close(); }
  // ---- T14 main app still loads ----
  { const ctx = await browser.newContext(); const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
    await pg.goto('http://localhost:8765/'); await pg.waitForTimeout(1500);
    ok('T14 刷题 App 首页无报错', errs.length === 0 && (await pg.textContent('#title')).length > 0, errs.join(';'));
    await ctx.close(); }
  // ---- vocab ----
  { const { ctx, pg } = await fresh();
    await importText(pg, '今日はいい天気ですね。', { mode: 'none' }); await pg.waitForSelector('.sent .t');
    await pg.locator('.sent .t').nth(3).click(); await pg.waitForTimeout(400); await pg.click('.addv'); await pg.waitForTimeout(200);
    await pg.locator('.sent .t').nth(0).click(); await pg.locator('.sent .t').nth(3).click(); await pg.waitForTimeout(300);
    const btn = await pg.textContent('.addv');
    const v = (await items(pg)).filter(i => i.id.startsWith('vocab_'));
    ok('T16 单词本：加入、去重、显示已收录', v.length === 1 && /已加入/.test(btn), v.map(i => i.id + ':' + i.data.q).join());
    await ctx.close(); }
  // ---- T17 settings hub & wording ----
  { const { ctx, pg, errs } = await fresh();
    await pg.goto(BASE + '#/settings'); await pg.waitForTimeout(300);
    const rows = await pg.$$eval('.ui-setrow', r => r.map(x => x.textContent.replace('›', '').trim()));
    const hub = await pg.textContent('#view');
    const pages = {};
    for (const sub of ['translate', 'sound', 'display', 'account']) { await pg.goto(BASE + '#/settings/' + sub); await pg.waitForTimeout(300); pages[sub] = { back: await pg.isVisible('.ui-back'), title: await pg.textContent('.ui-subtitle').catch(() => ''), text: await pg.textContent('#view') }; }
    await pg.goto(BASE + '#/import'); await pg.waitForTimeout(200); const imp = await pg.textContent('#view');
    const all = hub + Object.values(pages).map(p => p.text).join('') + imp;
    const banned = ['当前生效', '同步状态', '用哪家', 'Key 来源', '用什么语言', '翻译方式', '只发一个', '版本', '1.0', '刷题 App', '打开刷题', '识别为', '只存', '说明'].filter(w => all.includes(w));
    ok('T17 设置首页只有分类入口', JSON.stringify(rows) === JSON.stringify(['翻译', '显示', '朗读与声音', '账号与同步']), JSON.stringify(rows));
    await pg.goto(BASE + '#/settings'); await pg.waitForTimeout(200); const hubBack = await pg.isVisible('.ui-back');
    ok('T17 无标题栏、无同步状态点；二级页面有返回图标，首页没有', !(await pg.$('#bar')) && !(await pg.$('#sync-dot')) && !hubBack && Object.values(pages).every(p => p.back) && Object.values(pages).map(p => p.title).join() === '翻译,朗读与声音,显示,账号与同步' && /AI 服务/.test(pages.account.text) && !/服务商/.test(pages.translate.text), JSON.stringify({ hubBack, sub: Object.values(pages).map(p => [p.back, p.title]) }));
    await pg.goto(BASE + '#/settings/ai'); await pg.waitForTimeout(300);
    ok('T17 旧地址 #/settings/ai 换到「翻译」，不多一条浏览记录（#30）', /#\/settings\/translate$/.test(pg.url()) && !!(await pg.$('#aion')), pg.url());
    ok('T17 无口语/说明/版本号/跨 App 链接', banned.length === 0 && errs.length === 0, 'found=' + banned.join(',') + ' errs=' + errs.join(';'));
    await ctx.close(); }
  // ---- T18 sound effects ----
  { const { ctx, pg, errs } = await fresh();
    await pg.addInitScript(() => {
      window.__snd = [];
      class FakeAC { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
        createOscillator() { const o = { type: '', frequency: { setValueAtTime: f => o.f = f, exponentialRampToValueAtTime: f => o.f1 = f }, connect: g => o.g = g, start: t => { o.t0 = t; window.__snd.push(o.f); }, stop: t => { (window.__snd2 ||= []).push({ w: o.type, f0: o.f, f1: o.f1, v: o.g?.peak, dur: +(t - o.t0).toFixed(3) }); } }; return o; }
        createGain() { const g = { gain: { value: 1, setValueAtTime: v => { if (g.peak == null) g.peak = v; }, exponentialRampToValueAtTime() {} }, connect() {} }; return g; } resume() { return Promise.resolve(); }
        get sampleRate() { return 8000; } createBuffer(c, n) { return { getChannelData: () => new Float32Array(n) }; } createBufferSource() { return { connect() {}, start() { window.__snd.push('noise'); }, stop() {} }; }
        createBiquadFilter() { const p = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }); return { type: '', Q: p(), frequency: p(), connect() {} }; }
        createDynamicsCompressor() { const p = () => ({ value: 0 }); return { threshold: p(), knee: p(), ratio: p(), attack: p(), release: p(), connect() {} }; } }
      window.AudioContext = FakeAC;
    });
    await pg.reload(); await pg.waitForTimeout(300);
    await importText(pg, '今日はいい天気ですね。', { mode: 'none' }); await pg.waitForSelector('.sent .t');
    const afterImport = await pg.evaluate(() => window.__snd.slice());
    await pg.evaluate(() => window.__snd.length = 0);
    await pg.locator('.sent .t').nth(3).click(); await pg.waitForTimeout(200);
    const tap = await pg.evaluate(() => window.__snd.slice()); await pg.evaluate(() => window.__snd.length = 0);
    await pg.click('.addv'); await pg.waitForTimeout(200);
    const add = await pg.evaluate(() => window.__snd.slice()); await pg.evaluate(() => window.__snd.length = 0);
    const readUrl = pg.url(); await pg.click('#close'); await pg.waitForTimeout(300);
    const close = await pg.evaluate(() => window.__snd.slice()); await pg.evaluate(() => window.__snd.length = 0);
    await pg.goto(BASE + '#/settings/sound'); await pg.waitForTimeout(300); await pg.evaluate(() => window.__snd.length = 0);
    const backType = await pg.evaluate(() => document.querySelector('.ui-back').dataset.press);
    await pg.click('.ui-back'); await pg.waitForTimeout(300);
    const back = await pg.evaluate(() => window.__snd.slice()); await pg.evaluate(() => window.__snd.length = 0);
    ok('T18 收起、返回不出声（#128）；返回按钮是图标按钮', close.length === 0 && back.length === 0 && backType === 'icon', JSON.stringify({ close, back, backType }));
    await pg.goto(readUrl); await pg.waitForSelector('.sent .t');
    // #109 按钮互动四个音和试玩页一致（音量为默认 30 时）
    const press = await pg.evaluate(() => { window.__snd2 = []; for (const k of ['click', 'tap', 'on', 'off', 'navigate', 'select']) window.__shudu.playSound(k, true); return window.__snd2.slice(); });
    await pg.goto(BASE + '#/settings/sound'); await pg.waitForTimeout(300); await pg.evaluate(() => window.__snd.length = 0);
    await pg.evaluate(() => window.__sndLog = []); await pg.dispatchEvent('#sndvol', 'change'); await pg.waitForTimeout(200);
    const preview = await pg.evaluate(() => (window.__sndLog || []).map(x => x.kind)); await pg.goto(readUrl); await pg.waitForSelector('.sent .t');
    ok('T18 按钮、开关、导航、选中不出声；音量试听放 success（#128）', press.length === 0 && preview.join() === 'success', JSON.stringify({ press, preview }));
    await pg.evaluate(() => { const s = JSON.parse(localStorage.sd_settings); s.soundVolume = 0; localStorage.sd_settings = JSON.stringify(s); });
    await pg.reload(); await pg.waitForSelector('.sent .t'); await pg.evaluate(() => window.__snd.length = 0);
    await pg.locator('.sent .t').nth(2).click(); await pg.waitForTimeout(200);
    const muted = await pg.evaluate(() => window.__snd.length);
    ok('T18 导入完成有音效（单词go 的「水晶」）；点词、加入单词本不出声（#128）', afterImport.includes(3136) && tap.length === 0 && add.length === 0, JSON.stringify({ afterImport, tap, add }));
    ok('T18 音量为 0 时不发声', muted === 0 && errs.length === 0, 'muted=' + muted + ' errs=' + errs.join(';'));
    await ctx.close(); }
  // ---- T19 ☰ 菜单、显示设置、禁用下拉刷新 ----
  { const { ctx, pg, errs } = await fresh({ settings: { trMode: 'manual' } });
    await importText(pg, '今日は晴れです。明日は雨です。', { mode: 'manual' }); await pg.waitForSelector('.sent');
    const ob = await pg.evaluate(() => getComputedStyle(document.body).overscrollBehaviorY);
    await pg.setViewportSize({ width: 320, height: 700 }); await pg.waitForTimeout(200);
    const narrow = await pg.evaluate(() => { const a = document.querySelector('#trctl'), r = document.querySelector('#rstat'); if (!a) return null; const ab = a.getBoundingClientRect(), rb = r.getBoundingClientRect(); const q = document.querySelector('#qbtn').getBoundingClientRect(); return { a: Math.round(ab.right), r: Math.round(rb.right), qL: Math.round(q.left), q: true }; });
    await pg.setViewportSize({ width: 412, height: 860 });
    await pg.click('#qbtn'); await pg.waitForTimeout(200);
    const open1 = await pg.isVisible('#qmenu');
    await pg.click('#q-size button[data-v="28"]');
    await pg.click('#q-tr');
    const st1 = await pg.evaluate(() => ({ size: getComputedStyle(document.documentElement).getPropertyValue('--r-size').trim(), hide: document.querySelector('#sents').classList.contains('hide-tr'), saved: JSON.parse(localStorage.sd_settings) }));
    await pg.mouse.click(200, 700); await pg.waitForTimeout(250); const closedOut = !(await pg.isVisible('#qmenu'));
    // 菜单开着时有遮罩（#43 共用 ☰ 外壳），点页面上的按钮先关菜单；换页用代码跳
    await pg.click('#qbtn'); await pg.waitForTimeout(250); await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForTimeout(300); const closedNav = !(await pg.isVisible('#qmenu'));
    await pg.goto(BASE + '#/settings/display'); await pg.waitForTimeout(300);
    await pg.click('#qbtn'); await pg.waitForTimeout(150);
    await pg.click('#q-size button[data-v="24"]');
    const mirrored = await pg.evaluate(() => document.querySelector('#ui-d-size button.on')?.dataset.v);
    ok('T19 在显示页用 ☰ 改字号（四档），页面上的字号同步更新（R27-15）', mirrored === '24', JSON.stringify(mirrored));
    await pg.mouse.click(200, 700); await pg.waitForTimeout(100);
    await pg.click('#ui-d-dark button[data-v="dark"]'); await pg.click('#ui-d-font button[data-v="serif"]');
    await pg.evaluate(() => { const r = document.querySelector('#ui-d-br'); r.value = 70; r.dispatchEvent(new Event('input')); });
    await pg.reload(); await pg.waitForTimeout(400);
    const st2 = await pg.evaluate(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, serif: document.body.classList.contains('font-serif'), dim: document.querySelector('#ui-dim')?.style.opacity }));
    ok('T19 禁用下拉刷新', ob === 'none', ob);
    await pg.goto(BASE + '#/settings/reading'); await pg.waitForTimeout(300);
    ok('T19 旧地址 #/settings/reading 跳到朗读与声音', /#\/settings\/sound$/.test(pg.url()) && !!(await pg.$('#voices')) && !!(await pg.$('#rate')) && !(await pg.$('#ui-d-size')), pg.url());
    ok('T19 320 宽：翻译入口完整可见、不被 ☰ 挡住', !!narrow && narrow.a <= narrow.r && narrow.r <= narrow.qL, JSON.stringify(narrow));
    const widths = {};
    for (const h of ['#/', '#/import', '#/settings', '#/settings/sound', '#/settings/display']) { await pg.goto(BASE + h); await pg.waitForTimeout(250); widths[h] = { w: await pg.$$eval('#view > .card, #view > .ui-setlist', e => [...new Set(e.map(x => Math.round(x.getBoundingClientRect().width)))]), q: await pg.isVisible('#qbtn'), back: await pg.isVisible('.ui-back') }; }
    ok('T19 ☰ 每页右上角；每页卡片同宽；返回图标只在设置二级页', Object.entries(widths).every(([h, x]) => x.w.length === 1 && x.q && x.back === h.startsWith('#/settings/')), JSON.stringify(widths));
    ok('T19 ☰ 菜单：打开、改字号/译文立即生效并保存、点外面或换页关闭', open1 && st1.size === '28px' && st1.hide && st1.saved.size === 28 && st1.saved.showTr === false && closedOut && closedNav, JSON.stringify({ open1, st1: { size: st1.size, hide: st1.hide }, closedOut, closedNav }));
    ok('T19 显示：主题/字体/亮度生效且重开后保留', st2.theme === 'dark' && st2.bg === 'rgb(0, 0, 0)' && st2.serif && st2.dim === '0.3' && errs.length === 0, JSON.stringify(st2) + ' errs=' + errs.join(';'));
    await ctx.close(); }
  // ---- T20 审核第 2 轮：长文件名、状态分隔、同步失败重试 ----
  { const { ctx, pg, errs } = await fresh({ settings: { trMode: 'manual' } });
    for (const w of [412, 320]) {
      await pg.setViewportSize({ width: w, height: 800 });
      await pg.goto(BASE + '#/import'); await pg.waitForTimeout(200);
      await pg.setInputFiles('#file', { name: 'これはとても長いファイル名のテキストファイルでございます_2026年12月11日版.txt', mimeType: 'text/plain', buffer: Buffer.from('今日は晴れです。') });
      await pg.waitForTimeout(400);
      const r = await pg.evaluate(() => { const b = document.querySelector('.filepick .btn').getBoundingClientRect(), f = document.querySelector('#fname').getBoundingClientRect(); return { bh: Math.round(b.height), fr: Math.round(f.right), cardR: Math.round(document.querySelector('.importbox').getBoundingClientRect().right) }; });
      ok(`T20 ${w} 宽长文件名：按钮不竖排、文件名不溢出`, r.bh <= 44 && r.fr <= r.cardR, JSON.stringify(r));
    }
    await pg.setViewportSize({ width: 412, height: 860 });
    await importText(pg, '今日は晴れです。明日は雨です。', { mode: 'manual' }); await pg.waitForSelector('.sent');
    const stat = await pg.evaluate(() => document.querySelector('#rstat').textContent);
    ok('T20 状态栏分隔点前后有空格', /^手动翻译 · 1\/2 句 · 译文 0$/.test(stat.replace(/\u00a0/g, ' ')), JSON.stringify(stat));
    const sync = await pg.evaluate(async () => {
      const S = window.__shudu; let calls = 0;
      S.store.syncNow = async () => { calls++; S.setDot('busy'); S.setDot('err'); return { ok: false }; };
      S.setDot('err');
      const t = document.querySelector('#toast'); const first = { text: t.textContent, tap: t.classList.contains('tap') };
      t.click(); await new Promise(r => setTimeout(r, 100));
      const second = { text: t.textContent, tap: t.classList.contains('tap'), show: t.classList.contains('show') };
      t.click(); await new Promise(r => setTimeout(r, 100));
      return { first, second, calls };
    });
    ok('T20 同步失败可点按重试，再次失败仍可点按重试', sync.first.text === '同步失败，点按重试' && sync.first.tap && sync.second.text === '同步失败，点按重试' && sync.second.tap && sync.second.show && sync.calls === 2 && errs.length === 0, JSON.stringify(sync));
    await ctx.close(); }
  // ---- T22 #66 单词本按书的语言分开（和单词go #65 约定一致；AI 模拟回答的原形固定为「B」） ----
  { const { ctx, pg, errs } = await fresh({ settings: { trMode: 'none' } }); const res = {};
    for (const [lang, text, nth] of [['ja', '今日はいい天気ですね。', 3], ['ko', '오늘은 날씨가 좋네요.', 1], ['en', 'The weather is nice today.', 1]]) {
      await importText(pg, text, { mode: 'none', title: lang }); await pg.waitForSelector('.sent .t');
      const tk = pg.locator('.sent .t').nth(nth); await tk.click(); await pg.waitForTimeout(600);
      await pg.click('.addv'); await pg.waitForTimeout(300);
      await pg.locator('.sent .t').nth(0).click(); await tk.click(); await pg.waitForTimeout(300);
      res[lang] = { btn: await pg.textContent('.addv'), word: await tk.textContent() };
    }
    const all = (await items(pg)).filter(i => !i.deleted);
    const cards = all.filter(i => i.kind === 'card').map(i => ({ id: i.id, q: i.data.q, deck: i.data.deckId, from: i.data.from }));
    const decks = Object.fromEntries(all.filter(i => i.kind === 'deck').map(i => [i.id, i.data.name]));
    const ja = cards.find(c => c.deck === 'vocabulary-book-ja'), ko = cards.find(c => c.deck === 'vocabulary-book-ko'), en = cards.find(c => c.deck === 'vocabulary-book');
    const info = JSON.stringify({ cards, decks, res });
    ok('T22 日语书：进「日语单词本」，id vocab_ja_<kuromoji 原形>（不用 AI 给的原形）', ja && ja.q === '天気' && ja.id === 'vocab_ja_' + encodeURIComponent('天気') && decks['vocabulary-book-ja'] === '日语单词本' && /已加入/.test(res.ja.btn), info);
    ok('T22 韩语书：进「韩语单词本」，id vocab_ko_<AI 原形>', ko && ko.q === 'B' && ko.id === 'vocab_ko_B' && decks['vocabulary-book-ko'] === '韩语单词本' && /已加入/.test(res.ko.btn), info);
    ok('T22 英语书：仍进原单词本 vocabulary-book / vocab_<词>；每本各一张卡、无报错', en && en.id === 'vocab_B' && decks['vocabulary-book'] === '单词本' && cards.length === 3 && cards.every(c => c.from === '书读') && /已加入/.test(res.en.btn) && errs.length === 0, info);
    // 单词go 自己加的卡（带词键 k）：书读认作「已加入」，不改动它
    await pg.evaluate(() => window.__shudu.store.putMany([{ id: 'vocab_ja_' + encodeURIComponent('明日'), kind: 'card', data: { type: 'flash', q: '明日', a: 'あした 明天', deckId: 'vocabulary-book-ja', order: 1, k: '明日|あした' } }]));
    await importText(pg, '明日は雨です。', { mode: 'none', title: 'ja2' }); await pg.waitForSelector('.sent .t');
    await pg.locator('.sent .t').nth(0).click(); await pg.waitForTimeout(600);
    const btn2 = await pg.textContent('.addv'); const wg = (await items(pg)).find(i => i.id === 'vocab_ja_' + encodeURIComponent('明日'));
    ok('T22 单词go 加的卡（带 k）在书读里显示已加入，字段不被改动', /已加入/.test(btn2) && wg.data.k === '明日|あした' && wg.data.a === 'あした 明天', JSON.stringify({ btn2, wg: wg.data }));
    await ctx.close(); }
  // ---- T25 #102：查询中「加入单词本」不可点（R98-2）；韩语原形带数字同形号时去掉（R98-3） ----
  { const { ctx, pg, st, errs } = await fresh({ settings: { trMode: 'none' } });
    st.aiRoute = async r => { await new Promise(res => setTimeout(res, 1200)); await r.fulfill({ json: { choices: [{ message: { content: JSON.stringify({ reading: 'bae', pos: '名词', base: '배01', def: '船', note: '' }) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } } }); };
    await importText(pg, '배가 항구에 왔다. 오늘은 날씨가 좋네요.', { mode: 'none' }); await pg.waitForSelector('.sent .t');
    await pg.locator('.sent .t').nth(0).click(); await pg.waitForTimeout(300);
    const during = await pg.isDisabled('.addv'); await pg.click('.addv', { force: true }).catch(() => {}); await pg.waitForTimeout(100);
    const early = (await items(pg)).filter(i => i.kind === 'card' && !i.deleted).length;
    await pg.waitForTimeout(1500); const afterOk = !(await pg.isDisabled('.addv'));
    await pg.click('.addv'); await pg.waitForTimeout(300);
    const cards = (await items(pg)).filter(i => i.kind === 'card' && !i.deleted).map(i => i.id);
    ok('T25 查询中加入按钮不可点，回答后可点；韩语「배01」存为「배」，只有一张卡', during && early === 0 && afterOk && cards.join() === 'vocab_ko_' + encodeURIComponent('배') && errs.length === 0, JSON.stringify({ during, early, afterOk, cards }));
    await ctx.close(); }
  // ---- T26 #122：没登录时写明缺什么（译文、释义、翻译状态、测试连接），点了打开账号页，返回回到原页 ----
  { const { ctx, pg, errs, ai } = await fresh({ anon: true });
    const id = await importText(pg, '今日はいい天気ですね。明日は雨です。'); await pg.waitForSelector('.sent .t'); await pg.waitForTimeout(800);
    const tr = await pg.evaluate(() => { const b = document.querySelector('.sent .tr'); return { text: b.textContent, link: b.classList.contains('login-link'), press: b.dataset.press || '', color: getComputedStyle(b).textDecorationLine }; });
    const stat = await pg.textContent('#trctl');
    await pg.locator('.sent .t').nth(1).click(); await pg.waitForTimeout(600);
    const gl = await pg.evaluate(() => { const a = document.querySelector('.gl a.login-link'); return a ? { text: a.textContent, href: a.getAttribute('href') } : null; });
    await pg.locator('.sent .tr').first().click(); await pg.waitForTimeout(400);
    const toAcc = pg.url().endsWith('#/settings/account'); const form = !!(await pg.$('#acc #em'));
    await pg.click('.ui-back'); await pg.waitForTimeout(500);
    const backUrl = pg.url();
    await pg.click('#trctl'); await pg.waitForTimeout(300); const statGo = pg.url().endsWith('#/settings/account');
    await pg.goto(BASE + '#/settings/translate'); await pg.waitForTimeout(300); await pg.click('#ai-test'); await pg.waitForTimeout(800);
    const toast = await pg.textContent('#toast');
    const res = { tr, stat, gl, toAcc, form, backUrl, statGo, toast, calls: ai.calls.length };
    ok('T26 未登录：译文写「未登录，无法显示译文」像链接可点、有按下反馈；状态写「未登录，无法翻译」；释义写「未登录，无法显示释义」', tr.text === '未登录，无法显示译文' && tr.link && tr.press === 'row' && /underline/.test(tr.color) && stat === '未登录，无法翻译' && gl?.text === '未登录，无法显示释义' && gl.href === '#/settings/account' && errs.length === 0, JSON.stringify(res));
    ok('T26 点了打开账号登录页，返回回到原来的阅读页；测试连接提示「未登录，无法测试连接」；不发 AI 请求', toAcc && form && backUrl.endsWith('#/read/' + id) && statGo && /未登录，无法测试连接/.test(toast) && res.calls === 0, JSON.stringify(res));
    await ctx.close(); }
  // ---- T26b 已登录时显示不变 ----
  { const { ctx, pg, errs } = await fresh();
    await importText(pg, '今日はいい天気ですね。'); await pg.waitForSelector('.sent .t'); await pg.waitForTimeout(1500);
    const r = await pg.evaluate(() => ({ tr: document.querySelector('.sent .tr').textContent, link: !!document.querySelector('.login-link') }));
    ok('T26 已登录：译文照常显示，没有未登录提示', /^\[/.test(r.tr) && !r.link && errs.length === 0, JSON.stringify(r));
    await ctx.close(); }
  // ---- T27 #123：设置首页「从头开始（模拟刚安装）」只在 Demo 显示，确认后调用 reset ----
  { const { ctx, pg, errs } = await fresh();
    await pg.goto(BASE + '#/settings'); await pg.waitForTimeout(300); const prod = !!(await pg.$('#demo-reset'));
    await pg.evaluate(() => { window.__DEMO_ENV__ = { reset: () => { window.__resetN = (window.__resetN || 0) + 1; } }; location.hash = '#/settings/display'; });
    await pg.waitForTimeout(200); await pg.evaluate(() => { location.hash = '#/settings'; }); await pg.waitForTimeout(300);
    const text = await pg.textContent('#demo-reset').catch(() => ''); await pg.click('#demo-reset'); await pg.waitForTimeout(200);
    const n = await pg.evaluate(() => window.__resetN || 0);
    ok('T27 正式版没有「从头开始」；Demo 有，点按确认后调用 reset 一次', !prod && text === '从头开始（模拟刚安装）' && n === 1 && errs.length === 0, JSON.stringify({ prod, text, n }));
    await ctx.close(); }
  // ---- T28 设计走查（2026-12-17）：底部弹层、系统弹窗、状态栏、深色主按钮、图标、阅读页顶栏、空书架、文字 ----
  { const { ctx, pg, errs } = await fresh({ manualAsk: true }); const dialogs = []; pg.on('dialog', d => dialogs.push(d.message()));
    const r = {};
    await pg.goto(BASE + '#/'); await pg.waitForTimeout(300);
    r.empty = await pg.evaluate(() => { const e = document.querySelector('.empty2'); return e ? { h: e.querySelector('h2')?.textContent, svg: !!e.querySelector('svg'), btn: e.querySelector('a.btn')?.getAttribute('href') } : null; });
    r.bar = await pg.evaluate(() => document.querySelector('meta[name="theme-color"]').content);
    const id = await importText(pg, '今日はいい天気ですね。明日は雨です。', { title: '散歩' }); await pg.waitForSelector('.sent .t');
    r.read = await pg.evaluate(() => ({ back: !!document.querySelector('.rtools .ui-back'), close: /收起/.test(document.querySelector('.rtools').textContent), play: document.querySelector('#play').textContent.trim(), playSvg: !!document.querySelector('#play svg'),
      pdot: document.querySelectorAll('.sent .pdot svg').length > 0, emoji: /🔊|⋯/.test(document.querySelector('#sents').textContent), qRight: document.querySelector('#qbtn').getBoundingClientRect().left, statRight: document.querySelector('#rstat').getBoundingClientRect().right }));
    await pg.click('.rtools .ui-back'); await pg.waitForTimeout(400); r.backTo = pg.url().endsWith('#/');
    // 快速点两下 ⋯：只开一个弹层；弹层在底栏之上；书菜单顶部只写书名
    await pg.evaluate(() => { const b = document.querySelector('.book-row .more-btn'); b.click(); b.click(); }); await pg.waitForTimeout(500); // 同一瞬间连点两下
    r.sheets = await pg.evaluate(() => document.querySelectorAll('.ui-mask .rd-menu').length);
    r.title = await pg.textContent('.rd-menu .rd-title');
    r.tabCovered = await pg.evaluate(() => { const t = document.querySelector('#tabs a').getBoundingClientRect(); const e = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2); return !e.closest('#tabs'); });
    r.cancelVisible = await pg.evaluate(() => { const b = [...document.querySelectorAll('.rd-menu button')].find(x => x.textContent === '取消'); const rc = b.getBoundingClientRect(); const e = document.elementFromPoint(rc.left + rc.width / 2, rc.top + rc.height / 2); return e === b || b.contains(e); });
    // 返回键先关弹层，页面不动
    const before = pg.url(); await pg.goBack(); await pg.waitForTimeout(500);
    r.backClose = { open: await pg.evaluate(() => !!document.querySelector('.ui-mask:not(.ui-out) .rd-menu')), same: pg.url() === before };
    // 删除：App 自己的确认弹层，不用系统弹窗
    await pg.locator('.book-row .more-btn').first().click(); await pg.waitForTimeout(450); await pg.click('.rd-menu button:has-text("删除")'); await pg.waitForTimeout(500);
    r.ask = await pg.evaluate(() => ({ msg: document.querySelector('.rd-menu .rd-msg')?.textContent, ok: document.querySelector('.rd-menu [data-ok]')?.textContent }));
    await pg.click('.rd-menu [data-ok]'); await pg.waitForTimeout(500);
    r.deleted = !(await pg.$('.book-row'));
    // 换页时弹层一起关掉
    await importText(pg, 'Hello there. Bye now.'); await pg.waitForSelector('.sent .t');
    await pg.click('.sent[data-sid="0"] .smore'); await pg.waitForTimeout(400);
    await pg.evaluate(() => { location.hash = '#/import'; }); await pg.waitForTimeout(500);
    r.navClose = await pg.evaluate(() => !document.querySelector('.ui-mask:not(.ui-out)'));
    ok('T28 弹层：只开一层、在底栏之上、取消点得到、返回键先关、换页关闭；书菜单顶部只写书名；删除用 App 弹层、没有系统弹窗', r.sheets === 1 && r.title === '散歩' && r.tabCovered && r.cancelVisible && !r.backClose.open && r.backClose.same && /删除「散歩」/.test(r.ask.msg) && r.ask.ok === '删除' && r.deleted && r.navClose && dialogs.length === 0, JSON.stringify({ ...r, dialogs }));
    ok('T28 阅读页：左上返回回书架、没有「收起」、朗读胶囊带图标、句首播放点、没有 🔊 和 ⋯ 字符、状态不压 ☰；空书架插图 +「暂无书籍」+ 导入；状态栏浅色 #f5f5f7', r.read.back && !r.read.close && r.read.play === '朗读' && r.read.playSvg && r.read.pdot && !r.read.emoji && r.read.statRight <= r.read.qRight && r.backTo && r.empty?.h === '暂无书籍' && r.empty.svg && r.empty.btn === '#/import' && r.bar === '#f5f5f7', JSON.stringify(r));
    // 文字：翻译页改了立即生效、没有「保存」、「每本书用量上限」；声音页「音效音量」在第一行、叫「语速」；语音列表
    await pg.goto(BASE + '#/settings/translate'); await pg.waitForTimeout(300);
    await pg.selectOption('#trmode', 'manual'); await pg.waitForTimeout(100);
    const tp = await pg.evaluate(() => ({ save: !!document.querySelector('#rd-save'), saved: JSON.parse(localStorage.sd_settings).trMode, label: [...document.querySelectorAll('label')].some(l => l.textContent === '每本书用量上限（tokens）') }));
    await pg.goto(BASE + '#/settings/sound'); await pg.waitForTimeout(300);
    const sp = await pg.evaluate(() => ({ labels: [...document.querySelectorAll('#view .ui-slider-label, #view label')].map(l => l.textContent.trim()).filter(Boolean).slice(0, 3), voices: document.querySelector('#voices').textContent, selects: document.querySelectorAll('#voices select').length, noVoice: (document.querySelector('#voices').textContent.match(/无可用语音/g) || []).length }));
    ok('T28 翻译页改了立即生效、去掉保存、「每本书用量上限」；声音页音效音量在第一行、叫「语速」；没有语音时只写一行', !tp.save && tp.saved === 'manual' && tp.label && /音效音量/.test(sp.labels[0]) && sp.labels.some(l => /^语速/.test(l)) && !sp.labels.some(l => /朗读语速/.test(l)) && sp.noVoice === 0 && (sp.selects > 0 || sp.voices.trim() === '未找到可用语音') && errs.length === 0, JSON.stringify({ tp, sp }));
    // 深色：状态栏 #000000，主按钮黑字
    await pg.goto(BASE + '#/settings/display'); await pg.waitForTimeout(300); await pg.click('#ui-d-dark button[data-v="dark"]'); await pg.waitForTimeout(200);
    await pg.goto(BASE + '#/import'); await pg.waitForTimeout(300);
    const dk = await pg.evaluate(() => ({ bar: document.querySelector('meta[name="theme-color"]').content, go: getComputedStyle(document.querySelector('#go')).color }));
    ok('T28 深色：状态栏 #000000，主按钮黑字 #1c1c1e', dk.bar === '#000000' && dk.go === 'rgb(28, 28, 30)', JSON.stringify(dk));
    await ctx.close(); }
  // ---- T24 #91 按钮按下反馈：类型标注、开关整行可点、按下变化 ----
  { const { ctx, pg, errs } = await fresh();
    await pg.goto(BASE + '#/settings/sound'); await pg.waitForTimeout(300);
    const row = pg.locator('label[data-press="switch"]:has(#follow)'); const before = await pg.isChecked('#follow');
    const box = await row.boundingBox(); await pg.locator('label[data-press="switch"]:has(#follow) span').click(); await pg.waitForTimeout(200);
    const after = await pg.isChecked('#follow'); const saved = await pg.evaluate(() => JSON.parse(localStorage.sd_settings).follow);
    ok('T24 开关整行：点文字也能切换并保存，整行高度 ≥ 48px', before !== after && saved === after && box.height >= 48, JSON.stringify({ before, after, saved, h: box.height }));
    await pg.goto(BASE + '#/import'); await pg.waitForTimeout(300);
    const types = await pg.evaluate(() => ({ go: document.querySelector('#go')?.dataset.press, q: document.querySelector('#qbtn')?.dataset.press, file: document.querySelector('.filepick .btn')?.dataset.press }));
    await pg.goto(BASE + '#/settings'); await pg.waitForTimeout(300);
    types.row = await pg.evaluate(() => document.querySelector('.ui-setrow')?.dataset.press);
    types.tab = await pg.evaluate(() => [...document.querySelectorAll('#tabs a')].map(a => a.dataset.press).join());
    const el = await pg.locator('#qbtn').boundingBox(); await pg.mouse.move(el.x + el.width / 2, el.y + el.height / 2); await pg.mouse.down(); await pg.waitForTimeout(120);
    const pressed = await pg.evaluate(() => document.querySelector('#qbtn').classList.contains('is-pressed')); await pg.mouse.up();
    ok('T24 按钮类型：导入=主按钮、☰=图标、选择文件=次按钮、设置行=列表行；按住时有按下状态', types.go === 'primary' && types.q === 'icon' && types.file === 'secondary' && types.row === 'row' && types.tab === 'row,row,row' && pressed && errs.length === 0, JSON.stringify({ types, pressed, errs }));
    await ctx.close(); }
  // ---- T23 #84：Claude 截断重试、重试失败的用量；日语词典失败后重试；英语书不等日语词典 ----
  for (const mode of ['trunc', 'fail2']) {
    const { ctx, pg, st } = await fresh({ claude: 'claude-haiku-5-5' }); const bodies = [];
    st.aiRoute = async r => {
      const body = JSON.parse(r.request().postData()); bodies.push(body); const u = body.messages[0].content;
      const first = bodies.length % 2 === 1;
      if (first) return r.fulfill({ json: { content: [{ type: 'thinking', thinking: '' }, ...(mode === 'trunc' ? [{ type: 'text', text: '{"0": "[译]今日' }] : [])], stop_reason: 'max_tokens', usage: { input_tokens: 100, output_tokens: 16000 } } });
      if (mode === 'fail2') return r.fulfill({ status: 500, json: { error: { message: 'mock error' } } });
      const arr = JSON.parse(u.slice(u.lastIndexOf('\n') + 1));
      await r.fulfill({ json: { content: [{ type: 'text', text: JSON.stringify(Object.fromEntries(arr.map(([id, t]) => [id, '[译]' + t.slice(0, 6)]))) }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 } } });
    };
    const id = await importText(pg, '今日はいい天気ですね。明日も晴れるでしょう。', { mode: 'ondemand' }); await pg.waitForTimeout(mode === 'trunc' ? 1500 : 12000);
    const tr = await pg.textContent('.sent[data-sid="0"] .tr'); const bk = (await items(pg)).find(i => i.id === 'rb_' + id);
    const info = JSON.stringify({ n: bodies.length, max: bodies.map(b => b.max_tokens), tr, usage: bk?.data.usage });
    if (mode === 'trunc') ok('T23 R27-19 正文被截断（max_tokens）：加大上限重试一次并成功', bodies.length === 2 && bodies[1].max_tokens > bodies[0].max_tokens && /\[译\]/.test(tr), info);
    else ok('T23 R27-20 加大上限的重试失败：第一次用掉的 tokens 也计入本书用量', bodies.length >= 2 && (bk?.data.usage?.out || 0) >= 16000 * Math.ceil(bodies.length / 2), info);
    await ctx.close();
  }
  { const { ctx, pg, errs } = await fresh({ noSW: true, settings: { trMode: 'none' } }); let block = true, dictReq = 0;
    await ctx.route(/\/vendor\/kuromoji\/dict\//, r => { dictReq++; return block ? r.fulfill({ status: 503, body: 'x' }) : r.fallback(); });
    await importText(pg, '今日はいい天気ですね。', { mode: 'none' }); await pg.waitForTimeout(1200);
    const before = await pg.locator('.sent .t').count(); block = false;
    await pg.waitForTimeout(6000);
    const after = await pg.locator('.sent .t').count();
    ok('T23 日语词典下载失败后，屏幕上的句子自动重试一次并分好词（不用滑走或刷新）', dictReq > 0 && before === 0 && after > 0, JSON.stringify({ dictReq, before, after }));
    await ctx.close(); }
  { const { ctx, pg } = await fresh({ noSW: true, settings: { trMode: 'none' } }); let block = true;
    await ctx.route(/\/vendor\/kuromoji\/dict\//, r => block ? r.fulfill({ status: 503, body: 'x' }) : r.fallback());
    await importText(pg, '今日はいい天気ですね。', { mode: 'none' }); await pg.waitForTimeout(5500);
    const t = await pg.evaluate(() => { const e = document.querySelector('#toast'); return { text: e.textContent, tap: e.classList.contains('tap'), show: e.classList.contains('show') }; });
    block = false; await pg.click('#toast'); await pg.waitForTimeout(4000);
    const after = await pg.locator('.sent .t').count();
    ok('T23 自动重试仍失败：提示可点按重试，点按后分好词', t.tap && t.show && /日语词典加载失败，点按重试/.test(t.text) && after > 0, JSON.stringify({ t, after }));
    await ctx.close(); }
  { const { ctx, pg } = await fresh({ noSW: true, settings: { trMode: 'none' } }); let release; const gate = new Promise(r => { release = r; });
    await ctx.route(/\/vendor\/kuromoji\/dict\//, async r => { await gate; return r.fallback(); });
    await importText(pg, '今日はいい天気ですね。', { mode: 'none', title: 'ja' }); await pg.waitForTimeout(500);
    await importText(pg, 'The weather is nice today.', { mode: 'none', title: 'en' }); await pg.waitForTimeout(1500);
    const en = await pg.locator('.sent .t').count(); release();
    ok('T23 日语词典下载期间打开英语书：英语照常分词，不等词典', en > 0, 'en tokens=' + en);
    await ctx.close(); }
  // ---- T21 Claude：effort low、放宽 max_tokens、stop_reason 处理（只用模拟回答） ----
  for (const [model, mode] of [['claude-haiku-5-5', 'ok'], ['claude-sonnet-5-5', 'thinkfirst'], ['claude-opus-5-5', 'maxtok'], ['claude-haiku-5-5', 'refusal'], ['my-claude-custom', 'ok']]) {
    const { ctx, pg, st, errs } = await fresh({ claude: model }); const bodies = [];
    st.aiRoute = async r => {
      const body = JSON.parse(r.request().postData()); bodies.push(body); const u = body.messages[0].content;
      const empty = { content: [{ type: 'thinking', thinking: '' }], usage: { input_tokens: 100, output_tokens: body.max_tokens } };
      if (mode === 'maxtok' || (mode === 'thinkfirst' && bodies.length === 1)) return r.fulfill({ json: { ...empty, stop_reason: 'max_tokens' } });
      if (mode === 'refusal') return r.fulfill({ json: { content: [], stop_reason: 'refusal', usage: { input_tokens: 100, output_tokens: 0 } } });
      let out;
      if (u.includes('逐句翻译')) { const arr = JSON.parse(u.slice(u.lastIndexOf('\n') + 1)); out = Object.fromEntries(arr.map(([id, t]) => [id, '[译]' + t.slice(0, 6)])); }
      else out = { reading: 'よみ', pos: '名词', base: 'B', def: '[中文]释义', note: '' };
      await r.fulfill({ json: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 } } });
    };
    await importText(pg, '今日はいい天気ですね。明日も晴れるでしょう。', { mode: 'ondemand' }); await pg.waitForTimeout(mode === 'ok' || mode === 'thinkfirst' ? 1500 : 6000);
    const tr = await pg.textContent('.sent[data-sid="0"] .tr'); const title = await pg.getAttribute('#rstat', 'title') || '';
    const listed = model !== 'my-claude-custom';
    const effortOk = bodies.length > 0 && bodies.every(b => listed ? b.output_config?.effort === 'low' : !('output_config' in b));
    const info = JSON.stringify({ model, mode, n: bodies.length, max: bodies.map(b => b.max_tokens), eff: bodies.map(b => b.output_config?.effort || '-'), tr, title });
    if (mode === 'ok') {
      await pg.locator('.sent[data-sid="1"] .t').nth(0).click(); await pg.waitForTimeout(1000);
      const g = bodies.find(b => !b.messages[0].content.includes('逐句翻译'));
      ok(`T21 ${model}：${listed ? '带 effort low' : '自定义型号不带 effort'}，max_tokens 放宽（翻译 ≥16000、查词 ≥4000），译文和释义正常`, effortOk && bodies[0].max_tokens >= 16000 && g?.max_tokens >= 4000 && /\[译\]/.test(tr) && /释义/.test(await pg.textContent('.sent[data-sid="1"] .gl')) && errs.length === 0, info);
    } else if (mode === 'thinkfirst') {
      ok('T21 只返回思考（max_tokens）时自动加大上限重试一次并成功', effortOk && bodies.length === 2 && bodies[1].max_tokens > bodies[0].max_tokens && /\[译\]/.test(tr), info);
    } else if (mode === 'maxtok') {
      ok('T21 加大上限后仍超出：给明确提示，不再反复请求', effortOk && bodies.length === 2 && /长度上限/.test(title) && !/\[译\]/.test(tr), info);
    } else {
      ok('T21 拒绝（refusal）：给明确提示，不重试', effortOk && bodies.length === 1 && /拒绝/.test(title), info);
    }
    await ctx.close();
  }
  await browser.close();
  fs.writeFileSync(process.env.OUT || '/tmp/results.json', JSON.stringify(results, null, 1));
  console.log(`\n${results.filter(r => r.pass).length}/${results.length} passed`);
  process.exit(results.some(r => !r.pass) || !results.length ? 1 : 0); // 有失败时退出码非零（第四轮自审）
})().catch(e => { console.error(e); process.exit(1); });

// 第二轮审查（R17-01～07）的专项测试。运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/round2.test.cjs
// R07 另需旧版 main 放在同源的 /old/ 下（见 tests/run-all.sh 里的准备步骤），没有就记 NOT RUN。
const L = require('./lib.cjs');
const { record, newCtx, open, idb, login, sleep, it, rdAsk } = L;
const A = { email: 'a@test', pw: 'pw-aaaa' }, B = { email: 'b@test', pw: 'pw-bbbb' };
const AID = '11111111-1111-4111-8111-111111111111', BID = '22222222-2222-4222-8222-222222222222';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const tests = []; const T = (id, name, fn) => tests.push({ id, name, fn });
// 另一个标签：退出 A、登录 B（不刷新原页面）
async function switchToB(ctx) {
  const q = await open(ctx, 'root');
  await q.evaluate(() => window.__stores.root.logout());
  await login(q, B.email, B.pw); await sleep(2000);
  return q;
}
const bIds = async p => (await idb(p, api => Promise.all([api.all(), api.meta()]))).reduce((o, x, i) => (i ? (o.owner = x.owner) : (o.ids = x.map(y => y.id)), o), {});

T('R01-root', '刷题答题中另一标签换账号：旧会话作废，答题不写进新账号', async b => {
  const { ctx, st } = await newCtx(b);
  st.put(AID, { id: 'bank-x', kind: 'deck', data: { name: 'A题库' }, updated_at: 1 });
  st.put(AID, { id: 'proj-x', kind: 'deck', data: { name: 'A项目', project: true, sources: ['bank-x'] }, updated_at: 1 });
  for (let i = 0; i < 3; i++) st.put(AID, { id: 'cx' + i, kind: 'card', data: { type: 'choice', q: 'A的题目' + i, options: ['对', '错A', '错B', '错C'], answer: 0, deckId: 'bank-x', order: i }, updated_at: 1 });
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw);
  await p.goto(L.BASE + '#/project/proj-x'); await sleep(700); await p.click('#go'); await sleep(700);
  await switchToB(ctx); await sleep(1000);
  const still = await p.evaluate(() => location.hash === '#/study' && !!document.querySelector('.opt'));
  const shown = /A的题目/.test(await p.innerText('body'));
  await p.click('.opt', { timeout: 1500 }).catch(() => {}); await sleep(1500);
  const s = await bIds(p);
  await p.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(1500);
  const leak = s.ids.filter(x => /^p_cx|^s_proj-x/.test(x)).concat(st.rowsOf(BID).map(r => r.id).filter(x => /^p_cx|^s_proj-x/.test(x)));
  await ctx.close();
  return { ok: s.owner === BID && !still && !shown && !leak.length, info: { stillStudying: still, oldQuestionShown: shown, leak } };
});

T('R01-learn', '知万物练习中另一标签换账号：离开练习，答题不写进新账号', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'learn'); await login(p, A.email, A.pw, 'learn');
  await p.goto(L.BASE + 'learn/#/'); await sleep(700); await p.click('#demo'); await sleep(800);
  await p.goto(L.BASE + 'learn/#/c/lp-demo-boki3/lc_lp-demo-boki3_c1'); await sleep(800);
  await switchToB(ctx); await sleep(1000);
  const still = await p.evaluate(() => /\/c\//.test(location.hash) && !!document.querySelector('.opt'));
  await p.click('.opt', { timeout: 1500 }).catch(() => {}); await sleep(1500);
  const s = await bIds(p);
  const leak = s.ids.filter(x => /lp-demo/.test(x)).concat(st.rowsOf(BID).map(r => r.id).filter(x => /lp-demo/.test(x)));
  await ctx.close();
  return { ok: s.owner === BID && !still && !leak.length, info: { stillInChapter: still, leak } };
});

T('R01-reader', '书读阅读中另一标签换账号：离开阅读，位置/查词不写进新账号', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  const bk = 'eeeeeeeeeeee';
  await idb(p, (api, x) => api.put(x), [it('rb_' + bk, 'rb', { title: 'A的书', lang: 'en', n: 3, trMode: 'none', usage: {} }), it('rbt_' + bk, 'rbt', { s: [[0, 'Alpha text one.', 1], [1, 'Beta two.', 0], [2, 'Gamma three.', 0]], nx: 3, v: 0 })]);
  await p.goto(L.BASE + 'reader/#/'); await p.reload(); await sleep(700);
  await p.goto(L.BASE + 'reader/#/read/' + bk); await sleep(1500);
  await switchToB(ctx); await sleep(1000);
  const still = await p.evaluate(() => /#\/read\//.test(location.hash) && /Alpha/.test(document.body.innerText));
  await p.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
  await sleep(1000);
  const s = await bIds(p);
  const leak = s.ids.filter(x => x.includes(bk));
  await ctx.close();
  return { ok: s.owner === BID && !still && !leak.length, info: { stillReading: still, leak } };
});

T('R01-wordgo', '单词go 背词中另一标签换账号：离开背词，进度不写进新账号', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root');
  await p.evaluate(() => localStorage.setItem('wg_settings', JSON.stringify({ keyMode: 'off' })));
  await login(p, A.email, A.pw);
  await idb(p, (api, x) => api.put(x), [it('wgt_en', 'wgt', { est: 3000, lo: 2500, hi: 3500, bands: [], yes: [], no: [], verified: [], quality: 'ok', at: Date.now() })]);
  const w = await open(ctx, 'wordgo', '#/learn'); const Q = '#qbox button.opt, #qbox button[data-g], #qbox button.reveal, #st-next, #too-easy';
  await w.waitForSelector(Q, { timeout: 30000 }).catch(() => {});
  const before = await w.evaluate(q => !!document.querySelector(q), Q);
  const view0 = before ? '' : (await w.innerText('body')).slice(0, 160).replace(/\s+/g, ' ');
  await switchToB(ctx); await sleep(1500);
  const still = await w.evaluate(q => location.hash === '#/learn' && !!document.querySelector(q), Q);
  await w.click(Q, { timeout: 1500 }).catch(() => {}); await sleep(1500);
  const s = await bIds(w);
  const leak = s.ids.filter(x => /^wgw_|^wgt_/.test(x));
  await ctx.close();
  return { ok: before && s.owner === BID && !still && !leak.length, info: { hadCard: before, stillLearning: still, leak, view0 } };
});

T('R03', '书读导入中（确认框打开时）另一标签换账号：导入作废，新账号收不到', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  st.aiKey(A.email, 'openai', 'sk-test-server'); // AI 密钥在服务器上（shared/ai.js）
  await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('sd_settings') || '{}'); s.target = 'zh'; localStorage.setItem('sd_settings', JSON.stringify(s)); });
  await p.reload(); await sleep(800);
  await p.goto(L.BASE + 'reader/#/import'); await sleep(600);
  const text = Array.from({ length: 400 }, (_, i) => `This is imported sentence number ${i} from account A only.`).join(' ');
  await p.fill('#paste', text); await p.selectOption('#lang', 'en'); await p.selectOption('#trmode', 'full');
  let switched = null;
  // 全文翻译的确认是 App 自己的底部弹层（书读 2026-12-17 设计走查 2）：弹层开着时另一标签换账号，再点「继续」
  await p.click('#go'); await rdAsk(p, 'accept', null, async () => { switched = switchToB(ctx); await switched; await sleep(1500); }); if (switched) await switched; await sleep(4000);
  const s = await bIds(p);
  const books = (await idb(p, api => api.all())).filter(x => x.kind === 'rb' || x.kind === 'rbt').map(x => x.id);
  await p.evaluate(() => window.__stores.reader.syncNow()).catch(() => {}); await sleep(1500);
  const up = st.rowsOf(BID).filter(r => r.kind === 'rb' || r.kind === 'rbt').map(r => r.id);
  const after = (await p.innerText('body').catch(() => '')).slice(0, 120).replace(/\s+/g, ' ');
  await ctx.close();
  return { ok: !!switched && s.owner === BID && !books.length && !up.length, info: { dialog: !!switched, owner: s.owner, localBooksUnderB: books, uploadedUnderB: up, after } };
});

T('R04', '服务端拒绝较旧写入时，客户端不标为同步成功，改用云端权威版本', async b => {
  const { ctx, st } = await newCtx(b);
  st.versionGuard = true;
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw);
  // 本机改了一条（时间 t），上传前另一台设备刚写了较新的版本（t+60s）→ 服务端触发器丢弃本机这次写入
  const t = Date.now();
  await idb(p, (api, x) => api.put([x]), it('conf_x', 'conf', { v: 'local-older' }, { updated_at: t }));
  st.beforeUpsert = async (uid) => { st.put(uid, { id: 'conf_x', kind: 'conf', data: { v: 'server-newer' }, updated_at: t + 60000 }); };
  await p.reload(); await sleep(2500); // 重新打开时自动同步：拉取（没有新东西）→ 上传被拒

  const loc = (await idb(p, api => api.all())).find(x => x.id === 'conf_x');
  const srv = st.rowsOf(AID).find(r => r.id === 'conf_x');
  await ctx.close();
  return { ok: srv.data.v === 'server-newer' && loc.data.v === 'server-newer' && !loc.dirty, info: { server: srv.data.v, local: loc.data.v, localDirty: loc.dirty } };
});

T('R07', '旧版 main 与新版同时/先后打开：旧版不能再上传（本机文章不泄露）', async b => {
  const has = await fetch(L.BASE + 'old/app.js', { method: 'HEAD' }).then(r => r.ok).catch(() => false);
  if (!has) return { status: 'NOT RUN', info: '没有 /old/（旧版 main 副本）' };
  const { ctx, st } = await newCtx(b);
  const n = await open(ctx, 'root'); await login(n, A.email, A.pw);
  await idb(n, (api, x) => api.put(x), [it('rb_ffffffffffff', 'rb', { title: '本机书', localOnly: true }), it('rbt_ffffffffffff', 'rbt', { s: [[0, 'SECRET-OLD', 1]] })]);
  await n.reload(); await sleep(1500);
  const o = await ctx.newPage(); await o.goto(L.BASE + 'old/#/settings'); await sleep(2500);
  await o.click('#sync').catch(() => {}); await sleep(2500);
  const leaked = st.uploads().filter(x => /ffffffffffff/.test(x.id)).map(x => x.id);
  const oldText = (await o.innerText('body')).slice(0, 120).replace(/\s+/g, ' ');
  await ctx.close();
  return { ok: !leaked.length, info: { leaked, oldPage: oldText } };
});

T('R07b', '旧版页面先开着、再打开新版：新版提示关掉旧页面，旧页面关掉后自动继续', async b => {
  const has = await fetch(L.BASE + 'old/app.js', { method: 'HEAD' }).then(r => r.ok).catch(() => false);
  if (!has) return { status: 'NOT RUN', info: '没有 /old/（旧版 main 副本）' };
  const { ctx } = await newCtx(b);
  const o = await ctx.newPage(); await o.goto(L.BASE + 'old/'); await sleep(2000);
  const n = await ctx.newPage(); await n.goto(L.BASE); await sleep(2500);
  const warned = /旧版本的刷题\/学习页面还开着/.test(await n.innerText('body'));
  await o.close(); await sleep(2500);
  const after = await n.evaluate(() => ({ warn: /旧版本的刷题\/学习页面还开着/.test(document.body.innerText), ready: !!window.__stores?.root?.ready, v: new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { r(q.result.version); q.result.close(); }; }) }));
  after.v = await n.evaluate(() => new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { r(q.result.version); q.result.close(); }; }));
  await ctx.close();
  return { ok: warned && !after.warn && after.ready && after.v === 2, info: { warned, after } };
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

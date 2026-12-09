// 四 App 联合测试（Playwright + 假 Supabase）。运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/apps.test.cjs
// 环境变量 ONLY=IT08,IT06 只跑部分；OUT=结果 JSON 路径
const L = require('./lib.cjs');
const { record, newCtx, open, idb, login, clickSync, sleep, it } = L;
const A = { email: 'a@test', pw: 'pw-aaaa' }, B = { email: 'b@test', pw: 'pw-bbbb' };
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const tests = [];
const T = (id, name, fn) => tests.push({ id, name, fn });
const ids = st => new Set(st.uploads().map(r => r.id));
const AID = '11111111-1111-4111-8111-111111111111', BID = '22222222-2222-4222-8222-222222222222';
const LB = 'aaaaaaaaaaaa', NB = 'bbbbbbbbbbbb', OB = 'cccccccccccc', DB = 'dddddddddddd';
const PRIVATE = ['rb_' + LB, 'rbt_' + LB, `rbx_${LB}_zh_0`, `rbg_${LB}_zh_0_0`, 'rbp_' + LB, `rbx_${OB}_zh_0`, `rbx_${DB}_zh_0`, 'rb_' + DB];
const seedBooks = now => [
  it('rb_' + LB, 'rb', { title: '秘密书', lang: 'ja', n: 1, localOnly: true, usage: {} }),
  it('rbt_' + LB, 'rbt', { s: [[0, '機密本文SECRET-TEXT', 1]], nx: 1, v: 0 }),
  it(`rbx_${LB}_zh_0`, 'rbx', { t: '机密译文SECRET-TR', h: 'x' }),
  it(`rbg_${LB}_zh_0_0`, 'rbg', { w: '機密', def: 'SECRET-GLOSS' }),
  it('rbp_' + LB, 'rbp', { sid: 0, idx: 0 }),
  it(`rbx_${OB}_zh_0`, 'rbx', { t: '孤立子记录SECRET-ORPHAN' }),            // 父记录不存在
  it('rb_' + DB, 'rb', {}, { deleted: true, local: true }),                  // 已删除的本机书（删除标记）
  it(`rbx_${DB}_zh_0`, 'rbx', { t: '删除后的子记录SECRET-DEL' }),
  it('rb_' + NB, 'rb', { title: '普通书', lang: 'ja', n: 1, localOnly: false, usage: {} }),
  it('rbt_' + NB, 'rbt', { s: [[0, '普通本文', 1]], nx: 1, v: 0 }),
];

// IT01 四入口冷启动、刷新、离线启动无模块错误
T('IT01', '四入口启动/刷新/离线启动无 JS 模块错误', async b => {
  const { ctx, st } = await newCtx(b); const out = {};
  for (const app of Object.keys(L.APPS)) { const p = await open(ctx, app); await p.reload(); await sleep(500); await p.close(); }
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw); await p.close();
  for (const app of Object.keys(L.APPS)) { const p = await open(ctx, app); out[app] = (await p.innerText('body')).length > 20; await p.close(); }
  st.offline = true;
  for (const app of Object.keys(L.APPS)) { const p = await open(ctx, app); await p.reload(); await sleep(800); out[app + '-offline'] = (await p.innerText('body')).length > 20; await p.close(); }
  const errs = ctx.errors.filter(e => /module|import|export|SyntaxError|ReferenceError|TypeError/i.test(e));
  await ctx.close();
  return { ok: !errs.length && Object.values(out).every(Boolean), info: errs.length ? errs.slice(0, 3) : out };
});

// IT08 本机专属文章：在四个 App 各自同步，出站数据里没有正文、译文、查词、位置、孤立子记录
for (const app of Object.keys(L.APPS)) T('IT08-' + app, `本机文章在「${app}」触发同步不上传`, async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, app); await login(p, A.email, A.pw, app);
  await idb(p, (api, list) => api.put(list), seedBooks());
  await p.reload(); await sleep(800);
  await clickSync(p); await sleep(1500);
  const up = ids(st); const leaked = PRIVATE.filter(x => up.has(x));
  const body = JSON.stringify(st.log.map(x => x.body)); const secret = /SECRET/.test(body);
  const normal = up.has('rb_' + NB);
  await ctx.close();
  return { ok: !leaked.length && !secret && normal, info: { leaked, secretInPayload: secret, normalBookUploaded: normal } };
});

// IT06 两种旧暂存键迁移：stash_<账号> / stash_anon（书读旧版）与 stash:<账号> 混合
T('IT06', '旧暂存键 stash_<账号>/stash_anon 迁移无损、归属正确、可重复', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root');
  const t0 = Date.now() - 100000;
  await idb(p, (api, a) => Promise.all([
    api.put([a.bItem]),
    api.setMeta({ owner: a.BID, ['stash_' + a.AID]: [a.aOld, a.aDel], stash_anon: [a.anon], ['stash:' + a.AID]: [a.aNew] }),
  ]), { AID, BID, bItem: it('b-item', 'deck', { name: 'B未上传' }), aOld: it('a-1', 'deck', { name: 'A旧' }, { updated_at: t0 }), aNew: it('a-1', 'deck', { name: 'A新' }, { updated_at: t0 + 5000 }), aDel: it('a-2', 'deck', {}, { deleted: true, updated_at: t0 }), anon: it('anon-1', 'deck', { name: '匿名记录' }) });
  await login(p, A.email, A.pw); await sleep(2500);
  const m = await idb(p, api => api.meta());
  const rows = Object.fromEntries(st.rowsOf(AID).map(r => [r.id, r]));
  const legacyLeft = Object.keys(m).filter(k => /^stash_/.test(k));
  const unclaimed = (m['stash:unclaimed'] || []).map(x => x.id);
  const bStash = (m['stash:' + BID] || []).map(x => x.id);
  const info = { legacyLeft, a1: rows['a-1']?.data?.name, a2deleted: rows['a-2']?.deleted, anonUploadedToA: !!rows['anon-1'], unclaimed, bStash, bLeakToA: !!rows['b-item'] };
  // 再开一次（迁移重复执行）不重复、不丢
  await p.reload(); await sleep(1500);
  const m2 = await idb(p, api => api.meta());
  info.unclaimed2 = (m2['stash:unclaimed'] || []).map(x => x.id);
  await ctx.close();
  const ok = !legacyLeft.length && info.a1 === 'A新' && info.a2deleted === true && !info.anonUploadedToA && unclaimed.includes('anon-1') && bStash.includes('b-item') && !info.bLeakToA && info.unclaimed2.length === unclaimed.length;
  return { ok, info };
});

// IT03 A 退出、B 登录（四 App 同时打开）
T('IT03', 'A 退出、B 登录：四 App 无 A 数据显示、写入或上传到 B', async b => {
  const { ctx, st } = await newCtx(b);
  st.put(AID, { id: 'proj-a', kind: 'deck', data: { name: 'A的私有项目', project: true, sources: [] }, updated_at: Date.now() });
  st.put(AID, { id: 'rb_' + NB, kind: 'rb', data: { title: 'A的私有书', lang: 'ja', n: 1 }, updated_at: Date.now() });
  const root = await open(ctx, 'root'); await login(root, A.email, A.pw);
  const pages = { learn: await open(ctx, 'learn'), reader: await open(ctx, 'reader'), wordgo: await open(ctx, 'wordgo') };
  await root.goto(L.BASE + '#/settings'); await sleep(600);
  await idb(root, (api, x) => api.put([x]), it('a-dirty', 'deck', { name: 'A没上传' }));
  st.offline = true; // 让 A 的待上传记录来不及上传
  await root.click('#logout'); await sleep(2500);
  st.offline = false;
  const left = (await idb(root, api => api.all())).map(x => x.id);
  const aVisible = [];
  for (const [n, p] of Object.entries({ root, ...pages })) { await p.goto(p.url().replace(/#.*$/, '') + '#/'); await sleep(700); if (/A的私有/.test(await p.innerText('body'))) aVisible.push(n); }
  await login(root, B.email, B.pw); await sleep(2500);
  for (const [n, p] of Object.entries(pages)) { await p.goto(p.url().replace(/#.*$/, '') + '#/'); await sleep(700); if (/A的私有/.test(await p.innerText('body'))) aVisible.push(n + '-afterB'); }
  const bRows = st.rowsOf(BID).map(r => r.id);
  const m = await idb(root, api => api.meta());
  const kept = (m['stash:' + AID] || []).map(x => x.id);
  await ctx.close();
  const aInLocal = left.filter(x => ['proj-a', 'rb_' + NB, 'a-dirty'].includes(x));
  return { ok: !aInLocal.length && !aVisible.length && !bRows.some(x => ['proj-a', 'a-dirty', 'rb_' + NB].includes(x)) && kept.includes('a-dirty'), info: { aInLocalAfterLogout: aInLocal, aVisible, bRows, aStashKept: kept } };
});

// IT04 会话丢失/过期（没走退出流程）时，不显示上一账号的数据
T('IT04', '会话丢失/过期：不显示上一账号数据（安全阻断）', async b => {
  const { ctx, st } = await newCtx(b);
  st.put(AID, { id: 'proj-a', kind: 'deck', data: { name: 'A的私有项目', project: true, sources: [] }, updated_at: Date.now() });
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw); await p.goto(L.BASE + '#/'); await sleep(800);
  const before = /A的私有项目/.test(await p.innerText('body'));
  await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (/^sb-.*auth-token/.test(k)) localStorage.removeItem(k); });
  const shown = [];
  for (const app of Object.keys(L.APPS)) { const q = await open(ctx, app, '#/'); await sleep(800); if (/A的私有项目/.test(await q.innerText('body'))) shown.push(app); await q.close(); }
  await ctx.close();
  return { ok: before && !shown.length, info: { visibleWhenLoggedIn: before, shownWithoutSession: shown } };
});

// IT11 1000+ 条同一 server_ts 的记录跨页拉取不漏
for (const app of ['root', 'learn', 'wordgo', 'reader']) T('IT11-' + app, `1500 条同时间戳记录分页拉取（${app}）`, async b => {
  const { ctx, st } = await newCtx(b);
  st.fixedTs = '2026-02-01T00:00:00.000000+00:00';
  for (let i = 0; i < 1500; i++) st.put(AID, { id: 'c' + String(i).padStart(4, '0'), kind: 'card', data: { deckId: 'bulk', q: 'q' + i }, updated_at: 1 });
  st.fixedTs = null;
  const p = await open(ctx, app); await login(p, A.email, A.pw, app); await sleep(3000);
  const n = (await idb(p, api => api.all())).filter(x => /^c\d{4}$/.test(x.id)).length;
  // 再同步一次（游标重放幂等）
  await clickSync(p); const n2 = (await idb(p, api => api.all())).filter(x => /^c\d{4}$/.test(x.id)).length;
  await ctx.close();
  return { ok: n === 1500 && n2 === 1500, info: { pulled: n, afterResync: n2 } };
});

// IT13 上传中退出并换账号：没有错账号上传，旧回调作废，A 的记录不丢
T('IT13', '上传中退出/换账号：无错账号上传、A 记录不丢', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw);
  await idb(p, (api, list) => api.put(list), Array.from({ length: 30 }, (_, i) => it('up-' + i, 'deck', { name: 'A待上传' + i })));
  await p.reload(); await sleep(500);
  st.upsertDelay = 2500;
  await p.goto(L.BASE + '#/settings'); await sleep(500);
  const sync = p.click('#sync'); await sleep(300);
  await p.click('#logout').catch(() => {}); await sleep(300);
  st.upsertDelay = 0;
  await login(p, B.email, B.pw); await sleep(3500);
  const bRows = st.rowsOf(BID).filter(r => /^up-/.test(r.id)).length;
  const aRows = st.rowsOf(AID).filter(r => /^up-/.test(r.id)).length;
  const m = await idb(p, api => api.meta());
  const kept = (m['stash:' + AID] || []).filter(x => /^up-/.test(x.id)).length;
  await ctx.close();
  return { ok: bRows === 0 && aRows + kept >= 30, info: { uploadedUnderB: bRows, uploadedUnderA: aRows, keptForA: kept } };
});

(async () => {
  const b = await L.chromium.launch();
  for (const t of tests) {
    if (ONLY.length && !ONLY.some(o => t.id.startsWith(o))) continue;
    try { const r = await t.fn(b); record(t.id, t.name, r.ok ? 'PASS' : 'FAIL', r.info); }
    catch (e) { record(t.id, t.name, 'FAIL', 'exception: ' + (e.message || e).split('\n')[0]); }
  }
  await b.close();
  const s = L.summary(); console.log('SUMMARY', JSON.stringify(s));
  if (process.env.OUT) require('fs').writeFileSync(process.env.OUT, JSON.stringify({ at: new Date().toISOString(), summary: s, results: L.results }, null, 1));
  process.exit(s.FAIL ? 1 : 0);
})();

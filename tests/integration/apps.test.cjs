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
  // 页面已显示内容（不是空白，也不是一直「正在加载」）；单词go 去掉标题栏后首页文字较少，所以不再用固定字数判断
  const shown = async p => { const t = (await p.innerText('body')).trim(); return t.length > 12 && !/^正在加载/.test(t); };
  for (const app of Object.keys(L.APPS)) { const p = await open(ctx, app); out[app] = await shown(p); await p.close(); }
  st.offline = true;
  for (const app of Object.keys(L.APPS)) { const p = await open(ctx, app); await p.reload(); await sleep(800); out[app + '-offline'] = await shown(p); await p.close(); }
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
  await root.click('#logout');
  await root.waitForSelector('#login', { timeout: 25000 }).catch(() => {}); await sleep(800); // 等退出流程走完（没网时先尝试上传，最多 8 秒）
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


// IT24 原刷题主流程：登录 → 拉取题库 → 刷题答错 → 错题本 → 移出 → 同步上传 → 导出备份
T('IT24', '原刷题主流程（登录、刷题、错题、移出、同步、导出）无回归', async b => {
  const { ctx, st } = await newCtx(b);
  st.put(AID, { id: 'bank-x', kind: 'deck', data: { name: '测试题库' }, updated_at: 1 });
  st.put(AID, { id: 'proj-x', kind: 'deck', data: { name: '测试项目', project: true, sources: ['bank-x'] }, updated_at: 1 });
  for (let i = 0; i < 3; i++) st.put(AID, { id: 'cx' + i, kind: 'card', data: { type: 'choice', q: '题目' + i, options: ['对', '错A', '错B', '错C'], answer: 0, deckId: 'bank-x', order: i }, updated_at: 1 });
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw);
  await p.goto(L.BASE + '#/project/proj-x'); await sleep(800);
  await p.click('#go'); await sleep(800);
  await p.click('.opt:not([data-i="0"])'); await sleep(800);
  const prog = await idb(p, api => api.all().then(l => l.filter(x => x.kind === 'prog')));
  await p.goto(L.BASE + '#/wrong'); await sleep(800);
  await p.click('[data-wg] .group-head').catch(() => {}); await sleep(500); // 展开题库分组
  const inWrong = /题目/.test(await p.innerText('body'));
  await p.click('[data-out]').catch(() => {}); await sleep(500);
  const prog2 = await idb(p, api => api.all().then(l => l.filter(x => x.kind === 'prog')));
  await clickSync(p);
  const up = st.rowsOf(AID).filter(r => r.kind === 'prog');
  await p.goto(L.BASE + '#/settings'); await sleep(500);
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }).catch(() => null), p.click('#export')]);
  await ctx.close();
  const ok = prog.length === 1 && prog[0].data.inBook && inWrong && prog2[0]?.data.inBook === false && up.length === 1 && up[0].data.inBook === false && !!dl;
  return { ok, info: { prog: prog.length, inWrong, removed: prog2[0]?.data.inBook === false, uploaded: up.length, download: !!dl } };
});

// IT02 + IT16 共享单词本：书读加词 → 单词go 能用 → 刷题单词本能看；本机文章的原句不进单词本、不上传
T('IT02/IT16', 'A 登录后共享单词本互通；本机文章原句不进单词本', async b => {
  const { ctx, st } = await newCtx(b);
  const r = await open(ctx, 'reader'); await login(r, A.email, A.pw, 'reader');
  await idb(r, (api, list) => api.put(list), seedBooks());
  await r.goto(L.BASE + 'reader/#/'); await r.reload(); await sleep(1000);
  const res = await r.evaluate(async ([LB, NB]) => {
    const S = window.__shudu; const out = {};
    S.reader.id = LB; S.addVocab({ t: '機密', start: 0 }, { def: '秘密', base: '機密' }, '機密本文SECRET-SENTENCE', null);
    S.reader.id = NB; S.addVocab({ t: '普通', start: 0 }, { def: '一般', base: '普通' }, '普通的例句', null);
    await new Promise(r => setTimeout(r, 300));
    const it1 = S.items.get('vocab_' + encodeURIComponent('機密')), it2 = S.items.get('vocab_' + encodeURIComponent('普通'));
    return { privNote: it1?.data.note ?? null, normNote: it2?.data.note ?? null };
  }, [LB, NB]);
  await clickSync(r);
  const up = st.uploads().filter(x => /^vocab_/.test(x.id));
  const secret = /SECRET-SENTENCE/.test(JSON.stringify(st.log.map(x => x.body)));
  const w = await open(ctx, 'wordgo', '#/books'); await sleep(1500);
  const wgText = await w.innerText('body'); const wg = /機密/.test(wgText) && /普通/.test(wgText); // 单词go 的「单词本」tab 直接列出共用单词本里的词
  const root = await open(ctx, 'root', '#/vocabulary'); await sleep(1000);
  const rt = await root.innerText('body');
  await ctx.close();
  const ok = res.privNote === null && res.normNote === '普通的例句' && up.length === 2 && !secret && wg && /機密/.test(rt) && /普通/.test(rt);
  return { ok, info: { ...res, uploadedVocab: up.length, secretInPayload: secret, wordgoShowsBook: wg, rootShows: /機密/.test(rt) && /普通/.test(rt) } };
});

// IT07 写入被拒绝要提示：别的标签换了账号后，旧页面的修改不保存，并提示
T('IT07', '换账号后旧页面写入被拒绝并提示，不显示保存成功', async b => {
  const { ctx, st } = await newCtx(b);
  const p1 = await open(ctx, 'root'); await login(p1, A.email, A.pw);
  const p2 = await open(ctx, 'learn');
  // 让 p2 的广播晚到：直接在 p2 里拿旧 ctx 写
  const ctxA = await p2.evaluate(() => window.__stores.learn.ctx());
  await p1.evaluate(() => window.__stores.root.logout());
  await login(p1, B.email, B.pw); await sleep(1500);
  const r = await p2.evaluate(async c => { const S = window.__stores.learn; const its = S.putMany([{ kind: 'lp', id: 'lp-late', data: { name: '迟到的写入' } }], { ctx: c }); const ok = await its.saved; return { ok, toast: document.querySelector('#toast')?.textContent || '' }; }, ctxA);
  await sleep(500);
  const all = await idb(p1, api => api.all());
  const m = await idb(p1, api => api.meta());
  await ctx.close();
  return { ok: r.ok === false && /没有保存|账号/.test(r.toast) && !all.some(x => x.id === 'lp-late') && !st.rowsOf(BID).some(x => x.id === 'lp-late'), info: { ...r, owner: m.owner === BID } };
});

// IT10 两个标签同时同步：不并行上传（锁），拿不到锁的稍后自动重试，不静默丢
T('IT10', '两标签同时同步：不并行写云端，拿不到锁的自动重试', async b => {
  const { ctx, st } = await newCtx(b);
  const p1 = await open(ctx, 'root'); await login(p1, A.email, A.pw);
  const p2 = await open(ctx, 'wordgo');
  await idb(p1, (api, list) => api.put(list), Array.from({ length: 450 }, (_, i) => it('lk' + i, 'deck', { name: 'x' + i })));
  st.upsertDelay = 800;
  await Promise.all([p1.evaluate(() => window.__stores.root.syncNow(true)), p2.evaluate(() => window.__stores.wordgo.syncNow(true))]);
  await sleep(9000);
  st.upsertDelay = 0;
  // 检查 upsert 请求在时间上没有重叠（假服务端记录了开始时间；每个请求至少 800ms）
  const ups = st.log.filter(x => x.method === 'POST' && x.path.startsWith('/rest/v1/items')).map(x => x.at).sort((a, b) => a - b);
  let overlap = 0; for (let i = 1; i < ups.length; i++) if (ups[i] - ups[i - 1] < 700) overlap++;
  const rows = st.rowsOf(AID).filter(r => /^lk\d+$/.test(r.id)).length;
  const left = (await idb(p1, api => api.all())).filter(x => /^lk/.test(x.id) && x.dirty).length;
  await ctx.close();
  return { ok: overlap === 0 && rows === 450 && left === 0, info: { requests: ups.length, overlap, uploaded: rows, stillDirty: left } };
});

// IT21 AI：书读「只看原文」、单词go「不用 AI」时不发任何 AI 请求；首页不发请求
T('IT21', 'AI 关闭时零请求，首页零请求', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root');
  await p.evaluate(() => { localStorage.setItem('wg_settings', JSON.stringify({ keyMode: 'off' })); localStorage.setItem('sd_settings', JSON.stringify({ aiOn: false, trMode: 'none', keys: { openai: 'sk-test' } })); localStorage.setItem('sc_settings', JSON.stringify({ keys: { openai: 'sk-test', claude: 'sk-ant-test' } })); });
  await idb(p, (api, list) => api.put(list), seedBooks());
  for (const app of Object.keys(L.APPS)) { const q = await open(ctx, app); await sleep(800); await q.close(); }
  const r = await open(ctx, 'reader', '#/read/' + NB); await sleep(2500);
  const w = await open(ctx, 'wordgo', '#/learn'); await sleep(2500);
  const ai = st.log.filter(x => /^AI /.test(x.path)); // 浏览器直连服务商
  const proxy = st.ai.proxyCalls || 0;                 // 经云端代理（shared/ai.js）
  await ctx.close();
  return { ok: ai.length === 0 && proxy === 0, info: { aiRequests: ai.length, proxyCalls: proxy } };
});

// IT22 四个 App 各自安装 Service Worker、断网能打开、互不删除缓存
T('IT22', '四 App 独立 PWA 缓存：断网可打开、互不删除', async b => {
  const { ctx, st } = await newCtx(b, { sw: true });
  const pages = {};
  for (const app of Object.keys(L.APPS)) { const p = await open(ctx, app); await p.evaluate(() => navigator.serviceWorker.ready).catch(() => {}); await sleep(1500); pages[app] = p; }
  // 再访问一次，让 SW 接管后缓存模块
  for (const p of Object.values(pages)) { await p.reload(); await sleep(1200); }
  const keys = await pages.root.evaluate(() => caches.keys());
  await ctx.setOffline(true);
  const off = {};
  for (const [app, p] of Object.entries(pages)) { await p.reload().catch(() => {}); await sleep(1500); { const t = (await p.innerText('body').catch(() => '')).trim(); off[app] = t.length > 12 && !/^正在加载/.test(t) && !t.includes('启动失败'); } }
  await ctx.setOffline(false);
  const keys2 = await pages.root.evaluate(() => caches.keys());
  const errs = ctx.errors.filter(e => /module|import|SyntaxError|版本不一致/.test(e));
  await ctx.close();
  const need = ['study-cards-v', 'zhiwanwu-', 'shudu-', 'wordgo-1']; // 按前缀检查，各 App 改版本号不用改这里
  const has = (ks, k) => ks.some(x => x.startsWith(k));
  return { ok: need.every(k => has(keys, k) && has(keys2, k)) && Object.values(off).every(Boolean) && !errs.length, info: { caches: keys2, offline: off, errs: errs.slice(0, 2) } };
});

// IT27 刷题禁用浏览器下拉刷新（Issue #31）：html 和 body 的 overscroll-behavior-y 为 none；页面本身和页面里的横向滚动区仍能滚动
T('IT27', '刷题各页禁用下拉刷新，页面内滚动正常', async b => {
  const { ctx } = await newCtx(b);
  const p = await open(ctx, 'root'); await p.setViewportSize({ width: 390, height: 500 }); await login(p, A.email, A.pw);
  const seen = {};
  for (const h of ['#/', '#/banks', '#/wrong', '#/settings']) {
    await p.goto(L.BASE + h); await sleep(500);
    seen[h] = await p.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorY, getComputedStyle(document.body).overscrollBehaviorY].join('/'));
  }
  // 设置页比一屏长：页面本身要能往下滚
  const scrolled = await p.evaluate(async () => { const max = document.documentElement.scrollHeight - innerHeight; scrollTo(0, max); await new Promise(r => setTimeout(r, 200)); return { max, y: Math.round(scrollY) }; });
  // 页面里的滚动区（溢出的 pre.fmt 用 overflow-x:auto）不受影响
  const inner = await p.evaluate(async () => {
    const pre = document.createElement('pre'); pre.className = 'fmt'; pre.style.width = '200px'; pre.textContent = 'x'.repeat(400); document.querySelector('#view').appendChild(pre);
    pre.scrollLeft = 120; await new Promise(r => setTimeout(r, 100)); const x = pre.scrollLeft; pre.remove(); return x;
  });
  await ctx.close();
  const okStyle = Object.values(seen).every(v => v === 'none/none');
  return { ok: okStyle && scrolled.max > 50 && scrolled.y >= scrolled.max - 2 && inner === 120, info: JSON.stringify({ seen, scrolled, inner }) };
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

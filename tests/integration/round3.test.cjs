// 第三轮审查（R3-01）的专项测试：弹窗、延迟保存等异步操作跨账号。运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/round3.test.cjs
// 断言范围：页面（DOM）+ 本机 IndexedDB + 出站请求 + 假云端。
const L = require('./lib.cjs');
const { record, newCtx, open, idb, login, sleep } = L;
const A = { email: 'a@test', pw: 'pw-aaaa' }, B = { email: 'b@test', pw: 'pw-bbbb' };
const AID = '11111111-1111-4111-8111-111111111111', BID = '22222222-2222-4222-8222-222222222222';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const tests = []; const T = (id, name, fn) => tests.push({ id, name, fn });
const SECRET = 'A_PRIVATE_' + Math.random().toString(36).slice(2, 8);

// 另一个标签切换账号的几种方式
const SWITCH = {
  'A→B': async q => { await q.evaluate(() => window.__stores.root.logout()); await login(q, B.email, B.pw); },
  'A→未登录': async q => { await q.evaluate(() => window.__stores.root.logout()); await sleep(800); },
  'A→B→A': async q => { await q.evaluate(() => window.__stores.root.logout()); await login(q, B.email, B.pw); await q.evaluate(() => window.__stores.root.logout()); await login(q, A.email, A.pw); },
};
// 出站请求里有没有这段文字（拦截所有发往 supabase 的请求体）
function watchOut(ctx) { const out = []; ctx.on('request', r => { const b = r.postData(); if (b && /supabase\.co/.test(r.url())) out.push(b); }); return out; }
async function evidence(p, q, st, out) {
  const dom = await p.evaluate(s => document.body.innerText.includes(s) || [...document.querySelectorAll('input,textarea')].some(x => x.value.includes(s)), SECRET);
  const local = (await idb(q, api => api.all())).filter(x => JSON.stringify(x).includes(SECRET)).map(x => x.id);
  const meta = await idb(q, api => api.meta());
  const stashed = JSON.stringify(meta).includes(SECRET);
  const cloud = [...st.rows.values()].filter(r => JSON.stringify(r).includes(SECRET)).map(r => r.user_id.slice(0, 2) + ':' + r.id);
  const outbound = out.filter(b => b.includes(SECRET)).length;
  return { dom, local, stashed, cloud, outbound, owner: meta.owner, epoch: meta.epoch };
}

for (const [how, sw] of Object.entries(SWITCH)) {
  T('R3-01-learn-' + how, `知万物「新建学习项目」弹窗打开时另一标签 ${how}：旧弹窗不能提交，新账号页面不显示、本机/云端/出站请求都没有 A 的内容`, async b => {
    const { ctx, st } = await newCtx(b); const out = watchOut(ctx);
    const p = await open(ctx, 'learn'); await login(p, A.email, A.pw, 'learn');
    await p.goto(L.BASE + 'learn/#/'); await sleep(700);
    await p.click('#new-p'); await p.fill('.ui-mask:not(.ui-out) .zw-ask .pi', SECRET);
    const q = await open(ctx, 'root'); await sw(q); await sleep(1500);
    const modalOpen = await p.evaluate(() => !!document.querySelector('.ui-mask:not(.ui-out) .zw-ask .o'));
    await p.click('.ui-mask:not(.ui-out) .zw-ask .o', { timeout: 1000 }).catch(() => {}); await sleep(1500);
    await p.evaluate(() => window.__stores?.learn?.syncNow?.()).catch(() => {});
    await q.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(2500);
    const e = await evidence(p, q, st, out);
    await ctx.close();
    return { ok: !modalOpen && !e.dom && !e.local.length && !e.stashed && !e.cloud.length && !e.outbound, info: { modalStillOpen: modalOpen, ...e } };
  });
}

T('R3-01-learn-same', '知万物「新建学习项目」同一账号正常操作：保存成功并上传', async b => {
  const { ctx, st } = await newCtx(b); const out = watchOut(ctx);
  const p = await open(ctx, 'learn'); await login(p, A.email, A.pw, 'learn');
  await p.goto(L.BASE + 'learn/#/'); await sleep(700);
  await p.click('#new-p'); await p.fill('.ui-mask:not(.ui-out) .zw-ask .pi', SECRET); await sleep(1500); await p.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1200);
  await p.evaluate(() => window.__stores.learn.syncNow()); await sleep(2000);
  const local = (await idb(p, api => api.all())).filter(x => x.kind === 'lp' && x.data.name === SECRET);
  const cloud = st.rowsOf(AID).filter(r => r.kind === 'lp' && r.data.name === SECRET);
  await ctx.close();
  return { ok: local.length === 1 && !local[0].dirty && cloud.length === 1, info: { local: local.length, dirty: local[0]?.dirty, cloud: cloud.length } };
});

T('R3-01-learn-pos', '知万物阅读位置延迟保存（1.5 秒定时器）期间退出登录：定时器不把 A 的位置写进未登录数据', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'learn'); await login(p, A.email, A.pw, 'learn');
  await p.goto(L.BASE + 'learn/#/'); await sleep(700); await p.click('#demo'); await sleep(800);
  const q = await open(ctx, 'root');
  await p.goto(L.BASE + 'learn/#/c/lp-demo-boki3/lc_lp-demo-boki3_c1'); await sleep(300);
  await p.evaluate(() => window.scrollBy(0, 600)); await sleep(100);
  await q.evaluate(() => window.__stores.root.logout()); await sleep(3000);
  const items = await idb(q, api => api.all()); const meta = await idb(q, api => api.meta());
  const pos = items.filter(x => /lp-demo/.test(JSON.stringify(x.data || {}))); // A 的项目位置（未登录自己的首页位置 #/ 不算）
  await ctx.close();
  return { ok: !meta.owner && !pos.length, info: { owner: meta.owner || null, leaked: pos.map(x => x.id + ':' + JSON.stringify(x.data).slice(0, 80)) } };
});

T('R3-01-wordgo', '单词go 自建单词本的单词菜单打开时另一标签换账号：菜单关闭，「标为已掌握」不写进新账号', async b => {
  const { ctx, st } = await newCtx(b); const out = watchOut(ctx);
  const p = await open(ctx, 'wordgo'); await p.evaluate(() => localStorage.setItem('wg_settings', JSON.stringify({ keyMode: 'off' })));
  await login(p, A.email, A.pw, 'wordgo');
  const wb = { id: 'wgc_secret', kind: 'wgc', data: { name: SECRET, lang: 'en', words: ['apple', 'banana'], m: {} }, updated_at: Date.now(), deleted: false, dirty: true };
  await idb(p, (api, x) => api.put([x]), wb); await p.goto(L.BASE + 'wordgo/#/'); await p.reload(); await sleep(1000);
  await p.goto(L.BASE + 'wordgo/#/book/wgc_secret'); await p.waitForSelector('[data-w="apple"]', { timeout: 30000 }).catch(() => {});
  await p.click('[data-w="apple"]').catch(() => {}); await sleep(500);
  const opened = await p.evaluate(() => [...document.querySelectorAll('.menu button')].some(x => /已掌握/.test(x.textContent)));
  const q = await open(ctx, 'root'); await SWITCH['A→B'](q); await sleep(1500);
  const still = await p.evaluate(() => !!document.querySelector('.menu'));
  await p.click('.menu button:has-text("已掌握")', { timeout: 1000 }).catch(() => {}); await sleep(1500);
  await q.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(1500);
  const e = await evidence(p, q, st, out);
  const wgwB = (await idb(q, api => api.all())).filter(x => /^wgw_en_apple/.test(x.id)).map(x => x.id).concat(st.rowsOf(BID).filter(r => /^wgw_/.test(r.id)).map(r => 'cloud:' + r.id));
  await ctx.close();
  return { ok: opened && !still && !wgwB.length && !e.dom && !e.local.length && !e.cloud.filter(x => x.startsWith('22')).length, info: { opened, stillOpen: still, progressInB: wgwB, ...e } };
});

T('R3-01-root-exam', '刷题考试「确定交卷吗？」确认框打开时另一标签换账号：确认框关闭，不交卷、不写进新账号', async b => {
  const { ctx, st } = await newCtx(b);
  st.put(AID, { id: 'bank-e', kind: 'deck', data: { name: 'A题库' }, updated_at: 1 });
  st.put(AID, { id: 'proj-e', kind: 'deck', data: { name: 'A考试', project: true, sources: ['bank-e'], examMode: true }, updated_at: 1 });
  for (let i = 0; i < 2; i++) st.put(AID, { id: 'ce' + i, kind: 'card', data: { type: 'choice', q: 'A的考试题' + i, options: ['对', '错A', '错B', '错C'], answer: 0, deckId: 'bank-e', order: i }, updated_at: 1 });
  const p = await open(ctx, 'root'); await login(p, A.email, A.pw);
  await p.goto(L.BASE + '#/project/proj-e'); await sleep(700); await p.click('#go'); await sleep(700);
  await p.click('.opt').catch(() => {}); await sleep(300);
  await p.click('#to-sheet').catch(() => {}); await sleep(500); await p.click('#submit').catch(() => {}); await sleep(500);
  const opened = await p.evaluate(() => !!document.querySelector('.modal-mask'));
  const q = await open(ctx, 'root'); await SWITCH['A→B'](q); await sleep(1500);
  const still = await p.evaluate(() => !!document.querySelector('.modal-mask'));
  await p.click('.modal-mask [data-a="1"]', { timeout: 1000 }).catch(() => {}); await sleep(1500);
  const ids = (await idb(q, api => api.all())).map(x => x.id).filter(x => /ce\d|proj-e/.test(x));
  await q.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(1500);
  const cloudB = st.rowsOf(BID).map(r => r.id).filter(x => /ce\d|proj-e/.test(x));
  await ctx.close();
  return { ok: opened && !still && !ids.length && !cloudB.length, info: { opened, stillOpen: still, localB: ids, cloudB } };
});

// ---------- R3-03：迁移失败时不能继续换账号/清理/同步，旧暂存可恢复 ----------
// 故障注入（页面加载前装好）：localStorage.__fault_migrate = "throw"（写目标暂存键 stash:… 时抛错）或 "abort"（写时中止事务）
const FAULT = () => {
  const mode = localStorage.getItem('__fault_migrate'); if (!mode) return;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (v, k) {
    if (this.name === 'meta' && typeof k === 'string' && k.startsWith('stash:')) {
      if (mode === 'abort') { this.transaction.abort(); return put.call(this, v, k); }
      throw new DOMException('injected migrate failure', 'QuotaExceededError');
    }
    return put.apply(this, arguments);
  };
};
const LEGACY_A = [
  { id: 'rb_aaaaaaaaaaa1', kind: 'rb', data: { title: '旧书一', localOnly: true }, updated_at: 1000, deleted: false, dirty: true },
  { id: 'card_old_2', kind: 'card', data: { q: '旧题二' }, updated_at: 1001, deleted: false, dirty: true },
  { id: 'card_old_3', kind: 'card', data: { q: '已删除' }, updated_at: 1002, deleted: true, dirty: true },
];
const LEGACY_ANON = [{ id: 'card_anon_1', kind: 'card', data: { q: '未登录时写的' }, updated_at: 1003, deleted: false, dirty: true }];
const snap = async p => {
  const m = await idb(p, api => api.meta()); const items = await idb(p, api => api.all());
  const keys = Object.keys(m).filter(k => /^stash/.test(k)).sort();
  const recs = keys.flatMap(k => (m[k] || []).map(x => k.replace(/^stash[_:]/, '') .replace('11111111-1111-4111-8111-111111111111', 'A').replace(/^anon$/, 'unclaimed') + '/' + x.id + (x.deleted ? '(删)' : '')));
  return { owner: m.owner || null, keys, recs: recs.sort(), items: items.map(x => x.id).sort() };
};
const wantRecs = ['A/card_old_2', 'A/card_old_3(删)', 'A/rb_aaaaaaaaaaa1', 'unclaimed/card_anon_1'];
const sameRecs = r => JSON.stringify(r) === JSON.stringify(wantRecs);

T('R3-03', '迁移失败（写入失败、事务中止、连续失败、重启、失败后登录）：不换账号、不清理、不同步，旧暂存逐条完整；排除故障后重试：不丢、不重复、删除标记保留', async b => {
  const { ctx, st } = await newCtx(b); await ctx.addInitScript(FAULT);
  const steps = {};
  const p = await open(ctx, 'root');
  await idb(p, (api, x) => api.setMeta({ ['stash_11111111-1111-4111-8111-111111111111']: x.a, stash_anon: x.n }), { a: LEGACY_A, n: LEGACY_ANON });
  steps.seed = await snap(p);
  await p.evaluate(() => localStorage.setItem('__fault_migrate', 'throw'));
  await p.reload(); await sleep(1500);
  steps.boot1 = { ...(await snap(p)), locked: await p.evaluate(() => !!window.__stores?.root?.locked), banner: await p.evaluate(() => /升级失败|数据升级/.test(document.body.innerText)) };
  await login(p, A.email, A.pw); await sleep(1000);
  steps.loginWhileFailing = { ...(await snap(p)), uploads: st.uploads().length, locked: await p.evaluate(() => !!window.__stores?.root?.locked) };
  await p.evaluate(() => localStorage.setItem('__fault_migrate', 'abort'));
  await p.reload(); await sleep(1500);
  steps.restartAbort = { ...(await snap(p)), uploads: st.uploads().length };
  await p.reload(); await sleep(1500);
  steps.restartAgain = await snap(p);
  await p.evaluate(() => localStorage.removeItem('__fault_migrate'));
  await p.reload(); await sleep(2500);
  steps.recovered = { ...(await snap(p)), locked: await p.evaluate(() => !!window.__stores?.root?.locked) };
  await p.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(2000);
  const items = await idb(p, api => api.all());
  const back = ['card_old_2', 'card_old_3', 'rb_aaaaaaaaaaa1'].map(id => items.find(x => x.id === id));
  steps.final = { ...(await snap(p)), back: back.map(x => x ? x.id + (x.deleted ? '(删)' : '') + (x.local ? '[本机]' : '') : null), cloudA: st.rowsOf(AID).map(r => r.id).sort() };
  await ctx.close();
  const keptWhileFailing = ['boot1', 'loginWhileFailing', 'restartAbort', 'restartAgain'].every(k => sameRecs(steps[k].recs) && steps[k].keys.every(x => /^stash_/.test(x)) && steps[k].owner === null);
  const ok = sameRecs(steps.seed.recs) && keptWhileFailing && steps.boot1.locked && steps.loginWhileFailing.uploads === 0 && steps.restartAbort.uploads === 0
    && steps.final.owner === AID && steps.final.back.join() === 'card_old_2,card_old_3(删),rb_aaaaaaaaaaa1[本机]'
    && !steps.final.keys.some(k => /^stash_/.test(k)) && steps.final.recs.join() === 'unclaimed/card_anon_1'
    && !steps.final.cloudA.includes('rb_aaaaaaaaaaa1') && steps.final.cloudA.includes('card_old_2');
  return { ok, info: steps };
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

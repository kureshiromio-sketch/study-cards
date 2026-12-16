// 第四轮复审（R4-01、R4-02）的专项测试。运行：仓库根目录 python3 -m http.server 8765，然后 node tests/integration/round4.test.cjs
// 断言范围：页面（DOM、弹出的原生对话框）+ 本机 IndexedDB + 出站请求 + 假云端。
const L = require('./lib.cjs');
const { record, newCtx, open, idb, login, sleep, rdAsk } = L;
const A = { email: 'a@test', pw: 'pw-aaaa' }, B = { email: 'b@test', pw: 'pw-bbbb' };
const AID = '11111111-1111-4111-8111-111111111111', BID = '22222222-2222-4222-8222-222222222222';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const tests = []; const T = (id, name, fn) => tests.push({ id, name, fn });
const SECRET = 'A_PRIVATE_' + Math.random().toString(36).slice(2, 8);
const BK = 'samebook0001'; // A 和 B 各有一本 id 相同的书
const B_TEXT = 'B 的正文，第一句。B 的正文，第二句。';

function watchOut(ctx) { const out = []; ctx.on('request', r => { const b = r.postData(); if (b && /supabase\.co/.test(r.url())) out.push(b); }); return out; }
function seedSameBook(st) {
  st.put(AID, { id: 'rb_' + BK, kind: 'rb', data: { title: 'A的私人书' + SECRET, lang: 'zh', n: 1, createdAt: 1 }, updated_at: 1000 });
  st.put(AID, { id: 'rbt_' + BK, kind: 'rbt', data: { s: [[0, 'A 的正文' + SECRET, 1]], nx: 1, v: 1 }, updated_at: 1000 });
  st.put(BID, { id: 'rb_' + BK, kind: 'rb', data: { title: 'B的书', lang: 'zh', n: 2, createdAt: 1, trMode: 'ondemand' }, updated_at: 1000 });
  st.put(BID, { id: 'rbt_' + BK, kind: 'rbt', data: { s: [[0, 'B 的正文，第一句。', 1], [1, 'B 的正文，第二句。', 0]], nx: 2, v: 1 }, updated_at: 1000 });
}
// B 的书在本机和云端是否完好（没被删除、标题和正文没变）
async function bState(q, st) {
  const loc = await idb(q, api => api.all()); const meta = await idb(q, api => api.meta());
  const lb = loc.find(x => x.id === 'rb_' + BK), lt = loc.find(x => x.id === 'rbt_' + BK);
  const cb = st.rowsOf(BID).find(r => r.id === 'rb_' + BK), ct = st.rowsOf(BID).find(r => r.id === 'rbt_' + BK);
  const txt = d => (d?.s || []).map(x => x[1]).join('');
  return {
    owner: meta.owner === BID ? 'B' : meta.owner,
    local: { book: lb ? (lb.deleted ? '已删除' : lb.data.title + '/' + (lb.data.trMode || '')) : '无', text: lt ? (lt.deleted ? '已删除' : txt(lt.data)) : '无' },
    cloud: { book: cb ? (cb.deleted ? '已删除' : cb.data.title + '/' + (cb.data.trMode || '')) : '无', text: ct ? (ct.deleted ? '已删除' : txt(ct.data)) : '无' },
    leak: JSON.stringify(loc).includes(SECRET) || st.rowsOf(BID).some(r => JSON.stringify(r).includes(SECRET)),
  };
}
const bIntact = s => s.local.book === 'B的书/ondemand' && s.cloud.book === 'B的书/ondemand' && s.local.text === B_TEXT && s.cloud.text === B_TEXT && !s.leak;
async function switchToB(q) { await q.evaluate(() => window.__stores.root.logout()); await login(q, B.email, B.pw); }

// R4-01：书读书籍菜单（⋯）打开时另一标签换成 B，再点旧菜单里的按钮
for (const [key, label, dialog, extra] of [
  ['delete', '删除', 'accept', null],
  ['rename', '重命名', 'HACKED_NAME', null],
  ['trmode', '翻译模式', null, '不翻译'],
  ['clear', '清除', 'accept', null],
]) {
  T('R4-01-reader-' + key, `书读书籍菜单打开时另一标签 A→B，点旧菜单「${label}${extra ? ' → ' + extra : ''}」：菜单关闭、不显示 A 的书名，B 的同 ID 书和正文在本机和云端都不受影响`, async b => {
    const { ctx, st } = await newCtx(b); seedSameBook(st); const out = watchOut(ctx);
    const dialogs = []; ctx.onDialog = d => { dialogs.push(d.type() + ':' + d.message().slice(0, 60) + (d.defaultValue() ? ' [默认值:' + d.defaultValue() + ']' : '')); return dialog === 'accept' ? d.accept() : dialog ? d.accept(dialog) : d.dismiss(); };
    const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
    await p.goto(L.BASE + 'reader/#/'); await sleep(1200);
    await p.click('.book-row .more-btn'); await sleep(300);
    const opened = await p.evaluate(s => !!document.querySelector('.ui-mask:not(.ui-out) .rd-menu') && document.querySelector('.ui-mask:not(.ui-out) .rd-menu').innerText.includes(s), SECRET);
    const q = await open(ctx, 'root'); await switchToB(q); await sleep(2000);
    const still = await p.evaluate(() => !!document.querySelector('.ui-mask:not(.ui-out) .rd-menu'));
    const domLeak = await p.evaluate(s => document.body.innerText.includes(s), SECRET);
    await p.click(`.rd-menu button:has-text("${label}")`, { timeout: 1000 }).catch(() => {}); await sleep(800);
    if (dialog) await rdAsk(p, dialog, dialogs, null, 1500);
    if (extra) { await p.click(`.rd-menu button:has-text("${extra}")`, { timeout: 1000 }).catch(() => {}); await sleep(800); }
    await sleep(800);
    await q.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(2000);
    const s = await bState(q, st);
    const dlgLeak = dialogs.some(x => x.includes(SECRET));
    const outLeak = out.filter(x => x.includes(SECRET)).length;
    await ctx.close();
    return { ok: opened && !still && !domLeak && !dialogs.length && bIntact(s) && !outLeak, info: { menuOpenedWithA: opened, menuStillOpenAfterSwitch: still, domShowsA: domLeak, dialogs, dialogShowsA: dlgLeak, B: s, outboundWithA: outLeak } };
  });
}

// 原生确认框已经弹出时另一标签换账号，再点「确定」（这一标签的脚本被确认框挡住，账号切换的消息排在后面）
T('R4-01-reader-delete-confirm', '书读「删除」确认弹层开着时另一标签 A→B，再点确定：B 的同 ID 书和正文不被删除', async b => {
  const { ctx, st } = await newCtx(b); seedSameBook(st);
  const p = await open(ctx, 'reader'); await login(p, A.email, A.pw, 'reader');
  await p.goto(L.BASE + 'reader/#/'); await sleep(1200);
  const q = await open(ctx, 'root');
  const dialogs = [];
  await p.click('.book-row .more-btn'); await sleep(500);
  await p.click('.rd-menu button:has-text("删除")', { timeout: 1000 }).catch(() => {});
  await rdAsk(p, 'accept', dialogs, async () => { await switchToB(q); await sleep(1500); });
  await sleep(3000);
  await q.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(2000);
  const s = await bState(q, st);
  await ctx.close();
  return { ok: dialogs.length === 1 && bIntact(s), info: { dialogs, B: s } };
});

T('R4-01-reader-same', '书读书籍菜单同一账号正常操作：改名、删除照常生效并同步', async b => {
  const { ctx, st } = await newCtx(b); seedSameBook(st);
  const p = await open(ctx, 'reader'); await login(p, B.email, B.pw, 'reader');
  await p.goto(L.BASE + 'reader/#/'); await sleep(1200);
  await p.click('.book-row .more-btn'); await sleep(300); await p.click('.rd-menu button:has-text("重命名")'); await rdAsk(p, '新名字R4'); await sleep(800);
  await p.evaluate(() => window.__stores.reader.syncNow()); await sleep(1500);
  const renamed = st.rowsOf(BID).find(r => r.id === 'rb_' + BK)?.data.title;
  await p.click('.book-row .more-btn'); await sleep(300); await p.click('.rd-menu button:has-text("删除")'); await rdAsk(p, 'accept'); await sleep(800);
  await p.evaluate(() => window.__stores.reader.syncNow()); await sleep(1500);
  const del = ['rb_', 'rbt_'].map(x => st.rowsOf(BID).find(r => r.id === x + BK)?.deleted);
  await ctx.close();
  return { ok: renamed === '新名字R4' && del.every(Boolean), info: { renamed, deletedInCloud: del } };
});

// ---------- R4-02：迁移失败但没有旧暂存键（只差补 local 标记） ----------
// 故障注入（页面加载前装好）：localStorage.__fault_flag = "throw"（迁移给记录补 local 标记时抛错）或 "abort"（中止事务）
const FAULT = () => {
  const mode = localStorage.getItem('__fault_flag'); if (!mode) return;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (v, k) {
    if (this.name === 'items' && v && v.local === true && /^rb/.test(v.kind)) {
      if (mode === 'abort') { this.transaction.abort(); return put.call(this, v, k); }
      throw new DOMException('injected flag failure', 'QuotaExceededError');
    }
    return put.apply(this, arguments);
  };
};
// 旧版本（第三版以前）写下的本机专属书：书目录 rb 带 localOnly，正文等子记录还没有 local 标记，也不是待上传
const LBK = 'localbook001';
const TEXT = { s: [[0, '本机专属正文第一句。', 1], [1, '第二句。', 0], [2, '第三句。', 0]], nx: 3, v: 2 };
const OLD_LOCAL = [
  { id: 'rb_' + LBK, kind: 'rb', data: { title: '只在本机的书', lang: 'zh', n: 3, localOnly: true, createdAt: 1 }, updated_at: 2000, deleted: false, dirty: false },
  { id: 'rbt_' + LBK, kind: 'rbt', data: TEXT, updated_at: 2000, deleted: false, dirty: false },
  { id: 'rbp_' + LBK, kind: 'rbp', data: { sid: 2, idx: 2, at: 1 }, updated_at: 2000, deleted: false, dirty: false },
  { id: 'rbx_' + LBK + '_en_0', kind: 'rbx', data: { t: 'first sentence' }, updated_at: 2000, deleted: false, dirty: false },
];
const LEGACY_A = [{ id: 'card_old_9', kind: 'card', data: { q: '旧暂存里的题' }, updated_at: 1001, deleted: false, dirty: true }];
// 这台设备上 A 的本机专属书（不管在 items 里还是在 A 的暂存里）
async function localBook(p) {
  const items = await idb(p, api => api.all()); const m = await idb(p, api => api.meta());
  const stash = m['stash:' + '11111111-1111-4111-8111-111111111111'] || [];
  const find = id => items.find(x => x.id === id) || stash.find(x => x.id === id);
  const t = find('rbt_' + LBK);
  return {
    owner: m.owner === AID ? 'A' : m.owner === BID ? 'B' : m.owner || null, migrated: m.migrated ?? null, legacy: Object.keys(m).filter(k => /^stash_/.test(k)),
    where: { inItems: items.filter(x => x.id.includes(LBK)).map(x => x.id + (x.local ? '[本机]' : '')).sort(), inStashA: stash.filter(x => x.id.includes(LBK)).map(x => x.id + (x.local ? '[本机]' : '')).sort() },
    textExact: !!t && !t.deleted && JSON.stringify(t.data) === JSON.stringify(TEXT),
    count: ['rb_', 'rbt_', 'rbp_', 'rbx_'].filter(px => find(px + LBK + (px === 'rbx_' ? '_en_0' : ''))).length,
  };
}
for (const [variant, withLegacy] of [['no-legacy', false], ['with-legacy', true]]) for (const mode of ['throw', 'abort']) {
  T(`R4-02-${variant}-${mode}`, `迁移补本机标记失败（${mode === 'throw' ? '写入抛错' : '事务中止'}，${withLegacy ? '同时有旧暂存键' : '没有旧暂存键'}）后启动、登录 B、重启：不换账号、不清理、不同步；排除故障后重试：书目录、正文、位置、译文 4 条逐字完整，回到 A 后都在，从不上传`, async b => {
    const { ctx, st } = await newCtx(b); await ctx.addInitScript(FAULT); const out = watchOut(ctx);
    const steps = {};
    const p = await open(ctx, 'root'); await sleep(500);
    // 模拟旧版本留下的数据库：A 的数据、没有迁移标记
    await idb(p, (api, x) => api.put(x), OLD_LOCAL);
    await idb(p, (api, x) => api.setMeta({ owner: x.aid, epoch: 3, migrated: null, ...(x.legacy ? { ['stash_' + x.aid]: x.legacy } : {}) }), { aid: AID, legacy: withLegacy ? LEGACY_A : null });
    steps.seed = await localBook(p);
    await p.evaluate(m => localStorage.setItem('__fault_flag', m), mode);
    await p.reload(); await sleep(1500);
    steps.boot = { ...(await localBook(p)), locked: await p.evaluate(() => !!window.__stores?.root?.locked) };
    await login(p, B.email, B.pw); await sleep(1500);
    steps.loginB = { ...(await localBook(p)), locked: await p.evaluate(() => !!window.__stores?.root?.locked) };
    await p.reload(); await sleep(1500);
    steps.restart = await localBook(p);
    await p.evaluate(() => localStorage.removeItem('__fault_flag'));
    await p.reload(); await sleep(2500); // 已登录 B：迁移成功后换成 B，A 的本机书进 A 的暂存
    steps.recoveredB = { ...(await localBook(p)), locked: await p.evaluate(() => !!window.__stores?.root?.locked) };
    await p.evaluate(() => window.__stores.root.logout()); await login(p, A.email, A.pw); await sleep(1500);
    await p.evaluate(() => window.__stores.root.syncNow()).catch(() => {}); await sleep(1500);
    steps.backToA = await localBook(p);
    const uploaded = st.uploads().filter(r => String(r.id).includes(LBK)).map(r => r.id);
    const outLeak = out.filter(x => x.includes(LBK)).length;
    await ctx.close();
    const failing = ['boot', 'loginB', 'restart'];
    const kept = failing.every(k => steps[k].owner === 'A' && steps[k].textExact && steps[k].count === 4 && steps[k].migrated === null && steps[k].legacy.length === (withLegacy ? 1 : 0));
    const ok = steps.seed.count === 4 && kept && steps.boot.locked && steps.loginB.locked
      && steps.recoveredB.owner === 'B' && steps.recoveredB.migrated === 3 && !steps.recoveredB.legacy.length && steps.recoveredB.textExact && steps.recoveredB.count === 4
      && steps.backToA.owner === 'A' && steps.backToA.textExact && steps.backToA.count === 4 && steps.backToA.where.inItems.every(x => x.endsWith('[本机]'))
      && !uploaded.length && !outLeak;
    return { ok, info: { ...steps, uploaded, outboundWithBook: outLeak } };
  });
}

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

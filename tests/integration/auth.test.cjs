// 登录设置：Google 登录回跳、忘记密码、修改密码、注册、链接失效（假 Supabase，不连真实服务）。
// 注意：这里只模拟 Supabase 的回跳格式，不能证明真实 Google / Supabase 后台设置正确。
const L = require('./lib.cjs');
const { record, newCtx, open, idb, login, sleep, it, BASE, APPS } = L;
const AID = '11111111-1111-4111-8111-111111111111', BID = '22222222-2222-4222-8222-222222222222';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const tests = []; const T = (id, name, fn) => tests.push({ id, name, fn });
const st0 = p => p.evaluate(() => { const s = Object.values(window.__stores || {})[0]; return s ? { user: s.user?.email || null, owner: s.owner, locked: s.locked, recovery: !!s.recovery, n: s.items.size } : null; });
const body = p => p.evaluate(() => document.body.innerText);
// 账号区所在页面：刷题在设置页，三个新 App 在设置的二级页面「账号与同步」
const ACC = app => app === 'root' ? '#/settings' : '#/settings/account';
const atAcc = (app, url) => url.endsWith(ACC(app));

// AU01 四个 App：未登录 → 点 Google 登录 → 回到原页面、已登录、地址栏没有令牌、云端数据拉下来
for (const app of Object.keys(APPS)) T('AU01-' + app, `${app}：Google 登录后回到设置页并登录，地址栏不留令牌`, async b => {
  const { ctx, st } = await newCtx(b);
  st.put(AID, { id: 'conf_au01', kind: 'conf', data: { x: 1 }, updated_at: 1 });
  const p = await open(ctx, app, ACC(app));
  const hasBtn = await p.$('#acc-google') !== null;
  await p.click('#acc-google');
  await p.waitForFunction(() => /退出登录/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  await sleep(2500);
  const s = await st0(p); const url = p.url(); const txt = await body(p);
  const pulled = (await idb(p, a => a.all())).some(x => x.id === 'conf_au01');
  const ok = hasBtn && st.oauth?.provider === 'google' && st.oauth?.prompt === 'select_account' && st.oauth.to === BASE + APPS[app]
    && s?.user === 'a@test' && s.owner === AID && !s.locked && atAcc(app, url) && !/access_token/.test(url) && txt.includes('a@test') && pulled && !ctx.errors.length;
  await ctx.close();
  return { ok, info: { hasBtn, oauth: st.oauth, s, url, pulled, errs: ctx.errors.slice(0, 2) } };
});

// AU02 设备上是 B 的数据（B 已退出、记录还没上传）→ 用 Google 登录 A：B 的记录不显示、不上传到 A，按 B 保管
T('AU02', 'Google 回跳到有别的账号数据的设备：锁定/暂存规则照常，B 的记录不进 A', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'root', '#/settings');
  await login(p, 'b@test', 'pw-bbbb');
  st.offline = true;
  await p.evaluate(() => window.__stores.root.put('conf', 'conf_onlyB', { v: 'B' }));
  await sleep(500);
  // 断网时退出：B 的未上传记录按账号保管
  await p.evaluate(() => window.__stores.root.logout());
  st.offline = false; await sleep(500);
  await p.goto(BASE + '#/settings'); await sleep(1000);
  await p.click('#acc-google');
  await p.waitForFunction(() => /退出登录/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  await sleep(3000);
  const s = await st0(p);
  const meta = await idb(p, a => a.meta());
  const inMem = await p.evaluate(() => window.__stores.root.items.has('conf_onlyB'));
  const upA = st.rowsOf(AID).some(r => r.id === 'conf_onlyB');
  const keptB = JSON.stringify(meta['stash:' + BID] || meta).includes('conf_onlyB');
  const ok = s.user === 'a@test' && s.owner === AID && !inMem && !upA && keptB;
  await ctx.close();
  return { ok, info: { s, inMem, upA, keptB, metaKeys: Object.keys(meta) } };
});

// AU03 四个 App：忘记密码 → 邮件链接回到 App → 设置页展开「设置新密码」→ 保存 → 新密码能登录
for (const app of Object.keys(APPS)) T('AU03-' + app, `${app}：忘记密码邮件链接回到设置页设置新密码，新密码可登录`, async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, app, ACC(app));
  await p.click('#acc-to-reset'); await sleep(200);
  await p.fill('#em', 'a@test'); await p.click('#acc-reset'); await sleep(1200);
  const sent = st.recover && st.recover.email === 'a@test' && st.recover.to === BASE + APPS[app];
  // 用户在邮件里点链接：回到 App 首页地址，带 #access_token…&type=recovery
  await p.goto('about:blank'); await p.goto(st.recover.to + '#' + st.tokenHash('a@test', 'recovery'));
  await p.waitForFunction(() => /设置新密码/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  await sleep(1500);
  const url1 = p.url(); const s1 = await st0(p); const shown = /设置新密码/.test(await body(p));
  const open1 = await p.evaluate(() => document.querySelector('#acc details')?.open === true);
  await p.fill('#acc-npw', 'new-pass-1'); await p.fill('#acc-npw2', 'new-pass-2'); await p.click('#acc-setpw'); await sleep(500);
  const mismatchBlocked = !st.pwChanged;
  await p.fill('#acc-npw', 'new-pass-1'); await p.fill('#acc-npw2', 'new-pass-1'); await p.click('#acc-setpw'); await sleep(1500);
  const s2 = await st0(p); const gone = !/设置新密码/.test(await body(p));
  await p.evaluate(() => Object.values(window.__stores)[0].logout()); await sleep(800);
  await login(p, 'a@test', 'new-pass-1', app);
  const s3 = await st0(p);
  const ok = sent && atAcc(app, url1) && !/access_token/.test(url1) && s1?.user === 'a@test' && s1.recovery && shown && open1 && mismatchBlocked
    && st.pwChanged === 1 && st.users['a@test'].pw === 'new-pass-1' && !s2.recovery && gone && s3?.user === 'a@test' && !ctx.errors.length;
  await ctx.close();
  return { ok, info: { sent, url1, s1, shown, open1, mismatchBlocked, pwChanged: st.pwChanged, s2, gone, s3, errs: ctx.errors.slice(0, 2) } };
});

// AU04 链接失效（过期、Google 拒绝）：提示、地址栏清理、保持未登录
T('AU04', '邮件链接过期 / Google 登录失败：提示原因，地址栏清理，保持未登录', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'learn', ACC('learn'));
  await p.goto('about:blank'); await p.goto(BASE + 'learn/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  await sleep(2000);
  const t1 = await body(p); const u1 = p.url(); const s1 = await st0(p);
  st.oauthError = 'Unsupported provider: provider is not enabled';
  await p.goto(BASE + 'learn/' + ACC('learn')); await sleep(1000);
  await p.click('#acc-google'); await sleep(2500);
  const t2 = await body(p); const u2 = p.url(); const s2 = await st0(p);
  const ok = /登录失败：链接无效或已过期/.test(t1) && !/error/.test(u1) && !s1.user && /登录失败：Google 登录尚未启用/.test(t2) && atAcc('learn', u2) && !s2.user;
  await ctx.close();
  return { ok, info: { u1, u2, s1, s2, t1: t1.match(/链接[^\n]*/)?.[0], t2: t2.match(/链接[^\n]*/)?.[0] } };
});

// AU05 注册：自动确认时直接登录；需要邮件确认时提示；已注册的邮箱提示
T('AU05', '注册：直接登录 / 需要邮件确认 / 邮箱已注册', async b => {
  const { ctx, st } = await newCtx(b);
  const p = await open(ctx, 'reader', ACC('reader'));
  await p.click('#acc-to-signup'); await p.fill('#em', 'new@test'); await p.fill('#pw', 'abc'); await p.click('#acc-signup'); await sleep(500);
  const shortBlocked = !st.signup;
  await p.fill('#pw', 'abcdef'); await p.click('#acc-signup');
  await p.waitForFunction(() => /退出登录/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {}); await sleep(1500);
  const s1 = await st0(p);
  await p.evaluate(() => Object.values(window.__stores)[0].logout()); await sleep(800);
  st.confirmSignup = true;
  await p.goto(BASE + 'reader/' + ACC('reader')); await sleep(800);
  await p.click('#acc-to-signup'); await p.fill('#em', 'c@test'); await p.fill('#pw', 'abcdef'); await p.click('#acc-signup'); await sleep(1200);
  const t2 = await body(p); const s2 = await st0(p);
  await p.click('#acc-to-signup'); await p.fill('#em', 'a@test'); await p.fill('#pw', 'abcdef'); await p.click('#acc-signup'); await sleep(1200);
  const t3 = await body(p);
  const ok = shortBlocked && s1?.user === 'new@test' && st.signup && /验证邮件已发送/.test(t2) && !s2.user && /该邮箱已注册/.test(t3);
  await ctx.close();
  return { ok, info: { shortBlocked, s1, s2, signup: st.signup } };
});

// AU06 账号页：Google 账号显示「设置密码」，邮箱账号显示「修改密码」；错误密码提示中文
T('AU06', '账号页文案：Google 账号 / 邮箱账号；密码错误提示', async b => {
  const { ctx, st } = await newCtx(b);
  st.googleEmail = 'g@test';
  const p = await open(ctx, 'wordgo', ACC('wordgo'));
  await p.fill('#em', 'a@test'); await p.fill('#pw', 'wrong'); await p.click('#login'); await sleep(1200);
  const t0 = await body(p);
  await p.click('#acc-google');
  await p.waitForFunction(() => /退出登录/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {}); await sleep(1500);
  const t1 = await body(p);
  const ok = /邮箱或密码不正确/.test(t0) && /Google 账号/.test(t1) && /设置密码/.test(t1) && /g@test/.test(t1);
  await ctx.close();
  return { ok, info: { t0: t0.match(/登录失败[^\n]*/)?.[0] } };
});

(async () => {
  const b = await L.chromium.launch();
  for (const t of tests) {
    if (ONLY.length && !ONLY.some(x => t.id.startsWith(x))) continue;
    try { const r = await t.fn(b); record(t.id, t.name, r.ok ? 'PASS' : 'FAIL', r.info); }
    catch (e) { record(t.id, t.name, 'FAIL', 'exception: ' + e.message); }
  }
  await b.close();
  const s = L.summary(); console.log('SUMMARY', JSON.stringify(s));
  if (process.env.OUT) require('fs').writeFileSync(process.env.OUT, JSON.stringify({ at: new Date().toISOString(), summary: s, results: L.results }, null, 1));
  process.exit(s.FAIL || !s.total ? 1 : 0);
})();

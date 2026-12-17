// 知万物第二期（资料导入 + AI 生成）的界面回归：假 Supabase（含真实的 learn-gen handler + 假 AI）。
// 用法：先 python3 -m http.server 8765，再 node tests/regression/learn/gen.test.cjs
const { chromium } = require('playwright');
const zlib = require('zlib');
const L = require('../../integration/lib.cjs');
const { install, createState } = require('../../integration/fake-supabase.cjs');
const ROOT = process.env.BASE || 'http://localhost:8765/';
const B = ROOT + 'learn/';
let pass = 0, fail = 0;
const ok = (c, name, info = '') => { if (c) { pass++; console.log('PASS ', name, info); } else { fail++; console.log('FAIL ', name, info); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 最小 docx（zip，deflate）
function makeZip(entries) {
  const parts = [], cd = []; let off = 0;
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  for (const [name, text] of entries) {
    const raw = Buffer.from(text, 'utf8'), data = zlib.deflateRawSync(raw), n = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc32(raw), 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc32(raw), 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, n, data); cd.push(ch, n); off += lh.length + n.length + data.length;
  }
  const cdBuf = Buffer.concat(cd); const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}
const DOCX_XML = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>第一章 簿記とは</w:t></w:r></w:p><w:p><w:r><w:t>簿記は</w:t></w:r><w:r><w:t xml:space="preserve">取引を記録する</w:t></w:r><w:r><w:tab/><w:t>技術。</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>第二章</w:t><w:br/><w:t>仕訳</w:t></w:r></w:p></w:body></w:document>`;
function makePdf(text) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`; objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 820 } });
  const st = createState(); await install(ctx, st);
  const UA = st.users['a@test'].id;
  st.aiKey('a@test', 'openai', 'sk-test-123456789');
  st.ai.prefs[UA] = { user_id: UA, provider: 'openai', models: { openai: 'gpt-test' }, daily_requests: 200, daily_tokens: 0 };
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => { if (m.type() === 'error' && !/favicon|net::ERR|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  const text = async sel => (await pg.locator(sel).first().textContent().catch(() => '')) || '';
  const body = async () => pg.evaluate(() => document.body.innerText);
  const waitText = async (re, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await body())) return true; await sleep(300); } return false; };

  // 没登录：提示登录（登录前建的项目在登录时会按账号归属处理，所以正式的项目在登录后再建）
  await pg.goto(B + '#/'); await sleep(800);
  await pg.click('#new-p'); await sleep(200); await pg.fill('.ui-mask:not(.ui-out) .zw-ask .pi', '临时'); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(500);
  const tmp = (await pg.evaluate(() => location.hash)).replace('#/pm/', '');
  await pg.click('a[href="#/gen/' + tmp + '"]'); await sleep(500);
  ok((await text('a.login-need')).includes('未登录，无法生成学习项目') && !/请先登录/.test(await body()) && (await pg.evaluate(() => document.querySelector('a.login-need').dataset.press)) === 'row', '没登录：写明「未登录，无法生成学习项目」，整行可点（#122）');
  await pg.click('a.login-need'); await sleep(500);
  ok((await pg.evaluate(() => location.hash)) === '#/settings/account', '点这一行 → 账号页');
  await pg.click('#back'); await sleep(500);
  ok((await pg.evaluate(() => location.hash)) === '#/gen/' + tmp, '账号页返回 → 回到原来的 AI 生成页');
  await pg.click('#back'); await sleep(400);
  await pg.goto(B + '#/settings/account'); await sleep(400); await pg.click('#back'); await sleep(400);
  ok((await pg.evaluate(() => location.hash)) === '#/settings', '从设置进账号页，返回还是回设置');

  // 登录后新建项目
  // 从「未登录，无法生成学习项目」去登录，登录成功后回到原来的 AI 生成页（#122）
  await pg.goto(B + '#/gen/' + tmp); await sleep(500); await pg.click('a.login-need'); await sleep(500);
  await pg.fill('#em', 'a@test'); await pg.fill('#pw', 'pw-aaaa'); await pg.click('#login');
  await pg.waitForFunction(h => location.hash === h, '#/gen/' + tmp, { timeout: 15000 }).catch(() => {}); await sleep(1500);
  ok((await pg.evaluate(() => location.hash)) === '#/gen/' + tmp && !(await pg.locator('a.login-need').count()), '登录成功后回到原来的 AI 生成页', await pg.evaluate(() => location.hash));
  await pg.goto(B + '#/'); await sleep(800);
  await pg.click('#new-p'); await sleep(200); await pg.fill('.ui-mask:not(.ui-out) .zw-ask .pi', '税理士 簿記論'); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(800);
  const pid = (await pg.evaluate(() => location.hash)).replace('#/pm/', '');
  ok(/^lp-/.test(pid), '新建项目 → 项目设置', pid);
  ok(await pg.locator('a[href="#/gen/' + pid + '"]').count() === 1, '项目设置里有「AI 生成」入口');
  await pg.click('a[href="#/gen/' + pid + '"]'); await sleep(1200);
  ok(/暂无资料/.test(await body()) && await pg.locator('#gstart').isDisabled(), '登录后：没有资料，开始按钮不可用');
  ok(/OpenAI · gpt-test/.test(await body()), '显示当前模型（服务商用正式名称）', await text('.kv a'));

  // 上传 txt / docx / pdf
  const txt = Array.from({ length: 40 }, (_, i) => `第${i + 1}節 簿記の基礎。` + '資産・負債・純資産の関係を説明する。'.repeat(8)).join('\n\n');
  await pg.setInputFiles('#gfile', [{ name: '教材.txt', mimeType: 'text/plain', buffer: Buffer.from(txt) }, { name: '講義.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: makeZip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', DOCX_XML]]) }, { name: 'past.pdf', mimeType: 'application/pdf', buffer: makePdf('Past exam question one: what is an asset? Answer: a resource.') }]);
  await sleep(3000);
  let bd = await body();
  ok(/教材\.txt/.test(bd) && /講義\.docx/.test(bd) && /past\.pdf/.test(bd), '三种文件都列出来了', bd.slice(0, 200).replace(/\n/g, ' '));
  const srcs = st.lg.db.st.sources;
  const docx = srcs.find(s => s.name === '講義.docx'), pdf = srcs.find(s => s.name === 'past.pdf');
  ok(docx && docx.text === '第一章 簿記とは\n簿記は取引を記録する\t技術。\n\n第二章\n仕訳', 'docx 正文提取（段落、tab、换行）', JSON.stringify(docx?.text));
  ok(pdf && /Past exam question one/.test(pdf.text) && /Answer: a resource/.test(pdf.text), 'PDF 文字提取', JSON.stringify(pdf?.text));
  ok(/预计约 \d+ 次请求/.test(bd) && !(await pg.locator('#gstart').isDisabled()), '有资料后显示预计用量，可以开始');
  // 粘贴文本
  await pg.click('#gpaste'); await pg.fill('#gtxt', '补充说明：貸借対照表の等式。'); await pg.click('#gpaste-ok'); await sleep(800);
  ok(st.lg.db.st.sources.length === 4 && /粘贴的文本 1/.test(await body()) && !/粘贴的文本 4/.test(await body()), '粘贴文本按粘贴次数编号：粘贴的文本 1');
  // 再粘贴一次、删掉第一份粘贴、再粘贴：编号不重复
  await pg.click('#gpaste'); await pg.fill('#gtxt', '第二段补充。'); await pg.click('#gpaste-ok'); await sleep(800);
  const p1 = st.lg.db.st.sources.find(x => x.name === '粘贴的文本 1');
  await pg.click('[data-del="' + p1.id + '"]'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(600);
  await pg.click('#gpaste'); await pg.fill('#gtxt', '第三段补充。'); await pg.click('#gpaste-ok'); await sleep(800);
  const pn = st.lg.db.st.sources.filter(x => /^粘贴的文本/.test(x.name)).map(x => x.name);
  ok(pn.length === 2 && new Set(pn).size === 2 && pn.includes('粘贴的文本 3'), '粘贴两次、删第一份、再粘贴：编号不重复', pn.join());
  { const extra = st.lg.db.st.sources.find(x => x.name === '粘贴的文本 3'); await pg.click('[data-del="' + extra.id + '"]'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(600); }
  // 删除一份
  await pg.click('[data-del="' + pdf.id + '"]'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(600);
  ok(st.lg.db.st.sources.length === 3 && !/past\.pdf/.test(await body()), '删除资料');
  // 不支持的类型
  await pg.setInputFiles('#gfile', [{ name: 'x.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('abc') }]); await sleep(800);
  ok(/不支持的文件类型/.test(await text('#toast')) && st.lg.db.st.sources.length === 3, '不支持的类型：提示，不上传');
  await pg.screenshot({ path: '/tmp/t/gen-1-sources.png', fullPage: true });

  // 开始生成 → 确认框显示预计用量 → 自动跑到「章节待确认」
  await pg.click('#gstart'); await sleep(300);
  ok(/预计约 \d+ 次请求/.test(await text('.ui-mask:not(.ui-out) .zw-ask')), '开始前确认框显示预计用量', await text('.ui-mask:not(.ui-out) .zw-ask'));
  await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1500);
  await st.lg.settle();
  ok(await waitText(/章节待确认/, 15000), '任务自动跑到「章节待确认」');
  bd = await body();
  ok(/确认章节，生成知识点/.test(bd) && /已用[\s\S]{0,4}\d+ 次请求/.test(bd), '显示确认按钮和已用量');
  ok(st.lg.ai.log.filter(x => x.kind === 'outline').length >= 1 && st.lg.ai.log.filter(x => x.kind === 'chapters').length === 1, 'AI：分段提纲 + 规划章节', st.lg.ai.log.map(x => x.kind).join(','));
  ok(st.lg.ai.log.every(x => x.body.model === 'gpt-test' && /Bearer sk-test-123456789/.test(x.headers?.authorization || st.ai.upstream.find(u => u.body === JSON.stringify(x.body))?.headers.authorization)), 'AI 请求带所选模型，密钥在服务器端加上');
  await pg.screenshot({ path: '/tmp/t/gen-2-chapters.png', fullPage: true });
  // 章节已同步到 App；项目页 / 首页有提示
  await pg.goto(B + '#/p/' + pid); await sleep(1200);
  bd = await body();
  ok(/第一章 基础/.test(bd) && /第二章 进阶/.test(bd) && /AI 生成：章节待确认/.test(bd), '项目页：生成的章节已同步，顶部提示待确认', bd.slice(0, 150).replace(/\n/g, ' '));
  await pg.goto(B + '#/'); await sleep(1200);
  ok(/AI 生成：章节待确认/.test(await body()), '首页项目卡片上有提示');
  // 用户改章节名、加一章，再确认
  await pg.goto(B + '#/pm/' + pid); await sleep(600);
  await pg.click('[data-ren]'); await sleep(200); await pg.fill('.ui-mask:not(.ui-out) .zw-ask .pi', '第一章 基础（改）'); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(400);
  await pg.click('#add-c'); await sleep(200); await pg.fill('.ui-mask:not(.ui-out) .zw-ask .pi', '用户加的章'); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(400);
  await pg.goto(B + '#/gen/' + pid); await sleep(1000);
  await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/知识点待确认/, 15000), '确认章节 → 自动生成知识点 → 「知识点待确认」');
  const ks = st.rowsOf(UA).filter(r => r.kind === 'lk' && !r.deleted);
  ok(ks.length === 6 && ks.every(k => k.data.gen.pending) && st.lg.ai.log.some(x => x.kind === 'points' && /基础（改）/.test(x.body.messages[1].content)), '3 章各 2 个知识点（含用户加的章），用的是改过的章节名', String(ks.length));
  // 章节页：知识点显示「生成中…」
  const c1 = st.rowsOf(UA).find(r => r.kind === 'lc' && /基础/.test(r.data.title));
  await pg.goto(B + '#/c/' + pid + '/' + c1.id); await sleep(1200);
  ok((await pg.locator('.gen-pending').count()) === 2, '章节页：2 个知识点显示「生成中…」');
  await pg.screenshot({ path: '/tmp/t/gen-3-points.png', fullPage: true });
  // 确认知识点 → 生成讲解和题目 → 完成
  await pg.goto(B + '#/gen/' + pid); await sleep(1000);
  await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/已完成/, 20000), '确认知识点 → 自动生成讲解、题目、课后练习 → 完成');
  await pg.screenshot({ path: '/tmp/t/gen-4-done.png', fullPage: true });
  await pg.goto(B + '#/c/' + pid + '/' + c1.id); await sleep(1500);
  bd = await body();
  ok((await pg.locator('.gen-pending').count()) === 0 && /这是讲解正文/.test(bd) && (await pg.locator('.qbox').count()) === 2 && (await pg.locator('.mini-nav').count()) === 2 && /1\/2/.test(bd) && /课后练习（\d+ 题）/.test(bd), '章节页：讲解、每点 2 道小题（一题一张卡，显示 1/2）、课后练习按钮', bd.slice(0, 120).replace(/\n/g, ' '));
  await pg.screenshot({ path: '/tmp/t/gen-5-chapter.png', fullPage: true });
  // 答一道生成的题，能判分
  await pg.click('.qbox .opt >> nth=1'); await sleep(400);
  ok((await pg.locator('.verdict.ok').count()) === 1, '生成的选择题可以作答判分');
  // 重新生成一个知识点
  await pg.click('#ed-on'); await sleep(400);
  const before = st.lg.ai.log.length;
  await pg.click('[data-regen]'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/已加入生成队列/, 3000) || true, '');
  await sleep(5000);
  ok(st.lg.ai.log.length - before === 1 && st.lg.ai.log.at(-1).kind === 'content' && st.lg.db.st.jobs.size === 1 && [...st.lg.db.st.jobs.values()][0].status === 'done', '重新生成：只调一次 AI，任务回到完成', String(st.lg.ai.log.length - before));
  // 出错 → 继续
  st.genAI = kind => (kind === 'content' ? { status: 500, body: { error: { message: 'boom' } } } : null);
  await pg.click('[data-regen]'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1500); await st.lg.settle();
  await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  ok(/出错/.test(await body()) && /AI 服务暂时不可用（500）/.test(await body()) && !/boom/.test(await body()) && (await pg.locator('#gretry').count()) === 1, '生成出错：正式提示（不带原始报错）和「继续」');
  await pg.screenshot({ path: '/tmp/t/gen-6-error.png', fullPage: true });
  st.genAI = null;
  await pg.click('#gretry'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/已完成/, 15000), '继续 → 完成');
  // 因每小时上限暂停：同一小时打开不动，下一个小时打开自动继续
  const jobRow = [...st.lg.db.st.jobs.values()].at(-1);
  Object.assign(jobRow, { status: 'paused', error: '已达到每小时请求上限（400 次），下一个小时打开 App 后自动继续', progress: { ...jobRow.progress, limit: 'hourly' }, updated_at: new Date().toISOString() });
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  ok(jobRow.status === 'paused' && /每小时请求上限/.test(await body()), '每小时上限：同一小时内保持暂停');
  Object.assign(jobRow, { status: 'paused', updated_at: new Date(Date.now() - 61 * 60000).toISOString() });
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1500); await st.lg.settle();
  ok(jobRow.status !== 'paused' && await waitText(/已完成/, 15000), '每小时上限：下一个小时打开自动继续并完成', jobRow.status);
  // 因每日上限暂停：当天打开不动，第二天打开自动继续
  jobRow.progress = { ...jobRow.progress, limit: 'daily' };
  Object.assign(jobRow, { status: 'paused', error: '已达到每日请求上限（200 次），次日打开 App 后自动继续', updated_at: new Date().toISOString() });
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  ok(jobRow.status === 'paused' && (await pg.locator('#gretry').count()) === 1 && /每日请求上限/.test(await body()), '当天暂停：保持暂停，显示原因和「继续」');
  Object.assign(jobRow, { status: 'paused', updated_at: new Date(Date.now() - 86400000 * 1.5).toISOString() });
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1500); await st.lg.settle();
  ok(jobRow.status !== 'paused' && await waitText(/已完成/, 15000), '隔天打开：自动继续并完成', jobRow.status);
  // 停止
  st.genAI = kind => (kind === 'content' ? { status: 500, body: {} } : null);
  await pg.goto(B + '#/c/' + pid + '/' + c1.id); await sleep(800);
  await pg.click('[data-regen]'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1500); await st.lg.settle();
  await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  await pg.click('#gcancel'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(800);
  ok(/已停止/.test(await body()) && (await pg.locator('#gstart').count()) === 1, '停止后可以重新开始');
  st.genAI = null;
  // 停止后重新开始生成（走完三阶段）→ 完成后的卡片
  await pg.click('#gstart'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(2000); await st.lg.settle();
  await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle(); await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/已完成/, 15000), '停止后重新开始 → 完成');
  // 完成后：生成卡改为「重新生成」，可重选讲解语言和题型
  ok((await pg.locator('#gstart').count()) === 1 && /重新开始生成/.test(await text('#gstart')) && (await pg.locator('#glang').count()) === 1 && (await pg.locator('.gqt').count()) === 3 && !/^已完成\s*已完成/m.test(await body()), '完成后：显示「重新开始生成」，可重选语言和题型，状态不重复');
  const contentBefore = st.rowsOf(UA).filter(r => ['lc', 'lk'].includes(r.kind) && !r.deleted).map(r => r.id).sort().join();
  const jobsBefore = st.lg.db.st.jobs.size;
  // 有一场未交卷的模拟考
  await pg.goto(B + '#/exam/' + pid); await sleep(600); await pg.click('#start'); await sleep(600);
  await pg.evaluate(() => { location.hash = '#/'; }); await sleep(300); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o').catch(() => {}); await sleep(300);
  // 上次学到错题本（首页「继续学习」会指向这里）
  await pg.goto(B + '#/wrong/' + pid); await sleep(500);
  await pg.goto(B + '#/'); await sleep(600);
  const homeBtn0 = await text('.proj .cont');
  await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  // 取消「填空题」
  await pg.uncheck('.gqt[value="fill"]');
  // 启动请求失败：什么都不删，状态仍是已完成
  st.lgFail = a => a === 'start';
  await pg.click('#gstart'); await sleep(200);
  ok(/现有的全部章节、知识点和题目将被替换/.test(await text('.ui-mask:not(.ui-out) .zw-ask')) && /次请求/.test(await text('.ui-mask:not(.ui-out) .zw-ask')), '重新开始：确认框写明后果和用量');
  await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1500);
  const afterFail = st.rowsOf(UA).filter(r => ['lc', 'lk'].includes(r.kind) && !r.deleted).map(r => r.id).sort().join();
  ok(afterFail === contentBefore && st.lg.db.st.jobs.size === jobsBefore && /已完成/.test(await body()) && /服务器出错/.test(await text('#toast')), '启动失败：章节、知识点一条不少，仍显示已完成并提示错误');
  ok(await pg.evaluate(pid => new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { const g = q.result.transaction('items').objectStore('items').get('lex_' + pid); g.onsuccess = () => r(!!g.result && !g.result.deleted); }; }), pid), '启动失败：未交卷的模拟考也不动');
  st.lgFail = null;
  // 启动成功：新章节出来之前旧内容仍在，出来时一次替换
  st.genAI = kind => (kind === 'chapters' ? { status: 500, body: {} } : null);
  await pg.click('#gstart'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(2000); await st.lg.settle();
  const jl = [...st.lg.db.st.jobs.values()].at(-1);
  ok(jl.opts.replace === true && jl.opts.qtypes.join() === 'choice,tf', '重新开始：用的是重选后的题型（不含填空）', jl.opts.qtypes.join());
  ok(st.rowsOf(UA).filter(r => ['lc', 'lk'].includes(r.kind) && !r.deleted).map(r => r.id).sort().join() === contentBefore, '新章节生成出错时：旧内容仍在');
  ok(await pg.evaluate(pid => new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { const g = q.result.transaction('items').objectStore('items').get('lex_' + pid); g.onsuccess = () => r(!!g.result && !g.result.deleted); }; }), pid), '启动成功但新章节生成出错：未交卷的模拟考仍在（和旧内容一样等替换时才作废）');
  st.genAI = null;
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  await pg.click('#gretry'); await sleep(1500); await st.lg.settle();
  ok([...st.lg.db.st.jobs.values()].at(-1).phase === 'chapters_review' && !st.rowsOf(UA).some(r => r.kind === 'lc' && !r.deleted && r.id === c1.id), '新章节写入时旧章节一起替换，任务到章节待确认');
  await pg.goto(B + '#/'); await sleep(1500);
  { const jid = [...st.lg.db.st.jobs.values()].at(-1).id; const t0 = Date.now(); while (Date.now() - t0 < 15000 && !(await pg.evaluate(jid => (localStorage.getItem('zw_replaced') || '').includes(jid), jid))) await sleep(500);
  }
  ok(await pg.evaluate(pid => new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { const g = q.result.transaction('items').objectStore('items').get('lex_' + pid); g.onsuccess = () => r(!g.result || g.result.deleted); }; }), pid), '替换之后：未交卷的模拟考作废');
  const homeBtn1 = await text('.proj .cont');
  ok(/错题本/.test(homeBtn0) && /开始学习/.test(homeBtn1) && !/错题本/.test(homeBtn1), '替换之后：首页主按钮回到「开始学习」，不再指向旧的学习位置', `${homeBtn0} → ${homeBtn1}`);
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle(); await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/已完成/, 15000), '重新开始 → 两次确认 → 完成');
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  ok(!(await pg.isChecked('.gqt[value="fill"]')) && await pg.isChecked('.gqt[value="' + (await pg.locator('.gqt').first().getAttribute('value')) + '"]'), '再次重新生成：题型默认沿用上一次任务的选择');
  // R28-21：设备 A 在替换之后新开模拟考；设备 B（同账号、独立本机存储）第一次打开，不得作废这场考试
  await pg.goto(B + '#/exam/' + pid); await sleep(600); await pg.click('#start'); await sleep(600);
  const lexOnServer = () => st.rows.get(UA + '|lex_' + pid);
  { const t0 = Date.now(); while (Date.now() - t0 < 30000 && !(lexOnServer() && !lexOnServer().deleted && !lexOnServer().data?.submitted)) { await pg.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(1000); } }
  ok(!!lexOnServer() && !lexOnServer().deleted, '设备 A：替换后新开的模拟考已同步到服务器');
  { const ctx2 = await b.newContext({ viewport: { width: 390, height: 820 } }); await install(ctx2, st);
    const pg2 = await ctx2.newPage(); pg2.on('pageerror', e => errs.push('B: ' + e.message));
    await pg2.goto(B + '#/'); await sleep(800); await L.login(pg2, 'a@test', 'pw-aaaa', 'learn'); await sleep(2500);
    await pg2.goto(B + '#/'); await sleep(3000); await pg2.goto(B + '#/p/' + pid); await sleep(1500); await pg2.goto(B + '#/'); await sleep(1500);
    await pg2.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(12000);
    const local = await pg2.evaluate(pid => new Promise(r => { const q = indexedDB.open('study-cards'); q.onsuccess = () => { const g = q.result.transaction('items').objectStore('items').get('lex_' + pid); g.onsuccess = () => r(g.result ? { deleted: !!g.result.deleted } : null); }; }), pid);
    ok(local && !local.deleted && !lexOnServer().deleted, '设备 B 打开后：替换之后新开的模拟考在两边都保留', JSON.stringify(local));
    await ctx2.close(); }
  await pg.evaluate(() => { location.hash = '#/'; }); await sleep(300); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o').catch(() => {}); await sleep(300);
  // R28-22：已有 AI 生成内容时，任务停止后再开始也按「重新生成」处理（带 replace）
  st.genAI = kind => (kind === 'chapters' ? { status: 500, body: {} } : null);
  await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  await pg.click('#gstart'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(2000); await st.lg.settle();
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  await pg.click('#gcancel'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(800);
  ok(/已停止/.test(await body()) && /重新开始生成/.test(await text('#gstart')), '有生成内容时任务停止后：按钮仍是「重新开始生成」');
  st.genAI = null;
  await pg.click('#gstart'); await sleep(200);
  ok(/将被替换/.test(await text('.ui-mask:not(.ui-out) .zw-ask')), '停止后重新开始：确认框写明替换');
  await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(2000); await st.lg.settle();
  const jr = [...st.lg.db.st.jobs.values()].at(-1);
  ok(jr.opts.replace === true && jr.phase === 'chapters_review' && jr.plan?.replaced === true, '停止后重新开始：带 replace，生成了新章节', `${jr.phase} ${jr.opts.replace}`);
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle(); await pg.click('#gconfirm'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/已完成/, 15000), '停止后重新开始 → 完成');
  // Issue #47：服务商为「其他（OpenAI 兼容接口）」时可以生成；云端检查接口地址，解析到内网时出错并说明原因，不发请求
  st.dns = { 'intra.example.com': ['10.0.0.5'] };
  st.aiKey('a@test', 'custom', 'sk-custom-1234', 'https://intra.example.com/v1'); st.ai.prefs[UA].provider = 'custom'; st.ai.prefs[UA].models.custom = 'm1';
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1500);
  ok(!(await pg.locator('#gstart').isDisabled()) && !/暂不支持自定义接口/.test(await body()) && /m1/.test(await text('.kv a')), '自定义接口：可以开始，显示所选模型', await text('.kv a'));
  const up0 = st.ai.upstream.length;
  await pg.click('#gstart'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1500); await st.lg.settle();
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1500);
  ok(/接口地址须为公网地址/.test(await body()) && st.ai.upstream.length === up0, '自定义接口解析到内网：任务出错并提示「接口地址须为公网地址」，不发请求', (await body()).slice(0, 60).replace(/\n/g, ' '));
  ok(await pg.locator('#gai').getAttribute('href') === '#/settings/ai' && await pg.locator('#gretry').count() === 1, '任务出错时：有去「AI 服务」的入口（R52-1），仍可继续');
  await pg.click('#gcancel'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(800);
  st.aiKey('a@test', 'custom', 'sk-custom-1234', 'https://llm.example.com/v1');
  await pg.click('#gstart'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(1500); await st.lg.settle();
  ok(await waitText(/章节待确认/, 15000) && st.ai.upstream.length > up0 && st.ai.upstream.slice(up0).every(u => u.url.startsWith('https://llm.example.com/v1/')), '自定义接口公网地址：正常生成到「章节待确认」，请求发到该接口');
  st.ai.prefs[UA].provider = 'openai';
  // R28-25：开始生成后离开生成页（页面内跳转，不重新加载），云端写好章节后再回来：首页、章节、确认后的状态都要是新的
  { const hnav = async h => { await pg.evaluate(x => { location.hash = x; }, h); await sleep(1000); };
    await hnav('#/'); await pg.click('#new-p'); await sleep(300); await pg.fill('.ui-mask:not(.ui-out) .zw-ask .pi', '离开再回来'); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(800);
    const p2 = (await pg.evaluate(() => location.hash)).replace('#/pm/', '');
    await hnav('#/gen/' + p2); await pg.click('#gpaste'); await sleep(200); await pg.fill('#gtxt', '第一節 簿記の基礎。資産・負債・純資産の関係を説明する。'.repeat(20)); await pg.click('#gpaste-ok'); await sleep(800);
    await pg.click('#gstart'); await sleep(200); await pg.click('.ui-mask:not(.ui-out) .zw-ask .o'); await sleep(300);
    await hnav('#/'); await st.lg.settle(); await sleep(300);
    const jr2 = [...st.lg.db.st.jobs.values()].at(-1);
    await hnav('#/p/' + p2); await hnav('#/');
    const card = await pg.evaluate(id => document.querySelector(`a[href="#/p/${id}"] .muted`)?.innerText || '', p2);
    ok(jr2.phase === 'chapters_review' && /^2 章/.test(card), 'R28-25：离开生成页期间生成了章节，回首页显示章节数', `${jr2.phase} 「${card}」`);
    await hnav('#/pm/' + p2);
    ok(/第一章 基础/.test(await body()), 'R28-25：「检查章节」里有生成的章节');
    await hnav('#/gen/' + p2);
    const orig = st.lg.ai.handle; st.lg.ai.handle = async (u, init) => { await sleep(4000); return orig(u, init); };
    await pg.click('#gconfirm'); await sleep(1500);
    const bd2 = await body();
    ok(/正在生成知识点/.test(bd2) && !/章节待确认/.test(bd2) && await pg.locator('#gconfirm').count() === 0, 'R28-25：确认后立即显示「正在生成知识点」，不再显示确认按钮', bd2.slice(0, 40).replace(/\n/g, ' '));
    ok(await waitText(/知识点待确认/, 30000), 'R28-25：之后自动更新到「知识点待确认」');
    st.lg.ai.handle = orig; await st.lg.settle(); }
  // 003 没执行：提示暂不可用
  st.lgMissing = true;
  await pg.goto(B + '#/'); await sleep(300); await pg.goto(B + '#/gen/' + pid); await sleep(1200);
  ok(/AI 生成服务暂不可用/.test(await body()), '表不存在：AI 生成服务暂不可用');
  st.lgMissing = false;
  ok(errs.length === 0, '没有页面错误', errs.slice(0, 3).join(' | '));
  await b.close();
  console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

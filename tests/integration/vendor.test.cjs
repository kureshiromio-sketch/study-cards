// 日语分词库 kuromoji 移到共用位置 vendor/kuromoji/（Issue #61）的专项测试。
// 自带一个本地服务器（可以在「上线版」和「当前版」两个目录之间切换，用来模拟已安装用户升级和回滚），不依赖 8765 端口。
// 服务器对所有文件返回 Cache-Control: no-store，所以「服务器没有收到请求」只能是 service worker 的缓存起了作用，不会是浏览器的 HTTP 缓存。
// 运行：node tests/integration/vendor.test.cjs      （需要能取到基线提交；取不到时相关用例记 NOT RUN，整组算失败）
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const { execSync } = require('child_process');
const fake = require('./fake-supabase.cjs');

const NEW = path.resolve(__dirname, '../..');
// 基线：书读 1.03 / 单词go 1.04 上线时的提交（kuromoji 还在 reader/vendor/）。固定写死，不跟着 main 走
const BASE_SHA = 'cf0c2652cc776b94beb6a24eaec197fe5e1e03fc';
const BASE_DIR = process.env.VENDOR_BASE_DIR || '/tmp/sc-vendor-base';
const PORT = +(process.env.VENDOR_PORT || 8767);
const ORIGIN = `http://localhost:${PORT}`;
const VENDOR = 'vendor-kuromoji-v1';
const FILES = ['kuromoji.js', ...['base', 'cc', 'check', 'tid', 'tid_map', 'tid_pos', 'unk', 'unk_char', 'unk_compat', 'unk_invoke', 'unk_map', 'unk_pos'].map(n => `dict/${n}.dat.gz`)];
const JA = '私は東京大学で日本語を勉強しています。昨日、友達と美味しい寿司を食べました。';
const sleep = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0, notRun = 0;
const ok = (id, cond, info = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${id}  ${typeof info === 'string' ? info : JSON.stringify(info)}`.slice(0, 900)); cond ? pass++ : fail++; };
const skip = (id, why) => { console.log(`NOT RUN  ${id}  ${why}`); notRun++; };

function prepareBase() {
  const have = () => fs.existsSync(path.join(BASE_DIR, 'reader/vendor/dict/base.dat.gz')) && fs.existsSync(path.join(BASE_DIR, 'reader/sw.js'));
  if (have()) return true;
  const git = c => execSync(`git ${c}`, { cwd: NEW, stdio: 'pipe' }).toString();
  try { git('worktree prune'); } catch {}
  try { git(`cat-file -e ${BASE_SHA}^{commit}`); } catch { try { git(`fetch -q --depth=1 origin ${BASE_SHA}`); } catch {} }
  try { git(`worktree add -f --detach ${BASE_DIR} ${BASE_SHA}`); } catch {}
  return have();
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.gz': 'application/gzip', '.txt': 'text/plain; charset=utf-8' };
function startServer() {
  const S = { root: NEW, log: [], fail: new Set(), delay: 0 }; // delay：每个请求晚多少毫秒才回应（模拟慢网络）
  S.server = http.createServer((req, res) => {
    let p; try { p = decodeURIComponent(new URL(req.url, ORIGIN).pathname); } catch { res.writeHead(400); return res.end(); }
    S.log.push(p);
    const head = { 'cache-control': 'no-store' };
    const root = S.root, failed = S.fail.has(p); // 收到请求时就定下来，不受延迟期间切换目录的影响
    const send = () => {
      if (failed) { res.writeHead(503, head); return res.end('unavailable'); }
      const f = path.join(root, p.endsWith('/') ? p + 'index.html' : p);
      if (!f.startsWith(root + path.sep)) { res.writeHead(403, head); return res.end(); }
      fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404, head); return res.end('not found'); }
        res.writeHead(200, { ...head, 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'content-length': buf.length }); res.end(buf);
      });
    };
    S.delay > 0 ? setTimeout(send, S.delay) : send();
  });
  S.mark = () => { S.log.length = 0; };
  S.hits = re => S.log.filter(p => re.test(p));
  return new Promise(res => S.server.listen(PORT, '127.0.0.1', () => res(S)));
}
// 分词库文件的请求：新位置、旧位置、两者都算（不含加载入口 shared/kuromoji.js，它是普通的小模块）
const NEW_PATHS = /^\/vendor\/kuromoji\//, OLD_PATHS = /^\/reader\/vendor\/(kuromoji\.js$|dict\/)/, ANY = /^\/vendor\/kuromoji\/|^\/reader\/vendor\/(kuromoji\.js$|dict\/)/;

async function newCtx(browser, opts = {}) {
  const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 412, height: 860 }, ...opts });
  const st = fake.createState(); await fake.install(ctx, st);
  await ctx.addInitScript(s => { try { const k = 'sb-cymouumznkfprjzrlhlp-auth-token'; if (!localStorage.getItem(k)) localStorage.setItem(k, s); } catch {} }, JSON.stringify(st.session('a@test'))); // try：没有存储权限的空白文档里也会执行
  await ctx.route(/api\.(openai|anthropic|deepseek)\.com|dashscope\.aliyuncs\.com/, r => r.fulfill({ status: 500, body: 'blocked in tests' }));
  ctx.errs = [];
  ctx.on('page', p => { p.on('pageerror', e => ctx.errs.push(e.message)); p.on('dialog', d => d.accept().catch(() => {})); });
  return ctx;
}
// 等这个页面所在范围的 service worker 装好并接管页面；update 为真时先检查一次更新
async function settle(page, update = false) {
  return page.evaluate(async update => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    let reg = null; for (let i = 0; i < 100 && !(reg = await navigator.serviceWorker.getRegistration()); i++) await sleep(100);
    if (!reg) return 'no registration';
    if (update) { try { await reg.update(); } catch {} await sleep(300); }
    for (let i = 0; i < 300; i++) { if (!reg.installing && !reg.waiting && reg.active && reg.active.state === 'activated' && navigator.serviceWorker.controller) return 'ok'; await sleep(100); }
    return `timeout installing=${!!reg.installing} waiting=${!!reg.waiting} active=${reg.active && reg.active.state} controller=${!!navigator.serviceWorker.controller}`;
  }, update);
}
async function openReader(ctx) { const p = await ctx.newPage(); await p.goto(ORIGIN + '/reader/'); await p.waitForLoadState('load'); const s = await settle(p); if (s !== 'ok') throw new Error('书读 service worker 没有就绪：' + s); await p.waitForTimeout(400); return p; }
async function importJa(p) {
  await p.goto(ORIGIN + '/reader/#/import'); await p.waitForTimeout(300);
  await p.fill('#paste', JA); await p.click('#go'); await p.waitForURL(/#\/read\//, { timeout: 15000 });
  return p.url().split('#/read/')[1];
}
// 等当前打开的书分完词，返回 [{t,w,r,base,pos}]（按句子顺序）
async function tokens(p, timeout = 60000) {
  await p.waitForFunction(() => { const r = window.__shudu && window.__shudu.reader; return r && r.sent && r.sent.size > 0 && [...r.sent.keys()].every(k => Array.isArray(r.toks.get(k))); }, null, { timeout });
  return p.evaluate(() => { const r = window.__shudu.reader; return { lang: r.lang, toks: [...r.sent.keys()].flatMap(k => r.toks.get(k).map(x => ({ t: x.t, w: x.w, r: x.r, base: x.base, pos: x.pos }))) }; });
}
// 问接管这个页面的 service worker「认不认识共用的分词库缓存」（shared/kuromoji.js 加载前问的同一句）：回答缓存名；1.5 秒没有回答返回 null
const askSw = p => p.evaluate(() => new Promise(res => { const c = navigator.serviceWorker.controller; if (!c) return res('no controller'); const ch = new MessageChannel(); ch.port1.onmessage = e => res(e.data); c.postMessage('vendor-kuromoji?', [ch.port2]); setTimeout(() => res(null), 1500); }));
const cacheMap = p => p.evaluate(async () => { const out = {}; for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map(r => new URL(r.url).pathname); return out; });
const kuroIn = (m, pred) => Object.entries(m).filter(([k]) => pred(k)).flatMap(([, v]) => v).filter(p => ANY.test(p));
const readingOf = (g, t) => (g.toks.find(x => x.t === t) || {}).r;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const once13 = (S, re, dir) => FILES.every(f => S.hits(re).filter(p => p === dir + f).length === 1) && S.hits(re).length === FILES.length;

(async () => {
  // ---- 不用浏览器的核对 ----
  {
    const sw = n => fs.readFileSync(path.join(NEW, n, 'sw.js'), 'utf8');
    const block = s => { const a = s.indexOf('// ---- 共用的日语分词库缓存'), b = s.indexOf('// ---- 共用段结束 ----'); return a >= 0 && b > a ? s.slice(a, b) : null; };
    const r = block(sw('reader')), w = block(sw('wordgo'));
    ok('V01 书读和单词go 的 sw.js 里共用缓存一段逐字相同', !!r && r === w && r.includes(`const VENDOR = "${VENDOR}";`), r ? `长度 ${r.length}` : '找不到标记');
    ok('V02 共用缓存名不以任何 App 的缓存前缀开头（不会被各自的清理删掉）', !/^(study-cards-|shudu-|wordgo-|zhiwanwu-)/.test(VENDOR) && ['', 'learn', 'reader', 'wordgo'].every(n => !new RegExp(`startsWith\\("${VENDOR.slice(0, 6)}`).test(sw(n))));
    const moved = FILES.every(f => fs.existsSync(path.join(NEW, 'vendor/kuromoji', f))) && fs.existsSync(path.join(NEW, 'vendor/kuromoji/LICENSE-2.0.txt'));
    const gone = !fs.existsSync(path.join(NEW, 'reader/vendor/kuromoji.js')) && !fs.existsSync(path.join(NEW, 'reader/vendor/dict'));
    const refs = ['reader/reader.js', 'wordgo/wordgo.js', 'app.js', 'learn/learn.js'].filter(f => /vendor\/dict\/|reader\/vendor\/kuromoji|"vendor\/kuromoji\.js"/.test(fs.readFileSync(path.join(NEW, f), 'utf8')));
    ok('V03 文件已移到 vendor/kuromoji/（分词库、12 个词典文件、许可证），旧位置没有残留，代码里没有旧路径', moved && gone && !refs.length, { moved, gone, refs });
    // 线上网址带 /study-cards/ 前缀：把共用段放到假的 service worker 环境里执行，核对路径换算
    const env = loc => { const on = {}; return { on, vendorUrl: new Function('self', r + '\nreturn vendorUrl;')({ location: new URL(loc), addEventListener: (t, fn) => { (on[t] ||= []).push(fn); } }) }; };
    const vu = loc => env(loc).vendorUrl;
    const a = vu('https://example.github.io/study-cards/reader/sw.js'), b = vu('https://example.github.io/study-cards/wordgo/sw.js');
    const cases = [['/study-cards/vendor/kuromoji/dict/base.dat.gz', '/study-cards/vendor/kuromoji/dict/base.dat.gz'], ['/study-cards/vendor/kuromoji/kuromoji.js', '/study-cards/vendor/kuromoji/kuromoji.js'],
      ['/study-cards/reader/vendor/dict/base.dat.gz', '/study-cards/vendor/kuromoji/dict/base.dat.gz'], ['/study-cards/reader/vendor/kuromoji.js', '/study-cards/vendor/kuromoji/kuromoji.js'],
      ['/study-cards/reader/vendor/pinyin-pro.js', null], ['/study-cards/reader/vendor/en_ipa.txt', null], ['/study-cards/reader/reader.js', null], ['/study-cards/shared/kuromoji.js', null], ['/study-cards/vendor/supabase.js', null], ['/study-cards/reader/vendor/dict/a/b.gz', null]];
    const wrong = cases.filter(([p, want]) => a(p) !== want || b(p) !== want).map(c => c[0]);
    ok('V03b 路径换算（带 /study-cards/ 前缀）：新位置原样、旧位置换到新位置、其他文件不受影响', !wrong.length, wrong);
    // 共用段只登记一个事件：回答页面的那一问（R80-1）。问对了回答缓存名，别的消息、没带回信口的都不理
    const on = env('https://example.github.io/study-cards/reader/sw.js').on, said = [];
    const say = (data, withPort = true) => { const got = []; try { for (const fn of on.message || []) fn({ data, ports: withPort ? [{ postMessage: v => got.push(v) }] : [] }); } catch (e) { got.push('threw ' + e.message); } said.push(got); return got; };
    ok('V03c 共用段对「vendor-kuromoji?」回答缓存名，对别的消息和没带回信口的不回答、不出错', same(Object.keys(on), ['message']) && on.message.length === 1 && same(say('vendor-kuromoji?'), [VENDOR]) && same(say('vendor-kuromoji?', false), []) && same(say('other'), []) && same(say({ type: 'x' }), []) && same(say(undefined), []), said);
  }

  const haveBase = prepareBase();
  const S = await startServer();
  const browser = await chromium.launch();
  let gNew = null, gOld = null;
  try {
    // ---- A 全新安装：书读先用 ----
    {
      S.root = NEW; S.mark();
      const ctx = await newCtx(browser); const p = await openReader(ctx);
      ok('V04 书读打开时不下载分词库（按需下载）', S.hits(ANY).length === 0, S.hits(ANY).slice(0, 3));
      await importJa(p); gNew = await tokens(p);
      const words = gNew.toks.filter(x => x.w).map(x => x.t);
      ok('V05 书读日语分词和读音正确', gNew.lang === 'ja' && readingOf(gNew, '私') === 'わたし' && readingOf(gNew, '東京大学') === 'とうきょうだいがく' && readingOf(gNew, '日本語') === 'にほんご' && readingOf(gNew, '勉強') === 'べんきょう' && readingOf(gNew, '寿司') === 'すし' && gNew.toks.find(x => x.t === '食べ')?.base === '食べる' && !ctx.errs.length,
        { n: gNew.toks.length, words: words.slice(0, 12), errs: ctx.errs.slice(0, 2) });
      // 界面：句子里的词可点，点了以后读音行显示假名
      await p.locator('.t', { hasText: '勉強' }).first().click(); await p.waitForTimeout(300);
      const rd = await p.evaluate(() => [...document.querySelectorAll('.rd')].map(e => e.textContent).filter(Boolean));
      ok('V06 点词后读音行显示假名', rd.includes('べんきょう'), rd);
      ok('V07 分词库和 12 个词典文件各下载一次，都来自新位置', once13(S, ANY, '/vendor/kuromoji/') && S.hits(OLD_PATHS).length === 0, { n: S.hits(ANY).length, old: S.hits(OLD_PATHS).length });
      await p.waitForTimeout(500);
      let m = await cacheMap(p);
      ok('V08 13 个文件都在共用缓存里，书读自己的缓存里没有', (m[VENDOR] || []).length === 13 && FILES.every(f => m[VENDOR].includes('/vendor/kuromoji/' + f)) && kuroIn(m, k => k !== VENDOR).length === 0, { vendor: (m[VENDOR] || []).length, elsewhere: kuroIn(m, k => k !== VENDOR) });
      S.mark(); await p.reload(); await settle(p); const g2 = await tokens(p);
      ok('V09 刷新后再分词：结果相同，服务器没有收到分词库请求（用的是缓存）', same(g2, gNew) && S.hits(ANY).length === 0, { hits: S.hits(ANY).length });

      // 单词go：同一个浏览器里（同一个站点）
      S.mark();
      const w = await ctx.newPage(); await w.goto(ORIGIN + '/wordgo/'); await w.waitForLoadState('load'); const ws = await settle(w); await w.waitForTimeout(1200);
      ok('V10 单词go 正常打开时不下载分词库', ws === 'ok' && S.hits(ANY).length === 0, { ws, hits: S.hits(ANY).slice(0, 3) });
      const wt = await w.evaluate(async ja => { const m = await import('../shared/kuromoji.js'); const t = await m.loadKuromoji(); return { dir: m.KUROMOJI_DIR, toks: t.tokenize(ja).map(x => [x.surface_form, x.reading]) }; }, '日本語を勉強しています。');
      ok('V11 单词go 用同一个入口加载分词库并分词', wt.dir === '/vendor/kuromoji/' && wt.toks.some(x => x[0] === '日本語' && x[1] === 'ニホンゴ') && wt.toks.some(x => x[0] === '勉強' && x[1] === 'ベンキョウ'), wt.toks.slice(0, 4));
      m = await cacheMap(w);
      ok('V12 词典只下载一份：书读下载过以后，单词go 加载时服务器没有收到请求，单词go 自己的缓存里也没有', S.hits(ANY).length === 0 && (m[VENDOR] || []).length === 13 && kuroIn(m, k => k !== VENDOR).length === 0, { hits: S.hits(ANY).length, elsewhere: kuroIn(m, k => k !== VENDOR) });

      // 刷题、知万物：照常打开，装上各自的 service worker 后不影响共用缓存
      S.mark(); const before = ctx.errs.length;
      const q = await ctx.newPage(); await q.goto(ORIGIN + '/'); await q.waitForLoadState('load'); const qs = await settle(q); await q.waitForTimeout(1200);
      const qText = (await q.innerText('body').catch(() => '')).trim();
      const l = await ctx.newPage(); await l.goto(ORIGIN + '/learn/'); await l.waitForLoadState('load'); const ls = await settle(l); await l.waitForTimeout(1200);
      await q.reload(); await settle(q); await q.waitForTimeout(800);
      m = await cacheMap(q);
      ok('V13 刷题正常打开、没有报错、不请求分词库', qs === 'ok' && qText.length > 12 && !/启动失败|加载超时/.test(qText) && ctx.errs.length === before && S.hits(ANY).length === 0, { qs, text: qText.slice(0, 30), errs: ctx.errs.slice(before, before + 2) });
      ok('V14 刷题、知万物的 service worker 激活后，共用缓存仍然完整', ls === 'ok' && (m[VENDOR] || []).length === 13 && Object.keys(m).some(k => k.startsWith('study-cards-')) && Object.keys(m).some(k => k.startsWith('zhiwanwu-')), Object.keys(m));
      // 刷题的 service worker 管整个站点：书读、单词go 自己的 service worker 还没接管时（第一次打开的头几秒、或它们安装失败时），
      // 页面对分词库的请求会经过刷题的 service worker。它只放行，不存进刷题的缓存（否则 18 MB 会多存一份，而且不会被清掉）
      const viaRoot = await q.evaluate(async () => { const ctl = navigator.serviceWorker.controller?.scriptURL || ''; const out = []; for (const f of ['dict/unk_char.dat.gz', 'kuromoji.js']) { const r = await fetch('/vendor/kuromoji/' + f); out.push(r.status); await r.arrayBuffer(); } return { ctl: new URL(ctl || location.href).pathname, out }; });
      await q.waitForTimeout(600); m = await cacheMap(q);
      ok('V14b 刷题的 service worker 放行分词库请求，但不存进刷题的缓存', viaRoot.ctl === '/sw.js' && same(viaRoot.out, [200, 200]) && kuroIn(m, k => k !== VENDOR).length === 0 && (m[VENDOR] || []).length === 13, { viaRoot, stray: kuroIn(m, k => k !== VENDOR) });
      // 页面加载分词库之前先问接管它的 service worker（R80-1）：书读、单词go 的回答，刷题、知万物的不回答
      const ans = { reader: await askSw(p), wordgo: await askSw(w), root: await askSw(q), learn: await askSw(l) };
      ok('V14c 书读、单词go 的 service worker 回答共用缓存名；刷题、知万物的不回答', ans.reader === VENDOR && ans.wordgo === VENDOR && ans.root === null && ans.learn === null, ans);
      await ctx.close();
    }

    // ---- B 全新安装：单词go 先用，书读后用 ----
    {
      S.root = NEW; S.mark();
      const ctx = await newCtx(browser);
      const w = await ctx.newPage(); await w.goto(ORIGIN + '/wordgo/'); await w.waitForLoadState('load'); await settle(w); await w.waitForTimeout(800);
      const n = await w.evaluate(async ja => { const m = await import('../shared/kuromoji.js'); const t = await m.loadKuromoji(); return t.tokenize(ja).length; }, JA);
      const first = once13(S, ANY, '/vendor/kuromoji/');
      S.mark(); const p = await openReader(ctx); await importJa(p); const g = await tokens(p);
      ok('V15 反过来也一样：单词go 先下载，书读再用时服务器没有收到请求，分词结果相同', n > 10 && first && S.hits(ANY).length === 0 && same(g, gNew), { first, hits: S.hits(ANY).length });
      await ctx.close();
    }

    // ---- C 出错和重试 ----
    {
      S.root = NEW; S.mark();
      const ctx = await newCtx(browser); const p = await openReader(ctx);
      S.fail.add('/vendor/kuromoji/dict/base.dat.gz');
      const e1 = await p.evaluate(async () => { const m = await import('../shared/kuromoji.js'); try { await m.loadKuromoji(); return 'resolved'; } catch (e) { return e.message + '|' + e.code; } });
      let m = await cacheMap(p);
      const badCached = (m[VENDOR] || []).includes('/vendor/kuromoji/dict/base.dat.gz');
      await importJa(p); await p.waitForTimeout(2500);
      const toast = await p.evaluate(() => document.querySelector('#toast')?.textContent || '');
      S.fail.clear();
      const e2 = await p.evaluate(async ja => { const m = await import('../shared/kuromoji.js'); try { const t = await m.loadKuromoji(); return t.tokenize(ja).length; } catch (e) { return e.message; } }, JA);
      ok('V16 词典下载失败：提示「日语词典加载失败」，出错的响应不进缓存；恢复后再调用能成功', e1 === '日语词典加载失败|kuromoji' && !badCached && /日语词典加载失败/.test(toast) && typeof e2 === 'number' && e2 > 10, { e1, badCached, toast, e2 });
      await ctx.close();
    }

    if (!haveBase) {
      for (const id of ['V17', 'V17b', 'V18', 'V19', 'V20', 'V21', 'V22', 'V23', 'V24', 'V25', 'V26', 'V26b', 'V27', 'V28', 'V30']) skip(id, `基线提交 ${BASE_SHA.slice(0, 7)} 取不到（git fetch 失败），升级和回滚用例没有运行`);
    } else {
      // ---- D 已安装用户升级：旧位置已经下载过词典 ----
      {
        S.root = BASE_DIR; S.mark();
        const ctx = await newCtx(browser); const p = await openReader(ctx);
        await importJa(p); gOld = await tokens(p); await p.waitForTimeout(500);
        let m = await cacheMap(p);
        ok('V17 基线（上线版）：分词库在旧位置，存在书读自己的词典缓存里', once13(S, ANY, '/reader/vendor/') && (m['shudu-dict-v1'] || []).filter(x => OLD_PATHS.test(x)).length === 13 && !m[VENDOR], { hits: S.hits(ANY).length, dict: (m['shudu-dict-v1'] || []).length });
        ok('V18 新旧版本对同一段日语的分词和读音逐项相同', same(gOld, gNew), { old: gOld.toks.length, nu: gNew.toks.length });
        const oldAns = await askSw(p);
        ok('V17b 上线版的 service worker 不回答这一问（新页面据此知道要等新版接管）', oldAns === null, oldAns);
        const book = p.url().split('#/read/')[1];
        await p.goto(ORIGIN + '/reader/#/'); await p.waitForTimeout(300);
        S.root = NEW; S.mark();                      // 上线
        await p.reload(); const s = await settle(p, true); await p.waitForTimeout(500);
        m = await cacheMap(p);
        ok('V19 升级后：已下载的 13 个文件自动搬进共用缓存，旧缓存里不再有，其余词典缓存不动', s === 'ok' && (m[VENDOR] || []).length === 13 && FILES.every(f => m[VENDOR].includes('/vendor/kuromoji/' + f)) && kuroIn(m, k => k !== VENDOR).length === 0, { s, vendor: (m[VENDOR] || []).length, left: kuroIn(m, k => k !== VENDOR).slice(0, 3) });
        await p.goto(ORIGIN + '/reader/#/read/' + book); const g = await tokens(p);
        ok('V20 升级后打开原来的日语书：分词和读音与升级前相同，没有重新下载（新旧位置都没有请求）', same(g, gOld) && S.hits(ANY).length === 0 && !ctx.errs.length, { hits: S.hits(ANY).slice(0, 3), errs: ctx.errs.slice(0, 2) });
        await ctx.setOffline(true); await p.reload().catch(() => {}); await p.waitForTimeout(800);
        let off = null; try { off = await tokens(p, 20000); } catch (e) { off = { err: String(e.message).slice(0, 80) }; }
        await ctx.setOffline(false);
        ok('V21 升级后断网：日语书仍能分词', same(off, gOld), off.err || off.toks.length);
        await ctx.close();
      }
      // ---- E 已安装用户升级：之前没下载过词典 ----
      {
        S.root = BASE_DIR; S.mark();
        const ctx = await newCtx(browser); const p = await openReader(ctx);
        const none = S.hits(ANY).length === 0;
        S.root = NEW; S.mark();
        await p.reload(); const s = await settle(p, true); await p.waitForTimeout(400);
        await importJa(p); const g = await tokens(p); await p.waitForTimeout(400);
        const m = await cacheMap(p);
        ok('V22 升级前没下载过词典：升级后从新位置各下载一次，分词正常，不请求旧位置', none && s === 'ok' && same(g, gNew) && once13(S, ANY, '/vendor/kuromoji/') && S.hits(OLD_PATHS).length === 0 && (m[VENDOR] || []).length === 13, { s, hits: S.hits(ANY).length, old: S.hits(OLD_PATHS).length });
        await ctx.close();
      }
      // ---- F 升级时还开着的旧页面（不刷新）：旧代码继续请求旧路径 ----
      {
        S.root = BASE_DIR; S.mark();
        const ctx = await newCtx(browser); const p = await openReader(ctx);
        await p.goto(ORIGIN + '/reader/#/import'); await p.waitForTimeout(300);
        S.root = NEW; S.mark();
        const s = await settle(p, true); await p.waitForTimeout(600); // 只更新 service worker，页面不刷新，页面里还是旧版代码
        const stale = await p.evaluate(() => !!document.querySelector('script[src*="kuromoji"]') === false && typeof window.kuromoji === 'undefined');
        await p.fill('#paste', JA); await p.click('#go'); await p.waitForURL(/#\/read\//, { timeout: 15000 });
        const g = await tokens(p);
        ok('V23 升级时没刷新的旧页面：旧路径的请求由新 service worker 转到新位置，分词正常，服务器没有收到旧路径的请求', s === 'ok' && stale && same(g, gOld) && S.hits(OLD_PATHS).length === 0 && once13(S, ANY, '/vendor/kuromoji/'), { s, old: S.hits(OLD_PATHS).slice(0, 2), nu: S.hits(NEW_PATHS).length });
        await ctx.close();
      }
      // ---- G 新旧交替的几秒：新页面已经在请求新位置，但接管页面的还是旧 service worker ----
      {
        S.root = BASE_DIR; S.mark();
        const ctx = await newCtx(browser); const p = await openReader(ctx);
        S.root = NEW;
        const st = await p.evaluate(async () => { const r = await fetch('/vendor/kuromoji/dict/unk.dat.gz'); await r.arrayBuffer(); return r.status; });
        await p.waitForTimeout(400);
        let m = await cacheMap(p);
        const strayBefore = kuroIn(m, k => k.startsWith('shudu-'));
        S.mark(); await p.reload(); const s = await settle(p, true); await p.waitForTimeout(500);
        m = await cacheMap(p);
        ok('V24 旧 service worker 存进普通缓存的词典文件，升级后搬进共用缓存，不留两份', st === 200 && strayBefore.length === 1 && s === 'ok' && (m[VENDOR] || []).includes('/vendor/kuromoji/dict/unk.dat.gz') && kuroIn(m, k => k !== VENDOR).length === 0, { strayBefore, after: kuroIn(m, k => k !== VENDOR) });
        // ---- H 回滚：把线上换回基线 ----
        await importJa(p); const g1 = await tokens(p);
        const book = p.url().split('#/read/')[1];
        await p.goto(ORIGIN + '/reader/#/'); await p.waitForTimeout(300);
        S.root = BASE_DIR; S.mark();
        await p.reload(); const s2 = await settle(p, true); await p.waitForTimeout(500);
        await p.goto(ORIGIN + '/reader/#/read/' + book); const g2 = await tokens(p);
        ok('V25 回滚到上线版：日语书仍能分词（从旧位置重新下载一次），结果相同', s2 === 'ok' && same(g1, gNew) && same(g2, gOld) && once13(S, ANY, '/reader/vendor/'), { s2, hits: S.hits(ANY).length });
        await ctx.close();
      }
      // ---- I 升级后第一次加载就要用词典（审核 R80-1）：页面已经是新代码，接管页面的还是旧 service worker ----
      // 和 D 的区别：这里不等新 service worker 接管（不调用 settle），刷新后页面马上分词
      const installed = async () => { // 上线版用户：导入过日语书，词典已经下载到旧位置
        S.root = BASE_DIR; S.delay = 0; S.mark();
        const ctx = await newCtx(browser); const p = await openReader(ctx);
        await importJa(p); const g0 = await tokens(p); await p.waitForTimeout(500);
        return { ctx, p, g0, book: p.url().split('#/read/')[1] };
      };
      const newCode = () => S.hits(/^\/shared\/kuromoji\.js$/).length > 0; // 页面确实已经是新代码（请求了新的加载入口）
      {
        const { ctx, p, g0 } = await installed();
        S.root = NEW; S.mark();                      // 上线
        const t0 = Date.now(); await p.reload();     // 停在日语书的阅读页刷新
        const g = await tokens(p); const ms = Date.now() - t0; await p.waitForTimeout(800);
        const m = await cacheMap(p);
        // 用时要明显短于等待上限（10 秒）：新 service worker 一接管就开始，不是等到上限才开始
        ok('V26 升级后停在日语书阅读页刷新：等新 service worker 接管后才取词典，没有重新下载（新旧位置都没有请求），词典已搬进共用缓存，不用等到上限', same(g0, gOld) && same(g, gOld) && newCode() && S.hits(ANY).length === 0 && (m[VENDOR] || []).length === 13 && kuroIn(m, k => k !== VENDOR).length === 0 && ms < 9000 && !ctx.errs.length,
          { ms, newCode: newCode(), hits: S.hits(ANY).length, vendor: (m[VENDOR] || []).length, left: kuroIn(m, k => k !== VENDOR).length, errs: ctx.errs.slice(0, 2) });
        await ctx.setOffline(true); await p.reload().catch(() => {}); await p.waitForTimeout(800);
        let off = null; try { off = await tokens(p, 20000); } catch (e) { off = { err: String(e.message).slice(0, 80) }; }
        await ctx.setOffline(false);
        ok('V26b 之后断网刷新：日语书仍能分词', same(off, gOld), off.err || off.toks.length);
        await ctx.close();
      }
      // ---- J 同上，慢网络：打开书架后马上点进日语书 ----
      {
        const { ctx, p, book } = await installed();
        await p.goto(ORIGIN + '/reader/#/'); await p.waitForTimeout(300);
        S.root = NEW; S.delay = 150; S.mark();       // 上线；每个请求晚 150 毫秒
        await p.reload(); await p.goto(ORIGIN + '/reader/#/read/' + book);
        const g = await tokens(p); S.delay = 0; await p.waitForTimeout(800);
        const m = await cacheMap(p);
        ok('V27 升级后打开书架马上点进日语书（每个请求延迟 150 毫秒）：没有重新下载，分词结果相同', same(g, gOld) && newCode() && S.hits(ANY).length === 0 && (m[VENDOR] || []).length === 13 && kuroIn(m, k => k !== VENDOR).length === 0 && !ctx.errs.length,
          { newCode: newCode(), hits: S.hits(ANY).length, vendor: (m[VENDOR] || []).length, left: kuroIn(m, k => k !== VENDOR).length, errs: ctx.errs.slice(0, 2) });
        await ctx.close();
      }
      // ---- K 新版 service worker 一直装不上：等待有上限，到时间照常下载，不会卡住 ----
      {
        const { ctx, p } = await installed();
        S.root = NEW; S.fail.add('/reader/sw.js'); S.mark(); // 上线，但新的 sw.js 取不到
        const t0 = Date.now(); await p.reload(); const g = await tokens(p); const ms = Date.now() - t0;
        S.fail.clear();
        ok('V28 新版 service worker 装不上时：等到上限（10 秒）后照常从新位置下载，日语书仍能分词，没有报错', same(g, gOld) && newCode() && ms >= 9500 && ms < 30000 && once13(S, ANY, '/vendor/kuromoji/') && !ctx.errs.length, { ms, newCode: newCode(), hits: S.hits(ANY).length, errs: ctx.errs.slice(0, 2) });
        await ctx.close();
      }
      // ---- M 单词go 从上线版升级后马上加载分词库（日语模式 #62 会走这条路）：等单词go 新的 service worker 接管，词典存进共用缓存 ----
      {
        S.root = BASE_DIR; S.delay = 0; S.mark();
        const ctx = await newCtx(browser);
        const w = await ctx.newPage(); await w.goto(ORIGIN + '/wordgo/'); await w.waitForLoadState('load'); const ws = await settle(w); await w.waitForTimeout(800);
        const oldAns = await askSw(w);
        S.root = NEW; S.mark();                      // 上线
        await w.reload();
        const n = await w.evaluate(async ja => { const m = await import('../shared/kuromoji.js'); const t = await m.loadKuromoji(); return t.tokenize(ja).length; }, JA);
        await w.waitForTimeout(800);
        const m = await cacheMap(w);
        ok('V30 单词go 升级后马上加载分词库：各下载一次，13 个文件都在共用缓存里，单词go 自己的缓存里没有', ws === 'ok' && oldAns === null && n > 10 && once13(S, ANY, '/vendor/kuromoji/') && (m[VENDOR] || []).length === 13 && kuroIn(m, k => k !== VENDOR).length === 0 && !ctx.errs.length,
          { ws, oldAns, n, hits: S.hits(ANY).length, vendor: (m[VENDOR] || []).length, left: kuroIn(m, k => k !== VENDOR).length, errs: ctx.errs.slice(0, 2) });
        await ctx.close();
      }
    }
    // ---- L 没有 service worker 接管页面（浏览器不支持或被禁用）：不等待 ----
    {
      S.root = NEW; S.delay = 0; S.mark();
      const ctx = await newCtx(browser, { serviceWorkers: 'block' });
      const p = await ctx.newPage(); await p.goto(ORIGIN + '/reader/'); await p.waitForLoadState('load'); await p.waitForTimeout(600);
      const ctl = await p.evaluate(() => !!(navigator.serviceWorker && navigator.serviceWorker.controller));
      await importJa(p); const t0 = Date.now(); const g = await tokens(p); const ms = Date.now() - t0;
      ok('V29 没有 service worker 接管页面时：不等待，直接下载，分词正常', !ctl && same(g, gNew) && ms < 9000 && once13(S, ANY, '/vendor/kuromoji/') && !ctx.errs.length, { ctl, ms, hits: S.hits(ANY).length, errs: ctx.errs.slice(0, 2) });
      await ctx.close();
    }
  } catch (e) { ok('V99 测试脚本运行出错', false, String(e && e.stack || e).slice(0, 600)); }
  await browser.close(); S.server.close();
  console.log(`\n${pass} passed, ${fail} failed, ${notRun} not run`);
  process.exit(fail || notRun ? 1 : 0);
})();

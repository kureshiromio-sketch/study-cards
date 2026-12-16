// 联合测试的公共工具：起浏览器、假 Supabase、直接读写共用 IndexedDB、按编号记结果
const { chromium } = require('playwright');
const fake = require('./fake-supabase.cjs');
const BASE = process.env.BASE || 'http://localhost:8765/';
const APPS = { root: '', learn: 'learn/', reader: 'reader/', wordgo: 'wordgo/' };
// 各 App 登录/同步所在的设置页（书读 1.02a 起设置分级，账号在 #/settings/account）
const results = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
function record(id, name, status, info = '') { results.push({ id, name, status, info: typeof info === 'string' ? info : JSON.stringify(info) }); console.log(`${status.padEnd(7)} ${id} ${name} ${typeof info === 'string' ? info : JSON.stringify(info)}`); }
async function newCtx(browser, opts = {}) {
  const st = fake.createState();
  const ctx = await browser.newContext({ serviceWorkers: opts.sw ? 'allow' : 'block', viewport: { width: 420, height: 860 } });
  await fake.install(ctx, st);
  // 不让任何 AI 服务商的请求真的发出去
  await ctx.route(/api\.(openai|anthropic|deepseek)\.com|dashscope\.aliyuncs\.com/, r => { st.log.push({ method: r.request().method(), path: 'AI ' + r.request().url(), body: null }); r.fulfill({ status: 500, body: '{"error":"blocked in tests"}' }); });
  ctx.errors = [];
  ctx.on('page', p => watch(p, ctx));
  return { ctx, st };
}
function watch(p, ctx) {
  p.on('pageerror', e => ctx.errors.push(`${p.url()} pageerror ${e.message}`));
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|blocked in tests|AuthRetryableFetchError|Failed to fetch|status of 50/.test(m.text())) ctx.errors.push(`${p.url()} console ${m.text()}`); });
  p.on('dialog', d => { ctx.dialogs = (ctx.dialogs || []); ctx.dialogs.push(d.message()); if (ctx.onDialog) return ctx.onDialog(d, p); d.dismiss().catch(() => {}); });
}
async function open(ctx, app, hash = '') { const p = await ctx.newPage(); await p.goto(BASE + APPS[app] + hash); await p.waitForLoadState('load'); await sleep(600); return p; }
// 直接操作共用的 IndexedDB "study-cards"（items + meta）
async function idb(page, fn, arg) {
  return page.evaluate(async ([src, arg]) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('study-cards'); r.onupgradeneeded = () => { r.result.createObjectStore('items', { keyPath: 'id' }); r.result.createObjectStore('meta'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = (stores, mode, f) => new Promise((res, rej) => { const t = db.transaction(stores, mode); let out; const r = f(t, v => (out = v)); t.oncomplete = () => res(out === undefined ? r : out); t.onerror = () => rej(t.error); });
    const api = {
      all: () => new Promise(res => { const r = db.transaction('items').objectStore('items').getAll(); r.onsuccess = () => res(r.result); }),
      meta: () => new Promise(res => { const out = {}; const c = db.transaction('meta').objectStore('meta').openCursor(); c.onsuccess = e => { const k = e.target.result; if (k) { out[k.key] = k.value; k.continue(); } else res(out); }; }),
      put: list => tx('items', 'readwrite', t => { for (const it of list) t.objectStore('items').put(it); }),
      setMeta: obj => tx('meta', 'readwrite', t => { for (const [k, v] of Object.entries(obj)) v === null ? t.objectStore('meta').delete(k) : t.objectStore('meta').put(v, k); }),
    };
    const f = eval('(' + src + ')'); const out = await f(api, arg); db.close(); return out;
  }, [fn.toString(), arg]);
}
async function login(page, email, pw, app = 'root') {
  await page.goto(BASE + APPS[app] + '#/settings'); await sleep(800);
  if (!(await page.$('#em'))) { await page.goto(BASE + APPS[app] + '#/settings/account'); await sleep(800); } // 账号放在二级页面的 App
  await page.fill('#em', email); await page.fill('#pw', pw); await page.click('#login');
  await page.waitForFunction(() => /已登录|退出登录/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  await sleep(1500);
}
async function clickSync(page) { const base = page.url().replace(/#.*$/, ''); await page.goto(base + '#/settings'); await sleep(700); let b = await page.$('#sync'); if (!b) { await page.goto(base + '#/settings/account'); await sleep(700); b = await page.$('#sync'); } if (b) { await b.click(); await sleep(2500); } return !!b; }
const it = (id, kind, data, extra = {}) => ({ id, kind, data, updated_at: extra.updated_at || Date.now(), deleted: !!extra.deleted, dirty: extra.dirty !== false, ...(extra.local ? { local: true } : {}) });
function summary() {
  const c = s => results.filter(r => r.status === s).length;
  return { total: results.length, PASS: c('PASS'), FAIL: c('FAIL'), SKIP: c('SKIP'), 'NOT RUN': c('NOT RUN') };
}
// 书读的确认框和输入框是 App 自己的底部弹层（2026-12-17 设计走查 2），不再是系统弹窗。
// rdAsk(p, act, log, before)：等弹层出现（最多 waitMs），把文字记进 log，先跑 before()（如另一标签换账号），再按 act 处理：
// 'accept' 点主按钮；字符串 = 填进输入框再点主按钮；'dismiss' 点「取消」。返回是否出现过弹层
async function rdAsk(p, act = 'accept', log = null, before = null, waitMs = 3000) {
  const h = await p.waitForSelector('.ui-mask:not(.ui-out) .rd-menu [data-ok]', { timeout: waitMs }).catch(() => null); if (!h) return false;
  const text = await p.evaluate(() => { const m = document.querySelector('.ui-mask:not(.ui-out) .rd-menu'); return (m.querySelector('.rd-msg')?.textContent || '') + (m.querySelector('.rd-title')?.textContent || '') + (m.querySelector('.rd-input') ? ' [默认值:' + m.querySelector('.rd-input').value + ']' : ''); });
  log?.push(text);
  if (before) await before();
  if (typeof act === 'string' && act !== 'accept' && act !== 'dismiss') await p.fill('.ui-mask:not(.ui-out) .rd-menu .rd-input', act, { timeout: 1000 }).catch(() => {});
  await p.click(`.ui-mask:not(.ui-out) .rd-menu ${act === 'dismiss' ? '[data-no]' : '[data-ok]'}`, { timeout: 1000 }).catch(() => {});
  return true;
}
module.exports = { rdAsk, chromium, fake, BASE, APPS, results, record, newCtx, open, idb, login, clickSync, sleep, it, summary };

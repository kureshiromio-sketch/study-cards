// 单词go 的离线缓存（只管 wordgo- 开头的缓存，不动其他 App 的）
const CACHE = "wordgo-0.02"; // 跟 wordgo.js 的 VERSION 一起改
const DATA = "wordgo-data-v1"; // 词库：大文件，下载一次就一直用缓存（词库更新时改这里的版本）
const SHELL = ["./", "index.html", "wordgo.css", "wordgo.js", "t.js", "strings.zh.js", "demo-reset.js", "core.js", "vocab-test-v2.js", "vocab-test-v21.js", "go-algo.js", "vocab-profile.js", "lv-local.js", "manifest.webmanifest", "manifest-dog.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/gull/icon.svg", "icons/gull/mascot.svg", "icons/gull/icon-180.png", "icons/gull/icon-192.png", "icons/gull/icon-512.png", "icons/gull/icon-512-maskable.png", "icons/dog/icon.svg", "icons/dog/mascot.svg", "icons/dog/icon-180.png", "icons/dog/icon-192.png", "icons/dog/icon-512.png", "../style.css", "../config.js", "../vendor/supabase.js", "../shared/db-guard.js", "../shared/store.js", "../shared/account.js", "../shared/ai.js", "../shared/ai-call.js", "../shared/kuromoji.js", "../shared/press.js", "../shared/press.css", "../shared/ui.js", "../shared/i18n.js", "../shared/t.js", "../shared/strings.zh.js", "../shared/layer.js", "../shared/ui.css"];
// ---- 共用的日语分词库缓存：这一段在 reader/sw.js 和 wordgo/sw.js 里必须逐字相同（tests/integration/vendor.test.cjs 会核对）----
// 日语分词库和词典在根目录 vendor/kuromoji/（约 18 MB），书读和单词go 共用同一份缓存：下载一次就一直用，不随 App 版本删除。
// 缓存名不能以任何 App 的缓存前缀（study-cards- shudu- wordgo- zhiwanwu-）开头，否则会被各自的清理删掉。
const VENDOR = "vendor-kuromoji-v1";
const VENDOR_DIR = new URL("../vendor/kuromoji/", self.location).pathname;
const OLD_KUROMOJI = /\/reader\/vendor\/(kuromoji\.js|dict\/[^/]+)$/; // 书读 1.03 及以前的位置；升级时还开着的旧页面会继续请求它
// 请求的路径属于分词库（新位置，或旧位置）时返回新位置的路径，否则返回 null
const vendorUrl = p => (p.startsWith(VENDOR_DIR) ? p : OLD_KUROMOJI.test(p) ? VENDOR_DIR + OLD_KUROMOJI.exec(p)[1] : null);
// 先用缓存，没有再下载并存起来（只存完整下载成功的）
const fromVendor = to => caches.open(VENDOR).then(c => c.match(to, { ignoreSearch: true, ignoreVary: true }).then(hit => hit || fetch(to).then(r => { if (r.ok && r.type === "basic") c.put(to, r.clone()).catch(() => {}); return r; })));
// 把本 App 各个缓存里已有的分词库文件搬进共用缓存（书读旧位置下载过的词典；新旧版本交替的几秒里被旧 sw 存进普通缓存的），
// 升级后不用重新下载。搬不动（空间不足等）就留在原处，下次升级再试
async function adoptVendor(prefix) {
  try {
    const nu = await caches.open(VENDOR);
    for (const name of (await caches.keys()).filter(k => k.startsWith(prefix))) {
      const c = await caches.open(name);
      for (const req of await c.keys()) {
        const to = vendorUrl(new URL(req.url).pathname); if (!to) continue;
        if (!(await nu.match(to, { ignoreSearch: true, ignoreVary: true }))) { const r = await c.match(req); if (r && r.ok) await nu.put(to, r); }
        await c.delete(req);
      }
    }
  } catch {}
}
// 页面加载分词库之前会先问一句（shared/kuromoji.js 的 vendorSwReady）。认识共用缓存的 sw 回答缓存名；上线版的旧 sw 不回答，
// 页面就等新版接管并激活完再请求，免得升级后第一次加载时绕过缓存、把词典重新下载一遍
self.addEventListener("message", e => { if (e.data === "vendor-kuromoji?" && e.ports[0]) e.ports[0].postMessage(VENDOR); });
// ---- 共用段结束 ----
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
// 词库文件更新：只换改过的那几个文件，不让所有人重下全部词库。DATA_REV 里写每组文件的当前版本，缓存里记着的版本不同就删掉这组旧文件（下次用到时重新下载）
// ja：1.05 时日语只对内部测试开放，1.06 正式开放并换了词库（词键、释义都有变化）
// en-brief：英语浓缩释义（#143），内容更新时把 v 加一
// en-families：词汇量测试 V2.1 的英语题库（BNC/COCA 词族 + 短句），题库更新时把 v 加一；英语词频三选一（2026-12-17）起每种词频一份 en-families.<us|uk|avg>.json
// enfreq：三种词频的学习词典名次 en-rank.json 和词频表 en-fam.<us|uk|avg>.json，更新时把 v 加一
const DATA_REV = { ja: { v: "2", re: /\/wordgo\/data\/ja(-fake|-kanji)?\.json$/ }, enfam: { v: "5", re: /\/wordgo\/data\/en-families(-oos)?(\.(us|uk|avg))?\.json$/ }, enfreq: { v: "1", re: /\/wordgo\/data\/(en-rank|en-fam(\.(us|uk|avg))?)\.json$/ }, enbrief: { v: "3", re: /\/wordgo\/data\/en-brief\.json$/ }, gloss: { v: "1", re: /\/wordgo\/data\/gloss-[a-z]+\.[a-z]+\.json$/ } };
async function refreshData() {
  try {
    const c = await caches.open(DATA); const mark = new URL("data/.rev", self.location).href;
    const old = await c.match(mark).then(r => (r ? r.json() : {})).catch(() => ({}));
    let changed = false;
    for (const [k, { v, re }] of Object.entries(DATA_REV)) {
      if (old[k] === v) continue;
      for (const req of await c.keys()) if (re.test(new URL(req.url).pathname)) await c.delete(req);
      old[k] = v; changed = true;
    }
    if (changed) await c.put(mark, new Response(JSON.stringify(old), { headers: { "Content-Type": "application/json" } }));
  } catch {}
}
self.addEventListener("activate", e => { e.waitUntil(adoptVendor("wordgo-").then(refreshData).then(() => caches.keys()).then(ks => Promise.all(ks.filter(k => k.startsWith("wordgo-") && k !== CACHE && k !== DATA).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  const vend = vendorUrl(url.pathname);
  if (vend) { e.respondWith(fromVendor(vend)); return; }
  if (url.pathname.includes("/wordgo/data/")) {
    e.respondWith(caches.open(DATA).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(async r => { if (r.ok) { const copy = r.clone(); try { JSON.parse(await r.clone().text()); await c.put(e.request, copy); } catch {} } return r; }))));
    return;
  }
  // 先用网络拿最新版，失败（没网）再用缓存
  // 只缓存成功的响应，坏响应不会顶掉好的缓存
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { if (r.ok && r.type === "basic") { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

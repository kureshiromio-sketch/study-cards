// 书读的离线缓存（只管 shudu- 开头的缓存，不动其他 App 的）
const CACHE = "shudu-1.03a"; // 跟 reader.js 的 VERSION 一起改
const DICT = "shudu-dict-v1"; // 分词词典、音标词典、第三方库：大文件，下载一次就一直用缓存
const SHELL = ["./", "index.html", "reader.css", "reader.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "../style.css", "../config.js", "../vendor/supabase.js", "../shared/db-guard.js", "../shared/store.js", "../shared/account.js", "../shared/ai.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("shudu-") && k !== CACHE && k !== DICT).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.includes("/reader/vendor/")) {
    e.respondWith(caches.open(DICT).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(r => { if (r.ok && r.type === "basic") c.put(e.request, r.clone()); return r; }))));
    return;
  }
  // 先用网络拿最新版，失败（没网）再用缓存
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { // 只缓存成功的同源响应，错误页不会顶掉好的缓存
    if (r.ok && r.type === "basic") { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

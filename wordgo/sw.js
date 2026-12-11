// 单词go 的离线缓存（只管 wordgo- 开头的缓存，不动其他 App 的）
const CACHE = "wordgo-1.05"; // 跟 wordgo.js 的 VERSION 一起改
const DATA = "wordgo-data-v1"; // 词库：大文件，下载一次就一直用缓存（词库更新时改这里的版本）
const SHELL = ["./", "index.html", "wordgo.css", "wordgo.js", "core.js", "vocab-test-v2.js", "vocab-profile.js", "manifest.webmanifest", "manifest-dog.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/gull/icon.svg", "icons/gull/icon-180.png", "icons/gull/icon-192.png", "icons/gull/icon-512.png", "icons/dog/icon.svg", "icons/dog/icon-180.png", "icons/dog/icon-192.png", "icons/dog/icon-512.png", "../style.css", "../config.js", "../vendor/supabase.js", "../shared/db-guard.js", "../shared/store.js", "../shared/account.js", "../shared/ai.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("wordgo-") && k !== CACHE && k !== DATA).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.includes("/wordgo/data/")) {
    e.respondWith(caches.open(DATA).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(async r => { if (r.ok) { const copy = r.clone(); try { JSON.parse(await r.clone().text()); await c.put(e.request, copy); } catch {} } return r; }))));
    return;
  }
  // 先用网络拿最新版，失败（没网）再用缓存
  // 只缓存成功的响应，坏响应不会顶掉好的缓存
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { if (r.ok && r.type === "basic") { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

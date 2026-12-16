// 知万物的离线缓存（只管 /learn/ 自己的缓存，不动旧版的）
const CACHE = "zhiwanwu-0.01"; // 跟 learn.js 的 VERSION 一起改
const SHELL = ["./", "index.html", "learn.css", "learn.js", "gen.js", "sounds.js", "fx.js", "t.js", "strings.zh.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "../style.css", "../config.js", "../vendor/supabase.js", "../shared/db-guard.js", "../shared/store.js", "../shared/account.js", "../shared/ai.js", "../shared/press.js", "../shared/press.css", "../shared/ui.js", "../shared/i18n.js", "../shared/t.js", "../shared/strings.zh.js", "../shared/layer.js", "../shared/ui.css"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("zhiwanwu-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  // 先用网络拿最新版，失败（没网）再用缓存
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { // 只缓存成功的同源响应，错误页不会顶掉好的缓存
    if (r.ok && r.type === "basic") { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

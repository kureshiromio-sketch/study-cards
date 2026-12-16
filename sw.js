// 离线缓存：App 本身缓存在手机上，没网也能刷题
const CACHE = "study-cards-v35";
const SHELL = ["./", "index.html", "style.css", "app.js", "config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-180.png", "vendor/anthropic.js", "vendor/supabase.js", "shared/db-guard.js", "shared/store.js", "shared/account.js", "shared/ai.js", "shared/i18n.js", "shared/t.js", "shared/strings.zh.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("study-cards-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // 子 App（知万物、书读、单词go）由它们自己的 service worker 处理；根缓存只删 study-cards- 开头的
  // 日语分词库（vendor/kuromoji/，约 18 MB）是书读、单词go 用的，由它们的 service worker 存进共用缓存，这里只放行、不缓存
  if (url.origin === location.origin && /\/(reader|learn|wordgo)\/|\/vendor\/kuromoji\//.test(url.pathname)) return;
  if (url.origin === location.origin) {
    // 先用网络拿最新版，失败再用缓存
    // 只缓存成功的同源响应（以前网络错误页也会被缓存、顶掉好的版本）
    e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { if (r.ok && r.type === "basic") { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
  }
  // 其他域名（Supabase 登录和数据、AI 服务商）一律不缓存
});

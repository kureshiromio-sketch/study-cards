// Demo 版「从头开始（模拟刚安装）」（#123）。只在 Demo 版起作用：正式版没有 window.__DEMO_ENV__，这个文件什么都不做。
// 正式的共用实现在 tools/demo/demo-env.js（分支 claude/demo-reset-123，进 main 后生效）；那边已经有 reset 时这里不重复定义。
// - window.__DEMO_ENV__.reset()：清掉 Demo 的本地数据（localStorage、sessionStorage 经 Demo 隔离层只清 demo: 前缀的键；数据库只删 demo- 开头的），
//   退出登录（登录凭证在本地，Demo 的三个 App 共用，会一起退出），注销单词go Demo 的 service worker、删 demo-wordgo- 开头的缓存，回到首页重新载入。
//   云端测试库里的记录不删。正式版的数据、缓存、service worker 不碰。
(() => {
  const D = window.__DEMO_ENV__;
  if (!D) return;
  const KEY = "wg_demo_build";
  const me = document.currentScript;
  const BUILD = me ? new URL(me.src).searchParams.get("v") || "" : "";
  const SCOPE = new URL(".", location.href).pathname; // /study-cards/demo/wordgo/
  if (!SCOPE.includes("/demo/")) return;
  async function reset() {
    try { localStorage.clear(); sessionStorage.clear(); } catch {}
    try { if (BUILD) localStorage.setItem(KEY, BUILD); } catch {}
    try { if (indexedDB.databases) for (const d of await indexedDB.databases()) if (d.name) await new Promise(r => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = () => r(); }); } catch {} // 隔离层只列出、只删 demo- 开头的
    try { for (const r of await navigator.serviceWorker.getRegistrations()) if (new URL(r.scope).pathname.startsWith(SCOPE)) await r.unregister(); } catch {}
    try { for (const k of await caches.keys()) if (k.startsWith("demo-wordgo-")) await caches.delete(k); } catch {}
    location.replace(location.pathname + location.search);
    return new Promise(() => {});
  }
  if (!D.reset) D.reset = reset;
  // Demo 更新后不再自动从头开始（创始人 2026-12-16 16:58 定）：只在设置里点「从头开始（模拟刚安装）」时才清空
})();

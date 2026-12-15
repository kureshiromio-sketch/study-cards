// Demo 版「从头开始（模拟刚安装）」（#123）。只在 Demo 版起作用：正式版没有 window.__DEMO_ENV__，这个文件什么都不做。
// 正式的共用实现在 tools/demo/demo-env.js（分支 claude/demo-reset-123，进 main 后生效）；那边已经有 reset 时这里不重复定义。
// - window.__DEMO_ENV__.reset()：清掉 Demo 的本地数据（localStorage、sessionStorage 经 Demo 隔离层只清 demo: 前缀的键；数据库只删 demo- 开头的），
//   退出登录（登录凭证在本地，Demo 的三个 App 共用，会一起退出），注销单词go Demo 的 service worker、删 demo-wordgo- 开头的缓存，回到首页重新载入。
//   云端测试库里的记录不删。正式版的数据、缓存、service worker 不碰。
// - 单词go 的 Demo 版本号变了（每次 Demo 更新改到单词go）后第一次打开：自动做一遍。第一次安装时本来就是空的，只记下版本号。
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
  if (!BUILD) return;
  let last = null; try { last = localStorage.getItem(KEY); } catch { return; }
  if (last === BUILD) return;
  if (last === null && !localStorage.length) { localStorage.setItem(KEY, BUILD); return; } // 刚安装
  try { localStorage.setItem(KEY, BUILD); if (localStorage.getItem(KEY) !== BUILD) return; } catch { return; } // 写不进去就不自动重置，免得反复载入
  try { window.stop(); } catch {}
  try { document.documentElement.innerHTML = '<body style="font:16px/1.6 sans-serif;padding:24px">Demo 已更新，正在从头开始…</body>'; } catch {}
  reset();
  throw new Error("demo-reset: 单词go Demo 已更新，正在从头开始");
})();

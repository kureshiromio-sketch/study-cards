// Demo 版的本地数据隔离。只由 tools/demo/build-site.mjs 放进 Demo 版页面（<head> 里第一个脚本），正式版没有这个文件。
// 正式版和 Demo 版在同一个网址源（kureshiromio-sketch.github.io），浏览器的 localStorage、sessionStorage、IndexedDB、
// BroadcastChannel、Web Locks 默认是共用的。这里把 Demo 页面里这几样全部换成带「demo」前缀的独立空间：
//   - localStorage / sessionStorage：键前面加 "demo:"，Demo 页面看不到、也改不到正式版的键。
//   - IndexedDB：数据库名前面加 "demo-"（正式版的 study-cards → demo-study-cards）。
//   - BroadcastChannel、Web Locks：名字前面加 "demo-"，Demo 页面和正式版页面互不通知、互不抢同步锁。
// Service Worker 的缓存名由构建脚本改成 "demo-" 开头，见 build-site.mjs。
// 任何一项装不上就停止运行（宁可 Demo 打不开，也不让它碰正式版的数据）。
// 从头开始（模拟刚安装，#123）：window.__DEMO_ENV__.reset() 清掉 Demo 的本地数据（demo: 前缀的键、demo- 开头的数据库）、
//   注销 Demo 的 service worker、删掉 demo- 开头的缓存，然后回到 App 首页重新载入。登录状态存在本地，所以也就退出了登录。
//   云端测试库里的记录不删。正式版的键、数据库、缓存、service worker 一律不碰（只认 demo 前缀和 /study-cards/demo/ 下的作用域）。
//   每次发布新的 Demo 版（构建号 data-build 变了）后第一次打开时自动做一遍；第一次安装时本来就是空的，只记下构建号。
(() => {
  const NS = "demo:";
  const P = "demo-";
  const BUILD_KEY = NS + "__build";
  const me = document.currentScript;
  const BUILD = me?.dataset?.build || "";
  const ROOT = me?.src ? new URL(".", me.src).pathname : null; // Demo 版的根目录，例如 /study-cards/demo/
  let realLS = null, realSS = null;
  try { realLS = window.localStorage; realSS = window.sessionStorage; } catch {}
  const stop = why => {
    try { window.stop(); } catch {}
    const msg = "Demo 版无法隔离本地数据，已停止运行（" + why + "）。";
    try { document.documentElement.innerHTML = '<body style="font:16px/1.6 sans-serif;padding:24px">' + msg + "</body>"; } catch {}
    throw new Error("demo-isolation: " + why);
  };

  // ---- localStorage / sessionStorage ----
  function isolate(name) {
    let real;
    try { real = window[name]; } catch { return; } // 浏览器禁用了存储：App 自己会处理
    if (!real) return;
    const keys = () => { const out = []; for (let i = 0; i < real.length; i++) { const k = real.key(i); if (k !== null && k.startsWith(NS) && k !== BUILD_KEY) out.push(k.slice(NS.length)); } return out; }; // 构建号不让 App 看到，clear() 也不删
    const api = {
      getItem: k => real.getItem(NS + k),
      setItem: (k, v) => real.setItem(NS + k, v),
      removeItem: k => real.removeItem(NS + k),
      clear: () => { for (const k of keys()) real.removeItem(NS + k); },
      key: i => keys()[i] ?? null,
    };
    const own = p => typeof p === "string" && !(p in api) && p !== "length";
    const proxy = new Proxy({}, {
      get: (t, p) => (p in api ? api[p] : p === "length" ? keys().length : p === Symbol.toStringTag ? "Storage" : typeof p === "string" ? (real.getItem(NS + p) ?? undefined) : undefined),
      set: (t, p, v) => { if (own(p)) real.setItem(NS + p, String(v)); return true; },
      deleteProperty: (t, p) => { if (own(p)) real.removeItem(NS + p); return true; },
      has: (t, p) => p in api || p === "length" || (typeof p === "string" && real.getItem(NS + p) !== null),
      ownKeys: () => keys(),
      getOwnPropertyDescriptor: (t, p) => { if (!own(p)) return undefined; const v = real.getItem(NS + p); return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true }; },
      defineProperty: (t, p, d) => { if (own(p) && "value" in d) real.setItem(NS + p, String(d.value)); return true; },
      getPrototypeOf: () => Storage.prototype,
    });
    try { Object.defineProperty(window, name, { value: proxy, configurable: true, enumerable: true }); } catch (e) { stop(name + " 无法替换"); }
    if (window[name] !== proxy) stop(name + " 替换无效");
  }
  isolate("localStorage");
  isolate("sessionStorage");

  // ---- IndexedDB ----
  if (window.IDBFactory) {
    var F = IDBFactory.prototype, open = F.open, del = F.deleteDatabase, list = F.databases;
    F.open = function (name, ...rest) { return open.call(this, P + name, ...rest); };
    F.deleteDatabase = function (name) { return del.call(this, P + name); };
    if (list) F.databases = function () { return list.call(this).then(a => a.filter(d => d.name.startsWith(P)).map(d => ({ ...d, name: d.name.slice(P.length) }))); };
  }

  // ---- BroadcastChannel ----
  if (window.BroadcastChannel) {
    const BC = window.BroadcastChannel;
    const Demo = function BroadcastChannel(name) { return Reflect.construct(BC, [P + name], new.target || Demo); };
    Demo.prototype = BC.prototype;
    try { Object.defineProperty(window, "BroadcastChannel", { value: Demo, configurable: true, writable: true }); } catch { stop("BroadcastChannel 无法替换"); }
  }

  // ---- Web Locks ----
  if (window.LockManager) {
    const L = LockManager.prototype, req = L.request;
    L.request = function (name, ...rest) { return req.call(this, P + name, ...rest); };
  }

  // ---- 从头开始（模拟刚安装）----
  const demoKeys = st => { const out = []; if (st) for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k !== null && k.startsWith(NS)) out.push(k); } return out; };
  async function reset() {
    for (const st of [realLS, realSS]) for (const k of demoKeys(st)) st.removeItem(k);
    if (BUILD) try { realLS?.setItem(BUILD_KEY, BUILD); } catch {}
    try {
      if (list) for (const d of await list.call(indexedDB)) if (d.name && d.name.startsWith(P))
        await new Promise(res => { const q = del.call(indexedDB, d.name); q.onsuccess = q.onerror = q.onblocked = () => res(); });
    } catch {}
    try {
      if (ROOT && navigator.serviceWorker?.getRegistrations)
        for (const r of await navigator.serviceWorker.getRegistrations()) if (new URL(r.scope).pathname.startsWith(ROOT)) await r.unregister();
    } catch {}
    try { if (window.caches) for (const k of await caches.keys()) if (k.startsWith(P)) await caches.delete(k); } catch {}
    location.replace(location.pathname + location.search); // 不带 # 路由，回到首页
    return new Promise(() => {});
  }
  window.__DEMO_ENV__ = { ns: NS, prefix: P, build: BUILD, reset };

  // 新的 Demo 版第一次打开：自动从头开始。后面的脚本一个都不运行，免得 App 先读到旧数据
  if (BUILD && realLS) {
    const last = realLS.getItem(BUILD_KEY);
    if (last !== BUILD) {
      if (last === null && !demoKeys(realLS).length) realLS.setItem(BUILD_KEY, BUILD); // 刚安装：本来就是空的
      else if ((() => { try { realLS.setItem(BUILD_KEY, last ?? ""); return realLS.getItem(BUILD_KEY) === (last ?? ""); } catch { return false; } })()) { // 存储写不进去时不自动重置，免得反复重新载入
        try { window.stop(); } catch {}
        try { document.documentElement.innerHTML = '<body style="font:16px/1.6 sans-serif;padding:24px">Demo 已更新，正在从头开始…</body>'; } catch {}
        reset();
        throw new Error("demo-reset: 新的 Demo 版，正在从头开始");
      }
    }
  }
})();

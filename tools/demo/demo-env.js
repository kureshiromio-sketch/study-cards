// Demo 版的本地数据隔离。只由 tools/demo/build-site.mjs 放进 Demo 版页面（<head> 里第一个脚本），正式版没有这个文件。
// 正式版和 Demo 版在同一个网址源（kureshiromio-sketch.github.io），浏览器的 localStorage、sessionStorage、IndexedDB、
// BroadcastChannel、Web Locks 默认是共用的。这里把 Demo 页面里这几样全部换成带「demo」前缀的独立空间：
//   - localStorage / sessionStorage：键前面加 "demo:"，Demo 页面看不到、也改不到正式版的键。
//   - IndexedDB：数据库名前面加 "demo-"（正式版的 study-cards → demo-study-cards）。
//   - BroadcastChannel、Web Locks：名字前面加 "demo-"，Demo 页面和正式版页面互不通知、互不抢同步锁。
// Service Worker 的缓存名由构建脚本改成 "demo-" 开头，见 build-site.mjs。
// 任何一项装不上就停止运行（宁可 Demo 打不开，也不让它碰正式版的数据）。
(() => {
  const NS = "demo:";
  const P = "demo-";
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
    const keys = () => { const out = []; for (let i = 0; i < real.length; i++) { const k = real.key(i); if (k !== null && k.startsWith(NS)) out.push(k.slice(NS.length)); } return out; };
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
    const F = IDBFactory.prototype, open = F.open, del = F.deleteDatabase, list = F.databases;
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

  window.__DEMO_ENV__ = { ns: NS, prefix: P };
})();

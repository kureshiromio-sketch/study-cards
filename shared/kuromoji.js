// 日语分词库 kuromoji 的按需加载入口。书读、单词go 共用：文件只有一份（vendor/kuromoji/，约 18 MB），
// 手机上的缓存也只有一份（各 App 的 sw.js 里同名的 VENDOR 缓存）。
// - 调用时才下载，不调用不产生任何请求；同一个页面只加载一次。
// - 下载前先等接管页面的 service worker 认识共用缓存并且激活完（见 vendorSwReady，最多等 10 秒），升级后不会重新下载。
// - 失败后下次调用会重新尝试。出错信息固定为「日语词典加载失败」，带 code: "kuromoji"。
// 用法：const tokenizer = await loadKuromoji(); tokenizer.tokenize("日本語の文")
import { $t } from "./t.js";

// 只取路径、不带 https://：kuromoji 内部拼接词典路径时会把 "https://" 压成 "https:/"
const DIR = new URL("../vendor/kuromoji/", import.meta.url).pathname;
export const KUROMOJI_DIR = DIR;

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res;
    s.onerror = () => { s.remove(); rej(new Error($t("onerror.k09g5l") + src)); }; // 去掉失败的标签，重试时重新请求
    document.head.appendChild(s);
  });
}

// 升级后的第一次加载，页面已经是新代码，但接管页面的可能还是上线版的旧 sw（不认识共用缓存），或者刚换上、还没激活完的新版 sw
// （激活时才把旧缓存里已下载的词典搬进共用缓存；浏览器在这之前就会把请求交给它）。这时请求词典会绕过缓存，重新下载约 18 MB。
// 所以请求之前先问接管页面的 sw（问法见 sw.js 的共用段）：回答了并且已经激活完才开始；没回答就等它被新版换掉后再问。
// 一共最多等 SW_WAIT_MS，到时间还不行（新版装不上、离线等）就照常请求。没有 sw 接管页面时不等。
// 注意：用这个入口的 App，sw.js 必须带共用段，否则它不回答，每次都会等满 SW_WAIT_MS
const SW_WAIT_MS = 10000;
async function vendorSwReady() {
  const sw = globalThis.navigator?.serviceWorker;
  const until = Date.now() + SW_WAIT_MS;
  while (sw?.controller) {
    const ctl = sw.controller;
    const got = await new Promise(res => {
      const ch = new MessageChannel(); let timer = 0, knows = false;
      const done = v => { clearTimeout(timer); sw.removeEventListener("controllerchange", onChange); ctl.removeEventListener("statechange", check); ch.port1.onmessage = null; ch.port1.close(); res(v); };
      const onChange = () => done("changed");
      const check = () => { if (knows && ctl.state !== "activating") done("ready"); };
      ch.port1.onmessage = () => { knows = true; check(); };
      sw.addEventListener("controllerchange", onChange);
      ctl.addEventListener("statechange", check);
      timer = setTimeout(() => done("timeout"), Math.max(0, until - Date.now()));
      try { ctl.postMessage("vendor-kuromoji?", [ch.port2]); } catch { done("timeout"); }
    });
    if (got !== "changed") return; // 换了接管者才重新问；准备好了或到时间都往下走
  }
}

let ready = null;
export function loadKuromoji() {
  return (ready ||= (async () => {
    await vendorSwReady().catch(() => {});
    if (!globalThis.kuromoji) await loadScript(DIR + "kuromoji.js");
    return await new Promise((res, rej) => globalThis.kuromoji.builder({ dicPath: DIR + "dict/" }).build((err, t) => (err || !t ? rej(err || new Error("empty")) : res(t))));
  })().catch(e => { ready = null; throw Object.assign(new Error($t("loadKuromoji.k17p5y")), { code: "kuromoji", cause: e }); }));
}

// 日语分词库 kuromoji 的按需加载入口。书读、单词go 共用：文件只有一份（vendor/kuromoji/，约 18 MB），
// 手机上的缓存也只有一份（各 App 的 sw.js 里同名的 VENDOR 缓存）。
// - 调用时才下载，不调用不产生任何请求；同一个页面只加载一次。
// - 失败后下次调用会重新尝试。出错信息固定为「日语词典加载失败」，带 code: "kuromoji"。
// 用法：const tokenizer = await loadKuromoji(); tokenizer.tokenize("日本語の文")

// 只取路径、不带 https://：kuromoji 内部拼接词典路径时会把 "https://" 压成 "https:/"
const DIR = new URL("../vendor/kuromoji/", import.meta.url).pathname;
export const KUROMOJI_DIR = DIR;

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res;
    s.onerror = () => { s.remove(); rej(new Error("加载失败：" + src)); }; // 去掉失败的标签，重试时重新请求
    document.head.appendChild(s);
  });
}

let ready = null;
export function loadKuromoji() {
  return (ready ||= (async () => {
    if (!globalThis.kuromoji) await loadScript(DIR + "kuromoji.js");
    return await new Promise((res, rej) => globalThis.kuromoji.builder({ dicPath: DIR + "dict/" }).build((err, t) => (err || !t ? rej(err || new Error("empty")) : res(t))));
  })().catch(e => { ready = null; throw Object.assign(new Error("日语词典加载失败"), { code: "kuromoji", cause: e }); }));
}

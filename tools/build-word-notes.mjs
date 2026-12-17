// 生成 Supabase Edge Function 的单文件入口 supabase/functions/word-notes/index.ts（可以直接粘贴到 Supabase 后台的函数编辑器）。#146
// 用法：node tools/build-word-notes.mjs        生成
//       node tools/build-word-notes.mjs --check 只检查是否和 handler.js 一致（测试用）
// 拼进来的几段都原样取自别的文件，不复制代码：
//   shared/ai-call.js 整个文件（请求组装和响应读取，和 App、learn-gen 同一份）；
//   wordgo/core.js 整个文件，包在 C 命名空间里（释义整理、AI 指令、例句检查，和 App 同一份）；
//   shared/i18n.js 整个文件（指令里的语言名 langName，和 App 同一份）；
//   ai-proxy/handler.js 的「登录凭证的快速检查」quickTokenCheck；
//   shared/ai.js 的 PROVIDERS（设置里列出的服务商和型号：只有这些型号生成的才进共用表）。
// 任何一段找不到，构建直接失败；它们改了而这里没重新生成时，--check 报不一致。
import { readFileSync, writeFileSync } from "node:fs";
import { PROVIDERS } from "../shared/ai.js";
const dir = new URL("../supabase/functions/word-notes/", import.meta.url);
const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
const die = m => { console.error(m); process.exit(1); };
const IMPORT_AI = 'import { aiRequest, aiResult, aiStopError } from "../../../shared/ai-call.js";';
const IMPORT_CORE = 'import * as C from "../../../wordgo/core.js";';
const IMPORT_I18N = 'import { langName } from "../../../shared/i18n.js";';
const handlerSrc = readFileSync(new URL("handler.js", dir), "utf8");
for (const l of [IMPORT_AI, IMPORT_CORE, IMPORT_I18N]) if (handlerSrc.split(l).length !== 2) die("word-notes/handler.js 里找不到（或不止一处）这一行：" + l);

const aiCall = read("../shared/ai-call.js").replace(/^export /gm, "").trimEnd();
for (const name of ["function aiRequest", "function aiResult", "function aiStopError"]) if (!aiCall.includes(name)) die("shared/ai-call.js 里缺少 " + name);

// wordgo/core.js 整个文件（纯逻辑，没有 import）包进一个 C 命名空间：释义整理、词根词源和例句的指令、例句检查，和 App 同一份
// core.js 只为界面提示文字引入了 $t（./t.js）：云端函数用不到界面文字，换成原样返回键的占位；还有别的 import 就失败
const T_IMPORT = 'import { $t } from "./t.js";';
const core = read("../wordgo/core.js").replace(T_IMPORT, () => "const $t = k => k; // 云端函数不显示界面文字（构建脚本换掉了 ./t.js 的引入）");
if (/^import /m.test(core)) die("wordgo/core.js 里有别的 import，不能原样内联");
const coreNames = [...core.matchAll(/^export (?:const|function|let) (\w+)/gm)].map(m => m[1]);
for (const name of ["normPos", "noteMean", "noteSys", "notesPrompt", "notesMaxTokens", "parseNotes", "lexFromRows", "sentPromptEn", "SENT_SYS_EN", "TR_SYS", "trPrompt", "checkSentence", "posGroup", "VALIDATOR_VERSION", "IRREG"]) if (!coreNames.includes(name)) die("wordgo/core.js 里缺少 " + name);
const coreSec = "const C = (() => {\n" + core.replace(/^export /gm, "").trimEnd() + "\nreturn { " + coreNames.join(", ") + " };\n})();";

const i18n = read("../shared/i18n.js").replace(/^export /gm, "").trimEnd();
for (const name of ["const NAMES", "const langName", "DEFAULT_CONTENT_LANG"]) if (!i18n.includes(name)) die("shared/i18n.js 里缺少 " + name);

const proxy = read("../supabase/functions/ai-proxy/handler.js");
const QS = "// 登录凭证的快速检查", QE = "async function sha256Hex";
const qs = proxy.indexOf(QS), qe = qs < 0 ? -1 : proxy.indexOf(QE, qs);
if (qs < 0 || qe < 0) die("ai-proxy/handler.js 里找不到登录凭证快速检查一节");
const quick = proxy.slice(qs, qe).replace(/^export /gm, "").trimEnd();
if (!quick.includes("function quickTokenCheck")) die("ai-proxy/handler.js 的那一节里缺少 quickTokenCheck");

const known = Object.fromEntries(Object.entries(PROVIDERS).filter(([p]) => p !== "custom").map(([p, v]) => [p, { models: v.models.map(m => m[0]), json: !!v.json }]));
if (!Object.keys(known).length || Object.values(known).some(k => !k.models.length)) die("shared/ai.js 的 PROVIDERS 里没有可用的服务商和型号");

const handler = handlerSrc
  .replace(IMPORT_AI, () => "// ---- 以下一节由构建脚本从 shared/ai-call.js 原样复制 ----\n" + aiCall + "\n// ---- 复制结束 ----")
  .replace(IMPORT_CORE, () => "// ---- 以下一节由构建脚本从 wordgo/core.js 原样复制 ----\n" + coreSec + "\n// ---- 复制结束 ----")
  .replace(IMPORT_I18N, () => "// ---- 以下一节由构建脚本从 shared/i18n.js 原样复制 ----\n" + i18n + "\n// ---- 复制结束 ----")
  .replace(/^export /gm, "");
const out = `// 由 tools/build-word-notes.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「word-notes」：单词go 词根与词源、英语例句全站共用（#146）。需要先执行迁移 005-word-notes.sql、006-word-sents.sql。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；
//   WORDGO_DATA_URL（词库所在网址，Demo 项目设成 https://kureshiromio-sketch.github.io/study-cards/demo/wordgo/data/；不设时用正式版网址）；
//   ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）。部署时关闭「Verify JWT」：本函数自己核对登录。
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

${handler}
// ---- 以下一节由构建脚本从 supabase/functions/ai-proxy/handler.js 原样复制 ----
${quick}
// ---- 复制结束 ----

const KNOWN = ${JSON.stringify(known)}; // 由构建脚本从 shared/ai.js 的 PROVIDERS 生成
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(Deno.env.get("SUPABASE_URL"), secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  quickTokenCheck,
  known: KNOWN,
  dictBase: Deno.env.get("WORDGO_DATA_URL") || "https://kureshiromio-sketch.github.io/study-cards/wordgo/data/",
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[word-notes]", ...a),
});
Deno.serve(req => handle(req));
`;
const target = new URL("index.ts", dir);
if (process.argv.includes("--check")) {
  let cur = ""; try { cur = readFileSync(target, "utf8"); } catch {}
  if (cur !== out) die("word-notes/index.ts 和 handler.js（或它拼进来的几段）不一致：请运行 node tools/build-word-notes.mjs");
  console.log("word-notes/index.ts 与 handler.js 一致");
} else { writeFileSync(target, out); console.log("已生成", target.pathname); }

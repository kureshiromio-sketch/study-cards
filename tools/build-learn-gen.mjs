// 生成 Supabase Edge Function 的单文件入口 supabase/functions/learn-gen/index.ts（可以直接粘贴到 Supabase 后台的函数编辑器）。
// 用法：node tools/build-learn-gen.mjs        生成
//       node tools/build-learn-gen.mjs --check 只检查是否和 handler.js 一致（测试用）
import { readFileSync, writeFileSync } from "node:fs";
const dir = new URL("../supabase/functions/learn-gen/", import.meta.url);
// AI 请求组装和响应读取（#54）：handler.js 用 import 引入 shared/ai-call.js（Node 测试直接用）；生成 index.ts 时把这一行换成那个文件的内容（去掉 export）。
// import 行找不到、或内联的内容缺 aiRequest / aiResult / aiStopError，构建直接失败。
const IMPORT_AI = 'import { aiRequest, aiResult, aiStopError } from "../../../shared/ai-call.js";';
const handlerSrc = readFileSync(new URL("handler.js", dir), "utf8");
if (handlerSrc.split(IMPORT_AI).length !== 2) { console.error("learn-gen/handler.js 里找不到（或不止一处）引入 shared/ai-call.js 的那一行"); process.exit(1); }
const aiCall = readFileSync(new URL("../shared/ai-call.js", import.meta.url), "utf8").replace(/^export /gm, "").trimEnd();
for (const name of ["function aiRequest", "function aiResult", "function aiStopError"]) if (!aiCall.includes(name)) { console.error("shared/ai-call.js 里缺少 " + name); process.exit(1); }
const handler = handlerSrc.replace(IMPORT_AI, "// ---- 以下一节由构建脚本从 shared/ai-call.js 原样复制 ----\n" + aiCall + "\n// ---- 复制结束 ----").replace(/^export /gm, "");
// 自定义接口地址检查：从 ai-proxy/handler.js 整段截取「自定义接口地址的网络安全检查」一节（到「登录凭证的快速检查」之前），去掉 export，
// 两个函数用同一份规则。标记找不到、或截出的内容缺 BAD_HOST / checkBaseUrl / resolveAll / v4 / isPublicIp 任何一个，构建直接失败。
// ai-proxy 改了这一节而这里没重新生成时，--check 会报不一致。
const proxy = readFileSync(new URL("../supabase/functions/ai-proxy/handler.js", import.meta.url), "utf8");
const START = "// ---------- 自定义接口地址的网络安全检查（SSRF） ----------", END = "// 登录凭证的快速检查";
const netStart = proxy.indexOf(START), netEnd = netStart < 0 ? -1 : proxy.indexOf(END, netStart);
if (netStart < 0 || netEnd < 0) { console.error("ai-proxy/handler.js 里找不到地址检查一节的起止标记"); process.exit(1); }
const netCheck = proxy.slice(netStart, netEnd).replace(/^export /gm, "").trimEnd() + "\n";
for (const name of ["const BAD_HOST", "function checkBaseUrl", "function resolveAll", "function v4", "function isPublicIp"]) if (!netCheck.includes(name)) { console.error("ai-proxy/handler.js 的地址检查一节里缺少 " + name); process.exit(1); }
const out = `// 由 tools/build-learn-gen.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「learn-gen」：知万物 AI 生成（资料分段、章节、知识点、讲解、题目），在服务器端分步执行。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）。
// 部署时关闭「Verify JWT」：本函数自己核对登录；分步自调用用服务端密钥（x-learn-internal）而不是用户的 JWT。
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

${handler}
// ---- 以下一节由构建脚本从 supabase/functions/ai-proxy/handler.js 原样复制 ----
${netCheck}
// ---- 复制结束 ----

// 服务端密钥：新版项目在 SUPABASE_SECRET_KEYS（JSON，取 default），旧版在 SUPABASE_SERVICE_ROLE_KEY
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\\/+$/, "");
const admin = createClient(supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  internalKey: secretKey,
  checkBase: makeCheckBase({ checkBaseUrl, isPublicIp, resolve: host => resolveAll(host, (h, t) => Deno.resolveDns(h, t), e => e instanceof Deno.errors.NotFound) }),
  selfUrl: supabaseUrl + "/functions/v1/learn-gen",
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[learn-gen]", ...a),
});
Deno.serve(req => handle(req, { waitUntil: p => globalThis.EdgeRuntime?.waitUntil?.(p) ?? p }));
`;
const target = new URL("index.ts", dir);
if (process.argv.includes("--check")) {
  let cur = ""; try { cur = readFileSync(target, "utf8"); } catch {}
  if (cur !== out) { console.error("index.ts 和 handler.js（或 ai-proxy/handler.js 的地址检查）不一致：请运行 node tools/build-learn-gen.mjs"); process.exit(1); }
  // 失败即拒绝：生成的入口里必须真的注入了 checkBase，并且用 resolveAll + Deno.resolveDns 解析（查询出错向上抛，#53）
  if (!/\n  checkBase: makeCheckBase\(\{ checkBaseUrl, isPublicIp, resolve: /.test(cur) || !cur.includes("resolve: host => resolveAll(host, (h, t) => Deno.resolveDns(h, t), e => e instanceof Deno.errors.NotFound)")) { console.error("index.ts 没有注入 checkBase / resolveAll + Deno.resolveDns"); process.exit(1); }
  console.log("learn-gen/index.ts 与 handler.js 一致");
} else { writeFileSync(target, out); console.log("已生成", target.pathname); }

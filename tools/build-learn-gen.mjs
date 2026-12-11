// 生成 Supabase Edge Function 的单文件入口 supabase/functions/learn-gen/index.ts（可以直接粘贴到 Supabase 后台的函数编辑器）。
// 用法：node tools/build-learn-gen.mjs        生成
//       node tools/build-learn-gen.mjs --check 只检查是否和 handler.js 一致（测试用）
import { readFileSync, writeFileSync } from "node:fs";
const dir = new URL("../supabase/functions/learn-gen/", import.meta.url);
const handler = readFileSync(new URL("handler.js", dir), "utf8").replace(/^export /gm, "");
const out = `// 由 tools/build-learn-gen.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「learn-gen」：知万物 AI 生成（资料分段、章节、知识点、讲解、题目），在服务器端分步执行。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）。
// 部署时关闭「Verify JWT」：本函数自己核对登录；分步自调用用服务端密钥（x-learn-internal）而不是用户的 JWT。
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

${handler}
// 服务端密钥：新版项目在 SUPABASE_SECRET_KEYS（JSON，取 default），旧版在 SUPABASE_SERVICE_ROLE_KEY
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\\/+$/, "");
const admin = createClient(supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  internalKey: secretKey,
  selfUrl: supabaseUrl + "/functions/v1/learn-gen",
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[learn-gen]", ...a),
});
Deno.serve(req => handle(req, { waitUntil: p => globalThis.EdgeRuntime?.waitUntil?.(p) ?? p }));
`;
const target = new URL("index.ts", dir);
if (process.argv.includes("--check")) {
  let cur = ""; try { cur = readFileSync(target, "utf8"); } catch {}
  if (cur !== out) { console.error("index.ts 和 handler.js 不一致：请运行 node tools/build-learn-gen.mjs"); process.exit(1); }
  console.log("learn-gen/index.ts 与 handler.js 一致");
} else { writeFileSync(target, out); console.log("已生成", target.pathname); }

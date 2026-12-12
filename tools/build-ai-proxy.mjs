// 生成 Supabase Edge Function 的单文件入口 supabase/functions/ai-proxy/index.ts（可以直接粘贴到 Supabase 后台的函数编辑器）。
// 用法：node tools/build-ai-proxy.mjs        生成
//       node tools/build-ai-proxy.mjs --check 只检查是否和 handler.js 一致（测试用）
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const dir = new URL("../supabase/functions/ai-proxy/", import.meta.url);
const src = readFileSync(new URL("handler.js", dir), "utf8");
const handler = src.replace(/^export /gm, "");
// /health 返回它，用来核对线上部署的是哪个版本。handler.js 和本脚本（生成的外壳、注入的依赖）任何一处变了，版本号都会变
const build = createHash("sha256").update(src).update(readFileSync(new URL(import.meta.url))).digest("hex").slice(0, 12);
const out = `// 由 tools/build-ai-proxy.mjs 从 handler.js 生成，不要直接改这个文件。
// Supabase Edge Function「ai-proxy」：AI 请求代发（密钥只在服务器端读取）。
// 需要的环境变量：SUPABASE_URL、SUPABASE_SECRET_KEYS 或 SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）；ALLOWED_ORIGINS（可选，逗号分隔，默认 App 网址）；
// GOOGLE_TRANSLATE_KEY（可选，机器翻译用，在 Edge Functions → Secrets 里设置；不设置时翻译接口返回「暂不可用」）。
// 部署设置：verify_jwt 必须为 false（见 supabase/config.toml；函数内部自己核对登录）。版本号：${build}
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

${handler}
// 服务端密钥：新版项目在 SUPABASE_SECRET_KEYS（JSON，取 default），旧版在 SUPABASE_SERVICE_ROLE_KEY
const secretKey = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return j.default || Object.values(j)[0]; } catch { return undefined; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(Deno.env.get("SUPABASE_URL"), secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const handle = createHandler({
  getUser: async token => { const { data, error } = await admin.auth.getUser(token); return error ? null : data.user; },
  rpc: (fn, args) => admin.rpc(fn, args),
  fetch: (u, o) => fetch(u, o),
  resolve: host => resolveAll(host, (h, t) => Deno.resolveDns(h, t), e => e instanceof Deno.errors.NotFound),
  translateKey: Deno.env.get("GOOGLE_TRANSLATE_KEY") || "",
  build: "${build}",
  allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") || "https://kureshiromio-sketch.github.io").split(",").map(s => s.trim()),
  log: (...a) => console.error("[ai-proxy]", ...a),
});
Deno.serve(req => handle(req, { waitUntil: p => globalThis.EdgeRuntime?.waitUntil?.(p) ?? p }));
`;
const target = new URL("index.ts", dir);
// 测试用：--test <文件> 生成一份只在测试里用的副本，把 OpenAI 的地址换成环境变量 TEST_OPENAI_BASE（指向本机假服务）。
// 线上的 index.ts 不含这一行。
const ti = process.argv.indexOf("--test");
if (ti > 0) {
  const marker = "const handle = createHandler({";
  writeFileSync(process.argv[ti + 1], out.replace(marker, 'PROVIDER_BASE.openai = Deno.env.get("TEST_OPENAI_BASE"); // 仅测试副本\n' + marker));
  console.log("已生成测试副本", process.argv[ti + 1]); process.exit(0);
}
if (process.argv.includes("--check")) {
  let cur = ""; try { cur = readFileSync(target, "utf8"); } catch {}
  if (cur !== out) { console.error("index.ts 和 handler.js 不一致：请运行 node tools/build-ai-proxy.mjs"); process.exit(1); }
  // 部署步骤文档里写的版本号（用户拿它和 /health 的返回对照）必须是当前版本
  // 最近一次部署用的文档：docs/云端函数-域名解析加固-部署步骤.md（#53）；更早的部署文档固定在各自的提交，版本号不再更新
  const DOC = "云端函数-域名解析加固-部署步骤.md";
  let doc = ""; try { doc = readFileSync(new URL("../docs/" + DOC, import.meta.url), "utf8"); } catch {}
  if (!doc.includes(`"build":"${build}"`)) { console.error(`docs/${DOC} 里的版本号不是当前的 ${build}：请更新文档里的检查一步`); process.exit(1); }
  console.log("index.ts 与 handler.js 一致；部署文档里的版本号一致（" + build + "）");
} else { writeFileSync(target, out); console.log("已生成", target.pathname); }

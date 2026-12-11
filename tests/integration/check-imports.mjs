// 静态检查：四个 App 和 shared/ 里所有 import { … } from "相对路径" 的名字，在被导入的文件里都确实 export 了
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
const root = resolve(dirname(new URL(import.meta.url).pathname), "../..");
const files = ["app.js", "learn/learn.js", "reader/reader.js", "wordgo/wordgo.js", "shared/db-guard.js", "shared/store.js", "shared/ai.js", "learn/gen.js", "supabase/functions/learn-gen/handler.js"].filter(f => existsSync(resolve(root, f)));
const exportsOf = f => {
  const s = readFileSync(f, "utf8"); const out = new Set();
  for (const m of s.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]);
  for (const m of s.matchAll(/export\s*\{([^}]*)\}/g)) for (const n of m[1].split(",")) { const p = n.trim().split(/\s+as\s+/); if (p[0]) out.add((p[1] || p[0]).trim()); }
  return out;
};
let bad = 0, n = 0;
for (const f of files) {
  const src = readFileSync(resolve(root, f), "utf8");
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'](\.[^"']+)["']/g)) {
    const target = resolve(root, dirname(f), m[2]);
    if (!existsSync(target)) { console.log(`FAIL ${f}: 找不到 ${m[2]}`); bad++; continue; }
    const ex = exportsOf(target);
    for (const name of m[1].split(",").map(x => x.trim().split(/\s+as\s+/)[0]).filter(Boolean)) { n++; if (!ex.has(name)) { console.log(`FAIL ${f}: ${m[2]} 没有导出 ${name}`); bad++; } }
  }
}
// import * as X from "…"：检查 X.名字 的用法
for (const f of files) {
  const src = readFileSync(resolve(root, f), "utf8");
  for (const m of src.matchAll(/import\s*\*\s*as\s+(\w+)\s+from\s*["'](\.[^"'?]+)[^"']*["']/g)) {
    const target = resolve(root, dirname(f), m[2]); if (!existsSync(target)) { console.log(`FAIL ${f}: 找不到 ${m[2]}`); bad++; continue; }
    const ex = exportsOf(target);
    for (const u of new Set([...src.matchAll(new RegExp("\\b" + m[1] + "\\.([A-Za-z_$][\\w$]*)", "g"))].map(x => x[1]))) { n++; if (!ex.has(u)) { console.log(`FAIL ${f}: ${m[2]} 没有导出 ${u}（${m[1]}.${u}）`); bad++; } }
  }
}
console.log(bad ? `FAIL 导入检查：${bad} 处不匹配（共 ${n} 个名字）` : `PASS 导入检查：${files.length} 个文件、${n} 个导入名字全部存在`);
process.exit(bad ? 1 : 0);

// 界面文字拆进文字表（#144）的工具。在仓库根目录运行：
//   node tools/i18n.mjs extract <learn|reader|wordgo|shared>    把这个部分界面代码里写死的中文换成 $t("键")，文字写进 <目录>/strings.zh.js
//   node tools/i18n.mjs extract <部分> --dry                     只列出会换的文字，不改文件
//   node tools/i18n.mjs check                                   检查：界面代码里不再有写死的中文（下面 CONFIG 里列出的例外除外），用到的键表里都有
// 新功能写界面文字时直接在文字表里加键、代码里用 $t("键")；也可以先写中文，再跑一次 extract 自动换。
//
// 换法（只拆不改，界面文字和以前逐字相同）：
//   - "保存" → $t("函数名.k1a2b")；带变量的模板 `共 ${n} 题` → $t("函数名.k…", { n })，表里写「共 {n} 题」
//   - HTML 模板里只换文字部分：`<button>取消</button>` → `<button>${$t("…")}</button>`；属性值（title、placeholder、aria-label）同样只换值
//   - 不带属性的行内标签（<b> <i> <em> <strong> <small> <br> <sup> <sub> <u>）留在一句话里，方便翻译时调语序
// 不换（见 skipReason）：注释、对象的键名、和别的字符串比较的、用来切分/查找文本的、正则、console 输出、CONFIG 里列出的数据和 AI 指令。
import { parse } from "./vendor/acorn.mjs";
import { fullAncestor } from "./vendor/acorn-walk.mjs";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// 每个部分：要换的文件；skipScopes：整个函数或常量都不换（AI 指令、数据）；skipTexts：这些文字原样留着（数据，不是界面文字），每条写原因
export const CONFIG = {
  learn: { dir: "learn", files: ["learn.js", "gen.js", "fx.js", "sounds.js"], skipScopes: {}, skipTexts: {} },
  reader: { dir: "reader", files: ["reader.js"], skipScopes: {}, skipTexts: {} },
  wordgo: { dir: "wordgo", files: ["wordgo.js", "core.js", "vocab-test-v2.js", "vocab-test-v21.js", "vocab-profile.js"], skipScopes: {}, skipTexts: {} },
  // shared/ai-call.js 不在内：云函数 learn-gen 构建时把它原样复制进去（tools/build-learn-gen.mjs），不能依赖浏览器的文字表；它的 3 条提示（AI_MESSAGES）留在代码里
  shared: { dir: "shared", files: ["account.js", "ai.js", "db-guard.js", "kuromoji.js", "layer.js", "press.js", "store.js", "ui.js"], skipScopes: {}, skipTexts: {} },
};
// 只在本工具里设好的例外清单；CONFIG_EXTRA 由 tools/i18n.config.mjs 提供（各部分的例外放那里，免得本文件太长）
try { const extra = (await import("./i18n.config.mjs")).default; for (const k of Object.keys(extra)) Object.assign(CONFIG[k], extra[k]); } catch (e) { if (e.code !== "ERR_MODULE_NOT_FOUND") throw e; }

export const FN = "$t";
const LETTER = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/; // 汉字、假名、韩文
const INLINE = /^<\/?(b|i|em|strong|small|br|sup|sub|u)\s*\/?>$/i;
const SENT = 0xe000; // 模板里的 ${} 在扫描时用私用区字符占位

const hash = s => { let h = 0x811c9dc5; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36).padStart(7, "0"); };
const COMPARE = new Set(["===", "!==", "==", "!=", "in", "instanceof"]);
const TEXT_METHODS = new Set(["split", "includes", "indexOf", "lastIndexOf", "startsWith", "endsWith", "replace", "replaceAll", "test", "match", "matchAll", "search", "padStart", "padEnd", "localeCompare", "has", "delete", "join"]);

function scopeName(anc) {
  for (let i = anc.length - 2; i >= 0; i--) {
    const n = anc[i], p = anc[i - 1];
    if ((n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ClassDeclaration") && n.id) return n.id.name;
    if (n.type === "VariableDeclarator" && n.id.type === "Identifier") return n.id.name;
    if ((n.type === "MethodDefinition" || n.type === "Property") && !n.computed && (n.value?.type?.includes("Function")) && n.key) return n.key.name || String(n.key.value);
    if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && !n.left.computed && /Function/.test(n.right.type)) return n.left.property.name;
    void p;
  }
  return "top";
}
const calleeName = c => c && (c.type === "Identifier" ? c.name : c.type === "MemberExpression" && !c.computed ? c.property.name : null);
const calleeObj = c => c && c.type === "MemberExpression" && c.object.type === "Identifier" ? c.object.name : null;

// 不换的原因；null 表示要换
function skipReason(node, anc, text, cfg) {
  if (!LETTER.test(text)) return "无文字";
  for (let i = anc.length - 2; i >= 0; i--) {
    const a = anc[i], child = anc[i + 1];
    const nm = a.type === "FunctionDeclaration" && a.id ? a.id.name : a.type === "VariableDeclarator" && a.id.type === "Identifier" ? a.id.name : (a.type === "Property" || a.type === "MethodDefinition") && !a.computed && a.key ? (a.key.name || a.key.value) : null;
    if (nm && cfg.skipScopes[nm]) return "例外：" + cfg.skipScopes[nm];
    if (a.type === "CallExpression" && calleeObj(a.callee) === "console") return "console";
    if (a.type === "TaggedTemplateExpression") return "带标签的模板";
    if (a.type === "NewExpression" && calleeName(a.callee) === "RegExp") return "正则";
    void child;
  }
  for (const [t, why] of Object.entries(cfg.skipTexts)) if (text === t || (t.endsWith("…") && text.startsWith(t.slice(0, -1)))) return "例外：" + why;
  for (const [a, b, why] of cfg.skipRanges || []) if (node.start >= a && node.end <= b) return "例外：" + why;
  const p = anc.at(-2);
  if (p.type === "Property" && p.key === node && !p.computed) return "键名";
  if (p.type === "Property" && p.key === node) return "计算键名";
  if (p.type === "MemberExpression" && p.property === node) return "取属性";
  if (p.type === "BinaryExpression" && COMPARE.has(p.operator)) return "比较";
  if (p.type === "SwitchCase" && p.test === node) return "比较";
  if (p.type === "ImportDeclaration" || p.type === "ExportAllDeclaration" || p.type === "ExportNamedDeclaration") return "导入";
  if (p.type === "ExpressionStatement" && p.directive) return "指令";
  if (p.type === "CallExpression" && p.arguments.includes(node) && TEXT_METHODS.has(calleeName(p.callee)) && calleeName(p.callee) !== "join") {
    // replace / replaceAll 的第二个参数是换上去的文字，照常换
    if (!(/^replace(All)?$/.test(calleeName(p.callee)) && p.arguments.indexOf(node) === 1)) return "文本处理";
  }
  // 数组里的字符串被 includes/indexOf 当数据查：数组本身是 .includes 的对象
  if (p.type === "ArrayExpression") { const g = anc.at(-3); if (g?.type === "MemberExpression" && g.object === p && TEXT_METHODS.has(g.property?.name)) return "文本处理"; }
  return null;
}

// 模板或字符串 → 片段：{ s: 文字 } 或 { e: 表达式节点 }
function pieces(node) {
  if (node.type === "Literal") return [{ s: node.value }];
  const out = [];
  node.quasis.forEach((q, i) => { if (q.value.cooked) out.push({ s: q.value.cooked }); if (i < node.expressions.length) out.push({ e: node.expressions[i] }); });
  return out;
}
const escTpl = s => s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\u0000-\u001f\u2028\u2029]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

// 把扁平文字切成「标签」「文字段」：返回 [{ tag: 字符串 } | { run: 字符串 }]
function splitHTML(flat) {
  const out = []; let i = 0, buf = "";
  const push = () => { if (buf) out.push({ run: buf }); buf = ""; };
  while (i < flat.length) {
    if (flat[i] === "<" && /[A-Za-z\/!]/.test(flat[i + 1] || "")) {
      let j = i + 1, q = null;
      for (; j < flat.length; j++) { const c = flat[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === ">") break; }
      if (j >= flat.length) { buf += flat.slice(i); break; } // 不完整的「<」：当文字
      const tag = flat.slice(i, j + 1);
      if (INLINE.test(tag)) buf += tag; else { push(); out.push({ tag }); }
      i = j + 1;
    } else buf += flat[i++];
  }
  push();
  return out;
}

export function extractFile(src, file, cfg, table, used) {
  const ast = parse(src, { ecmaVersion: "latest", sourceType: "module" });
  // skipMarkers：{ 文件名: [[起始注释, 结束注释, 原因]] }，两行注释之间整段不换（例如被云函数原样拼进去的代码）
  const ranges = [];
  for (const [a, b, why] of (cfg.skipMarkers || {})[basename(file)] || []) {
    const i = src.indexOf(a), j = i < 0 ? -1 : src.indexOf(b, i);
    if (i < 0 || j < 0) throw new Error(`${basename(file)} 里找不到不换区段的标记：${a} … ${b}`);
    ranges.push([i, j + b.length, why]);
  }
  cfg = { ...cfg, skipRanges: ranges };
  const cands = [], skipped = [];
  let hasFN = false;
  fullAncestor(ast, (node, _st, anc) => {
    if (node.type === "Identifier" && node.name === FN) hasFN = true;
    let text = null;
    if (node.type === "Literal" && typeof node.value === "string") text = node.value;
    else if (node.type === "TemplateLiteral") text = node.quasis.map(q => q.value.cooked ?? "").join("");
    if (text == null || !LETTER.test(text)) return;
    const why = skipReason(node, anc, text, cfg);
    if (why) { skipped.push({ node, why, text, line: src.slice(0, node.start).split("\n").length }); return; }
    cands.push({ node, cfg, scope: scopeName(anc), line: src.slice(0, node.start).split("\n").length });
  });
  // 在被跳过的节点里面的候选（如例外函数里的模板）在 skipReason 里已排除；被跳过节点的子模板单独判断
  const byStart = new Map(cands.map(c => [c.node, c]));
  const added = [];
  const keyFor = (scope, text, line) => {
    let k = `${scope}.k${hash(text).slice(0, 5)}`;
    for (let n = 6; table[k] != null && table[k] !== text; n++) k = `${scope}.k${hash(text).slice(0, n)}`;
    if (table[k] == null) { table[k] = text; added.push({ key: k, text, where: `${basename(file)}:${line}` }); }
    used.add(k);
    return k;
  };
  // 一段源码（换过里面的候选）：区间内最外层的候选用它的替换，其余照抄
  const memo = new Map();
  const inner = n => cands.filter(c => c.node !== n && c.node.start >= n.start && c.node.end <= n.end);
  function render(a, b, within) {
    const list = within.filter(c => c.node.start >= a && c.node.end <= b).filter((c, _i, arr) => !arr.some(o => o !== c && o.node.start <= c.node.start && o.node.end >= c.node.end));
    list.sort((x, y) => x.node.start - y.node.start);
    let out = "", pos = a;
    for (const c of list) { out += src.slice(pos, c.node.start) + replace(c); pos = c.node.end; }
    return out + src.slice(pos, b);
  }
  function replace(c) {
    if (memo.has(c.node)) return memo.get(c.node);
    const node = c.node, ps = pieces(node), exprs = [], cfg = c.cfg;
    const within = inner(node);
    let flat = "";
    for (const p of ps) { if (p.e) { flat += String.fromCharCode(SENT + exprs.length); exprs.push(p.e); } else flat += p.s; }
    const exprSrc = e => render(e.start, e.end, within);
    // 一段含中文的文字 → $t 调用的源码
    const call = run => {
      const params = [], names = new Map();
      let text = "";
      for (const ch of run) {
        const k = ch.charCodeAt(0) - SENT;
        if (k >= 0 && k < exprs.length) {
          const e = exprs[k], s = exprSrc(e), pure = /^(Identifier|MemberExpression)$/.test(e.type) && !/[(\[]/.test(s);
          let name = pure && names.get(s);
          if (!name) {
            const a0 = e.type === "CallExpression" && e.arguments.length === 1 ? e.arguments[0] : e;
            let base = a0.type === "Identifier" ? a0.name : a0.type === "MemberExpression" && !a0.computed ? a0.property.name : "p";
            base = base.replace(/^\$+/, "") || "p";
            name = base; for (let n = 2; params.some(x => x.name === name); n++) name = base + n;
            params.push({ name, s }); if (pure) names.set(s, name);
          }
          text += `{${name}}`;
        } else text += ch;
      }
      const key = keyFor(c.scope, text, c.line);
      const arg = params.length ? `, { ${params.map(x => (x.name === x.s ? x.name : `${x.name}: ${x.s}`)).join(", ")} }` : "";
      return `${FN}(${JSON.stringify(key)}${arg})`;
    };
    // 文字段：去掉两头空白后整段换；属性值：只换引号里的值
    const parts = []; // { lit: 文字 } | { code: 源码 }
    const lit = s => { for (const ch of s) { const k = ch.charCodeAt(0) - SENT; if (k >= 0 && k < exprs.length) parts.push({ code: exprSrc(exprs[k]) }); else { const last = parts.at(-1); if (last && "lit" in last) last.lit += ch; else parts.push({ lit: ch }); } } };
    for (const seg of splitHTML(flat)) {
      if (seg.tag) {
        if (!LETTER.test(seg.tag)) { lit(seg.tag); continue; }
        let rest = seg.tag;
        const re = /(=\s*)(["'])([^"']*)\2/g; let m, last = 0;
        while ((m = re.exec(rest))) {
          const v = m[3];
          if (!LETTER.test(v) || Object.hasOwn(cfg.skipTexts, v)) continue;
          lit(rest.slice(last, m.index + m[1].length + 1));
          parts.push({ code: call(v) });
          last = m.index + m[0].length - 1;
        }
        lit(rest.slice(last));
      } else {
        const run = seg.run;
        if (!LETTER.test(run)) { lit(run); continue; }
        const lead = run.match(/^\s*/)[0], trail = run.slice(lead.length).match(/\s*$/)[0];
        if (Object.hasOwn(cfg.skipTexts, run.slice(lead.length, run.length - trail.length))) { lit(run); continue; } // 例外的文字（数据）照抄
        lit(lead); parts.push({ code: call(run.slice(lead.length, run.length - trail.length)) }); lit(trail);
      }
    }
    let out;
    if (parts.length === 1 && parts[0].code) out = parts[0].code;
    else out = "`" + parts.map(p => ("lit" in p ? escTpl(p.lit) : "${" + p.code + "}")).join("") + "`";
    memo.set(node, out);
    return out;
  }
  const outSrc = cands.length ? render(0, src.length, cands) : src;
  return { outSrc, added, skipped, count: cands.length, hasFN };
}

// 文字表文件：export default { "键": "文字", … }，每条上面一行注释写出处
export function readTable(path) {
  if (!existsSync(path)) return { entries: new Map(), notes: new Map() };
  const src = readFileSync(path, "utf8"), entries = new Map(), notes = new Map();
  let note = null;
  for (const line of src.split("\n")) {
    const c = line.match(/^\s*\/\/ (.*)$/); if (c) { note = c[1]; continue; }
    const m = line.match(/^\s*("(?:[^"\\]|\\.)*"):\s*(.*?),?\s*$/);
    if (m) { const k = JSON.parse(m[1]); entries.set(k, JSON.parse(m[2])); if (note) notes.set(k, note); note = null; }
  }
  return { entries, notes };
}
export function writeTable(path, part, entries, notes) {
  const head = `// ${part} 的界面文字（简体中文）。由 tools/i18n.mjs 生成和维护，格式见 shared/i18n.js：键「函数名.编码」，{名字} 是参数。\n// 译文表放同一目录（strings.en.js 等），键相同。注释写的是用到这句的地方。\n`;
  const body = [...entries].map(([k, v]) => `${notes.get(k) ? `  // ${notes.get(k)}\n` : ""}  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join("\n");
  writeFileSync(path, `${head}export default {\n${body}\n};\n`);
}
const keysIn = src => new Set([...src.matchAll(/\$t\("((?:[^"\\]|\\.)*)"/g)].map(m => JSON.parse(`"${m[1]}"`)));
// index.html 里写死的文字：<span>文字</span> 加 data-i18n="键"；aria-label / title / placeholder 加 data-i18n-attr="属性:键"。
// 中文原样留在 HTML 里（加载前显示），App 启动时 applyI18n($t) 换成表里的。<title> 和 <meta> 是 App 名字，不换
const HTML_ATTRS = ["aria-label", "title", "placeholder"];
export function extractHTML(src, table, used, added) {
  const key = text => { let k = `index.k${hash(text).slice(0, 5)}`; for (let n = 6; table[k] != null && table[k] !== text; n++) k = `index.k${hash(text).slice(0, n)}`; if (table[k] == null) { table[k] = text; added.push({ key: k, text, where: "index.html" }); } used.add(k); return k; };
  let out = src.replace(/<span>([^<]*)<\/span>/g, (m, txt) => (LETTER.test(txt) ? `<span data-i18n="${key(txt)}">${txt}</span>` : m));
  out = out.replace(/<(?!title|meta)([a-z]+)\b([^>]*)>/g, (m, tag, attrs) => {
    if (/data-i18n-attr=/.test(attrs)) return m;
    const pairs = [];
    for (const a of HTML_ATTRS) { const mm = attrs.match(new RegExp(`\\s${a}="([^"]*)"`)); if (mm && LETTER.test(mm[1])) pairs.push(`${a}:${key(mm[1])}`); }
    return pairs.length ? `<${tag}${attrs} data-i18n-attr="${pairs.join(";")}">` : m;
  });
  return out;
}
const htmlKeys = src => new Set([...src.matchAll(/data-i18n="([^"]+)"/g)].map(m => m[1]).concat([...src.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap(m => m[1].split(";").map(x => x.slice(x.indexOf(":") + 1)))));
// index.html 里还没有标记的中文（<title>、<meta> 除外）
const htmlLeft = src => { const t = {}, u = new Set(), a = []; extractHTML(src, t, u, a); return a; };

function importLine(cfg) { return `import { ${FN} } from "./t.js";`; }
function addImport(src, cfg) {
  if (src.includes(importLine(cfg))) return src;
  const ast = parse(src, { ecmaVersion: "latest", sourceType: "module" });
  const imps = ast.body.filter(n => n.type === "ImportDeclaration");
  if (!imps.length) { const head = src.match(/^(?:\/\/[^\n]*\n)*/)[0]; return head + importLine(cfg) + "\n" + src.slice(head.length); } // 放在开头的说明注释后面
  const end = imps.at(-1).end;
  return src.slice(0, end) + "\n" + importLine(cfg) + src.slice(end);
}

function runExtract(part, dry) {
  const cfg = CONFIG[part]; if (!cfg) throw new Error("没有这个部分：" + part);
  const tpath = join(ROOT, cfg.dir, "strings.zh.js");
  const { entries, notes } = readTable(tpath);
  const table = Object.fromEntries(entries), used = new Set();
  let total = 0;
  for (const f of cfg.files) {
    const p = join(ROOT, cfg.dir, f); const src = readFileSync(p, "utf8");
    for (const k of keysIn(src)) used.add(k);
    const r = extractFile(src, p, cfg, table, used);
    if (r.hasFN && !src.includes(importLine(cfg)) && r.count) throw new Error(`${f} 里已经有别的 ${FN}，换不了`);
    for (const a of r.added) { notes.set(a.key, a.where); if (dry) console.log(`+ ${a.where}  ${a.key}  ${JSON.stringify(a.text)}`); }
    if (dry) for (const s of r.skipped) if (s.why !== "无文字") console.log(`  不换 ${basename(f)}:${s.line} [${s.why}] ${JSON.stringify(s.text.slice(0, 80))}`);
    total += r.count;
    if (!dry && r.count) writeFileSync(p, addImport(r.outSrc, cfg));
  }
  const hp = join(ROOT, cfg.dir, "index.html");
  if (existsSync(hp)) {
    const h = readFileSync(hp, "utf8"); for (const k of htmlKeys(h)) used.add(k);
    const added = [], nh = extractHTML(h, table, used, added);
    for (const a of added) { notes.set(a.key, a.where); if (dry) console.log(`+ index.html  ${a.key}  ${JSON.stringify(a.text)}`); }
    if (!dry && nh !== h) writeFileSync(hp, nh);
  }
  const out = new Map([...Object.entries(table)].filter(([k]) => used.has(k)));
  if (!dry) {
    writeTable(tpath, cfg.dir, out, notes);
    const tjs = join(ROOT, cfg.dir, "t.js");
    if (!existsSync(tjs)) writeFileSync(tjs, `// ${cfg.dir} 的取字函数 ${FN}(键, 参数)：从文字表取界面文字（#144），做法见 shared/i18n.js\nimport ZH from "./strings.zh.js";\nimport { makeT } from "${cfg.dir === "shared" ? "./i18n.js" : "../shared/i18n.js"}";\nexport const ${FN} = makeT(ZH);\n`);
  }
  console.log(`${part}：换了 ${total} 处，文字表 ${out.size} 条${dry ? "（试运行，没改文件）" : ""}`);
}

function runCheck() {
  let bad = 0;
  for (const [part, cfg] of Object.entries(CONFIG)) {
    const tpath = join(ROOT, cfg.dir, "strings.zh.js");
    const { entries } = readTable(tpath);
    if (!entries.size) { console.log(`SKIP ${part}：还没有文字表`); continue; }
    const table = Object.fromEntries(entries), used = new Set();
    for (const f of cfg.files) {
      const p = join(ROOT, cfg.dir, f); const src = readFileSync(p, "utf8");
      for (const k of keysIn(src)) { used.add(k); if (!entries.has(k)) { bad++; console.log(`FAIL ${part}/${f}：键 ${k} 不在文字表里`); } }
      const r = extractFile(src, p, cfg, { ...table }, new Set());
      for (const a of r.added) { bad++; console.log(`FAIL ${part}/${a.where}：写死的中文 ${JSON.stringify(a.text.slice(0, 60))}（放进文字表，或在 tools/i18n.config.mjs 列为例外）`); }
    }
    const hp = join(ROOT, cfg.dir, "index.html");
    if (existsSync(hp)) {
      const h = readFileSync(hp, "utf8");
      for (const k of htmlKeys(h)) { used.add(k); if (!entries.has(k)) { bad++; console.log(`FAIL ${part}/index.html：键 ${k} 不在文字表里`); } }
      for (const a of htmlLeft(h)) { bad++; console.log(`FAIL ${part}/index.html：写死的中文 ${JSON.stringify(a.text)}`); }
    }
    const unused = [...entries.keys()].filter(k => !used.has(k));
    console.log(`${unused.length ? "WARN" : "PASS"} ${part}：文字表 ${entries.size} 条${unused.length ? `，${unused.length} 条没用到：${unused.slice(0, 5).join(" ")}` : ""}`);
  }
  console.log(bad ? `FAIL 共 ${bad} 处` : "PASS 界面代码里没有写死的中文（例外见 tools/i18n.config.mjs）");
  process.exitCode = bad ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, part, flag] = process.argv.slice(2);
  if (cmd === "extract") runExtract(part, flag === "--dry");
  else if (cmd === "check") runCheck();
  else if (cmd !== "verify") console.log("用法：node tools/i18n.mjs extract <learn|reader|wordgo|shared> [--dry] | check");
}

// 核对（自测用）：node tools/i18n.mjs verify <部分> <git 版本>
// 把现在代码里的 $t(…) 按文字表换回原文，和那个版本的代码比语法树（字符串、模板拼接方式不同但结果相同的算一样）。
// 一致 = 只拆没改：界面上的文字和以前逐字相同，程序的其他部分没动
export function canon(src, table) {
  const ast = parse(src, { ecmaVersion: "latest", sourceType: "module" });
  const strip = n => {
    if (Array.isArray(n)) return n.map(strip);
    if (!n || typeof n !== "object") return n;
    // $t("键", { 名: 表达式 }) → 模板
    if (table && n.type === "CallExpression" && n.callee.type === "Identifier" && n.callee.name === FN && n.arguments[0]?.type === "Literal") {
      const v = table[n.arguments[0].value]; if (typeof v !== "string") return { type: "MISSING", key: n.arguments[0].value };
      const params = {}; for (const pr of n.arguments[1]?.properties || []) params[pr.key.name] = pr.value;
      const parts = []; let last = 0;
      for (const m of v.matchAll(/\{(\w+)\}/g)) { if (!(m[1] in params)) continue; parts.push({ s: v.slice(last, m.index) }, { e: strip(params[m[1]]) }); last = m.index + m[0].length; }
      parts.push({ s: v.slice(last) });
      return flat(parts);
    }
    if (n.type === "Literal" && typeof n.value === "string") return flat([{ s: n.value }]);
    if (n.type === "TemplateLiteral") {
      const parts = []; n.quasis.forEach((q, i) => { parts.push({ s: q.value.cooked }); if (i < n.expressions.length) parts.push({ e: strip(n.expressions[i]) }); });
      return flat(parts);
    }
    const o = {};
    for (const [k, v] of Object.entries(n)) if (!["start", "end", "raw", "loc", "range"].includes(k)) o[k] = strip(v);
    if (n.type === "TaggedTemplateExpression") o.quasi = n.quasi.quasis.map(q => q.value.raw); // 带标签的模板按原样比
    return o;
  };
  // 拼成一串：嵌套的模板摊平，相邻文字合并；整串只有文字时当普通字符串
  const flat = parts => {
    const out = [];
    for (const p of parts) {
      if (p.e && p.e.type === "STR") { for (const q of p.e.parts) out.push(q); continue; }
      out.push(p);
    }
    const merged = [];
    for (const p of out) { if (p.s != null && merged.length && merged.at(-1).s != null) merged.at(-1).s += p.s; else if (p.s !== "") merged.push({ ...p }); }
    return { type: "STR", parts: merged };
  };
  // 和 import 无关：去掉本工具加的 import 行
  ast.body = ast.body.filter(n => !(n.type === "ImportDeclaration" && n.source.value === "./t.js"));
  return JSON.stringify(strip(ast));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "verify") {
  const [, , , part, rev] = process.argv; const cfg = CONFIG[part];
  const { execFileSync } = await import("node:child_process");
  const table = Object.fromEntries(readTable(join(ROOT, cfg.dir, "strings.zh.js")).entries);
  let bad = 0;
  for (const f of cfg.files) {
    const rel = `${cfg.dir}/${f}`;
    let old; try { old = execFileSync("git", ["show", `${rev}:${rel}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 }); } catch { console.log(`SKIP ${rel}：${rev} 里没有`); continue; }
    const a = canon(old, null), b = canon(readFileSync(join(ROOT, rel), "utf8"), table);
    if (a === b) console.log(`PASS ${rel}：换回原文后和 ${rev} 相同`);
    else { bad++; let i = 0; while (a[i] === b[i]) i++; console.log(`FAIL ${rel}：从第 ${i} 个字符起不同\n  原来：${a.slice(Math.max(0, i - 200), i + 200)}\n  现在：${b.slice(Math.max(0, i - 200), i + 200)}`); }
  }
  process.exitCode = bad ? 1 : 0;
}

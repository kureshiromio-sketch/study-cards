// 测试用：按 PostgREST 的过滤语法解析网址里的条件（只实现本项目用到的：eq gt gte lt lte in，以及 or=(…) / and(…)）。
// 引号规则照 PostgREST 源码（QueryParams.hs 的 pQuotedValue）：双引号里「\ 后面的一个字符照原样」，其余字符照原样；
// 没有引号的值读到 , 或 ) 为止。比较按 JS 字符串顺序（真实数据库按排序规则，见 59-词键同步核对 里的 PostgreSQL 实测）。
// 这是模拟，不能代替真实 PostgREST。
export function parseValue(s, i, stop = ",)") {
  if (s[i] === '"') {
    let out = ""; i++;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "\\") { i++; if (i >= s.length) throw new Error("引号里的反斜杠后面没有字符"); out += s[i]; continue; }
      if (c === '"') return [out, i + 1];
      out += c;
    }
    throw new Error("引号没有闭合：" + s);
  }
  let j = i; while (j < s.length && !stop.includes(s[j])) j++;
  return [s.slice(i, j), j];
}
function parseList(s, i) { // (a,"b",c)
  if (s[i] !== "(") throw new Error("in 后面要有括号：" + s);
  const out = []; i++;
  if (s[i] === ")") return [out, i + 1];
  for (;;) {
    const [v, j] = parseValue(s, i); out.push(v); i = j;
    if (s[i] === ",") { i++; continue; }
    if (s[i] === ")") return [out, i + 1];
    throw new Error("列表格式不对：" + s);
  }
}
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function opPred(col, op, val) {
  if (op === "in") { const set = new Set(val); return r => set.has(String(r[col])); }
  const f = { eq: c => c === 0, gt: c => c > 0, gte: c => c >= 0, lt: c => c < 0, lte: c => c <= 0 }[op];
  if (!f) throw new Error("不支持的运算：" + op);
  return r => f(cmp(String(r[col]), val));
}
// 「col.op.value」，从 s[i] 开始；返回 [谓词, 下一个位置]
function parseCond(s, i, stop) {
  const m = /^([a-z_]+)\.(eq|gt|gte|lt|lte|in)\./.exec(s.slice(i));
  if (!m) throw new Error("条件格式不对：" + s.slice(i));
  i += m[0].length;
  const [val, j] = m[2] === "in" ? parseList(s, i) : parseValue(s, i, stop);
  return [opPred(m[1], m[2], val), j];
}
// 逻辑组：s[i] 是 "("
function parseGroup(s, i, kind) {
  if (s[i] !== "(") throw new Error("逻辑条件要有括号：" + s);
  const parts = []; i++;
  for (;;) {
    let p;
    if (s.startsWith("and(", i)) [p, i] = parseGroup(s, i + 3, "and");
    else if (s.startsWith("or(", i)) [p, i] = parseGroup(s, i + 2, "or");
    else [p, i] = parseCond(s, i, ",)");
    parts.push(p);
    if (s[i] === ",") { i++; continue; }
    if (s[i] === ")") { i++; break; }
    throw new Error("逻辑条件格式不对：" + s);
  }
  return [kind === "or" ? r => parts.some(f => f(r)) : r => parts.every(f => f(r)), i];
}
// 一个查询参数 → 谓词。key=or / and 时 value 是 "(…)"；其余 key 是列名，value 是 "op.值"
export function paramPred(key, value) {
  if (key === "or" || key === "and") { const [p, i] = parseGroup(value, 0, key); if (i !== value.length) throw new Error("多余的字符：" + value); return p; }
  const [p, i] = parseCond(key + "." + value, 0, "");
  if (i !== key.length + 1 + value.length) throw new Error("多余的字符：" + value);
  return p;
}

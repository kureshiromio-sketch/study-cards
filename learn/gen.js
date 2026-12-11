// 知万物：资料导入 + AI 生成的客户端部分（文件取文字、用量估算、和云端函数 learn-gen 的通信）。
// 服务器端见 supabase/functions/learn-gen/handler.js 和 supabase/migrations/003-learn-gen.sql。
export const LANG_NAMES = { zh: "中文", ja: "日本語", en: "English" };
export const SEG_CHARS = 6000;           // 与 handler.js 一致
export const MAX_FILE_CHARS = 1_500_000; // 单个文件字数上限
export const MAX_TOTAL_CHARS = 3_000_000;

// ---------- 文件 → 文字 ----------
const decodeText = buf => {
  for (const enc of ["utf-8", "shift_jis", "gb18030"]) {
    try { return new TextDecoder(enc, { fatal: true }).decode(buf); } catch {}
  }
  return new TextDecoder().decode(buf);
};
// 最小 zip 读取（docx 是 zip）：用浏览器自带的 DecompressionStream，不需要第三方库
async function unzipEntry(buf, wantName) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), dec = new TextDecoder();
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("不是有效的 docx 文件");
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
  for (let i = 0; i < n && p + 46 <= buf.byteLength; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    if (name === wantName) {
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      const data = u8.slice(start, start + csize);
      if (method === 0) return data;
      if (method !== 8) throw new Error("不支持的 docx 压缩方式");
      return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error("docx 文件里没有正文");
}
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export function docxXmlToText(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("docx 正文无法解析");
  const out = [];
  for (const p of doc.getElementsByTagNameNS(W_NS, "p")) {
    let line = "";
    const walk = el => { for (const ch of el.childNodes) { if (ch.nodeType !== 1) continue; const ln = ch.localName; if (ln === "t") line += ch.textContent; else if (ln === "tab") line += "\t"; else if (ln === "br" || ln === "cr") line += "\n"; else walk(ch); } };
    walk(p);
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
async function pdfToText(buf) {
  const pdfjs = await import("./vendor/pdfjs/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    let s = "", prev = "";
    for (const it of tc.items) {
      if (!("str" in it)) continue;
      const t = it.str;
      if (t && prev && /[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(t)) s += " ";
      s += t; prev = t;
      if (it.hasEOL) { s += "\n"; prev = ""; }
    }
    pages.push(s.trim());
  }
  const text = pages.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.replace(/\s/g, "").length < doc.numPages * 20) throw new Error("这个 PDF 没有可提取的文字（可能是扫描件），暂不支持");
  return text;
}
// 返回 { name, text }；不支持的类型抛错
export async function fileToText(file) {
  const name = file.name || "资料";
  const ext = (name.match(/\.([a-z0-9]+)$/i) || [, ""])[1].toLowerCase();
  const buf = await file.arrayBuffer();
  let text;
  if (ext === "docx") text = docxXmlToText(new TextDecoder().decode(await unzipEntry(buf, "word/document.xml")));
  else if (ext === "pdf") text = await pdfToText(buf);
  else if (["txt", "md", "text", "csv", ""].includes(ext) || /^text\//.test(file.type)) text = decodeText(buf);
  else throw new Error("不支持的文件类型，请上传 TXT、DOCX 或 PDF");
  text = String(text).replace(/\r\n?/g, "\n").trim();
  if (!text) throw new Error("文件里没有文字");
  if (text.length > MAX_FILE_CHARS) throw new Error(`文件过大（${Math.round(text.length / 10000)} 万字），单个文件最多 ${MAX_FILE_CHARS / 10000} 万字`);
  return { name, text };
}

// ---------- 用量估算（粗略；实际以服务商计费为准）----------
export function estimate(chars) {
  const segs = Math.max(1, Math.ceil(chars / SEG_CHARS));
  const chapters = Math.min(20, Math.max(4, Math.round(chars / 15000)));
  const points = chapters * 5;
  const perChapter = Math.min(40000, Math.ceil(chars / chapters) * 1.3);
  const inChars = chars + segs * 400 + chapters * perChapter + points * Math.min(20000, perChapter) + chapters * perChapter;
  const outTokens = segs * 300 + 1500 + chapters * 600 + points * 1500 + chapters * 2500;
  return { segs, chapters, points, calls: segs + 1 + chapters + points + chapters, tokens: Math.round(inChars / 1.3 + outTokens) };
}
export const fmtTokens = n => (n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)} 万` : String(n));

// ---------- 云端函数 ----------
export const PHASE_TEXT = {
  outline: "正在分析资料", chapters: "正在规划章节", chapters_review: "章节待确认", points: "正在生成知识点", points_review: "知识点待确认", content: "正在生成讲解和题目", done: "已完成",
};
export function jobText(j) {
  if (!j) return "";
  if (j.status === "cancelled") return "已停止";
  if (j.status === "error") return "出错：" + (j.error || "");
  if (j.status === "paused") return j.error || "已暂停";
  if (j.status === "done") return "已完成";
  const p = j.progress || {};
  const n = p.total ? ` ${p.done || 0}/${p.total}` : "";
  return (PHASE_TEXT[j.phase] || j.phase) + (j.status === "running" ? n : "");
}
const ACTIVE = ["running", "waiting", "paused", "error"];
export function createGenClient(store, o) {
  const url = () => String(o.sbUrl?.() || "").replace(/\/+$/, "") + "/functions/v1/learn-gen";
  const wrap = e => {
    const code = String(e?.code || "");
    if (/42P01|42883|PGRST20[25]/.test(code)) return Object.assign(new Error("AI 生成服务暂不可用"), { code: "unavailable" });
    return e instanceof Error ? e : new Error(e?.message || String(e));
  };
  const q = async p => { const { data, error } = await p; if (error) throw wrap(error); return data; };
  return {
    ready() { if (!store.sb) return "云同步未配置"; if (!store.user || store.locked) return "请先登录"; return ""; },
    async call(action, body) {
      const { data } = await store.sb.auth.getSession();
      const t = data?.session?.access_token; if (!t) throw Object.assign(new Error("请先登录"), { code: "auth" });
      let res;
      try { res = await fetch(url(), { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + t, apikey: String(o.sbKey?.() || "") }, body: JSON.stringify({ action, ...body }) }); }
      catch { throw Object.assign(new Error("无法连接 AI 生成服务"), { code: "network" }); }
      let j = null; try { j = await res.json(); } catch {}
      if (!res.ok) {
        const code = j?.error?.code || "";
        const msg = j?.error?.message || (res.status === 404 ? "AI 生成服务暂不可用" : res.status === 401 ? "登录已过期，请重新登录" : `请求失败（${res.status}）`);
        throw Object.assign(new Error(msg), { code: code || (res.status === 404 ? "unavailable" : "http"), status: res.status });
      }
      return j;
    },
    latest: pid => q(store.sb.from("lg_jobs").select("id,project_id,phase,status,progress,error,requests,tokens,opts,updated_at,created_at").eq("project_id", pid).order("created_at", { ascending: false }).limit(1).maybeSingle()),
    recent: since => q(store.sb.from("lg_jobs").select("id,project_id,phase,status,opts,created_at").gte("created_at", since).order("created_at", { ascending: false })),
    active: () => q(store.sb.from("lg_jobs").select("id,project_id,phase,status,progress,error,updated_at").in("status", ACTIVE).order("created_at", { ascending: false })),
    sources: pid => q(store.sb.from("lg_sources").select("id,name,chars,created_at").eq("project_id", pid).order("created_at")),
    addSource: (pid, name, text) => q(store.sb.from("lg_sources").insert({ project_id: pid, name, text, chars: text.length }).select("id,name,chars,created_at").single()),
    delSource: id => q(store.sb.from("lg_sources").delete().eq("id", id)),
  };
}

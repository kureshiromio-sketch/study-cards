// Supabase Edge Function「tts-gen」：单词go 随身听，给例句预生成音频（#155，创始人 2026-12-19 定）。【只部署到 Demo 测试库】
// 每次调用从 tts_pending()（迁移 009）取一小批还没有音频的句子，向 Google 语音合成要原始音频（LINEAR16），
// 在这里转成 64 kbps 单声道 MP3（Google 直接给的 MP3 码率偏低，创始人试听后选了 64k），存进公开的存储桶 tts，再记进 tts_audio。
// Google 账号没有设花费上限，所以本函数自己卡每月字数：本月已用字数到 MONTH_CAP 就不再生成。
//
// 环境变量：GOOGLE_TTS_KEY（创始人自己存）、BATCH_RUN_TOKEN（请求头 x-run-token 口令）、SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY（自动提供）。
// 部署时关闭「Verify JWT」：本函数自己核对口令。
// 请求（POST JSON）：{ voice, n?: 一次几句（默认 4，最多 6；多了会超出函数的计算资源上限）, pre?: 只管 h 首位是这些字符的句子 }
//   → { done, chars, month, left }；本月额度用完时 { stop: "cap" }；没有要做的 { done: 0 }。
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";
import { Mp3Encoder } from "npm:@breezystack/lamejs@1";

const MONTH_CAP = 950000;   // Chirp 3 HD 每月免费 100 万字，留 5 万字余量（试听样本等）
const VOICES = { "en-US-Chirp3-HD-Aoede": "en-US", "en-GB-Chirp3-HD-Puck": "en-GB" };   // 创始人 12-19 定的：美音 Aoede、英音 Puck。日语、韩语有例句后再加
const json = (s, b) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });

// 解析 WAV，取出 16 位单声道 PCM 和采样率
function wavPcm(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 12, rate = 24000, ch = 1;
  while (p + 8 <= v.byteLength) {
    const id = String.fromCharCode(buf[p], buf[p + 1], buf[p + 2], buf[p + 3]), len = v.getUint32(p + 4, true);
    if (id === "fmt ") { ch = v.getUint16(p + 10, true); rate = v.getUint32(p + 12, true); }
    if (id === "data") return { rate, ch, pcm: new Int16Array(buf.slice(p + 8, p + 8 + (Math.min(len, v.byteLength - p - 8) & ~1)).buffer) };
    p += 8 + len + (len & 1);
  }
  throw new Error("WAV 格式不对");
}

function toMp3({ rate, ch, pcm }) {
  if (ch !== 1) throw new Error("不是单声道");
  const enc = new Mp3Encoder(1, rate, 64), parts = [];
  for (let i = 0; i < pcm.length; i += 1152) { const b = enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (b.length) parts.push(b); }
  const f = enc.flush(); if (f.length) parts.push(f);
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let o = 0; for (const b of parts) { out.set(b, o); o += b.length; }
  return out;
}

Deno.serve(async req => {
  const token = Deno.env.get("BATCH_RUN_TOKEN");
  if (!token || req.headers.get("x-run-token") !== token) return json(401, { error: "unauthorized" });
  if (req.method !== "POST") return json(405, { error: "method" });
  const key = Deno.env.get("GOOGLE_TTS_KEY");
  if (!key) return json(503, { error: "GOOGLE_TTS_KEY 未设置" });
  const b = await req.json().catch(() => ({}));
  const lang = VOICES[b.voice];
  if (!lang) return json(400, { error: "voice" });
  const n = Math.min(Math.max(b.n | 0 || 4, 1), 6);
  const pre = typeof b.pre === "string" && /^[0-9a-f]{0,16}$/.test(b.pre) ? b.pre : "";
  const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

  const m = await db.rpc("tts_month_chars");
  if (m.error) return json(500, { error: m.error.message });
  let left = MONTH_CAP - Number(m.data);
  if (left <= 0) return json(200, { stop: "cap", month: Number(m.data) });
  const p = await db.rpc("tts_pending", { p_voice: b.voice, p_n: n, p_pre: pre });
  if (p.error) return json(500, { error: p.error.message });
  const todo = [];
  for (const r of p.data) { const c = [...r.txt].length; if (c > left) break; left -= c; todo.push({ ...r, chars: c }); }
  if (!todo.length) return json(200, p.data.length ? { stop: "cap", month: Number(m.data) } : { done: 0 });
  const spent = todo.reduce((s, r) => s + r.chars, 0);
  const sp = await db.from("tts_spend").insert({ chars: spent, note: b.voice });
  if (sp.error) return json(500, { error: "记字数失败：" + sp.error.message });

  const res = await Promise.all(todo.map(async r => {
    try {
      const g = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
        method: "POST", headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({ input: { text: r.txt }, voice: { languageCode: lang, name: b.voice }, audioConfig: { audioEncoding: "LINEAR16" } }),
      });
      const j = await g.json();
      if (!g.ok) return { err: `google ${g.status} ${JSON.stringify(j).slice(0, 200)}` };
      const bin = atob(j.audioContent), raw = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
      return { r, raw };
    } catch (e) { return { err: String(e?.message || e).slice(0, 200) }; }
  }));

  const errs = [], rows = [];
  for (const x of res) {
    if (x.err) { errs.push(x.err); continue; }
    try {
      const mp3 = toMp3(wavPcm(x.raw));
      const up = await db.storage.from("tts").upload(`${b.voice}/${x.r.h.slice(0, 2)}/${x.r.h}.mp3`, mp3, { contentType: "audio/mpeg", upsert: true, cacheControl: "31536000" });
      if (up.error) { errs.push("upload " + up.error.message); continue; }
      rows.push({ voice: b.voice, h: x.r.h, chars: x.r.chars, bytes: mp3.length });
    } catch (e) { errs.push(String(e?.message || e).slice(0, 200)); }
  }
  if (rows.length) { const i = await db.from("tts_audio").upsert(rows, { onConflict: "voice,h" }); if (i.error) errs.push("记录 " + i.error.message); }
  return json(200, { done: rows.length, chars: rows.reduce((s, r) => s + r.chars, 0), month: Number(m.data) + spent, errs: errs.slice(0, 5) });
});

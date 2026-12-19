// Supabase Edge Function「sent-batch」：单词go 英语例句批量补写（创始人 2026-12-19 定）。【只部署到 Demo 测试库】
// 用 Message Batches 接口（半价）一次给很多词写例句，结果原样存进暂存表 sent_batch_out（迁移 007）。
// 不直接写共用表 word_sents：线程读出后用和 App 同一套规则逐句检查，合格的再经 word_sents_add 只填空写入。
//
// 需要的环境变量：
//   BATCH_ANTHROPIC_KEY  创始人自己存的 Claude API 密钥（和 App 的 AI 代理分开）
//   BATCH_RUN_TOKEN      调用本函数要带的口令（请求头 x-run-token），防止别人乱调
//   WORDGO_DATA_URL      词库所在网址（Demo：https://kureshiromio-sketch.github.io/study-cards/demo/wordgo/data/）
//   SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY（Supabase 自动提供）
// 部署时关闭「Verify JWT」：本函数自己核对口令。
//
// 请求（POST JSON，带请求头 x-run-token）：
//   { action: "submit", model, tag, words: [词…], per?: 每个请求几个词（默认 10）, effort?: 默认 "low" }
//       → 建一个 batch，记进 sent_batch_jobs，返回 { id, n_requests }
//   { action: "translate", model, tag, items: [{ id, word, en }…] } → 同一批句子只翻译（zh、m、p），返回 { id, n_requests }
//   { action: "cancel", id } → 取消还没跑完的 batch
//   { action: "collect", id } → batch 还没结束返回 { status }；结束了把每个结果写进 sent_batch_out，返回 { status, counts, usage }
// @ts-nocheck
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const LEVEL = 2000;        // 例句里除目标词外只用最常见的 2,000 个词（按英美平均名次，和 App 共用例句一致）
const CANDIDATES = 4;      // 每词写 4 句候选，检查后留 3 句
const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5"];

let dictP = null;
async function loadDict() {
  const base = Deno.env.get("WORDGO_DATA_URL") || "https://kureshiromio-sketch.github.io/study-cards/wordgo/data/";
  const [d, rk] = await Promise.all([fetch(base + "en.json").then(r => r.json()), fetch(base + "en-rank.json").then(r => r.json())]);
  const c = rk.cols.indexOf("avg");
  const byWord = new Map();
  d.rows.forEach((r, i) => byWord.set(r[0], { mean: r[2], rank: rk.rows[i][c] || r[4] }));
  const common = [...byWord].filter(([, e]) => e.rank <= LEVEL).sort((a, b) => a[1].rank - b[1].rank).map(([w]) => w);
  return { byWord, common };
}

const system = common => `You write example sentences for an English vocabulary app used by Chinese learners.

For each target word you are given, write ${CANDIDATES} different example sentences.

Rules for every sentence:
1. It must contain the target word (an inflected form such as a plural, past tense or -ing form is fine; a phrase must appear exactly).
2. Apart from the target word, use only words from the COMMON WORDS list below, in their base form wherever you can (inflected forms such as "are", "went", "children" are often counted as new words). At most one word in the sentence may come from outside the list.
3. No names of people or places, no brand names.
4. Natural, idiomatic, 6 to 14 words, and the sentence makes the meaning of the target word clear.
5. Cover the most common meanings and uses of the word; the sentences should differ in meaning or use where the word has more than one.
6. Avoid sentences that are offensive, violent, sexual or political.

For each sentence also give:
- zh: a natural, formal Simplified Chinese translation of the whole sentence
- m: the meaning of the target word in this sentence, in Simplified Chinese, 2 to 8 characters
- p: the part of speech of the target word in this sentence

COMMON WORDS:
${common.join(" ")}`;

const userMsg = items => "Target words (with dictionary meanings for reference):\n" + items.map(x => `- ${x.w}: ${String(x.mean).replace(/\s+/g, " ").slice(0, 160)}`).join("\n");

const schema = {
  type: "object", additionalProperties: false, required: ["items"],
  properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["word", "sents"], properties: {
    word: { type: "string" },
    sents: { type: "array", items: { type: "object", additionalProperties: false, required: ["en", "zh", "m", "p"], properties: {
      en: { type: "string" }, zh: { type: "string" }, m: { type: "string" },
      p: { type: "string", enum: ["n", "v", "adj", "adv", "prep", "conj", "pron", "num", "int", "art"] },
    } } },
  } } } },
};

// 同一批英文句子让两个型号各自翻译，好逐句比较译文（创始人 12-19 要的对照）
const TR_SYS = `You translate English example sentences for Chinese learners of English. For each item, give:
- zh: a natural, formal Simplified Chinese translation of the whole sentence
- m: the meaning of the target word in this sentence, in Simplified Chinese, 2 to 8 characters
- p: the part of speech of the target word in this sentence
Keep the items in the same order and copy the id unchanged.`;
const trSchema = {
  type: "object", additionalProperties: false, required: ["items"],
  properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "zh", "m", "p"], properties: {
    id: { type: "string" }, zh: { type: "string" }, m: { type: "string" },
    p: { type: "string", enum: ["n", "v", "adj", "adv", "prep", "conj", "pron", "num", "int", "art"] },
  } } } },
};

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

Deno.serve(async req => {
  const token = Deno.env.get("BATCH_RUN_TOKEN");
  if (!token || req.headers.get("x-run-token") !== token) return json(401, { error: "unauthorized" });
  if (req.method !== "POST") return json(405, { error: "method" });
  const key = Deno.env.get("BATCH_ANTHROPIC_KEY");
  if (!key) return json(503, { error: "BATCH_ANTHROPIC_KEY 未设置" });
  const ai = new Anthropic({ apiKey: key });
  const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const body = await req.json().catch(() => ({}));

  try {
    if (body.action === "submit") {
      if (!MODELS.includes(body.model)) return json(400, { error: "model" });
      const dict = await (dictP ||= loadDict().catch(e => { dictP = null; throw e; })); // 取词库失败不缓存失败结果
      const words = (Array.isArray(body.words) ? body.words : []).filter(w => typeof w === "string" && dict.byWord.has(w));
      if (!words.length || words.length > 20000) return json(400, { error: "words" });
      const per = Math.min(Math.max(body.per | 0 || 10, 1), 25);
      const sys = [{ type: "text", text: system(dict.common), cache_control: { type: "ephemeral" } }];
      const requests = [];
      for (let i = 0; i < words.length; i += per) {
        const items = words.slice(i, i + per).map(w => ({ w, mean: dict.byWord.get(w).mean }));
        requests.push({
          custom_id: `r${String(i / per).padStart(5, "0")}`,
          params: {
            model: body.model, max_tokens: 16000, system: sys,
            messages: [{ role: "user", content: userMsg(items) }],
            output_config: { effort: body.effort || "low", format: { type: "json_schema", schema } },
          },
        });
      }
      const b = await ai.messages.batches.create({ requests });
      const { error } = await db.from("sent_batch_jobs").insert({ id: b.id, model: body.model, tag: String(body.tag || "").slice(0, 40), n_requests: requests.length });
      if (error) return json(500, { id: b.id, error: "记录任务失败：" + error.message });
      return json(200, { id: b.id, n_requests: requests.length });
    }

    if (body.action === "translate") {
      if (!MODELS.includes(body.model)) return json(400, { error: "model" });
      const list = (Array.isArray(body.items) ? body.items : []).filter(x => x && typeof x.id === "string" && typeof x.word === "string" && typeof x.en === "string" && x.en.length <= 300);
      if (!list.length || list.length > 5000) return json(400, { error: "items" });
      const per = Math.min(Math.max(body.per | 0 || 30, 1), 60);
      const requests = [];
      for (let i = 0; i < list.length; i += per) {
        const chunk = list.slice(i, i + per);
        requests.push({
          custom_id: `t${String(i / per).padStart(5, "0")}`,
          params: {
            model: body.model, max_tokens: 16000, system: TR_SYS,
            messages: [{ role: "user", content: chunk.map(x => `${x.id}\ttarget word: ${x.word}\t${x.en}`).join("\n") }],
            output_config: { effort: body.effort || "low", format: { type: "json_schema", schema: trSchema } },
          },
        });
      }
      const b = await ai.messages.batches.create({ requests });
      const { error } = await db.from("sent_batch_jobs").insert({ id: b.id, model: body.model, tag: String(body.tag || "").slice(0, 40), n_requests: requests.length });
      if (error) return json(500, { id: b.id, error: "记录任务失败：" + error.message });
      return json(200, { id: b.id, n_requests: requests.length });
    }

    if (body.action === "cancel") {
      const b = await ai.messages.batches.cancel(String(body.id || ""));
      await db.from("sent_batch_jobs").update({ status: "canceled" }).eq("id", b.id);
      return json(200, { status: b.processing_status, counts: b.request_counts });
    }

    if (body.action === "collect") {
      const { data: job } = await db.from("sent_batch_jobs").select("*").eq("id", body.id).maybeSingle();
      if (!job) return json(404, { error: "job" });
      const b = await ai.messages.batches.retrieve(job.id);
      if (b.processing_status !== "ended") return json(200, { status: b.processing_status, counts: b.request_counts });
      const rows = [], usage = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
      for await (const r of await ai.messages.batches.results(job.id)) {
        const row = { batch_id: job.id, custom_id: r.custom_id, model: job.model, result_type: r.result.type, stop_reason: null, body: null, usage: null, err: null };
        if (r.result.type === "succeeded") {
          const m = r.result.message;
          row.stop_reason = m.stop_reason;
          row.body = m.content.filter(x => x.type === "text").map(x => x.text).join("");
          row.usage = m.usage;
          usage.input += m.usage.input_tokens || 0; usage.output += m.usage.output_tokens || 0;
          usage.cache_read += m.usage.cache_read_input_tokens || 0; usage.cache_write += m.usage.cache_creation_input_tokens || 0;
        } else if (r.result.type === "errored") row.err = JSON.stringify(r.result.error).slice(0, 2000);
        rows.push(row);
      }
      for (let i = 0; i < rows.length; i += 200) {
        const { error } = await db.from("sent_batch_out").upsert(rows.slice(i, i + 200), { onConflict: "batch_id,custom_id" });
        if (error) return json(500, { error: "写结果失败：" + error.message });
      }
      await db.from("sent_batch_jobs").update({ status: "ended", ended_at: new Date().toISOString() }).eq("id", job.id);
      return json(200, { status: "ended", counts: b.request_counts, usage });
    }
    return json(400, { error: "action" });
  } catch (e) {
    return json(502, { error: String(e?.message || e).slice(0, 500) });
  }
});

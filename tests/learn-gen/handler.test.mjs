// learn-gen（知万物 AI 生成）的 Node 单元测试：假数据库 + 假 AI + 自调用链。
// 用法：node tests/learn-gen/handler.test.mjs
import { createHarness, createFakeDb } from "./fake-db.mjs";
import { splitSources, parseJSON, normalizeQuestion, choiceIndex, stripTitle, makeCheckBase } from "../../supabase/functions/learn-gen/handler.js";
import { checkBaseUrl, isPublicIp, resolveAll } from "../../supabase/functions/ai-proxy/handler.js";
import { readFileSync } from "node:fs";

let pass = 0, fail = 0;
const ok = (c, name, info = "") => { if (c) { pass++; console.log("PASS ", name, info); } else { fail++; console.log("FAIL ", name, info); } };
const U = "u-a", P = "lp-test";
const QT = [{ id: "choice", name: "选择题", ui: "choice" }, { id: "tf", name: "判断题", ui: "tf" }, { id: "fill", name: "填空题", ui: "fill" }];
function seed(db, { chars = 15000, sources = 1 } = {}) {
  db.put(U, { id: P, kind: "lp", data: { name: "测试项目", exam: "测试考试", qtypes: QT, order: 0 } });
  db.st.keys[U] = { openai: { key: "sk-test-1234" } };
  db.st.prefs[U] = { provider: "openai", models: { openai: "gpt-test" } };
  for (let i = 0; i < sources; i++) db.st.sources.push({ id: "s" + i, user_id: U, project_id: P, name: `资料${i + 1}.txt`, text: Array.from({ length: Math.ceil(chars / 100) }, (_, k) => `第${k + 1}段落。` + "内容".repeat(45)).join("\n\n"), chars });
}
const itemsOf = (db, kind) => db.itemsOf(U).filter(r => r.kind === kind && !r.deleted);

// ---- 纯函数 ----
{
  const segs = splitSources([{ name: "a", text: "甲".repeat(7000) + "\n\n" + "乙".repeat(100) }, { name: "b", text: "" }, { name: "c", text: "丙\n\n\n\n丁" }], 6000);
  ok(segs.length === 3 && segs[0].text.length === 6000 && segs[1].text.startsWith("甲") && segs[1].text.includes("乙") && segs[2].text === "丙\n\n丁", "splitSources：超长段按上限切、空资料跳过、多余空行压缩", JSON.stringify(segs.map(s => [s.idx, s.name, s.text.length])));
  ok(parseJSON("```json\n{\"a\":1}\n```").a === 1 && parseJSON("前言 {\"a\":[1,2]} 后记").a.length === 2 && parseJSON("不是 json") === null, "parseJSON：去代码块、取首尾括号、失败返回 null");
  ok(choiceIndex("B", 4) === 1 && choiceIndex("b.", 4) === 1 && choiceIndex(3, 4) === 2 && choiceIndex("E", 4) === -1 && choiceIndex("0", 4) === -1, "choiceIndex");
  const q1 = normalizeQuestion({ type: "choice", q: "题", options: ["a", "b"], answer: "B", note: "n" }, QT, "x1");
  const q2 = normalizeQuestion({ type: "tf", q: "题", answer: "错" }, QT, "x2");
  const q3 = normalizeQuestion({ type: "fill", q: "题", answer: ["甲", " 乙 "] }, QT, "x3");
  const q4 = normalizeQuestion({ type: "essay", q: "题", answer: "x" }, QT, "x4");
  const q5 = normalizeQuestion({ type: "choice", q: "题", options: ["a"], answer: "A" }, QT, "x5");
  const q6 = normalizeQuestion({ type: "判断题", q: "题", answer: true }, QT, "x6");
  ok(q1?.answer === 1 && q1.options.length === 2 && q1.note === "n" && q2?.answer === 1 && Array.isArray(q3?.answer) && q3.answer[1] === "乙" && q4 === null && q5 === null && q6?.answer === 0 && q6.type === "tf", "normalizeQuestion：各题型、无效题型/选项不足返回 null、按名称匹配题型");
}

// ---- 完整流程 ----
{
  const h = await createHarness();
  seed(h.db, { chars: 15000 });
  let r = await h.call("start", { projectId: P, opts: { lang: "zh", qtypes: ["choice", "tf", "fill"], provider: "openai", model: "gpt-test" } });
  ok(r.status === 202 && r.json.job?.phase === "outline" && r.json.job.opts.segments === 3, "start：建任务、3 段", JSON.stringify(r.json));
  const jobId = r.json.job.id;
  await h.settle();
  let j = h.db.st.jobs.get(jobId);
  ok(j.phase === "chapters_review" && j.status === "waiting" && j.lease_until === null, "outline → chapters 自动跑完，等用户确认章节", `${j.phase}/${j.status}`);
  ok(h.ai.log.filter(x => x.kind === "outline").length === 3 && h.ai.log.filter(x => x.kind === "chapters").length === 1, "AI 调用：3 次提纲 + 1 次章节", h.ai.log.map(x => x.kind).join(","));
  const cs = itemsOf(h.db, "lc");
  ok(cs.length === 2 && cs[0].data.title === "第一章 基础" && cs[0].data.projectId === P && cs[0].data.order === 0 && j.plan.chapters[cs[0].id].segs.length === 1, "章节写进 items（lc）", JSON.stringify(cs.map(c => c.data.title)));
  ok(j.requests === 4 && j.tokens === 600 && h.db.st.usage[U].requests === 4 && h.db.st.usage[U].tokens === 600, "用量记进任务和 ai_usage", `${j.requests}/${j.tokens}`);
  // 确认前用户改了章节：改名 + 加一章
  h.db.put(U, { ...cs[0], data: { ...cs[0].data, title: "用户改名的第一章" } });
  h.db.put(U, { id: `lc_${P}_user1`, kind: "lc", data: { projectId: P, key: "user1", order: 5, title: "用户自己加的章", intro: "", practice: [] } });
  r = await h.call("run", { jobId });
  ok(r.status === 200 && r.json.job.status === "waiting", "waiting 状态下 run 不动", JSON.stringify(r.json.job.status));
  r = await h.call("confirm", { jobId });
  ok(r.status === 200 && r.json.job.phase === "points", "confirm → points");
  await h.settle();
  j = h.db.st.jobs.get(jobId);
  ok(j.phase === "points_review" && j.status === "waiting", "points 阶段自动跑完", `${j.phase}/${j.status}`);
  const ks = itemsOf(h.db, "lk");
  ok(ks.length === 6 && ks.every(k => k.data.gen?.pending && k.data.body === ""), "每章 2 个知识点（含用户加的章），只有标题、待生成", String(ks.length));
  ok(h.ai.log.filter(x => x.kind === "locate").length === 1 && h.ai.log.some(x => x.kind === "points" && /用户改名的第一章/.test(x.body.messages[1].content)), "用户加的章先定位段落；改名后的标题进入提示词");
  // 用户删掉一个知识点再确认
  const del = ks[1]; h.db.put(U, { ...del, deleted: true });
  r = await h.call("confirm", { jobId });
  ok(r.json.job.phase === "content", "confirm → content");
  await h.settle();
  j = h.db.st.jobs.get(jobId);
  const ks2 = itemsOf(h.db, "lk"), cs2 = itemsOf(h.db, "lc");
  ok(j.phase === "done" && j.status === "done", "content 阶段跑完 → done", `${j.phase}/${j.status}/${j.error}`);
  ok(ks2.length === 5 && ks2.every(k => !k.data.gen.pending && k.data.body.length > 20 && k.data.quiz.length === 2) && ks2[0].data.quiz[0].id === ks2[0].data.key + "q1", "5 个知识点都有讲解和 2 道题，题目 id 带知识点键", JSON.stringify(ks2[0].data.quiz[0]));
  ok(cs2.every(c => c.data.practice.length >= 4 && c.data.gen.pracDone) && cs2[0].data.practice.every(q => q.id.startsWith(cs2[0].data.key + "p")), "每章都有课后练习，id 带章节键", JSON.stringify(cs2.map(c => c.data.practice.length)));
  ok(j.progress.done === j.progress.total && j.progress.total === 8, "content 进度 8/8（5 点 + 3 章）", JSON.stringify(j.progress));
  ok(h.kicks.length >= 3 && h.kicks.every(k => k.action === "run" && k.jobId === jobId), "分步靠自调用推进", String(h.kicks.length));
  // 重新生成一个知识点
  const before = h.ai.log.length;
  r = await h.call("regen", { projectId: P, pointId: ks2[0].id });
  ok(r.status === 200 && r.json.job.phase === "content" && r.json.job.status === "running", "regen：done 的任务回到 content", JSON.stringify(r.json));
  await h.settle();
  j = h.db.st.jobs.get(jobId);
  ok(j.status === "done" && h.ai.log.length - before === 1 && h.ai.log.at(-1).kind === "content" && !itemsOf(h.db, "lk")[0].data.gen.pending, "只重新生成了那一个知识点，然后回到 done");
  r = await h.call("regen", { projectId: P, chapterId: cs2[0].id });
  await h.settle();
  ok(h.ai.log.at(-1).kind === "practice" && h.db.st.jobs.get(jobId).status === "done", "重新生成一章课后练习");
  // 再次 start：已有章节 → 直接等确认
  r = await h.call("start", { projectId: P, opts: { provider: "openai", model: "gpt-test" } });
  ok(r.status === 202, "done 之后可以再开新任务");
  await h.settle();
  const j2 = h.db.st.jobs.get(r.json.job.id);
  ok(j2.phase === "chapters_review" && itemsOf(h.db, "lc").length === 3, "已有章节的项目：提纲后直接等确认，不重复建章", j2.phase);
}

// ---- 权限 / 错误 ----
{
  const h = await createHarness({ noKick: true });
  seed(h.db);
  let r = await h.call("start", { projectId: P, opts: {} }, { user: null });
  ok(r.status === 401, "没登录 401");
  r = await h.call("start", { projectId: P, opts: {} }, { user: "u-b" });
  ok(r.status === 404, "别人的项目：404", JSON.stringify(r.json));
  h.db.st.keys[U] = {};
  r = await h.call("start", { projectId: P, opts: {} });
  ok(r.status === 400 && r.json.error.code === "no_key", "没密钥：no_key");
  h.db.st.keys[U] = { openai: { key: "sk-x" } };
  r = await h.call("start", { projectId: "nope", opts: {} });
  ok(r.status === 404, "项目不存在 404");
  h.db.st.sources = [];
  r = await h.call("start", { projectId: P, opts: {} });
  ok(r.status === 400 && r.json.error.code === "no_sources", "没资料：no_sources");
  seed(h.db);
  r = await h.call("start", { projectId: P, opts: {} });
  const jobId = r.json.job.id;
  ok(r.status === 202 && h.kicks.length === 1, "start 后发出一次自调用");
  r = await h.call("start", { projectId: P, opts: {} });
  ok(r.status === 409 && r.json.error.code === "job_exists", "同一项目第二个任务：409");
  r = await h.call("run", { jobId }, { user: "u-b" });
  ok(r.status === 404, "别人不能 run 我的任务");
  r = await h.call("confirm", { jobId });
  ok(r.status === 409, "outline 阶段不能 confirm");
  r = await h.call("start", { projectId: P, opts: {} }, { internal: true });
  ok(r.status === 403, "自调用身份不能 start");
  // 错误的 internal 头 = 没登录
  const req = new Request(h.SELF, { method: "POST", headers: { "content-type": "application/json", "x-learn-internal": "wrong" }, body: JSON.stringify({ action: "run", jobId }) });
  ok((await h.handle(req, {})).status === 401, "错误的内部密钥：401");
  r = await h.call("nope", {});
  ok(r.status === 400, "未知 action 400");
  // 来源限制
  const h2 = await createHarness({ allowedOrigins: ["https://ok.test"] });
  ok((await h2.call("run", { jobId: "x" }, { origin: "https://evil.test" })).status === 403, "不在白名单的来源 403");
  ok((await h2.call("run", { jobId: "x" }, { origin: "https://ok.test" })).status === 404, "白名单来源放行（任务不存在 404）");
}

// ---- 租约：同一任务不会被两个执行者同时跑 ----
{
  const h = await createHarness({ noKick: true });
  seed(h.db, { chars: 15000 });
  const r = await h.call("start", { projectId: P, opts: {} });
  const jobId = r.json.job.id;
  const a = await h.call("run", { jobId });
  const b = await h.call("run", { jobId });
  ok(a.status === 202 && a.json.started && b.status === 200 && b.json.busy, "第二个 run 拿不到租约（busy）", `${a.status}/${b.status}`);
  await h.settle();
  const j = h.db.st.jobs.get(jobId);
  ok(j.lease_until === null && j.phase === "chapters_review", "一轮跑完释放租约（无自调用时在 60 秒预算内连续跑完）", `${j.phase} ${j.lease_until}`);
  // 租约过期模拟：执行者死掉
  const h3 = await createHarness({ noKick: true });
  seed(h3.db);
  const r3 = await h3.call("start", { projectId: P, opts: {} });
  const job3 = h3.db.st.jobs.get(r3.json.job.id);
  job3.lease_until = new Date(Date.now() + 100000).toISOString(); // 别人占着
  ok((await h3.call("run", { jobId: job3.id })).json.busy === true, "租约未过期：拿不到");
  job3.lease_until = new Date(Date.now() - 1000).toISOString(); // 过期
  const r4 = await h3.call("run", { jobId: job3.id });
  ok(r4.json.started === true, "租约过期：接着跑");
  await h3.settle();
}

// ---- AI 出错：重试、记错、retry 继续；每日上限 → paused ----
{
  let bad = 0;
  const h = await createHarness({ noKick: true, respond: (kind, user, body, n) => { if (kind === "outline" && bad-- > 0) return { status: 200, body: { choices: [{ message: { content: "不是 JSON" } }], usage: { total_tokens: 5 } } }; } });
  seed(h.db, { chars: 100 });
  bad = 2; // 第一次坏、重试也坏 → 一步失败；第二次同样 → 两步失败……MAX_FAILS=3
  const r = await h.call("start", { projectId: P, opts: {} });
  const jobId = r.json.job.id;
  bad = 6;
  await h.call("run", { jobId }); await h.settle();
  let j = h.db.st.jobs.get(jobId);
  ok(j.status === "error" && /JSON/.test(j.error) && j.progress.fails === 3 && j.lease_until === null, "连续 3 步失败 → error，释放租约", `${j.status} ${j.error} ${JSON.stringify(j.progress)}`);
  bad = 0;
  const r2 = await h.call("run", { jobId });
  ok(r2.status === 202 && r2.json.job.status === "running", "error 之后 run = 重试");
  await h.settle();
  j = h.db.st.jobs.get(jobId);
  ok(j.status === "waiting" && j.phase === "chapters_review" && !j.error, "重试后继续到等确认，错误清空", `${j.status}/${j.phase}/${j.error}`);
  // 上游 401 → fatal，立即 error
  const h2 = await createHarness({ noKick: true, respond: kind => (kind === "outline" ? { status: 401, body: { error: { message: "bad key sk-test-1234" } } } : null) });
  seed(h2.db);
  const rr = await h2.call("start", { projectId: P, opts: {} });
  await h2.call("run", { jobId: rr.json.job.id }); await h2.settle();
  const j2 = h2.db.st.jobs.get(rr.json.job.id);
  ok(j2.status === "error" && /401/.test(j2.error) && !/sk-test/.test(j2.error) && j2.progress.fails === 1, "密钥无效（401）：一次就记 error，错误信息里没有密钥", j2.error);
  // 每日上限
  const h3 = await createHarness({ noKick: true });
  seed(h3.db, { chars: 15000 }); h3.db.st.limit = { requests: 2, tokens: 0 };
  const r3 = await h3.call("start", { projectId: P, opts: {} });
  await h3.call("run", { jobId: r3.json.job.id }); await h3.settle();
  let j3 = h3.db.st.jobs.get(r3.json.job.id);
  ok(j3.status === "paused" && /每日请求上限/.test(j3.error) && j3.progress.done === 2, "达到每日上限 → paused（已完成 2 段）", `${j3.status} ${j3.error} ${JSON.stringify(j3.progress)}`);
  h3.db.st.limit = { requests: 200, tokens: 0 }; h3.db.st.usage[U].requests = 0; // 第二天
  await h3.call("run", { jobId: r3.json.job.id }); await h3.settle();
  j3 = h3.db.st.jobs.get(r3.json.job.id);
  ok(j3.phase === "chapters_review" && j3.status === "waiting", "次日 run 从第 3 段接着跑完", `${j3.phase}/${j3.status}`);
  // 取消
  const r5 = await h3.call("cancel", { jobId: r3.json.job.id });
  ok(r5.json.job.status === "cancelled" && (await h3.call("run", { jobId: r3.json.job.id })).json.job.status === "cancelled", "cancel 后 run 不再动");
  ok((await h3.call("confirm", { jobId: r3.json.job.id })).status === 409, "cancel 后不能 confirm");
}

// ---- 数据库故障：释放租约、不改状态 ----
{
  const h = await createHarness({ noKick: true });
  seed(h.db);
  const r = await h.call("start", { projectId: P, opts: {} });
  h.db.st.fail = "lg_segment_outline";
  await h.call("run", { jobId: r.json.job.id }); await h.settle();
  const j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "running" && j.lease_until === null && /simulated/.test(j.error), "写库失败：状态不变、租约释放、错误记下", `${j.status} ${j.error}`);
  h.db.st.fail = "lg_job_get";
  const r2 = await h.call("run", { jobId: r.json.job.id });
  ok(r2.status === 500, "读任务失败：500");
  h.db.st.fail = null;
  // 迁移没执行（函数不存在）
  const h2 = await createHarness({ noKick: true });
  const orig = h2.db.rpc;
  const hh = (await import("../../supabase/functions/learn-gen/handler.js")).createHandler({ getUser: async () => ({ id: U }), rpc: async () => ({ data: null, error: { code: "42883", message: "function public.lg_items_get does not exist" } }), fetch: async () => new Response("{}"), internalKey: "k", selfUrl: "https://x/", allowedOrigins: [] });
  const res = await hh(new Request("https://x/", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer t" }, body: JSON.stringify({ action: "start", projectId: P, opts: {} }) }), {});
  ok(res.status === 503 && (await res.json()).error.code === "unavailable", "003 没执行：503 unavailable");
  void orig;
}

// ---- Claude 服务商：messages 接口 ----
{
  const h = await createHarness({ noKick: true });
  seed(h.db, { chars: 100 }); h.db.st.keys[U] = { claude: { key: "sk-ant-1" } };
  const r = await h.call("start", { projectId: P, opts: { provider: "claude", model: "claude-test" } });
  await h.call("run", { jobId: r.json.job.id }); await h.settle();
  const j = h.db.st.jobs.get(r.json.job.id);
  ok(j.phase === "chapters_review" && h.ai.log.every(x => x.url.includes("anthropic") && x.body.max_tokens && x.body.system), "Claude：走 messages 接口，system / max_tokens", h.ai.log.map(x => x.url).join());
}

// ---- #54：请求组装和响应读取用 shared/ai-call.js ----
{
  const run = async (provider, model, respond) => {
    const h = await createHarness({ noKick: true, respond }); seed(h.db, { chars: 100 }); h.db.st.keys[U] = { [provider]: { key: "sk-x-12345678" } };
    const r = await h.call("start", { projectId: P, opts: { provider, model } });
    await h.call("run", { jobId: r.json.job.id }); await h.settle();
    return { h, j: h.db.st.jobs.get(r.json.job.id) };
  };
  { const { h, j } = await run("claude", "claude-sonnet-5-5");
    const b = h.ai.log[0].body;
    ok(j.phase === "chapters_review" && b.output_config?.effort === "low" && b.max_tokens >= 4000, "#54 Claude 下拉型号：effort low，额度放大（至少 4000）", JSON.stringify({ eff: b.output_config, max: b.max_tokens })); }
  { const { h } = await run("claude", "claude-custom-old");
    ok(!h.ai.log[0].body.output_config && h.ai.log[0].body.max_tokens >= 4000, "#54 Claude 自定义型号：不带 effort，只放大额度"); }
  { let n = 0; const { h, j } = await run("claude", "claude-haiku-5-5", (kind, u, body) => (kind === "outline" && ++n === 1 ? { status: 200, body: { content: [{ type: "thinking", thinking: "…" }], stop_reason: "max_tokens", usage: { input_tokens: 10, output_tokens: 4000 } } } : null));
    const outl = h.ai.log.filter(x => x.kind === "outline");
    ok(j.phase === "chapters_review" && outl.length >= 2 && outl[1].body.max_tokens === outl[0].body.max_tokens * 2, "#54 只有思考、被截断：额度加倍重试一次后正常", JSON.stringify(outl.map(x => x.body.max_tokens))); }
  { const { h, j } = await run("claude", "claude-opus-5-5", () => ({ status: 200, body: { content: [], stop_reason: "refusal", usage: { input_tokens: 10, output_tokens: 1 } } }));
    ok(j.status === "error" && j.error === "AI 拒绝处理此请求" && h.ai.log.length === 1, "#54 被拒绝：提示「AI 拒绝处理此请求」，不重试", `${j.status} ${j.error} calls=${h.ai.log.length}`); }
  { const { h, j } = await run("claude", "claude-opus-5-5", () => ({ status: 200, body: { content: [{ type: "text", text: "{\"top" }], stop_reason: "max_tokens", usage: { input_tokens: 10, output_tokens: 9 } } }));
    ok(j.status === "error" && j.error === "AI 输出超出长度上限" && h.ai.log.length === 2, "#54 加大额度后仍被截断：提示「AI 输出超出长度上限」，这一步不再重试", `${j.status} ${j.error} calls=${h.ai.log.length}`); }
  { let n = 0; const { h, j } = await run("qwen", "qwen-plus", (kind, u, body) => (kind === "outline" ? (++n === 1 ? { status: 200, body: { choices: [{ message: { content: "{\"to" }, finish_reason: "length" }], usage: { prompt_tokens: 10, completion_tokens: 9 } } } : { status: 400, body: { error: { message: "Range of max_tokens should be [1, 8192]" } } }) : null));
    const outl = h.ai.log.filter(x => x.kind === "outline");
    ok(j.status === "error" && j.error === "AI 输出超出长度上限" && outl.length === 2 && outl[1].body.max_tokens <= 8192, "#103 R88-3 加倍重试被服务商拒绝：仍报「AI 输出超出长度上限」；通义千问加倍后不超过 8192", `${j.status} ${j.error} ${JSON.stringify(outl.map(x => x.body.max_tokens))}`); }
  { let n = 0; const { h, j } = await run("claude", "claude-haiku-5-5", (kind, u, body) => { if (kind !== "outline") return null; n++;
      if (n === 1) return { status: 200, body: { content: [{ type: "thinking", thinking: "…" }], stop_reason: "max_tokens", usage: { input_tokens: 10, output_tokens: 4000 } } };
      if (n === 2) return { status: 200, body: { content: [{ type: "text", text: "不是 JSON" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } } };
      return { status: 200, body: { content: [{ type: "text", text: "{\"to" }], stop_reason: "max_tokens", usage: { input_tokens: 10, output_tokens: 9 } } }; });
    const outl = h.ai.log.filter(x => x.kind === "outline");
    ok(j.status === "error" && j.error === "AI 输出超出长度上限" && outl.length === 3 && outl[2].body.max_tokens === outl[1].body.max_tokens, "#103 R88-4 JSON 无效后的第三次请求沿用加倍的额度，被截断时报「AI 输出超出长度上限」", `${j.status} ${j.error} ${JSON.stringify(outl.map(x => x.body.max_tokens))}`); }
  { const { h } = await run("deepseek", "deepseek-chat");
    const b = h.ai.log[0].body;
    ok(b.model === "deepseek-flash" && b.thinking?.type === "disabled" && b.response_format?.type === "json_object", "#54 DeepSeek 旧名 deepseek-chat：换成 deepseek-flash 并关闭思考", JSON.stringify({ m: b.model, t: b.thinking, max: b.max_tokens })); }
  { const { h } = await run("openai", "gpt-6-luna");
    const b = h.ai.log[0].body;
    ok(b.max_completion_tokens >= 4 * 1500 && b.response_format?.type === "json_object", "#54 OpenAI：max_completion_tokens 放大 4 倍", String(b.max_completion_tokens)); }
}

// ---- 重新开始生成（replace）：新章节生成前旧内容不动，生成后一次写入替换 ----
{
  let failChapters = true;
  const h = await createHarness({ respond: kind => (kind === "chapters" && failChapters ? { status: 500, body: { error: { message: "x" } } } : null) });
  seed(h.db, { chars: 3000 });
  const old = [{ id: `lc_${P}_old1`, kind: "lc", data: { projectId: P, key: "old1", order: 0, title: "旧章", intro: "", practice: [{ id: "op1" }] } },
    { id: `lk_${P}_old1k1`, kind: "lk", data: { projectId: P, chapterId: `lc_${P}_old1`, key: "old1k1", order: 0, title: "旧知识点", body: "旧讲解", quiz: [] } }];
  for (const x of old) h.db.put(U, x);
  let r = await h.call("start", { projectId: P, opts: { qtypes: ["choice", "tf"], replace: true } });
  ok(r.status === 202 && h.db.st.jobs.get(r.json.job.id).opts.replace === true && h.db.st.jobs.get(r.json.job.id).opts.qtypes.join() === "choice,tf", "replace：任务记下 replace 和所选题型");
  await h.settle();
  let j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "error" && itemsOf(h.db, "lc").map(x => x.id).join() === old[0].id && itemsOf(h.db, "lk").length === 1, "replace：章节生成失败 → 旧内容原样保留", `${j.phase}/${j.status}`);
  failChapters = false;
  r = await h.call("run", { jobId: j.id }); await h.settle();
  j = h.db.st.jobs.get(j.id);
  const cs = itemsOf(h.db, "lc"), ks = itemsOf(h.db, "lk");
  ok(j.phase === "chapters_review" && cs.length === 2 && !cs.some(c => c.id === old[0].id) && ks.length === 0 && j.plan.replaced === true, "replace：新章节写入时旧章节、旧知识点一起删除", cs.map(c => c.data.title).join());
  r = await h.call("confirm", { jobId: j.id }); await h.settle(); r = await h.call("confirm", { jobId: j.id }); await h.settle();
  j = h.db.st.jobs.get(j.id);
  ok(j.phase === "done" && itemsOf(h.db, "lc").length === 2 && itemsOf(h.db, "lk").length === 4, "replace：之后按正常流程跑完，不再删除", `${j.phase} ${itemsOf(h.db, "lk").length}`);
}
// ---- replace：新章节已写入、任务状态更新失败后重跑，不会把新章节也删掉 ----
{
  let hh = null, once = true;
  const h = await createHarness({ respond: kind => { if (kind === "chapters" && once) { once = false; hh.db.st.fail = "lg_job_update"; } return null; } });
  hh = h; seed(h.db, { chars: 3000 });
  h.db.put(U, { id: `lc_${P}_old1`, kind: "lc", data: { projectId: P, key: "old1", order: 0, title: "旧章", intro: "", practice: [] } });
  const r = await h.call("start", { projectId: P, opts: { replace: true } });
  await h.settle();
  const firstNew = itemsOf(h.db, "lc").map(c => c.id).sort().join();
  ok(itemsOf(h.db, "lc").length === 2 && !itemsOf(h.db, "lc").some(c => c.id === `lc_${P}_old1`), "replace：新章节已写入（之后任务状态更新失败）", firstNew);
  h.db.st.fail = null;
  const j0 = h.db.st.jobs.get(r.json.job.id); j0.lease_until = null; j0.phase = "chapters"; j0.status = "running";
  await h.call("run", { jobId: j0.id }); await h.settle();
  const j = h.db.st.jobs.get(j0.id);
  ok(j.phase === "chapters_review" && itemsOf(h.db, "lc").map(c => c.id).sort().join() === firstNew && h.ai.log.filter(x => x.kind === "chapters").length === 1, "replace：重跑时识别出本任务已写的章节，不再替换、不再调用 AI", `${j.phase} ${h.ai.log.filter(x => x.kind === "chapters").length}`);
}
// ---- 上游 3xx 跳转：不跟随，任务直接出错 ----
{
  const h = await createHarness({ respond: () => ({ status: 302, body: {} }) });
  seed(h.db, { chars: 3000 });
  const r = await h.call("start", { projectId: P, opts: {} }); await h.settle();
  const j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "error" && /跳转/.test(j.error) && h.ai.log.every(x => x.opts?.redirect === "manual" || x.redirect === "manual"), "上游跳转：请求带 redirect: manual，遇 3xx 直接出错", `${j.status} ${j.error}`);
}
// ---- 自定义接口地址：请求前检查（deps.checkBase）；没有检查时拒绝 ----
{
  const mk = async checkBase => { const h = await createHarness(checkBase === undefined ? {} : { checkBase }); seed(h.db, { chars: 3000 }); h.db.st.keys[U] = { custom: { key: "sk-c-1234", base: "https://llm.example.com/v1" } }; h.db.st.prefs[U] = { provider: "custom", models: { custom: "m1" } }; return h; };
  let h = await mk(undefined);
  let r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  let j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "error" && /暂不支持自定义接口/.test(j.error) && h.ai.log.length === 0, "自定义接口：没有接入地址检查时拒绝，不发请求", j.error);
  const seen = [];
  h = await mk(async base => { seen.push(base); return "接口地址须为公网地址"; });
  r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "error" && j.error === "接口地址须为公网地址" && h.ai.log.length === 0 && seen[0] === "https://llm.example.com/v1", "自定义接口：检查不通过 → 出错，不发请求", j.error);
  h = await mk(async () => "");
  r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  j = h.db.st.jobs.get(r.json.job.id);
  ok(j.phase === "chapters_review" && h.ai.log.every(x => x.url.startsWith("https://llm.example.com/v1/")), "自定义接口：检查通过 → 正常生成", `${j.phase}`);
}
// ---- 章节 gen.born：写入时记下，之后写练习题不改写（App 用它判断替换时间） ----
{
  const h = await createHarness(); seed(h.db, { chars: 3000 });
  const r = await h.call("start", { projectId: P, opts: {} }); await h.settle();
  const born0 = Object.fromEntries(itemsOf(h.db, "lc").map(c => [c.id, c.data.gen.born]));
  await new Promise(res => setTimeout(res, 20));
  await h.call("confirm", { jobId: r.json.job.id }); await h.settle(); await h.call("confirm", { jobId: r.json.job.id }); await h.settle();
  const cs = itemsOf(h.db, "lc");
  ok(cs.length && cs.every(c => c.data.gen.born && c.data.gen.born === born0[c.id] && c.data.gen.at > c.data.gen.born && c.data.practice.length), "章节 gen.born 在写入练习题后不变（gen.at 会更新）", JSON.stringify(cs.map(c => c.data.gen)));
}
// ---- 迁移 004 的 reason：每小时上限 / busy ----
{
  const h = await createHarness(); seed(h.db, { chars: 3000 });
  h.db.st.limitReason = "hourly";
  let r = await h.call("start", { projectId: P, opts: {} }); await h.settle();
  let j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "paused" && /每小时请求上限（400 次）/.test(j.error) && /下一个小时/.test(j.error) && j.progress.limit === "hourly", "reason=hourly：暂停，提示每小时上限，记 limit=hourly", j.error);
  h.db.st.limitReason = "busy";
  r = await h.call("run", { jobId: j.id }); await h.settle();
  j = h.db.st.jobs.get(j.id);
  ok(j.status === "error" && /同时进行的 AI 请求过多/.test(j.error), "reason=busy：按普通失败重试，不当作每日或每小时上限", `${j.status} ${j.error}`);
  h.db.st.limitReason = "daily";
  r = await h.call("run", { jobId: j.id }); await h.settle();
  j = h.db.st.jobs.get(j.id);
  ok(j.status === "paused" && /每日请求上限（2000 次）/.test(j.error) && j.progress.limit === "daily", "reason=daily：每日上限", j.error);
  h.db.st.limitReason = null;
}
// 讲解开头与标题重复的一行去掉
ok(stripTitle("## 借方和贷方\n\n正文开始", "借方和贷方") === "正文开始" && stripTitle("**借方和贷方：**\n正文", "借方和贷方") === "正文", "stripTitle：去掉开头的同名标题行");
ok(stripTitle("借方是左边。\n贷方是右边。", "借方和贷方") === "借方是左边。\n贷方是右边。" && stripTitle("", "x") === "", "stripTitle：不同内容不动");
// ---- 自定义接口地址检查（Issue #47）：makeCheckBase + ai-proxy 的 checkBaseUrl / isPublicIp + 域名解析 ----
const DNS = { "llm.example.com": ["93.184.216.34"], "v6.example.com": ["2606:4700::6810:84e5"], "intra.example.com": ["10.0.0.5"], "meta.example.com": ["169.254.169.254"],
  "mixed.example.com": ["93.184.216.34", "192.168.1.10"], "loop6.example.com": ["::1"], "mapped.example.com": ["::ffff:127.0.0.1"] };
const realCheck = makeCheckBase({ checkBaseUrl, isPublicIp, resolve: async h => DNS[h] || [] });
{
  const cases = [
    ["https://llm.example.com/v1", ""], ["https://v6.example.com/v1", ""],
    ["https://intra.example.com/v1", "接口地址须为公网地址"], ["https://meta.example.com/v1", "接口地址须为公网地址"],
    ["https://mixed.example.com/v1", "接口地址须为公网地址"], ["https://loop6.example.com/v1", "接口地址须为公网地址"], ["https://mapped.example.com/v1", "接口地址须为公网地址"],
    ["https://nowhere.example.com/v1", "无法连接 AI 服务"],
    ["https://localhost/v1", "接口地址须为公网域名"], ["https://10.0.0.5/v1", "接口地址须为公网域名"], ["https://[::1]/v1", "接口地址须为公网域名"],
    ["https://printer.lan/v1", "接口地址须为公网域名"], ["http://llm.example.com/v1", "接口地址须为 HTTPS"], ["https://llm.example.com:8443/v1", "接口地址须使用默认端口"],
  ];
  const got = []; for (const [u] of cases) got.push(await realCheck(u));
  const bad = cases.filter(([u, want], i) => got[i] !== want).map(([u, want], i) => `${u} → ${JSON.stringify(got[cases.findIndex(c => c[0] === u)])}（应为 ${JSON.stringify(want)}）`);
  ok(!bad.length, "地址检查：公网通过；内网、本机、元数据、混有内网、IPv4 映射、解析不到、非公网域名、HTTP、非默认端口都拒绝", bad.join("；"));
  const thrown = makeCheckBase({ checkBaseUrl, isPublicIp, resolve: async () => { throw new Error("dns down"); } });
  ok(await thrown("https://llm.example.com/v1") === "无法连接 AI 服务", "地址检查：解析出错按解析不到处理（拒绝）");
  // #53：和生成的入口一样用 resolveAll；一种查询超时、另一种返回公网地址时拒绝；只有 A 记录时通过
  class NotFound extends Error {} const nf = e => e instanceof NotFound;
  const via = m => makeCheckBase({ checkBaseUrl, isPublicIp, resolve: h => resolveAll(h, async (x, t) => { if (m[t] instanceof Error) throw m[t]; return m[t]; }, nf) });
  ok(await via({ A: ["93.184.216.34"], AAAA: new Error("timed out") })("https://llm.example.com/v1") === "无法连接 AI 服务", "地址检查（#53）：AAAA 查询超时、A 是公网地址：拒绝");
  ok(await via({ A: ["93.184.216.34"], AAAA: new NotFound("none") })("https://llm.example.com/v1") === "", "地址检查（#53）：只有 A 记录的公网域名：通过");
  ok(await via({ A: new NotFound("none"), AAAA: ["fd00::1"] })("https://llm.example.com/v1") === "接口地址须为公网地址", "地址检查（#53）：只有内网 AAAA：拒绝");
}
// 用真实检查跑完整流程：公网地址正常生成；内网地址出错且不发请求；公网地址但上游跳转仍拒绝
{
  const mk = async base => { const h = await createHarness({ checkBase: realCheck, respond: base === "redirect" ? () => ({ status: 302, body: {} }) : undefined }); seed(h.db, { chars: 3000 }); h.db.st.keys[U] = { custom: { key: "sk-c-1234", base: base === "redirect" ? "https://llm.example.com/v1" : base } }; h.db.st.prefs[U] = { provider: "custom", models: { custom: "m1" } }; return h; };
  let h = await mk("https://llm.example.com/v1");
  let r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  let j = h.db.st.jobs.get(r.json.job.id);
  ok(j.phase === "chapters_review" && h.ai.log.length > 0 && h.ai.log.every(x => x.url.startsWith("https://llm.example.com/v1/") && x.redirect === "manual"), "自定义接口（真实检查）：公网地址正常生成，请求不跟随跳转", j.phase);
  h = await mk("https://intra.example.com/v1");
  r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "error" && j.error === "接口地址须为公网地址" && h.ai.log.length === 0, "自定义接口（真实检查）：解析到内网 → 出错，不发请求", j.error);
  h = await mk("https://nowhere.example.com/v1");
  r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "error" && j.error === "无法连接 AI 服务" && h.ai.log.length === 0, "自定义接口（真实检查）：解析不到 → 出错，不发请求", j.error);
  h = await mk("redirect");
  r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  j = h.db.st.jobs.get(r.json.job.id);
  ok(j.status === "error" && /跳转/.test(j.error), "自定义接口（真实检查）：公网地址但上游 3xx → 仍拒绝", j.error);
}
// 每次发请求前都检查：第一次输出不是有效 JSON、重试一次时也重新解析（解析次数 = 实际发出的请求数）
{
  let resolves = 0, bad1 = true;
  const counting = makeCheckBase({ checkBaseUrl, isPublicIp, resolve: async h => { resolves++; return DNS[h] || []; } });
  const h = await createHarness({ checkBase: counting, respond: () => (bad1 ? (bad1 = false, { status: 200, body: { choices: [{ message: { content: "这不是 JSON" } }], usage: { total_tokens: 10 } } }) : null) });
  seed(h.db, { chars: 3000 }); h.db.st.keys[U] = { custom: { key: "sk-c-1234", base: "https://llm.example.com/v1" } }; h.db.st.prefs[U] = { provider: "custom", models: { custom: "m1" } };
  const r = await h.call("start", { projectId: P, opts: { provider: "custom", model: "m1" } }); await h.settle();
  const j = h.db.st.jobs.get(r.json.job.id);
  ok(j.phase === "chapters_review" && !bad1 && h.ai.log.length >= 2 && resolves === h.ai.log.length, "自定义接口：每次请求前都重新检查（含 JSON 无效后的重试），解析次数 = 请求数", `解析 ${resolves} 次 / 请求 ${h.ai.log.length} 次`);
}
// 生成的 index.ts：内联的检查和 ai-proxy 完全相同，并且真正接到了 checkBase 上（用假的 Deno 环境把 index.ts 跑起来，拿到它传给 createHandler 的 checkBase）
{
  const src = readFileSync(new URL("../../supabase/functions/learn-gen/index.ts", import.meta.url), "utf8");
  const proxy = readFileSync(new URL("../../supabase/functions/ai-proxy/handler.js", import.meta.url), "utf8");
  const START = "// ---------- 自定义接口地址的网络安全检查（SSRF） ----------";
  const inl = src.slice(src.indexOf(START), src.indexOf("// ---- 复制结束 ----", src.indexOf(START))).trimEnd();
  const orig = proxy.slice(proxy.indexOf(START), proxy.indexOf("// 登录凭证的快速检查")).replace(/^export /gm, "").trimEnd();
  ok(inl === orig && ["const BAD_HOST", "function checkBaseUrl", "function v4", "function isPublicIp"].every(n => inl.includes(n)), "index.ts 内联的地址检查与 ai-proxy/handler.js 一致（含 BAD_HOST、checkBaseUrl、v4、isPublicIp）");
  const body = src.replace(/^import .*$/m, "").replace("const handle = createHandler(", "globalThis.__net = { checkBaseUrl, isPublicIp }; globalThis.__deps = (");
  const dnsCalls = [];
  const fakeDeno = { env: { get: () => "" }, serve: () => {}, resolveDns: async (h, t) => { dnsCalls.push(t); return t === "A" ? (DNS[h] || []).filter(x => !x.includes(":")) : (DNS[h] || []).filter(x => x.includes(":")); } };
  new Function("Deno", "createClient", body)(fakeDeno, () => ({ auth: {} }));
  const cb = globalThis.__deps?.checkBase;
  const res = cb ? [await cb("https://llm.example.com/v1"), await cb("https://intra.example.com/v1"), await cb("https://v6.example.com/v1"), await cb("https://nowhere.example.com/v1")] : [];
  ok(res.join("|") === "|接口地址须为公网地址||无法连接 AI 服务" && dnsCalls.includes("A") && dnsCalls.includes("AAAA"), "index.ts：checkBase 已接上，查 A 和 AAAA，结果正确", JSON.stringify(res));
  // 同一张地址表：ai-proxy 导出的检查和 index.ts 内联的那份逐项结果相同（含 tests/ai/proxy.test.mjs S11、S12、S28 的地址）
  const URLS = ["http://a.example.com", "https://10.0.0.1", "https://localhost", "https://x.internal", "https://u:p@a.example.com", "https://a.example.com:8443", "https://[::1]", "https://intranet", "https://a.example.com/v1?x=1", "https://openrouter.ai/api/v1", "https://llm.example.com/v1", "https://printer.lan/v1", "not a url"];
  const IPS = ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fc00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "224.0.0.1",
    "0:0:0:0:0:0:0:1", "0:0:0:0:0:ffff:a00:1", "0:0:0:0:0:ffff:7f00:1", "0000:0000:0000:0000:0000:0000:7f00:0001", "2002:a00:1::1", "2002:c0a8:101::", "93.184.216.34", "2606:4700::1111", "2a00:1450:4001:81b::200e"];
  const n = globalThis.__net || {};
  const diff = [...URLS.filter(u => n.checkBaseUrl?.(u) !== checkBaseUrl(u)), ...IPS.filter(ip => n.isPublicIp?.(ip) !== isPublicIp(ip))];
  const pubs = IPS.filter(ip => isPublicIp(ip));
  ok(n.checkBaseUrl && !diff.length && pubs.join() === "93.184.216.34,2606:4700::1111,2a00:1450:4001:81b::200e", "同一张地址表：ai-proxy 与 learn-gen 内联版本结果逐项相同（只有 3 个公网地址通过）", diff.join() || pubs.join());
}
console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);

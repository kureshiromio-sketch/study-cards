// shared/ai-call.js（#54）单元测试：请求组装、结束原因、统一提示。纯函数，不发请求。
import { aiRequest, aiResult, aiStopError, stopKind, deepSeekModel, CLAUDE_EFFORT_MODELS, AI_MESSAGES } from "../../shared/ai-call.js";
import { PROVIDERS } from "../../shared/ai.js";
let pass = 0, fail = 0;
const ok = (id, c, info = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${id}  ${info}`); c ? pass++ : fail++; };
const J = JSON.stringify;

ok("C01 带 effort 的 Claude 型号和设置里的下拉列表一致", J(CLAUDE_EFFORT_MODELS) === J(PROVIDERS.claude.models.map(m => m[0])), J(CLAUDE_EFFORT_MODELS));
{ const q = aiRequest("claude", { model: "claude-haiku-5-5", system: "S", user: "U", maxTokens: 600 });
  ok("C02 Claude 下拉型号：/v1/messages，effort low，max_tokens = max(4000, 4 倍)", q.path === "/v1/messages" && q.headers["anthropic-version"] === "2023-06-01" && q.body.output_config.effort === "low" && q.body.max_tokens === 4000 && q.body.system === "S" && q.body.messages[0].content === "U" && !q.body.stream, J(q.body)); }
{ const q = aiRequest("claude", { model: "claude-haiku-4-5", maxTokens: 2000, boost: 2, stream: true });
  ok("C03 Claude 自定义型号：不带 effort；boost 2 时加倍；流式", !q.body.output_config && q.body.max_tokens === 16000 && q.body.stream === true && !q.body.stream_options && !q.body.thinking, J(q.body)); }
{ const q = aiRequest("openai", { model: "gpt-6-luna", system: "S", user: "U", maxTokens: 500, json: true, stream: true });
  ok("C04 OpenAI：max_completion_tokens 4 倍、json、流式带用量", q.path === "/chat/completions" && q.body.max_completion_tokens === 2000 && q.body.response_format.type === "json_object" && q.body.stream_options.include_usage && q.body.messages[0].role === "system" && !("max_tokens" in q.body), J(q.body)); }
{ const a = aiRequest("deepseek", { model: "deepseek-chat", maxTokens: 500 }).body, b = aiRequest("deepseek", { model: "deepseek-reasoner", maxTokens: 500 }).body, c = aiRequest("deepseek", { model: "deepseek-v4-pro", maxTokens: 500 }).body;
  ok("C05 DeepSeek：旧名换成 deepseek-flash 并关/开思考；开思考（含默认）时额度至少 4000", a.model === "deepseek-flash" && a.thinking.type === "disabled" && a.max_tokens === 500 && b.model === "deepseek-flash" && b.thinking.type === "enabled" && b.max_tokens === 4000 && c.model === "deepseek-v4-pro" && !c.thinking && c.max_tokens === 4000, J([a, b, c].map(x => [x.model, x.thinking, x.max_tokens]))); }
{ const q = aiRequest("custom", { model: "m", maxTokens: 700, json: true, stream: true }).body, w = aiRequest("qwen", { model: "qwen-plus", maxTokens: 700, json: true }).body;
  ok("C06 其他接口不发 response_format 和 stream_options；通义千问额度不变", q.max_tokens === 700 && !q.response_format && q.stream && !q.stream_options && w.max_tokens === 700 && w.response_format.type === "json_object", J([q, w])); }
ok("C07 结束原因换算", stopKind("claude", "max_tokens") === "truncated" && stopKind("openai", "length") === "truncated" && stopKind("claude", "refusal") === "refusal" && stopKind("openai", "content_filter") === "refusal" && stopKind("claude", "end_turn") === "" && stopKind("openai", "stop") === "" && stopKind("x", undefined) === "");
{ const r = aiResult("claude", { content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "A" }, { type: "text", text: "B" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 4 } });
  ok("C08 Claude 响应：只取 text 块，思考块不算正文", r.text === "AB" && r.stop === "" && r.usage.in === 3 && r.usage.out === 4, J(r)); }
{ const r = aiResult("claude", { content: [{ type: "thinking", thinking: "x" }], stop_reason: "max_tokens" }), e = aiStopError(r);
  ok("C09 只有思考、被截断：truncated，提示「AI 输出超出长度上限」", r.stop === "truncated" && e.kind === "truncated" && e.message === AI_MESSAGES.truncated && e.message === "AI 输出超出长度上限", J(r)); }
{ const r = aiResult("openai", { choices: [{ message: { content: "{\"a\":" }, finish_reason: "length" }], usage: { prompt_tokens: 1, completion_tokens: 2 } });
  ok("C10 OpenAI 兼容接口被截断（length）也算截断，即使有部分正文", r.text === "{\"a\":" && aiStopError(r)?.kind === "truncated" && r.usage.out === 2, J(r)); }
ok("C11 被拒绝：「AI 拒绝处理此请求」；没正文：「AI 未返回内容」；正常：null", aiStopError({ text: "", stop: "refusal" }).message === "AI 拒绝处理此请求" && aiStopError({ text: "", stop: "" }).message === "AI 未返回内容" && aiStopError({ text: "x", stop: "" }) === null);
ok("C12 响应缺字段不报错", aiResult("claude", null).text === "" && aiResult("openai", {}).text === "" && aiResult("openai", { choices: [{ message: { content: null } }] }).text === "");
ok("C13 deepSeekModel 和刷题 App 的写法一致", J(deepSeekModel("deepseek-v4-flash")) === J({ model: "deepseek-flash" }) && J(deepSeekModel("deepseek-flash")) === J({ model: "deepseek-flash" }));
{ const q1 = aiRequest("qwen", { model: "qwen-plus", maxTokens: 6000, boost: 2 }), q2 = aiRequest("deepseek", { model: "deepseek-chat", maxTokens: 6000, boost: 2 }), q3 = aiRequest("deepseek", { model: "deepseek-reasoner", maxTokens: 6000, boost: 2 }), q4 = aiRequest("qwen", { model: "qwen-plus", maxTokens: 3000, boost: 2 }), q5 = aiRequest("qwen", { model: "qwen-max", maxTokens: 10000, boost: 2 });
  ok("C14 加倍重试：通义千问、关思考的 DeepSeek 不超过 8192；开思考的 DeepSeek 照常加倍；原额度已超上限时不改小", q1.body.max_tokens === 8192 && q2.body.max_tokens === 8192 && q3.body.max_tokens === 48000 && q4.body.max_tokens === 6000 && q5.body.max_tokens === 10000, J([q1.body.max_tokens, q2.body.max_tokens, q3.body.max_tokens, q4.body.max_tokens, q5.body.max_tokens])); }
console.log(`SUMMARY {"PASS":${pass},"FAIL":${fail}}`);
process.exit(fail ? 1 : 0);

// AI 请求的组装和响应读取（#54）。书读、单词go 在浏览器里用，知万物的云端函数 learn-gen 由构建脚本原样复制一份。
// 只放纯函数：不读设置、不发请求、不碰页面。超时、重试、取消、流式显示由调用方自己做。
// 规则：
// - Claude：下拉里的三个型号默认会先思考，思考的 token 也算在 max_tokens 里。额度放大到 4 倍（至少 4000），并把思考深度设为 low；
//   自定义型号可能是不支持 effort 的旧型号，只放大额度。不发 thinking disabled（Sonnet 5.5、Opus 5.5 会报错）。
// - OpenAI：推理型号的思考也占 max_completion_tokens，放大到 4 倍。
// - DeepSeek：现在的型号默认开思考，思考也算在输出长度里（官方推理模型文档：max_tokens 含思维链）。旧名 deepseek-chat、deepseek-reasoner
//   换成 deepseek-flash 并关闭或打开思考（和刷题 App 的写法一致）；开思考时额度放大到 4 倍（至少 4000）。
// - 通义千问、其他接口：额度不变。
// - 加倍重试（boost 2）时，关思考的 DeepSeek 和通义千问的额度不超过 OUTPUT_CAP（这两家常见型号的输出上限是 8192，超了服务商会直接拒绝，#103 R88-3）。
// - 读响应：只取正文（Claude 的 text 块），并统一结束原因：被截断 → "truncated"，被拒绝 → "refusal"。截断时调用方可以把 boost 设为 2 重试一次。
export const CLAUDE_EFFORT_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
export const OUTPUT_CAP = 8192;
export const AI_MESSAGES = { truncated: "AI 输出超出长度上限", refusal: "AI 拒绝处理此请求", empty: "AI 未返回内容" };

export function deepSeekModel(model) {
  switch (model) {
    case "deepseek-chat": return { model: "deepseek-flash", thinking: { type: "disabled" } };
    case "deepseek-reasoner": return { model: "deepseek-flash", thinking: { type: "enabled" } };
    case "deepseek-v4-flash": case "deepseek-v4-flash-vision-exp": return { model: "deepseek-flash" };
    default: return { model };
  }
}

// p：服务商（claude / openai / deepseek / qwen / custom）。返回 { path, headers, body }：path 接在服务商地址后面，headers 是额外的请求头（不含登录）。
// json：要求只返回 JSON 对象（OpenAI 兼容接口的 response_format，自定义接口不发）；stream：流式返回；boost：额度倍数（截断后重试用 2）
export function aiRequest(p, { model, system, user, messages, maxTokens = 2000, json = false, stream = false, boost = 1 } = {}) {
  const msgs = messages || [{ role: "user", content: user }];
  if (p === "claude") {
    const body = { model, max_tokens: Math.max(4000, maxTokens * 4) * boost, system, messages: msgs };
    if (CLAUDE_EFFORT_MODELS.includes(model)) body.output_config = { effort: "low" };
    if (stream) body.stream = true;
    return { path: "/v1/messages", headers: { "anthropic-version": "2023-06-01" }, body };
  }
  const body = { model, messages: [{ role: "system", content: system }, ...msgs] };
  if (p === "openai") body.max_completion_tokens = maxTokens * 4 * boost;
  else if (p === "deepseek") {
    const d = deepSeekModel(model); body.model = d.model; if (d.thinking) body.thinking = d.thinking;
    body.max_tokens = d.thinking?.type === "disabled" ? capped(maxTokens, boost) : Math.max(4000, maxTokens * 4) * boost;
  } else body.max_tokens = p === "qwen" ? capped(maxTokens, boost) : maxTokens * boost;
  if (json && p !== "custom") body.response_format = { type: "json_object" };
  if (stream) { body.stream = true; if (p !== "custom") body.stream_options = { include_usage: true }; }
  return { path: "/chat/completions", headers: {}, body };
}

// 加倍后不超过 OUTPUT_CAP；原来的额度已经超过上限时保持原样（那是调用方自己定的，不在这里改小）
const capped = (mt, boost) => (boost > 1 ? Math.max(mt, Math.min(mt * boost, OUTPUT_CAP)) : mt);

// 结束原因统一成 "truncated" / "refusal" / ""（流式时调用方从事件里读到原始值后也用它换算）
export function stopKind(p, raw) {
  const s = String(raw || "");
  if (s === "max_tokens" || s === "length" || s === "model_context_window_exceeded") return "truncated";
  if (s === "refusal" || s === "content_filter") return "refusal";
  return "";
}

// 非流式响应 → { text, stop, usage: { in, out } }
export function aiResult(p, j) {
  j = j || {};
  const u = j.usage || {};
  const usage = { in: u.input_tokens ?? u.prompt_tokens ?? 0, out: u.output_tokens ?? u.completion_tokens ?? 0 };
  if (p === "claude") return { text: (j.content || []).filter(b => b?.type === "text").map(b => b.text).join(""), stop: stopKind(p, j.stop_reason), usage };
  const c = j.choices?.[0] || {};
  return { text: typeof c.message?.content === "string" ? c.message.content : "", stop: stopKind(p, c.finish_reason), usage };
}

// 统一的错误：kind = truncated / refusal / empty。有正文且没被截断、没被拒绝时返回 null
export function aiStopError(r) {
  const kind = r.stop === "refusal" ? "refusal" : r.stop === "truncated" ? "truncated" : !r.text ? "empty" : "";
  return kind ? Object.assign(new Error(AI_MESSAGES[kind]), { kind }) : null;
}

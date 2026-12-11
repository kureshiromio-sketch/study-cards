// learn-gen 的测试替身：内存里模拟 003 迁移的函数（lg_*）、002 的用量/密钥函数，以及一个按提示词回答的假 AI。
// Node 单元测试（handler.test.mjs）和 Playwright 的假 Supabase（tests/integration/fake-supabase.cjs）共用。
// 注意：这是模拟，语义尽量和 SQL 一致（租约、状态、项目内容读写），但不能代替真实 PostgreSQL（见 tests/pg/learn-gen.sh）。
let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const clone = x => JSON.parse(JSON.stringify(x));

export function createFakeDb(opts = {}) {
  const st = {
    items: new Map(),       // user|id → {user_id,id,kind,data,updated_at,deleted}
    sources: [], jobs: new Map(), segments: new Map(), // segments: job → [{idx,source_name,text,outline}]
    keys: {}, prefs: {}, usage: {},                   // keys[user][provider] = {key, base}
    limit: { requests: 200, tokens: 0 },
    now: opts.now || (() => Date.now()),
    calls: [],              // 每次 rpc 的记录
    fail: null,             // fn 名 → 抛错（模拟数据库故障）
  };
  const nowMs = () => st.now();
  const itemsOf = user => [...st.items.values()].filter(r => r.user_id === user);
  const put = (user, r) => { const row = { user_id: user, id: r.id, kind: r.kind, data: clone(r.data), updated_at: r.updated_at ?? nowMs(), deleted: !!r.deleted }; st.items.set(user + "|" + r.id, row); return row; };
  const fns = {
    ai_usage_begin: ({ p_user }) => {
      const u = (st.usage[p_user] ||= { requests: 0, tokens: 0 });
      if (st.limitReason) return [{ ok: false, reason: st.limitReason, requests: u.requests, tokens: u.tokens, daily_requests: 2000, hourly_requests: 400, daily_tokens: 0 }]; // 模拟迁移 004 的 reason
      const lim = { ...st.limit, ...(st.prefs[p_user]?.limit || {}) };
      if (u.requests >= lim.requests || (lim.tokens > 0 && u.tokens >= lim.tokens)) return [{ ok: false, requests: u.requests, tokens: u.tokens, daily_requests: lim.requests, daily_tokens: lim.tokens }];
      u.requests++; return [{ ok: true, requests: u.requests, tokens: u.tokens, daily_requests: lim.requests, daily_tokens: lim.tokens }];
    },
    ai_usage_add_tokens: ({ p_user, p_tokens }) => { const u = (st.usage[p_user] ||= { requests: 0, tokens: 0 }); u.tokens += Math.max(0, p_tokens || 0); return null; },
    ai_key_get: ({ p_user, p_provider }) => { const k = st.keys[p_user]?.[p_provider]; return k ? [{ key: k.key, base: k.base || null }] : []; },
    lg_ai_prefs: ({ p_user }) => [{ provider: st.prefs[p_user]?.provider || "openai", models: st.prefs[p_user]?.models || {} }],
    lg_sources_get: ({ p_user, p_project }) => st.sources.filter(s => s.user_id === p_user && s.project_id === p_project).map(s => ({ id: s.id, name: s.name, text: s.text, chars: s.chars })),
    lg_job_create: ({ p_user, p_project, p_opts }) => {
      if ([...st.jobs.values()].some(j => j.user_id === p_user && j.project_id === p_project && !["done", "cancelled"].includes(j.status))) { const e = new Error("这个项目已有正在进行的生成任务"); e.code = "55006"; throw e; }
      const j = { id: uuid(), user_id: p_user, project_id: p_project, phase: "outline", status: "running", opts: clone(p_opts || {}), plan: {}, progress: {}, error: null, lease_until: null, requests: 0, tokens: 0, created_at: new Date(nowMs()).toISOString(), updated_at: new Date(nowMs()).toISOString() };
      st.jobs.set(j.id, j); return clone(j);
    },
    lg_segments_put: ({ p_job, p_segments }) => { st.segments.set(p_job, p_segments.map(s => ({ idx: s.idx, source_name: s.name || "", text: s.text, outline: null }))); return p_segments.length; },
    lg_segments_get: ({ p_job }) => clone(st.segments.get(p_job) || []),
    lg_segment_outline: ({ p_job, p_idx, p_outline }) => { const s = (st.segments.get(p_job) || []).find(x => x.idx === p_idx); if (s) s.outline = p_outline; return null; },
    lg_job_get: ({ p_job }) => { const j = st.jobs.get(p_job); return j ? clone(j) : null; },
    lg_job_latest: ({ p_user, p_project }) => { const l = [...st.jobs.values()].filter(j => j.user_id === p_user && j.project_id === p_project).sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0)); return l[0] ? clone(l[0]) : null; },
    lg_job_claim: ({ p_job, p_lease_secs }) => {
      const j = st.jobs.get(p_job); if (!j || j.status !== "running") return null;
      if (j.lease_until && new Date(j.lease_until).getTime() >= nowMs()) return null;
      j.lease_until = new Date(nowMs() + Math.max(p_lease_secs || 150, 10) * 1000).toISOString(); j.updated_at = new Date(nowMs()).toISOString();
      return clone(j);
    },
    lg_job_update: ({ p_job, p_patch, p_release }) => {
      const j = st.jobs.get(p_job); if (!j) return null; const p = p_patch || {};
      if (p.phase) j.phase = p.phase; if (p.status) j.status = p.status;
      if (p.plan !== undefined) j.plan = clone(p.plan); if (p.progress !== undefined) j.progress = clone(p.progress); if (p.opts !== undefined) j.opts = clone(p.opts);
      if ("error" in p) j.error = p.error || null;
      j.requests += p.addRequests || 0; j.tokens += p.addTokens || 0;
      if (p_release) j.lease_until = null;
      j.updated_at = new Date(nowMs()).toISOString();
      return clone(j);
    },
    lg_items_get: ({ p_user, p_project }) => itemsOf(p_user).filter(r => !r.deleted && ["lp", "lc", "lk"].includes(r.kind) && (r.id === p_project || r.data?.projectId === p_project)).map(r => ({ id: r.id, kind: r.kind, data: clone(r.data), updated_at: r.updated_at })),
    lg_items_put: ({ p_user, p_items }) => { for (const e of p_items) put(p_user, { ...e, updated_at: nowMs() }); return p_items.length; },
  };
  const rpc = async (fn, args) => {
    st.calls.push({ fn, args });
    if (st.fail && (st.fail === fn || st.fail === "*")) return { data: null, error: { message: "simulated db failure", code: "XX000" } };
    if (!fns[fn]) return { data: null, error: { message: `function ${fn} does not exist`, code: "42883" } };
    try { return { data: await fns[fn](args), error: null }; } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
  };
  return { st, rpc, put, itemsOf, fns };
}

// 假 AI：按提示词里的标记回答。opts.respond(kind, prompt) 可覆盖；返回 {status, body}
export function createFakeAI(opts = {}) {
  const log = [];
  const detect = user => /主题要点：每条一行/.test(user) ? "outline" : /规划章节/.test(user) ? "chapters" : /找出与章节/.test(user) ? "locate" : /拆成 3～10 个知识点/.test(user) ? "points" : /写讲解，并出小题/.test(user) ? "content" : /课后练习题/.test(user) ? "practice" : "unknown";
  const answers = {
    outline: u => ({ topics: ["要点甲：" + (u.match(/第 (\d+)\/(\d+) 段/) || [])[1], "要点乙"] }),
    chapters: u => { const n = (u.match(/【段 (\d+)】/g) || []).length; return { chapters: [{ title: "第一章 基础", intro: "导语一", segs: [1] }, { title: "第二章 进阶", intro: "导语二", segs: n > 1 ? [2, n] : [1] }] }; },
    locate: () => ({ segs: [1] }),
    points: u => { const t = (u.match(/章节「([^」]+)」/) || [])[1] || ""; return { points: [{ title: t + " 知识点一", summary: "概括一", segs: [1] }, { title: t + " 知识点二", summary: "概括二", segs: [1] }] }; },
    content: u => { const t = (u.match(/知识点「([^」]+)」/) || [])[1] || ""; return { body: `## ${t}\n\n这是**讲解**正文，依据资料写成，长度足够用于测试显示。\n\n- 要点 1\n- 要点 2`, quiz: [{ type: "choice", q: `${t} 单选？`, options: ["甲", "乙", "丙"], answer: "B", note: "解析" }, { type: "tf", q: `${t} 判断。`, answer: "对", note: "解析" }] }; },
    practice: u => { const n = +(u.match(/出 (\d+) 道/) || [])[1] || 5; return { questions: Array.from({ length: n }, (_, i) => (i % 3 === 0 ? { type: "fill", q: `练习 ${i + 1}（　）`, answer: ["答案", "答え"], note: "解析" } : i % 3 === 1 ? { type: "choice", q: `练习 ${i + 1}`, options: ["A1", "B2"], answer: 1, note: "解析" } : { type: "tf", q: `练习 ${i + 1}`, answer: "错", note: "解析" })) }; },
    unknown: () => ({}),
  };
  async function handle(url, init) {
    const body = JSON.parse(init.body);
    const user = body.messages?.at(-1)?.content || "";
    const kind = detect(user);
    log.push({ url, kind, model: body.model, body, redirect: init.redirect });
    const custom = opts.respond?.(kind, user, body, log.length);
    if (custom) return custom;
    const content = JSON.stringify(answers[kind](user));
    return { status: 200, body: url.includes("anthropic") ? { content: [{ type: "text", text: content }], usage: { input_tokens: 100, output_tokens: 50 } } : { choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } } };
  }
  return { log, handle, detect, answers };
}

// 组一个 handler + 自调用：kick 到 selfUrl 的请求直接再进 handler（异步，不等它跑完）；其他地址交给假 AI
export async function createHarness(opts = {}) {
  const { createHandler } = await import(new URL("../../supabase/functions/learn-gen/handler.js", import.meta.url));
  const db = createFakeDb(opts);
  const ai = createFakeAI(opts);
  const SELF = "https://sb.test/functions/v1/learn-gen";
  const pending = new Set(); // 正在后台跑的任务
  const track = p => { pending.add(p); p.finally(() => pending.delete(p)); return p; };
  const kicks = [];
  let handle;
  const fetchImpl = async (url, init) => {
    if (url === SELF) {
      kicks.push(JSON.parse(init.body));
      if (opts.noKick) return new Response("{}", { status: 200 });
      const req = new Request(url, { method: "POST", headers: init.headers, body: init.body });
      const ctx = { waitUntil: p => track(p) };
      const res = await handle(req, ctx);
      return res;
    }
    const r = await ai.handle(url, init);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  };
  handle = createHandler({
    getUser: async token => (token.startsWith("user:") ? { id: token.slice(5) } : null),
    rpc: db.rpc, fetch: fetchImpl, internalKey: "secret-key", selfUrl: SELF, allowedOrigins: opts.allowedOrigins || [], log: opts.log || (() => {}), checkBase: opts.checkBase,
  });
  const call = async (action, body, { user = "u-a", internal = false, origin = "https://app.test" } = {}) => {
    const headers = { "content-type": "application/json", origin };
    if (internal) headers["x-learn-internal"] = "secret-key"; else if (user) headers.authorization = "Bearer user:" + user;
    const req = new Request(SELF, { method: "POST", headers, body: JSON.stringify({ action, ...body }) });
    const ctx = { waitUntil: p => track(p) };
    const res = await handle(req, ctx);
    let j = null; try { j = await res.json(); } catch {}
    return { status: res.status, json: j };
  };
  // 等所有后台步骤（含自调用链）结束
  const settle = async () => { for (let i = 0; i < 200 && pending.size; i++) await Promise.allSettled([...pending]); };
  return { db, ai, handle, call, settle, kicks, SELF };
}

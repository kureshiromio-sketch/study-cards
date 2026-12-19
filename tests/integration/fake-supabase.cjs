// 测试用的假 Supabase（只在 Playwright 里拦截请求，不连真实服务）。
// 模拟：邮箱密码登录、刷新 token、退出、PostgREST 的 items 表查询/upsert，以及 RLS（只能读写 JWT 里 sub 对应的 user_id）。
// 注意：这是模拟，不能证明真实 Supabase 的 RLS、触发器和网络行为。
const SB = 'https://cymouumznkfprjzrlhlp.supabase.co';
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(sub, email, ttl = 3600) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, email, role: 'authenticated', aud: 'authenticated', exp: now + ttl, iat: now, session_id: 's' + sub })}.sig`;
}
function decode(tok) { try { return JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()); } catch { return null; } }

function createState() {
  const st = {
    users: { 'a@test': { id: '11111111-1111-4111-8111-111111111111', pw: 'pw-aaaa' }, 'b@test': { id: '22222222-2222-4222-8222-222222222222', pw: 'pw-bbbb' } },
    rows: new Map(),            // key user_id|id → row
    clock: 0, fixedTs: null,    // fixedTs: 让所有写入拿到同一个 server_ts（测分页边界）
    log: [],                    // 所有出站请求 {method, path, body}
    offline: false, authDelay: 0, failUpsert: 0, upsertDelay: 0, tokenTtl: 3600,
    versionGuard: false,        // 模拟 supabase/migrations/001 的版本保护触发器：较旧的更新被丢弃；同一毫秒内容不同按 rev 定胜负
    revoked: new Set(),
    // AI（模拟 supabase/migrations/002-ai-keys.sql）：密钥按账号保存，App 只能写、删、看末四位；ai-proxy 用真实的 handler.js 处理
    ai: { keys: {}, prefs: {}, usage: {}, upstream: [] },
    aiRoute: null,              // 测试提供的「AI 服务商」：(route 兼容对象) => 调 route.fulfill({status,json|body,contentType})；没有就返回固定回答
  };
  st.ts = () => st.fixedTs || new Date(Date.UTC(2026, 0, 1) + (++st.clock) * 1000).toISOString().replace('Z', '000+00:00');
  st.put = (user_id, r) => { const row = { user_id, id: r.id, kind: r.kind, data: r.data, updated_at: r.updated_at, deleted: !!r.deleted, ...(r.rev !== undefined ? { rev: r.rev } : {}), server_ts: st.ts() }; st.rows.set(user_id + '|' + r.id, row); return row; };
  // 邮件链接 / OAuth 回跳时地址栏里的参数
  st.tokenHash = (email, type) => { const u = st.users[email]; const ttl = st.tokenTtl; return new URLSearchParams({ access_token: jwt(u.id, email, ttl), refresh_token: 'rt-' + email, expires_in: String(ttl), expires_at: String(Math.floor(Date.now() / 1000) + ttl), token_type: 'bearer', ...(type && type !== 'bearer' ? { type } : {}) }).toString(); };
  st.rowsOf = uid => [...st.rows.values()].filter(r => r.user_id === uid);
  st.aiKey = (email, provider, key, base) => { const uid = st.users[email].id; (st.ai.keys[uid] ||= {})[provider] = { key, last4: key.slice(-4), base: base || null }; };
  st.session = email => { const u = st.users[email]; const ttl = 36000; return { access_token: jwt(u.id, email, ttl), token_type: 'bearer', expires_in: ttl, expires_at: Math.floor(Date.now() / 1000) + ttl, refresh_token: 'rt-' + email, user: { id: u.id, email, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {} } }; };
  st.uploads = () => st.log.filter(x => x.method === 'POST' && x.path.startsWith('/rest/v1/items')).flatMap(x => x.body || []);
  return st;
}

// PostgREST 过滤（只实现本项目用到的写法）
// 引号规则同 PostgREST：双引号里「\ 后面的一个字符照原样」（见 pgrest.mjs）
function parseVal(v) { v = v.trim(); if (v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(.)/gs, '$1'); return v; }
function cond(expr) { // server_ts.gt."x" / id.gt."y" / id.in.("a","b")
  const mi = /^([a-z_]+)\.in\.\((.*)\)$/s.exec(expr);
  if (mi) { const set = new Set(splitTop(mi[2]).map(parseVal)); return r => set.has(String(r[mi[1]])); }
  const m = /^([a-z_]+)\.(eq|gt|gte|lt|lte)\.(.*)$/s.exec(expr); if (!m) throw new Error('bad filter ' + expr);
  const [, col, op, raw] = m; const val = parseVal(raw);
  return r => { const a = String(r[col]); const c = a < val ? -1 : a > val ? 1 : 0; return op === 'eq' ? c === 0 : op === 'gt' ? c > 0 : op === 'gte' ? c >= 0 : op === 'lt' ? c < 0 : c <= 0; };
}
function splitTop(s) { const out = []; let d = 0, q = false, esc = false, cur = ''; for (const ch of s) { if (esc) { esc = false; cur += ch; continue; } if (q && ch === '\\') { esc = true; cur += ch; continue; } if (ch === '"') q = !q; if (!q && ch === '(') d++; if (!q && ch === ')') d--; if (!q && d === 0 && ch === ',') { out.push(cur); cur = ''; } else cur += ch; } if (cur) out.push(cur); return out; }
function logic(s, op) { // or=(a,b) and(a,b)
  const inner = s.replace(/^\(/, '').replace(/\)$/, '');
  const parts = splitTop(inner).map(p => /^and\(/.test(p) ? logic(p.slice(3), 'and') : /^or\(/.test(p) ? logic(p.slice(2), 'or') : cond(p));
  return op === 'or' ? r => parts.some(f => f(r)) : r => parts.every(f => f(r));
}

// ai-proxy 和 word-notes 共用：额度、密钥的模拟数据库函数；上游 AI 交给 st.aiRoute
const aiRpc = st => async (fn, a) => {
    if (fn === 'ai_key_get') { const k = st.ai.keys[a.p_user]?.[a.p_provider]; return { data: k ? [{ key: k.key, base: k.base }] : [], error: null }; }
    if (fn === 'ai_rate_hit') return { data: true, error: null };
    const p = st.ai.prefs[a.p_user] || {}; const lim = p.daily_requests ?? 2000, limH = p.hourly_requests ?? 400;
    const u = (st.ai.usage[a.p_user] ||= { requests: 0, tokens: 0, hour: 0, chars: 0 }); st.ai.inflight ||= {};
    if (fn === 'ai_usage_begin') {
      const base = { requests: u.requests, tokens: u.tokens, daily_requests: lim, daily_tokens: 0, hour_requests: u.hour, hourly_requests: limH };
      if (u.requests >= lim) return { data: [{ ok: false, reason: 'daily', ...base }] };
      if (u.hour >= limH) return { data: [{ ok: false, reason: 'hourly', ...base }] };
      u.requests++; u.hour++; const res = 'res-' + Math.random().toString(36).slice(2); st.ai.inflight[res] = 1; return { data: [{ ok: true, res }] };
    }
    if (fn === 'ai_usage_end') { if (st.ai.inflight[a.p_res]) { delete st.ai.inflight[a.p_res]; if (!a.p_ok) { u.requests--; u.hour--; } u.tokens += a.p_tokens || 0; } return { data: true, error: null }; }
    if (fn === 'ai_translate_use') { u.chars += a.p_chars; return { data: [{ ok: true, chars: u.chars, daily_chars: 200000 }], error: null }; }
  };
const aiFetch = st => (u, o) => new Promise(resolve => {
      st.ai.upstream.push({ url: u, headers: o.headers, body: o.body });
      const fakeRoute = {
        request: () => ({ url: () => u, method: () => o.method, postData: () => o.body, postDataJSON: () => JSON.parse(o.body || 'null'), headers: () => o.headers }),
        fulfill: ({ status = 200, json, body, contentType, headers } = {}) => { resolve(new Response(json !== undefined ? JSON.stringify(json) : body ?? '', { status, headers: { 'content-type': contentType || (json !== undefined ? 'application/json' : 'text/plain'), ...(headers || {}) } })); return Promise.resolve(); },
        abort: () => { resolve(Promise.reject(new TypeError('fetch failed'))); return Promise.resolve(); },
      };
      if (st.aiRoute) return st.aiRoute(fakeRoute);
      const claude = /anthropic/.test(u);
      fakeRoute.fulfill({ json: claude ? { content: [{ type: 'text', text: '{}' }], usage: { input_tokens: 1, output_tokens: 1 } } : { choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
    });

// ai-proxy：用真实的 supabase/functions/ai-proxy/handler.js，登录核对、密钥、额度用上面的模拟数据，上游交给 st.aiRoute
let handlerMod = null;
async function aiProxy(st, req, url, sub) {
  handlerMod ||= await import(require('path').join(__dirname, '../../supabase/functions/ai-proxy/handler.js'));
  const handle = handlerMod.createHandler({
    allowedOrigins: [],
    getUser: async () => (sub ? { id: sub } : null),
    rpc: aiRpc(st),
    fetch: aiFetch(st),
  });
  const headers = req.headers();
  const r = await handle(new Request(url.href, { method: req.method(), headers, body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() || '' }));
  return { status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) };
}

// learn-gen（知万物 AI 生成）：用真实的 supabase/functions/learn-gen/handler.js；lg_* 函数用 tests/learn-gen/fake-db.mjs 的内存实现，
// 但 items / 资料 / 密钥 / 用量都接到本假 Supabase 的数据上，App 同步时就能拉到生成的章节、知识点。自调用直接再进 handler（异步）。
async function learnGen(st) {
  if (st.lg) return st.lg;
  const mod = await import(require('path').join(__dirname, '../../tests/learn-gen/fake-db.mjs'));
  const hm = await import(require('path').join(__dirname, '../../supabase/functions/learn-gen/handler.js'));
  const db = mod.createFakeDb(); const ai = mod.createFakeAI({ respond: (...a) => st.genAI?.(...a) });
  db.fns.lg_items_get = ({ p_user, p_project }) => st.rowsOf(p_user).filter(r => !r.deleted && ['lp', 'lc', 'lk'].includes(r.kind) && (r.id === p_project || r.data?.projectId === p_project)).map(r => ({ id: r.id, kind: r.kind, data: JSON.parse(JSON.stringify(r.data)), updated_at: r.updated_at }));
  db.fns.lg_items_put = ({ p_user, p_items }) => { for (const e of p_items) st.put(p_user, { id: e.id, kind: e.kind, data: e.data, updated_at: Date.now(), deleted: !!e.deleted }); return p_items.length; };
  db.fns.ai_key_get = ({ p_user, p_provider }) => { const k = st.ai.keys[p_user]?.[p_provider]; return k ? [{ key: k.key, base: k.base }] : []; };
  db.fns.lg_ai_prefs = ({ p_user }) => [{ provider: st.ai.prefs[p_user]?.provider || 'openai', models: st.ai.prefs[p_user]?.models || {} }];
  db.fns.ai_usage_begin = ({ p_user }) => { const lim = st.ai.prefs[p_user]?.daily_requests ?? 200; const u = (st.ai.usage[p_user] ||= { requests: 0, tokens: 0 }); if (u.requests >= lim) return [{ ok: false, requests: u.requests, tokens: u.tokens, daily_requests: lim, daily_tokens: 0 }]; u.requests++; return [{ ok: true, requests: u.requests, tokens: u.tokens, daily_requests: lim, daily_tokens: 0 }]; };
  db.fns.ai_usage_add_tokens = ({ p_user, p_tokens }) => { const u = (st.ai.usage[p_user] ||= { requests: 0, tokens: 0 }); u.tokens += p_tokens || 0; return null; };
  const SELF = SB + '/functions/v1/learn-gen';
  const pending = new Set(); const track = p => { pending.add(p); p.finally(() => pending.delete(p)); return p; };
  let handle;
  const fetchImpl = async (u, init) => {
    if (u === SELF) { st.lg.kicks++; const req = new Request(u, { method: 'POST', headers: init.headers, body: init.body }); return handle(req, { waitUntil: track }); }
    st.ai.upstream.push({ url: u, headers: init.headers, body: init.body });
    const r = await ai.handle(u, init);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  // 自定义接口地址检查：和线上一样用 ai-proxy 的 checkBaseUrl / isPublicIp；域名解析用 st.dns（默认解析成一个公网地址）
  const px = await import(require('path').join(__dirname, '../../supabase/functions/ai-proxy/handler.js'));
  const checkBase = hm.makeCheckBase({ checkBaseUrl: px.checkBaseUrl, isPublicIp: px.isPublicIp, resolve: async h => (st.dns && h in st.dns ? st.dns[h] : ['93.184.216.34']) });
  handle = hm.createHandler({ getUser: async tok => { const c = decode(tok); return c?.sub ? { id: c.sub } : null; }, rpc: db.rpc, fetch: fetchImpl, internalKey: 'service-test', selfUrl: SELF, allowedOrigins: [], log: () => {}, checkBase });
  st.lg = { db, ai, handle, track, kicks: 0, settle: async () => { for (let i = 0; i < 200 && pending.size; i++) await Promise.allSettled([...pending]); } };
  return st.lg;
}

// word-notes（#146 词根词源全站共用）：用真实的 supabase/functions/word-notes/handler.js；共用表 st.wordNotes（Map，测试设了才有，
// 没设时表和函数都按「没部署」返回 404）；词库读本地 wordgo/data/ 下的文件（测试可用 st.wordNotesDict 换掉）
let wnMod = null;
async function wordNotes(st, req, url, sub) {
  wnMod ||= await import(require('path').join(__dirname, '../../supabase/functions/word-notes/handler.js'));
  const { PROVIDERS } = await import(require('path').join(__dirname, '../../shared/ai.js'));
  const known = Object.fromEntries(Object.entries(PROVIDERS).filter(([p]) => p !== 'custom').map(([p, v]) => [p, { models: v.models.map(m => m[0]), json: !!v.json }]));
  const base = aiRpc(st), up = aiFetch(st);
  st.wordNotesLog ||= [];
  const handle = wnMod.createHandler({
    allowedOrigins: [], known, dictBase: 'https://dict.test/data/',
    getUser: async () => (sub ? { id: sub } : null),
    rpc: async (fn, a) => {
      if (fn === 'word_notes_get') return { data: a.p_words.slice(0, 8).map(w => st.wordNotes.get(`${a.p_lang}|${w}|${a.p_hl}`)).filter(Boolean).map(r => ({ ...r })), error: null };
      // 英语例句共用表（006）：st.wordSents（Map 键「语言|词|内容语言」→ 句子数组）
      if (fn === 'word_sents_get') return { data: a.p_words.slice(0, 8).filter(w => st.wordSents?.has(`${a.p_lang}|${w}|${a.p_hl}`)).map(w => ({ word: w, sents: st.wordSents.get(`${a.p_lang}|${w}|${a.p_hl}`).map(x => ({ ...x })) })), error: null };
      if (fn === 'word_sents_add') {
        st.wordSents ||= new Map(); const k = `${a.p_lang}|${a.p_word}|${a.p_hl}`; const cur = st.wordSents.get(k) || [];
        for (const e of a.p_sents) if (cur.length < Math.min(a.p_max, 8) && typeof e.en === 'string' && !cur.some(c => c.en.toLowerCase() === e.en.toLowerCase())) cur.push(e);
        st.wordSents.set(k, cur); (st.wordSentsLog ||= []).push(k); return { data: [{ word: a.p_word, sents: cur.map(x => ({ ...x })) }], error: null };
      }
      if (fn === 'word_sents_zh') {
        const k = `${a.p_lang}|${a.p_word}|${a.p_hl}`; const cur = st.wordSents?.get(k); if (!cur) return { data: [], error: null };
        for (const it of a.p_items) { const s = cur.find(c => c.en === it.en); if (s && !s.zh) s.zh = it.zh; }
        return { data: [{ word: a.p_word, sents: cur.map(x => ({ ...x })) }], error: null };
      }
      if (fn === 'word_notes_put') { const k = `${a.p_lang}|${a.p_word}|${a.p_hl}`; if (!st.wordNotes.has(k)) st.wordNotes.set(k, { lang: a.p_lang, word: a.p_word, hl: a.p_hl, root: a.p_root, ety: a.p_ety, model: a.p_model, sum: a.p_sum || '' }); else if (!st.wordNotes.get(k).sum && a.p_sum) st.wordNotes.get(k).sum = a.p_sum; st.wordNotesLog.push(k); return { data: [{ ...st.wordNotes.get(k) }], error: null }; }
      return base(fn, a);
    },
    fetch: async (u, o) => {
      if (u.startsWith('https://dict.test/data/')) { const L = u.slice('https://dict.test/data/'.length); const j = st.wordNotesDict?.[L.replace('.json', '')]; return new Response(j ? JSON.stringify(j) : require('fs').readFileSync(require('path').join(__dirname, '../../wordgo/data/', L)), { status: 200 }); }
      return up(u, o);
    },
  });
  const r = await handle(new Request(url.href, { method: req.method(), headers: req.headers(), body: req.method() === 'POST' ? req.postData() || '' : undefined }));
  return { status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) };
}

async function install(context, st) {
  await context.route(SB + '/**', async route => {
    const req = route.request(); const url = new URL(req.url()); const method = req.method();
    let body = null; try { body = req.postDataJSON(); } catch {}
    st.log.push({ method, path: url.pathname + url.search, body, at: Date.now() });
    if (st.offline) return route.abort('internetdisconnected');
    const json = (status, obj, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', ...headers }, body: obj === undefined ? '' : JSON.stringify(obj) });
    if (method === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    const auth = (req.headers()['authorization'] || '').replace(/^Bearer /, '');
    const claims = decode(auth); const sub = claims?.sub && !st.revoked.has(claims.sub) && claims.exp > Date.now() / 1000 ? claims.sub : null;
    // Google 登录（模拟）：浏览器跳到 /authorize，直接 302 回 redirect_to，地址栏带 #access_token…（Supabase 默认的 implicit 流程）
    if (url.pathname === '/auth/v1/authorize') {
      const to = url.searchParams.get('redirect_to');
      if (st.oauthError) return route.fulfill({ status: 302, headers: { location: to + '#error=server_error&error_description=' + encodeURIComponent(st.oauthError) } });
      const email = st.googleEmail || 'a@test'; if (!st.users[email]) st.users[email] = { id: '33333333-3333-4333-8333-333333333333', pw: null };
      st.oauth = { provider: url.searchParams.get('provider'), to, prompt: url.searchParams.get('prompt') };
      return route.fulfill({ status: 302, headers: { location: to + '#' + st.tokenHash(email, 'bearer') } });
    }
    if (url.pathname === '/auth/v1/recover') { st.recover = { email: body?.email, to: url.searchParams.get('redirect_to') }; return json(200, {}); }
    if (url.pathname === '/auth/v1/signup') {
      if (st.users[body.email]) return json(422, { code: 'user_already_exists', msg: 'User already registered' });
      const id = '44444444-4444-4444-8444-' + String(Object.keys(st.users).length).padStart(12, '0');
      st.users[body.email] = { id, pw: body.password };
      st.signup = { email: body.email, to: url.searchParams.get('redirect_to') };
      const user = { id, email: body.email, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
      if (st.confirmSignup) return json(200, user);
      return json(200, { access_token: jwt(id, body.email), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'rt-' + body.email, user });
    }
    if (url.pathname === '/auth/v1/user' && method === 'PUT') {
      if (!sub) return json(401, { code: 401, msg: 'invalid JWT' });
      const email = Object.keys(st.users).find(e => st.users[e].id === sub);
      if (body?.password) { if (body.password === st.users[email].pw) return json(422, { code: 'same_password', msg: 'New password should be different from the old password.' }); st.users[email].pw = body.password; st.pwChanged = (st.pwChanged || 0) + 1; }
      return json(200, { id: sub, email, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {} });
    }
    if (url.pathname === '/auth/v1/token') {
      if (st.authDelay) await new Promise(r => setTimeout(r, st.authDelay));
      const gt = url.searchParams.get('grant_type');
      let email, u;
      if (gt === 'password') { email = body.email; u = st.users[email]; if (!u || u.pw !== body.password) return json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials', msg: 'Invalid login credentials' }); }
      else if (gt === 'refresh_token') { const m = /^rt-(.+)$/.exec(body.refresh_token || ''); email = m?.[1]; u = st.users[email]; if (!u || st.revoked.has(u.id)) return json(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token', code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }); }
      const ttl = st.tokenTtl;
      return json(200, { access_token: jwt(u.id, email, ttl), token_type: 'bearer', expires_in: ttl, expires_at: Math.floor(Date.now() / 1000) + ttl, refresh_token: 'rt-' + email, user: { id: u.id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } });
    }
    if (url.pathname === '/auth/v1/user') {
      if (!sub) return json(401, { code: 401, msg: 'invalid JWT' });
      const email = Object.keys(st.users).find(e => st.users[e].id === sub);
      const prov = st.users[email]?.pw ? ['email'] : ['google']; return json(200, { id: sub, email, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: prov[0], providers: prov }, user_metadata: {} });
    }
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    if (url.pathname.startsWith('/functions/v1/word-notes')) {
      if (!st.wordNotes) return json(404, { code: 'NOT_FOUND', message: 'Requested function was not found' });
      if (!body?.kind || body.kind === 'notes') st.wordNotesCalls = (st.wordNotesCalls || 0) + 1; // 词源
      else (st.wordSentsCalls ||= {})[body.kind] = (st.wordSentsCalls[body.kind] || 0) + 1; // 例句 sents、译文 zh
      const r = await wordNotes(st, req, url, sub);
      return route.fulfill({ status: r.status, headers: { ...r.headers, 'access-control-allow-origin': '*' }, body: r.body });
    }
    if (url.pathname === '/rest/v1/word_notes') { // 共用表：登录用户只读（模拟 005 的 RLS）
      if (!st.wordNotes) return json(404, { code: '42P01', message: 'relation "public.word_notes" does not exist' });
      if (!sub) return json(401, { code: '42501', message: 'permission denied for table word_notes' });
      if (method !== 'GET') return json(403, { code: '42501', message: 'permission denied for table word_notes' });
      st.wordNotesReads = (st.wordNotesReads || 0) + 1;
      const fs = [...url.searchParams].filter(([k]) => !['select', 'order', 'limit'].includes(k)).map(([k, v]) => cond(k + '.' + v));
      return json(200, [...st.wordNotes.values()].filter(r => fs.every(f => f(r))).map(r => ({ word: r.word, root: r.root, ety: r.ety, sum: r.sum || '', model: r.model })));
    }
    if (url.pathname === '/rest/v1/word_sents') { // 英语例句共用表：登录用户只读（模拟 006 的 RLS）
      if (!st.wordSents) return json(404, { code: '42P01', message: 'relation "public.word_sents" does not exist' });
      if (!sub) return json(401, { code: '42501', message: 'permission denied for table word_sents' });
      if (method !== 'GET') return json(403, { code: '42501', message: 'permission denied for table word_sents' });
      st.wordSentsReads = (st.wordSentsReads || 0) + 1;
      const rows = [...st.wordSents].map(([k, sents]) => { const [lang, word, hl] = k.split('|'); return { lang, word, hl, sents }; });
      const fs = [...url.searchParams].filter(([k]) => !['select', 'order', 'limit'].includes(k)).map(([k, v]) => cond(k + '.' + v));
      return json(200, rows.filter(r => fs.every(f => f(r))).map(r => ({ word: r.word, sents: r.sents })));
    }
    if (url.pathname.startsWith('/functions/v1/ai-proxy')) {
      st.ai.proxyCalls = (st.ai.proxyCalls || 0) + 1;
      const r = await aiProxy(st, req, url, sub);
      return route.fulfill({ status: r.status, headers: { ...r.headers, 'access-control-allow-origin': '*' }, body: r.body });
    }
    // AI 偏好、密钥状态、用量（模拟 002 的表和函数；RLS：只能读写自己的）
    if (url.pathname.startsWith('/rest/v1/rpc/ai_key_') || url.pathname === '/rest/v1/rpc/ai_usage_now' || ['/rest/v1/ai_prefs', '/rest/v1/ai_usage'].includes(url.pathname)) {
      if (!sub) return json(401, { code: 'PGRST301', message: 'JWT invalid' });
      if (st.ai.missing) return json(404, { code: 'PGRST202', message: 'Could not find the function' });
      const one = /vnd\.pgrst\.object/.test(req.headers()['accept'] || '');
      const out = (rows) => one ? (rows.length ? json(200, rows[0]) : json(406, { code: 'PGRST116', message: 'no rows' })) : json(200, rows);
      const mine = (st.ai.keys[sub] ||= {});
      if (url.pathname === '/rest/v1/rpc/ai_key_status') return json(200, Object.entries(mine).map(([provider, k]) => ({ provider, last4: k.last4, base: k.base, updated_at: '2026-01-01T00:00:00Z', key_len: k.key.length })));
      if (url.pathname === '/rest/v1/rpc/ai_key_set') {
        const k = String(body.p_key || '').trim(); if (k.length < 8) return json(400, { code: '22023', message: 'API 密钥格式无效' });
        let b = body.p_provider === 'custom' ? String(body.p_base || '').replace(/\/+$/, '') : null;
        if (body.p_provider === 'custom') { // 和迁移 004 的 ai_key_set 同样的规则：https、默认端口、公网域名
          const m = /^https:\/\/([A-Za-z0-9.-]+)(:443)?(\/[^\s?#]*)?$/.exec(b || '');
          if (!m) return json(400, { code: '22023', message: '接口地址无效（须为 HTTPS 域名地址）' });
          const host = m[1].toLowerCase();
          if (!host.includes('.') || /^[0-9.]+$/.test(host) || /(^|\.)(localhost|local|internal|localdomain|home|lan|corp|intranet)$/.test(host) || /\.\./.test(host) || /^[.-]/.test(host) || /[.-]$/.test(host)) return json(400, { code: '22023', message: '接口地址无效（须为公网域名）' });
        }
        mine[body.p_provider] = { key: k, last4: k.slice(-4), base: b }; st.ai.sets = (st.ai.sets || 0) + 1;
        return json(200, [{ provider: body.p_provider, last4: k.slice(-4), base: b, updated_at: '2026-01-01T00:00:00Z' }]);
      }
      if (url.pathname === '/rest/v1/rpc/ai_usage_now') { const u = st.ai.usage[sub] || {}; return json(200, [{ day_requests: u.requests || 0, day_tokens: u.tokens || 0, hour_requests: u.hour || 0, day_chars: u.chars || 0 }]); }
      if (url.pathname === '/rest/v1/rpc/ai_key_delete') { const had = !!mine[body.p_provider]; delete mine[body.p_provider]; return json(200, had); }
      if (url.pathname === '/rest/v1/ai_prefs') {
        if (method === 'GET') return out(st.ai.prefs[sub] ? [st.ai.prefs[sub]] : []);
        const row = Array.isArray(body) ? body[0] : body; if (row.user_id && row.user_id !== sub) return json(403, { code: '42501', message: 'rls' });
        st.ai.prefs[sub] = { ...(st.ai.prefs[sub] || {}), ...row, user_id: sub }; return json(201, undefined);
      }
      if (url.pathname === '/rest/v1/ai_usage') { const u = st.ai.usage[sub]; return out(u ? [u] : []); }
    }
    if (url.pathname.startsWith('/functions/v1/learn-gen')) {
      const lg = await learnGen(st);
      // st.lgFail(action)：让某个动作直接返回 500（测失败路径）
      if (method === 'POST' && st.lgFail) { let a = ''; try { a = JSON.parse(req.postData() || '{}').action; } catch {} if (st.lgFail(a)) return route.fulfill({ status: 500, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: { code: 'internal', message: '服务器出错' } }) }); }
      const r = await lg.handle(new Request(url.href, { method, headers: req.headers(), body: method === 'POST' ? req.postData() || '' : undefined }), { waitUntil: lg.track });
      return route.fulfill({ status: r.status, headers: { ...Object.fromEntries(r.headers), 'access-control-allow-origin': '*' }, body: Buffer.from(await r.arrayBuffer()) });
    }
    // 003 的表（RLS：只能读写自己的）
    if (url.pathname === '/rest/v1/lg_sources' || url.pathname === '/rest/v1/lg_jobs') {
      if (!sub) return json(401, { code: 'PGRST301', message: 'JWT invalid' });
      if (st.lg?.missing || st.lgMissing) return json(404, { code: '42P01', message: 'relation does not exist' });
      const lg = await learnGen(st);
      const one = /vnd\.pgrst\.object/.test(req.headers()['accept'] || '');
      const out = rows => one ? (rows.length ? json(200, rows[0]) : json(406, { code: 'PGRST116', message: 'no rows' })) : json(200, rows);
      const filt = rows => { for (const [k, v] of url.searchParams) { if (['select', 'order', 'limit', 'offset'].includes(k)) continue; rows = rows.filter(cond(k + '.' + v)); } const ord = (url.searchParams.get('order') || '').split(',').filter(Boolean).map(o => o.split('.')); rows.sort((a, b) => { for (const [c, d] of ord) { const x = String(a[c]), y = String(b[c]); if (x !== y) return (x < y ? -1 : 1) * (d === 'desc' ? -1 : 1); } return 0; }); return rows.slice(0, +(url.searchParams.get('limit') || 1e9)); };
      if (url.pathname === '/rest/v1/lg_sources') {
        const mine = () => lg.db.st.sources.filter(s => s.user_id === sub);
        if (method === 'GET') return out(filt(mine()).map(s => ({ id: s.id, name: s.name, chars: s.chars, created_at: s.created_at, project_id: s.project_id })));
        if (method === 'POST') { const row = Array.isArray(body) ? body[0] : body; if (row.user_id && row.user_id !== sub) return json(403, { code: '42501', message: 'rls' }); const s = { id: 'src-' + (++st.clock), user_id: sub, project_id: row.project_id, name: row.name, text: row.text, chars: row.chars, created_at: new Date().toISOString() }; lg.db.st.sources.push(s); return out([{ id: s.id, name: s.name, chars: s.chars, created_at: s.created_at }]); }
        if (method === 'DELETE') { const del = filt(mine()); lg.db.st.sources = lg.db.st.sources.filter(s => !del.includes(s)); return json(204, undefined); }
      }
      if (url.pathname === '/rest/v1/lg_jobs' && method === 'GET') return out(filt([...lg.db.st.jobs.values()].filter(j => j.user_id === sub)).map(j => JSON.parse(JSON.stringify(j))));
      return json(403, { code: '42501', message: 'not allowed' });
    }
    if (url.pathname === '/rest/v1/items') {
      if (!sub) return json(401, { code: 'PGRST301', message: 'JWT invalid' });
      if (method === 'GET') {
        let rows = st.rowsOf(sub); // RLS：只看得到自己的
        for (const [k, v] of url.searchParams) {
          if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
          if (k === 'or') rows = rows.filter(logic(v, 'or'));
          else if (k === 'and') rows = rows.filter(logic(v, 'and'));
          else rows = rows.filter(cond(k + '.' + v));
        }
        const ord = (url.searchParams.get('order') || '').split(',').filter(Boolean).map(o => o.split('.')[0]);
        rows.sort((a, b) => { for (const c of ord) { const x = String(a[c]), y = String(b[c]); if (x !== y) return x < y ? -1 : 1; } return 0; });
        const lim = +(url.searchParams.get('limit') || 1e9); rows = rows.slice(0, lim);
        const sel = (url.searchParams.get('select') || '*').split(',');
        return json(200, rows.map(r => sel[0] === '*' ? r : Object.fromEntries(sel.map(c => [c, r[c]]))));
      }
      if (method === 'POST') {
        if (st.upsertDelay) await new Promise(r => setTimeout(r, st.upsertDelay));
        if (st.beforeUpsert) { const f = st.beforeUpsert; st.beforeUpsert = null; await f(sub, body); } // 模拟：拉取之后、上传之前别的设备写了较新的版本
        if (st.failUpsert > 0) { st.failUpsert--; return json(503, { message: 'temporary failure' }); }
        const list = Array.isArray(body) ? body : [body];
        // RLS with check：user_id 必须等于自己
        if (list.some(r => r.user_id && r.user_id !== sub)) return json(403, { code: '42501', message: 'new row violates row-level security policy for table "items"' });
        const out = [];
        for (const r of list) {
          const old = st.rows.get(sub + '|' + r.id);
          if (st.versionGuard && old) { // 与 SQL 迁移 001 同样的规则：updated_at 大者胜；相同时 rev 大者胜（rev 更小的内容相同也丢弃）；都相同时内容相同才确认
            const nu = Number(r.updated_at), ou = Number(old.updated_at);
            if (nu < ou) continue;
            if (nu === ou) { const nr = r.rev || '', or = old.rev || '';
              if (nr < or) continue;
              if (nr === or && JSON.stringify([r.data, !!r.deleted, r.kind]) !== JSON.stringify([old.data, !!old.deleted, old.kind])) continue; }
          }
          out.push(st.put(sub, r));
        }
        const rep = /return=representation/.test(req.headers()['prefer'] || '');
        if (!rep) return json(201, undefined);
        const sel = (url.searchParams.get('select') || '*').split(',');
        return json(201, out.map(r => sel[0] === '*' ? r : Object.fromEntries(sel.map(c => [c, r[c]]))));
      }
      if (method === 'DELETE' || method === 'PATCH') return json(403, { code: '42501', message: 'not used by app' });
    }
    return json(404, { message: 'not mocked: ' + url.pathname });
  });
}
module.exports = { install, createState, jwt, SB };

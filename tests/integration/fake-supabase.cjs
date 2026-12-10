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
  };
  st.ts = () => st.fixedTs || new Date(Date.UTC(2026, 0, 1) + (++st.clock) * 1000).toISOString().replace('Z', '000+00:00');
  st.put = (user_id, r) => { const row = { user_id, id: r.id, kind: r.kind, data: r.data, updated_at: r.updated_at, deleted: !!r.deleted, ...(r.rev !== undefined ? { rev: r.rev } : {}), server_ts: st.ts() }; st.rows.set(user_id + '|' + r.id, row); return row; };
  // 邮件链接 / OAuth 回跳时地址栏里的参数
  st.tokenHash = (email, type) => { const u = st.users[email]; const ttl = st.tokenTtl; return new URLSearchParams({ access_token: jwt(u.id, email, ttl), refresh_token: 'rt-' + email, expires_in: String(ttl), expires_at: String(Math.floor(Date.now() / 1000) + ttl), token_type: 'bearer', ...(type && type !== 'bearer' ? { type } : {}) }).toString(); };
  st.rowsOf = uid => [...st.rows.values()].filter(r => r.user_id === uid);
  st.uploads = () => st.log.filter(x => x.method === 'POST' && x.path.startsWith('/rest/v1/items')).flatMap(x => x.body || []);
  return st;
}

// PostgREST 过滤（只实现本项目用到的写法）
function parseVal(v) { v = v.trim(); if (v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\"/g, '"'); return v; }
function cond(expr) { // server_ts.gt."x" / id.gt."y" / id.in.("a","b")
  const mi = /^([a-z_]+)\.in\.\((.*)\)$/s.exec(expr);
  if (mi) { const set = new Set(splitTop(mi[2]).map(parseVal)); return r => set.has(String(r[mi[1]])); }
  const m = /^([a-z_]+)\.(eq|gt|gte|lt|lte)\.(.*)$/s.exec(expr); if (!m) throw new Error('bad filter ' + expr);
  const [, col, op, raw] = m; const val = parseVal(raw);
  return r => { const a = String(r[col]); const c = a < val ? -1 : a > val ? 1 : 0; return op === 'eq' ? c === 0 : op === 'gt' ? c > 0 : op === 'gte' ? c >= 0 : op === 'lt' ? c < 0 : c <= 0; };
}
function splitTop(s) { const out = []; let d = 0, q = false, cur = ''; for (const ch of s) { if (ch === '"') q = !q; if (!q && ch === '(') d++; if (!q && ch === ')') d--; if (!q && d === 0 && ch === ',') { out.push(cur); cur = ''; } else cur += ch; } if (cur) out.push(cur); return out; }
function logic(s, op) { // or=(a,b) and(a,b)
  const inner = s.replace(/^\(/, '').replace(/\)$/, '');
  const parts = splitTop(inner).map(p => /^and\(/.test(p) ? logic(p.slice(3), 'and') : /^or\(/.test(p) ? logic(p.slice(2), 'or') : cond(p));
  return op === 'or' ? r => parts.some(f => f(r)) : r => parts.every(f => f(r));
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

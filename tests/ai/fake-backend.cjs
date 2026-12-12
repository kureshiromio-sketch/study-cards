// 给真实 Deno 运行的 ai-proxy（index.ts）用的假后端：
//   http://127.0.0.1:<端口1>  假 Supabase（/auth/v1/user、/rest/v1/rpc/ai_rate_hit|ai_key_get|ai_usage_begin|ai_usage_end）
//   https://127.0.0.1:<端口2> 假 AI 服务（OpenAI 兼容 /v1/chat/completions，流式），证书是临时自签名的
// 状态通过 GET /__state 读取。只用于测试，不能代替真实 Supabase 和真实 AI 服务。
const http = require('http'), https = require('https'), fs = require('fs');
const [sbPort, upPort, certDir] = [+process.argv[2], +process.argv[3], process.argv[4] || '/tmp'];
const KEY = 'sk-custom-DENO-secret-4242';
const GOOD = process.env.GOOD_TOKEN || 'good-token';
const st = { usage: 0, tokens: 0, limit: 2, upstream: [], rpc: [], inflight: {}, ended: 0, rate: {} };
const body = req => new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => r(b)); });
http.createServer(async (req, res) => {
  const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/__state') return send(200, st);
  if (req.url.startsWith('/auth/v1/user')) {
    const tok = (req.headers.authorization || '').replace('Bearer ', '');
    return tok === GOOD ? send(200, { id: 'u-deno', aud: 'authenticated', role: 'authenticated', email: 'a@test' }) : send(401, { msg: 'invalid JWT', code: 401 });
  }
  const m = /^\/rest\/v1\/rpc\/(\w+)/.exec(req.url);
  if (m) {
    const a = JSON.parse(await body(req) || '{}'); st.rpc.push([m[1], a.p_user, a.p_provider, req.headers.authorization === 'Bearer service-test' && req.headers.apikey === 'service-test' ? 'svc' : 'other:' + (req.headers.authorization || '').slice(0, 20)]);
    if (m[1] === 'ai_rate_hit') { st.rate[a.p_key] = (st.rate[a.p_key] || 0) + 1; return send(200, st.rate[a.p_key] <= a.p_limit); }
    if (m[1] === 'ai_key_get') return send(200, a.p_provider === 'openai' ? [{ key: KEY, base: null }] : a.p_provider === 'custom' ? [{ key: KEY, base: 'https://no-such-host-zzz.invalid/v1' }] : []);
    if (m[1] === 'ai_usage_begin') { if (st.usage >= st.limit) return send(200, [{ ok: false, reason: 'daily', requests: st.usage, tokens: st.tokens, daily_requests: st.limit, daily_tokens: 0, hour_requests: st.usage, hourly_requests: 400 }]); st.usage++; const res2 = 'res-' + st.usage; st.inflight[res2] = 1; return send(200, [{ ok: true, res: res2 }]); }
    if (m[1] === 'ai_usage_end') { st.ended++; if (st.inflight[a.p_res]) { delete st.inflight[a.p_res]; if (!a.p_ok) st.usage--; st.tokens += a.p_tokens || 0; } return send(200, true); }
  }
  send(404, {});
}).listen(sbPort, '127.0.0.1');
https.createServer({ key: fs.readFileSync(certDir + '/aikey.pem'), cert: fs.readFileSync(certDir + '/aicert.pem') }, async (req, res) => {
  const b = await body(req); st.upstream.push({ url: req.url, auth: req.headers.authorization, body: b });
  if (req.headers.authorization !== 'Bearer ' + KEY) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided: ' + (req.headers.authorization || '').slice(7) } })); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: {"choices":[{"delta":{"content":"流"}}]}\n\n');
  setTimeout(() => { res.write('data: {"choices":[{"delta":{"content":"式"}}],"usage":{"prompt_tokens":9,"completion_tokens":3,"total_tokens":12}}\n\ndata: [DONE]\n\n'); res.end(); }, 200);
}).listen(upPort, '127.0.0.1');
console.log('ready');

#!/usr/bin/env bash
# 用真实 Deno 运行部署用的 supabase/functions/ai-proxy/index.ts（含 npm:@supabase/supabase-js），对着假后端（tests/ai/fake-backend.cjs）验证：
# 登录核对、取密钥、流式转发、用量记录、上限、CORS、密钥不外泄。
# 用法：DENO=/path/to/deno bash tests/ai/deno-run.sh    （没有 Deno 时输出 NOT RUN 并以 0 退出由调用方决定）
# 注意：Supabase 后台的网关、真实 Vault、真实 AI 服务都不在本测试范围。
set -uo pipefail
DIR=$(cd "$(dirname "$0")/../.." && pwd)
DENO=${DENO:-$(command -v deno || true)}
export DENO_NO_UPDATE_CHECK=1
[ -f "$HOME/.ccr/ca-bundle.crt" ] && export DENO_CERT=${DENO_CERT:-$HOME/.ccr/ca-bundle.crt} # 云容器的代理证书（本地机器不需要）
if [ -z "$DENO" ]; then echo "NOT RUN  deno-run（没有 Deno）"; exit 0; fi
T=$(mktemp -d); trap 'kill $FB $DN 2>/dev/null; rm -rf "$T"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/aikey.pem" -out "$T/aicert.pem" -days 1 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1" 2>/dev/null
SB=18731; UP=18732; FN=8000 # Deno.serve 默认端口（index.ts 与线上一致，不另设端口）
# 先下载依赖（--unsafely-ignore-certificate-errors 会影响下载时的证书校验，所以分开）
node "$DIR/tools/build-ai-proxy.mjs" --test "$T/index.ts" >/dev/null || { echo "FAIL  D00  测试副本生成失败"; exit 1; }
"$DENO" cache "$T/index.ts" > "$T/cache.log" 2>&1 || { echo "FAIL  D00  依赖下载失败：$(tail -3 "$T/cache.log")"; exit 1; }
GOOD=$(node -e 'const b=o=>Buffer.from(JSON.stringify(o)).toString("base64url");console.log(b({alg:"ES256"})+"."+b({sub:"u-deno",role:"authenticated",exp:Math.floor(Date.now()/1000)+3600})+".c2ln")')
GOOD_TOKEN=$GOOD node "$DIR/tests/ai/fake-backend.cjs" $SB $UP "$T" > "$T/fb.log" 2>&1 & FB=$!
TEST_OPENAI_BASE=https://127.0.0.1:$UP/v1 SUPABASE_URL=http://127.0.0.1:$SB SUPABASE_SECRET_KEYS='{"default":"service-test"}' ALLOWED_ORIGINS=https://kureshiromio-sketch.github.io \
  "$DENO" run --allow-net --allow-env --allow-read --unsafely-ignore-certificate-errors=127.0.0.1 "$T/index.ts" > "$T/deno.log" 2>&1 & DN=$!
for i in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$FN/" && break; sleep 1; done
pass=0; fail=0
ok() { echo "PASS  $1  $2"; pass=$((pass+1)); }
no() { echo "FAIL  $1  $2"; fail=$((fail+1)); }
U=http://127.0.0.1:$FN/functions/v1/ai-proxy
O=https://kureshiromio-sketch.github.io
call() { curl -s -N -o "$T/out" -w '%{http_code}' -H "origin: $O" -H 'content-type: application/json' "$@"; }
c=$(call -X POST "$U/p/openai/chat/completions" -d '{"model":"m","stream":true,"messages":[]}'); [ "$c" = 401 ] && ok D01 "没登录：401 $(cat $T/out)" || no D01 "$c $(cat $T/out) $(tail -5 $T/deno.log)"
c=$(call -X POST -H "authorization: Bearer $GOOD" "$U/p/deepseek/chat/completions" -d '{"model":"m","messages":[]}'); grep -q no_key "$T/out" && [ "$c" = 400 ] && ok D02 "没设密钥：400" || no D02 "$c $(cat $T/out)"
c=$(call -X POST -H "authorization: Bearer $GOOD" "$U/p/openai/chat/completions" -d '{"model":"m","stream":true,"messages":[]}')
[ "$c" = 200 ] && grep -q '"total_tokens":12' "$T/out" && ok D03 "登录 + 有密钥：流式原样返回" || no D03 "$c $(cat $T/out) $(tail -5 $T/deno.log)"
sleep 1; S=$(curl -s http://127.0.0.1:$SB/__state)
echo "$S" | grep -q '"tokens":12' && ok D04 "用量写回：12 tokens" || no D04 "$S"
echo "$S" | grep -q 'Bearer sk-custom-DENO-secret-4242' && ok D05 "发给 AI 服务的是服务器端取出的密钥" || no D05 "$S"
call -X POST -H "authorization: Bearer $GOOD" "$U/p/openai/chat/completions" -d '{"model":"m","messages":[]}' >/dev/null
c=$(call -X POST -H "authorization: Bearer $GOOD" "$U/p/openai/chat/completions" -d '{"model":"m","messages":[]}'); grep -q '每日请求上限（2 次）' "$T/out" && [ "$c" = 429 ] && ok D06 "第 3 次超过上限 2：429" || no D06 "$c $(cat $T/out)"
c=$(curl -s -o "$T/out" -w '%{http_code}' -X OPTIONS -H "origin: https://evil.example" "$U/p/openai/chat/completions"); [ "$c" = 403 ] && ok D07 "别的网站预检 403" || no D07 "$c"
c=$(curl -s -D "$T/h" -o "$T/out" -w '%{http_code}' -X OPTIONS -H "origin: $O" -H 'access-control-request-headers: authorization,x-stainless-arch' "$U/anthropic/v1/messages"); grep -qi 'x-stainless-arch' "$T/h" && [ "$c" = 204 ] && ok D08 "App 来源预检 204" || no D08 "$c"
grep -q 'DENO-secret' "$T/deno.log" && no D09 "函数日志里出现密钥" || ok D09 "函数日志里没有密钥"
echo "$S" | grep -q "\"svc\"" && ! echo "$S" | grep -q "other:" && ok D10 "函数用服务端密钥（SUPABASE_SECRET_KEYS）调数据库函数" || no D10 "$S"
c=$(curl -s -o "$T/out" -w '%{http_code}' "$U/health"); [ "$c" = 200 ] && grep -q '"ok":true' "$T/out" && ok D11 "/health 不需要登录：$(cat $T/out)" || no D11 "$c $(cat $T/out)"
S=$(curl -s http://127.0.0.1:$SB/__state); echo "$S" | grep -q '"inflight":{}' && ok D12 "每个请求都结束记账（进行中记录清空）" || no D12 "$S"
# #53：生成的入口里注入的域名解析（真实 Deno.resolveDns）：不存在的域名算「没有记录」→ 502，不当作解析出错，也不调用上游
c=$(call -X POST -H "authorization: Bearer $GOOD" "$U/p/custom/chat/completions" -d '{"model":"m","messages":[]}'); grep -q '无法连接 AI 服务' "$T/out" && [ "$c" = 502 ] && ! grep -q 'dns failed' "$T/deno.log" && ok D13 "自定义地址域名不存在：502，按没有记录处理" || no D13 "$c $(cat $T/out) $(grep 'dns failed' $T/deno.log | head -2)"
echo "SUMMARY {\"PASS\":$pass,\"FAIL\":$fail}"
[ $fail -eq 0 ]

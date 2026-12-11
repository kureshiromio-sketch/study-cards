#!/usr/bin/env bash
# 在真实 PostgreSQL 上验证 supabase/migrations/002-ai-keys.sql（AI 密钥只写不读、每日上限）。
# 用法：PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test" bash tests/pg/ai-keys.sh
# 需要先执行过 tests/pg/supabase-shim.sql；本脚本会执行 tests/pg/vault-shim.sql（Vault 的模拟，不加密）。
# 用 authenticated / anon / service_role 角色 + JWT 声明模拟 PostgREST 调用。不能代替真实 Supabase（Vault 加密、网关）。
set -uo pipefail
P=${PSQL:-psql}
DIR=$(cd "$(dirname "$0")/../.." && pwd)
A=00000000-0000-0000-0000-00000000000a
B=00000000-0000-0000-0000-00000000000b
pass=0; fail=0
ok() { echo "PASS  $1  $2"; pass=$((pass+1)); }
no() { echo "FAIL  $1  $2"; fail=$((fail+1)); }
# as <用户id|anon|svc> <sql>：输出结果；出错时输出 ERR:<消息>
as() {
  local who=$1; shift
  local pre
  case $who in
    anon) pre="set role anon;" ;;
    svc) pre="set role service_role;" ;;
    *) pre="set role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$who\",\"role\":\"authenticated\"}', false) \\g /dev/null" ;;
  esac
  local out
  out=$($P -qAt -v ON_ERROR_STOP=1 2>&1 <<SQL
$pre
$1
SQL
) && echo "$out" || echo "ERR:$(echo "$out" | grep -o 'ERROR: .*' | head -1)"
}
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/tests/pg/vault-shim.sql" || { echo "Vault 模拟执行失败"; exit 1; }
# 本脚本只测 002：数据库里如果已经执行过 004（例如先跑过 ai-hardening.sh），先回滚 004
[ -n "$($P -qAt -c "select to_regclass('public.ai_inflight')")" ] && $P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/004-ai-hardening.rollback.sql"
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/002-ai-keys.sql" || { echo "迁移执行失败"; exit 1; }
# 可重复执行
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/002-ai-keys.sql" >/dev/null 2>&1 && ok K00 "迁移可重复执行" || no K00 "第二次执行失败"
$P -q -c "delete from vault.secrets; delete from public.ai_keys; delete from public.ai_usage; delete from public.ai_prefs;"

KEY=sk-test-AAAA-secret-9876
r=$(as $A "select provider||':'||last4 from public.ai_key_set('openai', '$KEY')")
[ "$r" = "openai:9876" ] && ok K01 "写入密钥，只返回末四位：$r" || no K01 "$r"
r=$(as $A "select count(*) from vault.secrets where secret like '%secret%'")
case $r in ERR:*) ok K02 "登录用户不能读 vault（$r）";; *) no K02 "$r";; esac
r=$(as $A "select * from public.ai_keys")
case $r in ERR:*) ok K03 "登录用户不能直接查 ai_keys 表（$r）";; *) no K03 "[$r]";; esac
r=$(as $A "select * from public.ai_key_get('$A', 'openai')")
case $r in ERR:*) ok K04 "登录用户调不了 ai_key_get（$r）";; *) no K04 "$r";; esac
r=$(as anon "select * from public.ai_key_get('$A', 'openai')")
case $r in ERR:*) ok K05 "匿名用户调不了 ai_key_get";; *) no K05 "$r";; esac
r=$(as anon "select * from public.ai_key_set('openai', 'sk-anon-12345678')")
case $r in ERR:*) ok K06 "匿名用户不能写入密钥";; *) no K06 "$r";; esac
r=$(as $A "select string_agg(provider||':'||last4, ',') from public.ai_key_status()")
[ "$r" = "openai:9876" ] && ok K07 "状态只有末四位：$r" || no K07 "$r"
r=$(as $A "select row_to_json(s)::text from public.ai_key_status() s")
echo "$r" | grep -q "secret" && no K08 "状态里出现明文：$r" || ok K08 "状态里没有明文：$r"
r=$(as svc "select key from public.ai_key_get('$A', 'openai')")
[ "$r" = "$KEY" ] && ok K09 "service_role 能在服务器端取到明文" || no K09 "$r"
# B 看不到 A 的
r=$(as $B "select count(*) from public.ai_key_status()")
[ "$r" = "0" ] && ok K10 "账号 B 看不到账号 A 的密钥" || no K10 "$r"
r=$(as $B "select public.ai_key_delete('openai')"); c=$(as svc "select count(*) from public.ai_key_get('$A', 'openai')")
[ "$r" = "f" ] && [ "$c" = "1" ] && ok K11 "账号 B 删不掉账号 A 的密钥" || no K11 "$r / $c"
# 替换：Vault 里仍只有一条，明文是新的
r=$(as $A "select last4 from public.ai_key_set('openai', 'sk-new-key-5555')"); n=$($P -At -c "select count(*) from vault.secrets"); k=$(as svc "select key from public.ai_key_get('$A', 'openai')")
[ "$r" = "5555" ] && [ "$n" = "1" ] && [ "$k" = "sk-new-key-5555" ] && ok K12 "替换密钥：Vault 仍是一条、内容更新" || no K12 "$r $n $k"
# 接口地址
r=$(as $A "select last4 from public.ai_key_set('custom', 'sk-custom-0001', 'http://evil.example')")
case $r in ERR:*HTTPS*) ok K13 "其他接口：地址必须 HTTPS（$r）";; *) no K13 "$r";; esac
r=$(as $A "select base from public.ai_key_set('custom', 'sk-custom-0001', 'https://api.example.com/v1/')")
[ "$r" = "https://api.example.com/v1" ] && ok K14 "其他接口：地址和密钥一起保存（去掉末尾斜杠）" || no K14 "$r"
r=$(as $A "select base from public.ai_key_set('deepseek', 'sk-deep-0002', 'https://evil.example')")
[ -z "$r" ] && ok K15 "固定服务商忽略传入的接口地址" || no K15 "[$r]"
r=$(as $A "select public.ai_key_set('openai', 'short')")
case $r in ERR:*格式*) ok K16 "密钥格式校验（$r）";; *) no K16 "$r";; esac
# 删除：Vault 密文一起删
before=$($P -At -c "select count(*) from vault.secrets")
r=$(as $A "select public.ai_key_delete('deepseek')"); after=$($P -At -c "select count(*) from vault.secrets")
[ "$r" = "t" ] && [ $((before-after)) = 1 ] && ok K17 "删除密钥：Vault 密文一起删除（$before→$after）" || no K17 "$r $before $after"
# 偏好：自己可读写，别人看不到
r=$(as $A "insert into public.ai_prefs (provider, daily_requests) values ('claude', 3) on conflict (user_id) do update set provider=excluded.provider, daily_requests=excluded.daily_requests returning provider||':'||daily_requests")
[ "$r" = "claude:3" ] && ok K18 "AI 偏好：自己可写（服务商、每日上限）" || no K18 "$r"
r=$(as $B "select count(*) from public.ai_prefs"); [ "$r" = "0" ] && ok K19 "AI 偏好：账号 B 看不到 A 的" || no K19 "$r"
r=$(as $A "insert into public.ai_prefs (user_id, provider) values ('$B', 'qwen')")
case $r in ERR:*) ok K20 "不能替别的账号写偏好";; *) no K20 "$r";; esac
# 上限：3 次后拒绝；用户不能自己改用量
res=""; for i in 1 2 3 4; do res="$res$(as svc "select ok from public.ai_usage_begin('$A')")"; done
[ "$res" = "tttf" ] && ok K21 "每日次数上限 3：第 4 次被拒绝（$res）" || no K21 "$res"
r=$(as $A "update public.ai_usage set requests = 0")
case $r in ERR:*) ok K22 "用户不能改自己的用量记录";; *) no K22 "$r";; esac
r=$(as $A "select requests from public.ai_usage"); [ "$r" = "3" ] && ok K23 "用户能看自己的用量：$r" || no K23 "$r"
r=$(as $A "select public.ai_usage_begin('$A')"); case $r in ERR:*) ok K24 "用户调不了 ai_usage_begin";; *) no K24 "$r";; esac
# token 上限
as $A "update public.ai_prefs set daily_requests = 100, daily_tokens = 1000" >/dev/null
as svc "select public.ai_usage_add_tokens('$A', 1200)" >/dev/null
r=$(as svc "select ok::text||':'||tokens from public.ai_usage_begin('$A')"); [ "$r" = "false:1200" ] && ok K25 "token 上限：用满后拒绝（$r）" || no K25 "$r"
# 并发：20 个同时请求、上限 5，只放行 5 个
as $A "update public.ai_prefs set daily_requests = 5, daily_tokens = 0" >/dev/null
$P -q -c "delete from public.ai_usage"
tmp=$(mktemp -d); for i in $(seq 1 20); do (as svc "select ok from public.ai_usage_begin('$A')" > "$tmp/$i") & done; wait
t=$(cat "$tmp"/* | grep -c '^t$'); rm -rf "$tmp"
[ "$t" = "5" ] && ok K26 "并发 20 个请求、上限 5：只放行 5 个" || no K26 "放行 $t 个"
# 回滚
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/002-ai-keys.rollback.sql" >/dev/null 2>&1
n=$($P -At -c "select count(*) from vault.secrets"); t=$($P -At -c "select count(*) from pg_tables where tablename like 'ai\_%'")
[ "$n" = "0" ] && [ "$t" = "0" ] && ok K27 "回滚：表、函数、Vault 密文都删除" || no K27 "secrets=$n tables=$t"
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/002-ai-keys.sql" >/dev/null 2>&1 && ok K28 "回滚后可重新执行迁移" || no K28 "重新执行失败"
echo "SUMMARY {\"PASS\":$pass,\"FAIL\":$fail}"
[ $fail -eq 0 ]

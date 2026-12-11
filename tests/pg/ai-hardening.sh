#!/usr/bin/env bash
# 在真实 PostgreSQL 上验证 supabase/migrations/004-ai-hardening.sql（每小时/每日上限、失败退还、并发上限、限流、地址校验、翻译额度、回滚）。
# 用法：PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test" bash tests/pg/ai-hardening.sh
# 前提：已执行 tests/pg/supabase-shim.sql；本脚本先执行 vault-shim.sql、002、004。不能代替真实 Supabase。
set -uo pipefail
P=${PSQL:-psql}
DIR=$(cd "$(dirname "$0")/../.." && pwd)
A=00000000-0000-0000-0000-00000000000a
B=00000000-0000-0000-0000-00000000000b
pass=0; fail=0
ok() { echo "PASS  $1  $2"; pass=$((pass+1)); }
no() { echo "FAIL  $1  $2"; fail=$((fail+1)); }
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
q() { $P -qAt -c "$1"; }
run() { $P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$1"; }
run "$DIR/tests/pg/vault-shim.sql" || { echo "Vault 模拟执行失败"; exit 1; }
# 数据库里已经有 004（例如本脚本刚跑过一遍）：先回滚，再从 002 开始。002 不能直接盖在 004 上（ai_key_status 的返回列不同，会报错且不改动任何东西）
[ -n "$($P -qAt -c "select to_regclass('public.ai_inflight')")" ] && run "$DIR/supabase/migrations/004-ai-hardening.rollback.sql"
run "$DIR/supabase/migrations/002-ai-keys.sql" || { echo "002 执行失败"; exit 1; }
$P -q -c "delete from public.ai_prefs; insert into public.ai_prefs (user_id, daily_requests) values ('$B', 200), ('$A', 50);" >/dev/null
run "$DIR/supabase/migrations/004-ai-hardening.sql" || { echo "004 执行失败"; exit 1; }
run "$DIR/supabase/migrations/004-ai-hardening.sql" >/dev/null 2>&1 && ok H00 "004 可重复执行" || no H00 "第二次执行失败"

r=$($P -qAt -c "select (select daily_requests from public.ai_prefs where user_id='$B')||','||(select daily_requests from public.ai_prefs where user_id='$A')||','||(select hourly_requests from public.ai_prefs where user_id='$A')")
[ "$r" = "2000,50,400" ] && ok H01 "旧默认 200 改为 2000，用户自设的 50 保留，每小时默认 400：$r" || no H01 "$r"

reset() { $P -q -c "delete from public.ai_usage; delete from public.ai_usage_hour; delete from public.ai_inflight; delete from public.ai_rate; delete from public.ai_prefs;" >/dev/null; }
reset
r=$(as svc "select ok||','||requests||','||hour_requests||','||daily_requests||','||hourly_requests||','||(res is not null) from public.ai_usage_begin('$A', 4)")
[ "$r" = "true,1,1,2000,400,true" ] && ok H02 "占用一次：当天 1、本小时 1，默认上限 2000/400，返回进行中编号：$r" || no H02 "$r"
res=$(q "select id from public.ai_inflight where user_id='$A' limit 1")
r=$(as svc "select public.ai_usage_end('$A', '$res', false, 0)"); c=$(q "select (select requests from public.ai_usage where user_id='$A')||','||(select requests from public.ai_usage_hour where user_id='$A')")
[ "$r" = "t" ] && [ "$c" = "0,0" ] && ok H03 "失败时退还：当天和本小时都回到 0" || no H03 "$r / $c"
r=$(as svc "select public.ai_usage_end('$A', '$res', false, 0)"); c=$(q "select requests from public.ai_usage where user_id='$A'")
[ "$r" = "f" ] && [ "$c" = "0" ] && ok H04 "同一编号重复结束：不重复退还（不会变成负数）" || no H04 "$r / $c"
res=$(as svc "select res from public.ai_usage_begin('$A', 4)")
r=$(as svc "select public.ai_usage_end('$A', '$res', true, 123)"); c=$(q "select requests||','||tokens from public.ai_usage where user_id='$A'")
[ "$c" = "1,123" ] && ok H05 "成功：计 1 次并累计 token：$c" || no H05 "$r / $c"
r=$(as svc "select public.ai_usage_end('$B', '$res', false, 0)"); c=$(q "select requests from public.ai_usage where user_id='$A'")
[ "$r" = "f" ] && [ "$c" = "1" ] && ok H06 "别的账号拿到编号也退不了 A 的次数" || no H06 "$r / $c"

reset; $P -q -c "insert into public.ai_prefs (user_id, hourly_requests, daily_requests) values ('$A', 3, 2000)" >/dev/null
for i in 1 2 3; do as svc "select 1 from public.ai_usage_begin('$A', 0)" >/dev/null; done
r=$(as svc "select ok||','||reason||','||hour_requests from public.ai_usage_begin('$A', 0)")
[ "$r" = "false,hourly,3" ] && ok H07 "每小时上限 3：第 4 次拒绝，原因 hourly" || no H07 "$r"
reset; $P -q -c "insert into public.ai_prefs (user_id, hourly_requests, daily_requests) values ('$A', 400, 2)" >/dev/null
for i in 1 2; do as svc "select 1 from public.ai_usage_begin('$A', 0)" >/dev/null; done
r=$(as svc "select ok||','||reason from public.ai_usage_begin('$A', 0)")
[ "$r" = "false,daily" ] && ok H08 "每日上限 2：第 3 次拒绝，原因 daily" || no H08 "$r"
reset; $P -q -c "insert into public.ai_prefs (user_id, daily_tokens) values ('$A', 100); insert into public.ai_usage values ('$A', public.ai_today(), 1, 100)" >/dev/null
r=$(as svc "select ok||','||reason from public.ai_usage_begin('$A', 0)")
[ "$r" = "false,tokens" ] && ok H09 "token 用满后拒绝，原因 tokens" || no H09 "$r"

reset
as svc "select 1 from public.ai_usage_begin('$A', 2)" >/dev/null; as svc "select 1 from public.ai_usage_begin('$A', 2)" >/dev/null
r=$(as svc "select ok||','||reason from public.ai_usage_begin('$A', 2)")
c=$(q "select requests from public.ai_usage where user_id='$A'")
[ "$r" = "false,busy" ] && [ "$c" = "2" ] && ok H10 "同时进行中 2 个：第 3 个拒绝（busy），不计次" || no H10 "$r / $c"
$P -q -c "update public.ai_inflight set started_at = now() - interval '201 seconds' where user_id='$A'" >/dev/null
r=$(as svc "select ok from public.ai_usage_begin('$A', 2)")
[ "$r" = "t" ] && ok H11 "超过 200 秒的进行中记录视为已结束" || no H11 "$r"

# 并发：20 个连接同时占用，每小时上限 5 → 正好 5 个成功
reset; $P -q -c "insert into public.ai_prefs (user_id, hourly_requests) values ('$A', 5)" >/dev/null
tmp=$(mktemp -d)
for i in $(seq 1 20); do ( as svc "select ok from public.ai_usage_begin('$A', 0)" > "$tmp/$i" ) & done; wait
okn=$(cat "$tmp"/* | grep -c '^t$'); c=$(q "select requests from public.ai_usage_hour where user_id='$A'")
[ "$okn" = "5" ] && [ "$c" = "5" ] && ok H12 "20 个并发请求、上限 5：正好 5 个成功，计数 5" || no H12 "成功 $okn，计数 $c"
# 并发结束：同一编号 10 个连接同时退还 → 只退一次
reset; res=$(as svc "select res from public.ai_usage_begin('$A', 4)")
for i in $(seq 1 10); do ( as svc "select public.ai_usage_end('$A', '$res', false, 0)" > "$tmp/e$i" ) & done; wait
tn=$(cat "$tmp"/e* | grep -c '^t$'); c=$(q "select requests from public.ai_usage where user_id='$A'")
[ "$tn" = "1" ] && [ "$c" = "0" ] && ok H13 "同一编号并发退还 10 次：只生效 1 次" || no H13 "生效 $tn，计数 $c"
rm -rf "$tmp"

for f in "ai_usage_begin('$A', 0)" "ai_usage_end('$A', gen_random_uuid(), false, 0)" "ai_rate_hit('x', 1, 60)" "ai_translate_use('$A', 10)"; do
  r1=$(as $A "select * from public.$f"); r2=$(as anon "select * from public.$f")
  case "$r1$r2" in ERR:*ERR:*) ok H14 "登录用户和匿名用户都调不了 ${f%%(*}";; *) no H14 "${f%%(*}: $r1 / $r2";; esac
done
r=$(as $A "insert into public.ai_inflight (user_id, day, hour) values ('$A', current_date, now())")
case $r in ERR:*) ok H15 "登录用户不能直接写进行中记录";; *) no H15 "$r";; esac
r=$(as $A "select count(*) from public.ai_rate")
case $r in ERR:*) ok H15 "登录用户不能读限流表";; *) no H15 "$r";; esac

reset; as svc "select 1 from public.ai_usage_begin('$A', 0)" >/dev/null; as svc "select 1 from public.ai_usage_begin('$B', 0)" >/dev/null
r=$(as $A "select count(*)||','||min(requests) from public.ai_usage_hour")
[ "$r" = "1,1" ] && ok H16 "每小时用量：账号只看得到自己的一行" || no H16 "$r"
r=$(as $A "select day_requests||','||hour_requests from public.ai_usage_now()")
[ "$r" = "1,1" ] && ok H17 "ai_usage_now 返回自己的当天/本小时用量：$r" || no H17 "$r"
r=$(as anon "select * from public.ai_usage_now()")
case $r in ERR:*) ok H17 "匿名用户调不了 ai_usage_now";; *) no H17 "$r";; esac

r=$(as svc "select string_agg(public.ai_rate_hit('ip:1', 3, 60)::text, ',') from generate_series(1,4)")
r2=$(as svc "select public.ai_rate_hit('ip:2', 3, 60)")
[ "$r" = "true,true,true,false" ] && [ "$r2" = "t" ] && ok H18 "限流 3 次/分钟：第 4 次 false；其他键不受影响" || no H18 "$r / $r2"

reset
r=$(as svc "select ok||','||chars from public.ai_translate_use('$A', 150000)"); r2=$(as svc "select ok||','||chars from public.ai_translate_use('$A', 60000)")
r3=$(as svc "select ok||','||chars from public.ai_translate_use('$A', -150000)")
[ "$r" = "true,150000" ] && [ "$r2" = "false,150000" ] && [ "$r3" = "true,0" ] && ok H19 "翻译每日 20 万字符：超出拒绝、失败退还" || no H19 "$r / $r2 / $r3"
# 所有账号合计每日 50 万字符（项目自己的翻译密钥，防止批量注册账号刷用量）
reset; C3=00000000-0000-0000-0000-00000000000c; D4=00000000-0000-0000-0000-00000000000d
$P -q -c "insert into auth.users values ('$C3', 'c@test'), ('$D4', 'd@test') on conflict do nothing" >/dev/null
r=$(as svc "select ok from public.ai_translate_use('$A', 200000)")$(as svc "select ok from public.ai_translate_use('$B', 200000)")$(as svc "select ok from public.ai_translate_use('$C3', 90000)")
r2=$(as svc "select ok||','||reason||','||chars from public.ai_translate_use('$D4', 20000)"); r3=$(as svc "select ok||','||chars from public.ai_translate_use('$D4', 10000)")
r4=$(as svc "select ok||','||reason from public.ai_translate_use('$A', 1)"); as svc "select 1 from public.ai_translate_use('$B', -200000)" >/dev/null; r5=$(as svc "select ok||','||chars from public.ai_translate_use('$D4', 20000)")
[ "$r" = "ttt" ] && [ "$r2" = "false,total,0" ] && [ "$r3" = "true,10000" ] && [ "$r4" = "false,account" ] && [ "$r5" = "true,30000" ] && ok H28 "翻译合计每日 50 万字符：三个账号用到 49 万后，第四个账号超出合计的请求被拒（total）、没超的照常；账号上限仍单独生效（account）；别的账号退还后又可用" || no H28 "$r / $r2 / $r3 / $r4 / $r5"
$P -q -c "delete from public.ai_usage where user_id in ('$C3', '$D4'); delete from auth.users where id in ('$C3', '$D4')" >/dev/null

bad=0
for u in "http://api.example.com/v1" "https://10.0.0.1/v1" "https://127.0.0.1" "https://localhost/v1" "https://metadata.google.internal/v1" "https://user:pw@api.example.com/v1" "https://api.example.com:8080/v1" "https://printer.local/v1" "https://[::1]/v1" "https://intranet/v1" "https://api.example.com/v1?x=1"; do
  r=$(as $A "select base from public.ai_key_set('custom', 'sk-custom-12345678', '$u')")
  case $r in ERR:*) ;; *) bad=1; echo "  未拒绝：$u → $r";; esac
done
[ $bad = 0 ] && ok H20 "自定义地址：http、IP、localhost、.internal、.local、带用户名、非 443 端口、带查询参数一律拒绝" || no H20 "见上"
r=$(as $A "select base from public.ai_key_set('custom', 'sk-custom-12345678', 'https://api.example.com:443/v1/')")
r2=$(as $A "select base from public.ai_key_set('custom', 'sk-custom-12345678', 'https://openrouter.ai/api/v1')")
[ "$r" = "https://api.example.com:443/v1" ] && [ "$r2" = "https://openrouter.ai/api/v1" ] && ok H21 "合法的第三方 HTTPS 地址照常保存" || no H21 "$r / $r2"

r=$(as $A "select provider||':'||last4||':'||key_len from public.ai_key_status() where provider='custom'")
[ "$r" = "custom:5678:18" ] && ok H25 "密钥状态带长度（18），不带内容：$r" || no H25 "$r"
r=$(as svc "select ok||','||daily_requests||','||requests from public.ai_usage_begin(p_user => '$A')")
case $r in true,2000,*) ok H22 "兼容旧版函数：只传 p_user 也能占用（返回列和 002 兼容）：$r";; *) no H22 "$r";; esac

# 小时计数不会一直累积：进入新的一小时时删掉两天前的，近两天的保留
reset; $P -q -c "insert into public.ai_usage_hour (user_id, hour, requests) values ('$A', date_trunc('hour', now()) - interval '72 hours', 5), ('$A', date_trunc('hour', now()) - interval '1 hour', 7), ('$B', date_trunc('hour', now()) - interval '72 hours', 9)" >/dev/null
as svc "select 1 from public.ai_usage_begin('$A', 4)" >/dev/null
r=$(q "select string_agg(requests::text, ',' order by hour) from public.ai_usage_hour where user_id='$A'"); r2=$(q "select count(*) from public.ai_usage_hour where user_id='$B'")
[ "$r" = "7,1" ] && [ "$r2" = "1" ] && ok H26 "进入新的一小时：本账号两天前的小时计数被清掉，上一小时的保留，别的账号的不动：$r" || no H26 "$r / $r2"

# 回滚：执行 rollback 后重新执行 002，旧函数可用；再重新执行 004 恢复
run "$DIR/supabase/migrations/004-ai-hardening.rollback.sql" >/dev/null && run "$DIR/supabase/migrations/002-ai-keys.sql" >/dev/null
r=$(as svc "select ok from public.ai_usage_begin('$A')"); k=$(q "select count(*) from public.ai_keys")
c=$($P -qAt -c "select count(*) from information_schema.columns where table_name='ai_prefs' and column_name='hourly_requests'")
[ "$r" = "t" ] && [ "$c" = "0" ] && [ "$k" != "0" ] && ok H23 "回滚 + 重新执行 002：恢复 002 函数，已保存的密钥还在（$k 条）" || no H23 "$r / $c / $k"
run "$DIR/supabase/migrations/004-ai-hardening.sql" >/dev/null && ok H24 "回滚后可再次执行 004" || no H24 "失败"
r=$(q "select string_agg(provider||':'||coalesce(key_len::text, 'null'), ',' order by provider) from public.ai_keys where user_id='$A'")
[ "$r" = "custom:18" ] && ok H27 "004 之前保存的密钥（没有长度）：执行 004 时补上实际长度：$r" || no H27 "$r"

echo "共 $((pass+fail)) 项：PASS $pass / FAIL $fail"
[ $fail = 0 ]

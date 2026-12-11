#!/usr/bin/env bash
# 在真实 PostgreSQL 上验证 supabase/migrations/003-learn-gen.sql（知万物 AI 生成：资料、任务、租约、结果写入 items）。
# 用法：PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test" bash tests/pg/learn-gen.sh
# 需要先执行过 tests/pg/supabase-shim.sql、supabase-setup.sql；本脚本会执行 002（含 vault 模拟）和 003。
# 用 authenticated / anon / service_role 角色 + JWT 声明模拟 PostgREST 调用。不能代替真实 Supabase（网关、Edge Function）。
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
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/tests/pg/vault-shim.sql" >/dev/null || { echo "Vault 模拟执行失败"; exit 1; }
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/002-ai-keys.sql" >/dev/null || { echo "迁移 002 执行失败"; exit 1; }
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/003-learn-gen.sql" || { echo "迁移 003 执行失败"; exit 1; }
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/003-learn-gen.sql" >/dev/null 2>&1 && ok G00 "迁移 003 可重复执行" || no G00 "第二次执行失败"
$P -q -c "delete from public.lg_jobs; delete from public.lg_sources; delete from public.items; delete from public.ai_usage;"

# 资料：用户只能读写自己的
r=$(as $A "insert into public.lg_sources (project_id, name, text, chars) values ('lp-1', 'a.txt', '甲段落', 3) returning user_id")
[ "$r" = "$A" ] && ok G01 "登录用户上传资料，user_id 自动为本人" || no G01 "$r"
r=$(as $A "insert into public.lg_sources (user_id, project_id, name, text, chars) values ('$B', 'lp-1', 'x', 'x', 1)")
case $r in ERR:*) ok G02 "不能以别人的身份上传（$r）";; *) no G02 "$r";; esac
r=$(as $B "select count(*) from public.lg_sources")
[ "$r" = "0" ] && ok G03 "账号 B 看不到 A 的资料" || no G03 "$r"
r=$(as anon "select count(*) from public.lg_sources")
case $r in ERR:*) ok G04 "匿名不能读资料";; *) no G04 "$r";; esac
r=$(as $A "select name from public.lg_sources_get('$A', 'lp-1')")
case $r in ERR:*) ok G05 "登录用户调不了 service_role 专用函数（$r）";; *) no G05 "$r";; esac
r=$(as svc "select name||':'||chars from public.lg_sources_get('$A', 'lp-1')")
[ "$r" = "a.txt:3" ] && ok G06 "service_role 读到资料" || no G06 "$r"

# 任务：只能经函数建；同项目只能有一个未结束的
r=$(as svc "select phase||'/'||status from public.lg_job_create('$A', 'lp-1', '{\"lang\":\"zh\"}')")
[ "$r" = "outline/running" ] && ok G07 "建任务：outline/running" || no G07 "$r"
JOB=$($P -At -c "select id from public.lg_jobs where user_id='$A'")
r=$(as svc "select id from public.lg_job_create('$A', 'lp-1', '{}')")
case $r in ERR:*55006*|ERR:*正在进行*) ok G08 "同项目第二个任务被拒绝（$r）";; *) no G08 "$r";; esac
r=$(as $A "insert into public.lg_jobs (user_id, project_id) values ('$A', 'lp-2')")
case $r in ERR:*) ok G09 "登录用户不能直接写 lg_jobs";; *) no G09 "$r";; esac
r=$(as $A "select status from public.lg_jobs where id='$JOB'")
[ "$r" = "running" ] && ok G10 "登录用户能读自己的任务状态" || no G10 "$r"
r=$(as $B "select count(*) from public.lg_jobs")
[ "$r" = "0" ] && ok G11 "账号 B 看不到 A 的任务" || no G11 "$r"
r=$(as $A "update public.lg_jobs set status='done' where id='$JOB' returning status")
case $r in ERR:*) ok G12 "登录用户不能改任务（$r）";; *) no G12 "$r";; esac

# 段落：只有 service_role
r=$(as svc "select public.lg_segments_put('$JOB', '[{\"idx\":0,\"name\":\"a.txt\",\"text\":\"甲\"},{\"idx\":1,\"name\":\"a.txt\",\"text\":\"乙\"}]')")
[ "$r" = "2" ] && ok G13 "写入 2 段" || no G13 "$r"
r=$(as $A "select count(*) from public.lg_segments")
case $r in ERR:*) ok G14 "登录用户读不到段落";; *) no G14 "$r";; esac
as svc "select public.lg_segment_outline('$JOB', 0, '- 要点')" >/dev/null
r=$(as svc "select string_agg(coalesce(outline,'∅'), ',' order by idx) from public.lg_segments_get('$JOB')")
[ "$r" = "- 要点,∅" ] && ok G15 "提纲按段写入、按序读出" || no G15 "$r"

# 租约：原子占用；占用中别人拿不到；过期后能拿到；更新可释放
r=$(as svc "select (public.lg_job_claim('$JOB', 60)).id")
[ "$r" = "$JOB" ] && ok G16 "第一次占用成功" || no G16 "$r"
r=$(as svc "select coalesce((public.lg_job_claim('$JOB', 60)).id::text, 'null')")
[ "$r" = "null" ] && ok G17 "租约未到期：第二次占不到" || no G17 "$r"
# 并发：两个连接同时 claim，只有一个拿到
as svc "select public.lg_job_update('$JOB', '{}', true)" >/dev/null
( as svc "select pg_sleep(0.2); select coalesce((public.lg_job_claim('$JOB', 60)).id::text, 'null')" > /tmp/lg-claim1.txt ) &
( as svc "select pg_sleep(0.2); select coalesce((public.lg_job_claim('$JOB', 60)).id::text, 'null')" > /tmp/lg-claim2.txt ) &
wait
c1=$(tail -1 /tmp/lg-claim1.txt); c2=$(tail -1 /tmp/lg-claim2.txt)
{ [ "$c1" = "$JOB" ] && [ "$c2" = "null" ]; } || { [ "$c2" = "$JOB" ] && [ "$c1" = "null" ]; } && ok G18 "两个连接同时占用：只有一个成功（$c1 / $c2）" || no G18 "$c1 / $c2"
$P -q -c "update public.lg_jobs set lease_until = now() - interval '1 second' where id='$JOB'"
r=$(as svc "select (public.lg_job_claim('$JOB', 60)).id")
[ "$r" = "$JOB" ] && ok G19 "租约过期后能重新占用" || no G19 "$r"
r=$(as svc "select coalesce(lease_until::text,'null')||'/'||phase||'/'||status||'/'||coalesce(error,'∅')||'/'||requests from public.lg_job_update('$JOB', '{\"phase\":\"chapters\",\"status\":\"waiting\",\"error\":\"出错\",\"addRequests\":2,\"addTokens\":30,\"progress\":{\"done\":1}}', true)")
[ "$r" = "null/chapters/waiting/出错/2" ] && ok G20 "lg_job_update：改阶段/状态/错误、累加用量、释放租约" || no G20 "$r"
r=$(as svc "select coalesce(error,'∅')||'/'||tokens from public.lg_job_update('$JOB', '{\"error\":\"\"}', false)")
[ "$r" = "∅/30" ] && ok G21 "error 传空串 = 清空；没传的字段不动" || no G21 "$r"
r=$(as svc "select coalesce((public.lg_job_claim('$JOB', 60)).id::text, 'null')")
[ "$r" = "null" ] && ok G22 "非 running 的任务占不到" || no G22 "$r"
r=$(as svc "select status from public.lg_job_update('$JOB', '{\"status\":\"bogus\"}', false)")
case $r in ERR:*) ok G23 "非法状态被 check 约束拒绝";; *) no G23 "$r";; esac

# 结果写入 items：用户在 App 里看得到；版本按服务器时间；再写覆盖
as $A "insert into public.items (id, kind, data, updated_at) values ('lp-1', 'lp', '{\"name\":\"p\"}', 1000)" >/dev/null
r=$(as svc "select public.lg_items_put('$A', '[{\"id\":\"lc_lp-1_g1\",\"kind\":\"lc\",\"data\":{\"projectId\":\"lp-1\",\"title\":\"第一章\"}}]')")
[ "$r" = "1" ] && ok G24 "lg_items_put 写入 1 条" || no G24 "$r"
r=$(as $A "select kind||':'||(data->>'title')||':'||(updated_at > 1700000000000)::text from public.items where id='lc_lp-1_g1'")
[ "$r" = "lc:第一章:true" ] && ok G25 "用户按 RLS 读到生成的章节，updated_at 为服务器毫秒" || no G25 "$r"
r=$(as $B "select count(*) from public.items where id='lc_lp-1_g1'")
[ "$r" = "0" ] && ok G26 "账号 B 看不到 A 的生成结果" || no G26 "$r"
as svc "select public.lg_items_put('$A', '[{\"id\":\"lc_lp-1_g1\",\"kind\":\"lc\",\"data\":{\"projectId\":\"lp-1\",\"title\":\"改过\"}}]')" >/dev/null
r=$(as $A "select data->>'title' from public.items where id='lc_lp-1_g1'")
[ "$r" = "改过" ] && ok G27 "再次写入覆盖（服务器时间更新）" || no G27 "$r"
r=$(as svc "select string_agg(id, ',' order by id) from public.lg_items_get('$A', 'lp-1')")
[ "$r" = "lc_lp-1_g1,lp-1" ] && ok G28 "lg_items_get 返回项目和它的章节" || no G28 "$r"
as $A "update public.items set deleted = true where id='lc_lp-1_g1'" >/dev/null
r=$(as svc "select string_agg(id, ',') from public.lg_items_get('$A', 'lp-1')")
[ "$r" = "lp-1" ] && ok G29 "用户删掉的章节不再返回" || no G29 "$r"
r=$(as $A "select public.lg_items_put('$A', '[]')")
case $r in ERR:*) ok G30 "登录用户调不了 lg_items_put";; *) no G30 "$r";; esac
r=$(as svc "select (public.lg_job_latest('$A', 'lp-1')).id")
[ "$r" = "$JOB" ] && ok G31 "lg_job_latest" || no G31 "$r"
r=$(as svc "select provider from public.lg_ai_prefs('$A')")
[ "$r" = "openai" ] && ok G32 "lg_ai_prefs 没记录时给默认值" || no G32 "$r"

# 和 001 版本保护一起：服务器写入比客户端旧版本新 → 正常；之后客户端更新的版本更新 → 也正常
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/001-items-version-guard.sql" >/dev/null
as svc "select public.lg_items_put('$A', '[{\"id\":\"lk_lp-1_k1\",\"kind\":\"lk\",\"data\":{\"projectId\":\"lp-1\",\"title\":\"点\",\"body\":\"\"}}]')" >/dev/null
r=$(as $A "select data->>'body' from public.items where id='lk_lp-1_k1'")
[ "$r" = "" ] && ok G33 "001 在时：服务器写入正常" || no G33 "$r"
as svc "select pg_sleep(0.01); select public.lg_items_put('$A', '[{\"id\":\"lk_lp-1_k1\",\"kind\":\"lk\",\"data\":{\"projectId\":\"lp-1\",\"title\":\"点\",\"body\":\"讲解\"}}]')" >/dev/null
r=$(as $A "select data->>'body' from public.items where id='lk_lp-1_k1'")
[ "$r" = "讲解" ] && ok G34 "001 在时：服务器再次写入（更新的时间）覆盖" || no G34 "$r"
$P -q -v ON_ERROR_STOP=1 -f "$DIR/supabase/migrations/001-items-version-guard.rollback.sql" >/dev/null

# 回滚：表和函数删掉，items 不动
$P -q -v ON_ERROR_STOP=1 -f "$DIR/supabase/migrations/003-learn-gen.rollback.sql" >/dev/null && ok G35 "回滚脚本执行成功" || no G35 "回滚失败"
r=$($P -At -c "select count(*) from pg_proc where proname like 'lg\\_%'")
[ "$r" = "0" ] && ok G36 "回滚后没有 lg_ 函数" || no G36 "$r"
r=$(as $A "select count(*) from public.items where id in ('lp-1','lk_lp-1_k1')")
[ "$r" = "2" ] && ok G37 "回滚后 items 里的内容保留" || no G37 "$r"
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/003-learn-gen.sql" >/dev/null && ok G38 "回滚后可以重新执行 003" || no G38 "重新执行失败"
$P -q -c "delete from public.lg_jobs; delete from public.lg_sources; delete from public.items;"
echo "SUMMARY {\"total\":$((pass+fail)),\"PASS\":$pass,\"FAIL\":$fail}"
[ $fail = 0 ]

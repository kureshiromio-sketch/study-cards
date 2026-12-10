#!/usr/bin/env bash
# R17-06 在真实 PostgreSQL 上复现并验证：server_ts = now()（事务开始时间），事务早开始、晚提交的记录，时间戳会落在已推进的游标之前。
# 断言（不成立就非零退出）：旧算法（server_ts > 游标）漏掉 x-late —— 证明复现前提成立；新算法（回退 120 秒重放）拉到 x-late。
# 用法：PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test" bash tests/pg/r06-late-commit.sh
set -euo pipefail
P=${PSQL:-psql}
U=00000000-0000-0000-0000-00000000000a
echo "PostgreSQL 服务端版本：$($P -At -c 'select version()')"
$P -q -v ON_ERROR_STOP=1 -c "delete from public.items where kind='r06'"
# 事务 T1：先开始（server_ts=now()=t1），3 秒后才提交
( $P -q -v ON_ERROR_STOP=1 -c "begin; insert into public.items(user_id,id,kind,data,updated_at) values ('$U','x-late','r06','{}',1); select pg_sleep(3); commit;" >/dev/null ) & T1=$!
sleep 1
# 事务 T2：后开始、马上提交（server_ts=t2>t1）
$P -q -v ON_ERROR_STOP=1 -c "insert into public.items(user_id,id,kind,data,updated_at) values ('$U','y-early','r06','{}',1)"
# 客户端第一次拉取（T1 还没提交，看不到 x），游标推进到 y 的 server_ts
FIRST=$($P -At -c "select coalesce(string_agg(id, ','), '') from public.items where kind='r06'")
CUR=$($P -At -c "select max(server_ts) from public.items where kind='r06'")
echo "第一次拉取看到：$FIRST；游标=$CUR"
wait $T1
echo "T1 提交后，x 的 server_ts=$($P -At -c "select server_ts from public.items where id='x-late'")"
OLD=$($P -At -c "select coalesce(string_agg(id, ','), '') from public.items where kind='r06' and server_ts > '$CUR'")
NEW=$($P -At -c "select coalesce(string_agg(id, ',' order by server_ts, id), '') from public.items where kind='r06' and server_ts >= timestamptz '$CUR' - interval '120 seconds'")
echo "按旧算法（server_ts > 游标）第二次拉取：[$OLD]"
echo "按新算法（server_ts >= 游标 - 120 秒，重放窗口）：[$NEW]"
$P -q -c "delete from public.items where kind='r06'"
fail=0
if [ "$FIRST" = "y-early" ] && [[ ",$OLD," != *",x-late,"* ]]; then echo "PASS  复现前提成立：第一次只看到 y-early，旧算法第二次拉取漏掉 x-late"; else echo "FAIL  复现前提不成立（first=[$FIRST] old=[$OLD]）"; fail=1; fi
if [[ ",$NEW," == *",x-late,"* ]]; then echo "PASS  新算法补拉到 x-late"; else echo "FAIL  新算法没有拉到 x-late（new=[$NEW]）"; fail=1; fi
echo "SUMMARY $([ $fail = 0 ] && echo PASS || echo FAIL)"
exit $fail

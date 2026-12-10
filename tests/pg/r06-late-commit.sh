#!/usr/bin/env bash
# R17-06 在真实 PostgreSQL 上复现：server_ts = now()（事务开始时间），事务早开始、晚提交的记录，时间戳会落在已推进的游标之前。
# 用法：PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test" bash tests/pg/r06-late-commit.sh
set -e
P=${PSQL:-psql}
U=00000000-0000-0000-0000-00000000000a
$P -q -c "delete from public.items where kind='r06'"
# 事务 T1：先开始（server_ts=now()=t1），3 秒后才提交
( $P -q -c "begin; insert into public.items(user_id,id,kind,data,updated_at) values ('$U','x-late','r06','{}',1); select pg_sleep(3); commit;" >/dev/null ) &
sleep 1
# 事务 T2：后开始、马上提交（server_ts=t2>t1）
$P -q -c "insert into public.items(user_id,id,kind,data,updated_at) values ('$U','y-early','r06','{}',1)"
# 客户端第一次拉取（T1 还没提交，看不到 x），游标推进到 y 的 server_ts
CUR=$($P -At -c "select max(server_ts) from public.items where kind='r06'")
echo "第一次拉取看到：$($P -At -c "select string_agg(id, ',') from public.items where kind='r06'")；游标=$CUR"
wait
echo "T1 提交后，x 的 server_ts=$($P -At -c "select server_ts from public.items where id='x-late'")"
echo "按旧算法（server_ts > 游标）第二次拉取：[$($P -At -c "select string_agg(id, ',') from public.items where kind='r06' and server_ts > '$CUR'")]"
echo "按新算法（server_ts >= 游标 - 120 秒，重放窗口）：[$($P -At -c "select string_agg(id, ',' order by server_ts, id) from public.items where kind='r06' and server_ts >= timestamptz '$CUR' - interval '120 seconds'")]"
echo "Supabase 默认 authenticated 角色 statement_timeout（本地 PostgreSQL 无此设置）：$($P -At -c "select coalesce(current_setting('statement_timeout'), '')")"

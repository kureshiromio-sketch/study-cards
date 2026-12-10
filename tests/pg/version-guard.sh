#!/usr/bin/env bash
# R17-04/05：在真实 PostgreSQL 上验证 supabase/migrations/001-items-version-guard.sql
# 用法：PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test" bash tests/pg/version-guard.sh
# 需要先执行过 supabase-setup.sql 和 tests/pg/supabase-shim.sql。用 authenticated 角色 + JWT 声明模拟 PostgREST 的 upsert ... returning。
set -uo pipefail
P=${PSQL:-psql}
DIR=$(cd "$(dirname "$0")/../.." && pwd)
U=00000000-0000-0000-0000-00000000000a
pass=0; fail=0
ok() { echo "PASS  $1  $2"; pass=$((pass+1)); }
no() { echo "FAIL  $1  $2"; fail=$((fail+1)); }
# 模拟 PostgREST：authenticated 角色、request.jwt.claims，upsert 后 returning id,updated_at
up() { # id updated_at data [deleted] [rev]
  local rv=null; [ -n "${5:-}" ] && rv="'$5'"
  $P -qAt -v ON_ERROR_STOP=1 <<SQL
set role authenticated; select set_config('request.jwt.claims', '{"sub":"$U","role":"authenticated"}', false) \\g /dev/null
insert into public.items(user_id,id,kind,data,updated_at,deleted,rev) values ('$U','$1','vg','$3'::jsonb,$2,${4:-false},$rv)
on conflict (user_id,id) do update set kind=excluded.kind, data=excluded.data, updated_at=excluded.updated_at, deleted=excluded.deleted, rev=excluded.rev
returning id||':'||updated_at;
SQL
}
cur() { $P -At -c "select data->>'v'||'|'||updated_at||'|'||deleted from public.items where user_id='$U' and id='$1'"; }
echo "PostgreSQL 服务端版本：$($P -At -c 'select version()')"
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/001-items-version-guard.sql" || { echo "迁移执行失败"; exit 1; }
$P -q -c "delete from public.items where kind='vg'"
TRG=$($P -At -c "select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid='public.items'::regclass and not tgisinternal")
[ "$TRG" = "items_a_version_guard,items_touch" ] && ok V00 "触发器顺序：$TRG" || no V00 "触发器：$TRG"

NOW=$($P -At -c "select (extract(epoch from clock_timestamp())*1000)::bigint")
r=$(up a $NOW '{"v":"first"}'); [ "$r" = "a:$NOW" ] && ok V01 "新插入被返回（客户端可确认）：$r" || no V01 "$r"
r=$(up a $((NOW-60000)) '{"v":"older"}'); c=$(cur a)
[ -z "$r" ] && [ "${c%%|*}" = first ] && ok V02 "较旧的写入被丢弃，RETURNING 不含这一行（客户端不会标为已同步）；云端仍是 $c" || no V02 "returned=[$r] cur=$c"
r=$(up a $((NOW+1000)) '{"v":"newer"}'); c=$(cur a)
[ "$r" = "a:$((NOW+1000))" ] && [ "${c%%|*}" = newer ] && ok V03 "较新的写入生效：$c" || no V03 "returned=[$r] cur=$c"
T=$((NOW+1000))
r1=$(up a $T '{"v":"newer"}'); [ "$r1" = "a:$T" ] && ok V04 "内容完全相同的重写照常确认：$r1" || no V04 "[$r1]"
# 同一毫秒、内容不同：rev 大的胜出，两种到达顺序结果一样（客户端用同一规则判断）
$P -q -c "delete from public.items where kind='vg'"
up s1 $T '{"v":"X"}' false 00000001.aaaa >/dev/null; r=$(up s1 $T '{"v":"Y"}' false 00000002.bbbb); w1=$(cur s1)
$P -q -c "delete from public.items where kind='vg'"
up s1 $T '{"v":"Y"}' false 00000002.bbbb >/dev/null; r2=$(up s1 $T '{"v":"X"}' false 00000001.aaaa); w2=$(cur s1)
[ "${w1%%|*}" = Y ] && [ "${w2%%|*}" = Y ] && [ -n "$r" ] && [ -z "$r2" ] && ok V05 "同一毫秒内容不同：rev 大的（Y）胜出，两种到达顺序都收敛到 Y；rev 小的后到被丢弃且不返回" || no V05 "顺序1=$w1 [$r] 顺序2=$w2 [$r2]"
r=$(up s1 $T '{"v":"Y"}' false 00000003.cccc); [ "$r" = "s1:$T" ] && ok V05b "同一毫秒内容相同、rev 更大：照常确认（返回）" || no V05b "[$r]"
$P -q -c "delete from public.items where kind='vg'"
up s2 $T '{"v":"new-client"}' false 00000001.aaaa >/dev/null; r=$(up s2 $T '{"v":"old-client"}'); c=$(cur s2)
[ -z "$r" ] && [ "${c%%|*}" = new-client ] && ok V05c "同一毫秒：不带 rev 的旧客户端输给带 rev 的版本：$c" || no V05c "[$r] $c"
$P -q -c "delete from public.items where kind='vg'"
up s3 $T '{"v":"a"}' false 0000000a.x >/dev/null; r=$(up s3 $T '{"v":"b"}' false 00000009.zzzz); c=$(cur s3)
[ -z "$r" ] && [ "${c%%|*}" = a ] && ok V05d "rev 按字节比较（collate C）：0000000a.x > 00000009.zzzz：$c" || no V05d "[$r] $c"
# 设备时钟超前 1 天：压回服务器时间，不会永远压过别人
FUT=$((NOW+86400000)); r=$(up skew $FUT '{"v":"fast-clock"}'); ts=${r#skew:}
[ -n "$r" ] && [ "$ts" -lt $((NOW+300000+60000)) ] && ok V06 "快钟设备（+1 天）的 updated_at 被压回服务器时间：$ts（返回值与本机不同 → 客户端会去取权威版本）" || no V06 "[$r]"
N2=$($P -At -c "select (extract(epoch from clock_timestamp())*1000)::bigint"); r=$(up skew $((N2+2000)) '{"v":"normal-later"}'); c=$(cur skew)
[ "${c%%|*}" = normal-later ] && ok V07 "之后时钟正常的设备再修改可以生效：$c" || no V07 "[$r] $c"
# 删除 vs 编辑
$P -q -c "delete from public.items where kind='vg'"
up d $NOW '{"v":"base"}' >/dev/null
up d $((NOW+2000)) '{"v":"base"}' true >/dev/null; r=$(up d $((NOW+1000)) '{"v":"edited-offline"}'); c=$(cur d)
[ -z "$r" ] && [ "${c##*|}" = true ] && ok V08 "删除（较新）后，较旧的离线编辑不能把它复活：$c" || no V08 "[$r] $c"
$P -q -c "delete from public.items where kind='vg'"
up e $NOW '{"v":"base"}' >/dev/null
up e $((NOW+2000)) '{"v":"edited-later"}' >/dev/null; r=$(up e $((NOW+1000)) '{"v":"base"}' true); c=$(cur e)
[ -z "$r" ] && [ "${c##*|}" = false ] && [ "${c%%|*}" = edited-later ] && ok V09 "编辑（较新）后，较旧的删除不生效：$c" || no V09 "[$r] $c"
# 同一毫秒的删除与编辑：rev 大的胜出（两个方向）
$P -q -c "delete from public.items where kind='vg'"
up de $T '{"v":"edit"}' false 00000001.a >/dev/null; r=$(up de $T '{"v":"edit"}' true 00000002.b); c=$(cur de)
[ -n "$r" ] && [ "${c##*|}" = true ] && ok V09b "同一毫秒：rev 大的删除胜过编辑：$c" || no V09b "[$r] $c"
$P -q -c "delete from public.items where kind='vg'"
up ed $T '{"v":"base"}' true 00000002.b >/dev/null; r=$(up ed $T '{"v":"edit"}' false 00000001.a); c=$(cur ed)
[ -z "$r" ] && [ "${c##*|}" = true ] && ok V09c "同一毫秒：rev 小的编辑不能复活 rev 大的删除：$c" || no V09c "[$r] $c"
# 并发：两个事务同时写同一条，先拿到锁的一方较新 → 后提交的较旧写入被丢弃
$P -q -c "delete from public.items where kind='vg'"; up c $NOW '{"v":"base"}' >/dev/null
( $P -qAt -v ON_ERROR_STOP=1 <<SQL >/tmp/vg-t1.out
set role authenticated; select set_config('request.jwt.claims', '{"sub":"$U","role":"authenticated"}', false) \\g /dev/null
begin;
insert into public.items(user_id,id,kind,data,updated_at) values ('$U','c','vg','{"v":"T1-newer"}',$((NOW+5000)))
on conflict (user_id,id) do update set data=excluded.data, updated_at=excluded.updated_at returning id;
select pg_sleep(2);
commit;
SQL
) &
sleep 0.7
r=$(up c $((NOW+3000)) '{"v":"T2-older"}'); wait; c=$(cur c)
[ -z "$r" ] && [ "${c%%|*}" = T1-newer ] && ok V10 "并发：T1（较新）持锁未提交时 T2（较旧）等待，T1 提交后 T2 被丢弃：$c" || no V10 "[$r] $c"
$P -q -c "delete from public.items where kind='vg'"; up c2 $NOW '{"v":"base"}' >/dev/null
( $P -qAt <<SQL >/tmp/vg-t1b.out
set role authenticated; select set_config('request.jwt.claims', '{"sub":"$U","role":"authenticated"}', false) \\g /dev/null
begin;
insert into public.items(user_id,id,kind,data,updated_at) values ('$U','c2','vg','{"v":"T1-older"}',$((NOW+3000)))
on conflict (user_id,id) do update set data=excluded.data, updated_at=excluded.updated_at returning id;
select pg_sleep(2);
commit;
SQL
) &
sleep 0.7
r=$(up c2 $((NOW+5000)) '{"v":"T2-newer"}'); wait; c=$(cur c2)
[ "$r" = "c2:$((NOW+5000))" ] && [ "${c%%|*}" = T2-newer ] && ok V11 "并发：T1（较旧）先持锁，T2（较新）等它提交后覆盖：$c" || no V11 "[$r] $c"
# RLS 仍有效：不能改别人的行
r=$($P -qAt 2>&1 <<SQL
set role authenticated; select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}', false) \\g /dev/null
update public.items set data='{"v":"hack"}', updated_at=updated_at+999999 where id='c2' returning id;
SQL
); c=$(cur c2); [ "${c%%|*}" = T2-newer ] && ok V12 "RLS 仍然有效：别的账号改不了：$c" || no V12 "$r $c"
# ---------- 第四轮 R4-03：版本（updated_at, rev）不得倒退：内容相同的旧请求、重复请求、乱序和连续重放 ----------
ver() { $P -At -c "select updated_at||'|'||coalesce(rev,'')||'|'||(data->>'v')||'|'||deleted from public.items where user_id='$U' and id='$1'"; }
# 版本比较：先比 updated_at（数字），相同再按字节比 rev（与触发器的 collate "C" 一致）。$1 >= $2 返回 0
vge() { local a=$1 b=$2 au=${1%%|*} bu=${2%%|*} ar br; ar=$(cut -d'|' -f2 <<<"$a"); br=$(cut -d'|' -f2 <<<"$b")
  [ "$au" -gt "$bu" ] && return 0; [ "$au" -lt "$bu" ] && return 1; [ "$(LC_ALL=C sort <<<"$ar
$br" | tail -1)" = "$ar" ]; }
$P -q -c "delete from public.items where kind='vg'"
r1=$(up q1 $T '{"v":"A"}' false 00000003.c); v1=$(ver q1)
r2=$(up q1 $T '{"v":"A"}' false 00000001.a); v2=$(ver q1)
r3=$(up q1 $T '{"v":"B"}' false 00000002.b); v3=$(ver q1)
[ -n "$r1" ] && [ -z "$r2" ] && [ -z "$r3" ] && [ "$v3" = "$T|00000003.c|A|false" ] && vge "$v2" "$v1" && vge "$v3" "$v2" \
  && ok V14 "复审序列（同一毫秒）：写 A/rev3 → 重放 A/rev1 被丢弃且不返回 → 重放 B/rev2 被丢弃且不返回；云端始终 A/rev3：$v3" \
  || no V14 "returned=[$r1][$r2][$r3] 版本 $v1 → $v2 → $v3"
r4=$(up q1 $T '{"v":"A"}' false 00000003.c); r5=$(up q1 $T '{"v":"A"}' false 00000003.c); v5=$(ver q1)
[ "$r4" = "q1:$T" ] && [ "$r5" = "q1:$T" ] && [ "$v5" = "$v3" ] && ok V15 "重复请求（同一版本 A/rev3 连发两次）：都确认，版本不变：$v5" || no V15 "[$r4][$r5] $v5"
r6=$(up q1 $T '{"v":"A"}' false 00000003.b); v6=$(ver q1)
r7=$(up q1 $T '{"v":"A"}'); v7=$(ver q1)
[ -z "$r6" ] && [ -z "$r7" ] && [ "$v7" = "$v3" ] && ok V15b "同一计数但随机串更小、以及不带 rev 的同内容旧请求：都丢弃且不返回，版本不变：$v7" || no V15b "[$r6][$r7] $v7"
# 连续重放 + 乱序：6 个版本（内容只有 S/X/Y 三种）（有同一毫秒不同 rev，也有时间更新但计数更小的另一台设备），按多种顺序各重放 3 遍；
# 每一步后版本不得低于上一步，最终等于最大版本；只有比当前大（或与当前完全相同）的请求才被返回
# 内容有意重复（S 出现 4 次），覆盖「内容相同的旧请求」
VERS=("$((T))|00000001.a|S" "$((T))|00000002.a|S" "$((T))|00000002.b|X" "$((T+1))|00000001.z|S" "$((T+1))|00000004.a|Y" "$((T+2))|00000002.c|S")
ORDERS=("0 1 2 3 4 5" "5 4 3 2 1 0" "1 0 2 4 3 5" "2 0 5 1 3 4" "3 3 1 4 0 0 5 2 5")
bad=""; steps=0
for ord in "${ORDERS[@]}"; do
  $P -q -c "delete from public.items where kind='vg'"; prev=""
  for round in 1 2 3; do for i in $ord; do
    IFS='|' read -r u rv val <<<"${VERS[$i]}"
    r=$(up rp "$u" "{\"v\":\"$val\"}" false "$rv"); now=$(ver rp); steps=$((steps+1))
    if [ -n "$prev" ] && ! vge "$now" "$prev"; then bad="$bad 倒退[$ord 第$round遍 $val: $prev → $now]"; fi
    if [ -n "$r" ] && [ "${now%%|*}|$(cut -d'|' -f2 <<<"$now")" != "$u|$rv" ]; then bad="$bad 返回了未生效的行[$val]"; fi
    if [ -n "$prev" ] && [ -n "$r" ] && ! vge "$u|$rv" "$prev"; then bad="$bad 接受了更旧的版本[$val]"; fi
    prev=$now
  done; done
  [ "$(cut -d'|' -f1-3 <<<"$prev")" = "$((T+2))|00000002.c|S" ] || bad="$bad 最终不是最大版本[$ord: $prev]"
done
[ -z "$bad" ] && ok V16 "连续重放与乱序：5 种顺序 × 3 遍共 $steps 次请求，版本从不倒退，最终都是最大版本（T+2, 00000002.c），返回的行都与云端一致" || no V16 "$bad"
# 回滚脚本：只删触发器和函数，数据与 rev 列保留；回滚后带 rev 和不带 rev 的写入都照常（后写覆盖）
N0=$($P -At -c "select count(*) from public.items where kind='vg'")
$P -q -v ON_ERROR_STOP=1 -f "$DIR/supabase/migrations/001-items-version-guard.rollback.sql"
TRG=$($P -At -c "select string_agg(tgname, ',') from pg_trigger where tgrelid='public.items'::regclass and not tgisinternal")
N1=$($P -At -c "select count(*) from public.items where kind='vg'")
HASREV=$($P -At -c "select count(*) from information_schema.columns where table_schema='public' and table_name='items' and column_name='rev'")
r=$(up c2 $((NOW+1)) '{"v":"after-rollback-older"}' false 00000001.z); c=$(cur c2)
r2=$(up c2 $((NOW+2)) '{"v":"after-rollback-norev"}'); c2=$(cur c2)
[ "$TRG" = items_touch ] && [ "$N0" = "$N1" ] && [ "$HASREV" = 1 ] && [ "${c%%|*}" = after-rollback-older ] && [ "${c2%%|*}" = after-rollback-norev ] \
  && ok V13 "回滚脚本：只剩 items_touch，$N1 行数据全部保留、rev 列保留；回滚后带/不带 rev 的写入都照常（后写覆盖）" || no V13 "trg=$TRG rows $N0→$N1 rev=$HASREV $c / $c2"
$P -q -c "delete from public.items where kind='vg'"
echo "SUMMARY {\"total\":$((pass+fail)),\"PASS\":$pass,\"FAIL\":$fail}"
[ $fail = 0 ]

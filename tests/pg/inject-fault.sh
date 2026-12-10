#!/usr/bin/env bash
# 在【隔离的测试数据库】里故意制造故障，用来证明测试和 CI 会变红（R3-04）。用法：PSQL=... bash tests/pg/inject-fault.sh <none|rls|late|guard>
#   rls   ：关掉 items 的 RLS（越权检查必须失败）
#   late  ：迟提交的那一行 server_ts 比实际早 10 分钟（模拟超过 120 秒回放窗口的长事务，R06 新算法补不到，必须报错）
#   guard ：加一个排在最后的触发器，把每次更新的内容改回旧值（版本保护「较新写入生效」必须失败）
set -euo pipefail
P=${PSQL:-psql}
case "${1:-none}" in
  none) ;;
  rls) $P -q -v ON_ERROR_STOP=1 -c "alter table public.items disable row level security" ;;
  late) $P -q -v ON_ERROR_STOP=1 -c "create or replace function public.touch_items() returns trigger language plpgsql as \$\$ begin new.server_ts = now() - case when new.id = 'x-late' then interval '10 minutes' else interval '0' end; return new; end \$\$" ;;
  guard) $P -q -v ON_ERROR_STOP=1 -c "create or replace function public.items_fault() returns trigger language plpgsql as \$\$ begin new.data := old.data; return new; end \$\$" \
           -c "drop trigger if exists items_z_fault on public.items" -c "create trigger items_z_fault before update on public.items for each row execute function public.items_fault()" ;;
  *) echo "未知故障 $1" >&2; exit 2 ;;
esac
echo "已注入故障：${1:-none}"

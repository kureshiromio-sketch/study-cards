-- 001 items 版本保护（R17-04/05，第三轮 R3-02 修订：同一毫秒冲突改用 rev 判定，客户端可以算出同样的结果）。
-- 先在独立测试项目执行并跑 tests/pg/version-guard.sh 的同样检查，确认后再决定是否用于生产。
-- 规则（每次 INSERT / UPDATE 都在服务端判定，不依赖设备）：
--   1. updated_at 比服务器时间超前 5 分钟以上（设备时钟不准）：压回服务器当前时间，防止一台快钟设备永远「最新」。
--   2. 更新时，新版本的 updated_at 比云端旧：丢弃（返回 NULL，这一行不写、也不出现在 RETURNING 里）。
--   3. updated_at 相同但内容不同（同一毫秒的两次修改）：rev 大的胜出（按字节比较 collate "C"；没有 rev 视为空串）。
--      rev 由客户端生成：「8 位 36 进制计数」+「.」+ 随机串，同一条记录每改一次计数加一，所以同一设备上后改的一定更大；
--      不同设备同一计数时由随机串定胜负。客户端（shared/db-guard.js）用同一规则判断，两边结果一致、最终收敛。
--   4. 内容完全相同的重写：照常写入（让客户端拿到确认）。
-- 客户端用 upsert ... select 只确认服务端真正返回、且 updated_at/rev 一致的行；没被确认的行再取一次云端权威版本。
-- 没执行本迁移时（没有 rev 列）客户端会自动不带 rev，按原来的「后写覆盖」工作。
-- 触发器名以 items_a_ 开头：PostgreSQL 同一时机的触发器按名字顺序执行，保证先于 items_touch（写 server_ts）判定。
-- 回滚：执行 001-items-version-guard.rollback.sql（只删触发器和函数，不动数据；rev 列保留，不影响任何版本的客户端）。
alter table public.items add column if not exists rev text;

create or replace function public.items_version_guard() returns trigger
  language plpgsql as $$
declare
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if new.updated_at is null then new.updated_at := now_ms; end if;
  if new.updated_at > now_ms + 300000 then new.updated_at := now_ms; end if;
  if tg_op = 'UPDATE' then
    if new.updated_at < old.updated_at then return null; end if;
    if new.updated_at = old.updated_at
       and (new.data is distinct from old.data or new.deleted is distinct from old.deleted or new.kind is distinct from old.kind)
       and coalesce(new.rev, '') collate "C" <= coalesce(old.rev, '') collate "C" then
      return null;
    end if;
  end if;
  return new;
end $$;

-- 取代第一轮提供的可选触发器（如果曾经执行过）
drop trigger if exists items_lww on public.items;
drop function if exists public.items_lww_guard();

drop trigger if exists items_a_version_guard on public.items;
create trigger items_a_version_guard before insert or update on public.items
  for each row execute function public.items_version_guard();

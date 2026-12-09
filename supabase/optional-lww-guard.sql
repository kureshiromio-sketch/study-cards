-- 可选（未在生产执行，需用户决定）：服务端「较旧的修改不能覆盖较新的」保护。
-- 现状：App 用 upsert 整条覆盖，服务端不比较 updated_at；两台设备离线后各自修改同一条记录，后上传的一方会覆盖先上传的一方，
-- 即使它的修改时间更早。加上这个触发器后，updated_at 比云端旧的写入会被静默忽略（保留云端较新的那条），
-- 被忽略的设备下次拉取时会拿到较新的版本。注意：仍然是「整条记录、按设备时钟」比较，设备时钟不准仍会影响结果。
-- 先在测试项目验证，再决定是否用于生产。回滚：drop trigger items_lww on public.items; drop function public.items_lww_guard();
create or replace function public.items_lww_guard() returns trigger
  language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return null; -- 丢弃较旧的写入
  end if;
  return new;
end $$;
drop trigger if exists items_lww on public.items;
create trigger items_lww before update on public.items
  for each row execute function public.items_lww_guard();

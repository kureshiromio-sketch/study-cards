-- 回滚 001：去掉版本保护，恢复为「后写覆盖」。不改动任何数据行；rev 列保留（新客户端会继续写它，旧客户端不受影响）。
-- 回滚后客户端仍能正常工作（每一行都会被服务端返回、确认），只是失去服务端的较旧写入保护。
-- 如果确实要连 rev 列一起删：先确认所有设备都已更新到能自动适应「没有 rev 列」的版本，再执行
--   alter table public.items drop column if exists rev;
drop trigger if exists items_a_version_guard on public.items;
drop function if exists public.items_version_guard();

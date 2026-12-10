-- 回滚 001：去掉版本保护，恢复为「后写覆盖」。不改动任何数据行。
-- 回滚后客户端仍能正常工作（每一行都会被服务端返回、确认），只是失去服务端的较旧写入保护。
drop trigger if exists items_a_version_guard on public.items;
drop function if exists public.items_version_guard();

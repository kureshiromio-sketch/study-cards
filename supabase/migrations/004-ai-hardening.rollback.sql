-- 回滚 004：删除 004 加的函数、表和列，然后请重新执行 002-ai-keys.sql（002 可重复执行，不会删除已保存的密钥和偏好），
-- 恢复 002 版的 ai_usage_begin(uuid) 和 ai_key_set。
-- 注意：每小时计数、进行中记录、限流计数、翻译字符数会被删除；每日上限保持当前值（不改回 200）。
-- 回滚前先把云端函数 ai-proxy 换回 002 对应的版本（它只调用 ai_usage_begin(p_user) 和 ai_usage_add_tokens）。
drop function if exists public.ai_rate_hit(text, int, int);
drop function if exists public.ai_usage_begin(uuid, int);
drop function if exists public.ai_usage_end(uuid, uuid, boolean, bigint);
drop function if exists public.ai_translate_use(uuid, int);
drop function if exists public.ai_usage_now();
drop function if exists public.ai_key_status(); -- 002 重新执行时按 002 的返回列重建
alter table public.ai_keys drop column if exists key_len;
drop table if exists public.ai_rate;
drop table if exists public.ai_inflight;
drop table if exists public.ai_usage_hour;
alter table public.ai_usage drop column if exists chars;
alter table public.ai_prefs drop constraint if exists ai_prefs_hourly_requests_check;
alter table public.ai_prefs drop column if exists hourly_requests;
alter table public.ai_prefs alter column daily_requests set default 200;

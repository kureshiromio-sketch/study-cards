-- 回滚 009：删掉随身听音频的记录表和函数。【只在 Demo 测试库】
-- 存储桶 tts 里的文件要先在后台 Storage 里清空，再删桶（Supabase 不允许用 SQL 直接删存储里的文件）。
drop function if exists public.tts_pending(text, int, text);
drop function if exists public.tts_pending(text, int);
drop function if exists public.tts_month_chars();
drop table if exists public.tts_audio;
drop table if exists public.tts_spend;

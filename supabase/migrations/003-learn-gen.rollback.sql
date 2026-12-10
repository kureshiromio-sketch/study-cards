-- 003 回滚：删除生成任务的表和函数。不动 items 表（已生成的章节、知识点、题目保留，App 照常可用）。
-- 执行后 App 里「AI 生成」会显示「AI 生成服务暂不可用」，其余功能不受影响。
drop function if exists public.lg_items_put(uuid, jsonb);
drop function if exists public.lg_items_get(uuid, text);
drop function if exists public.lg_job_update(uuid, jsonb, boolean);
drop function if exists public.lg_job_claim(uuid, int);
drop function if exists public.lg_job_latest(uuid, text);
drop function if exists public.lg_job_get(uuid);
drop function if exists public.lg_segment_outline(uuid, int, text);
drop function if exists public.lg_segments_get(uuid);
drop function if exists public.lg_segments_put(uuid, jsonb);
drop function if exists public.lg_job_create(uuid, text, jsonb);
drop function if exists public.lg_ai_prefs(uuid);
drop function if exists public.lg_sources_get(uuid, text);
drop table if exists public.lg_segments;
drop table if exists public.lg_jobs;
drop table if exists public.lg_sources;

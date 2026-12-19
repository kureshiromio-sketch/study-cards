-- 007 单词go 英语例句批量补写（创始人 2026-12-19 定）的暂存表。【只在 Demo 测试库执行，正式库不用】回滚：007-sent-batch.rollback.sql。
-- 云端函数 sent-batch 把 Message Batches 的任务和原始结果写在这里；线程用管理接口读出、逐句检查后，合格的再经 word_sents_add 只填空写进共用表。
-- 两张表只给 service_role 用：开 RLS、不建任何策略、不授权给 anon / authenticated。
create table if not exists public.sent_batch_jobs (
  id text primary key,                 -- Anthropic 的 batch id
  model text not null,
  tag text not null default '',        -- 这一批的用途，如 trial-200
  n_requests int not null default 0,
  status text not null default 'in_progress',
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create table if not exists public.sent_batch_out (
  batch_id text not null references public.sent_batch_jobs(id) on delete cascade,
  custom_id text not null,
  model text not null,
  result_type text not null,           -- succeeded / errored / canceled / expired
  stop_reason text,
  body text,                           -- 模型返回的 JSON 原文
  usage jsonb,                         -- input/output/cache token 数
  err text,
  primary key (batch_id, custom_id)
);
alter table public.sent_batch_jobs enable row level security;
alter table public.sent_batch_out enable row level security;
revoke all on public.sent_batch_jobs from public, anon, authenticated;
revoke all on public.sent_batch_out from public, anon, authenticated;

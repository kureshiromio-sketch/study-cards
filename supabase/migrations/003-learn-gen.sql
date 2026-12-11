-- 003 知万物第二期：资料导入 + AI 后台生成（Edge Function「learn-gen」在服务器端分步执行，结果直接写进 items 表）。
-- 先在独立测试项目执行并跑 tests/pg/learn-gen.sh 的同样检查，确认后再决定是否用于生产。回滚：003-learn-gen.rollback.sql。
--
-- 规则：
--   1. lg_sources：用户上传的资料正文（txt / docx / PDF 提取的文字）。登录用户只能读写自己的（RLS）。
--   2. lg_jobs：一个学习项目一次生成任务。登录用户只能读自己的（RLS）；所有写入只经过下面给 service_role 的函数（Edge Function 用）。
--      phase：outline（分段提纲）→ chapters（规划章节）→ chapters_review（等用户确认）→ points（每章知识点）→ points_review（等用户确认）
--            → content（每个知识点讲解 + 小题、每章课后练习）→ done
--      status：running / waiting（等用户确认）/ paused（达到每日上限）/ error / done / cancelled
--   3. lg_segments：资料切成的段落（每段约几千字）和它的提纲；只有 service_role 能读写。
--   4. 任务一次只允许一个执行者：lg_job_claim 原子地占用租约（lease_until），到期前别的调用拿不到；
--      执行者死掉后租约自动过期，下一次（App 打开、或用户点继续）从断点接着跑。
--   5. 生成结果用 lg_items_put 写进 items（和 App 同步用的同一张表、同一种数据），updated_at 取服务器时间；
--      有 001 版本保护触发器时照常受它判定（服务器时间比客户端旧版本新，正常写入）。
--   6. 每次调用 AI 都经 002 的 ai_usage_begin / ai_usage_add_tokens 计入当日用量（和 ai-proxy 同一份额度）。
create table if not exists public.lg_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id text not null,
  name text not null,
  text text not null,
  chars int not null,
  created_at timestamptz not null default now()
);
create index if not exists lg_sources_user_project on public.lg_sources (user_id, project_id);
alter table public.lg_sources enable row level security;
drop policy if exists lg_sources_own on public.lg_sources;
create policy lg_sources_own on public.lg_sources for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.lg_sources from public, anon;
grant select, insert, delete on public.lg_sources to authenticated;

create table if not exists public.lg_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null,
  phase text not null default 'outline' check (phase in ('outline', 'chapters', 'chapters_review', 'points', 'points_review', 'content', 'done')),
  status text not null default 'running' check (status in ('running', 'waiting', 'paused', 'error', 'done', 'cancelled')),
  opts jsonb not null default '{}'::jsonb,       -- {lang, provider, model, qtypes:[题型代号], chars, segments}
  plan jsonb not null default '{}'::jsonb,       -- {chapters:{<章节id>:{segs:[段号], pointsDone, pracDone}}}
  progress jsonb not null default '{}'::jsonb,   -- {done, total, step, fails}
  error text,
  lease_until timestamptz,
  requests int not null default 0,
  tokens bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists lg_jobs_user_project on public.lg_jobs (user_id, project_id, created_at desc);
alter table public.lg_jobs enable row level security;
drop policy if exists lg_jobs_read_own on public.lg_jobs;
create policy lg_jobs_read_own on public.lg_jobs for select to authenticated using (user_id = auth.uid());
revoke all on public.lg_jobs from public, anon, authenticated;
grant select on public.lg_jobs to authenticated;

create table if not exists public.lg_segments (
  job_id uuid not null references public.lg_jobs (id) on delete cascade,
  idx int not null,
  source_name text not null default '',
  text text not null,
  outline text,
  primary key (job_id, idx)
);
alter table public.lg_segments enable row level security; -- 不建策略：登录用户看不到，只有 service_role 的函数能读写
revoke all on public.lg_segments from public, anon, authenticated;

-- ---------- 以下函数只给 service_role（Edge Function learn-gen 在服务器端调用）----------
create or replace function public.lg_sources_get(p_user uuid, p_project text)
  returns table (id uuid, name text, text text, chars int)
  language sql stable security definer set search_path = public, pg_temp as $$
  select s.id, s.name, s.text, s.chars from public.lg_sources s where s.user_id = p_user and s.project_id = p_project order by s.created_at $$;

-- 当前服务商和模型（002 的 ai_prefs；没有记录时用默认值）
create or replace function public.lg_ai_prefs(p_user uuid)
  returns table (provider text, models jsonb)
  language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(p.provider, 'openai'), coalesce(p.models, '{}'::jsonb) from (select 1) x left join public.ai_prefs p on p.user_id = p_user $$;

-- 新建任务：同一项目已有未结束的任务时拒绝（errcode 55006 = object in use）
create or replace function public.lg_job_create(p_user uuid, p_project text, p_opts jsonb)
  returns public.lg_jobs
  language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.lg_jobs;
begin
  if exists (select 1 from public.lg_jobs x where x.user_id = p_user and x.project_id = p_project and x.status not in ('done', 'cancelled')) then
    raise exception '这个项目已有正在进行的生成任务' using errcode = '55006';
  end if;
  insert into public.lg_jobs (user_id, project_id, opts) values (p_user, p_project, coalesce(p_opts, '{}'::jsonb)) returning * into j;
  return j;
end $$;

create or replace function public.lg_segments_put(p_job uuid, p_segments jsonb) returns int
  language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  delete from public.lg_segments s where s.job_id = p_job;
  insert into public.lg_segments (job_id, idx, source_name, text)
    select p_job, (e->>'idx')::int, coalesce(e->>'name', ''), e->>'text' from jsonb_array_elements(p_segments) e;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.lg_segments_get(p_job uuid)
  returns table (idx int, source_name text, text text, outline text)
  language sql stable security definer set search_path = public, pg_temp as $$
  select s.idx, s.source_name, s.text, s.outline from public.lg_segments s where s.job_id = p_job order by s.idx $$;

create or replace function public.lg_segment_outline(p_job uuid, p_idx int, p_outline text) returns void
  language sql security definer set search_path = public, pg_temp as $$
  update public.lg_segments s set outline = p_outline where s.job_id = p_job and s.idx = p_idx $$;

create or replace function public.lg_job_get(p_job uuid) returns public.lg_jobs
  language sql stable security definer set search_path = public, pg_temp as $$
  select j from public.lg_jobs j where j.id = p_job $$;

-- 某个项目最近的一个任务（用于「重新生成」时找回任务）
create or replace function public.lg_job_latest(p_user uuid, p_project text) returns public.lg_jobs
  language sql stable security definer set search_path = public, pg_temp as $$
  select j from public.lg_jobs j where j.user_id = p_user and j.project_id = p_project order by j.created_at desc limit 1 $$;

-- 原子占用租约：只有 running 且没有有效租约的任务能被占用；返回占用后的任务，占不到返回 NULL
create or replace function public.lg_job_claim(p_job uuid, p_lease_secs int default 150) returns public.lg_jobs
  language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.lg_jobs;
begin
  update public.lg_jobs x set lease_until = now() + make_interval(secs => greatest(coalesce(p_lease_secs, 150), 10)), updated_at = now()
   where x.id = p_job and x.status = 'running' and (x.lease_until is null or x.lease_until < now())
   returning * into j;
  return j;
end $$;

-- 更新任务（phase / status / plan / progress / error / opts / 用量累加），p_release = 释放租约
create or replace function public.lg_job_update(p_job uuid, p_patch jsonb, p_release boolean default false) returns public.lg_jobs
  language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.lg_jobs;
begin
  update public.lg_jobs x set
    phase = coalesce(p_patch->>'phase', x.phase),
    status = coalesce(p_patch->>'status', x.status),
    plan = coalesce(p_patch->'plan', x.plan),
    progress = coalesce(p_patch->'progress', x.progress),
    opts = coalesce(p_patch->'opts', x.opts),
    error = case when p_patch ? 'error' then nullif(p_patch->>'error', '') else x.error end,
    requests = x.requests + coalesce((p_patch->>'addRequests')::int, 0),
    tokens = x.tokens + coalesce((p_patch->>'addTokens')::bigint, 0),
    lease_until = case when p_release then null else x.lease_until end,
    updated_at = now()
   where x.id = p_job
   returning * into j;
  return j;
end $$;

-- 读取项目的内容记录（项目、章节、知识点），供生成时参考用户的增删改
create or replace function public.lg_items_get(p_user uuid, p_project text)
  returns table (id text, kind text, data jsonb, updated_at bigint)
  language sql stable security definer set search_path = public, pg_temp as $$
  select i.id, i.kind, i.data, i.updated_at from public.items i
   where i.user_id = p_user and i.deleted = false and i.kind in ('lp', 'lc', 'lk') and (i.id = p_project or i.data->>'projectId' = p_project) $$;

-- 写入生成结果：[{id, kind, data, deleted?}]。updated_at 取服务器当前毫秒；有 001 触发器时由它判定版本
create or replace function public.lg_items_put(p_user uuid, p_items jsonb) returns int
  language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if p_user is null then raise exception 'user required' using errcode = '22023'; end if;
  insert into public.items as i (user_id, id, kind, data, updated_at, deleted)
    select p_user, e->>'id', e->>'kind', coalesce(e->'data', '{}'::jsonb), now_ms, coalesce((e->>'deleted')::boolean, false)
      from jsonb_array_elements(p_items) e
    on conflict (user_id, id) do update set kind = excluded.kind, data = excluded.data, updated_at = excluded.updated_at, deleted = excluded.deleted;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.lg_sources_get(uuid, text), public.lg_ai_prefs(uuid), public.lg_job_create(uuid, text, jsonb), public.lg_segments_put(uuid, jsonb),
  public.lg_segments_get(uuid), public.lg_segment_outline(uuid, int, text), public.lg_job_get(uuid), public.lg_job_latest(uuid, text),
  public.lg_job_claim(uuid, int), public.lg_job_update(uuid, jsonb, boolean), public.lg_items_get(uuid, text), public.lg_items_put(uuid, jsonb)
  from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.lg_sources_get(uuid, text), public.lg_ai_prefs(uuid), public.lg_job_create(uuid, text, jsonb), public.lg_segments_put(uuid, jsonb),
      public.lg_segments_get(uuid), public.lg_segment_outline(uuid, int, text), public.lg_job_get(uuid), public.lg_job_latest(uuid, text),
      public.lg_job_claim(uuid, int), public.lg_job_update(uuid, jsonb, boolean), public.lg_items_get(uuid, text), public.lg_items_put(uuid, jsonb)
      to service_role;
  end if;
end $$;

-- 002 AI 密钥「只写不读」+ 每日用量上限（AI 请求由 Edge Function ai-proxy 在服务器端代发）。
-- 先在独立测试项目执行并跑 tests/pg/ai-keys.sh 的同样检查，确认后再决定是否用于生产。回滚：002-ai-keys.rollback.sql。
--
-- 规则：
--   1. 密钥存在 Supabase Vault（vault.secrets，服务器端加密）。public.ai_keys 只记 Vault 里的编号、末四位、接口地址。
--   2. 登录用户只能通过 ai_key_set / ai_key_delete / ai_key_status 三个函数操作自己的密钥：
--      能写入、替换、删除，能看到末四位；没有任何返回明文的函数，ai_keys 表和 vault 对 anon / authenticated 不开放。
--   3. 明文只有 ai_key_get 能取，且只授权给 service_role（Edge Function 用），登录用户和匿名用户都调不了。
--   4. 「其他（OpenAI 兼容）」的接口地址和密钥一起保存、一起替换：只改地址必须重新填密钥，
--      防止有人拿到账号后把地址改到自己的服务器，让代理把密钥发过去。
--   5. 每日用量（东京时间自然日）：ai_usage_begin 在请求前原子地加一次并检查上限，超限返回 ok=false；
--      ai_usage_add_tokens 在请求结束后记 token。上限在 ai_prefs 里，用户可以在设置里改（自己的密钥，自己的额度）。
create table if not exists public.ai_keys (
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('openai', 'claude', 'deepseek', 'qwen', 'custom')),
  secret_id uuid not null,
  last4 text not null,
  base text,
  updated_at timestamptz not null default now(),
  primary key (user_id, provider)
);
alter table public.ai_keys enable row level security; -- 不建任何策略：anon / authenticated 直接查表一律看不到
revoke all on public.ai_keys from public, anon, authenticated;

-- 非机密的 AI 偏好：当前服务商、各家模型、每日上限。用户自己可读写（RLS 按 auth.uid()）
create table if not exists public.ai_prefs (
  user_id uuid primary key references auth.users (id) on delete cascade default auth.uid(),
  provider text not null default 'openai' check (provider in ('openai', 'claude', 'deepseek', 'qwen', 'custom')),
  models jsonb not null default '{}'::jsonb,
  daily_requests int not null default 200 check (daily_requests between 1 and 10000),
  daily_tokens bigint not null default 0 check (daily_tokens between 0 and 100000000), -- 0 = 不限 token，只限次数
  updated_at timestamptz not null default now()
);
alter table public.ai_prefs enable row level security;
drop policy if exists ai_prefs_own on public.ai_prefs;
create policy ai_prefs_own on public.ai_prefs for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.ai_prefs from public, anon;
grant select, insert, update, delete on public.ai_prefs to authenticated;

create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  requests int not null default 0,
  tokens bigint not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
drop policy if exists ai_usage_read_own on public.ai_usage;
create policy ai_usage_read_own on public.ai_usage for select to authenticated using (user_id = auth.uid());
revoke all on public.ai_usage from public, anon, authenticated;
grant select on public.ai_usage to authenticated; -- 只读；写入只经过下面 service_role 专用的函数

create or replace function public.ai_today() returns date language sql stable as $$ select (now() at time zone 'Asia/Tokyo')::date $$;

-- 写入 / 替换密钥（登录用户）
create or replace function public.ai_key_set(p_provider text, p_key text, p_base text default null)
  returns table (provider text, last4 text, base text, updated_at timestamptz)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  k text := btrim(coalesce(p_key, ''));
  b text := nullif(btrim(coalesce(p_base, '')), '');
  sid uuid;
begin
  if uid is null then raise exception '请先登录' using errcode = '28000'; end if;
  if p_provider not in ('openai', 'claude', 'deepseek', 'qwen', 'custom') then raise exception '服务商无效' using errcode = '22023'; end if;
  if length(k) < 8 or length(k) > 500 or k ~ '\s' then raise exception 'API 密钥格式无效' using errcode = '22023'; end if;
  if p_provider = 'custom' then
    if b is null then raise exception '未设置接口地址' using errcode = '22023'; end if;
    b := regexp_replace(b, '/+$', '');
    if b !~ '^https://[^/\s]+' then raise exception '接口地址须为 HTTPS' using errcode = '22023'; end if;
  else
    b := null;
  end if;
  select k2.secret_id into sid from public.ai_keys k2 where k2.user_id = uid and k2.provider = p_provider for update;
  if sid is not null then
    perform vault.update_secret(sid, k);
    update public.ai_keys k2 set last4 = right(k, 4), base = b, updated_at = now() where k2.user_id = uid and k2.provider = p_provider;
  else
    sid := vault.create_secret(k, 'ai_key/' || uid || '/' || p_provider || '/' || gen_random_uuid(), 'AI API key');
    insert into public.ai_keys (user_id, provider, secret_id, last4, base) values (uid, p_provider, sid, right(k, 4), b);
  end if;
  return query select k2.provider, k2.last4, k2.base, k2.updated_at from public.ai_keys k2 where k2.user_id = uid and k2.provider = p_provider;
end $$;

-- 删除密钥（登录用户）：Vault 里的密文一起删
create or replace function public.ai_key_delete(p_provider text) returns boolean
  language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); sid uuid;
begin
  if uid is null then raise exception '请先登录' using errcode = '28000'; end if;
  delete from public.ai_keys k2 where k2.user_id = uid and k2.provider = p_provider returning k2.secret_id into sid;
  if sid is null then return false; end if;
  delete from vault.secrets where id = sid;
  return true;
end $$;

-- 查看自己有哪些密钥（只有末四位，没有明文）
create or replace function public.ai_key_status()
  returns table (provider text, last4 text, base text, updated_at timestamptz)
  language sql stable security definer set search_path = public, pg_temp as $$
  select k2.provider, k2.last4, k2.base, k2.updated_at from public.ai_keys k2 where k2.user_id = auth.uid() order by k2.provider $$;

-- 取明文（只给 service_role：Edge Function 在服务器端用）
create or replace function public.ai_key_get(p_user uuid, p_provider text)
  returns table (key text, base text)
  language sql stable security definer set search_path = public, pg_temp as $$
  select d.decrypted_secret::text, k2.base from public.ai_keys k2 join vault.decrypted_secrets d on d.id = k2.secret_id
   where k2.user_id = p_user and k2.provider = p_provider $$;

-- 请求前：原子地占用一次，超过当日次数或 token 上限就不占用，返回 ok=false
create or replace function public.ai_usage_begin(p_user uuid)
  returns table (ok boolean, requests int, tokens bigint, daily_requests int, daily_tokens bigint)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare lim_r int := 200; lim_t bigint := 0; d date := public.ai_today(); r int; t bigint;
begin
  select p.daily_requests, p.daily_tokens into lim_r, lim_t from public.ai_prefs p where p.user_id = p_user;
  lim_r := coalesce(lim_r, 200); lim_t := coalesce(lim_t, 0);
  insert into public.ai_usage as u (user_id, day, requests, tokens) values (p_user, d, 0, 0) on conflict (user_id, day) do nothing;
  update public.ai_usage u set requests = u.requests + 1
   where u.user_id = p_user and u.day = d and u.requests < lim_r and (lim_t = 0 or u.tokens < lim_t)
   returning u.requests, u.tokens into r, t;
  if r is null then
    select u.requests, u.tokens into r, t from public.ai_usage u where u.user_id = p_user and u.day = d;
    return query select false, r, t, lim_r, lim_t; return;
  end if;
  return query select true, r, t, lim_r, lim_t;
end $$;

create or replace function public.ai_usage_add_tokens(p_user uuid, p_tokens bigint) returns void
  language sql security definer set search_path = public, pg_temp as $$
  update public.ai_usage u set tokens = u.tokens + greatest(coalesce(p_tokens, 0), 0) where u.user_id = p_user and u.day = public.ai_today() $$;

revoke all on function public.ai_key_set(text, text, text), public.ai_key_delete(text), public.ai_key_status(),
  public.ai_key_get(uuid, text), public.ai_usage_begin(uuid), public.ai_usage_add_tokens(uuid, bigint) from public, anon, authenticated;
grant execute on function public.ai_key_set(text, text, text), public.ai_key_delete(text), public.ai_key_status() to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_key_get(uuid, text), public.ai_usage_begin(uuid), public.ai_usage_add_tokens(uuid, bigint) to service_role;
  end if;
end $$;

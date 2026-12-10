-- 004：AI 代理加固（在 002 之后执行；可重复执行）。回滚：004-ai-hardening.rollback.sql，然后重新执行 002。
--   1. 上限只在云端一处：每小时请求数（默认 400）+ 每日请求数（默认 2000）+ 每日 token（默认 0 = 不限）。
--      请求前在同一个事务里锁住该用户当天和当小时的计数行，检查并占用一次（并发请求不会超出上限）。
--   2. 失败不计次：每次占用生成一条进行中记录（ai_inflight）；上游网络失败、超时、出错时 ai_usage_end 退还这一次。
--      退还幂等：同一条记录只退一次。函数实例中途被杀、没调到 ai_usage_end 时，这一次保持已计（偏向多计，不会让上限失效）。
--   3. 并发上限：同一账号同时进行中的请求超过 p_max_inflight 就拒绝（超过 200 秒的进行中记录视为已结束）。
--   4. 限流 ai_rate_hit：按来源 IP（哈希后）和账号分钟计数，多个函数实例共用（存在数据库里，不依赖单个实例的内存）。
--   5. 自定义接口地址：只允许 https、默认端口、域名（不允许 IP 地址、localhost、.local、.internal、带用户名密码的地址）。
--   6. 机器翻译：每个账号每日字符上限 + 所有账号合计每日字符上限（服务器常量，用户不能改），失败退还。
-- 和旧版函数兼容：ai_usage_begin 仍可只传 p_user（返回列兼容 002），此时不记进行中、不退还，行为同 002。

-- 偏好：每小时上限；每日上限默认改为 2000（仍是 002 旧默认值 200 的行一起改成 2000）
alter table public.ai_prefs add column if not exists hourly_requests int not null default 400;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ai_prefs_hourly_requests_check') then
    alter table public.ai_prefs add constraint ai_prefs_hourly_requests_check check (hourly_requests between 1 and 10000);
  end if;
end $$;
alter table public.ai_prefs alter column daily_requests set default 2000;
update public.ai_prefs set daily_requests = 2000 where daily_requests = 200;

-- 机器翻译当日字符数
alter table public.ai_usage add column if not exists chars bigint not null default 0;

-- 每小时计数
create table if not exists public.ai_usage_hour (
  user_id uuid not null references auth.users (id) on delete cascade,
  hour timestamptz not null,
  requests int not null default 0,
  primary key (user_id, hour)
);
alter table public.ai_usage_hour enable row level security;
drop policy if exists ai_usage_hour_read_own on public.ai_usage_hour;
create policy ai_usage_hour_read_own on public.ai_usage_hour for select to authenticated using (user_id = auth.uid());
revoke all on public.ai_usage_hour from public, anon, authenticated;
grant select on public.ai_usage_hour to authenticated;

-- 进行中的请求（退还和并发上限用）。只有服务器端函数能读写
create table if not exists public.ai_inflight (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  hour timestamptz not null,
  started_at timestamptz not null default now()
);
create index if not exists ai_inflight_user on public.ai_inflight (user_id, started_at);
alter table public.ai_inflight enable row level security;
revoke all on public.ai_inflight from public, anon, authenticated;

-- 分钟计数限流（键：ip:<哈希> 或 u:<账号>:<类别>）。只有服务器端函数能读写
create table if not exists public.ai_rate (
  k text not null,
  bucket timestamptz not null,
  n int not null default 0,
  primary key (k, bucket)
);
alter table public.ai_rate enable row level security;
revoke all on public.ai_rate from public, anon, authenticated;

create or replace function public.ai_rate_hit(p_key text, p_limit int, p_window_s int default 60) returns boolean
  language plpgsql security definer set search_path = public, pg_temp as $$
declare b timestamptz := to_timestamp(floor(extract(epoch from now()) / greatest(p_window_s, 1)) * greatest(p_window_s, 1)); c int;
begin
  insert into public.ai_rate as r (k, bucket, n) values (p_key, b, 1)
    on conflict (k, bucket) do update set n = r.n + 1 returning r.n into c;
  if random() < 0.01 then delete from public.ai_rate where bucket < now() - interval '1 hour'; end if;
  return c <= p_limit;
end $$;

-- 请求前：锁住当天、当小时计数，检查后占用一次。reason：daily / hourly / tokens / busy
drop function if exists public.ai_usage_begin(uuid);
create or replace function public.ai_usage_begin(p_user uuid, p_max_inflight int default 0)
  returns table (ok boolean, requests int, tokens bigint, daily_requests int, daily_tokens bigint,
                 hour_requests int, hourly_requests int, reason text, res uuid)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  lim_r int; lim_h int; lim_t bigint;
  d date := public.ai_today(); h timestamptz := date_trunc('hour', now());
  r int; t bigint; hr int; n int; why text := null; rid uuid := null;
begin
  select p.daily_requests, p.hourly_requests, p.daily_tokens into lim_r, lim_h, lim_t from public.ai_prefs p where p.user_id = p_user;
  lim_r := coalesce(lim_r, 2000); lim_h := coalesce(lim_h, 400); lim_t := coalesce(lim_t, 0);
  insert into public.ai_usage (user_id, day, requests, tokens) values (p_user, d, 0, 0) on conflict (user_id, day) do nothing;
  insert into public.ai_usage_hour (user_id, hour, requests) values (p_user, h, 0) on conflict (user_id, hour) do nothing;
  get diagnostics n = row_count;
  if n > 0 then -- 进入新的一小时：顺手删掉这个账号两天前的小时计数（表不会一直变大）
    delete from public.ai_usage_hour x where x.user_id = p_user and x.hour < h - interval '48 hours';
  end if;
  -- 先锁当天行：同一账号的占用、并发计数在这里串行
  select u.requests, u.tokens into r, t from public.ai_usage u where u.user_id = p_user and u.day = d for update;
  select x.requests into hr from public.ai_usage_hour x where x.user_id = p_user and x.hour = h for update;
  if r >= lim_r then why := 'daily';
  elsif hr >= lim_h then why := 'hourly';
  elsif lim_t > 0 and t >= lim_t then why := 'tokens';
  elsif coalesce(p_max_inflight, 0) > 0 then
    delete from public.ai_inflight f where f.user_id = p_user and f.started_at < now() - interval '200 seconds';
    select count(*) into n from public.ai_inflight f where f.user_id = p_user;
    if n >= p_max_inflight then why := 'busy'; end if;
  end if;
  if why is not null then
    return query select false, r, t, lim_r, lim_t, hr, lim_h, why, null::uuid; return;
  end if;
  update public.ai_usage u set requests = u.requests + 1 where u.user_id = p_user and u.day = d returning u.requests into r;
  update public.ai_usage_hour x set requests = x.requests + 1 where x.user_id = p_user and x.hour = h returning x.requests into hr;
  if coalesce(p_max_inflight, 0) > 0 then
    insert into public.ai_inflight (user_id, day, hour) values (p_user, d, h) returning id into rid;
  end if;
  return query select true, r, t, lim_r, lim_t, hr, lim_h, null::text, rid;
end $$;

-- 请求结束：删进行中记录；失败（p_ok=false）时退还这一次；累计 token。同一条记录只处理一次
create or replace function public.ai_usage_end(p_user uuid, p_res uuid, p_ok boolean, p_tokens bigint default 0) returns boolean
  language plpgsql security definer set search_path = public, pg_temp as $$
declare d date; h timestamptz;
begin
  delete from public.ai_inflight f where f.id = p_res and f.user_id = p_user returning f.day, f.hour into d, h;
  if d is null then
    -- 已处理过或已过期：不再退还；token 记到今天
    if coalesce(p_tokens, 0) > 0 then
      update public.ai_usage u set tokens = u.tokens + p_tokens where u.user_id = p_user and u.day = public.ai_today();
    end if;
    return false;
  end if;
  if not coalesce(p_ok, false) then
    update public.ai_usage u set requests = greatest(u.requests - 1, 0) where u.user_id = p_user and u.day = d;
    update public.ai_usage_hour x set requests = greatest(x.requests - 1, 0) where x.user_id = p_user and x.hour = h;
  end if;
  if coalesce(p_tokens, 0) > 0 then
    update public.ai_usage u set tokens = u.tokens + p_tokens where u.user_id = p_user and u.day = d;
  end if;
  return true;
end $$;

-- 机器翻译（用的是项目自己的 Google 密钥，费用由项目承担）：两层每日字符上限，都是服务器常量，用户不能改：
--   每个账号 200000；所有账号合计 500000（按 Google 标价约合每天最多 10 美元，防止有人批量注册账号刷用量）。
-- 占用 p_chars；失败时用负数退还。reason：account（账号上限）/ total（合计上限）。合计上限是近似限制（并发时可能略超）
drop function if exists public.ai_translate_use(uuid, int);
create or replace function public.ai_translate_use(p_user uuid, p_chars int)
  returns table (ok boolean, chars bigint, daily_chars bigint, reason text)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare lim bigint := 200000; lim_all bigint := 500000; d date := public.ai_today(); c bigint; total bigint;
begin
  insert into public.ai_usage (user_id, day, requests, tokens) values (p_user, d, 0, 0) on conflict (user_id, day) do nothing;
  if p_chars < 0 then
    update public.ai_usage u set chars = greatest(u.chars + p_chars, 0) where u.user_id = p_user and u.day = d returning u.chars into c;
    return query select true, c, lim, null::text; return;
  end if;
  -- 先锁住这个账号当天的行：账号上限的检查和占用是原子的（同一账号的并发请求在这里排队）
  select u.chars into c from public.ai_usage u where u.user_id = p_user and u.day = d for update;
  if c + p_chars > lim then
    return query select false, c, lim, 'account'::text; return;
  end if;
  select coalesce(sum(u.chars), 0) into total from public.ai_usage u where u.day = d;
  if total + p_chars > lim_all then
    return query select false, c, lim_all, 'total'::text; return;
  end if;
  update public.ai_usage u set chars = u.chars + p_chars where u.user_id = p_user and u.day = d returning u.chars into c;
  return query select true, c, lim, null::text;
end $$;

-- 密钥长度（界面按实际长度显示圆点 + 末四位；不是密钥内容）
alter table public.ai_keys add column if not exists key_len int;
-- 004 之前保存的密钥补上长度（只取长度）。补不上不影响使用：界面显示 4 个圆点，重新保存密钥后显示实际长度
do $$ begin
  update public.ai_keys k2 set key_len = length(d.decrypted_secret)
    from vault.decrypted_secrets d where d.id = k2.secret_id and k2.key_len is null;
exception when others then
  raise notice '未能补上已保存密钥的长度（不影响使用）：%', sqlerrm;
end $$;
drop function if exists public.ai_key_status();
create or replace function public.ai_key_status()
  returns table (provider text, last4 text, base text, updated_at timestamptz, key_len int)
  language sql stable security definer set search_path = public, pg_temp as $$
  select k2.provider, k2.last4, k2.base, k2.updated_at, k2.key_len from public.ai_keys k2 where k2.user_id = auth.uid() order by k2.provider $$;

-- 写入密钥：自定义接口地址加强校验，记录长度（其余同 002）
create or replace function public.ai_key_set(p_provider text, p_key text, p_base text default null)
  returns table (provider text, last4 text, base text, updated_at timestamptz)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  k text := btrim(coalesce(p_key, ''));
  b text := nullif(btrim(coalesce(p_base, '')), '');
  m text[]; host text;
  sid uuid;
begin
  if uid is null then raise exception '请先登录' using errcode = '28000'; end if;
  if p_provider not in ('openai', 'claude', 'deepseek', 'qwen', 'custom') then raise exception '服务商无效' using errcode = '22023'; end if;
  if length(k) < 8 or length(k) > 500 or k ~ '\s' then raise exception 'API 密钥格式无效' using errcode = '22023'; end if;
  if p_provider = 'custom' then
    if b is null then raise exception '未设置接口地址' using errcode = '22023'; end if;
    b := regexp_replace(b, '/+$', '');
    m := regexp_match(b, '^https://([A-Za-z0-9.-]+)(:443)?(/[^\s?#]*)?$');
    if m is null then raise exception '接口地址无效（须为 HTTPS 域名地址）' using errcode = '22023'; end if;
    host := lower(m[1]);
    if host !~ '\.' or host ~ '^[0-9.]+$' or host ~ '(^|\.)(localhost|local|internal|localdomain|home|lan|corp|intranet)$'
       or host ~ '\.\.' or host ~ '^[.-]' or host ~ '[.-]$' then
      raise exception '接口地址无效（须为公网域名）' using errcode = '22023';
    end if;
  else
    b := null;
  end if;
  select k2.secret_id into sid from public.ai_keys k2 where k2.user_id = uid and k2.provider = p_provider for update;
  if sid is not null then
    perform vault.update_secret(sid, k);
    update public.ai_keys k2 set last4 = right(k, 4), key_len = length(k), base = b, updated_at = now() where k2.user_id = uid and k2.provider = p_provider;
  else
    sid := vault.create_secret(k, 'ai_key/' || uid || '/' || p_provider || '/' || gen_random_uuid(), 'AI API key');
    insert into public.ai_keys (user_id, provider, secret_id, last4, base, key_len) values (uid, p_provider, sid, right(k, 4), b, length(k));
  end if;
  return query select k2.provider, k2.last4, k2.base, k2.updated_at from public.ai_keys k2 where k2.user_id = uid and k2.provider = p_provider;
end $$;

-- 本小时用量（登录用户看自己的）
create or replace function public.ai_usage_now()
  returns table (day_requests int, day_tokens bigint, hour_requests int, day_chars bigint)
  language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select u.requests from public.ai_usage u where u.user_id = auth.uid() and u.day = public.ai_today()), 0),
         coalesce((select u.tokens from public.ai_usage u where u.user_id = auth.uid() and u.day = public.ai_today()), 0),
         coalesce((select x.requests from public.ai_usage_hour x where x.user_id = auth.uid() and x.hour = date_trunc('hour', now())), 0),
         coalesce((select u.chars from public.ai_usage u where u.user_id = auth.uid() and u.day = public.ai_today()), 0) $$;

revoke all on function public.ai_rate_hit(text, int, int), public.ai_usage_begin(uuid, int), public.ai_usage_end(uuid, uuid, boolean, bigint),
  public.ai_translate_use(uuid, int), public.ai_key_set(text, text, text), public.ai_usage_now(), public.ai_key_status() from public, anon, authenticated;
grant execute on function public.ai_key_set(text, text, text), public.ai_usage_now(), public.ai_key_status() to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_rate_hit(text, int, int), public.ai_usage_begin(uuid, int), public.ai_usage_end(uuid, uuid, boolean, bigint),
      public.ai_translate_use(uuid, int) to service_role;
  end if;
end $$;

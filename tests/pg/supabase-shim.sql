-- 本地 PostgreSQL 里模拟 Supabase 的最小环境：auth.users、auth.uid()、anon/authenticated 角色。
-- 只用于测试 supabase-setup.sql、RLS 与触发器在真实 PostgreSQL 引擎上的行为；不能代替真实 Supabase（PostgREST、网关、GoTrue）。
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid $$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
grant usage on schema public, auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
insert into auth.users values ('00000000-0000-0000-0000-00000000000a', 'a@test'), ('00000000-0000-0000-0000-00000000000b', 'b@test') on conflict do nothing;

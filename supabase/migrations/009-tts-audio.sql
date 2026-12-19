-- 009 单词go 随身听：例句预生成音频（#155，创始人 2026-12-19 定）。【只在 Demo 测试库执行，正式库不用】需要先执行 006。回滚：009-tts-audio.rollback.sql。
--
-- 做法：
--   1. 音频文件放在公开的云存储桶 tts 里，地址 = 存储地址/tts/<音色>/<h 前两位>/<h>.mp3。
--      h = 句子文字（NFC 规范化、去掉首尾空格）的 SHA-1 十六进制。App 算同样的 h 就能找到文件，不用查表。
--   2. tts_audio 记已经生成的句子（音色 + h），云端函数 tts-gen 靠它找出还没生成的句子。
--   3. Google 每月免费额度按字数算，没有自动的花费上限，所以每次请求前先记进 tts_spend，由 tts_month_chars() 统计本月（美国太平洋时间的自然月）已用字数，
--      函数在达到上限前停下（上限写在函数里）。
--   4. 只给 service_role 用：开 RLS、不建策略、不授权给 anon / authenticated。音频文件本身是公开读的。
create table if not exists public.tts_audio (
  voice text not null check (char_length(voice) between 1 and 60),
  h text not null check (h ~ '^[0-9a-f]{40}$'),
  chars int not null check (chars >= 0),
  bytes int not null default 0,
  created_at timestamptz not null default now(),
  primary key (voice, h)
);
alter table public.tts_audio enable row level security;
revoke all on public.tts_audio from public, anon, authenticated;

-- 还没生成音频的英语例句（去重），最多 p_n 句。p_pre 不为空时只取 h 首位在 p_pre 里的（几个调用并行时各管一部分，不会重复生成）
create or replace function public.tts_pending(p_voice text, p_n int, p_pre text default '')
  returns table (txt text, h text)
  language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with s as (
    select distinct btrim(normalize(e->>'en', NFC)) txt
    from public.word_sents w, jsonb_array_elements(w.sents) e
    where w.lang = 'en' and jsonb_typeof(e->'en') = 'string'
  ), k as (select txt, encode(extensions.digest(convert_to(txt, 'UTF8'), 'sha1'), 'hex') h from s)
  select k.txt, k.h from k
  where k.txt <> '' and (coalesce(p_pre, '') = '' or strpos(p_pre, left(k.h, 1)) > 0)
    and not exists (select 1 from public.tts_audio a where a.voice = p_voice and a.h = k.h)
  order by k.h limit greatest(least(coalesce(p_n, 0), 100), 0) $$;

-- 每次向 Google 发请求前先记一笔字数（发出去就算钱，不管后面存没存成功）
create table if not exists public.tts_spend (
  id bigint generated always as identity primary key,
  chars int not null check (chars >= 0),
  note text not null default '',
  at timestamptz not null default now()
);
alter table public.tts_spend enable row level security;
revoke all on public.tts_spend from public, anon, authenticated;

-- 本月（太平洋时间自然月）已经发给 Google 的字数，所有音色合计
create or replace function public.tts_month_chars()
  returns bigint language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(chars), 0) from public.tts_spend
  where at >= (date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles') $$;

revoke all on function public.tts_pending(text, int, text) from public, anon, authenticated;
revoke all on function public.tts_month_chars() from public, anon, authenticated;
grant execute on function public.tts_pending(text, int, text) to service_role;
grant execute on function public.tts_month_chars() to service_role;

-- 公开读的存储桶（只放 MP3，单个文件不超过 1 MB；写入只有 service_role）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tts', 'tts', true, 1048576, array['audio/mpeg'])
on conflict (id) do update set public = true, file_size_limit = 1048576, allowed_mime_types = array['audio/mpeg'];

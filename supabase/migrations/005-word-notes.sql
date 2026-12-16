-- 005 单词go「词根与词源」全站共用（#146）。【目前只在 Demo 测试库执行】正式库等大版本更新时再定。回滚：005-word-notes.rollback.sql。
--
-- 规则：
--   1. word_notes：一个词一行，键 = 语言（en/ja/ko）+ 词 + 内容语言（hl，和 #145 同名，现在只有 zh-CN）。不记是谁生成的。
--   2. 登录用户只能读（未登录不能读：创始人 2026-12-17 定，未登录照旧提示登录）。任何用户都不能直接写、改、删。
--   3. 写入只经过 word_notes_put（只授权给 service_role，云端函数 word-notes 用）：先到先得，已有的行不覆盖，返回表里实际存的那行。
--   4. 词、字段长度、语言、内容语言都在表上加检查，不只靠函数。
--   5. 修内容：在后台删掉那一行（或按 model / created_at 批量删），下次有人打开会重新生成。
create table if not exists public.word_notes (
  lang text not null check (lang in ('en', 'ja', 'ko')),
  word text not null check (char_length(word) between 1 and 64 and word = normalize(word, NFC) and word = btrim(word)),
  hl text not null default 'zh-CN' check (hl in ('zh-CN')),
  root text not null default '' check (char_length(root) <= 200),
  ety text not null default '' check (char_length(ety) <= 200),
  model text not null check (char_length(model) between 1 and 100),
  created_at timestamptz not null default now(),
  primary key (lang, word, hl)
);
alter table public.word_notes enable row level security;
drop policy if exists word_notes_read on public.word_notes;
create policy word_notes_read on public.word_notes for select to authenticated using (true);
revoke all on public.word_notes from public, anon, authenticated;
grant select on public.word_notes to authenticated;

create or replace function public.word_notes_put(p_lang text, p_word text, p_hl text, p_root text, p_ety text, p_model text)
  returns table (lang text, word text, hl text, root text, ety text, model text, created_at timestamptz)
  language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.word_notes as w (lang, word, hl, root, ety, model)
    values (p_lang, p_word, p_hl, coalesce(p_root, ''), coalesce(p_ety, ''), p_model)
    on conflict on constraint word_notes_pkey do nothing;
  return query select w.lang, w.word, w.hl, w.root, w.ety, w.model, w.created_at from public.word_notes w
    where w.lang = p_lang and w.word = p_word and w.hl = p_hl;
end $$;
revoke all on function public.word_notes_put(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.word_notes_put(text, text, text, text, text, text) to service_role;

-- 云端函数查表（服务器端，一次最多 8 个词）
create or replace function public.word_notes_get(p_lang text, p_hl text, p_words text[])
  returns table (lang text, word text, hl text, root text, ety text, model text, created_at timestamptz)
  language sql stable security definer set search_path = public, pg_temp as $$
  select w.lang, w.word, w.hl, w.root, w.ety, w.model, w.created_at from public.word_notes w
   where w.lang = p_lang and w.hl = p_hl and w.word = any (p_words[1:8]) $$;
revoke all on function public.word_notes_get(text, text, text[]) from public, anon, authenticated;
grant execute on function public.word_notes_get(text, text, text[]) to service_role;

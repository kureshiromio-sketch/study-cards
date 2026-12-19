-- 回滚 007（词根词源的 sum 一行）。【目前只在 Demo 测试库执行】先把云端函数 word-notes 换回 007 之前的版本，再执行本文件。sum 列的内容会删除。
drop function if exists public.word_notes_put(text, text, text, text, text, text, text);
drop function if exists public.word_notes_get(text, text, text[]);
create function public.word_notes_get(p_lang text, p_hl text, p_words text[])
  returns table (lang text, word text, hl text, root text, ety text, model text, created_at timestamptz)
  language sql stable security definer set search_path = public, pg_temp as $$
  select w.lang, w.word, w.hl, w.root, w.ety, w.model, w.created_at from public.word_notes w
   where w.lang = p_lang and w.hl = p_hl and w.word = any (p_words[1:8]) $$;
revoke all on function public.word_notes_get(text, text, text[]) from public, anon, authenticated;
grant execute on function public.word_notes_get(text, text, text[]) to service_role;
alter table public.word_notes drop constraint if exists word_notes_sum_len;
alter table public.word_notes drop column if exists sum;

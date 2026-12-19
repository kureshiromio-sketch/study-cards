-- 007 词根词源加「整体解释」一行 sum（创始人 2026-12-19 定的单词卡改版）。【目前只在 Demo 测试库执行】需要先执行 005。回滚：007-word-notes-sum.rollback.sql。
--
-- sum：词根块下面那一行，格式「每块的意思 + … → 字面意思 → 现在的意思」，例如「不 + 相信 + 能…的 → 不能相信的 → 难以置信的」。
--   拆不开的词（cat、外来词、人名）是空字符串。最长 200 个字符。
-- 写入照旧只经 service_role 专用函数：word_notes_put 多一个参数 p_sum。表里已有这个词时 root、ety 照旧不覆盖（先到先得），
--   只有 sum 还是空的才补上（以前缓存的词，后来有人生成时补上这一行）。
-- 旧的 6 个参数的 word_notes_put 保留（部署新函数前的旧版云端函数还在用），写进去的 sum 是空的。
-- 注意：执行过 007 后不能再单独重新执行 005（word_notes_get 的返回列变了），要先执行 007 回滚。
alter table public.word_notes add column if not exists sum text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'word_notes_sum_len') then
    alter table public.word_notes add constraint word_notes_sum_len check (char_length(sum) <= 200);
  end if;
end $$;

create or replace function public.word_notes_put(p_lang text, p_word text, p_hl text, p_root text, p_ety text, p_model text, p_sum text)
  returns table (lang text, word text, hl text, root text, ety text, model text, created_at timestamptz, sum text)
  language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.word_notes as w (lang, word, hl, root, ety, model, sum)
    values (p_lang, p_word, p_hl, coalesce(p_root, ''), coalesce(p_ety, ''), p_model, coalesce(p_sum, ''))
    on conflict on constraint word_notes_pkey do update set sum = excluded.sum
      where w.sum = '' and excluded.sum <> '';
  return query select w.lang, w.word, w.hl, w.root, w.ety, w.model, w.created_at, w.sum from public.word_notes w
    where w.lang = p_lang and w.word = p_word and w.hl = p_hl;
end $$;
revoke all on function public.word_notes_put(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.word_notes_put(text, text, text, text, text, text, text) to service_role;

drop function if exists public.word_notes_get(text, text, text[]);
create function public.word_notes_get(p_lang text, p_hl text, p_words text[])
  returns table (lang text, word text, hl text, root text, ety text, model text, created_at timestamptz, sum text)
  language sql stable security definer set search_path = public, pg_temp as $$
  select w.lang, w.word, w.hl, w.root, w.ety, w.model, w.created_at, w.sum from public.word_notes w
   where w.lang = p_lang and w.hl = p_hl and w.word = any (p_words[1:8]) $$;
revoke all on function public.word_notes_get(text, text, text[]) from public, anon, authenticated;
grant execute on function public.word_notes_get(text, text, text[]) to service_role;

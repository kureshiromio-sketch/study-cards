-- 006 单词go 英语例句全站共用（#146 后续，创始人 2026-12-18 定）。【目前只在 Demo 测试库执行】需要先执行 005。回滚：006-word-sents.rollback.sql。
--
-- 规则（和 005 的词源共用表相同）：
--   1. word_sents：一个词一行，键 = 语言 + 词 + 内容语言（hl）。现在只收英语。sents 是这个词的例句数组，最多 8 句：
--      [{ en: 句子, m: 这句里的意思, p: 词性, zh?: 译文, hl, v: 校验规则版本, src: 型号 }]。不记是谁生成的。
--   2. 登录用户只能读；任何用户都不能直接写、改、删。未登录不能读。
--   3. 写入只经过 service_role 专用的函数（云端函数 word-notes 用）：
--      word_sents_add 追加句子（同一句不重复，满 8 句不再加，返回表里实际存的那行）；word_sents_zh 只给还没有译文的句子补译文。
--   4. 修内容：在后台删掉那一行（或用 jsonb 去掉某一句），下次有人打开会重新生成。
create table if not exists public.word_sents (
  lang text not null check (lang in ('en')),
  word text not null check (char_length(word) between 1 and 64 and word = normalize(word, NFC) and word = btrim(word)),
  hl text not null default 'zh-CN' check (hl in ('zh-CN')),
  sents jsonb not null default '[]'::jsonb check (jsonb_typeof(sents) = 'array' and jsonb_array_length(sents) <= 8 and octet_length(sents::text) <= 16000),
  updated_at timestamptz not null default now(),
  primary key (lang, word, hl)
);
alter table public.word_sents enable row level security;
drop policy if exists word_sents_read on public.word_sents;
create policy word_sents_read on public.word_sents for select to authenticated using (true);
revoke all on public.word_sents from public, anon, authenticated;
grant select on public.word_sents to authenticated;

-- 一句是否像样：en 是 1～300 字的文字，m、p、zh、hl、src 都是限长的文字（或没有）
create or replace function public.word_sents_ok(e jsonb) returns boolean language sql immutable as $$
  select coalesce(jsonb_typeof(e) = 'object'
     and jsonb_typeof(e->'en') = 'string' and char_length(e->>'en') between 1 and 300
     and coalesce(jsonb_typeof(e->'m') = 'string' and char_length(e->>'m') <= 20, e->'m' is null)
     and coalesce(jsonb_typeof(e->'p') = 'string' and char_length(e->>'p') <= 6, e->'p' is null)
     and coalesce(jsonb_typeof(e->'zh') = 'string' and char_length(e->>'zh') <= 300, e->'zh' is null)
     and coalesce(jsonb_typeof(e->'src') = 'string' and char_length(e->>'src') <= 100, e->'src' is null)
     and coalesce(jsonb_typeof(e->'hl') = 'string' and char_length(e->>'hl') <= 10, e->'hl' is null), false) $$;

create or replace function public.word_sents_add(p_lang text, p_word text, p_hl text, p_sents jsonb, p_max int default 8)
  returns table (lang text, word text, hl text, sents jsonb, updated_at timestamptz)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare cur jsonb; e jsonb; mx int := least(greatest(coalesce(p_max, 8), 0), 8);
begin
  if jsonb_typeof(p_sents) <> 'array' then raise exception '格式错误' using errcode = '22023'; end if;
  insert into public.word_sents as w (lang, word, hl) values (p_lang, p_word, p_hl) on conflict on constraint word_sents_pkey do nothing;
  select w.sents into cur from public.word_sents w where w.lang = p_lang and w.word = p_word and w.hl = p_hl for update;
  for e in select x from jsonb_array_elements(p_sents) x loop
    exit when jsonb_array_length(cur) >= mx;
    continue when not coalesce(public.word_sents_ok(e), false);
    continue when exists (select 1 from jsonb_array_elements(cur) y where lower(y->>'en') = lower(e->>'en'));
    cur := cur || jsonb_build_array(e);
  end loop;
  update public.word_sents w set sents = cur, updated_at = now() where w.lang = p_lang and w.word = p_word and w.hl = p_hl;
  return query select w.lang, w.word, w.hl, w.sents, w.updated_at from public.word_sents w where w.lang = p_lang and w.word = p_word and w.hl = p_hl;
end $$;

-- 补译文：p_items = [{ en, zh }]；只填还没有译文的句子，已有的不覆盖
create or replace function public.word_sents_zh(p_lang text, p_word text, p_hl text, p_items jsonb)
  returns table (lang text, word text, hl text, sents jsonb, updated_at timestamptz)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare cur jsonb; out jsonb := '[]'::jsonb; e jsonb; t text;
begin
  select w.sents into cur from public.word_sents w where w.lang = p_lang and w.word = p_word and w.hl = p_hl for update;
  if cur is null then return; end if;
  for e in select x from jsonb_array_elements(cur) x loop
    if coalesce(e->>'zh', '') = '' then
      select i->>'zh' into t from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) i where i->>'en' = e->>'en' and jsonb_typeof(i->'zh') = 'string' limit 1;
      t := left(btrim(coalesce(t, '')), 300);
      if t <> '' then e := e || jsonb_build_object('zh', t); end if;
    end if;
    out := out || jsonb_build_array(e);
  end loop;
  update public.word_sents w set sents = out, updated_at = now() where w.lang = p_lang and w.word = p_word and w.hl = p_hl;
  return query select w.lang, w.word, w.hl, w.sents, w.updated_at from public.word_sents w where w.lang = p_lang and w.word = p_word and w.hl = p_hl;
end $$;

create or replace function public.word_sents_get(p_lang text, p_hl text, p_words text[])
  returns table (lang text, word text, hl text, sents jsonb, updated_at timestamptz)
  language sql stable security definer set search_path = public, pg_temp as $$
  select w.lang, w.word, w.hl, w.sents, w.updated_at from public.word_sents w
   where w.lang = p_lang and w.hl = p_hl and w.word = any (p_words[1:8]) $$;

revoke all on function public.word_sents_ok(jsonb) from public, anon, authenticated;
revoke all on function public.word_sents_add(text, text, text, jsonb, int) from public, anon, authenticated;
revoke all on function public.word_sents_zh(text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.word_sents_get(text, text, text[]) from public, anon, authenticated;
grant execute on function public.word_sents_ok(jsonb) to service_role;
grant execute on function public.word_sents_add(text, text, text, jsonb, int) to service_role;
grant execute on function public.word_sents_zh(text, text, text, jsonb) to service_role;
grant execute on function public.word_sents_get(text, text, text[]) to service_role;

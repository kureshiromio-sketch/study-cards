-- 回滚 005（单词go 词根词源全站共用）。【目前只在 Demo 测试库执行】
-- 先在 Supabase 后台停用或删除云端函数 word-notes，再执行本文件。共用表里攒下的词源会全部删除；每个人自己的词源记录（items 表 wgn）不受影响，App 会退回各自请 AI 生成。
drop function if exists public.word_notes_put(text, text, text, text, text, text);
drop function if exists public.word_notes_get(text, text, text[]);
drop table if exists public.word_notes;

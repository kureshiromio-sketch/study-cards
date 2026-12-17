-- 回滚 006（单词go 英语例句全站共用）。【目前只在 Demo 测试库执行】
-- 先把云端函数 word-notes 换回只有词源的版本（或停用），再执行本文件。共用表里攒下的例句会全部删除；
-- 每个人自己的例句记录（items 表 wgs）不受影响，App 会退回各自请 AI 生成。
drop function if exists public.word_sents_add(text, text, text, jsonb, int);
drop function if exists public.word_sents_zh(text, text, text, jsonb);
drop function if exists public.word_sents_get(text, text, text[]);
drop function if exists public.word_sents_ok(jsonb);
drop table if exists public.word_sents;

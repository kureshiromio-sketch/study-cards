-- 回滚 008：删掉批量补写例句的暂存表（共用表 word_sents 里已写入的句子不受影响）。【只在 Demo 测试库】
drop table if exists public.sent_batch_out;
drop table if exists public.sent_batch_jobs;

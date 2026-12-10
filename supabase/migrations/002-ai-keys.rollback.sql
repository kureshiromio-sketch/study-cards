-- 回滚 002：删除函数和三张表，并删除 Vault 里由 002 写入的密钥密文。
-- 注意：回滚后服务器上的 AI 密钥全部删除，App 需要重新填写；用量记录和 AI 偏好也一起删除。
delete from vault.secrets where id in (select secret_id from public.ai_keys);
drop function if exists public.ai_key_set(text, text, text);
drop function if exists public.ai_key_delete(text);
drop function if exists public.ai_key_status();
drop function if exists public.ai_key_get(uuid, text);
drop function if exists public.ai_usage_begin(uuid);
drop function if exists public.ai_usage_add_tokens(uuid, bigint);
drop function if exists public.ai_today();
drop table if exists public.ai_usage;
drop table if exists public.ai_prefs;
drop table if exists public.ai_keys;

-- items 表 RLS 越权检查（IT14）。只在【测试项目】或确认可以的项目里运行；整段在事务里，最后 ROLLBACK，不留下任何数据。
-- 用法：把下面两个 uuid 换成两个测试账号的 id（Authentication → Users 里复制），整段粘贴到 SQL Editor 运行，看 NOTICE 输出。
-- 每一项输出 PASS 或 FAIL；任何 FAIL 说明服务端没有挡住越权访问，不要上线。有 FAIL 时最后会报错（psql 非零退出，SQL Editor 显示红色错误）。
begin;
do $$
declare
  a uuid := '00000000-0000-0000-0000-00000000000a';  -- 测试账号 A
  b uuid := '00000000-0000-0000-0000-00000000000b';  -- 测试账号 B
  n int;
  f int := 0;
begin
  -- 以 B 的身份写一条记录
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.items(user_id, id, kind, data, updated_at) values (b, 'rls-check-b', 'rlscheck', '{"secret":"B"}', 1);
  execute 'reset role';
  -- 切换成 A
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.items where user_id = b;
  raise notice '% 1. A 读不到 B 的记录（看到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n; f := f + (n <> 0)::int;
  update public.items set data = '{"hacked":true}' where user_id = b; get diagnostics n = row_count;
  raise notice '% 2. A 改不了 B 的记录（改到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n; f := f + (n <> 0)::int;
  delete from public.items where user_id = b; get diagnostics n = row_count;
  raise notice '% 3. A 删不了 B 的记录（删到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n; f := f + (n <> 0)::int;
  begin
    insert into public.items(user_id, id, kind, data, updated_at) values (b, 'rls-forge', 'rlscheck', '{}', 1);
    raise notice 'FAIL 4. A 用 B 的 user_id 写入成功了'; f := f + 1;
  exception when insufficient_privilege then raise notice 'PASS 4. A 用 B 的 user_id 写入被拒绝';
  end;
  begin
    insert into public.items(user_id, id, kind, data, updated_at) values (a, 'rls-check-b', 'rlscheck', '{}', 1)
      on conflict (user_id, id) do update set data = excluded.data;
    raise notice 'PASS 5. A 写自己的同 id 记录不影响 B（主键含 user_id）';
  exception when others then raise notice 'FAIL 5. %', sqlerrm; f := f + 1;
  end;
  execute 'reset role';
  select count(*) into n from public.items where user_id = b and id = 'rls-check-b' and data->>'secret' = 'B';
  raise notice '% 6. B 的记录原样保留', case when n = 1 then 'PASS' else 'FAIL' end; f := f + (n <> 1)::int;
  -- 未登录（anon）
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  execute 'set local role anon';
  begin
    select count(*) into n from public.items;
    raise notice '% 7. 未登录读到 % 条', case when n = 0 then 'PASS' else 'FAIL' end, n; f := f + (n <> 0)::int;
  exception when insufficient_privilege then raise notice 'PASS 7. 未登录无权读取';
  end;
  execute 'reset role';
  -- 词根词源共用表（迁移 005，#146）：执行过 005 才检查。登录用户只能读；登录和未登录都写不进、改不了、删不掉
  if to_regclass('public.word_notes') is not null then
    insert into public.word_notes(lang, word, root, ety, model) values ('en', 'rls-check', 'R', 'E', 'm') on conflict do nothing;
    perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into n from public.word_notes where word = 'rls-check';
    raise notice '% 8. 登录用户能读共用词源表', case when n = 1 then 'PASS' else 'FAIL' end; f := f + (n <> 1)::int;
    begin insert into public.word_notes(lang, word, root, ety, model) values ('en', 'rls-forge', 'x', 'x', 'm'); raise notice 'FAIL 9. 登录用户直接写进了共用词源表'; f := f + 1;
    exception when insufficient_privilege then raise notice 'PASS 9. 登录用户写共用词源表被拒绝'; end;
    begin update public.word_notes set root = 'hacked' where word = 'rls-check'; get diagnostics n = row_count; raise notice '% 10. 登录用户改共用词源表（改到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n; f := f + (n <> 0)::int;
    exception when insufficient_privilege then raise notice 'PASS 10. 登录用户改共用词源表被拒绝'; end;
    begin delete from public.word_notes where word = 'rls-check'; get diagnostics n = row_count; raise notice '% 11. 登录用户删共用词源表（删到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n; f := f + (n <> 0)::int;
    exception when insufficient_privilege then raise notice 'PASS 11. 登录用户删共用词源表被拒绝'; end;
    begin perform public.word_notes_put('en', 'rls-forge', 'zh-CN', 'x', 'x', 'm'); raise notice 'FAIL 12. 登录用户调用了共用词源表的写入函数'; f := f + 1;
    exception when insufficient_privilege then raise notice 'PASS 12. 登录用户调用写入函数被拒绝'; end;
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    execute 'set local role anon';
    begin select count(*) into n from public.word_notes; raise notice '% 13. 未登录读到共用词源表 % 条', case when n = 0 then 'PASS' else 'FAIL' end, n; f := f + (n <> 0)::int;
    exception when insufficient_privilege then raise notice 'PASS 13. 未登录无权读共用词源表'; end;
    begin insert into public.word_notes(lang, word, root, ety, model) values ('en', 'rls-forge', 'x', 'x', 'm'); raise notice 'FAIL 14. 未登录写进了共用词源表'; f := f + 1;
    exception when insufficient_privilege then raise notice 'PASS 14. 未登录写共用词源表被拒绝'; end;
    execute 'reset role';
    select count(*) into n from public.word_notes where word = 'rls-forge' or root = 'hacked';
    raise notice '% 15. 共用词源表没被改动', case when n = 0 then 'PASS' else 'FAIL' end; f := f + (n <> 0)::int;
  else
    raise notice 'NOT RUN 8～15. 没有共用词源表（没执行迁移 005）';
  end if;
  if f > 0 then raise exception 'RLS 检查有 % 项 FAIL，不要上线', f; end if;
  raise notice 'RLS 检查全部 PASS';
end $$;
rollback;

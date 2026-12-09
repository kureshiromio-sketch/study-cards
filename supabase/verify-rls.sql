-- items 表 RLS 越权检查（IT14）。只在【测试项目】或确认可以的项目里运行；整段在事务里，最后 ROLLBACK，不留下任何数据。
-- 用法：把下面两个 uuid 换成两个测试账号的 id（Authentication → Users 里复制），整段粘贴到 SQL Editor 运行，看 NOTICE 输出。
-- 每一项输出 PASS 或 FAIL；任何 FAIL 说明服务端没有挡住越权访问，不要上线。
begin;
do $$
declare
  a uuid := '00000000-0000-0000-0000-00000000000a';  -- 测试账号 A
  b uuid := '00000000-0000-0000-0000-00000000000b';  -- 测试账号 B
  n int;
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
  raise notice '% 1. A 读不到 B 的记录（看到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n;
  update public.items set data = '{"hacked":true}' where user_id = b; get diagnostics n = row_count;
  raise notice '% 2. A 改不了 B 的记录（改到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n;
  delete from public.items where user_id = b; get diagnostics n = row_count;
  raise notice '% 3. A 删不了 B 的记录（删到 % 条）', case when n = 0 then 'PASS' else 'FAIL' end, n;
  begin
    insert into public.items(user_id, id, kind, data, updated_at) values (b, 'rls-forge', 'rlscheck', '{}', 1);
    raise notice 'FAIL 4. A 用 B 的 user_id 写入成功了';
  exception when insufficient_privilege then raise notice 'PASS 4. A 用 B 的 user_id 写入被拒绝';
  end;
  begin
    insert into public.items(user_id, id, kind, data, updated_at) values (a, 'rls-check-b', 'rlscheck', '{}', 1)
      on conflict (user_id, id) do update set data = excluded.data;
    raise notice 'PASS 5. A 写自己的同 id 记录不影响 B（主键含 user_id）';
  exception when others then raise notice 'FAIL 5. %', sqlerrm;
  end;
  execute 'reset role';
  select count(*) into n from public.items where user_id = b and id = 'rls-check-b' and data->>'secret' = 'B';
  raise notice '% 6. B 的记录原样保留', case when n = 1 then 'PASS' else 'FAIL' end;
  -- 未登录（anon）
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  execute 'set local role anon';
  begin
    select count(*) into n from public.items;
    raise notice '% 7. 未登录读到 % 条', case when n = 0 then 'PASS' else 'FAIL' end, n;
  exception when insufficient_privilege then raise notice 'PASS 7. 未登录无权读取';
  end;
  execute 'reset role';
end $$;
rollback;

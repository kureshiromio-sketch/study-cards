#!/usr/bin/env bash
# 在真实 PostgreSQL 上验证 supabase/migrations/005-word-notes.sql（单词go 词根词源全站共用，#146）和 006-word-sents.sql（英语例句全站共用）。
# 用法：PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test" bash tests/pg/word-notes.sh
# 需要先执行过 tests/pg/supabase-shim.sql；本脚本会执行 vault-shim（建 service_role）、005、005 回滚、再执行 005。
# 用 authenticated / anon / service_role 角色模拟 PostgREST 调用。不能代替真实 Supabase（网关、Edge Function）。
set -uo pipefail
P=${PSQL:-psql}
DIR=$(cd "$(dirname "$0")/../.." && pwd)
A=00000000-0000-0000-0000-00000000000a
pass=0; fail=0
ok() { echo "PASS  $1  $2"; pass=$((pass+1)); }
no() { echo "FAIL  $1  $2"; fail=$((fail+1)); }
as() {
  local who=$1; shift
  local pre
  case $who in
    anon) pre="set role anon;" ;;
    svc) pre="set role service_role;" ;;
    *) pre="set role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$who\",\"role\":\"authenticated\"}', false) \\g /dev/null" ;;
  esac
  local out
  out=$($P -qAt -v ON_ERROR_STOP=1 2>&1 <<SQL
$pre
$1
SQL
) && echo "$out" || echo "ERR:$(echo "$out" | grep -o 'ERROR: .*' | head -1)"
}
expect() { local id=$1 want=$2 got=$3 what=$4; if [[ "$got" == $want ]]; then ok "$id" "$what"; else no "$id" "$what（实际：$got）"; fi; }
mig() { $P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/supabase/migrations/$1" >/dev/null; }
$P -q -v ON_ERROR_STOP=1 -c "set client_min_messages=warning" -f "$DIR/tests/pg/vault-shim.sql" >/dev/null || { echo "Vault 模拟执行失败"; exit 1; }
# 上一次运行留下了 007 的话先回滚（007 改了 word_notes_get 的返回列，005 不能直接覆盖）
$P -qAt -c "select 1 from information_schema.columns where table_name = 'word_notes' and column_name = 'sum'" | grep -q 1 && mig 007-word-notes-sum.rollback.sql
mig 005-word-notes.sql || { echo "迁移 005 执行失败"; exit 1; }
mig 005-word-notes.sql || { echo "迁移 005 重复执行失败"; exit 1; }
$P -q -c "delete from public.word_notes" >/dev/null

put() { as svc "select root || '|' || ety || '|' || model from public.word_notes_put($1);"; }
expect W1 "satisfy-root|satisfy-ety|gpt-6-luna" "$(put "'en', 'satisfy', 'zh-CN', 'satisfy-root', 'satisfy-ety', 'gpt-6-luna'")" "云端函数（service_role）能写入，返回存下的那行"
expect W2 "satisfy-root|satisfy-ety|gpt-6-luna" "$(put "'en', 'satisfy', 'zh-CN', 'BAD', 'BAD', 'other-model'")" "同一个词再写：不覆盖，返回第一份"
expect W3 "1" "$($P -qAt -c "select count(*) from public.word_notes where word = 'satisfy'")" "表里只有一行"
expect W4 "ERR:*" "$(put "'fr', 'chat', 'zh-CN', 'r', 'e', 'm'")" "只收 en/ja/ko"
expect W5 "ERR:*" "$(put "'en', 'satisfy', 'en', 'r', 'e', 'm'")" "内容语言只收已知值（zh-CN）"
expect W6 "ERR:*" "$(put "'en', 'long', 'zh-CN', repeat('x', 201), 'e', 'm'")" "词根超过 200 字被拒绝"
expect W7 "ERR:*" "$(put "'en', 'long2', 'zh-CN', 'r', repeat('x', 201), 'm'")" "词源超过 200 字被拒绝"
expect W8 "ERR:*" "$(put "'ja', U&'\\30AB\\3099', 'zh-CN', 'r', 'e', 'm'")" "没做 NFC 归一的词被拒绝"
expect W9 "ERR:*" "$(put "'en', '', 'zh-CN', 'r', 'e', 'm'")" "空词被拒绝"
expect W10 "ERR:*" "$(put "'en', ' padded', 'zh-CN', 'r', 'e', 'm'")" "前后带空格的词被拒绝"
expect W11 "ERR:*" "$(put "'en', 'nomodel', 'zh-CN', 'r', 'e', ''")" "没有型号被拒绝"
expect W12 "*" "$(put "'ja', 'カ', 'zh-CN', '', '', 'claude-haiku-5-5'")" "NFC 的日语词能写入（词根词源可以为空）"

# 读：登录用户能读，未登录不能读
expect R1 "satisfy-root" "$(as $A "select root from public.word_notes where lang = 'en' and word = 'satisfy';")" "登录用户能读共用表"
expect R2 "ERR:*" "$(as anon "select count(*) from public.word_notes;")" "未登录不能读共用表"
# 写：登录用户和未登录都写不进、改不了、删不掉
expect U1 "ERR:*" "$(as $A "insert into public.word_notes(lang, word, root, ety, model) values ('en', 'hack', 'x', 'x', 'm');")" "登录用户直接插入被拒绝"
expect U2 "ERR:*" "$(as $A "update public.word_notes set root = 'hacked' where word = 'satisfy';")" "登录用户直接改被拒绝"
expect U3 "ERR:*" "$(as $A "delete from public.word_notes where word = 'satisfy';")" "登录用户直接删被拒绝"
expect U4 "ERR:*" "$(as anon "insert into public.word_notes(lang, word, root, ety, model) values ('en', 'hack', 'x', 'x', 'm');")" "未登录插入被拒绝"
expect U5 "ERR:*" "$(as $A "select * from public.word_notes_put('en', 'hack', 'zh-CN', 'x', 'x', 'm');")" "登录用户调用写入函数被拒绝"
expect U6 "ERR:*" "$(as anon "select * from public.word_notes_put('en', 'hack', 'zh-CN', 'x', 'x', 'm');")" "未登录调用写入函数被拒绝"
expect U7 "ERR:*" "$(as $A "select * from public.word_notes_get('zh-CN', 'en', array['satisfy']);")" "登录用户调用服务器端查表函数被拒绝"
expect U8 "satisfy-root" "$(as $A "select root from public.word_notes where word = 'satisfy';")" "以上尝试之后内容没变"
expect U9 "0" "$($P -qAt -c "select count(*) from public.word_notes where word = 'hack'")" "以上尝试之后没有多出行"

# 服务器端查表：按语言、内容语言过滤，一次最多 8 个词
for w in a1 a2 a3 a4 a5 a6 a7 a8 a9; do put "'en', '$w', 'zh-CN', 'r', 'e', 'm'" >/dev/null; done
expect G1 "satisfy" "$(as svc "select word from public.word_notes_get('en', 'zh-CN', array['satisfy', 'nothere']);")" "查表只返回有的词"
expect G2 "8" "$(as svc "select count(*) from public.word_notes_get('en', 'zh-CN', array['a1','a2','a3','a4','a5','a6','a7','a8','a9']);")" "一次最多查 8 个词"
expect G3 "0" "$(as svc "select count(*) from public.word_notes_get('ja', 'zh-CN', array['satisfy']);")" "不同语言的词互不相通"

# 回滚：表和函数都删掉；items 不受影响；再执行一次 005 能恢复
before=$($P -qAt -c "select count(*) from public.items")
mig 005-word-notes.rollback.sql && expect B1 "0" "$($P -qAt -c "select count(*) from pg_class where relname = 'word_notes'")" "回滚后共用表已删除" || no B1 "回滚执行失败"
expect B2 "0" "$($P -qAt -c "select count(*) from pg_proc where proname like 'word_notes_%'")" "回滚后函数已删除"
expect B3 "$before" "$($P -qAt -c "select count(*) from public.items")" "回滚不影响 items"
mig 005-word-notes.sql && expect B4 "0" "$($P -qAt -c "select count(*) from public.word_notes")" "回滚后重新执行 005 正常" || no B4 "重新执行失败"

# ---------- 006 英语例句共用表 ----------
mig 006-word-sents.sql || { echo "迁移 006 执行失败"; exit 1; }
mig 006-word-sents.sql || { echo "迁移 006 重复执行失败"; exit 1; }
$P -q -c "delete from public.word_sents" >/dev/null
add() { as svc "select jsonb_array_length(sents) || '|' || coalesce(sents->0->>'en', '') from public.word_sents_add($1);"; }
S1='[{"en":"I run every day.","m":"跑","p":"v","hl":"zh-CN","v":2,"src":"m"},{"en":"She runs fast.","m":"跑","p":"v"}]'
expect S1 "2|I run every day." "$(add "'en', 'run', 'zh-CN', '$S1'::jsonb")" "云端函数能写入例句"
expect S2 "3|I run every day." "$(add "'en', 'run', 'zh-CN', '[{\"en\":\"i run EVERY day.\"},{\"en\":\"We run home.\"}]'::jsonb")" "同一句（不分大小写）不重复，新句追加在后面，旧句不变"
big=$(python3 -c "import json;print(json.dumps([{'en':'Sentence %d here.'%i} for i in range(20)]))")
expect S3 "8|I run every day." "$(add "'en', 'run', 'zh-CN', '$big'::jsonb")" "一个词最多 8 句"
expect S4 "8|*" "$(add "'en', 'run', 'zh-CN', '[{\"en\":\"More one.\"}]'::jsonb")" "满了不再加"
expect S5 "0|" "$(add "'en', 'bad', 'zh-CN', '[{\"en\":\"\"},{\"en\":5},{\"m\":\"x\"},{\"en\":\"ok\",\"m\":\"$(printf 'x%.0s' {1..30})\"},\"str\"]'::jsonb")" "格式不对的句子（空句、不是文字、意思超长）不收"
expect S6 "ERR:*" "$(add "'en', 'run', 'zh-CN', '{\"en\":\"x\"}'::jsonb")" "不是数组被拒绝"
expect S7 "ERR:*" "$(add "'ja', 'ねこ', 'zh-CN', '[]'::jsonb")" "现在只收英语"
expect S8 "ERR:*" "$(add "'en', ' run', 'zh-CN', '[]'::jsonb")" "前后带空格的词被拒绝"
zh() { as svc "select sents->0->>'zh' || '|' || coalesce(sents->1->>'zh', '-') from public.word_sents_zh($1);"; }
expect Z1 "我每天跑步。|-" "$(zh "'en', 'run', 'zh-CN', '[{\"en\":\"I run every day.\",\"zh\":\" 我每天跑步。 \"}]'::jsonb")" "补译文（去空白）"
expect Z2 "我每天跑步。|-" "$(zh "'en', 'run', 'zh-CN', '[{\"en\":\"I run every day.\",\"zh\":\"改掉\"}]'::jsonb")" "已有译文不覆盖"
expect Z3 "" "$(zh "'en', 'nothere', 'zh-CN', '[]'::jsonb")" "没有这个词时什么都不做"
expect R3 "8" "$(as $A "select jsonb_array_length(sents) from public.word_sents where word = 'run';")" "登录用户能读例句共用表"
expect R4 "ERR:*" "$(as anon "select count(*) from public.word_sents;")" "未登录不能读例句共用表"
expect U10 "ERR:*" "$(as $A "insert into public.word_sents(lang, word, sents) values ('en', 'hack', '[]');")" "登录用户直接插入例句被拒绝"
expect U11 "ERR:*" "$(as $A "update public.word_sents set sents = '[]' where word = 'run';")" "登录用户直接改例句被拒绝"
expect U12 "ERR:*" "$(as $A "delete from public.word_sents;")" "登录用户直接删例句被拒绝"
expect U13 "ERR:*" "$(as $A "select * from public.word_sents_add('en', 'hack', 'zh-CN', '[{\"en\":\"x\"}]'::jsonb);")" "登录用户调用写入函数被拒绝"
expect U14 "ERR:*" "$(as $A "select * from public.word_sents_zh('en', 'run', 'zh-CN', '[]'::jsonb);")" "登录用户调用补译文函数被拒绝"
expect U15 "ERR:*" "$(as anon "select * from public.word_sents_add('en', 'hack', 'zh-CN', '[{\"en\":\"x\"}]'::jsonb);")" "未登录调用写入函数被拒绝"
expect U16 "8" "$($P -qAt -c "select jsonb_array_length(sents) from public.word_sents where word = 'run'")" "以上尝试之后内容没变"
expect G4 "run" "$(as svc "select word from public.word_sents_get('en', 'zh-CN', array['run', 'nothere']);")" "服务器端查表"
expect C1 "ERR:*" "$({ $P -qAt -v ON_ERROR_STOP=1 -c "update public.word_sents set sents = (select jsonb_agg(x) from generate_series(1, 9) x) where word = 'run'" 2>&1 || true; } | grep -q 'violates check constraint' && echo ERR:x)" "表上限制：超过 8 句写不进去"
mig 006-word-sents.rollback.sql && expect B5 "0" "$($P -qAt -c "select count(*) from pg_class where relname = 'word_sents'")" "回滚 006 后例句共用表已删除" || no B5 "回滚 006 失败"
expect B6 "1" "$($P -qAt -c "select count(*) from pg_class where relname = 'word_notes'")" "回滚 006 不影响词源共用表"
mig 006-word-sents.sql && ok B7 "回滚后重新执行 006 正常" || no B7 "重新执行 006 失败"

# ---------- 007 词根词源的整体解释 sum ----------（直接读写表用超级用户，本地模拟里 service_role 没有表权限）
mig 007-word-notes-sum.sql || { echo "迁移 007 执行失败"; exit 1; }
mig 007-word-notes-sum.sql || { echo "迁移 007 重复执行失败"; exit 1; }
$P -qAt -c "insert into public.word_notes (lang, word, hl, root, ety, model) values ('en', 'sumold', 'zh-CN', 'r', 'e', 'm') on conflict do nothing" >/dev/null
expect M1 "" "$($P -qAt -c "select sum from public.word_notes where word = 'sumold'")" "旧记录的 sum 是空字符串"
expect M2 "*a + b → c*" "$(as svc "select sum from public.word_notes_put('en', 'sumold', 'zh-CN', 'R2', 'E2', 'm2', 'a + b → c')")" "旧记录 sum 为空时补上"
expect M3 "r|e|a + b → c" "$($P -qAt -c "select root || '|' || ety || '|' || sum from public.word_notes where word = 'sumold'")" "补 sum 时 root、ety 不覆盖"
as svc "select 1 from public.word_notes_put('en', 'sumold', 'zh-CN', 'R3', 'E3', 'm3', 'x + y → z')" >/dev/null
expect M4 "a + b → c" "$($P -qAt -c "select sum from public.word_notes where word = 'sumold'")" "已有 sum 不覆盖"
as svc "select 1 from public.word_notes_put('en', 'sumnew', 'zh-CN', 'r', 'e', 'm', '')" >/dev/null
expect M5 "" "$($P -qAt -c "select sum from public.word_notes where word = 'sumnew'")" "新词 sum 可以为空"
expect M6 "*a + b → c*" "$(as svc "select sum from public.word_notes_get('en', 'zh-CN', array['sumold'])")" "word_notes_get 返回 sum"
expect M7 "ERR:*" "$(as "$A" "select * from public.word_notes_put('en', 'zz', 'zh-CN', 'r', 'e', 'm', 's')")" "登录用户不能调用新的 put"
expect M8 "ERR:*" "$(as svc "select 1 from public.word_notes_put('en', 'sumlong', 'zh-CN', 'r', 'e', 'm', repeat('长', 201))")" "sum 超过 200 字被拒"
expect M9 "*" "$(as "$A" "select sum from public.word_notes where word = 'sumold'")" "登录用户能读 sum 列"
mig 007-word-notes-sum.rollback.sql && expect M10 "0" "$($P -qAt -c "select count(*) from information_schema.columns where table_name = 'word_notes' and column_name = 'sum'")" "回滚 007 后 sum 列已删除" || no M10 "回滚 007 失败"
expect M11 "r" "$(as svc "select root from public.word_notes_get('en', 'zh-CN', array['sumold'])")" "回滚后旧的 get 照常可用"
mig 007-word-notes-sum.sql && ok M12 "回滚后重新执行 007 正常" || no M12 "重新执行 007 失败"

echo "word-notes: $pass passed, $fail failed"
[ $fail -eq 0 ]

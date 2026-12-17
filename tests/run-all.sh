#!/usr/bin/env bash
# 全部可自动化的测试（模拟环境：假 Supabase、AI 全部拦截）。在仓库根目录运行：bash tests/run-all.sh [日志目录]
set -uo pipefail
OUT=${1:-/tmp/study-cards-test-logs}; mkdir -p "$OUT"
python3 -m http.server 8765 >/dev/null 2>&1 & SRV=$!; trap 'kill $SRV' EXIT; sleep 1
# 每组打印最后两行；有失败时把失败的那几行也打印出来（CI 的日志里直接看得到是哪一项，不用下载日志包）
rc=0; run() { local name=$1; shift; echo "== $name"; "$@" > "$OUT/$name.log" 2>&1 || { rc=1; grep -E "^(FAIL|not ok|✗)" "$OUT/$name.log" | head -20 | cut -c1-600; }; tail -2 "$OUT/$name.log"; }
run 0-imports node tests/integration/check-imports.mjs
run 0b-i18n node tools/i18n.mjs check
run 1-guard env OUT="$OUT/guard.json" node tests/integration/guard.test.cjs
run 1b-sync-ids env OUT="$OUT/sync-ids.json" node tests/integration/sync-ids.test.cjs
run 2-apps env OUT="$OUT/apps.json" node tests/integration/apps.test.cjs
run 3-wordgo-core node wordgo/tests/core.test.mjs
run 3b-wordgo-vocab-v2 node wordgo/tests/vocab-v2.test.mjs
run 3c-wordgo-vocab-profile node wordgo/tests/vocab-profile.test.mjs
run 3d-wordgo-vocab-v21 node wordgo/tests/vocab-v21.test.mjs
run 4-wordgo-guard node wordgo/tests/guard.run.cjs
run 5-wordgo-ui node wordgo/tests/ui.test.cjs
run 6-learn node tests/regression/learn/t2.js
run 6b-learn-gen node tests/regression/learn/gen.test.cjs
run 6e-learn-ui node tests/regression/learn/ui.test.cjs
run 6f-learn-press node tests/regression/learn/press.test.cjs
run 6g-learn-sounds node tests/regression/learn/sounds.test.mjs
run 6c-learn-gen-handler node tests/learn-gen/handler.test.mjs
run 6d-learn-gen-build node tools/build-learn-gen.mjs --check
run 6h-word-notes-handler node tests/word-notes/handler.test.mjs
run 6h2-word-sents-handler node tests/word-notes/sents.test.mjs
run 6i-word-notes-build node tools/build-word-notes.mjs --check
mkdir -p /tmp/reader-fix && cp tests/regression/reader/fixtures/* /tmp/reader-fix/
run 7-reader env FIX=/tmp/reader-fix/ OUT="$OUT/reader.json" node tests/regression/reader/regression-suite.js
run 7b-reader-layout node tests/regression/reader/qbtn-overlap.cjs
# 第二轮（R17）专项。R07 需要集成前的旧版放在 /old/（同源），没有就记 NOT RUN。
# 固定用集成前的 main（0674c45，IndexedDB 版本 1）：集成版上线后 origin/main 已经是新版，不能再当「旧版」用
OLD_SHA=0674c45e957f2625134b155454776593b8d8381f
[ -f old/app.js ] || { git fetch -q --depth=1 origin $OLD_SHA && git worktree add -q --detach old FETCH_HEAD; } >/dev/null 2>&1 || echo "（旧版 main 副本准备失败，R07 记 NOT RUN）"
run 8-store env OUT="$OUT/store.json" node tests/integration/store.test.cjs
run 9-round2 env OUT="$OUT/round2.json" node tests/integration/round2.test.cjs
run 9b-round3 env OUT="$OUT/round3.json" node tests/integration/round3.test.cjs
run 9c-round4 env OUT="$OUT/round4.json" node tests/integration/round4.test.cjs
run 9d-manifest node tests/integration/manifest.test.cjs
run 9d-sw-shell node tests/integration/sw-shell.test.mjs
# 日语分词库在共用位置 vendor/kuromoji/（#61）：自带服务器（8767 端口），含已安装用户升级、回滚；基线提交取不到时记 NOT RUN 并算失败
run 9d-vendor node tests/integration/vendor.test.cjs
run 9d-press node tests/integration/press.test.cjs
# Demo 版和正式版隔离（tools/demo/）：自带服务器（8771 端口），含版本号规则、同时安装、本地数据隔离、Demo 更新不覆盖正式版
run 9d-demo node tests/integration/demo.test.cjs
run 9d-ui node tests/integration/ui.test.cjs
run 9d-auth env OUT="$OUT/auth.json" node tests/integration/auth.test.cjs
# AI 密钥只写不读 + 云端代发（shared/ai.js、supabase/functions/ai-proxy、迁移 002）
run 9e-ai env OUT="$OUT/ai.json" node tests/integration/ai.test.cjs
run 9i-stall node tests/integration/stall.test.cjs
run 9f-ai-proxy node tests/ai/proxy.test.mjs
run 9f-ai-client node tests/ai/client.test.mjs
run 9f-ai-call node tests/ai/ai-call.test.mjs
run 9g-ai-proxy-build node tools/build-ai-proxy.mjs --check
run 9h-ai-deno bash tests/ai/deno-run.sh
# 真实 PostgreSQL（设置了 PSQL 才运行，例如 PSQL="psql -h /tmp/pg -p 5433 -U postgres -d sc_test"）
if [ -n "${PSQL:-}" ]; then run 10-pg-r06 bash tests/pg/r06-late-commit.sh; run 11-pg-version-guard bash tests/pg/version-guard.sh; run 11b-pg-learn-gen bash tests/pg/learn-gen.sh; run 12-pg-verify-rls $PSQL -v ON_ERROR_STOP=1 -f supabase/verify-rls.sql; run 14-pg-ai-keys bash tests/pg/ai-keys.sh; run 15-pg-ai-hardening bash tests/pg/ai-hardening.sh; run 16-pg-word-notes bash tests/pg/word-notes.sh; [ -n "${PGHOST_ARGS:-}" ] && run 13-pg-ci-propagation bash tests/pg/ci-propagation.sh .; else echo "== PostgreSQL 测试 NOT RUN（没有设置 PSQL）"; fi
exit $rc

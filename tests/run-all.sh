#!/usr/bin/env bash
# 全部可自动化的测试（模拟环境：假 Supabase、AI 全部拦截）。在仓库根目录运行：bash tests/run-all.sh [日志目录]
set -u
OUT=${1:-/tmp/study-cards-test-logs}; mkdir -p "$OUT"
python3 -m http.server 8765 >/dev/null 2>&1 & SRV=$!; trap 'kill $SRV' EXIT; sleep 1
rc=0; run() { local name=$1; shift; echo "== $name"; "$@" > "$OUT/$name.log" 2>&1 || rc=1; tail -2 "$OUT/$name.log"; }
run 0-imports node tests/integration/check-imports.mjs
run 1-guard env OUT="$OUT/guard.json" node tests/integration/guard.test.cjs
run 2-apps env OUT="$OUT/apps.json" node tests/integration/apps.test.cjs
run 3-wordgo-core node wordgo/tests/core.test.mjs
run 4-wordgo-guard node wordgo/tests/guard.run.cjs
run 5-wordgo-ui node wordgo/tests/ui.test.cjs
run 6-learn node tests/regression/learn/t2.js
mkdir -p /tmp/reader-fix && cp tests/regression/reader/fixtures/* /tmp/reader-fix/
run 7-reader env FIX=/tmp/reader-fix/ OUT="$OUT/reader.json" node tests/regression/reader/regression-suite.js
exit $rc

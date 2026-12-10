#!/usr/bin/env bash
# 运行一组测试并按统一格式记录证据：commit_sha、环境与版本、执行命令、实际结果（日志里的 PASS/FAIL 汇总）、退出码、日志路径。
# 用法：bash tests/evidence.sh <证据目录> <组名> <被测代码目录> -- <命令…>
set -uo pipefail
OUT=$1; NAME=$2; CODE=$3; shift 4
mkdir -p "$OUT"; LOG="$OUT/$NAME.log"
SHA=$(git -C "$CODE" rev-parse HEAD 2>/dev/null)$(git -C "$CODE" diff --quiet HEAD -- . ':!tests' 2>/dev/null || echo "+未提交改动")
ENV="node $(node -v 2>/dev/null); chromium $(node -e "try{console.log(require('playwright').chromium.executablePath().match(/chromium[-_](\d+)/)?.[1]||'?')}catch{console.log('?')}" 2>/dev/null); $(psql --version 2>/dev/null | head -1); PG 服务端 $(${PSQL:-false} -Atc 'show server_version' 2>/dev/null || echo '-'); BASE=${BASE:-http://localhost:8765/}"
"$@" > "$LOG" 2>&1; RC=$?
SUM=$(grep -E "^SUMMARY|共 [0-9]+ 项|passed|FAILS [0-9]+|^PASS 导入" "$LOG" | tail -1)
python3 - "$OUT/manifest.jsonl" <<PY
import json, sys
open(sys.argv[1], "a").write(json.dumps({"group": """$NAME""", "commit_sha": """$SHA""", "env": """$ENV""", "command": """$*""", "result": """$SUM""", "exit_code": $RC, "log": """$LOG"""}, ensure_ascii=False) + "\n")
PY
echo "$NAME rc=$RC $SUM"
exit 0

#!/usr/bin/env bash
# R3-04：验证「数据库测试失败 ⇒ CI job 失败」。按 GitHub Actions 的规则在本地执行某个版本的 postgres job：
#   读取 <仓库目录>/.github/workflows/integration.yml 里 postgres job 的每个 run 步骤，
#   用 GitHub 会用的 shell 执行（没写 shell：bash -e；写了 shell: bash：bash --noprofile --norc -eo pipefail），任何一步非零就算 job 失败。
#   每种故障用一个全新的数据库；建表步骤（第一个 run）之后注入故障。
# 用法：PGHOST_ARGS="-h /tmp/pg -p 5433 -U postgres" bash tests/pg/ci-propagation.sh <仓库目录>
set -uo pipefail
REPO=$(cd "${1:-.}" && pwd)
H=${PGHOST_ARGS:--h localhost -U postgres}
HERE=$(cd "$(dirname "$0")" && pwd)
python3 - "$REPO/.github/workflows/integration.yml" > /tmp/ci-steps.txt <<'PY'
import sys, yaml, json
w = yaml.safe_load(open(sys.argv[1])); job = w["jobs"]["postgres"]
dflt = ((w.get("defaults") or {}).get("run") or {}).get("shell") or ((job.get("defaults") or {}).get("run") or {}).get("shell")
for s in job["steps"]:
    if "run" not in s or s.get("if") == "always()" or "ci-propagation" in s["run"]: continue
    print(json.dumps({"run": s["run"], "shell": s.get("shell") or dflt}))
PY
overall=0
for fault in none rls late guard; do
  psql $H -q -d postgres -c "drop database if exists sc_prop" -c "create database sc_prop" >/dev/null
  export PSQL="psql $H -d sc_prop" PG_FAULT=""
  rc=0; i=0
  while IFS= read -r line; do
    run=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["run"])' "$line"); sh=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["shell"] or "")' "$line")
    if [ "$sh" = bash ]; then cmd=(bash --noprofile --norc -eo pipefail -c "$run"); else cmd=(bash -e -c "$run"); fi
    (cd "$REPO" && "${cmd[@]}") > /tmp/ci-prop-$fault-$i.log 2>&1; r=$?
    [ $r -ne 0 ] && { rc=$r; break; }
    if [ $i -eq 0 ]; then bash "$HERE/inject-fault.sh" "$fault" >/dev/null || { rc=99; break; }; fi
    i=$((i+1))
  done < /tmp/ci-steps.txt
  if [ "$fault" = none ]; then want=0; [ $rc -eq 0 ] && res=PASS || res=FAIL; else want="非零"; [ $rc -ne 0 ] && res=PASS || res=FAIL; fi
  echo "$res  故障=$fault  job 退出码=$rc（应为 $want，停在第 $((i+1)) 步）"
  [ $res = PASS ] || overall=1
done
psql $H -q -d postgres -c "drop database if exists sc_prop" >/dev/null
echo "SUMMARY 失败传播 $([ $overall = 0 ] && echo PASS || echo FAIL)"
exit $overall

#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 恢复：默认进入"临时库演练"模式，绝不碰生产库
# 用法：
#   infra/scripts/restore.sh <备份文件.dump>                  # 演练：灌入临时库并自检后删除
#   infra/scripts/restore.sh <备份文件.dump> --target mydb     # 演练：指定临时库名（保留，便于人工查看）
#   infra/scripts/restore.sh <备份文件.dump> --prod [--yes]    # 生产恢复：覆盖 botc 库（破坏性）
# 生产恢复的影响：当前库数据被替换为备份时点数据（丢失备份点之后的全部对局），
# api 会停机约 1~3 分钟，恢复后客户端需刷新。必须先取得确认再执行 --prod。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

DUMP=""
MODE="drill"
TARGET=""
ASSUME_YES=0

while (($# > 0)); do
  case "$1" in
    --drill) MODE="drill" ;;
    --prod) MODE="prod" ;;
    --target)
      shift
      TARGET="${1:-}"
      ;;
    --yes) ASSUME_YES=1 ;;
    -h | --help)
      sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*) die "未知参数：$1" ;;
    *)
      [[ -z "${DUMP}" ]] || die "只能指定一个备份文件"
      DUMP="$1"
      ;;
  esac
  shift
done

[[ -n "${DUMP}" ]] || die "缺少备份文件路径"
[[ -f "${DUMP}" ]] || die "备份文件不存在：${DUMP}"
require_cmd docker
require_env_file

psql_db() {
  local db="$1"
  shift
  # 生产镜像以 POSTGRES_USER=botc 建库，超级用户就是 botc，没有 postgres 角色
  compose exec -T postgres psql -U botc -d "${db}" -v ON_ERROR_STOP=1 "$@"
}

restore_into() {
  local db="$1"
  log "恢复 ${DUMP} → ${db}"
  compose exec -T postgres pg_restore -U botc -d "${db}" \
    --no-owner --no-privileges --exit-on-error < "${DUMP}" \
    || die "pg_restore 失败（目标库 ${db}）"
}

sanity_check() {
  local db="$1" tables rows
  tables="$(psql_db "${db}" -tAc "select count(*) from information_schema.tables where table_schema='public'")"
  log "表数量：${tables}"
  ((tables >= 5)) || die "表数量异常（${tables}），恢复结果不可信"
  rows="$(psql_db "${db}" -tAc "select count(*) from games" 2>/dev/null || echo "?")"
  log "games 行数：${rows}"
}

if [[ "${MODE}" == "drill" ]]; then
  TARGET="${TARGET:-botc_drill_$(date -u +%Y%m%d%H%M%S)}"
  [[ "${TARGET}" != "botc" ]] || die "演练模式不允许使用生产库名 botc"

  log "演练模式：临时库 ${TARGET}"
  psql_db postgres -c "DROP DATABASE IF EXISTS \"${TARGET}\" WITH (FORCE);"
  psql_db postgres -c "CREATE DATABASE \"${TARGET}\" OWNER botc;"
  restore_into "${TARGET}"
  sanity_check "${TARGET}"

  if [[ -z "${KEEP_DRILL_DB:-}" ]]; then
    psql_db postgres -c "DROP DATABASE \"${TARGET}\" WITH (FORCE);"
    log "演练通过，已删除临时库 ${TARGET}"
  else
    log "演练通过，保留临时库 ${TARGET}（KEEP_DRILL_DB=1）"
  fi
  exit 0
fi

# ---------------- 生产恢复（破坏性） ----------------
warn "即将用 ${DUMP} 覆盖生产库 botc：备份点之后的对局数据将丢失"
if [[ "${ASSUME_YES}" -ne 1 ]]; then
  printf '输入 RESTORE-PROD 确认：'
  read -r answer
  [[ "${answer}" == "RESTORE-PROD" ]] || die "确认口令不匹配，已取消"
fi

# 先把当前库再备份一次，避免"恢复错文件"变成不可逆事故
"${SCRIPT_DIR}/backup.sh" --label "pre-restore" || die "恢复前备份失败，已取消恢复"

log "停止 api（释放数据库连接）"
compose stop api

psql_db postgres -c "DROP DATABASE IF EXISTS botc WITH (FORCE);"
psql_db postgres -c "CREATE DATABASE botc OWNER botc;"
restore_into "botc"
sanity_check "botc"

log "启动 api"
compose up -d --wait --wait-timeout 180 api || warn "api 未在超时内就绪，检查日志"

web_bind="$(env_get WEB_BIND 127.0.0.1)"
web_port="$(env_get WEB_PORT 8080)"
wait_http "http://${web_bind}:${web_port}/healthz" 20 3 || warn "入口 /healthz 不通，需人工排查"

log "生产恢复完成；对局状态由事件日志回放，客户端刷新页面即可"

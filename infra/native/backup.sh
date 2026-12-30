#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 备份：pg_dump 自定义格式 + sha256 + 角色（globals）+ 保留期清理
#
# 用法：
#   sudo bash infra/native/backup.sh [--label <文本>] [--keep <天>] [--no-globals] [--drill]
#
#   --label   给这次备份打标签（如 pre-upgrade-20260105）
#   --keep    保留天数（默认 .env 的 BACKUP_KEEP_DAYS，缺省 14）
#   --drill   恢复演练：把 dump 灌进临时库 botc_verify_<stamp> 校验表数后自动删除
#             （需要 botc 用户有 CREATEDB 权限，或临时改用 postgres 超级用户）
#
# 说明：
#   - 不停止 API，pg_dump 是事务一致快照；
#   - 复用 1Panel 已有 PostgreSQL：优先进容器调用 pg_dump，避免宿主机客户端版本不匹配；
#   - 目录默认 /var/backups/botc（700），文件 600；含口令哈希的 globals 也在其中。
# 建议 crontab（每日 03:10）：
#   10 3 * * * /usr/bin/bash /opt/botc/infra/native/backup.sh >> /var/log/botc-backup.log 2>&1
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

LABEL=""
KEEP_DAYS=""
DRILL=0
WITH_GLOBALS=1
while (($# > 0)); do
  case "$1" in
    --label) shift; LABEL="${1:-}" ;;
    --keep) shift; KEEP_DAYS="${1:-}" ;;
    --no-globals) WITH_GLOBALS=0 ;;
    --drill) DRILL=1 ;;
    -h | --help) sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

require_env_file
require_cmd node
pg_prepare
pg_guard_client_version
pg_server_version >/dev/null || die "连不上数据库：检查 DATABASE_URL 与 1Panel PostgreSQL 容器状态"

BACKUP_DIR="$(env_get BACKUP_DIR "${DEFAULT_BACKUP_DIR}")"
KEEP_DAYS="${KEEP_DAYS:-$(env_get BACKUP_KEEP_DAYS 14)}"
umask 077
if [[ "${BOTC_LOCK_HELD:-0}" != "1" ]]; then acquire_lock backup; fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"
avail_kb="$(df -Pk "${BACKUP_DIR}" | awk 'NR==2 {print $4}')"
((avail_kb > 1024 * 1024)) || die "备份目录可用空间 < 1GB（${avail_kb}KB），先清理再备份"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP="${BACKUP_DIR}/botc-${STAMP}.dump"
if [[ -n "${LABEL}" ]]; then log "备份标签：${LABEL}"; fi
log "开始 pg_dump → ${DUMP}（模式：${PG_MODE}）"

if ! pg_run pg_dump -Fc -Z6 --no-owner --no-privileges < /dev/null >"${DUMP}.part"; then
  rm -f "${DUMP}.part"
  die "pg_dump 失败（检查 .env 的 DATABASE_URL、账号权限、PG_CONTAINER）"
fi
size_bytes="$(stat -c %s "${DUMP}.part" 2>/dev/null || echo 0)"
((size_bytes > 20 * 1024)) || {
  rm -f "${DUMP}.part"
  die "备份文件异常偏小（${size_bytes}B），视为失败"
}
mv "${DUMP}.part" "${DUMP}"
chmod 600 "${DUMP}"

# 备份不可读 = 没有备份：立刻用 pg_restore --list 校验归档结构
pg_run pg_restore --list <"${DUMP}" >/dev/null || die "备份归档校验失败：${DUMP}"
( cd "${BACKUP_DIR}" && sha256sum "$(basename "${DUMP}")" >"$(basename "${DUMP}").sha256" )

if ((WITH_GLOBALS == 1)); then
  pg_run pg_dumpall --globals-only < /dev/null >"${BACKUP_DIR}/globals-${STAMP}.sql" ||
    warn "pg_dumpall --globals-only 失败（角色信息缺失，不影响主备份）"
fi

if ((DRILL == 1)); then
  VERIFY_DB="botc_verify_${STAMP//[-:]/}"
  VERIFY_DB="${VERIFY_DB:0:60}"
  log "恢复演练：建临时库 ${VERIFY_DB}"
  if ! pg_run psql -v ON_ERROR_STOP=1 -c "create database \"${VERIFY_DB}\"" >/dev/null < /dev/null; then
    warn "无法建临时库（${PG_USER} 缺 CREATEDB 权限？）。可授权后重试：ALTER ROLE ${PG_USER} CREATEDB;"
    die "恢复演练未完成"
  fi
  drill_failed=0
  pg_run pg_restore --no-owner --no-privileges -d "${VERIFY_DB}" <"${DUMP}" >/dev/null 2>&1 || drill_failed=1
  tables="$(pg_run psql -tA -d "${VERIFY_DB}" -c "select count(*) from information_schema.tables where table_schema='public'" < /dev/null | tr -d '[:space:]')"
  pg_run psql -v ON_ERROR_STOP=1 -c "drop database if exists \"${VERIFY_DB}\" with (force)" >/dev/null < /dev/null ||
    warn "临时库 ${VERIFY_DB} 删除失败，请手工 drop"
  if ((drill_failed == 1)); then die "恢复演练失败：pg_restore 返回非 0（dump 可能不完整）"; fi
  ((tables >= 5)) || die "恢复演练失败：临时库只有 ${tables} 张表，明显不对"
  log "恢复演练通过：临时库恢复出 ${tables} 张表并已清理"
fi

find "${BACKUP_DIR}" -maxdepth 1 -type f \
  \( -name 'botc-*.dump' -o -name 'botc-*.dump.sha256' -o -name 'globals-*.sql' \) \
  -mtime +"${KEEP_DAYS}" -print -delete 2>/dev/null || warn "清理旧备份失败（可忽略）"

log "备份完成：$(basename "${DUMP}") $(numfmt --to=iec "${size_bytes}" 2>/dev/null || echo "${size_bytes}B")；保留 ${KEEP_DAYS} 天"
log "异地拷贝建议：rsync -a ${BACKUP_DIR}/ <备份机>:/backup/botc/"

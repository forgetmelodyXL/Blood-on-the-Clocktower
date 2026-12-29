#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 备份：pg_dump 自定义格式 + sha256 + 全局对象（角色）+ 保留期清理
# 用法：infra/scripts/backup.sh [--label <文本>]
# 建议 crontab（宿主机，每日 03:10）：
#   10 3 * * * /srv/botc/infra/scripts/backup.sh >> /var/log/botc-backup.log 2>&1
# 说明：
#   - 不停止 postgres，pg_dump 是事务一致快照
#   - 落在宿主机目录（默认 /srv/botc/backup，可用 BACKUP_DIR 覆盖），便于 rsync 到异地
#   - globals 文件含口令哈希，目录权限 700 / 文件 600
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

LABEL=""
while (($# > 0)); do
  case "$1" in
    --label)
      shift
      LABEL="${1:-}"
      ;;
    -h | --help)
      sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

require_cmd docker
require_env_file
BACKUP_DIR="${BACKUP_DIR:-$(env_get BACKUP_DIR /srv/botc/backup)}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-$(env_get BACKUP_KEEP_DAYS 14)}"
umask 077
acquire_lock backup

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

# 磁盘余量：至少留 1GB，避免备份把盘写满导致数据库不可写
avail_kb="$(df -Pk "${BACKUP_DIR}" | awk 'NR==2 {print $4}')"
((avail_kb > 1024 * 1024)) || die "备份目录所在分区可用空间 < 1GB（${avail_kb}KB）"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP="${BACKUP_DIR}/botc-${STAMP}.dump"
GLOBALS="${BACKUP_DIR}/globals-${STAMP}.sql"
if [[ -n "${LABEL}" ]]; then
  log "备份标签：${LABEL}"
fi

compose ps --status running --services | grep -qx postgres \
  || die "postgres 容器未运行，无法备份"

log "开始 pg_dump → ${DUMP}"
# 容器内通过 unix socket 连接，走 peer/trust，无需口令；-T 关闭 TTY
compose exec -T postgres pg_dump -U botc -d botc -Fc -Z6 --no-owner --no-privileges \
  > "${DUMP}.part" || { rm -f "${DUMP}.part"; die "pg_dump 失败"; }

size_bytes="$(stat -c %s "${DUMP}.part" 2>/dev/null || echo 0)"
((size_bytes > 20 * 1024)) || { rm -f "${DUMP}.part"; die "备份文件异常偏小（${size_bytes}B），视为失败"; }

mv "${DUMP}.part" "${DUMP}"
chmod 600 "${DUMP}"

# 立刻用 pg_restore --list 验证归档可读（备份不可读=没有备份）
compose exec -T postgres pg_restore --list < "${DUMP}" > /dev/null \
  || die "备份归档校验失败：${DUMP}"

( cd "${BACKUP_DIR}" && sha256sum "$(basename "${DUMP}")" > "$(basename "${DUMP}").sha256" )

# 全局对象（角色等）：恢复时需要，重建空库时使用
compose exec -T postgres pg_dumpall -U botc --globals-only > "${GLOBALS}" \
  || warn "pg_dumpall --globals-only 失败（不影响主备份）"

# 保留期清理
find "${BACKUP_DIR}" -maxdepth 1 -type f \
  \( -name 'botc-*.dump' -o -name 'botc-*.dump.sha256' -o -name 'globals-*.sql' \) \
  -mtime +"${KEEP_DAYS}" -print -delete || warn "清理旧备份失败（可忽略）"

log "备份完成：$(basename "${DUMP}") $(numfmt --to=iec "${size_bytes}" 2>/dev/null || echo "${size_bytes}B")；保留 ${KEEP_DAYS} 天"
log "异地拷贝建议：rsync -av --delete ${BACKUP_DIR}/ <外部目标>:/backup/botc/"

#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 升级：发布前备份 → 快照当前产物 → 同步源码 → 依赖/构建 → 版本闸门+迁移 → 重启 → 校验
#       失败自动回滚到上一份构建产物（数据库不回滚：迁移只做向后兼容变更）
#
# 用法：
#   sudo bash infra/native/upgrade.sh --source /tmp/botc-src-<版本> [--version <版本号>]
#   sudo bash infra/native/upgrade.sh --source . --skip-backup --version 20260105-abc1234
#
# 参数：
#   --source DIR     新代码所在目录（默认本脚本所在仓库根；与 /opt/botc 相同时视为原地升级）
#   --version V      版本号（默认 git 短 sha，取不到则时间戳），用于 .releases 快照与 CURRENT
#   --skip-backup    跳过发布前数据库备份（不推荐）
#   --skip-build     只同步源码，不装依赖/不构建/不迁移
#   --yes            非交互（不再确认）
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

SRC="${REPO_ROOT}"
VERSION=""
SKIP_BACKUP=0
SKIP_BUILD=0
ASSUME_YES=0
while (($# > 0)); do
  case "$1" in
    --source) shift; SRC="${1:-}" ;;
    --version) shift; VERSION="${1:-}" ;;
    --skip-backup) SKIP_BACKUP=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --yes) ASSUME_YES=1 ;;
    -h | --help) sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

require_root
require_env_file
validate_env || die "配置未通过校验，先修好 ${ENV_FILE}"
[[ -f "${SRC}/package.json" ]] || die "--source 指向的目录不像仓库根：${SRC}"

acquire_lock deploy

if ((ASSUME_YES == 0)) && [[ -t 0 ]]; then
  read -r -p "将发布新版本（服务重启约 2-10 秒不可用），继续？[y/N] " ans
  if [[ "${ans}" != "y" && "${ans}" != "Y" ]]; then die "已取消"; fi
fi

OLD_VERSION="$(current_version)"
if [[ -z "${VERSION}" ]]; then
  VERSION="$(git -C "${SRC}" rev-parse --short HEAD 2>/dev/null || true)"
  [[ -n "${VERSION}" ]] || VERSION="$(date +%Y%m%d-%H%M%S)"
fi
log "升级目标版本：${VERSION}（当前：${OLD_VERSION:-未记录}）"

if ((SKIP_BACKUP == 0)); then
  log "=== 1/6 发布前数据库备份 ==="
  BOTC_LOCK_HELD=1 bash "${NATIVE_DIR}/backup.sh" --label "pre-upgrade-${VERSION}" ||
    die "发布前备份失败，已中止升级（可用 --skip-backup 跳过，但不推荐）"
else
  warn "已跳过发布前备份（--skip-backup）"
fi

log "=== 2/6 快照当前构建产物 ==="
if [[ -n "${OLD_VERSION}" ]]; then
  snapshot_release "${OLD_VERSION}"
else
  warn "没有 CURRENT 记录（首次由旧方式部署？），本次不做快照，失败将无法自动回滚"
fi

log "=== 3/6 同步源码 ==="
if [[ "$(cd "${SRC}" && pwd -P)" == "$(cd "${APP_DIR}" && pwd -P)" ]]; then
  log "源目录即 ${APP_DIR}，跳过文件同步（原地升级）"
else
  sync_source "${SRC}"
fi
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"

log "=== 4/6 依赖 + 构建 ==="
if ((SKIP_BUILD == 0)); then
  install_deps
  build_app

  log "=== 5/6 数据库迁移（含版本口径闸门） ==="
  app_env
  if ! pg_baseline_ok; then
    warn "当前 PostgreSQL 非基准版本（16）且未放行：先在独立库验证（生产库不动）"
    bash "${NATIVE_DIR}/migrate.sh" --verify ||
      die "数据库版本验证未通过：已中止升级，旧版本仍在服务；请按 README §10 改用原生 PG16"
  fi
  bash "${NATIVE_DIR}/migrate.sh" ||
    die "迁移失败：已中止，服务仍是旧版本；数据库处于迁移前状态"
else
  warn "跳过依赖/构建/迁移（--skip-build）"
fi

log "=== 6/6 重启并校验 ==="
restart_service
if ! wait_http "$(local_health_url)" 30 2; then
  warn "新版本未通过健康检查，开始回滚到 ${OLD_VERSION:-上一份快照}"
  journalctl -u "${SERVICE}" -n 40 --no-pager >&2 || true
  if [[ -n "${OLD_VERSION}" && -d "${RELEASES_DIR}/${OLD_VERSION}/apps/api/dist" ]]; then
    restore_release "${OLD_VERSION}"
    restart_service
    wait_http "$(local_health_url)" 30 2 || warn "回滚后健康检查仍失败，请手工排查"
    die "升级失败，已回滚到 ${OLD_VERSION}"
  fi
  die "升级失败且没有可回滚的快照，请人工处理"
fi

if [[ -n "$(web_root)" ]]; then
  sync_static
else
  warn "WEB_ROOT 为空，未同步静态资源（前端可能仍是旧版本）"
fi

if [[ "${OLD_VERSION}" != "${VERSION}" ]]; then
  set_version_pointer PREVIOUS "${OLD_VERSION}"
  set_version_pointer CURRENT "${VERSION}"
fi
prune_releases 5
log "升级完成：${VERSION}"
log "回看发布记录：ls -1 ${RELEASES_DIR}；回滚：sudo bash ${NATIVE_DIR}/rollback.sh"

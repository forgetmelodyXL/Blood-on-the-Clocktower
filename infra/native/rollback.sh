#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 回滚：把构建产物换回某份快照并重启（可选同时恢复数据库 dump）
#
# 用法：
#   sudo bash infra/native/rollback.sh --list                 # 看当前/上一版/所有快照
#   sudo bash infra/native/rollback.sh                        # 回滚到上一版（交互确认）
#   sudo bash infra/native/rollback.sh --to <版本> --yes       # 指定快照，非交互
#   sudo bash infra/native/rollback.sh --to <版本> --db-dump /var/backups/botc/botc-xxx.dump --yes
#
# 重要：
#   - 默认只回滚代码，不回滚数据库。迁移是"只扩不缩"的，旧代码可以跑在新库上；
#     若必须连库一起回，用 --db-dump（会 DROP/重建全部对象，彻底覆盖当前数据，不可撤销）。
#   - 快照只含 apps/api/dist 与 apps/web/dist；源码仍是最近一次升级后的版本。
#     需要连源码一起回，请把对应版本的源码包重新执行 upgrade.sh（或备份中的源码 tar）。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

ORIG_ARGS=("$@")

TARGET=""
LIST=0
ASSUME_YES=0
DB_DUMP=""
while (($# > 0)); do
  case "$1" in
    --to) shift; TARGET="${1:-}" ;;
    --list) LIST=1 ;;
    --yes) ASSUME_YES=1 ;;
    --db-dump) shift; DB_DUMP="${1:-}" ;;
    -h | --help) sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

require_env_file

# v1.23：release 布局（current 软链）下的回滚统一走 upgrade.sh；旧 .releases 快照仅兼容旧装法
if [[ -L "${CURRENT_LINK}" ]]; then
  warn "检测到 v1.23 release 布局：转调 upgrade.sh --rollback（库不回滚）"
  exec bash "${NATIVE_DIR}/upgrade.sh" --rollback "${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}"
fi

CUR="$(current_version)"
PREV="$(previous_version)"

if ((LIST == 1)); then
  printf '当前版本：%s\n上一版本：%s\n快照目录：%s\n\n' \
    "${CUR:-未记录}" "${PREV:-未记录}" "${RELEASES_DIR}"
  printf '%-24s %-24s %s\n' "版本" "创建时间" "备注"
  while IFS= read -r v; do
    [[ -n "${v}" ]] || continue
    created="$(sed -n 's/^created=//p' "${RELEASES_DIR}/${v}/RELEASE" 2>/dev/null || true)"
    note=""
    if [[ "${v}" == "${CUR}" ]]; then note="← 当前"; fi
    if [[ "${v}" == "${PREV}" ]]; then note="${note} (上一版)"; fi
    printf '%-24s %-24s %s\n' "${v}" "${created:-?}" "${note}"
  done < <(list_releases)
  exit 0
fi

require_root

# ---- 选目标版本 ----
if [[ -z "${TARGET}" ]]; then
  if [[ -n "${PREV}" && -d "${RELEASES_DIR}/${PREV}/apps/api/dist" ]]; then
    TARGET="${PREV}"
  else
    TARGET="$(list_releases | grep -vxF "${CUR:-__none__}" | head -n 1 || true)"
  fi
fi
[[ -n "${TARGET}" ]] || die "没有可用快照（--list 查看）。首次发布前不会产生快照。"
[[ -d "${RELEASES_DIR}/${TARGET}/apps/api/dist" ]] || die "快照不存在：${RELEASES_DIR}/${TARGET}"
[[ "${TARGET}" != "${CUR}" ]] || die "目标版本就是当前版本（${CUR}），无需回滚"

# ---- DB dump 前置校验 ----
if [[ -n "${DB_DUMP}" ]]; then
  [[ -f "${DB_DUMP}" && -r "${DB_DUMP}" ]] || die "找不到可读的 dump 文件：${DB_DUMP}"
  pg_prepare
fi

cat <<EOF
即将回滚：
  代码/前端：${CUR:-未记录} → ${TARGET}
  数据库    ：$([[ -n "${DB_DUMP}" ]] && echo "恢复到 ${DB_DUMP}（覆盖当前数据，不可撤销）" || echo "不回滚（沿用当前库）")
EOF
if ((ASSUME_YES == 0)); then
  if [[ ! -t 0 ]]; then
    die "非交互环境请加 --yes 明确确认"
  fi
  read -r -p "确认执行？[y/N] " ans
  if [[ "${ans}" != "y" && "${ans}" != "Y" ]]; then die "已取消"; fi
fi

acquire_lock deploy

if [[ -n "${DB_DUMP}" ]]; then
  log "停止服务（避免恢复期间连接占用）"
  systemctl stop "${SERVICE}"
  log "恢复数据库 ← ${DB_DUMP}"
  pg_run pg_restore --clean --if-exists --no-owner --no-privileges -d "${PG_DB}" <"${DB_DUMP}" ||
    die "pg_restore 失败：数据库可能处于半恢复状态，请立即用最近一次可用 dump 重试"
  log "数据库恢复完成"
fi

restore_release "${TARGET}"
if [[ -n "$(web_root)" ]]; then sync_static; else warn "WEB_ROOT 为空，未同步静态资源"; fi

if systemctl is-active --quiet "${SERVICE}"; then
  restart_service
else
  systemctl start "${SERVICE}"
fi
wait_http "$(local_health_url)" 30 2 || {
  journalctl -u "${SERVICE}" -n 40 --no-pager >&2 || true
  die "回滚后健康检查未通过，请人工排查（服务可能已不可用）"
}

set_version_pointer CURRENT "${TARGET}"
if [[ -n "${CUR}" ]]; then set_version_pointer PREVIOUS "${CUR}"; fi
log "回滚完成：${CUR:-未记录} → ${TARGET}"

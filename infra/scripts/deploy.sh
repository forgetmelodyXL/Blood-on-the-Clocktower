#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 发布：备份 → 本地构建 api/web → 迁移 → 启动 → 校验 → 记录版本；失败回滚镜像
# 用法：infra/scripts/deploy.sh <tag> [--skip-backup] [--pull-base] [--no-rollback]
#   <tag>        必填，形如 2026.01.05-8f3c21a；禁止 latest（回滚要靠它定位本地镜像）
#   --pull-base  构建时拉取最新基础镜像（默认用本机缓存，境内网络更稳）
#   --skip-backup 跳过发布前备份（仅在确认刚备份过时使用）
#   --no-rollback 健康检查失败时不自动回滚
# 说明：不再从 ghcr 拉取业务镜像；镜像由服务器本地 docker compose build 产出，
#      tag 相同即视为同一版本，旧 tag 镜像保留在本机用于快速回滚。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

usage() {
  sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

SERVICES=(postgres api web)
TAG=""
SKIP_BACKUP=0
PULL_BASE=0
NO_ROLLBACK=0

while (($# > 0)); do
  case "$1" in
    --skip-backup) SKIP_BACKUP=1 ;;
    --pull-base) PULL_BASE=1 ;;
    --no-rollback) NO_ROLLBACK=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) die "未知参数：$1（见 --help）" ;;
    *)
      [[ -z "${TAG}" ]] || die "只能指定一个 tag（已有：${TAG}）"
      TAG="$1"
      ;;
  esac
  shift
done

[[ -n "${TAG}" ]] || { usage; die "缺少 <tag>"; }
[[ "${TAG}" =~ ^[A-Za-z0-9._-]+$ ]] || die "tag 只允许字母数字 . _ -：${TAG}"
[[ "${TAG}" != "latest" ]] || die "生产禁止 latest：请使用不可变 tag（如 2026.01.05-8f3c21a）"

require_cmd docker
require_cmd curl
require_cmd flock
require_env_file
docker_compose_version_ok || die "需要 Docker Compose v2.24+（up --wait / mem_limit）"
[[ -f "${COMPOSE_FILE}" ]] || die "找不到 ${COMPOSE_FILE}"
acquire_lock deploy
umask 077

WEB_PORT="$(env_get WEB_PORT 8080)"
WEB_BIND="$(env_get WEB_BIND 127.0.0.1)"
HEALTH_URL="http://${WEB_BIND}:${WEB_PORT}/healthz"
PUBLIC_ORIGIN="$(env_get PUBLIC_ORIGIN)"
[[ -n "${PUBLIC_ORIGIN}" ]] || die "PUBLIC_ORIGIN 未设置（形如 https://botc.example.com）"
PREV_TAG="$(env_get API_TAG)"
[[ "${PREV_TAG}" != "CHANGE_ME_first_release_tag" ]] || PREV_TAG=""

log "发布开始：${PREV_TAG:-<首次部署>} → ${TAG}（入口 ${HEALTH_URL}）"

# ---- 0. 预检 ----
compose config -q || die "compose 配置无效（检查 .env 是否缺必填项）"
avail_kb="$(df -Pk "${INFRA_DIR}" | awk 'NR==2 {print $4}')"
((avail_kb > 4 * 1024 * 1024)) || die "可用磁盘 < 4GB（当前 ${avail_kb}KB）：本地构建需要空间，先清理"
mem_avail_mb="$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)"
if ((mem_avail_mb < 1500)); then
  warn "可用内存 ${mem_avail_mb}MB，构建可能 OOM；建议先 compose stop api 或加 swap（见部署文档）"
fi

# ---- 1. 发布前备份 ----
if [[ "${SKIP_BACKUP}" -eq 1 ]]; then
  warn "已跳过发布前备份（--skip-backup）"
else
  "${SCRIPT_DIR}/backup.sh" --label "pre-deploy-${TAG}" || die "备份失败，已终止发布（旧版本仍在运行）"
fi

# ---- 2. 本地构建（境内 2C4G：并发已在 Dockerfile 内收紧）----
BUILD_ARGS=()
[[ "${PULL_BASE}" -eq 1 ]] && BUILD_ARGS+=(--pull)
log "开始构建 api + web（内存紧张时可能数分钟无输出，属正常）"
if ! compose_tag "${TAG}" build "${BUILD_ARGS[@]}" api web; then
  die "镜像构建失败：常见原因是内存不足或 npm registry 不可达（见 docs/R1-服务器本地构建部署.md §4）"
fi

# ---- 3. 数据库迁移（向后兼容；失败则不动运行中的旧版本）----
"${SCRIPT_DIR}/migrate.sh" --tag "${TAG}" || die "迁移失败，未切换镜像"

# ---- 4. 启动新版本 ----
rollback() {
  if [[ "${NO_ROLLBACK}" -eq 1 ]]; then
    warn "--no-rollback：跳过自动回滚"
    return 1
  fi
  if [[ -z "${PREV_TAG}" ]]; then
    warn "没有上一版本 tag 可回滚，需人工处理"
    return 1
  fi
  if ! image_exists "${PREV_TAG}"; then
    warn "上一版本镜像 ${PREV_TAG} 不在本机（可能被清理），无法快速回滚"
    return 1
  fi
  log "回滚镜像到 ${PREV_TAG}"
  compose_tag "${PREV_TAG}" up -d --remove-orphans --wait --wait-timeout 180 "${SERVICES[@]}" \
    || warn "回滚启动未在超时内就绪"
  wait_http "${HEALTH_URL}" 10 2 || { warn "回滚后仍不健康，立即人工介入"; return 1; }
  log "已回滚到 ${PREV_TAG}（.env 未改动）"
  warn "注意：数据库迁移不会自动回退；若本次迁移含破坏性变更，按发布说明人工处理"
  return 0
}

if ! compose_tag "${TAG}" up -d --remove-orphans --wait --wait-timeout 300 "${SERVICES[@]}"; then
  warn "容器启动/健康检查失败"
  compose ps || true
  compose logs --tail 80 api web || true
  rollback || true
  exit 1
fi

# ---- 5. 校验：容器内入口（含 /healthz → api → db 全链路）----
if ! wait_http "${HEALTH_URL}" 15 2; then
  warn "本机 ${HEALTH_URL} 不通"
  compose logs --tail 40 web || true
  rollback || true
  exit 1
fi

# ---- 6. 记录版本（成功后写 .env；镜像保留在本机供回滚）----
env_set API_TAG "${TAG}"
env_set PREV_API_TAG "${PREV_TAG}"
api_image="$(env_get API_IMAGE ghcr.io/forgetmelodyxl/botc-api)"
web_image="$(env_get WEB_IMAGE ghcr.io/forgetmelodyxl/botc-web)"
api_id="$(docker image inspect "${api_image}:${TAG}" --format '{{.Id}}' 2>/dev/null || true)"
web_id="$(docker image inspect "${web_image}:${TAG}" --format '{{.Id}}' 2>/dev/null || true)"

log "发布成功：${TAG}"
log "  api image: ${api_id:-未知}"
log "  web image: ${web_id:-未知}"
log "  外部验收：${PUBLIC_ORIGIN}/healthz（需 1Panel 反代已指向 ${WEB_BIND}:${WEB_PORT}）"
log "  回滚命令：infra/scripts/rollback.sh ${PREV_TAG:-<上一个 tag>}"

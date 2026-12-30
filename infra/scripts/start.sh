#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 离线包日常启动/重启：只拉起已 load 的镜像，不构建、不迁移
# 用法：sudo infra/scripts/start.sh
# 迁移请显式执行 infra/scripts/migrate.sh --tag <tag>（升级流程见 README）
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_cmd docker
require_cmd curl
require_env_file
docker_compose_version_ok || die "需要 Docker Compose v2.24+"
[[ -f "${COMPOSE_FILE}" ]] || die "找不到 ${COMPOSE_FILE}"

TAG="$(env_get API_TAG)"
[[ -n "${TAG}" && "${TAG}" != latest ]] || die "API_TAG 未设置或为 latest"

compose config -q || die "compose 配置无效（检查 .env）"
compose up -d --remove-orphans --wait --wait-timeout 300 postgres api web \
  || { compose ps || true; compose logs --tail 80 api web || true; die "启动或健康检查失败"; }

WEB_BIND="$(env_get WEB_BIND 127.0.0.1)"
WEB_PORT="$(env_get WEB_PORT 8080)"
wait_http "http://${WEB_BIND}:${WEB_PORT}/healthz" 20 2 || die "健康检查失败"
compose ps
log "启动完成：${TAG}"

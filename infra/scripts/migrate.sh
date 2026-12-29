#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 数据库迁移（扩展-收缩策略里的"扩展"阶段；必须幂等、向后兼容）
# 用法：infra/scripts/migrate.sh [--tag <tag>] [--dry-run]
#   --tag      用指定镜像的迁移入口执行（默认用 .env 里的 API_TAG）
#   --dry-run  只打印将要执行的命令与镜像
# 迁移入口固定为镜像内 `node dist/migrate.js`；不要用 api 容器启动时自动迁移
# （多容器/重启场景下不可控，且失败会导致进程反复重启）
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

TAG=""
DRY_RUN=0
while (($# > 0)); do
  case "$1" in
    --tag)
      shift
      TAG="${1:-}"
      ;;
    --dry-run) DRY_RUN=1 ;;
    -h | --help)
      sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

require_cmd docker
require_env_file
[[ -n "${TAG}" ]] || TAG="$(env_get API_TAG)"
[[ -n "${TAG}" ]] || die "未指定 --tag 且 .env 中没有 API_TAG"

log "迁移镜像：${TAG}"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  log "将执行：compose up -d --wait postgres"
  log "将执行：compose run --rm --no-deps api node dist/migrate.js"
  exit 0
fi

# 1) 确保数据库就绪（迁移不依赖 api 容器）
compose up -d --wait --wait-timeout 120 postgres || die "postgres 未就绪，无法迁移"

# 2) 一次性迁移容器；--no-deps 避免连带重启 api
#    迁移失败则返回非 0，由 deploy.sh 中止发布
if ! compose_tag "${TAG}" run --rm --no-deps -e NODE_ENV=production api node dist/migrate.js; then
  die "迁移执行失败（查看上方日志；数据库未被回退，旧版本仍可运行）"
fi

log "迁移完成"

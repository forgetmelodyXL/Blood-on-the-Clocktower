#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 回滚：把 api + web 切回本机已有的某个 tag（默认 = .env 里的 PREV_API_TAG）
# 用法：infra/scripts/rollback.sh [tag] [--skip-verify]
# 前提：该 tag 的 api 与 web 镜像仍在本机（本地构建模式下不推送仓库，
#       镜像被 prune 掉就只能回到旧源码重新 build，见 docs/R1-服务器本地构建部署.md §6）
# 重要：只回滚镜像，不回滚数据库；发布策略要求"只做向后兼容变更"，否则按发布说明人工处理。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

TAG=""
VERIFY=1
while (($# > 0)); do
  case "$1" in
    --skip-verify) VERIFY=0 ;;
    -h | --help)
      sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*) die "未知参数：$1" ;;
    *)
      [[ -z "${TAG}" ]] || die "只能指定一个 tag"
      TAG="$1"
      ;;
  esac
  shift
done

require_cmd docker
require_cmd curl
require_env_file
docker_compose_version_ok || die "需要 Docker Compose v2.24+"
acquire_lock deploy

CURRENT_TAG="$(env_get API_TAG)"
[[ -n "${TAG}" ]] || TAG="$(env_get PREV_API_TAG)"
[[ -n "${TAG}" ]] || die "未指定 tag，且 .env 中没有 PREV_API_TAG（可 docker image ls 找历史版本）"
[[ "${TAG}" != "latest" ]] || die "禁止回滚到 latest"

if ! image_exists "${TAG}"; then
  die "本机没有 ${TAG} 的 api/web 镜像，无法秒级回滚。
  处理方式：git checkout <该版本 commit> 后执行 infra/scripts/deploy.sh ${TAG}（重新构建同一 tag），
  或改用 infra/scripts/restore.sh 做数据层恢复。"
fi

WEB_PORT="$(env_get WEB_PORT 8080)"
WEB_BIND="$(env_get WEB_BIND 127.0.0.1)"
HEALTH_URL="http://${WEB_BIND}:${WEB_PORT}/healthz"

log "回滚：${CURRENT_TAG:-<未知>} → ${TAG}（3 秒后开始，Ctrl-C 可取消）"
sleep 3

# 不跑迁移：回滚语义是"旧代码 + 现有库"
compose_tag "${TAG}" up -d --remove-orphans --wait --wait-timeout 180 postgres api web \
  || { compose ps || true; compose logs --tail 60 api web || true; die "回滚启动失败，立即人工介入"; }

if [[ "${VERIFY}" -eq 1 ]]; then
  wait_http "${HEALTH_URL}" 15 2 || die "回滚后健康检查仍失败，立即人工介入"
fi

env_set PREV_API_TAG "${CURRENT_TAG}"
env_set API_TAG "${TAG}"
log "回滚完成：当前 ${TAG}，PREV_API_TAG=${CURRENT_TAG:-<空>}"

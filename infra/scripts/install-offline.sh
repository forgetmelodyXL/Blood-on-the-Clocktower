#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 离线包首次安装：校验包 → 导入镜像 → 检查 .env → 迁移 → 启动 → 健康检查
# 用法：sudo infra/scripts/install-offline.sh
# 前置：已执行 init-env.sh 并填好 PUBLIC_ORIGIN / APP_ORIGIN / ICP_NUMBER
# 说明：本脚本只 load 镜像，不 build、不 pull；镜像架构固定 linux/amd64。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_cmd docker
require_cmd curl
require_cmd sha256sum
docker_compose_version_ok || die "需要 Docker Compose v2.24+（up --wait / mem_limit）"
docker info >/dev/null 2>&1 || die "无法访问 docker daemon（检查服务是否启动、用户是否在 docker 组）"

[[ -f "${COMPOSE_FILE}" ]] || die "找不到 ${COMPOSE_FILE}（离线包目录不完整）"

host_arch="$(uname -m)"
case "${host_arch}" in
  x86_64 | amd64) ;;
  *) die "离线包镜像仅支持 linux/amd64，当前服务器是 ${host_arch}；需在 amd64 机器重新构建" ;;
esac

# 1) 校验包完整性（SHA256SUMS 由打包脚本生成，覆盖 images/ 与配置/脚本）
if [[ -f "${REPO_ROOT}/SHA256SUMS" ]]; then
  log "校验 SHA256SUMS（镜像较大，需要几十秒）"
  (cd "${REPO_ROOT}" && sha256sum -c SHA256SUMS --quiet) || die "SHA256SUMS 校验失败，包不完整或被修改"
else
  warn "未找到 SHA256SUMS，跳过完整性校验"
fi

# 2) .env 不存在则先生成模板并退出，避免拿占位域名启动
if [[ ! -f "${ENV_FILE}" ]]; then
  "${SCRIPT_DIR}/init-env.sh"
  cat <<'EOF'

已生成 .env。请先填写以下必填项，再重新执行本脚本：
  - PUBLIC_ORIGIN / APP_ORIGIN  对外地址，如 https://botc.example.com（带协议、不带结尾斜杠）
  - ICP_NUMBER                  备案号，如 京ICP备12345678号
  - API_TAG                     离线包已预填，不要改成 latest
  - PG_PASSWORD / SESSION_SECRET 已随机生成，除非轮换否则不用改
EOF
  exit 0
fi

PUBLIC_ORIGIN="$(env_get PUBLIC_ORIGIN)"
APP_ORIGIN="$(env_get APP_ORIGIN)"
ICP_NUMBER="$(env_get ICP_NUMBER)"
PG_PASSWORD_VALUE="$(env_get PG_PASSWORD)"
SESSION_SECRET_VALUE="$(env_get SESSION_SECRET)"
TAG="$(env_get API_TAG)"
API_IMAGE="$(env_get API_IMAGE botc-api)"
WEB_IMAGE="$(env_get WEB_IMAGE botc-web)"
POSTGRES_IMAGE="$(env_get POSTGRES_IMAGE postgres:16-alpine)"

[[ -n "${PUBLIC_ORIGIN}" && "${PUBLIC_ORIGIN}" != *example.com* ]] \
  || die "PUBLIC_ORIGIN 未填写或仍是占位值：${PUBLIC_ORIGIN}"
[[ -n "${APP_ORIGIN}" && "${APP_ORIGIN}" != *example.com* ]] \
  || die "APP_ORIGIN 未填写或仍是占位值：${APP_ORIGIN}"
[[ -n "${ICP_NUMBER}" && "${ICP_NUMBER}" != *XXXX* ]] \
  || die "ICP_NUMBER 未填写（备案后必须展示，形如 京ICP备12345678号）"
[[ -n "${PG_PASSWORD_VALUE}" && "${PG_PASSWORD_VALUE}" != CHANGE_ME* ]] \
  || die "PG_PASSWORD 未填写（推荐 openssl rand -hex 32）"
[[ -n "${SESSION_SECRET_VALUE}" && "${SESSION_SECRET_VALUE}" != CHANGE_ME* ]] \
  || die "SESSION_SECRET 未填写（推荐 openssl rand -hex 32）"
[[ -n "${TAG}" && "${TAG}" != CHANGE_ME* && "${TAG}" != latest ]] \
  || die "API_TAG 未填写、仍是占位值或为 latest：${TAG}"
[[ "$(stat -c %a "${ENV_FILE}")" == "600" ]] || warn "${ENV_FILE} 权限不是 600（含数据库口令，建议 chmod 600）"

compose config -q || die "compose 配置无效（检查 .env 是否缺必填项）"

# 3) 导入镜像（重复执行是幂等的；tag 相同会覆盖为同一内容）
mapfile -t IMAGE_TARS < <(find "${REPO_ROOT}/images" -maxdepth 1 -name '*.tar' -type f 2>/dev/null | sort)
((${#IMAGE_TARS[@]} > 0)) || die "images/*.tar 不存在（离线包目录不完整）"
for tar in "${IMAGE_TARS[@]}"; do
  log "导入镜像：$(basename "${tar}")"
  docker load -i "${tar}"
done

for image in "${API_IMAGE}:${TAG}" "${WEB_IMAGE}:${TAG}" "${POSTGRES_IMAGE}"; do
  docker image inspect "${image}" >/dev/null 2>&1 || die "镜像不存在：${image}（tar 与 API_TAG 不匹配？）"
  platform="$(docker image inspect "${image}" --format '{{.Os}}/{{.Architecture}}')"
  [[ "${platform}" == "linux/amd64" ]] || die "镜像 ${image} 架构为 ${platform}，需要 linux/amd64"
done

# 4) 迁移（api 启动时也会幂等执行；这里先跑一次，失败就不启动新容器）
"${SCRIPT_DIR}/migrate.sh" --tag "${TAG}"

# 5) 启动 + 等待健康
compose up -d --remove-orphans --wait --wait-timeout 300 postgres api web \
  || { compose ps || true; compose logs --tail 80 api web || true; die "容器启动或健康检查失败"; }

WEB_BIND="$(env_get WEB_BIND 127.0.0.1)"
WEB_PORT="$(env_get WEB_PORT 8080)"
HEALTH_URL="http://${WEB_BIND}:${WEB_PORT}/healthz"
wait_http "${HEALTH_URL}" 20 2 || die "本机 ${HEALTH_URL} 不通，检查 web/api 日志"

compose ps
log "安装完成：${TAG}"
log "  本机入口：${HEALTH_URL}"
log "  外部地址：${PUBLIC_ORIGIN}（需 1Panel 反代已指向 ${WEB_BIND}:${WEB_PORT}）"
log "  备份：infra/scripts/backup.sh；回滚：infra/scripts/rollback.sh <tag>"

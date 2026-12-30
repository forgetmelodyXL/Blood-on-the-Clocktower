#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 离线包冒烟（CI 与本地都可跑）：健康检查 → 注册 → 建房 → 房间列表 → 对局日志 → 容器日志
# 用法：infra/scripts/smoke-offline.sh <tag> [镜像 tar...]
#   <tag>       镜像 tag（必须与 docker images 里的 botc-api/botc-web 一致）
#   镜像 tar    可选；未给出且本机没有镜像时，自动从 images/*.tar 或 dist/*.tar 导入
# 环境变量：WEB_PORT（默认 18080，避开生产 8080）、KEEP_SMOKE=1 保留容器
# 退出码：0 全部通过；非 0 失败（日志已写到 smoke/smoke.log）
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_cmd docker
require_cmd curl
require_cmd jq
docker_compose_version_ok || die "需要 Docker Compose v2.24+"
docker info >/dev/null 2>&1 || die "无法访问 docker daemon"

TAG="${1:-}"
shift || true
[[ -n "${TAG}" ]] || die "缺少 <tag>（示例：infra/scripts/smoke-offline.sh 976af28）"

PORT="${WEB_PORT:-18080}"
ENV_SMOKE="${REPO_ROOT}/.env.smoke"
COOKIE_JAR="$(mktemp)"
SMOKE_DIR="${REPO_ROOT}/smoke"
SMOKE_LOG="${SMOKE_DIR}/smoke.log"
mkdir -p "${SMOKE_DIR}"
: > "${SMOKE_LOG}"

COMPOSE_SMOKE=(docker compose -p botc-smoke -f "${INFRA_DIR}/compose.offline.yml" --env-file "${ENV_SMOKE}")

compose_smoke() {
  BOTC_ENV_FILE="${ENV_SMOKE}" "${COMPOSE_SMOKE[@]}" "$@"
}

cleanup() {
  local status=$?
  trap - EXIT
  {
    echo "===== docker compose ps ====="
    compose_smoke ps || true
    echo "===== docker compose logs ====="
    compose_smoke logs --no-color || true
  } >> "${SMOKE_LOG}" 2>&1
  rm -f "${COOKIE_JAR}"
  if [[ "${KEEP_SMOKE:-0}" != "1" ]]; then
    compose_smoke down -v --remove-orphans >> "${SMOKE_LOG}" 2>&1 || true
  fi
  exit "${status}"
}
trap cleanup EXIT

# ---- 准备临时配置（不读写生产 .env）----
cat > "${ENV_SMOKE}" <<EOF
PUBLIC_ORIGIN=http://127.0.0.1:${PORT}
APP_ORIGIN=http://127.0.0.1:${PORT}
ICP_NUMBER=
ICP_POLICE_NUMBER=
PG_PASSWORD=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
API_TAG=${TAG}
API_IMAGE=botc-api
WEB_IMAGE=botc-web
POSTGRES_IMAGE=postgres:16-alpine
WEB_BIND=127.0.0.1
WEB_PORT=${PORT}
TZ=Asia/Shanghai
LOG_LEVEL=info
AUTH_REGISTRATION_MODE=open
ENABLE_TEST_BOTS=false
ALLOW_GLOBAL_SCRIPTS=false
IMAGE_HOST_ALLOWLIST=oss.gstonegames.com,clocktower-wiki.gstonegames.com,raw.githubusercontent.com
CSP_IMG_SRC=https://oss.gstonegames.com https://clocktower-wiki.gstonegames.com https://raw.githubusercontent.com
BACKUP_DIR=${REPO_ROOT}/smoke/backup
BACKUP_KEEP_DAYS=1
EOF
chmod 600 "${ENV_SMOKE}"

# ---- 确保镜像已在本机（CI 会先 docker load；本地可给 tar 或自动找包内 tar）----
need_load=0
for image in "botc-api:${TAG}" "botc-web:${TAG}" "postgres:16-alpine"; do
  docker image inspect "${image}" >/dev/null 2>&1 || need_load=1
done
if ((need_load == 1)); then
  shopt -s nullglob
  tars=("$@")
  if ((${#tars[@]} == 0)); then
    tars=("${REPO_ROOT}"/images/*.tar "${REPO_ROOT}"/dist/*.tar)
  fi
  ((${#tars[@]} > 0)) || die "本机缺少镜像且找不到 tar（images/*.tar 或 dist/*.tar）"
  for tar in "${tars[@]}"; do
    [[ -f "${tar}" ]] || continue
    log "导入镜像：${tar}"
    docker load -i "${tar}"
  done
fi

for image in "botc-api:${TAG}" "botc-web:${TAG}" "postgres:16-alpine"; do
  docker image inspect "${image}" >/dev/null 2>&1 || die "镜像不存在：${image}"
  platform="$(docker image inspect "${image}" --format '{{.Os}}/{{.Architecture}}')"
  echo "image ${image} ${platform} $(docker image inspect "${image}" --format '{{.Id}}')" | tee -a "${SMOKE_LOG}"
  [[ "${platform}" == "linux/amd64" ]] || die "镜像 ${image} 架构不是 linux/amd64：${platform}"
done

log "清理旧的冒烟容器/卷"
compose_smoke down -v --remove-orphans >> "${SMOKE_LOG}" 2>&1 || true

log "启动冒烟栈（127.0.0.1:${PORT}）"
compose_smoke up -d --remove-orphans --wait --wait-timeout 300 postgres api web \
  || die "compose up --wait 失败（见 ${SMOKE_LOG}）"

BASE="http://127.0.0.1:${PORT}"
ORIGIN="${BASE}"

echo "===== healthz =====" | tee -a "${SMOKE_LOG}"
curl -fsS "${BASE}/healthz" | tee -a "${SMOKE_LOG}"
echo | tee -a "${SMOKE_LOG}"

echo "===== 静态首页 =====" | tee -a "${SMOKE_LOG}"
curl -fsS "${BASE}/" | grep -q 'id="root"' || die "首页没有 SPA 挂载点"
echo "index.html OK" | tee -a "${SMOKE_LOG}"

echo "===== /api/config =====" | tee -a "${SMOKE_LOG}"
curl -fsS "${BASE}/api/config" | tee -a "${SMOKE_LOG}"
echo | tee -a "${SMOKE_LOG}"

EMAIL="smoke-$(date +%s)@example.com"
PASSWORD="SmokeTest-2026!"
NICKNAME="冒烟说书人"

echo "===== 注册 =====" | tee -a "${SMOKE_LOG}"
REGISTER="$(curl -fsS -c "${COOKIE_JAR}" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${ORIGIN}" \
  -d "{\"nickname\":\"${NICKNAME}\",\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\"}" \
  "${BASE}/api/auth/register")"
echo "${REGISTER}" | jq -c '{ok, user: .user.nickname, hasRecovery: (.recoveryCode != null)}' | tee -a "${SMOKE_LOG}"
echo "${REGISTER}" | jq -e '.ok == true' >/dev/null || die "注册失败"

echo "===== /api/auth/me =====" | tee -a "${SMOKE_LOG}"
curl -fsS -b "${COOKIE_JAR}" "${BASE}/api/auth/me" | jq -c '{ok, nickname: .user.nickname}' | tee -a "${SMOKE_LOG}"

echo "===== 建房 =====" | tee -a "${SMOKE_LOG}"
CREATE="$(curl -fsS -b "${COOKIE_JAR}" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${ORIGIN}" \
  -d "{\"nickname\":\"${NICKNAME}\"}" \
  "${BASE}/api/games")"
echo "${CREATE}" | jq -c '{ok, gameId, roomCode}' | tee -a "${SMOKE_LOG}"
echo "${CREATE}" | jq -e '.ok == true and (.roomCode | test("^[A-Z0-9]{6}$"))' >/dev/null || die "建房失败"
GAME_ID="$(echo "${CREATE}" | jq -r '.gameId')"
ROOM_CODE="$(echo "${CREATE}" | jq -r '.roomCode')"

echo "===== 房间列表 =====" | tee -a "${SMOKE_LOG}"
curl -fsS "${BASE}/api/rooms" | jq -c --arg code "${ROOM_CODE}" \
  '{ok, found: ([.rooms[].roomCode] | index($code) != null), count: (.rooms | length)}' | tee -a "${SMOKE_LOG}"

echo "===== 对局日志 =====" | tee -a "${SMOKE_LOG}"
LOG_PAGE="$(curl -fsS -b "${COOKIE_JAR}" "${BASE}/api/games/${GAME_ID}/log")"
echo "${LOG_PAGE}" | jq -c '{ok, entries: (.entries | length), roomCode}' | tee -a "${SMOKE_LOG}"
echo "${LOG_PAGE}" | jq -e '.ok == true' >/dev/null || die "对局日志读取失败"

echo "===== 容器状态 =====" | tee -a "${SMOKE_LOG}"
compose_smoke ps | tee -a "${SMOKE_LOG}"
running="$(compose_smoke ps --status running --services | sort | tr '\n' ' ')"
[[ "${running}" == *postgres* && "${running}" == *api* && "${running}" == *web* ]] \
  || die "容器未全部运行：${running}"

# 容器日志里不能出现启动失败/未捕获异常；命令拒绝是业务日志，不算失败
LOGS="$(compose_smoke logs --no-color api web postgres)"
if grep -Eq 'API 启动失败|UnhandledPromiseRejection|uncaughtException|FATAL:  |panic:' <<< "${LOGS}"; then
  echo "${LOGS}" >> "${SMOKE_LOG}"
  die "容器日志出现严重错误"
fi

log "冒烟通过：healthz / 注册 / 建房(${ROOM_CODE}) / 房间列表 / 对局日志 / 容器日志"
log "日志：${SMOKE_LOG}"

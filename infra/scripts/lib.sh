#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 公共函数库：被 infra/scripts/*.sh 通过 source 引入（不要直接执行）
# 只做基础能力，不含业务逻辑；不在此处 set -e（由调用方决定）
# ---------------------------------------------------------------------------
# shellcheck shell=bash

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${INFRA_DIR}/.." && pwd)"
COMPOSE_FILE="${INFRA_DIR}/compose.yml"
ENV_FILE="${REPO_ROOT}/.env"
BACKUP_DIR="${BACKUP_DIR:-/srv/botc/backup}"

log()  { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }
warn() { printf '[%s] WARN: %s\n' "$(date '+%F %T')" "$*" >&2; }
die()  { printf '[%s] ERROR: %s\n' "$(date '+%F %T')" "$*" >&2; exit 1; }

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "缺少命令：$1"
}

# docker compose 统一入口：所有子命令都带上 -f 与 --env-file
# 注意：compose 默认只自动读取 compose.yml 同目录的 .env，我们的 .env 在仓库根，必须显式指定
compose() {
  docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
}

# 用指定 tag 执行 compose（不动 .env；把 API_TAG 作为环境变量前缀传给 docker 进程）
# 用途：发布时先用新 tag 启动、健康检查通过后才写回 .env，失败则原样保留旧 tag
compose_tag() {
  local tag="$1"
  shift
  API_TAG="${tag}" docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
}

# 本机是否已有某个发布 tag 的镜像（api 与 web 都要在，回滚才成立）
image_exists() {
  local tag="$1" api_image web_image
  api_image="$(env_get API_IMAGE ghcr.io/forgetmelodyxl/botc-api)"
  web_image="$(env_get WEB_IMAGE ghcr.io/forgetmelodyxl/botc-web)"
  docker image inspect "${api_image}:${tag}" >/dev/null 2>&1 \
    && docker image inspect "${web_image}:${tag}" >/dev/null 2>&1
}

require_env_file() {
  [[ -f "${ENV_FILE}" ]] || die "找不到 ${ENV_FILE}（运行 infra/scripts/init-env.sh 生成，或从 .env.production.example 复制并填写，chmod 600）"
  [[ -r "${ENV_FILE}" ]] || die "${ENV_FILE} 不可读（权限？）"
}

# 读 .env 中的值（不 source：避免执行文件内容）
env_get() {
  local key="$1" default="${2:-}"
  local value
  value="$(grep -E "^${key}=" "${ENV_FILE}" 2>/dev/null | tail -n 1 | cut -d= -f2-)"
  printf '%s' "${value:-$default}"
}

env_has() {
  grep -qE "^$1=" "${ENV_FILE}" 2>/dev/null
}

# 原子写回 .env（保留 600 权限），key 不存在则追加
env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  awk -v k="${key}" -v v="${value}" '
    BEGIN { done = 0 }
    $0 ~ "^" k "=" { print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }
  ' "${ENV_FILE}" > "${tmp}"
  chmod 600 "${tmp}"
  mv "${tmp}" "${ENV_FILE}"
}

# 轮询 URL 直到返回 2xx
wait_http() {
  local url="$1" tries="${2:-30}" sleep_s="${3:-2}" i
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS --max-time 5 -o /dev/null "${url}"; then
      log "健康检查通过：${url}（第 ${i} 次）"
      return 0
    fi
    sleep "${sleep_s}"
  done
  warn "健康检查失败：${url}（共 ${tries} 次）"
  return 1
}

# 单实例锁，防止并发部署/备份
acquire_lock() {
  local name="$1"
  exec 9>"${INFRA_DIR}/.${name}.lock"
  flock -n 9 || die "已有另一个 ${name} 在执行（锁：${INFRA_DIR}/.${name}.lock）"
}

docker_compose_version_ok() {
  local v major minor
  v="$(docker compose version --short 2>/dev/null || true)"
  v="${v#v}"
  # 需要 v2.24+（up --wait / mem_limit / depends_on.condition）
  [[ "${v}" =~ ^([0-9]+)\.([0-9]+) ]] || return 1
  major="${BASH_REMATCH[1]}"
  minor="${BASH_REMATCH[2]}"
  ((major > 2 || (major == 2 && minor >= 24)))
}

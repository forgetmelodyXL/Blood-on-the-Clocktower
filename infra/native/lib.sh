#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 原生部署（systemd + 目标环境 PostgreSQL）公共函数库
# 由同目录脚本 source，不直接执行；不在此处 set -e（由调用方决定）。
#
# 形态：单机、单实例。API 同时托管静态资源，直接以 IP+端口 对外提供访问
#       （R1 验收阶段无 HTTPS，最终入口由部署方自行处理）。
#
# 所有路径都可用 BOTC_* 环境变量覆盖，默认值即生产约定：
#   APP_DIR=/opt/botc  APP_USER=botc  SERVICE=botc-api  WEB_ROOT=/opt/botc/web
# ---------------------------------------------------------------------------
# shellcheck shell=bash

NATIVE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${NATIVE_DIR}/../.." && pwd)"

APP_DIR="${BOTC_APP_DIR:-/opt/botc}"
APP_USER="${BOTC_USER:-botc}"
SERVICE="${BOTC_SERVICE:-botc-api}"
SYSTEMD_DIR="${BOTC_SYSTEMD_DIR:-/etc/systemd/system}"
ENV_FILE="${BOTC_ENV_FILE:-${APP_DIR}/.env}"
# 按 release 目录发布，current/previous 为软链；data 放实例状态与一次性 setup token
RELEASES_DIR="${APP_DIR}/releases"
CURRENT_LINK="${APP_DIR}/current"
PREVIOUS_LINK="${APP_DIR}/previous"
DATA_DIR="${APP_DIR}/data"
INSTANCE_FILE="${DATA_DIR}/instance.json"
SETUP_TOKEN_FILE="${DATA_DIR}/setup-token"
# 兼容：未切到 release 布局时（旧装法）回落到 APP_DIR 自身
if [[ -d "${CURRENT_LINK}" ]]; then ACTIVE_DIR="${CURRENT_LINK}"; else ACTIVE_DIR="${APP_DIR}"; fi
API_DIR="${ACTIVE_DIR}/apps/api"
WEB_DIR="${ACTIVE_DIR}/apps/web"
API_DIST="${API_DIR}/dist"
WEB_DIST="${WEB_DIR}/dist"
LOCK_FILE="${APP_DIR}/.deploy.lock"
# store 必须与 releases 同分区，否则硬链接退化为复制
PNPM_STORE_DIR="${BOTC_PNPM_STORE:-${APP_DIR}/.pnpm-store}"
# 静态资源目录：由 root 从 current/apps/web/dist 同步，API 进程只读
DEFAULT_WEB_ROOT="${APP_DIR}/web"
# 测试/验收默认端口（避开常见 8080/3000）
DEFAULT_PORT="${BOTC_DEFAULT_PORT:-18080}"
# shellcheck disable=SC2034  # 被 backup.sh / healthcheck.sh 引用（跨文件）
DEFAULT_BACKUP_DIR="/var/backups/botc"

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }
warn() { printf '[%s] WARN: %s\n' "$(date '+%F %T')" "$*" >&2; }
die() {
  printf '[%s] ERROR: %s\n' "$(date '+%F %T')" "$*" >&2
  exit 1
}

# 带指定退出码失败（upgrade 约定：2=setup 未完成，4=预检失败，5=备份，6=构建，7=迁移，8=健康检查，9=回滚）
die_code() {
  local code="$1"
  shift
  printf '[%s] ERROR: %s\n' "$(date '+%F %T')" "$*" >&2
  exit "${code}"
}

# ---- 实例状态（/setup 完成后由后端写 data/instance.json） ----
instance_exists() { [[ -f "${INSTANCE_FILE}" ]]; }

require_instance() {
  instance_exists || die_code 2 "缺少 ${INSTANCE_FILE}：setup 未完成（先打开网页 /setup 初始化数据库与管理员）"
}

# 从 instance.json 解析连接串；兼容 databaseUrl / database.url / {host,port,user,password,name}
instance_database_url() {
  instance_exists || return 1
  command -v node >/dev/null 2>&1 || return 1
  INSTANCE_FILE="${INSTANCE_FILE}" node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const j = JSON.parse(readFileSync(process.env.INSTANCE_FILE, "utf8"));
    const pick = (...paths) =>
      paths
        .map((p) => p.split(".").reduce((o, k) => (o == null ? o : o[k]), j))
        .find((v) => typeof v === "string" && v.trim());
    let url = pick("databaseUrl", "databaseURL", "database.url", "db.url", "url");
    if (!url) {
      const db = j.database ?? j.db ?? {};
      const host = db.host ?? "127.0.0.1";
      const port = db.port ?? 5432;
      const user = db.user ?? db.username;
      const pass = db.password ?? "";
      const name = db.name ?? db.database;
      if (user && name) {
        url = `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}/${name}`;
      }
    }
    if (!url) process.exit(1);
    process.stdout.write(url);
  ' || return 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "缺少命令：$1"
}

require_root() {
  [[ "$(id -u)" -eq 0 ]] || die "需要 root 执行（sudo bash $0 ...）"
}

# 仅测试/预演用：BOTC_ALLOW_NONROOT=1 时跳过 root 检查（生产不要设）
require_root_or_override() {
  if [[ "${BOTC_ALLOW_NONROOT:-0}" == "1" ]]; then
    warn "BOTC_ALLOW_NONROOT=1：跳过 root 检查（仅测试用，应用用户改为当前用户）"
    APP_USER="$(id -un)"
    export BOTC_USER="${APP_USER}"
    return 0
  fi
  require_root
}

# root 且系统用户存在时才 chown（预演/沙箱里没有 botc 用户）
ensure_app_owner_recursive() {
  local path="$1"
  [[ "$(id -u)" -eq 0 ]] || return 0
  id -u "${APP_USER}" >/dev/null 2>&1 || return 0
  chown -R "${APP_USER}:${APP_USER}" "${path}"
}

# 以应用用户执行命令（root 下用 runuser，无 runuser 时退回 su）
run_as_user() {
  if [[ "$(id -un)" == "${APP_USER}" ]]; then
    "$@"
    return
  fi
  if command -v runuser >/dev/null 2>&1; then
    runuser -u "${APP_USER}" -- "$@"
    return
  fi
  local joined
  joined="$(printf '%q ' "$@")"
  su -s /bin/bash -c "${joined}" "${APP_USER}"
}

# ---- .env 读写（不 source：避免执行文件内容） ----
require_env_file() {
  [[ -f "${ENV_FILE}" ]] || die "找不到 ${ENV_FILE}（首次请先跑 install.sh 生成）"
  [[ -r "${ENV_FILE}" ]] || die "${ENV_FILE} 不可读（检查权限）"
}

env_get() {
  local key="$1" fallback="${2:-}" value
  # 注意 || true：键不存在时 grep 返回 1，set -e/pipefail 下不能让它中断脚本
  value="$(grep -E "^${key}=" "${ENV_FILE}" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
  # 数据库连接由 /setup 写入 instance.json，.env 不再必填 DATABASE_URL
  if [[ -z "${value}" && "${key}" == "DATABASE_URL" ]]; then
    value="$(instance_database_url || true)"
  fi
  printf '%s' "${value:-${fallback}}"
}

env_has() {
  grep -qE "^$1=" "${ENV_FILE}" 2>/dev/null
}

# 原地改/追加单个键（保留 inode 与 600 权限，不覆盖其它键）
env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  awk -v k="${key}" -v v="${value}" 'BEGIN{done=0}
    $0 ~ "^" k "=" {print k "=" v; done=1; next}
    {print} END{if(!done) print k "=" v}' "${ENV_FILE}" >"${tmp}"
  cat "${tmp}" >"${ENV_FILE}"
  rm -f "${tmp}"
}

# 只导出应用需要的变量给 `node`，不把运维键（WEB_ROOT 等）带进进程环境
app_env() {
  local key value
  for key in DATABASE_URL SESSION_SECRET PUBLIC_ORIGIN NODE_ENV PORT HOST TRUST_PROXY \
    SETUP_HOST SETUP_PORT BOTC_DATA_DIR APP_DATA_DIR LOG_LEVEL TZ ICP_NUMBER ICP_POLICE_NUMBER \
    ALLOW_GLOBAL_SCRIPTS IMAGE_HOST_ALLOWLIST AUTH_REGISTRATION_MODE AUTH_INVITE_CODE \
    AUTH_LOGIN_RATE_LIMIT AUTH_REGISTER_RATE_LIMIT ENABLE_TEST_BOTS BOT_LATENCY MIGRATIONS_DIR; do
    value="$(env_get "${key}")"
    if [[ -n "${value}" ]]; then export "${key}=${value}"; fi
  done
  return 0
}

validate_env() {
  local problems=() db secret origin host port
  db="$(env_get DATABASE_URL)"
  secret="$(env_get SESSION_SECRET)"
  origin="$(env_get PUBLIC_ORIGIN)"
  host="$(env_get HOST)"
  port="$(env_get PORT)"
  # DATABASE_URL 由 /setup 写入 instance.json，安装阶段允许为空
  if [[ -n "${db}" ]]; then
    [[ "${db}" != *CHANGE_ME* ]] || problems+=("DATABASE_URL 仍是示例口令 CHANGE_ME")
    [[ "${db}" == postgres://* || "${db}" == postgresql://* ]] || problems+=("DATABASE_URL 必须以 postgres:// 开头")
  fi
  [[ ${#secret} -ge 32 ]] || problems+=("SESSION_SECRET 至少 32 字符（openssl rand -hex 32）")
  [[ "${secret}" != *CHANGE_ME* ]] || problems+=("SESSION_SECRET 仍是示例值")
  [[ -n "${host}" ]] || problems+=("HOST 不能为空（IP+端口直连用 0.0.0.0）")
  if ! valid_port "${port}"; then
    problems+=("PORT 必须是 1024-65535 的整数（当前：${port:-空}）")
  fi
  # PUBLIC_ORIGIN 可为空（按请求 Host 推导），填了才校验格式
  if [[ -n "${origin}" ]]; then
    [[ "${origin}" == http://* || "${origin}" == https://* ]] || problems+=("PUBLIC_ORIGIN 必须带协议，如 http://203.0.113.10:18080")
    [[ "${origin}" != */ ]] || problems+=("PUBLIC_ORIGIN 不能以 / 结尾")
  fi
  if ((${#problems[@]} > 0)); then
    warn "配置检查未通过（${ENV_FILE}）："
    printf '  - %s\n' "${problems[@]}" >&2
    return 1
  fi
  return 0
}

# ---- 端口 ----
# 端口合法 = 1024-65535 的十进制整数（<1024 需 root 且与系统服务冲突，安装不提供）
valid_port() {
  local p="${1:-}"
  [[ "${p}" =~ ^[0-9]{1,5}$ ]] || return 1
  ((p >= 1024 && p <= 65535))
}

port_in_use() {
  local p="$1"
  if command -v ss >/dev/null 2>&1; then
    [[ -n "$(ss -ltnH "sport = :${p}" 2>/dev/null)" ]]
    return
  fi
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"${p}" -sTCP:LISTEN >/dev/null 2>&1
    return
  fi
  return 1
}

# 监听地址 → 本机探测地址（0.0.0.0/:: 不是可 curl 的目标）
probe_host() {
  local host="${1:-127.0.0.1}"
  case "${host}" in
    0.0.0.0 | "::" | "[::]" | "") printf '127.0.0.1' ;;
    *) printf '%s' "${host}" ;;
  esac
}

# ---- 并发锁 ----
acquire_lock() {
  mkdir -p "${APP_DIR}"
  exec 9>"${LOCK_FILE}"
  flock -n 9 || die "已有另一个部署/备份/回滚在执行（锁：${LOCK_FILE}）"
}

# ---- 版本快照（旧布局回滚兼容：只存构建产物） ----
current_version() {
  cat "${RELEASES_DIR}/CURRENT" 2>/dev/null || true
}

previous_version() {
  cat "${RELEASES_DIR}/PREVIOUS" 2>/dev/null || true
}

set_version_pointer() {
  local name="$1" value="$2"
  mkdir -p "${RELEASES_DIR}"
  printf '%s\n' "${value}" >"${RELEASES_DIR}/${name}"
}

restore_release() {
  local version="$1" dir
  dir="${RELEASES_DIR}/${version}"
  [[ -f "${dir}/apps/api/dist/index.js" ]] || die "快照不存在或不完整：${dir}"
  rm -rf "${API_DIST}" "${WEB_DIST}"
  mkdir -p "${API_DIR}" "${WEB_DIR}"
  cp -a "${dir}/apps/api/dist" "${API_DIST}"
  if [[ -d "${dir}/apps/web/dist" ]]; then cp -a "${dir}/apps/web/dist" "${WEB_DIST}"; fi
  chown -R "${APP_USER}:${APP_USER}" "${API_DIST}" "${WEB_DIST}" 2>/dev/null || true
  log "已恢复构建产物：${version}"
}

list_releases() {
  list_release_dirs
}

# ---- 源码同步（rsync 优先，缺失时退回 tar，不依赖额外安装） ----
# sync_source <src> [dest]，dest 默认 APP_DIR（安装/升级都同步到 releases/<version>）
sync_source() {
  local src="$1" dest="${2:-${APP_DIR}}"
  [[ -f "${src}/package.json" ]] || die "源目录不像是仓库根：${src}"
  mkdir -p "${dest}"
  local excludes=(
    --exclude=.git --exclude=node_modules --exclude=.dev --exclude=dist
    --exclude=coverage --exclude=.env --exclude=.env.local --exclude=.env.development
    --exclude=releases --exclude=data --exclude=web --exclude=.releases --exclude=.pnpm-store
    --exclude=.deploy.lock --exclude='.pg-verify-api.log' --exclude='*.log'
  )
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete "${excludes[@]}" "${src}/" "${dest}/"
  else
    warn "未安装 rsync，改用 tar 覆盖（不会删除源里已删除的文件）"
    tar -C "${src}" -cf - \
      --exclude=./.git --exclude=./node_modules --exclude=./.dev --exclude=./dist \
      --exclude=./apps/api/dist --exclude=./apps/web/dist --exclude=./coverage \
      --exclude=./.env --exclude=./.env.local --exclude=./.env.development \
      --exclude=./releases --exclude=./data --exclude=./web --exclude=./.releases \
      --exclude=./.pnpm-store --exclude=./.deploy.lock \
      --exclude=./.pg-verify-api.log --exclude='*.log' . |
      tar -C "${dest}" -xf -
  fi
  if [[ "${dest}" == "${APP_DIR}" && ! -f "${ENV_FILE}" ]]; then
    warn "同步后仍无 ${ENV_FILE}（install.sh 会生成）"
  fi
}

# ---- 依赖 / 构建（以应用用户在指定 release 目录执行） ----
pnpm_cmd() {
  local dir="$1"
  shift
  local registry="${NPM_REGISTRY:-}"
  local prefix=(env HOME="${APP_DIR}" CI=1 PNPM_STORE_DIR="${PNPM_STORE_DIR}")
  if [[ -n "${registry}" ]]; then prefix+=(npm_config_registry="${registry}"); fi
  run_as_user "${prefix[@]}" bash -c 'cd "$1" || exit 1; shift; exec pnpm "$@"' _ "${dir}" "$@"
}

install_deps() {
  local dir="${1:-${APP_DIR}}"
  mkdir -p "${PNPM_STORE_DIR}"
  if [[ "$(id -u)" -eq 0 ]]; then chown "${APP_USER}:${APP_USER}" "${PNPM_STORE_DIR}"; fi
  log "安装依赖（pnpm install --frozen-lockfile，用户 ${APP_USER}，store=${PNPM_STORE_DIR}）"
  # 必须显式 --store-dir：仓库 .npmrc 可能指向别处，保证 store 与 releases 同分区、硬链接复用
  pnpm_cmd "${dir}" install --frozen-lockfile --store-dir "${PNPM_STORE_DIR}"
}

build_app() {
  local dir="${1:-${APP_DIR}}"
  log "构建 web + api（pnpm build，用户 ${APP_USER}）"
  pnpm_cmd "${dir}" build
  [[ -f "${dir}/apps/api/dist/index.js" ]] || die "构建后缺少 ${dir}/apps/api/dist/index.js"
  [[ -f "${dir}/apps/web/dist/index.html" ]] || die "构建后缺少 ${dir}/apps/web/dist/index.html"
}

# ---- release 目录（releases/<version> + current/previous 软链） ----
release_dir() { printf '%s/%s' "${RELEASES_DIR}" "$1"; }

list_release_dirs() {
  [[ -d "${RELEASES_DIR}" ]] || return 0
  find "${RELEASES_DIR}" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' 2>/dev/null | sort -r
}

current_release_name() {
  [[ -L "${CURRENT_LINK}" || -d "${CURRENT_LINK}" ]] || return 0
  readlink "${CURRENT_LINK}" 2>/dev/null | sed 's#.*/##'
}

previous_release_name() {
  [[ -L "${PREVIOUS_LINK}" || -d "${PREVIOUS_LINK}" ]] || return 0
  readlink "${PREVIOUS_LINK}" 2>/dev/null | sed 's#.*/##'
}

# current 切换后刷新派生路径（WEB_DIST/API_DIST 必须指向新 release）
refresh_active_paths() {
  if [[ -d "${CURRENT_LINK}" ]]; then ACTIVE_DIR="${CURRENT_LINK}"; else ACTIVE_DIR="${APP_DIR}"; fi
  API_DIR="${ACTIVE_DIR}/apps/api"
  WEB_DIR="${ACTIVE_DIR}/apps/web"
  API_DIST="${API_DIR}/dist"
  WEB_DIST="${WEB_DIR}/dist"
}

# 原子切换 current；旧 current 变成 previous
switch_current() {
  local version="$1" old
  [[ -n "${version}" ]] || die "switch_current 需要版本号"
  [[ -f "$(release_dir "${version}")/apps/api/dist/index.js" ]] || die "release 不完整：$(release_dir "${version}")"
  old="$(current_release_name)"
  ln -sfn "releases/${version}" "${APP_DIR}/.current.tmp"
  mv -T "${APP_DIR}/.current.tmp" "${CURRENT_LINK}"
  if [[ -n "${old}" && "${old}" != "${version}" ]]; then
    ln -sfn "releases/${old}" "${APP_DIR}/.previous.tmp"
    mv -T "${APP_DIR}/.previous.tmp" "${PREVIOUS_LINK}"
  fi
  refresh_active_paths
  log "current → ${version}${old:+（上一版 ${old}）}"
}

# 保留最近 N 个 release（默认 3），跳过 current/previous
prune_release_dirs() {
  local keep="${1:-3}" idx=0 name cur prev
  cur="$(current_release_name)"
  prev="$(previous_release_name)"
  while IFS= read -r name; do
    [[ -n "${name}" ]] || continue
    idx=$((idx + 1))
    ((idx > keep)) || continue
    [[ "${name}" == "${cur}" || "${name}" == "${prev}" ]] && continue
    rm -rf "${RELEASES_DIR:?}/${name}"
    log "清理旧 release：${name}"
  done < <(list_release_dirs)
  # store 回收只在 release 清理后执行，避免误删正在用的包
  if command -v pnpm >/dev/null 2>&1 && [[ -d "${PNPM_STORE_DIR}" ]]; then
    run_as_user pnpm store prune --store-dir "${PNPM_STORE_DIR}" >/dev/null 2>&1 || true
  fi
}

disk_free_mb() {
  local path="${1:-${APP_DIR}}"
  mkdir -p "${path}"
  df -Pm "${path}" | awk 'NR==2 {print $4}'
}

# 一次性 setup token：由 API 在 setup 模式启动时自行生成/重写，
# 脚本只读取校验文件权限，不参与生成，避免覆盖后打印出作废口令。
setup_token_read() {
  [[ -f "${SETUP_TOKEN_FILE}" ]] || return 1
  local token
  token="$(tr -d '\r\n' <"${SETUP_TOKEN_FILE}")"
  [[ -n "${token}" ]] || return 1
  printf '%s' "${token}"
}

wait_setup_token() {
  local timeout="${1:-15}" i=0
  while ((i < timeout)); do
    if setup_token_read >/dev/null 2>&1; then
      chmod 600 "${SETUP_TOKEN_FILE}" 2>/dev/null || true
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  return 1
}

# ---- HTTP 健康检查 ----
listen_host() { env_get HOST "$(env_get SETUP_HOST 0.0.0.0)"; }
listen_port() { env_get PORT "$(env_get SETUP_PORT "${DEFAULT_PORT}")"; }

local_health_url() {
  printf 'http://%s:%s/healthz' "$(probe_host "$(listen_host)")" "$(listen_port)"
}

# 健康检查：setup 模式 {ok:true,mode:'setup',db:'not-configured'}，正常模式 {ok:true,db:'up'}
HEALTH_MODE=""
health_mode() {
  local body mode
  body="$(curl -fsS --max-time 3 "$(local_health_url)" 2>/dev/null)" || return 1
  mode="$(printf '%s' "${body}" | node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const j = JSON.parse(s);
        if (j.ok === true && j.mode === "setup") return process.stdout.write("setup");
        if (j.ok === true && j.db === "up") return process.stdout.write("normal");
      } catch {}
      process.exit(1);
    });
  ' 2>/dev/null)" || return 1
  [[ -n "${mode}" ]] || return 1
  HEALTH_MODE="${mode}"
  return 0
}

wait_healthy() {
  local timeout="${1:-30}" interval="${2:-2}" waited=0
  while ((waited < timeout)); do
    if health_mode; then
      log "健康检查通过：$(local_health_url)（mode=${HEALTH_MODE}，第 $((waited / interval + 1)) 次）"
      return 0
    fi
    sleep "${interval}"
    waited=$((waited + interval))
  done
  return 1
}

wait_http() {
  local url="$1" tries="${2:-30}" pause="${3:-2}" i
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS --max-time 5 -o /dev/null "${url}"; then
      log "健康检查通过：${url}（第 ${i} 次）"
      return 0
    fi
    sleep "${pause}"
  done
  warn "健康检查失败：${url}（共 ${tries} 次）"
  return 1
}

# ---- 静态资源同步（root 同步到 WEB_ROOT，644/755，API 进程只读） ----
web_root() {
  env_get WEB_ROOT "${DEFAULT_WEB_ROOT}"
}

sync_static() {
  local root tmp f base item name
  root="$(web_root)"
  [[ -n "${root}" ]] || die "WEB_ROOT 为空（IP+端口安装会写入 ${DEFAULT_WEB_ROOT}）"
  [[ -d "${root}" ]] || mkdir -p "${root}" || die "无法创建 WEB_ROOT：${root}"
  [[ -f "${WEB_DIST}/index.html" ]] || die "缺少 ${WEB_DIST}/index.html（先构建）"
  log "同步静态资源 → ${root}（root:root 644/755）"

  # 1) 先上带 hash 的 assets；再清理本版不存在的旧 hash 文件
  mkdir -p "${root}/assets"
  cp -a "${WEB_DIST}/assets/." "${root}/assets/"
  for f in "${root}/assets"/*; do
    [[ -e "${f}" ]] || continue
    base="$(basename "${f}")"
    [[ -e "${WEB_DIST}/assets/${base}" ]] || rm -f "${f}"
  done

  # 2) 其余静态文件（favicon 等），跳过 assets 与 index.html
  for item in "${WEB_DIST}"/*; do
    name="$(basename "${item}")"
    [[ "${name}" == "assets" || "${name}" == "index.html" ]] && continue
    cp -a "${item}" "${root}/${name}"
  done

  # 3) 最后原子替换 index.html，避免读取方拿到半个文件或短暂 600
  tmp="${root}/.index.html.$$"
  cp "${WEB_DIST}/index.html" "${tmp}"
  chmod 644 "${tmp}"
  mv -T "${tmp}" "${root}/index.html"

  # 4) 统一属主/权限：root:root，目录 755、文件 644（不给应用用户写权限）
  if [[ "$(id -u)" -eq 0 ]]; then
    chown -R root:root "${root}"
    find "${root}" -type d -exec chmod 755 {} +
    find "${root}" -type f -exec chmod 644 {} +
  else
    warn "非 root：跳过 chown/chmod（预演模式）"
  fi
  sync -f "${root}" 2>/dev/null || true
}

# ---- systemd ----
unit_installed() {
  [[ -f "${SYSTEMD_DIR}/${SERVICE}.service" ]]
}

service_active() {
  command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "${SERVICE}"
}

restart_service() {
  unit_installed || die "${SYSTEMD_DIR}/${SERVICE}.service 未安装（先跑 install.sh）"
  log "重启服务：${SERVICE}"
  systemctl restart "${SERVICE}"
}

# ---- Node / pnpm ----
node_major() {
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

install_node() {
  local base="${NODE_DIST_BASE:-https://nodejs.org/dist}" tmp pkg expected actual
  require_cmd curl
  require_cmd xz
  require_cmd tar
  tmp="$(mktemp -d)"
  log "下载 Node 22 LTS（${base}）"
  curl -fsSL --max-time 60 "${base}/latest-v22.x/SHASUMS256.txt" -o "${tmp}/SHASUMS256.txt" ||
    die "下载 Node 校验文件失败（国内机器可设 NODE_DIST_BASE=https://npmmirror.com/mirrors/node）"
  pkg="$(grep -Eo 'node-v[0-9.]+-linux-x64\.tar\.xz' "${tmp}/SHASUMS256.txt" | head -n 1)"
  [[ -n "${pkg}" ]] || die "SHASUMS256.txt 中找不到 linux-x64 包"
  curl -fsSL --max-time 300 "${base}/latest-v22.x/${pkg}" -o "${tmp}/${pkg}" || die "下载 ${pkg} 失败"
  expected="$(grep -E " ${pkg}\$" "${tmp}/SHASUMS256.txt" | awk '{print $1}')"
  actual="$(sha256sum "${tmp}/${pkg}" | awk '{print $1}')"
  [[ "${expected}" == "${actual}" ]] || die "Node 压缩包 sha256 校验失败"
  mkdir -p /usr/local/lib/nodejs
  tar -xJf "${tmp}/${pkg}" -C /usr/local/lib/nodejs
  local dir
  dir="/usr/local/lib/nodejs/${pkg%.tar.xz}"
  ln -sfn "${dir}/bin/node" /usr/local/bin/node
  ln -sfn "${dir}/bin/npm" /usr/local/bin/npm
  ln -sfn "${dir}/bin/npx" /usr/local/bin/npx
  if [[ -e "${dir}/bin/corepack" ]]; then ln -sfn "${dir}/bin/corepack" /usr/local/bin/corepack; fi
  rm -rf "${tmp}"
  log "Node 已安装：$(node -v)（${dir}）"
}

install_pnpm() {
  local want
  want="$(node -p "require('${REPO_ROOT}/package.json').packageManager || 'pnpm@10'" 2>/dev/null | cut -d@ -f2)"
  want="${want:-10.12.4}"
  if command -v pnpm >/dev/null 2>&1 && [[ "$(pnpm -v 2>/dev/null)" == "${want}" ]]; then
    return 0
  fi
  log "安装 pnpm ${want}"
  if command -v corepack >/dev/null 2>&1; then
    corepack enable --install-directory /usr/local/bin >/dev/null 2>&1 || corepack enable >/dev/null 2>&1 || true
    COREPACK_NPM_REGISTRY="${COREPACK_NPM_REGISTRY:-${NPM_REGISTRY:-https://registry.npmjs.org}}" \
      corepack prepare "pnpm@${want}" --activate || warn "corepack prepare 失败，尝试 npm 全局安装"
  fi
  if ! command -v pnpm >/dev/null 2>&1 || [[ "$(pnpm -v 2>/dev/null)" != "${want}" ]]; then
    npm install -g --silent "pnpm@${want}" || die "pnpm 安装失败（检查网络/registry）"
  fi
  log "pnpm 版本：$(pnpm -v)"
}

ensure_node_pnpm() {
  if ! command -v node >/dev/null 2>&1; then
    install_node
  elif (($(node_major) < 22)); then
    warn "当前 Node $(node -v) 低于 22，安装 Node 22 LTS"
    install_node
  fi
  install_pnpm
}

# ---------------------------------------------------------------------------
# PostgreSQL：使用目标环境已有实例（宿主机客户端），不涉及容器
# 版本口径：支持 16 / 17 / 18（优先 18.7，以实际目标环境为准）；
#           低于 16 或高于 18 一律在迁移前拦截，避免在未验证版本上跑迁移。
# ---------------------------------------------------------------------------
PG_MIN_MAJOR=16
PG_MAX_MAJOR=18
PG_PREFERRED="18.7"

PG_USER=""
PG_PASS=""
PG_HOST=""
PG_PORT=""
PG_DB=""

pg_fields() {
  DATABASE_URL="$1" node --input-type=module -e '
    const u = new URL(process.env.DATABASE_URL);
    const dec = (v) => decodeURIComponent(v ?? "");
    process.stdout.write(
      [dec(u.username), dec(u.password), u.hostname, u.port || "5432", dec(u.pathname.replace(/^\//, ""))].join("\n") + "\n",
    );
  '
}

pg_require_client() {
  local tool missing=()
  for tool in psql pg_dump pg_restore; do
    command -v "${tool}" >/dev/null 2>&1 || missing+=("${tool}")
  done
  if ((${#missing[@]} > 0)); then
    die "宿主机缺少 PostgreSQL 客户端：${missing[*]}
  安装与目标库同主版本的客户端（PGDG 源），例如：
    apt install postgresql-client-18   # 18.x 目标环境
    apt install postgresql-client-16   # 最低兼容 16"
  fi
}

pg_prepare() {
  require_cmd node
  local uri
  uri="$(env_get DATABASE_URL)"
  [[ -n "${uri}" ]] || die "${ENV_FILE} 中没有 DATABASE_URL（或 ${INSTANCE_FILE} 未写入连接串）"
  mapfile -t _pg < <(pg_fields "${uri}")
  PG_USER="${_pg[0]}"
  PG_PASS="${_pg[1]}"
  PG_HOST="${_pg[2]}"
  PG_PORT="${_pg[3]}"
  PG_DB="${_pg[4]}"
  [[ -n "${PG_DB}" ]] || die "DATABASE_URL 里解析不出库名"
  pg_require_client
  log "PostgreSQL 客户端：宿主机 $(pg_dump --version | awk '{print $3}')（连 ${PG_HOST}:${PG_PORT}/${PG_DB}）"
}

pg_run() {
  [[ -n "${PG_DB}" ]] || die "pg_run 前必须先调用 pg_prepare"
  PGPASSWORD="${PG_PASS}" PGUSER="${PG_USER}" PGHOST="${PG_HOST}" PGPORT="${PG_PORT}" \
    PGDATABASE="${PG_DB}" "$@"
}

# 服务端主版本（用应用自带的 pg 驱动，不依赖宿主机 psql）
pg_server_version() {
  local uri="${DATABASE_URL:-$(env_get DATABASE_URL)}"
  [[ -n "${uri}" ]] || return 1
  (
    cd "${API_DIR}" 2>/dev/null || exit 1
    DATABASE_URL="${uri}" node --input-type=module -e '
      import pg from "pg";
      const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await c.connect();
      const r = await c.query("show server_version");
      await c.end();
      process.stdout.write(r.rows[0].server_version + "\n");
    '
  )
}

pg_guard_client_version() {
  local server client_major
  server="$(pg_server_version)" || die "连不上数据库（检查 DATABASE_URL / PostgreSQL 是否运行）"
  client_major="$(pg_dump --version | awk '{print $3}' | cut -d. -f1)"
  if ((client_major < ${server%%.*})); then
    die "宿主机 pg_dump ${client_major} 低于服务端 ${server}，pg_dump 会拒绝执行。
  安装与目标库同主版本的客户端：apt install postgresql-client-${server%%.*}"
  fi
}

# 版本口径闸门：16-18 放行（18.7 为首选），其它版本必须在别处验证后再换库
pg_version_supported() {
  local major="$1"
  [[ "${major}" =~ ^[0-9]+$ ]] || return 1
  ((major >= PG_MIN_MAJOR && major <= PG_MAX_MAJOR))
}

pg_version_gate() {
  local version major
  version="$(pg_server_version)" || die "迁移前检查失败：连不上数据库（检查 DATABASE_URL / PostgreSQL 状态）"
  major="${version%%.*}"
  if pg_version_supported "${major}"; then
    if [[ "${version}" == "${PG_PREFERRED}" ]]; then
      log "迁移前检查：PostgreSQL ${version}（首选版本，放行）"
    else
      log "迁移前检查：PostgreSQL ${version}（支持范围 ${PG_MIN_MAJOR}-${PG_MAX_MAJOR}，放行）"
    fi
    return 0
  fi
  die "迁移前检查失败：当前 PostgreSQL ${version}，支持范围 ${PG_MIN_MAJOR}-${PG_MAX_MAJOR}（首选 ${PG_PREFERRED}）。
  低于 ${PG_MIN_MAJOR}：升级数据库主版本后重试（升级前必须先 backup.sh）。
  高于 ${PG_MAX_MAJOR}：先在独立库上验证兼容性（sudo bash ${NATIVE_DIR}/migrate.sh --verify），
  或改用 ${PG_PREFERRED} 实例。"
}

#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 首次安装：Node/pnpm → 系统用户 → 源码 → .env → 依赖/构建/迁移 → systemd → 静态资源
#
# 用法（在解压后的仓库根执行）：
#   sudo bash infra/native/install.sh --domain https://botc.example.com \
#        --db-url 'postgres://botc:<口令>@127.0.0.1:5432/botc' \
#        --web-root /opt/1panel/www/sites/botc.example.com/index
#
# 常用附加参数：
#   --yes              非交互（不询问，直接执行）
#   --skip-build       只铺文件与 .env、装 systemd 单元，不装依赖/不构建
#   --static-only      只把现有 apps/web/dist 同步到 WEB_ROOT 后退出
#   --source DIR       源目录（默认本脚本所在仓库根）
#   --version V        首次发布版本号（默认 git 短 sha 或时间戳）
#   --node-mirror URL  Node 下载镜像（默认官方；国内可 https://npmmirror.com/mirrors/node）
#   --npm-registry URL npm 镜像（默认官方；国内可 https://registry.npmmirror.com）
#   --rehearsal        预演模式：不要求 root/不装 systemd，构建+迁移后临时起 API 验 /healthz（沙箱/CI）
#
# 不做的事：不建数据库、不建 1Panel 站点、不动 80/443、不装 Docker。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

SRC="${REPO_ROOT}"
DOMAIN=""
DB_URL=""
WEB_ROOT_ARG=""
VERSION=""
ASSUME_YES=0
SKIP_BUILD=0
STATIC_ONLY=0
REHEARSAL=0
NODE_DIST_BASE_OVERRIDE=""
NPM_REGISTRY_OVERRIDE=""

while (($# > 0)); do
  case "$1" in
    --source) shift; SRC="${1:-}" ;;
    --domain) shift; DOMAIN="${1:-}" ;;
    --db-url) shift; DB_URL="${1:-}" ;;
    --web-root) shift; WEB_ROOT_ARG="${1:-}" ;;
    --version) shift; VERSION="${1:-}" ;;
    --yes) ASSUME_YES=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --static-only) STATIC_ONLY=1 ;;
    --rehearsal) REHEARSAL=1 ;;
    --node-mirror) shift; NODE_DIST_BASE_OVERRIDE="${1:-}" ;;
    --npm-registry) shift; NPM_REGISTRY_OVERRIDE="${1:-}" ;;
    -h | --help) sed -n '2,23p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1（-h 查看用法）" ;;
  esac
  shift
done

if [[ -n "${NODE_DIST_BASE_OVERRIDE}" ]]; then NODE_DIST_BASE="${NODE_DIST_BASE_OVERRIDE}"; fi
if [[ -n "${NPM_REGISTRY_OVERRIDE}" ]]; then NPM_REGISTRY="${NPM_REGISTRY_OVERRIDE}"; fi
export NODE_DIST_BASE="${NODE_DIST_BASE:-}"
export NPM_REGISTRY="${NPM_REGISTRY:-}"

# ---- 0. 静态资源单独同步（1Panel 站点建好之后补跑，不需要 root 建用户/装服务） ----
if ((STATIC_ONLY == 1)); then
  require_env_file
  sync_static
  log "静态资源同步完成"
  exit 0
fi

if ((REHEARSAL == 1)); then
  warn "预演模式（--rehearsal）：不要求 root、不装 systemd、不建系统用户；构建/迁移后临时起 API 验 /healthz"
  APP_USER="$(id -un)"
  BOTC_USER="${APP_USER}"
  export BOTC_USER
  PNPM_STORE_DIR="${BOTC_PNPM_STORE:-${APP_DIR}/.pnpm-store}"
  BACKUP_ROOT="${BOTC_BACKUP_DIR:-/tmp/botc-backup}"
else
  require_root
  BACKUP_ROOT="${BOTC_BACKUP_DIR:-${DEFAULT_BACKUP_DIR}}"
  if ((ASSUME_YES == 0)) && [[ -t 0 ]]; then
    read -r -p "将安装 Node/pnpm、创建用户 ${APP_USER}、同步源码到 ${APP_DIR} 并重启 ${SERVICE}，继续？[y/N] " ans
    if [[ "${ans}" != "y" && "${ans}" != "Y" ]]; then die "已取消"; fi
  fi
fi

log "=== 0/7 环境自检 ==="
if ((REHEARSAL == 0)); then require_cmd systemctl; fi
require_cmd curl
[[ "$(uname -m)" == "x86_64" ]] || warn "当前架构 $(uname -m)，套件按 amd64 编写（Node/脚本仍可用，请自行确认）"
# os-release 里有 VERSION=…（会覆盖本脚本的 --version），只在子 shell 里取需要的字段
OS_PRETTY="$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-unknown}")"
OS_ID="$(. /etc/os-release 2>/dev/null && printf '%s' "${ID:-}")"
log "系统：${OS_PRETTY:-unknown}"
[[ "${OS_ID}" == "ubuntu" ]] || warn "非 Ubuntu（脚本按 Ubuntu 22.04 验证，其他发行版注意 useradd/systemd 差异）"
if ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE '^(0\.0\.0\.0|\*|\[::\]):8080$'; then
  warn "8080 已被非回环地址占用，请确认不是另一个服务（本套件只允许 127.0.0.1:8080）"
fi
for port in 80 443; do
  if ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE ":${port}\$"; then
    log "端口 ${port} 已有进程（应为 1Panel OpenResty），安装不会使用它"
  fi
done
mem_avail_mb="$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)"
swap_mb="$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo)"
if ((mem_avail_mb < 1600 && swap_mb < 1024)); then
  warn "可用内存 ${mem_avail_mb}MB、swap ${swap_mb}MB：服务器上跑 pnpm build 可能 OOM。"
  warn "建议先加 2GB swap（README §1.2）：fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile"
fi

log "=== 1/7 安装 Node 22 LTS 与 pnpm ==="
ensure_node_pnpm

log "=== 2/7 创建系统用户与目录 ==="
if ((REHEARSAL == 1)); then
  log "预演模式：跳过 useradd（使用当前用户 ${APP_USER}）"
elif ! id -u "${APP_USER}" >/dev/null 2>&1; then
  useradd --system --home-dir "${APP_DIR}" --shell /usr/sbin/nologin "${APP_USER}"
  log "已创建系统用户 ${APP_USER}"
else
  log "用户 ${APP_USER} 已存在"
fi
mkdir -p "${APP_DIR}" "${RELEASES_DIR}" "${BACKUP_ROOT}" "${PNPM_STORE_DIR}"
chmod 750 "${APP_DIR}"
chmod 700 "${BACKUP_ROOT}"

log "=== 3/7 同步源码 → ${APP_DIR} ==="
sync_source "${SRC}"
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"

log "=== 4/7 生成/检查 .env ==="
if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${NATIVE_DIR}/.env.production.example" "${ENV_FILE}"
  secret="$(openssl rand -hex 32)"
  awk -v v="${secret}" 'BEGIN{done=0} /^SESSION_SECRET=/ {print "SESSION_SECRET=" v; done=1; next}
    {print} END{if(!done) print "SESSION_SECRET=" v}' "${ENV_FILE}" >"${ENV_FILE}.tmp"
  mv "${ENV_FILE}.tmp" "${ENV_FILE}"
  log "已从模板生成 ${ENV_FILE}（SESSION_SECRET 随机）"
else
  log "${ENV_FILE} 已存在，保持原样（不覆盖）"
fi
if ((REHEARSAL == 0)); then chown root:root "${ENV_FILE}"; fi
chmod 600 "${ENV_FILE}"

# set_env_key：仅替换/追加单行，不动其他键
set_env_key() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  awk -v k="${key}" -v v="${value}" 'BEGIN{done=0}
    $0 ~ "^" k "=" {print k "=" v; done=1; next}
    {print} END{if(!done) print k "=" v}' "${ENV_FILE}" >"${tmp}"
  cat "${tmp}" >"${ENV_FILE}"
  rm -f "${tmp}"
}

if [[ -n "${DOMAIN}" ]]; then
  set_env_key PUBLIC_ORIGIN "${DOMAIN}"
  if [[ -z "${WEB_ROOT_ARG}" ]]; then
    WEB_ROOT_ARG="/opt/1panel/www/sites/$(printf '%s' "${DOMAIN}" | sed -E 's#^https?://##; s#/.*$##')/index"
  fi
fi
if [[ -n "${DB_URL}" ]]; then set_env_key DATABASE_URL "${DB_URL}"; fi
if [[ -n "${WEB_ROOT_ARG}" ]]; then set_env_key WEB_ROOT "${WEB_ROOT_ARG}"; fi
chmod 600 "${ENV_FILE}"

if ! validate_env; then
  cat >&2 <<EOF

${ENV_FILE} 还未填完整。请编辑后重跑：
  sudo nano ${ENV_FILE}
  sudo bash ${APP_DIR}/infra/native/install.sh --skip-build --yes
EOF
  exit 2
fi

log "=== 5/7 依赖 + 构建 + 迁移 ==="
if ((SKIP_BUILD == 0)); then
  install_deps
  build_app
  mkdir -p "${RELEASES_DIR}"
  VERSION="${VERSION:-$(git -C "${APP_DIR}" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d-%H%M%S)}"
  app_env
  # 版本口径：基准是 PG16；非基准（如 1Panel 现有 18.7）先在独立库全量迁移 + 冒烟，失败即停
  if ! pg_baseline_ok; then
    warn "当前 PostgreSQL 不是基准版本（16）或尚未放行：先做独立库验证"
    bash "${NATIVE_DIR}/migrate.sh" --verify ||
      die "数据库版本验证未通过：请改用原生 PostgreSQL 16（PGDG apt，端口 55433），见 README §10"
  fi
  bash "${NATIVE_DIR}/migrate.sh"
  chown -R "${APP_USER}:${APP_USER}" "${API_DIST}" "${WEB_DIST}"
else
  warn "跳过依赖/构建/迁移（--skip-build）"
  VERSION="${VERSION:-unknown}"
fi

if ((REHEARSAL == 1)); then
  log "=== 6/7 预演：临时启动 API 并校验 /healthz（不安装 systemd） ==="
  (
    cd "${API_DIR}" || exit 1
    app_env
    exec node dist/index.js
  ) >"${APP_DIR}/.rehearsal-api.log" 2>&1 &
  REHEARSAL_PID=$!
  if wait_http "$(local_health_url)" 30 1; then
    kill "${REHEARSAL_PID}" 2>/dev/null || true
    wait "${REHEARSAL_PID}" 2>/dev/null || true
    log "预演健康检查通过（正式环境由 systemd 常驻）"
  else
    tail -n 30 "${APP_DIR}/.rehearsal-api.log" >&2 || true
    kill "${REHEARSAL_PID}" 2>/dev/null || true
    die "预演失败：API 未能通过 /healthz（日志 ${APP_DIR}/.rehearsal-api.log）"
  fi
else
  log "=== 6/7 安装 systemd 单元并启动 ==="
  NODE_BIN="$(command -v node)"
  install -m 644 "${NATIVE_DIR}/botc-api.service" "${SYSTEMD_DIR}/${SERVICE}.service"
  sed -i "s#^ExecStart=.*#ExecStart=${NODE_BIN} ${API_DIR}/dist/index.js#" "${SYSTEMD_DIR}/${SERVICE}.service"
  sed -i "s#^User=.*#User=${APP_USER}#; s#^Group=.*#Group=${APP_USER}#; s#^WorkingDirectory=.*#WorkingDirectory=${API_DIR}#; s#^EnvironmentFile=.*#EnvironmentFile=${ENV_FILE}#" \
    "${SYSTEMD_DIR}/${SERVICE}.service"
  systemctl daemon-reload
  systemctl enable "${SERVICE}" >/dev/null
  systemctl restart "${SERVICE}"
  if ! wait_http "$(local_health_url)" 30 2; then
    warn "启动后健康检查未通过，最近日志："
    journalctl -u "${SERVICE}" -n 40 --no-pager >&2 || true
    die "安装未完成：修好上面报错后执行 sudo systemctl restart ${SERVICE}"
  fi
fi

log "=== 7/7 静态资源 ==="
if [[ -n "$(web_root)" ]]; then
  sync_static
else
  warn "WEB_ROOT 为空，暂不同步静态资源（建好 1Panel 站点后执行：sudo bash ${NATIVE_DIR}/install.sh --static-only）"
fi

if ((SKIP_BUILD == 0)); then
  set_version_pointer CURRENT "${VERSION}"
  log "当前版本：${VERSION}"
fi

WEB_ROOT_RESOLVED="$(web_root)"
WEB_ROOT_RESOLVED="${WEB_ROOT_RESOLVED:-/opt/1panel/www/sites/<域名>/index}"
if ((REHEARSAL == 1)); then SVC_HINT="# 预演模式未安装 systemd"; else SVC_HINT="systemctl status ${SERVICE} --no-pager"; fi
cat <<EOF

安装完成。本机验收：
  curl -fsS $(local_health_url) && echo OK
  ${SVC_HINT}
  ss -ltn | grep 8080          # 只应出现 127.0.0.1:8080

还需在 1Panel 完成（详见 ${NATIVE_DIR}/README.md §5）：
  1) 网站 → 创建「静态网站」，根目录 ${WEB_ROOT_RESOLVED}
  2) 反向代理 /api、/socket.io（或直接粘贴 ${NATIVE_DIR}/1panel-site.conf）
  3) 开启 HTTPS（Let's Encrypt），确认 http→https 跳转
  4) 浏览器访问 https://<域名>/，网页登录后看 WebSocket 是否 101

日常运维：
  升级   sudo bash ${NATIVE_DIR}/upgrade.sh --source /tmp/botc-src-<版本>
  回滚   sudo bash ${NATIVE_DIR}/rollback.sh --list
  备份   sudo bash ${NATIVE_DIR}/backup.sh
  巡检   sudo bash ${NATIVE_DIR}/healthcheck.sh
EOF

#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 首次安装（v1.24 native）：Node/pnpm → 系统用户 → release 构建 → systemd → 静态资源
# 形态：IP+端口测试模式（API 同端口托管页面与接口），不依赖面板、域名与证书。
# 不建库、不问域名、不迁移：数据库与首个管理员由首次网页 /setup 完成。
#
# 用法（在解压后的仓库根执行）：
#   sudo bash infra/native/install.sh --port 18080
#
# 参数：
#   --port N           服务端口（1024–65535；缺省沿用 .env，首次 8080）
#   --host ADDR        监听地址（默认 0.0.0.0 = 测试模式；127.0.0.1 = 仅回环）
#   --test-mode        显式测试模式（等价于 --host 0.0.0.0）
#   --version V        发布版本号（默认 git 短 sha 或时间戳），目录 releases/<V>
#   --source DIR       源目录（默认本脚本所在仓库根）
#   --yes              非交互
#   --skip-build       只铺源码/生成 .env/装 systemd，不装依赖/不构建
#   --static-only      只把 current/apps/web/dist 同步到 WEB_ROOT 后退出
#   --node-mirror URL  Node 下载镜像（默认官方；国内可 https://npmmirror.com/mirrors/node）
#   --npm-registry URL npm 镜像（默认官方；国内可 https://registry.npmmirror.com）
#   --rehearsal        预演：不要求 root/不装 systemd，构建 + 生成 token + 同步静态（沙箱用）
#
# setup 模式：无 data/instance.json 时只装代码/systemd/静态，生成
#   /opt/botc/data/setup-token（0600，属主 botc）并打印；API 以 setup 模式启动。
#   网页 /setup 完成后由后端写 instance.json 并删除 token。
# 静态资源：构建产物同步到 WEB_ROOT（默认 /opt/botc/web），由 API 同端口托管。
# 测试模式安全提示：无 HTTPS；安全组/防火墙只放行你自己的 IP；setup token 仍然生效。
# 不做的事：不建库、不动 80/443、不装 Docker、不配域名与证书。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

SRC="${REPO_ROOT}"
VERSION=""
PORT_OPT=""
HOST_OPT=""
WEB_ROOT_OPT=""
ASSUME_YES=0
SKIP_BUILD=0
STATIC_ONLY=0
REHEARSAL=0
NODE_DIST_BASE_OVERRIDE=""
NPM_REGISTRY_OVERRIDE=""

while (($# > 0)); do
  case "$1" in
    --source) shift; SRC="${1:-}" ;;
    --version) shift; VERSION="${1:-}" ;;
    --port) shift; PORT_OPT="${1:-}" ;;
    --host) shift; HOST_OPT="${1:-}" ;;
    --test-mode) HOST_OPT="${HOST_OPT:-0.0.0.0}" ;;
    --web-root) shift; WEB_ROOT_OPT="${1:-}" ;;
    --yes) ASSUME_YES=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --static-only) STATIC_ONLY=1 ;;
    --rehearsal) REHEARSAL=1 ;;
    --node-mirror) shift; NODE_DIST_BASE_OVERRIDE="${1:-}" ;;
    --npm-registry) shift; NPM_REGISTRY_OVERRIDE="${1:-}" ;;
    -h | --help) sed -n '3,28p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1（-h 查看用法）" ;;
  esac
  shift
done

if [[ -n "${NODE_DIST_BASE_OVERRIDE}" ]]; then NODE_DIST_BASE="${NODE_DIST_BASE_OVERRIDE}"; fi
if [[ -n "${NPM_REGISTRY_OVERRIDE}" ]]; then NPM_REGISTRY="${NPM_REGISTRY_OVERRIDE}"; fi
export NODE_DIST_BASE="${NODE_DIST_BASE:-}"
export NPM_REGISTRY="${NPM_REGISTRY:-}"

if ((STATIC_ONLY == 1)); then
  require_env_file
  sync_static
  log "静态资源同步完成"
  exit 0
fi

# ---- 端口：--port > .env 已有合法 PORT > 默认 8080 ----
if [[ -n "${PORT_OPT}" ]]; then
  valid_port "${PORT_OPT}" || die "--port 需为 1024–65535 的整数：${PORT_OPT}"
  API_PORT="${PORT_OPT}"
elif [[ -f "${ENV_FILE}" ]] && valid_port "$(env_get PORT "")"; then
  API_PORT="$(env_get PORT "")"
  log "沿用 ${ENV_FILE} 中的 PORT=${API_PORT}（要换端口请加 --port）"
else
  API_PORT="${DEFAULT_API_PORT}"
fi
if port_conflict "${API_PORT}"; then
  die "端口 ${API_PORT} 已被占用：$(port_holders "${API_PORT}")
  换一个端口：bash $0 --port <1024–65535>；查看占用：ss -ltnp | grep :${API_PORT}"
fi

# ---- 监听地址：--host > .env 已有 HOST > 0.0.0.0（测试模式）----
if [[ -n "${HOST_OPT}" ]]; then
  API_HOST="${HOST_OPT}"
elif [[ -f "${ENV_FILE}" ]] && [[ -n "$(env_get HOST "")" ]]; then
  API_HOST="$(env_get HOST "")"
else
  API_HOST="0.0.0.0"
fi
valid_host "${API_HOST}" || die "--host 不合法：${API_HOST}（用 0.0.0.0 或具体 IP）"

if ((REHEARSAL == 1)); then
  warn "预演模式（--rehearsal）：不要求 root、不装 systemd、不建系统用户"
  APP_USER="$(id -un)"
  export BOTC_USER="${APP_USER}"
else
  require_root
  if ((ASSUME_YES == 0)) && [[ -r /dev/tty ]]; then
    printf '将安装 Node/pnpm、创建用户 %s、构建到 %s 并重启 %s，继续？[y/N] ' "${APP_USER}" "${APP_DIR}" "${SERVICE}" >/dev/tty
    read -r ans </dev/tty || ans=""
    [[ "${ans}" == "y" || "${ans}" == "Y" ]] || die "已取消"
  fi
fi

log "=== 0/7 环境自检 ==="
if ((REHEARSAL == 0)); then require_cmd systemctl; fi
require_cmd curl
[[ "$(uname -m)" == "x86_64" ]] || warn "当前架构 $(uname -m)，套件按 amd64 编写（请自行确认）"
OS_PRETTY="$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-unknown}")"
OS_ID="$(. /etc/os-release 2>/dev/null && printf '%s' "${ID:-}")"
log "系统：${OS_PRETTY:-unknown}"
[[ "${OS_ID}" == "ubuntu" ]] || warn "非 Ubuntu（脚本按 Ubuntu 22.04 验证）"
log "监听地址：${API_HOST}:${API_PORT}（测试模式：同端口托管页面与接口）"
mem_avail_mb="$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)"
swap_mb="$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo)"
if ((mem_avail_mb < 1600 && swap_mb < 1024)); then
  warn "可用内存 ${mem_avail_mb}MB、swap ${swap_mb}MB：构建可能 OOM，建议先加 2GB swap"
fi
free_mb="$(disk_free_mb "${APP_DIR}")"
if ((free_mb < 2048)); then
  warn "磁盘可用 ${free_mb}MB：release + store 建议 ≥3GB，构建可能失败"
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
mkdir -p "${APP_DIR}" "${RELEASES_DIR}" "${DATA_DIR}" "${PNPM_STORE_DIR}"
chmod 755 "${APP_DIR}"
chmod 700 "${DATA_DIR}"
if [[ "$(id -u)" -eq 0 ]]; then
  chown "${APP_USER}:${APP_USER}" "${DATA_DIR}" "${PNPM_STORE_DIR}"
fi

log "=== 3/7 生成/检查 .env（不建库、不问域名） ==="
ENV_PREEXISTED=0
if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${NATIVE_DIR}/.env.production.example" "${ENV_FILE}"
  env_set SESSION_SECRET "$(openssl rand -hex 32)"
  log "已从模板生成 ${ENV_FILE}（SESSION_SECRET 随机）"
else
  ENV_PREEXISTED=1
  log "${ENV_FILE} 已存在，保持原样（不覆盖）"
  existing_secret="$(env_get SESSION_SECRET)"
  if [[ ${#existing_secret} -lt 32 || "${existing_secret}" == *CHANGE_ME* ]]; then
    env_set SESSION_SECRET "$(openssl rand -hex 32)"
    log "SESSION_SECRET 为空/示例值，已重新生成"
  fi
fi
env_set HOST "${API_HOST}"
env_set PORT "${API_PORT}"
# setup 模式目前由后端固定读 SETUP_PORT（默认 8080），这里与所选端口对齐，
# 否则自定义端口时安装期健康检查会打到错误端口（后端 setup 分支的监听地址仍是 127.0.0.1，见 README §13）。
env_set SETUP_PORT "${API_PORT}"
log "已写入 ${ENV_FILE}：HOST=${API_HOST} PORT=${API_PORT}（systemd 通过 EnvironmentFile 沿用）"
env_set NODE_ENV "production"
env_set TRUST_PROXY "true"
env_set BOTC_DATA_DIR "${DATA_DIR}"
# 旧版模板里的 DATABASE_URL 占位值会挡住校验；v1.23 不再需要它（由 /setup 写 instance.json）
if [[ "$(env_get DATABASE_URL)" == *CHANGE_ME* ]]; then
  env_set DATABASE_URL ""
  log "已清空 .env 中的 DATABASE_URL 占位值（数据库连接改由 /setup 写入 instance.json）"
fi
# 静态资源目录：首次安装取 APP_DIR/web（API 同端口托管）；重装沿用 .env 的 WEB_ROOT
if [[ -n "${WEB_ROOT_OPT}" ]]; then
  WEB_ROOT_RESOLVED="${WEB_ROOT_OPT}"
elif ((ENV_PREEXISTED == 1)) && [[ -n "$(env_get WEB_ROOT "")" ]]; then
  WEB_ROOT_RESOLVED="$(env_get WEB_ROOT "")"
else
  WEB_ROOT_RESOLVED="${APP_DIR}/web"
fi
env_set WEB_ROOT "${WEB_ROOT_RESOLVED}"
mkdir -p "${WEB_ROOT_RESOLVED}"
log "静态资源目录：WEB_ROOT=${WEB_ROOT_RESOLVED}"
if [[ "$(id -u)" -eq 0 ]]; then chown root:root "${ENV_FILE}"; fi
chmod 600 "${ENV_FILE}"
validate_env || die_code 2 ".env 检查未通过（见上），修正后重跑"

VERSION="${VERSION:-$(git -C "${SRC}" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d-%H%M%S)}"
[[ "${VERSION}" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die "版本号不合法：${VERSION}"
REL_DIR="$(release_dir "${VERSION}")"

log "=== 4/7 同步源码 → ${REL_DIR}（root 建目录，chown botc） ==="
if ((SKIP_BUILD == 0)); then
  mkdir -p "${REL_DIR}"
  sync_source "${SRC}" "${REL_DIR}"
  ensure_app_owner_recursive "${REL_DIR}"

  log "=== 5/7 依赖 + 构建（sudo -u ${APP_USER}） ==="
  install_deps "${REL_DIR}"
  build_app "${REL_DIR}"
  ensure_app_owner_recursive "${REL_DIR}"
else
  warn "跳过依赖/构建（--skip-build）"
  mkdir -p "${REL_DIR}"
  ensure_app_owner_recursive "${REL_DIR}"
fi

log "=== 6/7 setup 状态 / systemd ==="
SETUP_TOKEN=""
if instance_exists; then
  log "检测到 ${INSTANCE_FILE}：实例已初始化，本次不执行数据库迁移（升级请用 upgrade.sh）"
else
  log "未检测到 ${INSTANCE_FILE}：以 setup 模式启动（不建库、不迁移）"
  log "setup token 由 API 启动时自行生成到 ${SETUP_TOKEN_FILE}（0600，${APP_USER}）"
fi

if ((REHEARSAL == 1)); then
  switch_current "${VERSION}"
  log "预演：已切换 ${CURRENT_LINK} → releases/${VERSION}（systemd 未安装，API 未启动）"
else
  NODE_BIN="$(command -v node)"
  install -m 644 "${NATIVE_DIR}/botc-api.service" "${SYSTEMD_DIR}/${SERVICE}.service"
  sed -i "s#^ExecStart=.*#ExecStart=${NODE_BIN} ${CURRENT_LINK}/apps/api/dist/index.js#" "${SYSTEMD_DIR}/${SERVICE}.service"
  sed -i "s#^WorkingDirectory=.*#WorkingDirectory=${CURRENT_LINK}/apps/api#" "${SYSTEMD_DIR}/${SERVICE}.service"
  sed -i "s#^User=.*#User=${APP_USER}#; s#^Group=.*#Group=${APP_USER}#; s#^EnvironmentFile=.*#EnvironmentFile=${ENV_FILE}#" \
    "${SYSTEMD_DIR}/${SERVICE}.service"
  systemctl daemon-reload
  systemctl enable "${SERVICE}" >/dev/null
  switch_current "${VERSION}"
  systemctl restart "${SERVICE}"
  if instance_exists; then
    if ! wait_healthy 30; then
      journalctl -u "${SERVICE}" -n 40 --no-pager >&2 || true
      die_code 8 "启动后健康检查未通过"
    fi
    [[ "${HEALTH_MODE}" == "normal" ]] || warn "instance.json 存在但健康检查仍报 setup 模式，请检查 BOTC_DATA_DIR=$DATA_DIR 是否与后端一致"
  else
    if wait_healthy 30; then
      [[ "${HEALTH_MODE}" == "setup" ]] && log "setup 模式 API 已就绪（db=not-configured）"
    else
      journalctl -u "${SERVICE}" -n 40 --no-pager >&2 || true
      warn "setup 模式健康检查未通过——按后端契约排查：journalctl -u ${SERVICE} -n 50"
    fi
    if wait_setup_token 15; then
      SETUP_TOKEN="$(setup_token_read)"
    else
      warn "未读到 ${SETUP_TOKEN_FILE}：口令见 systemctl status ${SERVICE} / journalctl -u ${SERVICE} -n 30 的启动横幅"
    fi
  fi
fi

log "=== 7/7 静态资源 ==="
sync_static

cat <<EOF

安装完成。
  版本      : ${VERSION}（${CURRENT_LINK} → releases/${VERSION}）
  服务      : ${SERVICE}（${API_HOST}:${API_PORT}）
  访问地址  : http://<服务器公网IP>:${API_PORT}/
  端口      : ${API_PORT}（写入 ${ENV_FILE} 的 PORT，systemd 沿用）
  数据目录  : ${DATA_DIR}
  静态目录  : ${WEB_ROOT_RESOLVED}（API 同端口托管）
  setup 状态: $(instance_exists && echo "已初始化（instance.json 存在）" || echo "等待网页 /setup 初始化")
EOF

if [[ -n "${SETUP_TOKEN}" ]]; then
  cat <<EOF

一次性 setup token（0600，只显示这一次；每次进入 setup 模式都会重新生成）：
  ${SETUP_TOKEN}

下一步：
  1) 浏览器打开 http://<服务器公网IP>:${API_PORT}/setup（当前无 HTTPS，仅测试用）
  2) 填入数据库信息并创建首个管理员
  3) finish 后后端写 ${INSTANCE_FILE}、删 token 并退出，由 systemd 拉起进入正常模式
EOF
fi

cat <<EOF

本机验收：
  curl -fsS $(local_health_url) && echo OK
  systemctl status ${SERVICE} --no-pager
  ss -ltn | grep ${API_PORT}          # 监听地址应为 ${API_HOST}:${API_PORT}

日常运维：
  升级   sudo bash ${NATIVE_DIR}/upgrade.sh --check
  回滚   sudo bash ${NATIVE_DIR}/upgrade.sh --rollback
  备份   sudo bash ${NATIVE_DIR}/backup.sh
  巡检   sudo bash ${NATIVE_DIR}/healthcheck.sh
EOF

if [[ "${API_HOST}" != "127.0.0.1" ]]; then
  cat <<EOF

测试模式安全提示（IP+端口，无 HTTPS）：
  - 明文传输：只适合自测，不要放真实账号口令
  - 云安全组/本机防火墙只放行你自己的 IP 访问 ${API_PORT}，不要对 0.0.0.0/0 开放
  - 一次性 setup token 仍然生效；完成后入口自动关闭
  - 收回到仅回环：改 ${ENV_FILE} 的 HOST=127.0.0.1 后 systemctl restart ${SERVICE}
EOF
fi

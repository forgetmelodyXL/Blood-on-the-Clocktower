#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 首次安装（v1.23 native）：Node/pnpm → 系统用户 → release 目录构建 → systemd → 静态资源
# 不建库、不问域名、不迁移：数据库与首个管理员由首次网页 /setup 完成。
#
# 用法（在解压后的仓库根执行）：
#   sudo bash infra/native/install.sh --web-root /opt/1panel/www/sites/<域名>/index
#
# 参数：
#   --web-root DIR     1Panel 站点根目录（写入 .env 的 WEB_ROOT，用于同步静态）
#   --version V        发布版本号（默认 git 短 sha 或时间戳），目录 releases/<V>
#   --source DIR       源目录（默认本脚本所在仓库根）
#   --port N           API 监听端口（1024–65535，只绑 127.0.0.1；缺省沿用 .env，首次为 8080）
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
# 不做的事：不建库、不建 1Panel 站点、不动 80/443、不装 Docker。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

SRC="${REPO_ROOT}"
WEB_ROOT_ARG=""
VERSION=""
PORT_OPT=""
ASSUME_YES=0
SKIP_BUILD=0
STATIC_ONLY=0
REHEARSAL=0
NODE_DIST_BASE_OVERRIDE=""
NPM_REGISTRY_OVERRIDE=""

while (($# > 0)); do
  case "$1" in
    --source) shift; SRC="${1:-}" ;;
    --web-root) shift; WEB_ROOT_ARG="${1:-}" ;;
    --version) shift; VERSION="${1:-}" ;;
    --port) shift; PORT_OPT="${1:-}" ;;
    --yes) ASSUME_YES=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --static-only) STATIC_ONLY=1 ;;
    --rehearsal) REHEARSAL=1 ;;
    --node-mirror) shift; NODE_DIST_BASE_OVERRIDE="${1:-}" ;;
    --npm-registry) shift; NPM_REGISTRY_OVERRIDE="${1:-}" ;;
    -h | --help) sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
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

# ---- API 端口：--port > .env 里已有的合法 PORT > 默认 8080（只绑回环）----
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
log "API 端口：127.0.0.1:${API_PORT}（只绑回环）"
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
if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${NATIVE_DIR}/.env.production.example" "${ENV_FILE}"
  env_set SESSION_SECRET "$(openssl rand -hex 32)"
  log "已从模板生成 ${ENV_FILE}（SESSION_SECRET 随机）"
else
  log "${ENV_FILE} 已存在，保持原样（不覆盖）"
  existing_secret="$(env_get SESSION_SECRET)"
  if [[ ${#existing_secret} -lt 32 || "${existing_secret}" == *CHANGE_ME* ]]; then
    env_set SESSION_SECRET "$(openssl rand -hex 32)"
    log "SESSION_SECRET 为空/示例值，已重新生成"
  fi
fi
env_set HOST "127.0.0.1"
env_set PORT "${API_PORT}"
log "已写入 ${ENV_FILE}：HOST=127.0.0.1 PORT=${API_PORT}（systemd 通过 EnvironmentFile 沿用）"
env_set NODE_ENV "production"
env_set TRUST_PROXY "true"
env_set BOTC_DATA_DIR "${DATA_DIR}"
# 旧版模板里的 DATABASE_URL 占位值会挡住校验；v1.23 不再需要它（由 /setup 写 instance.json）
if [[ "$(env_get DATABASE_URL)" == *CHANGE_ME* ]]; then
  env_set DATABASE_URL ""
  log "已清空 .env 中的 DATABASE_URL 占位值（数据库连接改由 /setup 写入 instance.json）"
fi
if [[ -n "${WEB_ROOT_ARG}" ]]; then env_set WEB_ROOT "${WEB_ROOT_ARG}"; fi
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
if [[ -n "$(web_root)" ]]; then
  sync_static
else
  warn "WEB_ROOT 为空：建好 1Panel 站点后执行 sudo bash ${NATIVE_DIR}/install.sh --static-only"
fi

SITE_CONF="${APP_DIR}/1panel-site.conf"
render_1panel_conf "${SITE_CONF}" "${WEB_ROOT_ARG:-$(web_root)}" ||
  warn "1Panel 反代配置生成失败：按 ${NATIVE_DIR}/1panel-site.conf 模板手工替换 @API_PORT@ 为 ${API_PORT}"

cat <<EOF

安装完成。
  版本      : ${VERSION}（${CURRENT_LINK} → releases/${VERSION}）
  服务      : ${SERVICE}（127.0.0.1:${API_PORT}）
  端口      : ${API_PORT}（写入 ${ENV_FILE} 的 PORT，systemd 沿用）
  数据目录  : ${DATA_DIR}
  反代配置  : ${SITE_CONF}（upstream 127.0.0.1:${API_PORT}）
  setup 状态: $(instance_exists && echo "已初始化（instance.json 存在）" || echo "等待网页 /setup 初始化")
EOF

if [[ -n "${SETUP_TOKEN}" ]]; then
  cat <<EOF

一次性 setup token（0600，只显示这一次；每次进入 setup 模式都会重新生成）：
  ${SETUP_TOKEN}

下一步：
  1) 在 1Panel 建静态站点（根目录 ${WEB_ROOT_ARG:-<站点根>}），反代 /api、/socket.io 到 127.0.0.1:${API_PORT}
  2) 配 HTTPS 后打开 https://<域名>/setup，填入数据库信息并创建首个管理员
  3) finish 后后端写 ${INSTANCE_FILE}、删 token 并退出，由 systemd 拉起进入正常模式
EOF
fi

cat <<EOF

本机验收：
  curl -fsS $(local_health_url) && echo OK
  systemctl status ${SERVICE} --no-pager
  ss -ltn | grep ${API_PORT}          # 只应出现 127.0.0.1:${API_PORT}

日常运维：
  升级   sudo bash ${NATIVE_DIR}/upgrade.sh --check
  回滚   sudo bash ${NATIVE_DIR}/upgrade.sh --rollback
  备份   sudo bash ${NATIVE_DIR}/backup.sh
  巡检   sudo bash ${NATIVE_DIR}/healthcheck.sh
EOF

if [[ -f "${SITE_CONF}" ]]; then
  cat <<EOF

------------------------------------------------------------------
1Panel 反代配置（已按端口 ${API_PORT} 生成，可直接粘贴到：
  1Panel → 网站 → <站点> → 配置文件）
  粘贴前请替换：botc.example.com → 你的域名；root → 你的站点根目录
  文件：${SITE_CONF}
------------------------------------------------------------------
EOF
  cat "${SITE_CONF}"
fi

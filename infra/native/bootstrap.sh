#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 一键引导：检查环境 → 交互收集参数 → 自动建库/账号 → 生成 .env → 调用 install.sh
#
# 用法：
#   sudo bash infra/native/bootstrap.sh
#   sudo bash infra/native/bootstrap.sh --domain https://botc.example.com --yes
#   非交互（CI/演练）：--db-mode url --db-url 'postgres://...' --web-root <路径> --yes
#
# 可选参数：
#   --domain URL          站点域名（PUBLIC_ORIGIN）
#   --web-root PATH       1Panel 站点根（默认 /opt/1panel/www/sites/<域名>/index）
#   --db-mode auto|url    auto=自动建库（默认，优先 1Panel 容器），url=用已有连接串
#   --db-url URL          已有连接串（--db-mode url 时必填）
#   --db-name / --db-user / --db-pass    自动建库时的库名/用户/口令（口令留空则随机生成）
#   --super-host/--super-port/--super-user/--super-pass
#                         无 docker 时的超级用户连接（默认 127.0.0.1:5432/postgres）
#   --version V           首次发布版本号（默认 git 短 sha 或时间戳）
#   --quick               只问域名（其余全默认）：库/用户 botc、随机 32 位口令、自动建库、装 systemd
#   --rehearsal           预演模式：不要求 root、不装 systemd，构建/迁移后临时起 API 验 /healthz
#   --from-github [REF]   源码不在本机时，从 GitHub 下载源码包（私有仓库需先用 tar 上传）
#   --yes                 非交互（缺省值直接采用）
#
# 安全：口令一律 `read -s` 不回显、不写日志；SQL 通过 stdin 传入，不进命令行参数。
# 不做：不装 Docker、不创建 PostgreSQL 容器、不改 80/443、不自动配置 1Panel 站点/证书。
#
# 待改（新口径，契约待架构师方案，暂不作为最终交付）：
#   下一版安装不再询问域名、不再建库/问数据库；改为生成一次性 setup token
#   （/opt/botc/.setup-token，600）以 setup 模式启动，数据库与首个管理员由网页 /setup 完成。
#   本文件中的 --quick 自动建库与域名交互属临时行为，届时删除。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

GITHUB_OWNER="forgetmelodyXL"
GITHUB_REPO="Blood-on-the-Clocktower"

SRC="${BOTC_SOURCE:-${REPO_ROOT}}"
DOMAIN=""
WEB_ROOT_ARG=""
DB_MODE=""
DB_URL=""
DB_NAME="botc"
DB_USER="botc"
DB_PASS=""
SUPER_HOST="127.0.0.1"
SUPER_PORT=""
SUPER_USER="postgres"
SUPER_PASS=""
VERSION=""
ASSUME_YES=0
REHEARSAL=0
QUICK=0
FROM_GITHUB=""
GITHUB_REF="main"

while (($# > 0)); do
  case "$1" in
    --domain) shift; DOMAIN="${1:-}" ;;
    --web-root) shift; WEB_ROOT_ARG="${1:-}" ;;
    --db-mode) shift; DB_MODE="${1:-}" ;;
    --db-url) shift; DB_URL="${1:-}" ;;
    --db-name) shift; DB_NAME="${1:-}"; DB_NAME_SET=1 ;;
    --db-user) shift; DB_USER="${1:-}"; DB_USER_SET=1 ;;
    --db-pass) shift; DB_PASS="${1:-}" ;;
    --super-host) shift; SUPER_HOST="${1:-}" ;;
    --super-port) shift; SUPER_PORT="${1:-}" ;;
    --super-user) shift; SUPER_USER="${1:-}" ;;
    --super-pass) shift; SUPER_PASS="${1:-}" ;;
    --version) shift; VERSION="${1:-}" ;;
    --rehearsal) REHEARSAL=1 ;;
    --from-github)
      FROM_GITHUB=1
      if [[ "${2:-}" != "" && "${2:-}" != --* ]]; then shift; GITHUB_REF="$1"; fi
      ;;
    --yes) ASSUME_YES=1 ;;
    --quick) QUICK=1 ASSUME_YES=1 ;;
    -h | --help) sed -n '2,27p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1（-h 查看用法）" ;;
  esac
  shift
done

# 交互一律读 /dev/tty：支持 `curl -o /tmp/x.sh && sudo bash /tmp/x.sh`（stdin 可能是脚本本身/管道）
TTY_DEV=""
[[ -r /dev/tty ]] && TTY_DEV="/dev/tty"
say() { if [[ -n "${TTY_DEV}" ]]; then printf '%s' "$*" >"${TTY_DEV}"; else printf '%s' "$*"; fi; }
tty_available() { [[ -n "${TTY_DEV}" ]]; }

if ((QUICK == 1)); then
  if [[ -n "${DB_URL}" ]]; then DB_MODE="url"; else DB_MODE="${DB_MODE:-auto}"; fi
  DB_NAME="${DB_NAME:-botc}"
  DB_USER="${DB_USER:-botc}"
  if [[ -z "${DB_PASS}" ]]; then DB_PASS="$(openssl rand -hex 16)"; fi
  log "quick 模式：库/用户默认 botc，口令随机 32 位（不显示），其余按默认"
fi

ask() { # ask <提示> <默认值> <结果变量>
  local label="$1" def="$2" var="$3" ans=""
  if [[ -n "${def}" ]]; then say "${label} [${def}]："; else say "${label}："; fi
  if tty_available; then read -r ans <"${TTY_DEV}" || ans=""; else say '(非交互)'; fi
  [[ -n "${ans}" ]] || ans="${def}"
  printf -v "${var}" '%s' "${ans}"
}

ask_secret() { # ask_secret <提示> <结果变量>（不回显；留空表示自动生成/沿用）
  local label="$1" var="$2" ans=""
  if tty_available; then
    say "${label}（留空自动生成，不回显）："
    read -rs ans <"${TTY_DEV}" || ans=""
    say $'\n'
  else
    say "${label}（非交互，使用 --db-pass/--super-pass）\n"
  fi
  printf -v "${var}" '%s' "${ans}"
}

confirm() { # confirm <提示> <默认Y|N>
  local label="$1" def="${2:-N}" ans=""
  if ((ASSUME_YES == 1)); then return 0; fi
  if ! tty_available; then
    [[ "${def}" == "Y" ]] && return 0
    return 1
  fi
  say "${label} [${def}]："
  read -r ans <"${TTY_DEV}" || ans=""
  [[ -z "${ans}" ]] && ans="${def}"
  [[ "${ans}" == "y" || "${ans}" == "Y" ]]
}

require_identifier() {
  [[ "$2" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "$1 只能包含字母/数字/下划线且不以数字开头：$2"
}

# 口令只允许 URL 安全字符：避免 percent-encoding 依赖，也避免拼 SQL 时被特殊字符破坏
require_safe_password() {
  [[ "$1" =~ ^[A-Za-z0-9._~-]{12,128}$ ]] ||
    die "口令只允许字母/数字/._~- 且长度 ≥12（自动生成的 32 位 hex 一定符合）。含 @ : / ? # % 等字符会破坏连接串"
}

# 在数据库所在环境执行 psql（容器内优先；宿主 psql 兜底），SQL 走 stdin，口令不进 argv
run_admin_sql() {
  if [[ "${ADMIN_CHANNEL}" == "container" ]]; then
    docker exec -i "${PG_CONTAINER_NAME}" psql -U "${SUPER_USER}" -d postgres -v ON_ERROR_STOP=1 -f -
  else
    PGPASSWORD="${SUPER_PASS}" psql -U "${SUPER_USER}" -h "${SUPER_HOST}" -p "${SUPER_PORT}" \
      -d postgres -v ON_ERROR_STOP=1 -f -
  fi
}

# 数据库连通性与版本：有 psql 用 psql，否则用应用自带 pg 驱动（已装依赖时），都没有就跳过预检
db_probe() {
  local uri="$1"
  if [[ "${ADMIN_CHANNEL}" == "container" ]] && command -v docker >/dev/null 2>&1; then
    docker exec -i "${PG_CONTAINER_NAME}" psql -U "${SUPER_USER}" -d "${DB_NAME}" -tAc 'show server_version' 2>/dev/null && return 0
  fi
  if command -v psql >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
    local u p h po d
    read -r u p h po d < <(DATABASE_URL="${uri}" node --input-type=module -e '
      const x = new URL(process.env.DATABASE_URL);
      const dec = (v) => decodeURIComponent(v ?? "");
      process.stdout.write([dec(x.username), dec(x.password), x.hostname, x.port || "5432", dec(x.pathname.slice(1))].join(" "));
    ' 2>/dev/null || true)
    if [[ -n "${u:-}" ]]; then
      PGPASSWORD="${p}" psql -U "${u}" -h "${h}" -p "${po}" -d "${d}" -tAc 'show server_version' 2>/dev/null && return 0
    fi
  fi
  if [[ -d "${API_DIR}/node_modules/pg" ]]; then
    DATABASE_URL="${uri}" pg_server_version 2>/dev/null && return 0
  fi
  return 1
}

download_from_github() {
  local tmp url
  require_cmd curl
  require_cmd tar
  tmp="$(mktemp -d)"
  url="https://codeload.github.com/${GITHUB_OWNER}/${GITHUB_REPO}/tar.gz/${GITHUB_REF}"
  log "下载源码：${url}"
  curl -fsSL --max-time 300 "${url}" -o "${tmp}/src.tar.gz" ||
    die "下载失败（私有仓库需要登录凭据，请改用「上传 tar.gz 后运行」）"
  tar xzf "${tmp}/src.tar.gz" -C "${tmp}"
  SRC="$(find "${tmp}" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [[ -f "${SRC}/package.json" ]] || die "下载的源码包结构异常：${SRC}"
  export BOTC_SOURCE="${SRC}"
}

# ---------------------------------------------------------------------------
# 0. 源码定位
# ---------------------------------------------------------------------------
if [[ ! -f "${SRC}/package.json" ]]; then
  if [[ -n "${FROM_GITHUB}" ]]; then
    download_from_github
  else
    die "当前目录不是仓库根（缺 package.json）：${SRC}
  私有仓库请先上传并解压 botc-native-*.tar.gz：
    sudo mkdir -p /opt/botc-src && sudo tar xzf botc-native-*.tar.gz -C /opt/botc-src
    cd /opt/botc-src && sudo bash infra/native/bootstrap.sh"
  fi
fi
log "源码目录：${SRC}"

# ---------------------------------------------------------------------------
# 1. 环境检查
# ---------------------------------------------------------------------------
if ((REHEARSAL == 0)); then
  require_root
  APP_USER="${BOTC_USER:-botc}"
else
  warn "预演模式（--rehearsal）：不要求 root、不装 systemd，仅验证建库→构建→迁移→/healthz"
  APP_USER="$(id -un)"
  BOTC_USER="${APP_USER}"
  export BOTC_USER
fi

# os-release 里的 VERSION=… 会覆盖本脚本的版本号，只在子 shell 里取需要的字段
OS_PRETTY="$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-unknown}")"
OS_ID="$(. /etc/os-release 2>/dev/null && printf '%s' "${ID:-}")"
log "系统：${OS_PRETTY:-unknown}"
[[ "${OS_ID}" == "ubuntu" ]] || warn "非 Ubuntu，脚本按 Ubuntu 22.04 验证过"
if ! command -v node >/dev/null 2>&1 || (($(node_major) < 22)) || ! command -v pnpm >/dev/null 2>&1; then
  warn "Node ≥22 / pnpm 未就绪，交给 install.sh 安装（官方 Node 22 LTS + pnpm）"
else
  log "Node $(node -v) / pnpm $(pnpm -v)"
fi

# ---------------------------------------------------------------------------
# 2. 交互收集
# ---------------------------------------------------------------------------
if [[ -z "${DOMAIN}" ]]; then
  ask "站点域名（含协议，如 https://botc.example.com）" "" DOMAIN
fi
[[ "${DOMAIN}" == http://* || "${DOMAIN}" == https://* ]] || die "域名必须带 http:// 或 https://"
[[ "${DOMAIN}" != */ ]] || die "域名不要以 / 结尾"
DOMAIN_HOST="$(printf '%s' "${DOMAIN}" | sed -E 's#^https?://##; s#/.*$##')"
[[ -n "${WEB_ROOT_ARG}" ]] || WEB_ROOT_ARG="/opt/1panel/www/sites/${DOMAIN_HOST}/index"
if [[ -z "${WEB_ROOT_ARG}" ]]; then
  ask "1Panel 站点根目录" "/opt/1panel/www/sites/${DOMAIN_HOST}/index" WEB_ROOT_ARG
fi

if [[ -z "${DB_MODE}" ]]; then
  printf '数据库：1) 自动创建库/账号（推荐）  2) 使用已有连接串\n'
  db_choice="1"
  ask "选择" "1" db_choice
  case "${db_choice}" in
    1) DB_MODE="auto" ;;
    2) DB_MODE="url" ;;
    *) die "无效选择：${db_choice}" ;;
  esac
fi

if [[ "${DB_MODE}" == "url" && -z "${DB_URL}" ]]; then
  if tty_available; then
    printf '已有连接串（postgres://用户:口令@127.0.0.1:5432/botc，输入不回显）：'
    read -rs DB_URL || DB_URL=""
    printf '\n'
  fi
  [[ -n "${DB_URL}" ]] || die "--db-mode url 需要 --db-url 或交互输入"
fi

if [[ "${DB_MODE}" == "auto" ]]; then
  if ((QUICK == 0)); then
    if [[ -z "${DB_NAME_SET:-}" ]]; then ask "库名" "botc" DB_NAME; fi
    if [[ -z "${DB_USER_SET:-}" ]]; then ask "数据库用户" "botc" DB_USER; fi
  fi
  require_identifier "库名" "${DB_NAME}"
  require_identifier "数据库用户" "${DB_USER}"
  if [[ -z "${DB_PASS}" ]]; then
    ask_secret "数据库用户口令" DB_PASS
    if [[ -z "${DB_PASS}" ]]; then
      DB_PASS="$(openssl rand -hex 16)"
      log "已随机生成数据库口令（32 位 hex，不显示）"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# 3. 自动建库（优先 1Panel 容器；否则超级用户连接）
# ---------------------------------------------------------------------------
ADMIN_CHANNEL=""
PG_CONTAINER_NAME=""
if [[ "${DB_MODE}" == "auto" ]]; then
  log "=== 3/7 创建数据库与账号 ==="
  require_safe_password "${DB_PASS}"
  PG_CONTAINER_NAME="$(detect_pg_container || true)"
  if [[ -n "${PG_CONTAINER_NAME}" ]]; then
    ADMIN_CHANNEL="container"
    log "使用 1Panel PostgreSQL 容器：${PG_CONTAINER_NAME}（docker exec + 容器内 psql）"
    if [[ -z "${SUPER_PORT}" ]]; then
      SUPER_PORT="$(docker port "${PG_CONTAINER_NAME}" 5432/tcp 2>/dev/null | head -n 1 | awk -F: '{print $NF}')"
    fi
    SUPER_PORT="${SUPER_PORT:-5432}"
  else
    ADMIN_CHANNEL="tcp"
    command -v psql >/dev/null 2>&1 || die "没有 docker 容器也没有宿主机 psql，无法建库。
  方案一：在 1Panel 安装/使用 PostgreSQL 应用容器（脚本会自动 docker exec）；
  方案二：apt install postgresql-client-<主版本>（PGDG 源）后重跑。"
    if ((QUICK == 1)); then
      ask "PostgreSQL 主机（超级用户连接）" "${SUPER_HOST}" SUPER_HOST
      ask "端口" "${SUPER_PORT:-5432}" SUPER_PORT
      ask "超级用户" "${SUPER_USER}" SUPER_USER
    fi
    [[ -n "${SUPER_PORT}" ]] || SUPER_PORT="5432"
    if [[ -z "${SUPER_PASS}" ]] && tty_available; then
      ask_secret "超级用户 ${SUPER_USER} 的口令（本机 trust 认证可留空）" SUPER_PASS
    fi
    log "使用超级用户 ${SUPER_USER}@${SUPER_HOST}:${SUPER_PORT} 建库（psql，口令走 PGPASSWORD）"
  fi

  DB_ESC="${DB_PASS//\'/\'\'}"
  SQL_FILE="$(mktemp)"
  chmod 600 "${SQL_FILE}"
  cat >"${SQL_FILE}" <<SQL
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', '${DB_USER}', '${DB_ESC}')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${DB_USER}')\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L CREATEDB', '${DB_USER}', '${DB_ESC}')\gexec
SELECT format('CREATE DATABASE %I OWNER %I ENCODING ''UTF8'' TEMPLATE template0', '${DB_NAME}', '${DB_USER}')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${DB_NAME}')\gexec
SQL
  run_admin_sql <"${SQL_FILE}" >/dev/null || {
    rm -f "${SQL_FILE}"
    die "建库失败（检查容器名/超级用户权限/网络）"
  }
  rm -f "${SQL_FILE}"

  DB_URL="postgres://${DB_USER}:${DB_PASS}@127.0.0.1:${SUPER_PORT}/${DB_NAME}"
  log "已创建/更新角色 ${DB_USER} 与库 ${DB_NAME}（临时授予 CREATEDB 供验证，完成后收回）"
fi

# 连通性与版本（失败即停；无 psql 且未装依赖时跳过预检，由 install.sh 的迁移闸门兜底）
if SERVER_VERSION="$(db_probe "${DB_URL}")"; then
  log "数据库连通：PostgreSQL ${SERVER_VERSION}"
else
  warn "无法预检数据库连接（无 psql/依赖未装），继续；install.sh 的迁移闸门会做最终校验"
fi

# ---------------------------------------------------------------------------
# 4. 生成 .env（600）
# ---------------------------------------------------------------------------
log "=== 4/7 写入 ${ENV_FILE} ==="
mkdir -p "$(dirname "${ENV_FILE}")"
if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${NATIVE_DIR}/.env.production.example" "${ENV_FILE}"
  log "已从模板创建 ${ENV_FILE}"
fi
env_set DATABASE_URL "${DB_URL}"
env_set PUBLIC_ORIGIN "${DOMAIN}"
env_set WEB_ROOT "${WEB_ROOT_ARG}"
if [[ -z "$(env_get SESSION_SECRET)" || "$(env_get SESSION_SECRET)" == *CHANGE_ME* ]]; then
  env_set SESSION_SECRET "$(openssl rand -hex 32)"
fi
if [[ "${DB_MODE}" == "auto" && -n "${PG_CONTAINER_NAME}" ]]; then
  env_set PG_CONTAINER "${PG_CONTAINER_NAME}"
fi
chmod 600 "${ENV_FILE}"
if ((REHEARSAL == 0)); then chown root:root "${ENV_FILE}"; fi
validate_env || die ".env 校验未通过：${ENV_FILE}"
log ".env 已就绪（600，口令未回显、未写日志）"

# ---------------------------------------------------------------------------
# 5. 内存检查（构建需要 ≥1.5GB 可用）
# ---------------------------------------------------------------------------
MEM_AVAIL_MB="$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)"
SWAP_MB="$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo)"
if ((MEM_AVAIL_MB < 1536 && SWAP_MB < 1024)); then
  warn "可用内存 ${MEM_AVAIL_MB}MB、swap ${SWAP_MB}MB：pnpm build 可能 OOM"
  if ((REHEARSAL == 1)); then
    warn "预演模式不创建 swap（需要 root）"
  elif confirm "是否创建 2GB swap（/swapfile）？" "Y"; then
    if [[ ! -f /swapfile ]]; then
      fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
      chmod 600 /swapfile
      mkswap /swapfile >/dev/null
    fi
    swapon /swapfile 2>/dev/null || warn "/swapfile 已启用或启用失败"
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
    echo 'vm.swappiness=10' >/etc/sysctl.d/99-botc-swap.conf
    sysctl --system >/dev/null 2>&1 || warn "sysctl 应用失败（可忽略）"
    log "swap 已启用：$(swapon --show=size --noheadings | head -n 1)"
  else
    warn "未创建 swap，构建可能失败；可稍后手工加 swap 再重跑"
  fi
fi

# ---------------------------------------------------------------------------
# 6. 站点根目录 + 调用 install.sh
# ---------------------------------------------------------------------------
log "=== 5/7 准备站点根目录 ==="
if [[ ! -d "${WEB_ROOT_ARG}" ]]; then
  mkdir -p "${WEB_ROOT_ARG}"
  warn "已创建 ${WEB_ROOT_ARG}；如果 1Panel 站点还没建，请在面板创建后把站点目录指向它（见最后打印的步骤）"
fi

log "=== 6/7 调用 install.sh（构建 + 迁移 + systemd） ==="
[[ -n "${VERSION}" ]] || VERSION="$(git -C "${SRC}" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d-%H%M%S)"
INSTALL_ARGS=(--source "${SRC}" --domain "${DOMAIN}" --db-url "${DB_URL}" --web-root "${WEB_ROOT_ARG}" --version "${VERSION}" --yes)
((REHEARSAL == 1)) && INSTALL_ARGS+=(--rehearsal)
# shellcheck disable=SC2086
bash "${NATIVE_DIR}/install.sh" "${INSTALL_ARGS[@]}" || die "install.sh 失败：按上方报错修好后可重跑本脚本（已建库/已写 .env 均可复用）"

log "=== 7/7 静态资源与收尾 ==="
if [[ ! -f "${WEB_ROOT_ARG}/index.html" ]]; then
  bash "${NATIVE_DIR}/install.sh" --static-only || die "静态资源同步失败"
fi

# 建库时临时授予的 CREATEDB 用完收回（--verify 已通过并写放行记录）
if [[ "${DB_MODE}" == "auto" && -n "${ADMIN_CHANNEL}" ]]; then
  printf "SELECT format('ALTER ROLE %%I NOCREATEDB', '%s')\\gexec\n" "${DB_USER}" >/tmp/.botc-revoke.$$
  chmod 600 /tmp/.botc-revoke.$$
  if run_admin_sql </tmp/.botc-revoke.$$ >/dev/null 2>&1; then
    log "已收回 ${DB_USER} 的 CREATEDB（需 backup.sh --drill 或 PG 主版本变更后重跑 --verify 时，再执行：ALTER ROLE ${DB_USER} CREATEDB;）"
  else
    warn "收回 CREATEDB 失败，可手工执行：ALTER ROLE ${DB_USER} NOCREATEDB;"
  fi
  rm -f /tmp/.botc-revoke.$$
fi

# ---------------------------------------------------------------------------
# 收尾提示
# ---------------------------------------------------------------------------
VIS="$(gh repo view "${GITHUB_OWNER}/${GITHUB_REPO}" --json visibility -q .visibility 2>/dev/null || true)"
cat <<EOF

引导完成。当前状态：
  PUBLIC_ORIGIN : ${DOMAIN}
  站点根        : ${WEB_ROOT_ARG}
  数据库        : $(printf '%s' "${DB_URL}" | sed -E 's#//[^@]*@#//***@#')
  版本          : ${VERSION}
  应用监听      : 127.0.0.1:$(env_get PORT 8080)（只回环）

请在 1Panel 手动完成（脚本不假装自动）：
  1) 网站 → 创建「静态网站」，域名 ${DOMAIN_HOST}，站点目录 ${WEB_ROOT_ARG}
  2) 配置 → 配置文件：贴入 ${NATIVE_DIR}/1panel-site.conf（替换域名与 root）
  3) 网站 → HTTPS：申请 Let's Encrypt + 开启强制 HTTPS
  4) 浏览器打开 ${DOMAIN} 验证静态页与 WebSocket（/socket.io 需 Upgrade 头）

自检：
  curl -fsS http://127.0.0.1:$(env_get PORT 8080)/healthz
  sudo bash ${NATIVE_DIR}/healthcheck.sh --url ${DOMAIN}/healthz
EOF

if [[ "${VIS}" == "PUBLIC" ]]; then
  cat <<EOF
仓库已公开，可一键执行（源码从 GitHub 拉取）：
  curl -fsSL https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/infra/native/bootstrap.sh | sudo bash -s -- --from-github main
EOF
else
  cat <<EOF
仓库为${VIS:-未知}（不可匿名拉取），请用「上传源码包 → 运行 bootstrap」：
  scp botc-native-*.tar.gz root@<服务器>:/tmp/
  sudo mkdir -p /opt/botc-src && sudo tar xzf /tmp/botc-native-*.tar.gz -C /opt/botc-src
  cd /opt/botc-src && sudo bash infra/native/bootstrap.sh
EOF
fi

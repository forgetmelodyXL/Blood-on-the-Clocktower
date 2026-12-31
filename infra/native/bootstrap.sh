#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 一键引导（v1.23 native）：环境检查 → 选 1Panel 站点根 → 调 install.sh
# 不建库、不问数据库、不问域名；API 以 setup 模式启动，数据库与首管由网页 /setup 完成。
#
# 用法：
#   sudo bash infra/native/bootstrap.sh                    # 交互（问站点根 + API 端口）
#   sudo bash infra/native/bootstrap.sh --port 18080 --web-root DIR --yes
#   sudo bash bootstrap.sh --from-github main --web-root DIR --yes   # 从公开仓库拉源码
#
# 参数：
#   --from-github REF   下载 https://github.com/<repo>/archive/<REF>.tar.gz 到 /tmp 后安装
#   --web-root DIR      1Panel 静态站点根目录（缺省自动探测唯一站点或询问）
#   --port N            API 监听端口（1024–65535，只绑 127.0.0.1；非交互时缺省 8080）
#   --version V         版本号（透传 install.sh）
#   --yes               非交互（端口取 --port，未给则沿用 .env / 8080；仍会提示缺站点根时退出）
#   --rehearsal         预演（沙箱/CI，不装 systemd）
#   --node-mirror URL / --npm-registry URL   国内镜像
#
# 不做：不建库、不装/不建 PostgreSQL 容器、不改 80/443、不配置 1Panel 站点与证书。
# ---------------------------------------------------------------------------
set -Eeuo pipefail

# 单文件模式（`curl -o /tmp/bootstrap.sh` 后执行）：旁边没有 lib.sh，
# 先按 --from-github 拉源码包，解出仓库后再用仓库内的 bootstrap 继续。
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 下载源码包：优先 codeload（raw/archive 域名在部分网络会被拦），失败再退 github archive。
fetch_tarball() { # <目标文件> <ref>
  local dest="$1" ref="$2" slug="${BOTC_REPO_SLUG:-forgetmelodyXL/Blood-on-the-Clocktower}" url
  for url in \
    "https://codeload.github.com/${slug}/tar.gz/${ref}" \
    "https://github.com/${slug}/archive/${ref}.tar.gz"; do
    if curl -fsSL --retry 2 --connect-timeout 15 --max-time 300 -o "${dest}" "${url}"; then
      printf '%s' "${url}"
      return 0
    fi
  done
  return 1
}

if [[ ! -r "${SELF_DIR}/lib.sh" ]]; then
  fail() {
    printf '错误：%s\n' "$*" >&2
    exit 1
  }
  REF=""
  remaining=()
  while (($# > 0)); do
    case "$1" in
      --from-github) REF="${2:-}"; shift 2 || shift ;;
      *) remaining+=("$1"); shift ;;
    esac
  done
  if [[ -z "${REF}" ]]; then
    REF="main"
    printf '未指定 --from-github，单文件模式默认使用 main\n' >&2
  fi
  REPO_SLUG="${BOTC_REPO_SLUG:-forgetmelodyXL/Blood-on-the-Clocktower}"
  command -v curl >/dev/null 2>&1 || fail "缺少 curl，无法下载源码包"
  command -v tar >/dev/null 2>&1 || fail "缺少 tar，无法解包"
  TMP_SRC="$(mktemp -d /tmp/botc-bootstrap.XXXXXX)"
  URL="codeload.github.com/${REPO_SLUG}/tar.gz/${REF}"
  printf '下载源码包（%s）\n' "${URL}" >&2
  fetch_tarball "${TMP_SRC}/src.tar.gz" "${REF}" >/dev/null ||
    fail "下载失败：${REF}（网络不可达或 ref 不存在）"
  tar xzf "${TMP_SRC}/src.tar.gz" -C "${TMP_SRC}" || fail "解包失败"
  SRC_ROOT="$(find "${TMP_SRC}" -mindepth 1 -maxdepth 1 -type d | head -1)"
  [[ -x "${SRC_ROOT}/infra/native/bootstrap.sh" || -r "${SRC_ROOT}/infra/native/bootstrap.sh" ]] ||
    fail "源码包缺少 infra/native/bootstrap.sh"
  exec bash "${SRC_ROOT}/infra/native/bootstrap.sh" "${remaining[@]+"${remaining[@]}"}"
fi

# shellcheck source=./lib.sh
source "${SELF_DIR}/lib.sh"

REPO_SLUG="${BOTC_REPO_SLUG:-forgetmelodyXL/Blood-on-the-Clocktower}"
FROM_GITHUB=""
WEB_ROOT_OPT=""
PORT_OPT=""
VERSION_OPT=""
ASSUME_YES=0
PASSTHRU=()

while (($# > 0)); do
  case "$1" in
    --from-github) shift; FROM_GITHUB="${1:-}" ;;
    --web-root) shift; WEB_ROOT_OPT="${1:-}" ;;
    --port) shift; PORT_OPT="${1:-}" ;;
    --version) shift; VERSION_OPT="${1:-}" ;;
    --yes) ASSUME_YES=1; PASSTHRU+=(--yes) ;;
    --rehearsal) PASSTHRU+=(--rehearsal) ;;
    --node-mirror) shift; PASSTHRU+=(--node-mirror "${1:-}") ;;
    --npm-registry) shift; PASSTHRU+=(--npm-registry "${1:-}") ;;
    -h | --help) sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1（-h 查看用法）" ;;
  esac
  shift
done

TTY_DEV=""
[[ -r /dev/tty ]] && TTY_DEV="/dev/tty"
say() { if [[ -n "${TTY_DEV}" ]]; then printf '%s' "$*" >"${TTY_DEV}"; else printf '%s' "$*"; fi; }
ask() { # ask <提示> <默认值> <变量>
  local label="$1" def="$2" var="$3" ans=""
  if [[ -n "${def}" ]]; then say "${label} [${def}]："; else say "${label}："; fi
  if [[ -n "${TTY_DEV}" ]]; then read -r ans <"${TTY_DEV}" || ans=""; else say '(非交互)'; fi
  [[ -n "${ans}" ]] || ans="${def}"
  printf -v "${var}" '%s' "${ans}"
}

REHEARSAL=0
for a in "${PASSTHRU[@]+"${PASSTHRU[@]}"}"; do [[ "${a}" == "--rehearsal" ]] && REHEARSAL=1; done

if ((REHEARSAL == 0)); then require_root; else warn "预演模式（--rehearsal）"; fi

log "系统：$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-unknown}")"
command -v node >/dev/null 2>&1 && log "Node $(node -v)" || warn "未安装 Node 22 LTS（install.sh 会安装）"
command -v pnpm >/dev/null 2>&1 && log "pnpm $(pnpm -v)" || warn "未安装 pnpm（install.sh 会安装）"

# ---- 源码根 ----
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "${SELF_DIR}/../../package.json" ]]; then
  SRC="$(cd "${SELF_DIR}/../.." && pwd)"
else
  SRC=""
fi

cleanup_src() { [[ -n "${DL_DIR:-}" ]] && rm -rf "${DL_DIR}"; return 0; }
trap cleanup_src EXIT

if [[ -n "${FROM_GITHUB}" ]]; then
  require_cmd curl
  DL_DIR="$(mktemp -d)"
  URL="$(fetch_tarball "${DL_DIR}/src.tar.gz" "${FROM_GITHUB}")" ||
    die "下载失败：${FROM_GITHUB}（仓库需为 public，或改用上传包）"
  log "源码包：${URL}"
  mkdir -p "${DL_DIR}/src"
  tar xzf "${DL_DIR}/src.tar.gz" -C "${DL_DIR}/src" --strip-components=1
  SRC="${DL_DIR}/src"
fi

if [[ -z "${SRC}" ]]; then
  die "当前脚本不在仓库内（缺 infra/native/install.sh）。
  上传包：sudo mkdir -p /opt/botc-src && sudo tar xzf botc-native-*.tar.gz -C /opt/botc-src && cd /opt/botc-src
  或公开仓库：sudo bash infra/native/bootstrap.sh --from-github main"
fi
[[ -f "${SRC}/infra/native/install.sh" ]] || die "源码根缺少 infra/native/install.sh：${SRC}"
log "源码根：${SRC}"

# ---- 站点根：显式参数 > 已配置 > 自动探测唯一站点 > 询问 ----
resolve_web_root() {
  local root
  if [[ -n "${WEB_ROOT_OPT}" ]]; then printf '%s' "${WEB_ROOT_OPT}"; return 0; fi
  if [[ -f "${ENV_FILE}" ]]; then
    root="$(env_get WEB_ROOT "")"
    [[ -n "${root}" ]] && { printf '%s' "${root}"; return 0; }
  fi
  local sites=()
  shopt -s nullglob
  for d in /opt/1panel/www/sites/*/index /www/wwwroot/*/index; do sites+=("${d}"); done
  shopt -u nullglob
  if ((${#sites[@]} == 1)); then printf '%s' "${sites[0]}"; return 0; fi
  ask "1Panel 静态站点根目录" "/opt/1panel/www/sites/<域名>/index" root
  printf '%s' "${root}"
}

WEB_ROOT_RESOLVED="$(resolve_web_root)"
[[ -n "${WEB_ROOT_RESOLVED}" ]] || die "--web-root 不能为空"
if [[ "${WEB_ROOT_RESOLVED}" == *"<域名>"* ]]; then
  die "站点根还是占位路径：${WEB_ROOT_RESOLVED}
  请先在 1Panel 建静态站点，或显式传 --web-root /opt/1panel/www/sites/<你的域名>/index"
fi
if [[ ! -d "${WEB_ROOT_RESOLVED}" ]]; then
  if ((ASSUME_YES == 0)); then
    say "站点根不存在，是否创建？[Y/n]："
    ans=""
    [[ -n "${TTY_DEV}" ]] && read -r ans <"${TTY_DEV}" || ans=""
    [[ -z "${ans}" || "${ans}" == "y" || "${ans}" == "Y" ]] || die "已取消"
  fi
  mkdir -p "${WEB_ROOT_RESOLVED}"
  warn "已创建 ${WEB_ROOT_RESOLVED}；若 1Panel 还没建站点，请在面板把站点目录指向它"
fi

# ---- API 端口：--port > 已装 .env > 交互询问（默认 8080）----
resolve_port() {
  local def ans holders
  if [[ -n "${PORT_OPT}" ]]; then
    valid_port "${PORT_OPT}" || die "--port 需为 1024–65535 的整数：${PORT_OPT}"
    if port_conflict "${PORT_OPT}"; then
      die "端口 ${PORT_OPT} 已被占用：$(port_holders "${PORT_OPT}")
  换一个端口，或先停掉占用进程（ss -ltnp | grep :${PORT_OPT}）"
    fi
    printf '%s' "${PORT_OPT}"
    return 0
  fi
  def="$(api_port)"
  while true; do
    ans=""
    ask "API 监听端口（1024–65535，只绑 127.0.0.1）" "${def}" ans
    if ! valid_port "${ans}"; then
      say "端口需为 1024–65535 的整数，请重输"$'\n'
      [[ -n "${TTY_DEV}" ]] || die "端口非法：${ans}（非交互模式请用 --port）"
      continue
    fi
    if port_conflict "${ans}"; then
      holders="$(port_holders "${ans}")"
      say "端口 ${ans} 已被占用：${holders}，请重输"$'\n'
      [[ -n "${TTY_DEV}" ]] || die "端口 ${ans} 已被占用：${holders}（非交互模式请用 --port 指定空闲端口）"
      continue
    fi
    printf '%s' "${ans}"
    return 0
  done
}

API_PORT_RESOLVED="$(resolve_port)"
log "API 端口：127.0.0.1:${API_PORT_RESOLVED}（写入 .env 的 PORT，systemd 沿用）"

INSTALL_ARGS=(--source "${SRC}" --web-root "${WEB_ROOT_RESOLVED}" --port "${API_PORT_RESOLVED}")
[[ -n "${VERSION_OPT}" ]] && INSTALL_ARGS+=(--version "${VERSION_OPT}")
INSTALL_ARGS+=("${PASSTHRU[@]+"${PASSTHRU[@]}"}")
((ASSUME_YES == 1)) || INSTALL_ARGS+=(--yes)

log "调用 install.sh（不建库、不问域名；无 instance.json 时生成 setup token）"
bash "${SRC}/infra/native/install.sh" "${INSTALL_ARGS[@]}" ||
  die "install.sh 失败：按上方报错修好后可重跑（已生成的 .env 与 setup token 可复用）"

cat <<EOF

引导完成。剩余人工步骤（脚本不假装自动）：
  1) 1Panel → 网站：确认静态站点根目录 = ${WEB_ROOT_RESOLVED}
  2) 1Panel → 网站 → 配置文件：粘贴 ${APP_DIR}/1panel-site.conf
     （/api、/socket.io 反代 127.0.0.1:${API_PORT_RESOLVED} + WebSocket；已按所选端口生成）
  3) 申请 HTTPS 并强制跳转
  4) 打开 https://<域名>/setup，用上面打印的一次性 token 初始化数据库与首个管理员
  5) 完成后确认：curl -fsS http://127.0.0.1:${API_PORT_RESOLVED}/healthz
EOF
exit 0

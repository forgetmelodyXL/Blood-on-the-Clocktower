#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 一键引导（v1.24 native）：环境检查 → 选端口 → 调 install.sh
# 当前形态：IP+端口测试模式。API 直接监听 HOST:PORT 并提供页面与接口，
# 不依赖任何面板、域名或证书。
# 不建库、不问数据库、不问域名；API 以 setup 模式启动，数据库与首管由网页 /setup 完成。
#
# 用法：
#   sudo bash infra/native/bootstrap.sh                     # 交互（只问端口）
#   sudo bash infra/native/bootstrap.sh --port 18080 --yes
#   sudo bash bootstrap.sh --from-github main --yes         # 从公开仓库拉源码
#
# 参数：
#   --from-github REF   下载 https://github.com/<repo>/archive/<REF>.tar.gz 后安装
#   --port N            API 端口（1024–65535；非交互缺省沿用 .env，首次 8080）
#   --host ADDR         监听地址（默认 0.0.0.0 即测试模式；127.0.0.1 仅本机可访问）
#   --test-mode         显式选择 IP+端口测试模式（默认行为，等价于 --host 0.0.0.0）
#   --version V         版本号（透传 install.sh）
#   --yes               非交互（端口取 --port，未给则沿用 .env / 8080）
#   --rehearsal         预演（沙箱/CI，不装 systemd）
#   --node-mirror URL / --npm-registry URL   国内镜像
#
# 测试模式安全提示：无 HTTPS、明文传输；云安全组/防火墙只放行你自己的 IP；
#   一次性 setup token 仍然生效；测完可重跑安装或改 .env 切回仅回环。
# 不做：不建库、不装 PostgreSQL、不改 80/443、不配置域名与证书。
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
  [[ -r "${SRC_ROOT}/infra/native/bootstrap.sh" ]] ||
    fail "源码包缺少 infra/native/bootstrap.sh"
  exec bash "${SRC_ROOT}/infra/native/bootstrap.sh" "${remaining[@]+"${remaining[@]}"}"
fi

# shellcheck source=./lib.sh
source "${SELF_DIR}/lib.sh"

REPO_SLUG="${BOTC_REPO_SLUG:-forgetmelodyXL/Blood-on-the-Clocktower}"
FROM_GITHUB=""
PORT_OPT=""
HOST_OPT=""
VERSION_OPT=""
ASSUME_YES=0
PASSTHRU=()

while (($# > 0)); do
  case "$1" in
    --from-github) shift; FROM_GITHUB="${1:-}" ;;
    --port) shift; PORT_OPT="${1:-}" ;;
    --host) shift; HOST_OPT="${1:-}" ;;
    --test-mode) PASSTHRU+=(--test-mode) ;;
    --version) shift; VERSION_OPT="${1:-}" ;;
    --yes) ASSUME_YES=1; PASSTHRU+=(--yes) ;;
    --rehearsal) PASSTHRU+=(--rehearsal) ;;
    --node-mirror) shift; PASSTHRU+=(--node-mirror "${1:-}") ;;
    --npm-registry) shift; PASSTHRU+=(--npm-registry "${1:-}") ;;
    -h | --help) sed -n '3,25p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1（-h 查看用法）" ;;
  esac
  shift
done

TTY_DEV=""
# /dev/tty 可能存在但不可用（CI、容器、无控制终端），必须真正打开一次再决定
if [[ -r /dev/tty ]] && (: >/dev/tty) 2>/dev/null; then TTY_DEV="/dev/tty"; fi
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

# ---- API 端口：--port > 已装 .env > 交互询问（默认 8080）----
resolve_port() {
  local def ans holders
  if [[ -n "${PORT_OPT}" ]]; then
    valid_port "${PORT_OPT}" || die "--port 需为 1024–65535 的整数：${PORT_OPT}"
    if port_conflict "${PORT_OPT}"; then
      die "端口 ${PORT_OPT} 已被占用：$(port_holders "${PORT_OPT}")
  换一个端口，或先停掉占用进程：ss -ltnp | grep :${PORT_OPT}"
    fi
    printf '%s' "${PORT_OPT}"
    return 0
  fi
  def="$(api_port)"
  while true; do
    ans=""
    ask "服务端口（1024–65535，浏览器访问 http://<服务器IP>:端口）" "${def}" ans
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

# ---- 监听地址：--host > 已装 .env 的 HOST > 0.0.0.0（测试模式）----
if [[ -n "${HOST_OPT}" ]]; then
  API_HOST_RESOLVED="${HOST_OPT}"
elif [[ -f "${ENV_FILE}" ]] && [[ -n "$(env_get HOST "")" ]]; then
  API_HOST_RESOLVED="$(env_get HOST "")"
else
  API_HOST_RESOLVED="0.0.0.0"
fi
valid_host "${API_HOST_RESOLVED}" || die "--host 不合法：${API_HOST_RESOLVED}（用 0.0.0.0 或具体 IP）"

log "监听地址：${API_HOST_RESOLVED}:${API_PORT_RESOLVED}"

INSTALL_ARGS=(--source "${SRC}" --port "${API_PORT_RESOLVED}" --host "${API_HOST_RESOLVED}")
[[ -n "${VERSION_OPT}" ]] && INSTALL_ARGS+=(--version "${VERSION_OPT}")
INSTALL_ARGS+=("${PASSTHRU[@]+"${PASSTHRU[@]}"}")
((ASSUME_YES == 1)) || INSTALL_ARGS+=(--yes)

log "调用 install.sh（不建库、不问域名；无 instance.json 时生成 setup token）"
bash "${SRC}/infra/native/install.sh" "${INSTALL_ARGS[@]}" ||
  die "install.sh 失败：按上方报错修好后可重跑（已生成的 .env 与 setup token 可复用）"

cat <<EOF

引导完成。
  访问地址：http://<服务器公网IP>:${API_PORT_RESOLVED}/
  初始化  ：http://<服务器公网IP>:${API_PORT_RESOLVED}/setup（用上面打印的一次性 token）

测试模式安全提示（脚本不假装自动）：
  1) 当前没有 HTTPS，流量明文传输：只适合自测，不要放真实账号口令
  2) 云安全组/本机防火墙只放行你自己的 IP 访问 ${API_PORT_RESOLVED}，不要对 0.0.0.0/0 开放
  3) 一次性 setup token 仍然生效；完成后入口自动关闭
  4) 测完可改 ${ENV_FILE} 的 HOST=127.0.0.1 并 systemctl restart ${SERVICE} 收回到仅回环
  5) 域名与 HTTPS 接入以后另做（组件与配置届时另定），当前安装不依赖它
EOF
exit 0

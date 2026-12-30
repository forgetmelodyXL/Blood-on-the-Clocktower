#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 首次部署时生成 .env：复制模板 + 填随机密钥 + chmod 600
# 用法：infra/scripts/init-env.sh [--force]
# 之后仍需人工填写 PUBLIC_ORIGIN / APP_ORIGIN / ICP_NUMBER / API_TAG
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

FORCE=0
while (($# > 0)); do
  case "$1" in
    --force) FORCE=1 ;;
    -h | --help)
      sed -n '2,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

if [[ -f "${ENV_FILE}" && "${FORCE}" -ne 1 ]]; then
  die "${ENV_FILE} 已存在；如确认要覆盖请加 --force（会丢失现有密钥）"
fi

gen_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    tr -dc 'a-f0-9' < /dev/urandom | head -c 64
  fi
}

# 离线包在仓库根提供 .env.production.example（含镜像 tag）；源码构建回退到 infra/.env.example
TEMPLATE="${REPO_ROOT}/.env.production.example"
[[ -f "${TEMPLATE}" ]] || TEMPLATE="${INFRA_DIR}/.env.example"

tmp="$(mktemp)"
sed \
  -e "s|^PG_PASSWORD=.*|PG_PASSWORD=$(gen_secret)|" \
  -e "s|^SESSION_SECRET=.*|SESSION_SECRET=$(gen_secret)|" \
  "${TEMPLATE}" > "${tmp}"

chmod 600 "${tmp}"
mv "${tmp}" "${ENV_FILE}"

log "已生成 ${ENV_FILE}（权限 600，含随机 PG_PASSWORD / SESSION_SECRET）"
cat <<'EOF'
必须人工填写的 4 项（其余已有默认值）：
  1. PUBLIC_ORIGIN / APP_ORIGIN  对外地址，如 https://botc.example.com（带协议、不带结尾斜杠）
  2. PG_PASSWORD                 已随机生成；如需替换：openssl rand -hex 32
  3. SESSION_SECRET              已随机生成；泄露时立即更换
  4. ICP_NUMBER                  备案号，如 京ICP备12345678号（API 运行时下发到页脚）

可选：ICP_POLICE_NUMBER          公安联网备案号，未备案可留空

另需填写：
  - API_TAG                      发布 tag（离线包已预填，禁止 latest）

然后：
  - 确认 1Panel 已建站、证书已签发，反代指向 127.0.0.1:8080
  - infra/scripts/preflight.sh 复查
  - 离线包：infra/scripts/install-offline.sh
  - 源码构建：infra/scripts/deploy.sh <tag> 首次构建并启动
EOF

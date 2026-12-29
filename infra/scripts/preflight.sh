#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 上线前/变更前的宿主环境体检（只读，不改任何配置）
# 用法：sudo infra/scripts/preflight.sh
# 退出码：0 全部通过；1 存在 FAIL 项
# 拓扑前提：容器只监听 127.0.0.1:8080；公网 80/443 由 1Panel 反代持有（不由本编排占用）
# ---------------------------------------------------------------------------
set -uo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

FAIL=0
WARN=0
ok()   { printf '  [ OK ] %s\n' "$*"; }
bad()  { printf '  [FAIL] %s\n' "$*"; FAIL=$((FAIL + 1)); }
soft() { printf '  [WARN] %s\n' "$*"; WARN=$((WARN + 1)); }

printf '\n== 系统 ==\n'
if [[ -r /etc/os-release ]]; then
  ok "$(. /etc/os-release && echo "${PRETTY_NAME}")（$(uname -r)）"
else
  soft "无法识别发行版"
fi
cpu="$(nproc)"
mem_mb="$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)"
[[ "${cpu}" -ge 2 ]] && ok "CPU ${cpu} 核" || soft "CPU ${cpu} 核（低于 2 核，不达 R1 基线）"
[[ "${mem_mb}" -ge 3600 ]] && ok "内存 ${mem_mb}MB" || soft "内存 ${mem_mb}MB（低于 4GB，本地构建需加 swap）"

swap_mb="$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo)"
if [[ "${swap_mb}" -ge 1024 ]]; then
  ok "swap ${swap_mb}MB"
else
  soft "swap ${swap_mb}MB（本地 docker build 需要，建议 2GB）"
fi

printf '\n== 磁盘 ==\n'
avail_gb="$(df -Pk /srv 2>/dev/null | awk 'NR==2 {printf "%d", $4/1024/1024}')"
[[ -n "${avail_gb}" ]] || avail_gb="$(df -Pk / | awk 'NR==2 {printf "%d", $4/1024/1024}')"
[[ "${avail_gb:-0}" -ge 20 ]] && ok "/srv 可用 ${avail_gb}GB" || bad "可用磁盘 ${avail_gb:-0}GB（本地构建 + 镜像 + 备份，建议 20GB 起）"

printf '\n== Docker ==\n'
if command -v docker >/dev/null 2>&1; then
  ok "docker $(docker --version | awk '{print $3}' | tr -d ,)"
  if docker info >/dev/null 2>&1; then
    ok "docker daemon 可访问"
  else
    bad "无法访问 docker daemon（当前用户是否在 docker 组？）"
  fi
  if docker_compose_version_ok; then
    ok "compose $(docker compose version --short)"
  else
    bad "compose 版本低于 v2.24：$(docker compose version --short 2>/dev/null || echo 未安装)"
  fi
else
  bad "未安装 docker"
fi

printf '\n== 入口端口（容器只绑 127.0.0.1:8080）==\n'
web_port="$(env_get WEB_PORT 8080)"
web_bind="$(env_get WEB_BIND 127.0.0.1)"
if ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${web_port}$"; then
  owner="$(docker ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep ":${web_port}->" || true)"
  if [[ -n "${owner}" ]]; then
    ok "${web_bind}:${web_port} 由本项目容器占用（重复体检时的正常状态）"
  else
    bad "${web_port} 已被其他进程占用（1Panel 反代目标端口冲突）：$(ss -ltnp 2>/dev/null | grep -E "[:.]${web_port} " | head -1)"
  fi
else
  ok "${web_bind}:${web_port} 空闲"
fi
[[ "${web_bind}" == "127.0.0.1" ]] && ok "入口仅绑 loopback（符合「容器不监听公网」约束）" \
  || bad "WEB_BIND=${web_bind}：请改回 127.0.0.1，公网由 1Panel 反代进入"

for p in 80 443; do
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${p}$"; then
    ok "${p} 已被占用（预期：由 1Panel/OpenResty 持有）"
  else
    soft "${p} 空闲：若尚未在 1Panel 建站，请先去面板建站并申请证书"
  fi
done

printf '\n== 配置 ==\n'
if [[ -f "${ENV_FILE}" ]]; then
  perm="$(stat -c %a "${ENV_FILE}")"
  [[ "${perm}" == "600" ]] && ok ".env 权限 600" || bad ".env 权限 ${perm}（应为 600，含数据库口令）"
  for key in PUBLIC_ORIGIN APP_ORIGIN PG_PASSWORD SESSION_SECRET API_TAG; do
    value="$(env_get "${key}")"
    if [[ -z "${value}" || "${value}" == CHANGE_ME* ]]; then
      bad ".env 缺少或仍为占位值：${key}"
    else
      ok "${key} 已设置"
    fi
  done
  icp="$(env_get ICP_NUMBER)"
  if [[ -z "${icp}" || "${icp}" == *XXXX* ]]; then
    bad "ICP_NUMBER 未填（备案后必须页脚展示，形如 京ICP备12345678号）"
  elif [[ "${icp}" == *ICP备* || "${icp}" == *ICP证* ]]; then
    ok "ICP_NUMBER 格式合理：${icp}"
  else
    soft "ICP_NUMBER 不含 \"ICP备/ICP证\"，请与备案系统逐字核对：${icp}"
  fi
  [[ "$(env_get API_TAG)" == "latest" ]] && bad "API_TAG=latest（生产禁止）" || true
  pg_pw="$(env_get PG_PASSWORD)"
  if [[ "${pg_pw}" =~ ^[A-Za-z0-9_-]+$ ]]; then
    ok "PG_PASSWORD 字符集安全（可直接拼进 DATABASE_URL）"
  else
    bad "PG_PASSWORD 含 @ : / ? # %% 等字符，会破坏 DATABASE_URL，请用 openssl rand -hex 32"
  fi
  origin="$(env_get PUBLIC_ORIGIN)"
  [[ "${origin}" == https://* ]] || soft "PUBLIC_ORIGIN 不是 https:// 开头：${origin}（证书由 1Panel 提供，应为 https）"
  [[ "${origin}" == */ ]] && soft "PUBLIC_ORIGIN 不要以 / 结尾"
else
  bad "缺少 ${ENV_FILE}（先 infra/scripts/init-env.sh）"
fi

printf '\n== 1Panel 与域名 ==\n'
if command -v 1pctl >/dev/null 2>&1; then
  ok "检测到 1Panel（$(1pctl version 2>/dev/null | head -1 || echo 未取到版本)）"
else
  soft "未检测到 1pctl：确认反代确实由 1Panel/OpenResty 提供"
fi
domain="$(env_get PUBLIC_ORIGIN | sed -E 's#^https?://##; s#/.*$##')"
if [[ -n "${domain}" ]]; then
  resolved="$(getent hosts "${domain}" | awk '{print $1}' | head -n 1)"
  [[ -n "${resolved}" ]] && ok "${domain} → ${resolved}" || bad "${domain} 无法解析（1Panel 申请证书会失败）"
else
  soft "PUBLIC_ORIGIN 为空，跳过 DNS 检查"
fi

if command -v timedatectl >/dev/null 2>&1; then
  synced="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo unknown)"
  [[ "${synced}" == "yes" ]] && ok "时钟已同步" || soft "时钟同步状态：${synced}（证书与 JWT 依赖准确时间）"
fi

printf '\n结果：FAIL=%d WARN=%d\n' "${FAIL}" "${WARN}"
[[ "${FAIL}" -eq 0 ]] || exit 1

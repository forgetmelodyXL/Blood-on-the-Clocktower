#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 巡检：公网 /healthz + 容器健康 + 磁盘/内存水位（供 cron 或 uptime 监控调用）
# 用法：infra/scripts/healthcheck.sh [--url https://域名/healthz]
# 退出码：0 正常；1 异常（cron 会发邮件 / 外部监控据此告警）
# ---------------------------------------------------------------------------
set -uo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

URL=""
while (($# > 0)); do
  case "$1" in
    --url)
      shift
      URL="${1:-}"
      ;;
    -h | --help)
      sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

FAIL=0
if [[ -z "${URL}" ]]; then
  require_env_file
  web_bind="$(env_get WEB_BIND 127.0.0.1)"
  web_port="$(env_get WEB_PORT 8080)"
  URL="http://${web_bind}:${web_port}/healthz"
fi

# 1) 入口健康检查（web 容器 nginx → api → db 全链路）
if curl -fsS --max-time 5 -o /dev/null "${URL}"; then
  msg="healthz OK"
else
  msg="healthz FAIL(${URL})"
  FAIL=1
fi

# 2) 容器健康状态（compose 的 healthcheck 结果）
if command -v docker >/dev/null 2>&1; then
  statuses="$(docker ps --filter "label=com.docker.compose.project=botc" \
    --format '{{.Names}} {{.Status}}' 2>/dev/null || true)"
  unhealthy="$(printf '%s\n' "${statuses}" | grep -E '\(unhealthy\)|Restarting|Exited' || true)"
  [[ -z "${unhealthy}" ]] || { msg="${msg} | 容器异常: $(printf '%s' "${unhealthy}" | tr '\n' ' ')"; FAIL=1; }
else
  msg="${msg} | docker 不可用"
  FAIL=1
fi

# 3) 磁盘与内存水位
disk_pct="$(df -Pk / | awk 'NR==2 {print int($5)}')"
mem_avail_mb="$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)"
((disk_pct >= 90)) && { msg="${msg} | 磁盘 ${disk_pct}%"; FAIL=1; }
((disk_pct >= 80 && disk_pct < 90)) && msg="${msg} | 磁盘告警 ${disk_pct}%"
((mem_avail_mb < 250)) && { msg="${msg} | 可用内存 ${mem_avail_mb}MB"; FAIL=1; }

printf '%s | %s | disk=%s%% mem_avail=%sMB\n' \
  "$(date '+%F %T')" "${msg}" "${disk_pct}" "${mem_avail_mb}"
exit "${FAIL}"

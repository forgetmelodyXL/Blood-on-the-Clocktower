#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 巡检：systemd 存活 + /healthz（含 DB）+ 端口暴露 + 静态资源 + 磁盘/内存 + 备份时效
#
# 用法：
#   sudo bash infra/native/healthcheck.sh                      # 本机检查
#   sudo bash infra/native/healthcheck.sh --url http://<服务器IP>:<端口>/healthz   # 额外验证公网可达
#   sudo bash infra/native/healthcheck.sh --quiet              # 只输出异常（cron 用）
# 退出码：0 正常；1 异常（cron 会发邮件 / 外部监控据此告警）
# 建议 crontab（每 5 分钟）：
#   */5 * * * * /usr/bin/bash /opt/botc/infra/native/healthcheck.sh --quiet >> /var/log/botc-health.log 2>&1
# ---------------------------------------------------------------------------
set -uo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

PUBLIC_URL=""
QUIET=0
while (($# > 0)); do
  case "$1" in
    --url) shift; PUBLIC_URL="${1:-}" ;;
    --quiet) QUIET=1 ;;
    -h | --help) sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

FAIL=0
MSGS=()
note_fail() {
  MSGS+=("$1")
  FAIL=1
}
note_warn() { MSGS+=("WARN:$1"); }
note_ok() { MSGS+=("$1"); }

# 1) systemd 单元
if unit_installed; then
  if service_active; then
    note_ok "service=active"
  else
    note_fail "service=inactive(${SERVICE})"
  fi
else
  note_warn "service=未安装(${SYSTEMD_DIR}/${SERVICE}.service)"
fi

# 2) 本机 /healthz（API 自己查 DB）
LOCAL_URL="$(local_health_url)"
if curl -fsS --max-time 5 -o /dev/null "${LOCAL_URL}"; then
  note_ok "healthz=200"
else
  note_fail "healthz=FAIL(${LOCAL_URL})"
fi

# 3) 端口监听：HOST=127.0.0.1 时必须只绑回环；测试模式（0.0.0.0）只提示无 HTTPS
PORT_NUM="$(api_port)"
APP_HOST="$(env_get HOST 127.0.0.1)"
if command -v ss >/dev/null 2>&1; then
  binds="$(ss -ltnH "sport = :${PORT_NUM}" 2>/dev/null | awk '{print $4}' | tr '\n' ' ')"
  if [[ -z "${binds}" ]]; then
    note_warn "port${PORT_NUM}=未监听"
  elif [[ "${APP_HOST}" == "127.0.0.1" ]]; then
    if printf '%s' "${binds}" | grep -qE '(^| )(0\.0\.0\.0|\*|\[::\]):'; then
      note_fail "port${PORT_NUM}=对外暴露(${binds})"
    else
      note_ok "port${PORT_NUM}=loopback"
    fi
  else
    note_ok "port${PORT_NUM}=监听(${binds})测试模式"
    note_warn "测试模式无 HTTPS（HOST=${APP_HOST}）：确认安全组只放行你自己的 IP"
  fi
fi

# 4) 静态资源（WEB_ROOT，测试模式下由 API 同端口托管）
ROOT="$(web_root 2>/dev/null || true)"
if [[ -n "${ROOT}" ]]; then
  if [[ -f "${ROOT}/index.html" ]]; then
    age_min=$((($(date +%s) - $(stat -c %Y "${ROOT}/index.html")) / 60))
    note_ok "web=ok(index.html ${age_min}分钟前)"
  else
    note_fail "web=缺少 ${ROOT}/index.html"
  fi
fi

# 5) 公网入口（可选：--url）
if [[ -n "${PUBLIC_URL}" ]]; then
  if curl -fsS --max-time 8 -o /dev/null "${PUBLIC_URL}"; then
    note_ok "public=200"
  else
    note_fail "public=FAIL(${PUBLIC_URL})"
  fi
fi

# 6) 磁盘 / 内存
disk_pct="$(df -Pk / | awk 'NR==2 {print int($5)}')"
mem_avail_mb="$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)"
if ((disk_pct >= 90)); then
  note_fail "disk=${disk_pct}%"
elif ((disk_pct >= 80)); then
  note_warn "disk=${disk_pct}%"
else
  note_ok "disk=${disk_pct}%"
fi
if ((mem_avail_mb < 200)); then
  note_fail "mem_avail=${mem_avail_mb}MB"
elif ((mem_avail_mb < 350)); then
  note_warn "mem_avail=${mem_avail_mb}MB"
else
  note_ok "mem_avail=${mem_avail_mb}MB"
fi

# 7) 备份时效
BACKUP_DIR="$(env_get BACKUP_DIR "${DEFAULT_BACKUP_DIR}" 2>/dev/null || echo "${DEFAULT_BACKUP_DIR}")"
if [[ -d "${BACKUP_DIR}" ]]; then
  newest="$(find "${BACKUP_DIR}" -maxdepth 1 -name 'botc-*.dump' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2-)"
  if [[ -z "${newest}" ]]; then
    note_warn "backup=无备份"
  else
    backup_age_h=$((( $(date +%s) - $(stat -c %Y "${newest}") ) / 3600))
    if ((backup_age_h > 168)); then
      note_fail "backup=${backup_age_h}h前(>7天)"
    elif ((backup_age_h > 48)); then
      note_warn "backup=${backup_age_h}h前"
    else
      note_ok "backup=${backup_age_h}h前"
    fi
  fi
fi

SUMMARY=""
for msg in "${MSGS[@]}"; do
  if [[ -n "${SUMMARY}" ]]; then SUMMARY="${SUMMARY}, ${msg}"; else SUMMARY="${msg}"; fi
done
if ((FAIL == 0)); then
  if ((QUIET == 0)); then printf '%s | OK | %s\n' "$(date '+%F %T')" "${SUMMARY}"; fi
  exit 0
fi
printf '%s | FAIL | %s\n' "$(date '+%F %T')" "${SUMMARY}" >&2
exit 1

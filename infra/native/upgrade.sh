#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 更新 / 回滚（v1.23 native）：备份 → 迁移 → 切 current → 重启 → healthz → 静态
#
# 用法：
#   sudo bash infra/native/upgrade.sh                        # 更新到公开仓库最新 tag
#   sudo bash infra/native/upgrade.sh --version r1.23.0      # 更新到指定 tag/commit
#   sudo bash infra/native/upgrade.sh --source /tmp/botc-src # 用本地源码（离线/内网）
#   sudo bash infra/native/upgrade.sh --check                # 只查有无新版（只读）
#   sudo bash infra/native/upgrade.sh --web-only             # 只同步静态（不重启 API）
#   sudo bash infra/native/upgrade.sh --dry-run              # 打印计划，不写任何东西
#   sudo bash infra/native/upgrade.sh --rollback             # 切回 previous（库不回滚）
#   sudo bash infra/native/upgrade.sh --rollback --to r1.22.0
#
# 参数：
#   --version V          目标 tag 或 commit（默认：远端最新 tag）
#   --source DIR         本地源码根（给了就不从 GitHub 拉）
#   --check              只读查询，退出 0=已最新 / 1=有更新或无 tag
#   --list               列出 current/previous/全部本地 release
#   --web-only           只把 current/apps/web/dist 同步到 WEB_ROOT
#   --dry-run            只打印将执行的步骤
#   --rollback           回滚：--to 指定版本，缺省用 previous
#   --to V               回滚目标 release
#   --skip-backup        跳过升级前备份（不推荐）
#   --allow-destructive  允许本次执行含 DROP/RENAME 的迁移（需同时 --yes，默认拒绝）
#   --yes                非交互
#
# 约束（v1.23）：
#   - 首次检查 data/instance.json，缺失（setup 未完成）退出 2；
#   - release 目录由 root 创建后 chown -R botc:botc，pnpm install/build 以 botc 执行；
#   - root 只做：装 systemd 单元、切 current 软链、同步静态（root:root 644/755）；
#   - 破坏性迁移必须拆两版（先 expand 后 contract），本脚本拒绝单版内执行；
#   - 回滚只回代码不回库。
#
# 退出码：0 成功；1 未知参数/一般失败；2 setup 未完成；3 已是最新；4 预检失败；
#         5 备份失败；6 构建失败；7 迁移失败；8 健康检查失败（已回滚）；9 回滚失败。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

REPO_URL="${BOTC_REPO_URL:-https://github.com/forgetmelodyXL/Blood-on-the-Clocktower.git}"
TARGET_VERSION=""
SRC_ARG=""
CHECK_ONLY=0
LIST_ONLY=0
WEB_ONLY=0
DRY_RUN=0
ROLLBACK=0
TO_VERSION=""
SKIP_BACKUP=0
ALLOW_DESTRUCTIVE=0
ASSUME_YES=0

while (($# > 0)); do
  case "$1" in
    --version) shift; TARGET_VERSION="${1:-}" ;;
    --source) shift; SRC_ARG="${1:-}" ;;
    --check) CHECK_ONLY=1 ;;
    --list) LIST_ONLY=1 ;;
    --web-only) WEB_ONLY=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --rollback) ROLLBACK=1 ;;
    --to) shift; TO_VERSION="${1:-}" ;;
    --skip-backup) SKIP_BACKUP=1 ;;
    --allow-destructive) ALLOW_DESTRUCTIVE=1 ;;
    --yes) ASSUME_YES=1 ;;
    -h | --help) sed -n '2,35p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1（-h 查看用法）" ;;
  esac
  shift
done

build_ok() { [[ -f "$(release_dir "$1")/apps/api/dist/index.js" && -f "$(release_dir "$1")/apps/web/dist/index.html" ]]; }

latest_remote_tag() {
  command -v git >/dev/null 2>&1 || die "缺少 git"
  git ls-remote --tags --refs "${REPO_URL}" 2>/dev/null |
    sed 's#.*refs/tags/##' |
    grep -E '^(v|r)[0-9]' | sort -V | tail -n 1
}

# ---- 只读：列出本地 release ----
if ((LIST_ONLY == 1)); then
  require_root_or_override
  log "current : $(current_release_name)"
  log "previous: $(previous_release_name)"
  log "releases:"
  list_release_dirs | sed 's/^/  - /'
  exit 0
fi

# ---- 只读：检查是否有新版 ----
if ((CHECK_ONLY == 1)); then
  require_root_or_override
  cur="$(current_release_name)"
  log "当前版本：${cur:-未安装}"
  latest="$(latest_remote_tag || true)"
  if [[ -z "${latest}" ]]; then
    warn "远端没有可用 tag（或仓库不可达）。发版方式：git tag r1.23.0 && git push origin r1.23.0"
    exit 1
  fi
  log "远端最新 tag：${latest}"
  [[ "${latest}" == "${cur}" ]] && { log "已是最新"; exit 0; }
  log "可更新：${cur:-无} → ${latest}"
  exit 1
fi

# ---- 纯 web：只同步静态 ----
if ((WEB_ONLY == 1)); then
  require_root_or_override
  require_env_file
  [[ -d "${WEB_DIST}" ]] || die_code 4 "缺少 ${WEB_DIST}（先完成一次安装）"
  if ((DRY_RUN == 1)); then
    log "将同步 ${WEB_DIST} → $(web_root)（不重启 API）"
    exit 0
  fi
  sync_static
  log "纯 web 更新完成（API 未重启）"
  exit 0
fi

require_root_or_override
require_env_file
if ! instance_exists; then
  if ((DRY_RUN == 1)); then
    warn "setup 未完成：正式执行 update/rollback 会被拒绝（退出 2）"
  else
    die_code 2 "缺少 ${INSTANCE_FILE}：setup 未完成，先打开网页 /setup 完成初始化"
  fi
fi

# ---- 回滚（只回代码，不回库） ----
if ((ROLLBACK == 1)); then
  target="${TO_VERSION:-$(previous_release_name)}"
  [[ -n "${target}" ]] || die_code 9 "没有可回滚的 previous，请用 --to <版本> 指定"
  build_ok "${target}" || die_code 9 "目标 release 不完整：$(release_dir "${target}")"
  if ((DRY_RUN == 1)); then
    log "将切回 ${target} 并重启 ${SERVICE}，随后同步静态（库不回滚）"
    exit 0
  fi
  switch_current "${target}"
  systemctl restart "${SERVICE}"
  if ! wait_http "$(local_health_url)" 30 2; then
    journalctl -u "${SERVICE}" -n 40 --no-pager >&2 || true
    die_code 9 "回滚后健康检查失败，需人工介入"
  fi
  sync_static
  log "回滚完成：current → ${target}（数据库未回滚）"
  exit 0
fi

# ---- 全量更新 ----
cur="$(current_release_name)"
log "当前版本：${cur:-未安装}"

if [[ -n "${TARGET_VERSION}" ]]; then
  latest="${TARGET_VERSION}"
else
  latest="$(latest_remote_tag || true)"
  [[ -n "${latest}" ]] || die_code 4 "无法获取远端最新 tag（可用 --version 或 --source）"
fi
[[ "${latest}" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die_code 2 "版本号不合法：${latest}"

if [[ "${latest}" == "${cur}" ]]; then
  log "已是最新（${latest}），无需更新"
  exit 3
fi

REL_DIR="$(release_dir "${latest}")"
free_mb="$(disk_free_mb "${APP_DIR}")"
db_url="$(env_get DATABASE_URL)"

log "计划：${cur:-无} → ${latest}（release 目录 ${REL_DIR}）"
if ((DRY_RUN == 1)); then
  cat <<EOF
预检结果：
  磁盘可用   : ${free_mb}MB（<3072 拒绝）
  备份       : $([[ ${SKIP_BACKUP} -eq 1 ]] && echo 跳过 || echo "backup.sh --label pre-upgrade-${latest}")
  数据库     : $([[ -n "${db_url}" ]] && echo 已解析 || echo "未解析到连接串（迁移会失败）")
  迁移       : $(release_dir "${latest}")/apps/api/dist/migrate.js
  切链       : previous=current, current=${latest}
  静态       : ${WEB_ROOT:-$(web_root)}（root:root 644/755）
EOF
  exit 0
fi

# 4. 预检
((free_mb >= 3072)) || die_code 4 "磁盘可用 ${free_mb}MB < 3GB（release 构建 + pnpm store 需要余量）"
[[ -n "${db_url}" ]] || die_code 4 "解析不到数据库连接串（.env 的 DATABASE_URL 或 instance.json）"
command -v systemctl >/dev/null 2>&1 || die_code 4 "缺少 systemctl"
pg_baseline_gate || die_code 4 "PostgreSQL 版本闸门未通过（见上）"

# 5. 备份
if ((SKIP_BACKUP == 0)); then
  log "升级前备份数据库"
  bash "${NATIVE_DIR}/backup.sh" --label "pre-upgrade-${latest}" || die_code 5 "备份失败，已中止（未做任何变更）"
else
  warn "已跳过升级前备份（--skip-backup）"
fi

# 6. 取源码并构建到 releases/<version>
CLEANUP_SRC=""
cleanup() {
  local d="${CLEANUP_SRC:-}"
  if [[ -n "${d}" && "${d}" != "/" ]]; then rm -rf -- "${d}"; fi
  return 0
}
trap cleanup EXIT

if [[ -n "${SRC_ARG}" ]]; then
  SRC="${SRC_ARG}"
else
  require_cmd git
  CLEANUP_SRC="$(mktemp -d)"
  log "拉取 ${REPO_URL} 的 ${latest}"
  if ! git clone --depth 1 --branch "${latest}" "${REPO_URL}" "${CLEANUP_SRC}/src" 2>/dev/null; then
    git init -q "${CLEANUP_SRC}/src"
    git -C "${CLEANUP_SRC}/src" remote add origin "${REPO_URL}"
    git -C "${CLEANUP_SRC}/src" fetch -q --depth 1 origin "${latest}" ||
      die_code 6 "拉取失败：${latest}（网络或 tag 不存在）"
    git -C "${CLEANUP_SRC}/src" checkout -q FETCH_HEAD
  fi
  SRC="${CLEANUP_SRC}/src"
fi
[[ -f "${SRC}/package.json" ]] || die_code 6 "源码目录不合法：${SRC}"

log "创建 release 目录（root 建 → chown ${APP_USER}）"
mkdir -p "${REL_DIR}"
ensure_app_owner_recursive "${REL_DIR}"
sync_source "${SRC}" "${REL_DIR}"
ensure_app_owner_recursive "${REL_DIR}"

install_deps "${REL_DIR}" || die_code 6 "依赖安装失败"
build_app "${REL_DIR}" || die_code 6 "构建失败"
ensure_app_owner_recursive "${REL_DIR}"

# 7. 破坏性迁移检查（两版策略：expand 版只加，contract 版下一个版本再删）
MIG_DIR="${REL_DIR}/apps/api/dist/migrations"
PENDING_JSON=""
if [[ -d "${MIG_DIR}" ]]; then
  PENDING_JSON="$(cd "${REL_DIR}/apps/api" && DATABASE_URL="${db_url}" node --input-type=module -e '
    import { readdirSync } from "node:fs";
    import path from "node:path";
    import pg from "pg";
    const dir = path.resolve("dist/migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    let done = new Set();
    try {
      done = new Set((await c.query("select version from schema_migrations")).rows.map((r) => r.version));
    } catch (e) {
      if (e.code !== "42P01") throw e;
    }
    await c.end();
    process.stdout.write(JSON.stringify(files.filter((f) => !done.has(f))));
  ')" || die_code 7 "读取迁移状态失败（检查数据库连接）"
fi

if [[ -n "${PENDING_JSON}" && "${PENDING_JSON}" != "[]" ]]; then
  DESTRUCTIVE="$(cd "${REL_DIR}/apps/api" && printf '%s' "${PENDING_JSON}" | node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const files = JSON.parse(s);
      const re = /\b(drop\s+(table|column|schema)|truncate\s+table|alter\s+table[^;]*\brename\b|\brename\s+(table|column)|using\s*\()/i;
      const hits = [];
      for (const f of files) {
        const sql = require("node:fs").readFileSync(require("node:path").join("dist/migrations", f), "utf8");
        if (re.test(sql.replace(/--[^\n]*/g, ""))) hits.push(f);
      }
      process.stdout.write(hits.join(","));
    });
  ' 2>/dev/null || true)"
  if [[ -n "${DESTRUCTIVE}" ]]; then
    if ((ALLOW_DESTRUCTIVE == 1 && ASSUME_YES == 1)); then
      warn "含破坏性迁移且已显式 --allow-destructive --yes：${DESTRUCTIVE}"
    else
      die_code 7 "检测到破坏性迁移：${DESTRUCTIVE}
  策略：破坏性变更必须拆成两版（先 expand：只加新列/新表并双写；下一版 contract：再删旧列）。
  确需本次执行（已备份、已知不可回滚）：加 --allow-destructive --yes"
    fi
  fi
fi

# 8. 迁移（新 release 的 migrate.js，切链前执行）
log "执行迁移（${REL_DIR}/apps/api/dist/migrate.js）"
if ! run_as_user env HOME="${APP_DIR}" DATABASE_URL="${db_url}" NODE_ENV=production \
  bash -c 'cd "$1" && node dist/migrate.js' _ "${REL_DIR}/apps/api"; then
  die_code 7 "迁移失败：未切链，旧版本仍在运行；修好后重跑"
fi

# 9. 切链 → 重启 → 校验
switch_current "${latest}"
if ! systemctl restart "${SERVICE}"; then
  warn "重启命令失败，尝试回滚上一版"
else
  if wait_http "$(local_health_url)" 30 2 &&
    curl -fsS --max-time 5 -o /dev/null "http://$(env_get HOST 127.0.0.1):$(env_get PORT 8080)/api/config"; then
    log "健康检查通过（/healthz + /api/config）"
    {
      echo "{\"version\":\"${latest}\",\"builtAt\":\"$(date -Is)\",\"node\":\"$(node -v)\",\"source\":\"${SRC_ARG:-${REPO_URL}}\"}"
    } >"${REL_DIR}/RELEASE.json"
    ensure_app_owner_recursive "${REL_DIR}/RELEASE.json"
    sync_static
    prune_release_dirs 3
    log "更新完成：current → ${latest}"
    exit 0
  fi
  journalctl -u "${SERVICE}" -n 60 --no-pager >&2 || true
fi

# 10. 失败：切回上一版（库不回滚）
if [[ -n "${cur}" ]] && build_ok "${cur}"; then
  warn "新版本校验失败，回滚到 ${cur}（数据库不回滚）"
  switch_current "${cur}"
  systemctl restart "${SERVICE}" || true
  if wait_http "$(local_health_url)" 30 2; then
    warn "已回滚并恢复服务：${cur}；失败原因见上方日志"
    exit 8
  fi
  die_code 9 "回滚后仍不健康，需人工介入：journalctl -u ${SERVICE} -n 100"
fi
die_code 8 "新版本校验失败且无可用上一版，需人工介入"

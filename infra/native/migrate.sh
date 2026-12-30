#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 数据库迁移：执行 dist/migrate.js（顺序执行 migrations/*.sql，记录在 schema_migrations）
#
# 用法：
#   sudo bash infra/native/migrate.sh            # 执行未应用的迁移（幂等）
#   sudo bash infra/native/migrate.sh --check    # 只体检：PG 版本/库/用户/已应用/待应用（有待应用则退出码 3）
#   sudo bash infra/native/migrate.sh --dry-run  # 只打印将要执行的命令
#
# 说明：迁移只做向后兼容变更；回滚代码不需要回滚数据库，恢复数据库走 backup.sh 的 dump。
# 迁移由 API 启动时也会自动执行，这里手动跑是为了在重启前先暴露问题。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

DRY_RUN=0
CHECK=0
while (($# > 0)); do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --check) CHECK=1 ;;
    -h | --help) sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

require_env_file
[[ -f "${API_DIST}/migrate.js" ]] || die "缺少 ${API_DIST}/migrate.js：先安装依赖并构建（sudo bash infra/native/upgrade.sh --skip-backup）"
[[ -d "${API_DIST}/migrations" ]] || die "缺少 ${API_DIST}/migrations：构建时未拷贝 SQL（检查 apps/api/tsup.config.ts）"

app_env
export PGDATABASE_URL="${DATABASE_URL:-}"

if ((CHECK == 1)); then
  log "数据库体检：$(env_get DATABASE_URL | sed -E 's#//[^@]*@#//***@#')"
  read -r -d '' CHECK_JS <<'JS' || true
import { readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const dir = path.resolve('dist/migrations');
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const version = (await client.query('show server_version')).rows[0].server_version;
const meta = (
  await client.query(
    'select current_database() as db, current_user as usr, pg_encoding_to_char(encoding) as enc from pg_database where datname = current_database()',
  )
).rows[0];
console.log(`服务端版本: ${version}`);
console.log(`数据库/用户/编码: ${meta.db} / ${meta.usr} / ${meta.enc}`);
const major = Number(version.split('.')[0]);
if (major < 16) console.log('WARN: 服务端低于 16，本工程按 16+ 设计');
if (major >= 19) console.log('WARN: 服务端高于已测试的 18.x，请先在预发库跑一遍迁移');
let done = new Set();
try {
  const rows = (await client.query('select version from schema_migrations')).rows;
  done = new Set(rows.map((r) => r.version));
} catch (error) {
  if (error.code !== '42P01') throw error;
  console.log('schema_migrations 不存在（全新库）');
}
const pending = files.filter((f) => !done.has(f));
console.log(`已应用: ${done.size} 个；待应用: ${pending.length} 个`);
if (pending.length > 0) console.log(`待应用清单: ${pending.join(', ')}`);
await client.end();
process.exitCode = pending.length > 0 ? 3 : 0;
JS
  set +e
  run_as_user env HOME="${APP_DIR}" bash -c 'cd "$1" && node --input-type=module -e "$2"' _ "${API_DIR}" "${CHECK_JS}"
  rc=$?
  set -e
  log "体检退出码：${rc}（0=已是最新，3=有待应用迁移，其它=连接或查询失败）"
  exit "${rc}"
fi

if ((DRY_RUN == 1)); then
  log "将执行：cd ${API_DIR} && node dist/migrate.js（用户 ${APP_USER}）"
  log "DATABASE_URL：$(env_get DATABASE_URL | sed -E 's#//[^@]*@#//***@#')"
  exit 0
fi

log "执行迁移（用户 ${APP_USER}）"
run_as_user env HOME="${APP_DIR}" bash -c "cd '${API_DIR}' && node dist/migrate.js" ||
  die "迁移失败：数据库已回滚到当前迁移前状态，旧版本 API 仍可运行；修好后重跑本脚本"
log "迁移完成"

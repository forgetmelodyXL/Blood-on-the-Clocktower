#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 数据库迁移 + 版本口径闸门
#
# 版本口径：基准 PostgreSQL 16。非基准（如 1Panel 现有 18.7）必须先在独立库上
#          跑完全量迁移 + 冒烟，拿到放行记录后才能迁移生产库。
#
# 用法：
#   sudo bash infra/native/migrate.sh                 # 迁移前检查 → 执行未应用迁移（幂等）
#   sudo bash infra/native/migrate.sh --verify        # 非基准版本验证：临时库全量迁移 + 临时 API 冒烟 + 清理 + 写放行记录
#   sudo bash infra/native/migrate.sh --check         # 体检：版本/库/用户/编码/已应用/待应用（有待应用则退出码 3）
#   sudo bash infra/native/migrate.sh --dry-run       # 只打印将执行的命令
#
# 退出码：0 正常；1 迁移前检查或迁移失败；3 --check 发现待应用迁移。
# ---------------------------------------------------------------------------
set -Eeuo pipefail
# shellcheck source=./lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"
require_root_or_override

DRY_RUN=0
CHECK=0
VERIFY=0
while (($# > 0)); do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --check) CHECK=1 ;;
    --verify) VERIFY=1 ;;
    -h | --help) sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
  shift
done

require_env_file
# v1.23：迁移只对已完成 /setup 的实例执行；连接串来自 instance.json（.env 可覆盖）
require_instance
[[ -f "${API_DIST}/migrate.js" ]] || die "缺少 ${API_DIST}/migrate.js：先安装依赖并构建（sudo bash infra/native/upgrade.sh）"
[[ -d "${API_DIST}/migrations" ]] || die "缺少 ${API_DIST}/migrations：构建时未拷贝 SQL（检查 apps/api/tsup.config.ts）"

app_env
require_cmd node

# ---------------------------------------------------------------------------
# --verify：非基准版本的独立库验证（不动生产库）
# ---------------------------------------------------------------------------
if ((VERIFY == 1)); then
  VERIFY_PORT="${BOTC_VERIFY_PORT:-18081}"
  require_cmd curl
  SERVER_VERSION="$(pg_server_version)" || die "连不上数据库（检查 DATABASE_URL / PG 容器是否运行）"
  SERVER_MAJOR="${SERVER_VERSION%%.*}"
  if [[ "${SERVER_MAJOR}" == "${PG_BASELINE_MAJOR}" ]]; then
    log "PostgreSQL ${SERVER_VERSION} 是基准版本（${PG_BASELINE_MAJOR}），无需 --verify；放行记录不需要"
    exit 0
  fi
  if ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE ":${VERIFY_PORT}\$"; then
    die "端口 ${VERIFY_PORT} 被占用，无法起临时 API（用 BOTC_VERIFY_PORT 换一个空闲端口）"
  fi

  VERIFY_DB="botc_pgverify_$(date +%Y%m%d%H%M%S)"
  VERIFY_URL="$(printf '%s' "$(env_get DATABASE_URL)" | sed -E "s#(postgres(ql)?://[^/]+/).*#\1${VERIFY_DB}#")"

  # 临时库的建/删/校验都走应用同款 node 驱动，不额外要求 psql/pg_dump
  read -r -d '' ADMIN_JS <<'JS' || true
import pg from 'pg';
const action = process.argv[1];
const db = process.env.VERIFY_DB;
const url = process.env.ADMIN_URL;
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (action === 'create') {
    await client.query(`create database "${db}"`);
  } else if (action === 'drop') {
    await client.query(`drop database if exists "${db}" with (force)`);
  } else if (action === 'exists') {
    const r = await client.query('select count(*)::int as n from pg_database where datname = $1', [db]);
    process.stdout.write(String(r.rows[0].n) + '\n');
  }
} finally {
  await client.end();
}
JS

  verify_db_action() {
    run_as_user env HOME="${APP_DIR}" ADMIN_URL="$(env_get DATABASE_URL)" VERIFY_DB="${VERIFY_DB}" \
      bash -c 'cd "$1" && node --input-type=module -e "$2" "$3"' _ "${API_DIR}" "${ADMIN_JS}" "$1"
  }

  read -r -d '' VERIFY_JS <<'JS' || true
import pg from 'pg';
const client = new pg.Client({ connectionString: process.env.VERIFY_URL });
await client.connect();
const applied = Number((await client.query('select count(*) from schema_migrations')).rows[0].count);
const required = ['users', 'scripts', 'games', 'seats', 'events', 'chats', 'commands', 'sessions', 'auth_events'];
const missing = (
  await client.query(
    "select coalesce(string_agg(t, ','), '') as m from unnest($1::text[]) t where to_regclass('public.' || t) is null",
    [required],
  )
).rows[0].m;
await client.end();
console.log(JSON.stringify({ applied, missing }));
if (missing) process.exitCode = 1;
JS

  SMOKE_PID=""
  VERIFY_DB_CREATED=""
  cleanup_verify() {
    if [[ -n "${SMOKE_PID}" ]] && kill -0 "${SMOKE_PID}" 2>/dev/null; then
      kill "${SMOKE_PID}" 2>/dev/null || true
      wait "${SMOKE_PID}" 2>/dev/null || true
    fi
    if [[ -n "${VERIFY_DB_CREATED}" ]]; then
      verify_db_action drop >/dev/null 2>&1 || true
      if [[ "$(verify_db_action exists 2>/dev/null | tr -d '[:space:]')" == "1" ]]; then
        sleep 1
        verify_db_action drop >/dev/null 2>&1 || true
      fi
      if [[ "$(verify_db_action exists 2>/dev/null | tr -d '[:space:]')" == "1" ]]; then
        warn "临时库 ${VERIFY_DB} 删除失败，请手工 drop（它不参与生产）"
      fi
    fi
    if [[ -n "${VERIFY_DATA_DIR:-}" && "${VERIFY_DATA_DIR}" == /tmp/* ]]; then
      rm -rf -- "${VERIFY_DATA_DIR}"
    fi
  }
  trap cleanup_verify EXIT

  log "非基准版本 PostgreSQL ${SERVER_VERSION}：在独立库 ${VERIFY_DB} 上验证（生产库不动）"
  verify_db_action create ||
    die "无法创建临时库：给 ${PG_USER:-botc} 授予 CREATEDB（ALTER ROLE botc CREATEDB;）或临时用超级用户验证"
  VERIFY_DB_CREATED=1

  log "① 全量迁移 → ${VERIFY_DB}"
  run_as_user env HOME="${APP_DIR}" DATABASE_URL="${VERIFY_URL}" NODE_ENV=production \
    bash -c "cd '${API_DIR}' && node dist/migrate.js" ||
    die "验证失败：迁移在 ${SERVER_VERSION} 上执行报错（生产库未改动）"

  EXPECTED="$(find "${API_DIST}/migrations" -maxdepth 1 -name '*.sql' | wc -l | tr -d ' ')"
  CHECK_OUT="$(run_as_user env HOME="${APP_DIR}" VERIFY_URL="${VERIFY_URL}" \
    bash -c 'cd "$1" && node --input-type=module -e "$2"' _ "${API_DIR}" "${VERIFY_JS}")" ||
    die "验证失败：临时库缺表或迁移记录不完整（${CHECK_OUT:-无输出}）"
  APPLIED="$(printf '%s' "${CHECK_OUT}" | sed -n 's/.*"applied":\([0-9]*\).*/\1/p')"
  [[ "${APPLIED}" == "${EXPECTED}" ]] || die "验证失败：迁移记录 ${APPLIED} 条，期望 ${EXPECTED} 条"
  [[ "${CHECK_OUT}" == *'"missing":""'* ]] || die "验证失败：临时库缺少表（${CHECK_OUT}）"

  log "② 冒烟：临时 API 127.0.0.1:${VERIFY_PORT}（库=${VERIFY_DB}，正常模式）"
  # v1.23：production 下无 instance.json 会进 setup 模式，冒烟要的是正常模式 → 写临时 instance.json
  VERIFY_DATA_DIR="$(mktemp -d)"
  VERIFY_INSTANCE="${VERIFY_DATA_DIR}/instance.json"
  VERIFY_URL_ENV="${VERIFY_URL}" VERIFY_INSTANCE="${VERIFY_INSTANCE}" node -e '
    const { writeFileSync } = require("node:fs");
    const url = new URL(process.env.VERIFY_URL_ENV);
    writeFileSync(
      process.env.VERIFY_INSTANCE,
      JSON.stringify(
        {
          version: 1,
          databaseUrl: process.env.VERIFY_URL_ENV,
          database: {
            host: url.hostname,
            port: Number(url.port || 5432),
            user: decodeURIComponent(url.username),
            database: decodeURIComponent(url.pathname.replace(/^\//, "")),
          },
          adminUserId: "verify-smoke",
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
  '
  (
    cd "${API_DIR}"
    DATABASE_URL="${VERIFY_URL}" INSTANCE_CONFIG="${VERIFY_INSTANCE}" BOTC_DATA_DIR="${VERIFY_DATA_DIR}" \
      HOST=127.0.0.1 PORT="${VERIFY_PORT}" NODE_ENV=production \
      PUBLIC_ORIGIN="$(env_get PUBLIC_ORIGIN https://localhost)" LOG_LEVEL=warn \
      exec node dist/index.js
  ) >"${APP_DIR}/.pg-verify-api.log" 2>&1 &
  SMOKE_PID=$!
  SMOKE_OK=0
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${VERIFY_PORT}/healthz" 2>/dev/null | grep -q '"db":"up"'; then
      SMOKE_OK=1
      break
    fi
    sleep 1
  done
  if ((SMOKE_OK == 0)); then
    tail -n 30 "${APP_DIR}/.pg-verify-api.log" >&2 || true
    die "验证失败：临时 API 未进入正常模式（/healthz 无 db:up；日志 ${APP_DIR}/.pg-verify-api.log）"
  fi
  curl -fsS --max-time 5 -o /dev/null "http://127.0.0.1:${VERIFY_PORT}/api/config" ||
    die "验证失败：/api/config 不可用"
  log "冒烟通过：/healthz + /api/config 均 200"

  kill "${SMOKE_PID}" 2>/dev/null || true
  wait "${SMOKE_PID}" 2>/dev/null || true
  SMOKE_PID=""

  cleanup_verify
  VERIFY_DB_CREATED=""
  {
    echo "major=${SERVER_MAJOR}"
    echo "server=${SERVER_VERSION}"
    echo "verified_at=$(date -Is)"
    echo "verify_db=${VERIFY_DB}"
    echo "verified_by=migrate.sh --verify"
  } >"${PG_EXCEPTION_MARKER}"
  chmod 600 "${PG_EXCEPTION_MARKER}"
  log "验证通过：已写入放行记录 ${PG_EXCEPTION_MARKER}（server=${SERVER_VERSION}）"
  log "注意：这是非基准版本，升级 PG 主/次版本后需重跑 --verify；升级前必须先 backup.sh"
  exit 0
fi

export PGDATABASE_URL="${DATABASE_URL:-}"

# ---------------------------------------------------------------------------
# --check：只读体检
# ---------------------------------------------------------------------------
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
if (major >= 19) console.log('WARN: 服务端高于已测试的 18.x，请先在独立库跑 --verify');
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
  if pg_baseline_ok; then
    log "版本口径：基准 ${PG_BASELINE_MAJOR} 或已有放行记录（放行文件 ${PG_EXCEPTION_MARKER}）"
  else
    log "版本口径：当前非基准版本且未放行 —— 迁移会被拦截，先执行 migrate.sh --verify"
  fi
  log "体检退出码：${rc}（0=已是最新，3=有待应用迁移，其它=连接或查询失败）"
  exit "${rc}"
fi

if ((DRY_RUN == 1)); then
  log "将执行：cd ${API_DIR} && node dist/migrate.js（用户 ${APP_USER}）"
  log "DATABASE_URL：$(env_get DATABASE_URL | sed -E 's#//[^@]*@#//***@#')"
  exit 0
fi

# ---------------------------------------------------------------------------
# 正常迁移：先过版本闸门（失败即停；闸门只用 node 驱动查版本，不依赖 psql/pg_dump）
# ---------------------------------------------------------------------------
pg_baseline_gate

log "执行迁移（用户 ${APP_USER}）"
run_as_user env HOME="${APP_DIR}" bash -c "cd '${API_DIR}' && node dist/migrate.js" ||
  die "迁移失败：数据库已回滚到当前迁移前状态，旧版本 API 仍可运行；修好后重跑本脚本"
log "迁移完成"

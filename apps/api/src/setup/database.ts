import pg from 'pg';
import { runMigrations } from '../db/migrate';
import { databaseUrlOf, type SetupDbConfig } from './instance';

const { Client, Pool } = pg;

export type DbFailureReason =
  | 'network'
  | 'auth'
  | 'permission'
  | 'database-missing'
  | 'version'
  | 'migration'
  | 'unknown';

export type DbTestResult =
  | { ok: true; serverVersion: string; latencyMs: number; databaseExists: boolean }
  | { ok: false; reason: DbFailureReason; message: string };

export type DbInitResult =
  | { ok: true; created: boolean; migrations: number; adminUserId: string | null }
  | { ok: false; reason: DbFailureReason; message: string };

/** PostgreSQL 14 起才支持本项目用到的语法（UI 文案「需要 ≥14」）。 */
export const MIN_PG_MAJOR = 14;

function pgCode(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : null;
}

export function classifyDbError(error: unknown): DbFailureReason {
  const code = pgCode(error);
  if (code === '28P01' || code === '28000') return 'auth';
  if (code === '3D000') return 'database-missing';
  if (code === '42501' || code === '42602') return 'permission';
  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'ETIMEDOUT' ||
    code === 'EHOSTUNREACH' ||
    code === 'ECONNRESET'
  ) {
    return 'network';
  }
  return 'unknown';
}

function clientOf(config: SetupDbConfig, database = config.database) {
  return new Client({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database,
    ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 5_000,
    application_name: 'botc-setup',
  });
}

/** 只测试连接与版本，不建库、不迁移（§2.19.3：失败时用户能分清"连不上"和"迁移报错"）。 */
export async function testConnection(config: SetupDbConfig): Promise<DbTestResult> {
  const startedAt = Date.now();
  const client = clientOf(config);
  try {
    await client.connect();
    return await readVersion(client, true, startedAt);
  } catch (error) {
    // 库还没建时凭据可能完全正确：连 `postgres` 复核一次，交给 db/init 建库。
    if (classifyDbError(error) === 'database-missing') {
      const fallback = clientOf(config, 'postgres');
      try {
        await fallback.connect();
        return await readVersion(fallback, false, startedAt);
      } catch (fallbackError) {
        return {
          ok: false,
          reason: classifyDbError(fallbackError),
          message: errorMessage(fallbackError),
        };
      } finally {
        await fallback.end().catch(() => undefined);
      }
    }
    return {
      ok: false,
      reason: classifyDbError(error),
      message: errorMessage(error),
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function readVersion(
  client: InstanceType<typeof Client>,
  databaseExists: boolean,
  startedAt: number,
): Promise<DbTestResult> {
  const result = await client.query<{ version: string; major: string }>(
    "SELECT version() AS version, current_setting('server_version_num') AS major",
  );
  const major = Number(result.rows[0]?.major ?? '0') / 10_000;
  if (Number.isFinite(major) && major > 0 && major < MIN_PG_MAJOR) {
    return {
      ok: false,
      reason: 'version',
      message: `需要 PostgreSQL ≥ ${MIN_PG_MAJOR}，当前为 ${Math.floor(major)}`,
    };
  }
  return {
    ok: true,
    serverVersion: (result.rows[0]?.version ?? 'PostgreSQL').split(' ').slice(0, 2).join(' '),
    latencyMs: Date.now() - startedAt,
    databaseExists,
  };
}

/**
 * 建库（不存在时）+ 迁移（§2.19.3）。幂等：库已存在就只跑未执行的迁移；
 * 迁移在写 `instance.json` 之前完成，因此"文件存在即库可用"。
 */
export async function initializeDatabase(config: SetupDbConfig): Promise<DbInitResult> {
  let created = false;
  const probe = clientOf(config);
  try {
    await probe.connect();
  } catch (error) {
    const reason = classifyDbError(error);
    if (reason !== 'database-missing') {
      return { ok: false, reason, message: errorMessage(error) };
    }
    const created_ = await createDatabase(config);
    if (!created_.ok) return created_;
    created = true;
  } finally {
    await probe.end().catch(() => undefined);
  }

  const pool = new Pool({
    connectionString: databaseUrlOf(config),
    max: 2,
    connectionTimeoutMillis: 5_000,
  });
  try {
    const applied = await runMigrations(pool);
    const admin = await pool.query<{ id: string }>(
      `SELECT id FROM users
        WHERE role = 'admin' AND disabled_at IS NULL
        ORDER BY created_at
        LIMIT 1`,
    );
    return {
      ok: true,
      created,
      migrations: applied.length,
      adminUserId: admin.rows[0]?.id ?? null,
    };
  } catch (error) {
    return { ok: false, reason: 'migration', message: errorMessage(error) };
  } finally {
    await pool.end().catch(() => undefined);
  }
}

async function createDatabase(
  config: SetupDbConfig,
): Promise<{ ok: true } | { ok: false; reason: DbFailureReason; message: string }> {
  if (!/^[A-Za-z0-9_-]{1,63}$/.test(config.database)) {
    return { ok: false, reason: 'unknown', message: '数据库名只允许字母、数字、下划线与连字符' };
  }
  const admin = clientOf(config, 'postgres');
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${config.database}"`);
    return { ok: true };
  } catch (error) {
    const reason = classifyDbError(error);
    return {
      ok: false,
      reason: reason === 'permission' ? 'permission' : reason,
      message:
        reason === 'permission'
          ? '该数据库用户没有建库权限，请在 1Panel 先创建数据库'
          : errorMessage(error),
    };
  } finally {
    await admin.end().catch(() => undefined);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '数据库操作失败';
}

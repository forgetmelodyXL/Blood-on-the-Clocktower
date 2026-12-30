import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPool, type PgPool } from '../db/pool';

/**
 * 两段式迁移的第二段（§2.15.9 / D34）：
 * 确认所有 account 都已补邮箱后，删除旧 `users.username` 与其唯一索引。
 *
 * 用法：pnpm --filter @botc/api accounts:finalize
 * 仍在用旧用户名登录的账号必须先登录一次并在主页补邮箱；否则这里直接拒绝，
 * 不做"猜邮箱"或"随便填一个"的兜底。
 */
export async function finalizeAccountMigration(pool: PgPool): Promise<number> {
  const remaining = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM users WHERE kind = 'account' AND email IS NULL`,
  );
  const pending = remaining.rows[0]?.count ?? 0;
  if (pending > 0) {
    throw new Error(`还有 ${pending} 个旧账号未补邮箱，先让这些账号登录并绑定邮箱再执行`);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DROP INDEX IF EXISTS users_username_key');
    await client.query('ALTER TABLE users DROP COLUMN IF EXISTS username');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return pending;
}

async function main(): Promise<void> {
  const pool = createPool();
  try {
    await finalizeAccountMigration(pool);
    process.stdout.write('账号迁移收尾完成：users.username 已删除\n');
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) await main();

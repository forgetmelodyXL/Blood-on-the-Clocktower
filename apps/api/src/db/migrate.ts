import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { PgPool } from './pool';

async function migrationsDir(): Promise<string> {
  const configured = process.env.MIGRATIONS_DIR;
  if (configured) return path.resolve(configured);
  const candidates = [
    new URL('./migrations/', import.meta.url),
    new URL('../migrations/', import.meta.url),
    new URL('../../migrations/', import.meta.url),
  ];
  for (const candidate of candidates) {
    const dir = fileURLToPath(candidate);
    try {
      const files = await readdir(dir);
      if (files.some((file) => file.endsWith('.sql'))) return dir;
    } catch {
      // 继续尝试下一个安装位置（src 与 dist 的层级不同）。
    }
  }
  throw new Error('找不到数据库迁移目录，可用 MIGRATIONS_DIR 指定');
}

/**
 * 顺序执行 `migrations/*.sql`，已执行的版本记录在 `schema_migrations`。
 * 用 advisory lock 防止多个 API 实例同时迁移（§3.6 只做向后兼容变更）。
 */
export async function runMigrations(pool: PgPool): Promise<string[]> {
  const dir = await migrationsDir();
  const files = (await readdir(dir))
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    await client.query("SELECT pg_advisory_lock(hashtext('botc_schema_migrations'))");
    const existing = await client.query<{ version: string }>(
      'SELECT version FROM schema_migrations',
    );
    const done = new Set(existing.rows.map((row) => row.version));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    await client
      .query("SELECT pg_advisory_unlock(hashtext('botc_schema_migrations'))")
      .catch(() => undefined);
    client.release();
  }
  return applied;
}

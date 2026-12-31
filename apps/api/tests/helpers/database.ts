import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import type { Pool as PgPool } from 'pg';
import { runMigrations } from '../../src/db/migrate';

const { Pool } = pg;

export interface TestDatabase {
  pool: PgPool;
  /** 实际连接串：setup 用例用它填 db/test 表单。 */
  url: string;
  stop(): Promise<void>;
}

/**
 * 测试用真实 Postgres：环境里没有 Docker 与系统 postgres，
 * 用 embedded-postgres 起临时集群，验证的是真实 SQL/事务而非内存 fake。
 */
/**
 * 清空业务表（保留 schema_migrations）：CI 用 TEST_DATABASE_URL 时多个测试文件共用同一个库，
 * 上一个文件留下的账号/房间会让下一个文件的固定邮箱注册撞 EMAIL_TAKEN。
 */
export async function resetDatabase(pool: PgPool): Promise<void> {
  const { rows } = await pool.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'",
  );
  if (rows.length === 0) return;
  const tables = rows.map((row) => `"${row.tablename}"`).join(', ');
  await pool.query(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
}

export async function startTestDatabase(port = 55439): Promise<TestDatabase> {
  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    const pool = new Pool({ connectionString: external, max: 5 });
    await runMigrations(pool);
    await resetDatabase(pool);
    return {
      pool,
      url: external,
      async stop() {
        await pool.end();
      },
    };
  }

  const databaseDir = await mkdtemp(path.join(tmpdir(), 'botc-pg-'));
  const embedded = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
    onLog: () => undefined,
    onError: () => undefined,
  });
  await embedded.initialise();
  await embedded.start();
  await embedded.createDatabase('botc_test');
  const url = `postgres://postgres:postgres@127.0.0.1:${port}/botc_test`;
  const pool = new Pool({ connectionString: url, max: 5 });
  await runMigrations(pool);
  return {
    pool,
    url,
    async stop() {
      await pool.end();
      await embedded.stop();
      await rm(databaseDir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

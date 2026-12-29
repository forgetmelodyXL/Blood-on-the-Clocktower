import pg from 'pg';

const { Pool } = pg;

export type PgPool = InstanceType<typeof Pool>;

export const DEFAULT_DATABASE_URL = 'postgres://postgres:dev@127.0.0.1:55432/botc';

/** 生产必须显式注入 `DATABASE_URL`；本地开发默认连 `pnpm dev:db` 拉起的便携版 PostgreSQL（端口 55432）。 */
export function createPool(
  connectionString = process.env.DATABASE_URL ??
    (process.env.NODE_ENV === 'production' ? undefined : DEFAULT_DATABASE_URL),
): PgPool {
  if (!connectionString) {
    throw new Error('缺少 DATABASE_URL：M1 起 API 必须连接 Postgres');
  }
  return new Pool({ connectionString, max: 10 });
}

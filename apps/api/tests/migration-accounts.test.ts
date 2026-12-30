import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { UserRepository } from '../src/db/users';
import { finalizeAccountMigration } from '../src/cli/finalize-accounts';

let db: TestDatabase;

beforeAll(async () => {
  db = await startTestDatabase(55450);
});

afterAll(async () => {
  await db?.stop();
});

describe('账号迁移第二段（D34）', () => {
  it('仍有旧账号未补邮箱时拒绝收尾；补齐后删除 username 列', async () => {
    await db.pool.query(
      `INSERT INTO users (id, nickname, kind, username)
       VALUES ('legacy-finalize', '旧账号', 'account', 'legacy_name')`,
    );

    await expect(finalizeAccountMigration(db.pool)).rejects.toThrow(/未补邮箱/);

    const migrated = await new UserRepository(db.pool).bindEmail(
      'legacy-finalize',
      'legacy@example.com',
    );
    expect(migrated?.email).toBe('legacy@example.com');

    await finalizeAccountMigration(db.pool);
    const column = await db.pool.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_name = 'users' AND column_name = 'username'`,
    );
    expect(column.rowCount).toBe(0);
  });
});

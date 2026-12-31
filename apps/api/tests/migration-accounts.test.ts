import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from './helpers/database';

let db: TestDatabase;
let migration: string;

beforeAll(async () => {
  db = await startTestDatabase(55450);
  migration = await readFile(
    fileURLToPath(new URL('../migrations/0007_username_login.sql', import.meta.url)),
    'utf8',
  );
});

afterAll(async () => {
  await db?.stop();
});

/** 迁移只读 SQL：测试里先拆掉唯一索引模拟旧库，再重跑迁移验证回填。 */
describe('登录名迁移（0007）', () => {
  it('合法旧 username 保留；非法/重名的账号生成 user_<id>，昵称与邮箱不变', async () => {
    await db.pool.query('DROP INDEX IF EXISTS users_account_username_key');
    await db.pool.query(
      `INSERT INTO users (id, nickname, kind, username, email, created_at) VALUES
         ('legacy-a', '旧一', 'account', 'Old_User', 'a@example.com', '2025-01-01T00:00:00Z'),
         ('legacy-b', '旧二', 'account', 'old_user', NULL, '2025-01-02T00:00:00Z'),
         ('legacy-c', '旧三', 'account', 'bad-name', NULL, '2025-01-03T00:00:00Z'),
         ('legacy-d', '旧四', 'account', NULL, NULL, '2025-01-04T00:00:00Z')`,
    );

    await db.pool.query(migration);

    const rows = await db.pool.query<{
      id: string;
      nickname: string;
      username: string;
      email: string | null;
    }>('SELECT id, nickname, username, email FROM users WHERE id LIKE $1 ORDER BY id', [
      'legacy-%',
    ]);
    const byId = new Map(rows.rows.map((row) => [row.id, row]));

    expect(byId.get('legacy-a')).toMatchObject({ nickname: '旧一', email: 'a@example.com' });
    expect(byId.get('legacy-a')!.username.toLowerCase()).toBe('old_user');
    expect(byId.get('legacy-b')!.username).toMatch(/^user_[0-9a-z]+$/);
    expect(byId.get('legacy-c')!.username).toMatch(/^user_[0-9a-z]+$/);
    expect(byId.get('legacy-d')!.username).toMatch(/^user_[0-9a-z]+$/);
    // 生成值不重复。
    const generated = (['legacy-b', 'legacy-c', 'legacy-d'] as const).map(
      (id) => byId.get(id)!.username,
    );
    expect(new Set(generated).size).toBe(3);
    // 昵称、邮箱与历史引用不变。
    expect(byId.get('legacy-b')!.nickname).toBe('旧二');
    expect(byId.get('legacy-b')!.email).toBeNull();

    // 索引恢复：再次插入重复登录名会被数据库拒绝。
    await expect(
      db.pool.query(
        `INSERT INTO users (id, nickname, kind, username)
         VALUES ('legacy-e', '旧五', 'account', 'OLD_USER')`,
      ),
    ).rejects.toThrow();
  });

  it('迁移可重复执行（建库升级时已跑过一次，重跑不报错）', async () => {
    await expect(db.pool.query(migration)).resolves.toBeTruthy();
  });
});

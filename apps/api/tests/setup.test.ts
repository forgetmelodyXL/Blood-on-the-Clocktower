import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server';
import { setupHostOf } from '../src/boot';
import { buildSetupServer } from '../src/setup/server';
import { SetupToken } from '../src/setup/token';
import { instanceConfigPath, readInstanceConfig, databaseUrlOf } from '../src/setup/instance';
import { startTestDatabase, type TestDatabase } from './helpers/database';

let db: TestDatabase;
let dataDir: string;

const DB_NAME = 'botc_setup_flow';

function dbConfig() {
  const url = new URL(db.url);
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: DB_NAME,
    ssl: false,
  };
}

beforeAll(async () => {
  db = await startTestDatabase(55449);
  await db.pool.query(`DROP DATABASE IF EXISTS ${DB_NAME}`).catch(() => undefined);
  dataDir = await mkdtemp(path.join(tmpdir(), 'botc-setup-'));
});

afterAll(async () => {
  await db?.pool.query(`DROP DATABASE IF EXISTS ${DB_NAME}`).catch(() => undefined);
  await db?.stop();
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
});

describe('首次安装 setup 模式（§2.19 / D48/D49）', () => {
  it('无口令 401、错口令 401、口令写进 body 一律拒绝', async () => {
    const token = await SetupToken.create({ dataDir, onExhausted: () => undefined });
    const { app } = await buildSetupServer({
      token,
      configPath: instanceConfigPath({ BOTC_DATA_DIR: dataDir }),
      webDist: null,
    });
    await app.ready();
    try {
      const status = await app.inject({ method: 'GET', url: '/api/setup/status' });
      expect(status.statusCode).toBe(200);
      expect(status.json()).toMatchObject({ ok: true, initialized: false });

      const missing = await app.inject({
        method: 'POST',
        url: '/api/setup/db/test',
        payload: dbConfig(),
      });
      expect(missing.statusCode).toBe(401);
      expect(missing.json<{ error: { code: string } }>().error.code).toBe('SETUP_TOKEN_REQUIRED');

      const wrong = await app.inject({
        method: 'POST',
        url: '/api/setup/db/test',
        headers: { 'x-setup-token': 'A'.repeat(52) },
        payload: dbConfig(),
      });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json<{ error: { code: string } }>().error.code).toBe('SETUP_TOKEN_INVALID');

      const inBody = await app.inject({
        method: 'POST',
        url: '/api/setup/token',
        headers: { 'x-setup-token': token.reveal() },
        payload: { token: token.reveal() },
      });
      expect(inBody.statusCode).toBe(401);
      expect(inBody.json<{ error: { code: string } }>().error.code).toBe('SETUP_TOKEN_INVALID');
    } finally {
      await app.close();
    }
  });

  it('连续 3 次口令失败即作废口令文件（进程退出由 boot 负责）', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'botc-setup-exhaust-'));
    let exhausted = 0;
    const token = await SetupToken.create({
      dataDir: dir,
      onExhausted: () => {
        exhausted += 1;
      },
    });
    const { app } = await buildSetupServer({
      token,
      configPath: instanceConfigPath({ BOTC_DATA_DIR: dir }),
      webDist: null,
    });
    await app.ready();
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/setup/token',
          headers: { 'x-setup-token': 'B'.repeat(52) },
        });
        expect(response.statusCode).toBe(401);
      }
      expect(exhausted).toBe(1);
      await expect(stat(path.join(dir, 'setup-token'))).rejects.toThrow();
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('测试连接 → 建库迁移 → 建首个管理员 → finish 写配置并退出', async () => {
    const token = await SetupToken.create({ dataDir, onExhausted: () => undefined });
    const configPath = instanceConfigPath({ BOTC_DATA_DIR: dataDir });
    let exitCode: number | null = null;
    const { app } = await buildSetupServer({
      token,
      configPath,
      webDist: null,
      exit: (code) => {
        exitCode = code;
      },
    });
    await app.ready();
    const auth = { 'x-setup-token': token.reveal() };
    try {
      const rejectedInit = await app.inject({
        method: 'POST',
        url: '/api/setup/db/init',
        headers: auth,
      });
      expect(rejectedInit.statusCode).toBe(400);
      expect(rejectedInit.json<{ error: { code: string } }>().error.code).toBe(
        'SETUP_DB_UNREACHABLE',
      );

      const failedAuth = await app.inject({
        method: 'POST',
        url: '/api/setup/db/test',
        headers: auth,
        payload: { ...dbConfig(), password: 'definitely-wrong' },
      });
      expect(failedAuth.statusCode).toBe(400);
      expect(
        failedAuth.json<{ error: { code: string; details?: { reason: string } } }>(),
      ).toMatchObject({ error: { code: 'SETUP_DB_UNREACHABLE', details: { reason: 'auth' } } });

      // 库尚不存在：凭据正确时连 `postgres` 复核，交给 db/init 建库。
      const tested = await app.inject({
        method: 'POST',
        url: '/api/setup/db/test',
        headers: auth,
        payload: dbConfig(),
      });
      expect(tested.statusCode).toBe(200);
      expect(tested.json()).toMatchObject({ ok: true, databaseExists: false });

      const initialized = await app.inject({
        method: 'POST',
        url: '/api/setup/db/init',
        headers: auth,
      });
      expect(initialized.statusCode).toBe(200);
      const initBody = initialized.json<{
        migrated: boolean;
        migrations: number;
        created: boolean;
      }>();
      expect(initBody.migrated).toBe(true);
      expect(initBody.created).toBe(true);
      expect(initBody.migrations).toBeGreaterThan(0);

      const admin = await app.inject({
        method: 'POST',
        url: '/api/setup/admin',
        headers: auth,
        payload: {
          nickname: 'root',
          username: 'root_admin',
          password: 'correct-horse-9',
        },
      });
      expect(admin.statusCode).toBe(200);
      const adminBody = admin.json<{ userId: string; alreadyInitialized?: boolean }>();
      expect(adminBody.userId).toBeTruthy();
      expect(adminBody.alreadyInitialized).toBeUndefined();

      const again = await app.inject({
        method: 'POST',
        url: '/api/setup/admin',
        headers: auth,
        payload: {
          nickname: 'root2',
          username: 'root_admin2',
          password: 'correct-horse-9',
        },
      });
      expect(again.json()).toMatchObject({ alreadyInitialized: true, userId: adminBody.userId });

      const setupPool = new pg.Pool({ connectionString: databaseUrlOf(dbConfig()) });
      try {
        const role = await setupPool.query<{ role: string }>(
          'SELECT role FROM users WHERE id = $1',
          [adminBody.userId],
        );
        expect(role.rows[0]?.role).toBe('admin');
      } finally {
        await setupPool.end();
      }
      const finish = await app.inject({
        method: 'POST',
        url: '/api/setup/finish',
        headers: auth,
      });
      expect(finish.statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(exitCode).toBe(0);
      await expect(stat(path.join(dataDir, 'setup-token'))).rejects.toThrow();

      const config = await readInstanceConfig(configPath);
      expect(config).toMatchObject({ version: 1, adminUserId: adminBody.userId });
      expect(config?.databaseUrl).toContain(DB_NAME);
      const mode = (await stat(configPath)).mode & 0o777;
      expect(mode).toBe(0o600);
      expect(await readFile(configPath, 'utf8')).not.toContain('root2');
    } finally {
      await app.close();
    }
  });

  it('静态缺失时 /setup 返回内置极简页，不带表单', async () => {
    const token = await SetupToken.create({ dataDir, onExhausted: () => undefined });
    const { app } = await buildSetupServer({
      token,
      configPath: instanceConfigPath({ BOTC_DATA_DIR: dataDir }),
      webDist: null,
    });
    await app.ready();
    try {
      const page = await app.inject({ method: 'GET', url: '/setup' });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.body).toContain('首次安装');
      expect(page.body).not.toContain('<input');
    } finally {
      await app.close();
    }
  });

  it('SETUP_HOST 决定监听地址：默认本机，测试模式可 0.0.0.0；口令仍只认请求头', async () => {
    expect(setupHostOf({})).toBe('127.0.0.1');
    expect(setupHostOf({ SETUP_HOST: '0.0.0.0' })).toBe('0.0.0.0');

    const token = await SetupToken.create({ dataDir, onExhausted: () => undefined });
    const { app } = await buildSetupServer({
      token,
      configPath: instanceConfigPath({ BOTC_DATA_DIR: dataDir }),
      webDist: null,
    });
    await app.listen({ host: setupHostOf({ SETUP_HOST: '0.0.0.0' }), port: 0 });
    try {
      const address = app.server.address() as AddressInfo;
      expect(address.address).toBe('0.0.0.0');

      const missing = await app.inject({
        method: 'POST',
        url: '/api/setup/token',
      });
      expect(missing.statusCode).toBe(401);
      expect(missing.json<{ error: { code: string } }>().error.code).toBe('SETUP_TOKEN_REQUIRED');

      const ok = await app.inject({
        method: 'POST',
        url: '/api/setup/token',
        headers: { 'x-setup-token': token.reveal() },
      });
      expect(ok.statusCode).toBe(200);

      // 页面本身免口令，能通过 `IP:端口/setup` 打开。
      const page = await app.inject({ method: 'GET', url: '/setup' });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');
    } finally {
      await app.close();
    }
  });

  it('正常模式下 /api/setup/* 全部 404', async () => {
    const server = await buildServer({ pool: db.pool });
    await server.app.ready();
    try {
      for (const url of ['/api/setup/status', '/api/setup/finish']) {
        const response = await server.app.inject({
          method: url.endsWith('finish') ? 'POST' : 'GET',
          url,
        });
        expect(response.statusCode).toBe(404);
      }
    } finally {
      await server.app.close();
    }
  });
});

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';

let db: TestDatabase;

beforeAll(async () => {
  db = await startTestDatabase(55448);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await db?.stop();
});

describe('测试机器人开关', () => {
  const readConfig = async (): Promise<{ testBots: boolean }> => {
    const server = await buildServer({ pool: db.pool });
    await server.app.ready();
    try {
      const response = await server.app.inject({ method: 'GET', url: '/api/config' });
      expect(response.statusCode).toBe(200);
      return (response.json() as { config: { testBots: boolean } }).config;
    } finally {
      await server.app.close();
    }
  };

  it('ENABLE_TEST_BOTS=true 时下发 testBots=true（前端据此放开勾选框）', async () => {
    vi.stubEnv('ENABLE_TEST_BOTS', 'true');
    expect((await readConfig()).testBots).toBe(true);
  });

  it('未开启时下发 testBots=false（前端据此禁用并给出原因）', async () => {
    vi.stubEnv('ENABLE_TEST_BOTS', 'false');
    expect((await readConfig()).testBots).toBe(false);
  });
});

describe('备案配置', () => {
  it('通过 /api/config 下发 ICP 备案号', async () => {
    vi.stubEnv('ICP_NUMBER', ' 京ICP备12345678号-1 ');
    vi.stubEnv('ICP_POLICE_NUMBER', '京公网安备11010502030123号');
    const server = await buildServer({ pool: db.pool });
    await server.app.ready();
    try {
      const response = await server.app.inject({ method: 'GET', url: '/api/config' });
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        config: { icpNumber: string | null; icpPoliceNumber: string | null };
      };
      expect(body.config.icpNumber).toBe('京ICP备12345678号-1');
      expect(body.config.icpPoliceNumber).toBe('京公网安备11010502030123号');
    } finally {
      await server.app.close();
    }
  });

  it('未配置时返回 null，前端据此不渲染页脚', async () => {
    vi.stubEnv('ICP_NUMBER', '');
    vi.stubEnv('ICP_POLICE_NUMBER', '');
    const server = await buildServer({ pool: db.pool });
    await server.app.ready();
    try {
      const response = await server.app.inject({ method: 'GET', url: '/api/config' });
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        config: { icpNumber: string | null; icpPoliceNumber: string | null };
      };
      expect(body.config.icpNumber).toBeNull();
      expect(body.config.icpPoliceNumber).toBeNull();
    } finally {
      await server.app.close();
    }
  });
});

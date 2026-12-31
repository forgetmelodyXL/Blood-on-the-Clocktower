import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';

let db: TestDatabase;
let webRoot: string;
let server: BuiltServer;

beforeAll(async () => {
  db = await startTestDatabase(55453);
  webRoot = await mkdtemp(path.join(tmpdir(), 'botc-web-'));
  await mkdir(path.join(webRoot, 'assets'), { recursive: true });
  await writeFile(
    path.join(webRoot, 'index.html'),
    '<!doctype html><html><body><div id="root">BOTC SPA</div></body></html>',
  );
  await writeFile(path.join(webRoot, 'assets', 'app-abc123.js'), 'console.log("botc")');
  await writeFile(path.join(webRoot, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  server = await buildServer({ pool: db.pool, webRoot });
  await server.app.ready();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
  await rm(webRoot, { recursive: true, force: true }).catch(() => undefined);
});

describe('WEB_ROOT 静态托管', () => {
  it('GET / 返回 index.html', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toContain('BOTC SPA');
  });

  it('/assets/* 直接返回构建产物，缺失资源是 404 而不是 index', async () => {
    const asset = await server.app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
    });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toContain('javascript');
    expect(asset.body).toContain('console.log("botc")');

    const missing = await server.app.inject({ method: 'GET', url: '/assets/nope.js' });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).not.toContain('BOTC SPA');
  });

  it('根级静态文件（favicon）正常返回', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/svg+xml');
  });

  it('SPA 深链回 index.html，但 /api 未知路径仍是 API 错误', async () => {
    for (const url of ['/g/ABCD12', '/login?next=%2Fg%2FABCD12', '/me', '/admin/users']) {
      const response = await server.app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.body).toContain('BOTC SPA');
    }

    const api = await server.app.inject({ method: 'GET', url: '/api/not-a-route' });
    expect(api.statusCode).toBe(404);
    expect(api.headers['content-type']).toContain('application/json');
    expect(api.body).not.toContain('BOTC SPA');
    expect(api.json<{ error: { code: string } }>().error.code).toBe('INVALID_COMMAND');

    const socket = await server.app.inject({ method: 'GET', url: '/socket.io/not-a-route' });
    expect(socket.statusCode).toBe(404);
    expect(socket.body).not.toContain('BOTC SPA');
  });

  it('已有 API 路由优先命中，不会被静态兜底吞掉', async () => {
    const config = await server.app.inject({ method: 'GET', url: '/api/config' });
    expect(config.statusCode).toBe(200);
    expect(config.json<{ ok: boolean }>().ok).toBe(true);

    const healthz = await server.app.inject({ method: 'GET', url: '/healthz' });
    expect([200, 503]).toContain(healthz.statusCode);
    expect(healthz.body).not.toContain('BOTC SPA');
  });
});

describe('WEB_ROOT 未设置', () => {
  it('保持现状：/ 仍返回 404，不托管 index', async () => {
    const bare = await buildServer({ pool: db.pool, webRoot: null });
    await bare.app.ready();
    try {
      const response = await bare.app.inject({ method: 'GET', url: '/' });
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain('BOTC SPA');
    } finally {
      await bare.app.close();
    }
  });
});

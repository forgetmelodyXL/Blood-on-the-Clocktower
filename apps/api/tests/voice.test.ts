import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VoiceProvider } from '../src/voice/provider';
import { NullVoiceProvider } from '../src/voice/null';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';

let db: TestDatabase;
let server: BuiltServer;

beforeAll(async () => {
  db = await startTestDatabase(55447);
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
});

function webFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) webFiles(full, out);
    else if (/\.(ts|tsx|css|html)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('M7 通讯抽象（§2.10）', () => {
  it('NullVoiceProvider 是空实现：不抛错、不产生外部副作用', async () => {
    const provider: VoiceProvider = new NullVoiceProvider();
    const room = { id: 'r1', gameId: 'g1' } as never;
    await expect(provider.ensureRoom(room)).resolves.toBeUndefined();
    await expect(provider.issueToken({ userId: 'u1', room, canPublish: false })).resolves.toBe('');
    await expect(provider.move('u1', room)).resolves.toBeUndefined();
    await expect(provider.setPublish('u1', false)).resolves.toBeUndefined();
  });

  it('依赖注入收口：未注册 voice 路由，业务侧不会调用 provider', async () => {
    const calls: string[] = [];
    const spy: VoiceProvider = {
      ensureRoom: async () => {
        calls.push('ensureRoom');
      },
      issueToken: async () => {
        calls.push('issueToken');
        return '';
      },
      move: async () => {
        calls.push('move');
      },
      setPublish: async () => {
        calls.push('setPublish');
      },
    };
    const injected = await buildServer({ pool: db.pool, voice: spy });
    await injected.app.ready();
    try {
      const config = await injected.app.inject({ method: 'GET', url: '/api/config' });
      expect(config.statusCode).toBe(200);
      expect(config.body).not.toMatch(/voice/i);
      for (const url of ['/api/voice/token', '/api/voice/rooms']) {
        expect((await injected.app.inject({ method: 'POST', url })).statusCode).toBe(404);
      }
      expect(calls).toEqual([]);
    } finally {
      await injected.app.close();
    }
  });

  it('前端零语音字样（含 index.html 与样式）', async () => {
    const root = join(process.cwd(), '../web');
    const files = webFiles(root);
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect(text, `${file} 出现语音相关字样`).not.toMatch(/语音|麦克风|通话|livekit/i);
    }
  });
});

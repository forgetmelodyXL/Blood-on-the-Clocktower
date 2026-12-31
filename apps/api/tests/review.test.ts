import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { registerAccount } from './helpers/auth';

let db: TestDatabase;
let server: BuiltServer;

beforeAll(async () => {
  db = await startTestDatabase(55442);
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
});

describe('复盘导出接口（M5）', () => {
  it('脱敏导出对参与者开放，含真相导出只给说书人', async () => {
    // M1.5 起建房必须是账号：先注册说书人。
    const st = await registerAccount(server.app, 'review_st');
    const stCookie = st.cookie;

    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: stCookie },
      payload: {},
    });
    const createdBody = created.json<{ gameId: string; roomCode: string }>();
    const gameId = createdBody.gameId;

    const p1 = await registerAccount(server.app, 'P1');
    const p1Cookie = p1.cookie;
    const joined = await server.app.inject({
      method: 'POST',
      url: `/api/games/${createdBody.roomCode}/join`,
      headers: { cookie: p1Cookie },
    });
    expect(joined.statusCode).toBe(200);
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/seat`,
      headers: { cookie: p1Cookie },
      payload: { seat: 1 },
    });

    // 第二名玩家：发牌至少需要 2 人。
    const p2 = await registerAccount(server.app, 'P2');
    const p2Cookie = p2.cookie;
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${createdBody.roomCode}/join`,
      headers: { cookie: p2Cookie },
    });
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/seat`,
      headers: { cookie: p2Cookie },
      payload: { seat: 2 },
    });

    const dealt = await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/commands`,
      headers: { cookie: stCookie },
      payload: { id: randomUUID(), type: 'game.deal', payload: {} },
    });
    expect(dealt.statusCode).toBe(200);

    // 玩家：脱敏导出可用，且不含真实角色。
    const masked = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/review`,
      headers: { cookie: p1Cookie },
    });
    expect(masked.statusCode).toBe(200);
    const maskedBody = masked.json<{ ok: boolean; review: Record<string, unknown> }>();
    expect(maskedBody.review.reveal).toBe(false);
    const maskedJson = JSON.stringify(maskedBody.review);
    for (const key of ['trueRole', 'shownRole', 'trueRoleId', 'alignment', 'tokens']) {
      expect(maskedJson).not.toContain(`"${key}"`);
    }

    // 玩家：不能开启 reveal。
    const forbidden = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/review?reveal=1`,
      headers: { cookie: p1Cookie },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json<{ error: { code: string } }>().error.code).toBe('AUTH_FORBIDDEN');

    // 未入局用户（旁观）不能导出。
    const outsider = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/review`,
      headers: { cookie: (await registerAccount(server.app, 'OUT')).cookie },
    });
    expect(outsider.statusCode).toBe(403);

    // 说书人：reveal 导出带真实角色与完整事件载荷。
    const revealed = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/review?reveal=1`,
      headers: { cookie: stCookie },
    });
    expect(revealed.statusCode).toBe(200);
    const review = revealed.json<{
      review: {
        reveal: boolean;
        seats: Array<{ index: number; trueRole: { id: string } | null }>;
        entries: Array<{ type: string; masked: boolean; payload: Record<string, unknown> }>;
      };
    }>().review;
    expect(review.reveal).toBe(true);
    expect(review.seats[0]!.trueRole?.id).toBeTruthy();
    const assigned = review.entries.find((entry) => entry.type === 'RoleAssigned');
    expect(assigned?.masked).toBe(false);
    expect(assigned?.payload.trueRoleId).toBeTruthy();
  });
});

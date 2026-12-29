import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount } from './helpers/auth';
import { botRandom, decideBotCommand } from '../src/bots/driver';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let db: TestDatabase;
let server: BuiltServer;

beforeAll(async () => {
  db = await startTestDatabase(55444);
  process.env.ENABLE_TEST_BOTS = 'true';
  process.env.BOT_LATENCY = '0';
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
  delete process.env.ENABLE_TEST_BOTS;
  delete process.env.BOT_LATENCY;
});

let accountSeq = 0;

async function testGame(): Promise<{ gameId: string; roomCode: string; cookie: string }> {
  accountSeq += 1;
  const st = await registerAccount(server.app, `bot_st_${accountSeq}`);
  const created = await server.app.inject({
    method: 'POST',
    url: '/api/games',
    headers: { cookie: st.cookie },
    payload: { nickname: `bot_st_${accountSeq}`, isTest: true },
  });
  expect(created.statusCode).toBe(200);
  const body = created.json<{
    gameId: string;
    roomCode: string;
    view: { room: { isTest: boolean } };
  }>();
  expect(body.view.room.isTest).toBe(true);
  return { gameId: body.gameId, roomCode: body.roomCode, cookie: st.cookie };
}

describe('测试机器人（§2.16 三层开关）', () => {
  it('ENABLE_TEST_BOTS=false 时命令不可达', async () => {
    delete process.env.ENABLE_TEST_BOTS;
    const off = await buildServer({ pool: db.pool });
    await off.app.ready();
    try {
      const st = await registerAccount(off.app, 'bots_off_st');
      const created = await off.app.inject({
        method: 'POST',
        url: '/api/games',
        headers: { cookie: st.cookie },
        payload: { nickname: 'bots_off_st', isTest: true },
      });
      const body = created.json<{ gameId: string; view: { room: { isTest: boolean } } }>();
      // 第一层关闭：即使请求里写 isTest=true 也强制成正式局。
      expect(body.view.room.isTest).toBe(false);

      const denied = await off.app.inject({
        method: 'POST',
        url: `/api/games/${body.gameId}/commands`,
        headers: { cookie: st.cookie },
        payload: { id: crypto.randomUUID(), type: 'test.bot.add', payload: {} },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json<{ error: { code: string } }>().error.code).toBe('BOTS_DISABLED');
    } finally {
      await off.app.close();
      process.env.ENABLE_TEST_BOTS = 'true';
    }
  });

  it('说书人可补机器人，机器人出现在座位与投影里且恒在线', async () => {
    const game = await testGame();
    const added = await server.app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/commands`,
      headers: { cookie: game.cookie },
      payload: { id: crypto.randomUUID(), type: 'test.bot.add', payload: { seat: 2 } },
    });
    expect(added.statusCode).toBe(200);
    const view = added.json<{
      view: { seats: Array<{ index: number; isBot: boolean; connected: boolean }> };
    }>().view;
    const seat = view.seats.find((item) => item.index === 2);
    expect(seat).toMatchObject({ isBot: true, connected: true });

    const removed = await server.app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/commands`,
      headers: { cookie: game.cookie },
      payload: { id: crypto.randomUUID(), type: 'test.bot.remove', payload: { seat: 2 } },
    });
    expect(removed.statusCode).toBe(200);
    expect(
      removed
        .json<{ view: { seats: Array<{ index: number; isBot: boolean }> } }>()
        .view.seats.find((item) => item.index === 2)?.isBot,
    ).toBe(false);
  });

  it('机器人自动认领角色并按 seed 投票（走同一条命令通路）', async () => {
    const game = await testGame();
    const command = (cookie: string, type: string, payload: unknown = {}) =>
      server.app.inject({
        method: 'POST',
        url: `/api/games/${game.gameId}/commands`,
        headers: { cookie },
        payload: { id: crypto.randomUUID(), type, payload },
      });

    // 一名真人玩家 + 两名机器人，满足发牌人数。
    const guest = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { nickname: '真人甲' },
    });
    const guestCookie = cookieOf(guest.headers);
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${game.roomCode}/join`,
      headers: { cookie: guestCookie },
      payload: { nickname: '真人甲' },
    });
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/seat`,
      headers: { cookie: guestCookie },
      payload: { seat: 1 },
    });
    await command(game.cookie, 'test.bot.add', { seat: 2 });
    await command(game.cookie, 'test.bot.add', { seat: 3 });
    expect((await command(game.cookie, 'game.deal')).statusCode).toBe(200);

    // 机器人认领角色（RoleAcked 由 seat:2/seat:3 可见范围产生）。
    const acked = await waitFor(async () => {
      const rows = await db.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM events WHERE game_id = $1 AND type = 'RoleAcked'`,
        [game.gameId],
      );
      return (rows.rows[0]?.count ?? 0) >= 2;
    });
    expect(acked).toBe(true);

    // 推进到白天 → 真人提名 → 进入投票 → 机器人自动投票。
    for (let guard = 0; guard < 40; guard += 1) {
      const state = server.store.get(game.gameId);
      if (state?.phase === 'day') break;
      await command(game.cookie, 'phase.advance');
      await wait(5);
    }
    expect(server.store.get(game.gameId)?.phase).toBe('day');
    await command(guestCookie, 'nomination.make', { nominee: 2 });
    expect(server.store.get(game.gameId)?.phase).toBe('voting');

    const voted = await waitFor(async () => {
      const rows = await db.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count
           FROM events
          WHERE game_id = $1 AND type = 'VoteCast' AND actor_user_id LIKE 'bot:%'`,
        [game.gameId],
      );
      return (rows.rows[0]?.count ?? 0) >= 1;
    });
    expect(voted).toBe(true);
  });
});

describe('机器人决策的确定性（§2.16.3）', () => {
  it('同一 seed 得到同一决策，且不消耗亡灵票（默认）', () => {
    const first = botRandom('seed-1', 7, 3);
    const second = botRandom('seed-1', 7, 3);
    expect(first).toBe(second);
    expect(botRandom('seed-1', 7, 4)).not.toBe(first);

    const decide = (random: number, alive: boolean, useGhostVote: boolean) =>
      decideBotCommand({
        canAct: { vote: true },
        hasShownRole: true,
        ackPending: false,
        phase: 'voting',
        alive,
        useGhostVote,
        random,
      });

    expect(decide(0.1, true, false)).toMatchObject({ type: 'vote.cast', payload: { kind: 'for' } });
    expect(decide(0.9, true, false)).toMatchObject({
      type: 'vote.cast',
      payload: { kind: 'against' },
    });
    // 死人默认不投票（亡灵票不消耗）。
    expect(decide(0.1, false, false)).toBeNull();
    expect(decide(0.1, false, true)).toMatchObject({ type: 'vote.cast' });
    // 未发牌时什么都不做；发牌后任何阶段都先认领角色。
    expect(
      decideBotCommand({
        canAct: { vote: false },
        hasShownRole: false,
        ackPending: false,
        phase: 'lobby',
        alive: true,
        useGhostVote: false,
        random: 0.5,
      }),
    ).toBeNull();
    expect(
      decideBotCommand({
        canAct: { vote: true },
        hasShownRole: true,
        ackPending: true,
        phase: 'night',
        alive: true,
        useGhostVote: false,
        random: 0.5,
      }),
    ).toMatchObject({ type: 'role.ack' });
  });
});

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await wait(25);
  }
  return false;
}

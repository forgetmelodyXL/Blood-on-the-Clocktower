import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { GameSettings } from '@botc/contracts';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { registerAccount, type TestAccount } from './helpers/auth';

let db: TestDatabase;
let server: BuiltServer;
let st: TestAccount;

beforeAll(async () => {
  db = await startTestDatabase(55451);
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
  st = await registerAccount(server.app, 'hall_st');
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
});

/** 每个玩家都是真实账号：取消访客后不再有 `/api/session`。 */
async function player(nickname: string): Promise<TestAccount> {
  return registerAccount(server.app, nickname);
}

async function createRoom(
  app: FastifyInstance,
  st: TestAccount,
  settings?: Partial<GameSettings>,
  options: { isTest?: boolean } = {},
): Promise<{ gameId: string; roomCode: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/games',
    headers: { cookie: st.cookie },
    payload: { settings, isTest: options.isTest },
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ gameId: string; roomCode: string }>();
}

async function command(
  app: FastifyInstance,
  cookie: string,
  gameId: string,
  type: string,
  payload: unknown = {},
) {
  return app.inject({
    method: 'POST',
    url: `/api/games/${gameId}/commands`,
    headers: { cookie },
    payload: { id: randomUUID(), type, payload },
  });
}

async function join(
  app: FastifyInstance,
  roomId: string,
  options: { password?: string; as?: 'seat' | 'spectator' },
  cookie: string,
  remoteAddress?: string,
) {
  return app.inject({
    method: 'POST',
    url: `/api/rooms/${roomId}/join`,
    headers: { cookie },
    payload: { as: 'seat', ...options },
    ...(remoteAddress ? { remoteAddress } : {}),
  });
}

function errorCode(response: { json: <T>() => T }): string {
  return response.json<{ error: { code: string } }>().error.code;
}

function settingsOf(state: GameSettings, patch: Partial<GameSettings>): GameSettings {
  return { ...state, ...patch };
}

describe('大厅目录（§2.17.1）', () => {
  it('默认只列等待中/游戏中，status=all 才含已结束，且密码哈希不出现在响应里', async () => {
    const active = await createRoom(server.app, st);
    const finished = await createRoom(server.app, st);
    await command(server.app, st.cookie, finished.gameId, 'game.end');

    const listed = await server.app.inject({ method: 'GET', url: '/api/rooms?limit=50' });
    const body = listed.json<{
      rooms: Array<{ id: string; status: string; hasPassword: boolean }>;
    }>();
    expect(body.rooms.some((room) => room.id === active.gameId)).toBe(true);
    expect(body.rooms.some((room) => room.id === finished.gameId)).toBe(false);

    const all = await server.app.inject({ method: 'GET', url: '/api/rooms?status=all&limit=50' });
    const allBody = all.json<{ rooms: Array<{ id: string; status: string }> }>();
    expect(allBody.rooms.find((room) => room.id === finished.gameId)?.status).toBe('ended');

    // 详情/列表都不下发哈希或明文。
    const password = '1234';
    await server.app.inject({
      method: 'POST',
      url: `/api/rooms/${active.gameId}/password`,
      headers: { cookie: st.cookie },
      payload: { password },
    });
    const detail = await server.app.inject({ method: 'GET', url: `/api/rooms/${active.gameId}` });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json<{ room: { hasPassword: boolean; settings: unknown } }>();
    expect(detailBody.room.hasPassword).toBe(true);
    expect(detail.body).not.toContain('passwordHash');
    expect(detail.body).not.toContain('password_hash');
    expect(JSON.stringify(detailBody.room.settings)).not.toContain('password');

    // password=without 过滤掉有口令的房。
    const without = await server.app.inject({
      method: 'GET',
      url: '/api/rooms?password=without&limit=50',
    });
    expect(
      without
        .json<{ rooms: Array<{ id: string }> }>()
        .rooms.some((room) => room.id === active.gameId),
    ).toBe(false);
  });

  it('分页游标无重复无遗漏', async () => {
    for (let i = 0; i < 3; i += 1) await createRoom(server.app, st);
    const first = await server.app.inject({ method: 'GET', url: '/api/rooms?limit=1' });
    const firstBody = first.json<{ rooms: Array<{ id: string }>; nextCursor: string | null }>();
    expect(firstBody.rooms).toHaveLength(1);
    expect(firstBody.nextCursor).toBeTruthy();
    const second = await server.app.inject({
      method: 'GET',
      url: `/api/rooms?limit=50&cursor=${encodeURIComponent(firstBody.nextCursor!)}`,
    });
    const secondBody = second.json<{ rooms: Array<{ id: string }> }>();
    expect(secondBody.rooms.some((room) => room.id === firstBody.rooms[0]!.id)).toBe(false);
  });
  it('房间码深链：与详情同源，未知码 404，已结束也能解析', async () => {
    const room = await createRoom(server.app, st);
    const byCode = await server.app.inject({
      method: 'GET',
      url: `/api/rooms/by-code/${room.roomCode}`,
    });
    expect(byCode.statusCode).toBe(200);
    const body = byCode.json<{ room: { id: string; roomCode: string; settings: unknown } }>();
    expect(body.room.id).toBe(room.gameId);
    expect(body.room.roomCode).toBe(room.roomCode);
    expect(byCode.body).not.toContain('passwordHash');
    expect(byCode.body).not.toContain('password_hash');

    // 大小写不敏感：地址栏小写房间码同样能解析。
    const lower = await server.app.inject({
      method: 'GET',
      url: `/api/rooms/by-code/${room.roomCode.toLowerCase()}`,
    });
    expect(lower.statusCode).toBe(200);

    const missing = await server.app.inject({ method: 'GET', url: '/api/rooms/by-code/ZZZZZZ' });
    expect(missing.statusCode).toBe(404);
    expect(errorCode(missing)).toBe('ROOM_NOT_FOUND');

    expect((await command(server.app, st.cookie, room.gameId, 'game.end')).statusCode).toBe(200);
    const ended = await server.app.inject({
      method: 'GET',
      url: `/api/rooms/by-code/${room.roomCode}`,
    });
    expect(ended.statusCode).toBe(200);
    expect(ended.json<{ room: { status: string } }>().room.status).toBe('ended');
  });
});

describe('房间准入与口令（§2.17.3-2.17.5）', () => {
  it('无密码/密码缺失/密码错误/密码正确/房间不存在', async () => {
    const room = await createRoom(server.app, st);
    await server.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.gameId}/password`,
      headers: { cookie: st.cookie },
      payload: { password: '1234' },
    });
    const a = await player('A');

    const missing = await join(server.app, room.gameId, {}, a.cookie);
    expect(missing.statusCode).toBe(403);
    expect(errorCode(missing)).toBe('ROOM_PASSWORD_REQUIRED');

    const wrong = await join(server.app, room.gameId, { password: '0000' }, a.cookie);
    expect(wrong.statusCode).toBe(403);
    expect(errorCode(wrong)).toBe('ROOM_PASSWORD_INVALID');

    const right = await join(server.app, room.gameId, { password: '1234' }, a.cookie);
    expect(right.statusCode).toBe(200);
    expect(right.json<{ view: { room: { hasPassword: boolean } } }>().view.room.hasPassword).toBe(
      true,
    );

    // 取消访客：匿名加入直接 401，且不先暴露房间是否存在。
    const anonymous = await server.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.gameId}/join`,
      payload: { as: 'seat' },
    });
    expect(anonymous.statusCode).toBe(401);
    expect(errorCode(anonymous)).toBe('AUTH_REQUIRED');

    const ghost = await join(server.app, 'no-such-room', {}, (await player('Ghost')).cookie);
    expect(ghost.statusCode).toBe(404);
    expect(errorCode(ghost)).toBe('ROOM_NOT_FOUND');
  });

  it('错误口令按 (ip, 房间) 限频，但不锁房：换 IP 正确口令仍可进', async () => {
    const room = await createRoom(server.app, st);
    await server.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.gameId}/password`,
      headers: { cookie: st.cookie },
      payload: { password: 'abcd' },
    });
    const bad = await player('bad');
    const good = await player('good');

    for (let i = 0; i < 10; i += 1) {
      const attempt = await join(
        server.app,
        room.gameId,
        { password: 'zzzz' },
        bad.cookie,
        '10.9.9.9',
      );
      expect(errorCode(attempt)).toBe('ROOM_PASSWORD_INVALID');
    }
    const blocked = await join(
      server.app,
      room.gameId,
      { password: 'abcd' },
      bad.cookie,
      '10.9.9.9',
    );
    expect(blocked.statusCode).toBe(429);
    expect(errorCode(blocked)).toBe('RATE_LIMITED');

    // 不锁房：另一个 IP 用正确口令可以直接进入。
    const other = await join(
      server.app,
      room.gameId,
      { password: 'abcd' },
      good.cookie,
      '10.9.9.10',
    );
    expect(other.statusCode).toBe(200);
  });

  it('满员、开局后加入与幂等就座', async () => {
    const room = await createRoom(server.app, st, { maxPlayers: 5 }, { isTest: true });
    const players: TestAccount[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const account = await player(`S${i}`);
      const response = await join(server.app, room.gameId, {}, account.cookie);
      expect(response.statusCode).toBe(200);
      players.push(account);
    }
    const full = await join(server.app, room.gameId, {}, (await player('S6')).cookie);
    expect(full.statusCode).toBe(409);
    expect(errorCode(full)).toBe('ROOM_FULL');

    // 同账号重复加入 → 幂等返回原座位。
    const again = await join(server.app, room.gameId, {}, players[0]!.cookie);
    expect(again.statusCode).toBe(200);
    expect(again.json<{ alreadySeated?: boolean }>().alreadySeated).toBe(true);

    const dealt = await command(server.app, st.cookie, room.gameId, 'game.deal');
    expect(dealt.statusCode).toBe(200);
    const late = await join(server.app, room.gameId, {}, (await player('S7')).cookie);
    expect(late.statusCode).toBe(409);
    expect(errorCode(late)).toBe('ROOM_IN_PROGRESS');
    // 开局后仍可旁观。
    const watch = await join(
      server.app,
      room.gameId,
      { as: 'spectator' },
      (await player('W')).cookie,
    );
    expect(watch.statusCode).toBe(200);
  });

  it('人数上限低于已入座被拒（MAX_PLAYERS_BELOW_SEATED）', async () => {
    const room = await createRoom(server.app, st, { maxPlayers: 15 });
    for (let i = 1; i <= 6; i += 1) {
      const response = await join(server.app, room.gameId, {}, (await player(`C${i}`)).cookie);
      expect(response.statusCode).toBe(200);
    }
    const view = await server.app.inject({
      method: 'GET',
      url: `/api/games/${room.gameId}/view`,
      headers: { cookie: st.cookie },
    });
    const settings = view.json<{ view: { settings: GameSettings } }>().view.settings;
    const lowered = await command(server.app, st.cookie, room.gameId, 'game.settings.update', {
      settings: settingsOf(settings, { maxPlayers: 5 }),
    });
    expect(lowered.statusCode).toBe(409);
    expect(errorCode(lowered)).toBe('MAX_PLAYERS_BELOW_SEATED');

    const ok = await command(server.app, st.cookie, room.gameId, 'game.settings.update', {
      settings: settingsOf(settings, { maxPlayers: 6 }),
    });
    expect(ok.statusCode).toBe(200);
    expect(
      ok.json<{ view: { room: { maxPlayers: number; seated: number } } }>().view.room,
    ).toMatchObject({ maxPlayers: 6, seated: 6 });
  });
});

describe('换剧本与结束对局（§2.17 / 设计 §15）', () => {
  it('大厅可换剧本，开局后 SCRIPT_LOCKED；结束后加入返回 ROOM_NOT_FOUND', async () => {
    const room = await createRoom(server.app, st, undefined, { isTest: true });

    const switched = await server.app.inject({
      method: 'POST',
      url: `/api/games/${room.gameId}/script`,
      headers: { cookie: st.cookie },
      payload: { scriptId: 'tb' },
    });
    expect(switched.statusCode).toBe(200);

    for (let i = 1; i <= 2; i += 1) {
      const response = await join(server.app, room.gameId, {}, (await player(`D${i}`)).cookie);
      expect(response.statusCode).toBe(200);
    }
    expect((await command(server.app, st.cookie, room.gameId, 'game.deal')).statusCode).toBe(200);

    const locked = await server.app.inject({
      method: 'POST',
      url: `/api/games/${room.gameId}/script`,
      headers: { cookie: st.cookie },
      payload: { scriptId: 'tb' },
    });
    expect(locked.statusCode).toBe(409);
    expect(errorCode(locked)).toBe('SCRIPT_LOCKED');

    expect((await command(server.app, st.cookie, room.gameId, 'game.end')).statusCode).toBe(200);
    const gone = await join(server.app, room.gameId, {}, (await player('late')).cookie);
    expect(gone.statusCode).toBe(404);
    expect(errorCode(gone)).toBe('ROOM_NOT_FOUND');

    const all = await server.app.inject({ method: 'GET', url: '/api/rooms?status=all&limit=50' });
    expect(
      all
        .json<{ rooms: Array<{ id: string; status: string }> }>()
        .rooms.find((item) => item.id === room.gameId)?.status,
    ).toBe('ended');
  });

  it('说书人视野旁观：拿到 ST 形投影但命令全部拒绝', async () => {
    const room = await createRoom(
      server.app,
      st,
      { spectatorVision: 'storyteller' },
      { isTest: true },
    );
    for (let i = 1; i <= 2; i += 1) {
      expect(
        (await join(server.app, room.gameId, {}, (await player(`V${i}`)).cookie)).statusCode,
      ).toBe(200);
    }
    expect((await command(server.app, st.cookie, room.gameId, 'game.deal')).statusCode).toBe(200);

    const watcher = await player('watcher');
    const entered = await join(server.app, room.gameId, { as: 'spectator' }, watcher.cookie);
    expect(entered.statusCode).toBe(200);
    const view = entered.json<{ view: Record<string, unknown> }>().view;
    expect((view.room as { spectatorVision: string }).spectatorVision).toBe('storyteller');
    expect((view.me as { canAct: unknown }).canAct).toEqual({
      nominate: false,
      vote: false,
      whisper: false,
    });
    const seats = view.seats as Array<Record<string, unknown>>;
    expect(seats.length).toBeGreaterThan(0);
    expect('trueRole' in seats[0]!).toBe(true);
    expect(Array.isArray(view.nightQueue)).toBe(true);

    const denied = await command(server.app, watcher.cookie, room.gameId, 'phase.advance');
    expect(denied.statusCode).toBe(403);
    expect(errorCode(denied)).toBe('AUTH_FORBIDDEN');
    const deniedVote = await command(server.app, watcher.cookie, room.gameId, 'vote.cast');
    expect(errorCode(deniedVote)).toBe('AUTH_FORBIDDEN');
  });
});

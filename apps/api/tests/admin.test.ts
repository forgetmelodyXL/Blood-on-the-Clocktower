import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { io } from 'socket.io-client';
import { buildServer, type BuiltServer } from '../src/server';
import { AdminRepository } from '../src/db/admin';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount, TEST_PASSWORD, type TestAccount } from './helpers/auth';

let db: TestDatabase;
let server: BuiltServer;
let boss: TestAccount;
let alice: TestAccount;

async function promote(userId: string): Promise<void> {
  await db.pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [userId]);
}

/** 注册 → 提权 → 重新登录，拿到带 admin 角色的会话缓存。 */
async function registerAdmin(nickname: string): Promise<TestAccount> {
  const account = await registerAccount(server.app, nickname, { exactNickname: true });
  await promote(account.userId);
  await server.app.inject({
    method: 'POST',
    url: '/api/auth/logout',
    headers: { cookie: account.cookie },
  });
  const login = await server.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { identifier: account.username, password: TEST_PASSWORD },
  });
  expect(login.statusCode).toBe(200);
  return { ...account, cookie: cookieOf(login.headers) };
}

async function createGame(cookie: string): Promise<{ gameId: string; roomCode: string }> {
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/games',
    headers: { cookie },
    payload: {},
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ gameId: string; roomCode: string }>();
}

beforeAll(async () => {
  db = await startTestDatabase(55450);
  process.env.AUTH_REGISTER_RATE_LIMIT = '200';
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
  boss = await registerAdmin('boss');
  alice = await registerAccount(server.app, 'alice', {
    exactNickname: true,
    email: 'alice@example.com',
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
  delete process.env.AUTH_REGISTER_RATE_LIMIT;
});

describe('超级管理员与用户管理（§2.20 / D50~D52）', () => {
  it('非管理员访问 403，未登录 401', async () => {
    const forbidden = await server.app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: { cookie: alice.cookie },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json<{ error: { code: string } }>().error.code).toBe('ADMIN_REQUIRED');

    const anonymous = await server.app.inject({ method: 'GET', url: '/api/admin/users' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('列表只下发掩码邮箱与会话数，不含密码哈希/恢复码；搜索与状态筛选生效', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/admin/users?q=ali&status=active',
      headers: { cookie: boss.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      users: Array<Record<string, unknown>>;
      nextCursor: string | null;
    }>();
    const row = body.users.find((item) => item.nickname === 'alice');
    expect(row).toMatchObject({
      nickname: 'alice',
      emailMasked: 'a***@example.com',
      role: 'user',
      status: 'active',
      disabledReason: null,
      sessionCount: 1,
    });
    expect(JSON.stringify(row)).not.toContain('password');
    expect(JSON.stringify(row)).not.toContain('alice@example.com');

    const none = await server.app.inject({
      method: 'GET',
      url: '/api/admin/users?q=zzz',
      headers: { cookie: boss.cookie },
    });
    expect(none.json<{ users: unknown[] }>().users).toEqual([]);
  });

  it('禁用：登录与现有会话立即失效，审计写入 actor/target/reason，座位保留', async () => {
    const before = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: alice.cookie },
    });
    expect(before.statusCode).toBe(200);

    const invalid = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${alice.userId}/disable`,
      headers: { cookie: boss.cookie },
      payload: { reason: ' ' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json<{ error: { code: string } }>().error.code).toBe('INVALID_REASON');

    const tooLong = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${alice.userId}/disable`,
      headers: { cookie: boss.cookie },
      payload: { reason: '刷'.repeat(101) },
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json<{ error: { code: string } }>().error.code).toBe('INVALID_REASON');

    const disabled = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${alice.userId}/disable`,
      headers: { cookie: boss.cookie },
      payload: { reason: '恶意刷屏，经提醒仍继续' },
    });
    expect(disabled.statusCode).toBe(204);

    const me = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: alice.cookie },
    });
    expect(me.statusCode).toBe(401);
    // 会话已在禁用事务内删除；残留 cookie 要么被会话层判成 INVALID_CREDENTIALS，
    // 要么已无会话可查（AUTH_REQUIRED），两条路径都不得泄漏账号状态。
    expect(['INVALID_CREDENTIALS', 'AUTH_REQUIRED']).toContain(
      me.json<{ error: { code: string } }>().error.code,
    );

    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { identifier: alice.username, password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(401);
    expect(login.json<{ error: { code: string } }>().error.code).toBe('INVALID_CREDENTIALS');

    const sessions = await db.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
      [alice.userId],
    );
    expect(sessions.rows[0]?.count).toBe(0);

    const list = await server.app.inject({
      method: 'GET',
      url: '/api/admin/users?status=disabled',
      headers: { cookie: boss.cookie },
    });
    const row = list
      .json<{ users: Array<{ nickname: string; status: string; disabledReason: string | null }> }>()
      .users.find((item) => item.nickname === 'alice');
    expect(row).toMatchObject({
      status: 'disabled',
      disabledReason: '恶意刷屏，经提醒仍继续',
    });

    const audit = await server.app.inject({
      method: 'GET',
      url: '/api/admin/audit',
      headers: { cookie: boss.cookie },
    });
    const entry = audit
      .json<{
        entries: Array<{
          kind: string;
          actorNickname: string | null;
          targetNickname: string | null;
          reason: string | null;
        }>;
      }>()
      .entries.find((item) => item.kind === 'admin.user.disabled');
    expect(entry).toMatchObject({
      actorNickname: 'boss',
      targetNickname: 'alice',
      reason: '恶意刷屏，经提醒仍继续',
    });
  });

  it('启用只清禁用标记，不恢复旧会话；之后可重新登录', async () => {
    const enabled = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${alice.userId}/enable`,
      headers: { cookie: boss.cookie },
    });
    expect(enabled.statusCode).toBe(204);

    const oldSession = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: alice.cookie },
    });
    expect(oldSession.statusCode).toBe(401);

    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { identifier: alice.username, password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    alice = { ...alice, cookie: cookieOf(login.headers) };

    const list = await server.app.inject({
      method: 'GET',
      url: '/api/admin/users?q=alice',
      headers: { cookie: boss.cookie },
    });
    expect(
      list.json<{ users: Array<{ status: string; disabledReason: string | null }> }>().users[0],
    ).toMatchObject({ status: 'active', disabledReason: null });
  });

  it('强制下线：会话立即失效但账号状态不变', async () => {
    const beforeLogout = await db.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
      [alice.userId],
    );
    expect(beforeLogout.rows[0]?.count).toBe(1);

    const revoked = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${alice.userId}/logout`,
      headers: { cookie: boss.cookie },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json<{ revokedSessions: number }>().revokedSessions).toBe(1);

    const after = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: alice.cookie },
    });
    expect(after.statusCode).toBe(401);

    const status = await db.pool.query<{ disabled_at: Date | null }>(
      'SELECT disabled_at FROM users WHERE id = $1',
      [alice.userId],
    );
    expect(status.rows[0]?.disabled_at).toBeNull();

    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { identifier: alice.username, password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    alice = { ...alice, cookie: cookieOf(login.headers) };
  });

  it('禁用玩家不踢座：座位保留，只断开会话与连接', async () => {
    const seatSt = await registerAccount(server.app, 'seat_st');
    const player = await registerAccount(server.app, 'seat_player');
    const game = await createGame(seatSt.cookie);
    const join = await server.app.inject({
      method: 'POST',
      url: `/api/rooms/${game.gameId}/join`,
      headers: { cookie: player.cookie },
      payload: { as: 'seat' },
    });
    expect(join.statusCode).toBe(200);
    const seated = await db.pool.query(
      'SELECT idx FROM seats WHERE game_id = $1 AND user_id = $2',
      [game.gameId, player.userId],
    );
    expect(seated.rowCount).toBe(1);

    const disabled = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${player.userId}/disable`,
      headers: { cookie: boss.cookie },
      payload: { reason: '测试座位保留' },
    });
    expect(disabled.statusCode).toBe(204);

    const after = await db.pool.query('SELECT idx FROM seats WHERE game_id = $1 AND user_id = $2', [
      game.gameId,
      player.userId,
    ]);
    expect(after.rowCount).toBe(1);
  });

  it('不能操作自己（禁用/强制下线）', async () => {
    for (const action of ['disable', 'logout']) {
      const response = await server.app.inject({
        method: 'POST',
        url: `/api/admin/users/${boss.userId}/${action}`,
        headers: { cookie: boss.cookie },
        ...(action === 'disable' ? { payload: { reason: '试试' } } : {}),
      });
      expect(response.statusCode).toBe(409);
      expect(response.json<{ error: { code: string } }>().error.code).toBe(
        'SELF_ADMIN_ACTION_FORBIDDEN',
      );
    }
  });

  it('最后一个管理员不能被禁用（仓储层判定，含并发保护）', async () => {
    const repo = new AdminRepository(db.pool);
    const outcome = await repo.disable({
      actorId: alice.userId,
      targetId: boss.userId,
      reason: '测试',
      ip: null,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('LAST_ADMIN_REQUIRED');
  });

  it('说书人在进行中的对局里禁止禁用；等待中的房间随禁用结束', async () => {
    const stPlaying = await registerAccount(server.app, 'st_playing');
    const playing = await createGame(stPlaying.cookie);
    await db.pool.query("UPDATE games SET status = 'playing', phase = 'night' WHERE id = $1", [
      playing.gameId,
    ]);
    const rejected = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${stPlaying.userId}/disable`,
      headers: { cookie: boss.cookie },
      payload: { reason: '测试进行中' },
    });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json<{ error: { code: string } }>().error.code).toBe(
      'DISABLE_REQUIRES_GAME_END',
    );

    const stWaiting = await registerAccount(server.app, 'st_waiting');
    const waiting = await createGame(stWaiting.cookie);
    const disabled = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${stWaiting.userId}/disable`,
      headers: { cookie: boss.cookie },
      payload: { reason: '等待房间说书人' },
    });
    expect(disabled.statusCode).toBe(204);

    const room = await db.pool.query<{ status: string }>('SELECT status FROM games WHERE id = $1', [
      waiting.gameId,
    ]);
    expect(room.rows[0]?.status).toBe('ended');
    const ended = await db.pool.query<{ type: string }>(
      "SELECT type FROM events WHERE game_id = $1 AND type = 'GameEnded'",
      [waiting.gameId],
    );
    expect(ended.rowCount).toBe(1);
  });

  it('禁用即时断开在线 socket，并下发 ACCOUNT_DISABLED', async () => {
    const online = await registerAccount(server.app, 'socket_user');
    const address = await server.app.listen({ port: 0, host: '127.0.0.1' });
    const socket = io(address, {
      extraHeaders: { cookie: online.cookie },
      transports: ['websocket'],
      reconnection: false,
    });
    const reasons: string[] = [];
    socket.on('account.disabled', (payload: { reason: string }) => reasons.push(payload.reason));
    await new Promise<void>((resolve) => {
      socket.once('connect', () => resolve());
    });
    const disconnected = new Promise<void>((resolve) => {
      socket.once('disconnect', () => resolve());
    });

    const disabled = await server.app.inject({
      method: 'POST',
      url: `/api/admin/users/${online.userId}/disable`,
      headers: { cookie: boss.cookie },
      payload: { reason: '在线踢人测试' },
    });
    expect(disabled.statusCode).toBe(204);
    await disconnected;
    expect(reasons).toContain('ACCOUNT_DISABLED');
    socket.close();
  });
});

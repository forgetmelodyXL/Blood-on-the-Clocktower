import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount, TEST_PASSWORD } from './helpers/auth';
import { hashPassword, hashStats } from '../src/auth/password';
import { SessionService } from '../src/auth/session';
import { SessionRepository } from '../src/db/sessions';
import { isOriginAllowed, parseOrigins } from '../src/auth/origin';

let db: TestDatabase;
let server: BuiltServer;

// 注册限流（5/小时/IP）是真实规格，测试里一次要建多个账号，单独放宽后
// 由"限流"用例用默认额度验证；这里只改数额不改窗口。
beforeAll(async () => {
  db = await startTestDatabase(55443);
  process.env.AUTH_REGISTER_RATE_LIMIT = '200';
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
  delete process.env.AUTH_REGISTER_RATE_LIMIT;
});

function registerPayload(nickname: string, username: string, password = TEST_PASSWORD) {
  return { nickname, username, password };
}

function loginPayload(identifier: string, password = TEST_PASSWORD) {
  return { identifier, password };
}

describe('账号注册与登录（§2.15.11）', () => {
  it('注册只需昵称/用户名/密码；恢复码只出现一次，库里只存 argon2id 哈希', async () => {
    const account = await registerAccount(server.app, 'alice', {
      username: 'Alice_01',
      exactNickname: true,
    });
    expect(account.recoveryCode).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);

    const me = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: account.cookie },
    });
    const body = me.json<{
      user: { kind: string; nickname: string; username: string; email: string | null };
    }>();
    expect(body.user).toMatchObject({
      kind: 'account',
      nickname: 'alice',
      username: 'alice_01',
      email: null,
    });

    const row = await db.pool.query<{ password_hash: string; recovery_code_hash: string }>(
      'SELECT password_hash, recovery_code_hash FROM users WHERE lower(username) = $1',
      ['alice_01'],
    );
    expect(row.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    expect(row.rows[0]?.password_hash).not.toContain(TEST_PASSWORD);
    expect(row.rows[0]?.recovery_code_hash).toMatch(/^\$argon2id\$/);
  });

  it('昵称与用户名分别唯一：昵称大小写不敏感，用户名大小写不敏感', async () => {
    const first = await registerAccount(server.app, 'Unique_Nick', {
      username: 'unique_login',
      exactNickname: true,
    });
    const duplicateNickname = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: registerPayload('unique_nick', 'another_login'),
    });
    expect(duplicateNickname.statusCode).toBe(409);
    expect(duplicateNickname.json<{ error: { code: string } }>().error.code).toBe('NICKNAME_TAKEN');

    const duplicateUsername = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: registerPayload('另一个昵称', 'UNIQUE_LOGIN'),
    });
    expect(duplicateUsername.statusCode).toBe(409);
    expect(duplicateUsername.json<{ error: { code: string } }>().error.code).toBe('USERNAME_TAKEN');
    expect(first.username).toBe('unique_login');
  });

  it('用户名规则：格式、长度、保留词与弱密码', async () => {
    const invalid = [
      'ab', // 太短
      '1alice', // 不是字母开头
      'alice-01', // 非法符号
      'alice 01', // 空格
      'a'.repeat(21), // 太长
    ];
    for (const username of invalid) {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: registerPayload(`bad_${username.slice(0, 6)}`, username),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('INVALID_USERNAME');
    }

    const reserved = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: registerPayload('官方人员', 'Admin'),
    });
    expect(reserved.statusCode).toBe(400);
    expect(reserved.json<{ error: { code: string } }>().error.code).toBe('INVALID_USERNAME');

    const short = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: registerPayload('弱密码一', 'weak_one', 'short1'),
    });
    expect(short.statusCode).toBe(400);
    expect(short.json<{ error: { code: string } }>().error.code).toBe('WEAK_PASSWORD');

    const noDigit = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: registerPayload('弱密码二', 'weak_two', 'onlylettershere'),
    });
    expect(noDigit.statusCode).toBe(400);
    expect(noDigit.json<{ error: { code: string } }>().error.code).toBe('WEAK_PASSWORD');

    const containsName = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: registerPayload('弱密码三', 'weak_three', 'weak_three-pass-1'),
    });
    expect(containsName.statusCode).toBe(400);
    expect(containsName.json<{ error: { code: string } }>().error.code).toBe('WEAK_PASSWORD');
  });

  it('用户名大小写不敏感可用于登录；绑定邮箱后才支持邮箱登录', async () => {
    const account = await registerAccount(server.app, '登录名', {
      username: 'Login_Case',
      exactNickname: true,
    });
    const byUsername = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload('  LOGIN_CASE '),
    });
    expect(byUsername.statusCode).toBe(200);
    expect(byUsername.json<{ user: { username: string } }>().user.username).toBe('login_case');

    const beforeBind = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload('login-case@example.com'),
    });
    expect(beforeBind.statusCode).toBe(401);

    const bound = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie: account.cookie },
      payload: { email: 'Login-Case@Example.COM', currentPassword: TEST_PASSWORD },
    });
    expect(bound.statusCode).toBe(200);
    expect(bound.json<{ user: { email: string } }>().user.email).toBe('l***@example.com');

    const byEmail = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload('LOGIN-CASE@example.com'),
    });
    expect(byEmail.statusCode).toBe(200);
  });

  it('不存在账号与密码错误返回同一个码，且都跑了一次真实哈希', async () => {
    const before = hashStats.verified;
    const missing = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload('nobody_here', 'whatever-1234'),
    });
    const wrong = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload('alice_01', 'wrong-password-1'),
    });
    expect(missing.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('INVALID_CREDENTIALS');
    expect(missing.body).toBe(wrong.body);
    // 两条路径各一次校验（不存在账号走 dummy 哈希）。
    expect(hashStats.verified - before).toBe(2);
  });

  it('连续 5 次失败后锁定，锁定期间密码正确也返回同一错误码', async () => {
    const bob = await registerAccount(server.app, 'bob');
    for (let i = 0; i < 5; i += 1) {
      await server.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: loginPayload(bob.username, `bad-password-${i}`),
      });
    }
    const locked = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(bob.username),
    });
    expect(locked.statusCode).toBe(401);
    expect(locked.json<{ error: { code: string } }>().error.code).toBe('INVALID_CREDENTIALS');

    const row = await db.pool.query<{ locked_until: Date | null }>(
      'SELECT locked_until FROM users WHERE lower(username) = $1',
      [bob.username],
    );
    expect(row.rows[0]?.locked_until).not.toBeNull();

    // 解除锁定后才能登录（模拟 15 分钟过去）。
    await db.pool.query('UPDATE users SET locked_until = NULL WHERE lower(username) = $1', [
      bob.username,
    ]);
    const ok = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(bob.username),
    });
    expect(ok.statusCode).toBe(200);
  });

  it('登出使当前会话失效；logout-all 清空多设备', async () => {
    const account = await registerAccount(server.app, 'carol');
    const second = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(account.username),
    });
    const secondCookie = cookieOf(second.headers);

    await server.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: account.cookie },
    });
    const afterLogout = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: account.cookie },
    });
    expect(afterLogout.statusCode).toBe(401);

    await server.app.inject({
      method: 'POST',
      url: '/api/auth/logout-all',
      headers: { cookie: secondCookie },
    });
    const afterAll = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: secondCookie },
    });
    expect(afterAll.statusCode).toBe(401);
  });

  it('恢复码改密：可用用户名找回，旧会话全失效、恢复码轮换、旧码不可再用', async () => {
    const account = await registerAccount(server.app, 'dave');
    const recovered = await server.app.inject({
      method: 'POST',
      url: '/api/auth/recover',
      payload: {
        identifier: account.username.toUpperCase(),
        recoveryCode: account.recoveryCode,
        password: 'brand-new-pass-1',
      },
    });
    expect(recovered.statusCode).toBe(200);
    const nextCode = recovered.json<{ recoveryCode: string }>().recoveryCode;
    expect(nextCode).not.toBe(account.recoveryCode);

    const oldSession = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: account.cookie },
    });
    expect(oldSession.statusCode).toBe(401);

    const reuse = await server.app.inject({
      method: 'POST',
      url: '/api/auth/recover',
      payload: {
        identifier: account.username,
        recoveryCode: account.recoveryCode,
        password: 'another-pass-123',
      },
    });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json<{ error: { code: string } }>().error.code).toBe('RECOVERY_CODE_INVALID');

    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(account.username, 'brand-new-pass-1'),
    });
    expect(login.statusCode).toBe(200);
  });
});

describe('取消访客（D29 修订）', () => {
  it('/api/session 与 /api/auth/upgrade 已移除；匿名建房/入座/旁观一律 401', async () => {
    const session = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { nickname: '游客甲' },
    });
    expect(session.statusCode).toBe(404);

    const upgrade = await server.app.inject({
      method: 'POST',
      url: '/api/auth/upgrade',
      payload: registerPayload('游客甲', 'guest_up'),
    });
    expect(upgrade.statusCode).toBe(404);

    const create = await server.app.inject({ method: 'POST', url: '/api/games', payload: {} });
    expect(create.statusCode).toBe(401);
    expect(create.json<{ error: { code: string } }>().error.code).toBe('AUTH_REQUIRED');

    const host = await registerAccount(server.app, 'guestless_host');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: host.cookie },
      payload: {},
    });
    const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

    for (const as of ['seat', 'spectator'] as const) {
      const anonymous = await server.app.inject({
        method: 'POST',
        url: `/api/rooms/${gameId}/join`,
        payload: { as },
      });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.json<{ error: { code: string } }>().error.code).toBe('AUTH_REQUIRED');
    }

    const byCode = await server.app.inject({
      method: 'POST',
      url: `/api/games/${roomCode}/join`,
    });
    expect(byCode.statusCode).toBe(401);
  });

  it('已有 guest 历史数据保留：说书人仍能在座位与日志里看到旧游客昵称', async () => {
    const st = await registerAccount(server.app, 'legacy_guest_st');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: {},
    });
    const { gameId } = created.json<{ gameId: string }>();

    await db.pool.query(
      `INSERT INTO users (id, nickname, kind) VALUES ('legacy-guest-1', '老游客', 'guest')`,
    );
    await db.pool.query(
      `INSERT INTO seats (game_id, idx, user_id, nickname, alive, ghost_vote_used, alignment)
       VALUES ($1, 1, 'legacy-guest-1', '老游客', true, false, 'good')
       ON CONFLICT (game_id, idx) DO UPDATE
         SET user_id = EXCLUDED.user_id, nickname = EXCLUDED.nickname`,
      [gameId],
    );
    // 对局状态由事件回放恢复：补一条旧游客就座事件，模拟历史数据。
    await db.pool.query(
      `INSERT INTO events (game_id, seq, type, payload, actor_user_id, visibility, at)
       SELECT $1, COALESCE(MAX(seq), 0) + 1, 'SeatTaken',
              '{"seat":1,"nickname":"老游客"}'::jsonb, 'legacy-guest-1', 'public', $2
         FROM events WHERE game_id = $1`,
      [gameId, Date.now()],
    );

    // 新进程/新实例从库里恢复，确认历史数据仍按原样投影给说书人。
    const reloaded = await buildServer({ pool: db.pool });
    await reloaded.app.ready();
    try {
      const view = await reloaded.app.inject({
        method: 'GET',
        url: `/api/games/${gameId}/view`,
        headers: { cookie: st.cookie },
      });
      expect(view.statusCode).toBe(200);
      const seat = view
        .json<{ view: { seats: Array<{ index: number; nickname: string | null }> } }>()
        .view.seats.find((item) => item.index === 1);
      expect(seat?.nickname).toBe('老游客');

      const log = await reloaded.app.inject({
        method: 'GET',
        url: `/api/games/${gameId}/log?limit=50`,
        headers: { cookie: st.cookie },
      });
      expect(log.statusCode).toBe(200);
      expect(
        log.json<{ seats: Array<{ seat: number; nickname: string }> }>().seats[0]?.nickname,
      ).toBe('老游客');

      // 旧游客会话（即便库里还在）也不再算登录态。
      const issued = await new SessionService(new SessionRepository(db.pool)).issueSession(
        'legacy-guest-1',
      );
      const guestSession = await reloaded.app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: `botc_sid=${issued.token}` },
      });
      expect(guestSession.statusCode).toBe(401);
    } finally {
      await reloaded.app.close();
    }
  });
});

describe('玩家主页与设备（§2.15.13）', () => {
  it('用户名只读；昵称可改且旧昵称释放；邮箱仍需走绑定接口', async () => {
    const first = await registerAccount(server.app, 'profile_a', {
      username: 'profile_a_login',
    });
    const second = await registerAccount(server.app, 'profile_b');

    const withEmail = await server.app.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: { cookie: first.cookie },
      payload: { nickname: 'profile_a2', email: 'hijack@example.com' },
    });
    expect(withEmail.statusCode).toBe(400);
    expect(withEmail.json<{ error: { code: string } }>().error.code).toBe('UNKNOWN_FIELD');

    const withUsername = await server.app.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: { cookie: first.cookie },
      payload: { username: 'renamed_login' },
    });
    expect(withUsername.statusCode).toBe(400);
    expect(withUsername.json<{ error: { code: string } }>().error.code).toBe('UNKNOWN_FIELD');

    const duplicate = await server.app.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: { cookie: second.cookie },
      payload: { nickname: first.nickname },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json<{ error: { code: string } }>().error.code).toBe('NICKNAME_TAKEN');

    const renamed = await server.app.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: { cookie: first.cookie },
      payload: { nickname: 'profile_a2' },
    });
    expect(renamed.statusCode).toBe(200);
    const renamedBody = renamed.json<{ user: { nickname: string; username: string } }>();
    expect(renamedBody.user.nickname).toBe('profile_a2');
    expect(renamedBody.user.username).toBe('profile_a_login');

    // 旧昵称释放后可以被新账号注册（用户名不同）。
    const reuse = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: registerPayload(first.nickname, 'profile_a_login_2'),
    });
    expect(reuse.statusCode).toBe(200);
  });

  it('绑定邮箱：错密码 401、格式错误 400、重复 409、成功后不可自行换绑', async () => {
    const owner = await registerAccount(server.app, 'bind_owner');
    const other = await registerAccount(server.app, 'bind_other', {
      email: 'taken@example.com',
    });

    const invalid = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie: owner.cookie },
      payload: { email: 'not-an-email', currentPassword: TEST_PASSWORD },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json<{ error: { code: string } }>().error.code).toBe('INVALID_EMAIL');

    const wrongPassword = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie: owner.cookie },
      payload: { email: 'owner@example.com', currentPassword: 'not-my-password' },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json<{ error: { code: string } }>().error.code).toBe(
      'INVALID_CREDENTIALS',
    );

    const taken = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie: owner.cookie },
      payload: { email: 'TAKEN@example.com', currentPassword: TEST_PASSWORD },
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.json<{ error: { code: string } }>().error.code).toBe('EMAIL_TAKEN');

    const bound = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie: owner.cookie },
      payload: { email: 'Owner@Example.com', currentPassword: TEST_PASSWORD },
    });
    expect(bound.statusCode).toBe(200);
    expect(bound.json<{ user: { email: string } }>().user.email).toBe('o***@example.com');

    const again = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie: owner.cookie },
      payload: { email: 'another@example.com', currentPassword: TEST_PASSWORD },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string } }>().error.code).toBe('EMAIL_ALREADY_BOUND');
    expect(other.email).toBe('taken@example.com');
  });

  it('改密保留当前会话、作废其他设备；新密码不能包含用户名', async () => {
    const account = await registerAccount(server.app, 'pwd_user', {
      username: 'pwd_user_login',
    });
    const second = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(account.username),
    });
    const secondCookie = cookieOf(second.headers);

    const weak = await server.app.inject({
      method: 'POST',
      url: '/api/me/password',
      headers: { cookie: account.cookie },
      payload: { currentPassword: TEST_PASSWORD, newPassword: 'pwd_user_login-1' },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json<{ error: { code: string } }>().error.code).toBe('WEAK_PASSWORD');

    const changed = await server.app.inject({
      method: 'POST',
      url: '/api/me/password',
      headers: { cookie: account.cookie },
      payload: { currentPassword: TEST_PASSWORD, newPassword: 'new-password-77' },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json<{ revoked: number }>().revoked).toBeGreaterThanOrEqual(1);

    const stillMe = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: account.cookie },
    });
    expect(stillMe.statusCode).toBe(200);

    const kicked = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: secondCookie },
    });
    expect(kicked.statusCode).toBe(401);

    const oldPassword = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(account.username, TEST_PASSWORD),
    });
    expect(oldPassword.statusCode).toBe(401);
    const newPassword = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(account.username, 'new-password-77'),
    });
    expect(newPassword.statusCode).toBe(200);
  });

  it('当前密码错误时拒绝改密', async () => {
    const account = await registerAccount(server.app, 'pwd_wrong');
    const changed = await server.app.inject({
      method: 'POST',
      url: '/api/me/password',
      headers: { cookie: account.cookie },
      payload: { currentPassword: 'not-the-password', newPassword: 'new-password-88' },
    });
    expect(changed.statusCode).toBe(401);
    expect(changed.json<{ error: { code: string } }>().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('设备列表只回标签/活跃时间；可退出其他设备并保留当前会话', async () => {
    const account = await registerAccount(server.app, 'device_user');
    const second = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' },
      payload: loginPayload(account.username),
    });
    const secondCookie = cookieOf(second.headers);

    const list = await server.app.inject({
      method: 'GET',
      url: '/api/me/sessions',
      headers: { cookie: account.cookie },
    });
    expect(list.statusCode).toBe(200);
    const sessions = list.json<{
      sessions: Array<{
        id: string;
        uaLabel: string;
        city: string | null;
        lastActiveAt: number;
        current: boolean;
      }>;
    }>().sessions;
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((session) => session.current)).toHaveLength(1);
    expect(sessions.every((session) => !('token' in session) && !('ip' in session))).toBe(true);
    expect(sessions.some((session) => session.uaLabel.includes('Chrome'))).toBe(true);

    const target = sessions.find((session) => !session.current);
    expect(target).toBeTruthy();
    const removed = await server.app.inject({
      method: 'DELETE',
      url: `/api/me/sessions/${target!.id}`,
      headers: { cookie: account.cookie },
    });
    expect(removed.statusCode).toBe(200);

    const kicked = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: secondCookie },
    });
    expect(kicked.statusCode).toBe(401);

    // 不能删当前会话（避免把"退出登录"和"设备下线"混在一起）。
    const current = sessions.find((session) => session.current)!;
    const denied = await server.app.inject({
      method: 'DELETE',
      url: `/api/me/sessions/${current.id}`,
      headers: { cookie: account.cookie },
    });
    expect(denied.statusCode).toBe(400);
  });

  it('logout-others 一次清空其他设备，当前设备仍可用', async () => {
    const account = await registerAccount(server.app, 'other_user');
    const second = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: loginPayload(account.username),
    });
    const secondCookie = cookieOf(second.headers);

    const result = await server.app.inject({
      method: 'POST',
      url: '/api/auth/logout-others',
      headers: { cookie: account.cookie },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json<{ revoked: number }>().revoked).toBeGreaterThanOrEqual(1);

    const stillMe = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: account.cookie },
    });
    expect(stillMe.statusCode).toBe(200);
    const kicked = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: secondCookie },
    });
    expect(kicked.statusCode).toBe(401);
  });
});

describe('老账号兼容（0007 迁移后的登录面）', () => {
  it('旧账号保留昵称/邮箱/用户名，可用用户名或原邮箱登录；已有邮箱不可再绑', async () => {
    const passwordHash = await hashPassword('legacy-pass-1');
    await db.pool.query(
      `INSERT INTO users (id, nickname, kind, username, email, password_hash)
       VALUES ('legacy-user-1', '旧玩家', 'account', 'old_user', 'old.user@example.com', $1)`,
      [passwordHash],
    );

    for (const [index, identifier] of ['old_user', 'OLD.USER@example.com'].entries()) {
      const login = await server.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: `10.8.1.${index + 1}`,
        payload: loginPayload(identifier, 'legacy-pass-1'),
      });
      expect(login.statusCode).toBe(200);
      const body = login.json<{ user: { nickname: string; username: string; email: string } }>();
      expect(body.user).toMatchObject({
        nickname: '旧玩家',
        username: 'old_user',
        email: 'o***@example.com',
      });
    }

    const cookie = cookieOf(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: '10.8.1.3',
          payload: loginPayload('old_user', 'legacy-pass-1'),
        })
      ).headers,
    );
    const again = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie },
      payload: { email: 'another@example.com', currentPassword: 'legacy-pass-1' },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string } }>().error.code).toBe('EMAIL_ALREADY_BOUND');
  });

  it('没有邮箱的旧账号：登录后可在主页用当前密码绑定，随后可用邮箱登录', async () => {
    const passwordHash = await hashPassword('legacy-pass-2');
    await db.pool.query(
      `INSERT INTO users (id, nickname, kind, username, password_hash)
       VALUES ('legacy-user-2', '旧玩家二', 'account', 'old_user_2', $1)`,
      [passwordHash],
    );

    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '10.8.2.1',
      payload: loginPayload('old_user_2', 'legacy-pass-2'),
    });
    expect(login.statusCode).toBe(200);
    const cookie = cookieOf(login.headers);

    const withoutPassword = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie },
      payload: { email: 'legacy2@example.com' },
    });
    expect(withoutPassword.statusCode).toBe(400);

    const bound = await server.app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie },
      payload: { email: 'Legacy2@Example.COM', currentPassword: 'legacy-pass-2' },
    });
    expect(bound.statusCode).toBe(200);
    expect(bound.json<{ user: { email: string } }>().user.email).toBe('l***@example.com');

    const emailLogin = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '10.8.2.2',
      payload: loginPayload('LEGACY2@example.com', 'legacy-pass-2'),
    });
    expect(emailLogin.statusCode).toBe(200);
  });
});

describe('Origin 与 CSRF（§2.15.6）', () => {
  it('Origin 判定：未配置放行，配置后缺失与跨站都拒绝', () => {
    expect(isOriginAllowed(undefined, [])).toBe(true);
    const origins = parseOrigins('https://botc.example, https://www.botc.example');
    expect(origins).toHaveLength(2);
    expect(isOriginAllowed('https://botc.example', origins)).toBe(true);
    expect(isOriginAllowed(undefined, origins)).toBe(false);
    expect(isOriginAllowed('https://evil.example', origins)).toBe(false);
  });

  it('配置 PUBLIC_ORIGIN 后，非 GET 请求缺 Origin / 跨站 Origin 被拒', async () => {
    const previous = process.env.PUBLIC_ORIGIN;
    process.env.PUBLIC_ORIGIN = 'https://botc.example';
    const guarded = await buildServer({ pool: db.pool });
    await guarded.app.ready();
    try {
      const missing = await guarded.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: loginPayload('alice_01'),
      });
      expect(missing.statusCode).toBe(403);

      const crossSite = await guarded.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: 'https://evil.example' },
        payload: loginPayload('alice_01'),
      });
      expect(crossSite.statusCode).toBe(403);

      const sameOrigin = await guarded.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: 'https://botc.example' },
        payload: loginPayload('alice_01'),
      });
      expect(sameOrigin.statusCode).toBe(200);
      // 认证响应不缓存。
      expect(sameOrigin.headers['cache-control']).toBe('no-store');
    } finally {
      await guarded.app.close();
      if (previous === undefined) delete process.env.PUBLIC_ORIGIN;
      else process.env.PUBLIC_ORIGIN = previous;
    }
  });
});

describe('注册开关与限流（D27）', () => {
  it('invite 模式下无邀请码被拒，带正确邀请码可注册', async () => {
    const previousMode = process.env.AUTH_REGISTRATION_MODE;
    const previousCode = process.env.AUTH_INVITE_CODE;
    process.env.AUTH_REGISTRATION_MODE = 'invite';
    process.env.AUTH_INVITE_CODE = 'let-me-in';
    const app = await buildServer({ pool: db.pool });
    await app.app.ready();
    try {
      const denied = await app.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: registerPayload('invited_no', 'invited_no'),
      });
      expect(denied.statusCode).toBe(403);

      const allowed = await app.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { ...registerPayload('invited_yes', 'invited_yes'), inviteCode: 'let-me-in' },
      });
      expect(allowed.statusCode).toBe(200);
    } finally {
      await app.app.close();
      if (previousMode === undefined) delete process.env.AUTH_REGISTRATION_MODE;
      else process.env.AUTH_REGISTRATION_MODE = previousMode;
      if (previousCode === undefined) delete process.env.AUTH_INVITE_CODE;
      else process.env.AUTH_INVITE_CODE = previousCode;
    }
  });

  it('同一 IP 注册超过 5 次/小时返回 RATE_LIMITED', async () => {
    delete process.env.AUTH_REGISTER_RATE_LIMIT;
    const app = await buildServer({ pool: db.pool });
    await app.app.ready();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 7; i += 1) {
        const response = await app.app.inject({
          method: 'POST',
          url: '/api/auth/register',
          payload: registerPayload(`burst_${i}`, `burst_${i}`),
        });
        statuses.push(response.statusCode);
      }
      expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
      expect(statuses.slice(5)).toEqual([429, 429]);
    } finally {
      await app.app.close();
      process.env.AUTH_REGISTER_RATE_LIMIT = '200';
    }
  });
});

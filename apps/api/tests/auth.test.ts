import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount, TEST_PASSWORD } from './helpers/auth';
import { hashStats } from '../src/auth/password';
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

const api = (path: string) => `http://localhost${path}`;

describe('账号注册与登录（§2.15.11）', () => {
  it('注册返回一次性恢复码，库里只存 argon2id 哈希', async () => {
    const account = await registerAccount(server.app, 'alice');
    expect(account.recoveryCode).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);

    const me = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: account.cookie },
    });
    expect(me.json<{ user: { kind: string; username: string } }>().user).toMatchObject({
      kind: 'account',
      username: 'alice',
    });

    const row = await db.pool.query<{ password_hash: string; recovery_code_hash: string }>(
      'SELECT password_hash, recovery_code_hash FROM users WHERE lower(username) = $1',
      ['alice'],
    );
    expect(row.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    expect(row.rows[0]?.password_hash).not.toContain(TEST_PASSWORD);
    expect(row.rows[0]?.recovery_code_hash).toMatch(/^\$argon2id\$/);
  });

  it('登录名重复（大小写不敏感）与弱密码被拒', async () => {
    const duplicate = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'ALICE', password: TEST_PASSWORD },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json<{ error: { code: string } }>().error.code).toBe('USERNAME_TAKEN');

    const weak = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'weak_user', password: '123456' },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json<{ error: { code: string } }>().error.code).toBe('WEAK_PASSWORD');
  });

  it('不存在用户与密码错误返回同一个码，且都跑了一次真实哈希', async () => {
    const before = hashStats.verified;
    const missing = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'nobody_here', password: 'whatever-1234' },
    });
    const wrong = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'wrong-password-1' },
    });
    expect(missing.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('INVALID_CREDENTIALS');
    expect(missing.body).toBe(wrong.body);
    // 两条路径各一次校验（不存在用户走 dummy 哈希）。
    expect(hashStats.verified - before).toBe(2);
  });

  it('连续 5 次失败后锁定，锁定期间密码正确也返回同一错误码', async () => {
    await registerAccount(server.app, 'bob');
    for (let i = 0; i < 5; i += 1) {
      await server.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'bob', password: `bad-password-${i}` },
      });
    }
    const locked = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: TEST_PASSWORD },
    });
    expect(locked.statusCode).toBe(401);
    expect(locked.json<{ error: { code: string } }>().error.code).toBe('INVALID_CREDENTIALS');

    const row = await db.pool.query<{ locked_until: Date | null }>(
      'SELECT locked_until FROM users WHERE lower(username) = $1',
      ['bob'],
    );
    expect(row.rows[0]?.locked_until).not.toBeNull();

    // 解除锁定后才能登录（模拟 15 分钟过去）。
    await db.pool.query('UPDATE users SET locked_until = NULL WHERE lower(username) = $1', ['bob']);
    const ok = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: TEST_PASSWORD },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('登出使当前会话失效；logout-all 清空多设备', async () => {
    const account = await registerAccount(server.app, 'carol');
    const second = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'carol', password: TEST_PASSWORD },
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

  it('恢复码改密：旧会话全失效、恢复码轮换、旧恢复码不可再用', async () => {
    const account = await registerAccount(server.app, 'dave');
    const recovered = await server.app.inject({
      method: 'POST',
      url: '/api/auth/recover',
      payload: {
        username: 'dave',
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
        username: 'dave',
        recoveryCode: account.recoveryCode,
        password: 'another-pass-123',
      },
    });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json<{ error: { code: string } }>().error.code).toBe('RECOVERY_CODE_INVALID');

    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'dave', password: 'brand-new-pass-1' },
    });
    expect(login.statusCode).toBe(200);
  });

  it('游客不能建房；升级后座位与历史保留，旧会话作废', async () => {
    const guest = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { nickname: '游客甲' },
    });
    const guestCookie = cookieOf(guest.headers);

    const denied = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: guestCookie },
      payload: { nickname: '游客甲' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json<{ error: { code: string } }>().error.code).toBe('AUTH_FORBIDDEN');

    // 游客可以加入别人的房间并占座（游客保留的玩法）。
    const host = await registerAccount(server.app, 'host_erin');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: host.cookie },
      payload: { nickname: 'host_erin' },
    });
    const { roomCode, gameId } = created.json<{ roomCode: string; gameId: string }>();
    const joined = await server.app.inject({
      method: 'POST',
      url: `/api/games/${roomCode}/join`,
      headers: { cookie: guestCookie },
      payload: { nickname: '游客甲' },
    });
    expect(joined.statusCode).toBe(200);
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/seat`,
      headers: { cookie: guestCookie },
      payload: { seat: 1 },
    });
    const seated = await db.pool.query<{ user_id: string | null }>(
      'SELECT user_id FROM seats WHERE game_id = $1 AND idx = 1',
      [gameId],
    );
    const guestUserId = seated.rows[0]?.user_id;
    expect(guestUserId).toBeTruthy();

    const upgraded = await server.app.inject({
      method: 'POST',
      url: '/api/auth/upgrade',
      headers: { cookie: guestCookie },
      payload: { username: 'guest_upgraded', password: 'guest-new-pass-1' },
    });
    expect(upgraded.statusCode).toBe(200);
    const upgradedCookie = cookieOf(upgraded.headers);
    expect(upgradedCookie).not.toBe(guestCookie);

    // 同一行升级：座位引用与历史对局都还在。
    const after = await db.pool.query<{ user_id: string | null }>(
      'SELECT user_id FROM seats WHERE game_id = $1 AND idx = 1',
      [gameId],
    );
    expect(after.rows[0]?.user_id).toBe(guestUserId);
    const me = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: upgradedCookie },
    });
    expect(me.json<{ user: { kind: string } }>().user.kind).toBe('account');

    const oldSession = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: guestCookie },
    });
    expect(oldSession.statusCode).toBe(401);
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
        payload: { username: 'alice', password: TEST_PASSWORD },
      });
      expect(missing.statusCode).toBe(403);

      const crossSite = await guarded.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: 'https://evil.example' },
        payload: { username: 'alice', password: TEST_PASSWORD },
      });
      expect(crossSite.statusCode).toBe(403);

      const sameOrigin = await guarded.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: 'https://botc.example' },
        payload: { username: 'alice', password: TEST_PASSWORD },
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
        payload: { username: 'invited_no', password: TEST_PASSWORD },
      });
      expect(denied.statusCode).toBe(403);

      const allowed = await app.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username: 'invited_yes', password: TEST_PASSWORD, inviteCode: 'let-me-in' },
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
          payload: { username: `burst_${i}`, password: TEST_PASSWORD },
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

void api;

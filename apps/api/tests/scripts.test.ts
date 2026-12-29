import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount } from './helpers/auth';

const fixture = JSON.parse(
  readFileSync(
    new URL('../../../packages/content/tests/fixtures/dark-tide.json', import.meta.url),
    'utf8',
  ),
) as Array<Record<string, unknown>>;
const fixtureText = JSON.stringify(fixture);

let db: TestDatabase;
let server: BuiltServer;
let st: Awaited<ReturnType<typeof registerAccount>>;
let st2: Awaited<ReturnType<typeof registerAccount>>;

beforeAll(async () => {
  db = await startTestDatabase(55446);
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
  // 注册接口按 IP 限流（5 次/小时），测试内只建两个固定账号复用。
  st = await registerAccount(server.app, 'm10_st_a');
  st2 = await registerAccount(server.app, 'm10_st_b');
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
});

async function guest(nickname: string): Promise<string> {
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/session',
    payload: { nickname },
  });
  return cookieOf(response.headers);
}

async function importScript(cookie: string, json: string, share = false) {
  return server.app.inject({
    method: 'POST',
    url: '/api/scripts/import',
    headers: { cookie },
    payload: { json, share },
  });
}

async function listScripts(cookie: string) {
  return server.app.inject({ method: 'GET', url: '/api/scripts', headers: { cookie } });
}

async function createRoom(cookie: string, scriptId?: string) {
  return server.app.inject({
    method: 'POST',
    url: '/api/games',
    headers: { cookie },
    payload: { nickname: 'ST', ...(scriptId ? { scriptId } : {}) },
  });
}

async function seatTwo(gameId: string, roomCode: string): Promise<void> {
  for (const seat of [1, 2]) {
    const cookie = await guest(`m10_p${seat}_${Math.random().toString(36).slice(2, 5)}`);
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${roomCode}/join`,
      headers: { cookie },
      payload: { nickname: `P${seat}` },
    });
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/seat`,
      headers: { cookie },
      payload: { seat },
    });
  }
}

async function command(cookie: string, gameId: string, type: string, payload: unknown = {}) {
  return server.app.inject({
    method: 'POST',
    url: `/api/games/${gameId}/commands`,
    headers: { cookie },
    payload: { id: randomUUID(), type, payload },
  });
}

describe('剧本导入（M10）', () => {
  it('导入附件即可建房：27 角色、私有、开局锁定版本', async () => {
    const result = await importScript(st.cookie, fixtureText);
    expect(result.statusCode).toBe(200);
    const body = result.json<{
      script: { id: string; visibility: string; roleCount: number; owned: boolean; source: string };
      stats: { roles: number; travelers: number; imageFallbacks: number };
      issues: Array<{ level: string }>;
    }>();
    expect(body.script).toMatchObject({
      visibility: 'private',
      roleCount: 27,
      owned: true,
      source: 'imported',
    });
    expect(body.stats).toMatchObject({ roles: 27, travelers: 5, imageFallbacks: 0 });
    expect(body.issues.filter((issue) => issue.level === 'error')).toEqual([]);

    const created = await createRoom(st.cookie, body.script.id);
    expect(created.statusCode).toBe(200);
    const createdBody = created.json<{
      gameId: string;
      roomCode: string;
      view: { script: { id: string; name: string; isCustom: boolean; compositionSource: string } };
    }>();
    await seatTwo(createdBody.gameId, createdBody.roomCode);
    expect(createdBody.view.script).toMatchObject({
      name: '暗流涌动',
      isCustom: true,
      compositionSource: 'derived',
    });

    const versionRow = await db.pool.query<{ script_version_id: string }>(
      'SELECT script_version_id FROM games WHERE id = $1',
      [createdBody.gameId],
    );
    expect(versionRow.rows[0]!.script_version_id).toContain('@1');

    const dealt = await command(st.cookie, createdBody.gameId, 'game.deal');
    expect(dealt.statusCode).toBe(200);
    const locked = await server.app.inject({
      method: 'POST',
      url: `/api/games/${createdBody.gameId}/script`,
      headers: { cookie: st.cookie },
      payload: { scriptId: 'tb' },
    });
    expect(locked.statusCode).toBe(409);
    expect(locked.json<{ error: { code: string } }>().error.code).toBe('SCRIPT_LOCKED');

    // 同内容重复导入幂等：不新增版本。
    const again = await importScript(st.cookie, fixtureText);
    expect(again.statusCode).toBe(200);
    expect(again.json<{ created: boolean }>().created).toBe(false);
  });

  it('私有剧本对他人不可见、不可选；大厅内可换剧本', async () => {
    const imported = await importScript(st.cookie, fixtureText);
    const scriptId = imported.json<{ script: { id: string } }>().script.id;

    const otherList = await listScripts(st2.cookie);
    const otherIds = otherList.json<{ scripts: Array<{ id: string }> }>().scripts.map((s) => s.id);
    expect(otherIds).not.toContain(scriptId);

    const denied = await createRoom(st2.cookie, scriptId);
    expect(denied.statusCode).toBe(404);

    const room = await createRoom(st.cookie);
    const gameId = room.json<{ gameId: string }>().gameId;
    const switched = await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/script`,
      headers: { cookie: st.cookie },
      payload: { scriptId },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json<{ view: { script: { isCustom: boolean } } }>().view.script.isCustom).toBe(
      true,
    );

    const outsider = await guest('PERM_GUEST');
    const forbidden = await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/script`,
      headers: { cookie: outsider },
      payload: { scriptId: 'tb' },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it('内容变化产生新版本，已开局的对局仍锁定旧版本', async () => {
    const first = await importScript(st.cookie, fixtureText);
    const scriptId = first.json<{ script: { id: string } }>().script.id;
    const room = await createRoom(st.cookie, scriptId);
    const gameId = room.json<{ gameId: string }>().gameId;

    const changed = structuredClone(fixture);
    const target = changed.find((item) => !('_meta' in item) && item.team === 'townsfolk')!;
    target.ability = `${String(target.ability)}（改）`;
    const second = await importScript(st.cookie, JSON.stringify(changed));
    expect(second.statusCode).toBe(200);
    const secondBody = second.json<{ script: { id: string; version: number } }>();
    expect(secondBody.script.id).toBe(scriptId);
    expect(secondBody.script.version).toBe(2);

    const versionRow = await db.pool.query<{ script_version_id: string }>(
      'SELECT script_version_id FROM games WHERE id = $1',
      [gameId],
    );
    expect(versionRow.rows[0]!.script_version_id).toContain('@1');
  });

  it('E1–E10 问题一次性返回并定位字段', async () => {
    const broken = structuredClone(fixture);
    const role = broken.find((item) => !('_meta' in item) && item.id !== '_meta') as Record<
      string,
      unknown
    >;
    delete role.ability;
    role.image = 'https://evil.example.com/a.svg';
    role.firstNight = -1;
    const response = await importScript(st.cookie, JSON.stringify(broken));
    expect(response.statusCode).toBe(400);
    const body = response.json<{
      error: { code: string };
      issues: Array<{ level: string; path: string; message: string }>;
    }>();
    expect(body.error.code).toBe('INVALID_COMMAND');
    expect(body.issues.some((issue) => issue.path === 'roles[0].ability')).toBe(true);
    expect(body.issues.some((issue) => issue.path === 'roles[0].firstNight')).toBe(true);
    expect(body.issues.some((issue) => issue.message.includes('E10'))).toBe(true);

    const invalid = await importScript(st.cookie, 'not json');
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json<{ issues: Array<{ message: string }> }>().issues[0]!.message).toContain(
      'JSON',
    );
  });

  it('游客不能导入；全局共享关闭时共享接口被拒', async () => {
    const guestCookie = await guest('IMPORT_GUEST');
    const denied = await importScript(guestCookie, fixtureText);
    expect(denied.statusCode).toBe(403);

    const imported = await importScript(st2.cookie, fixtureText, true);
    // 开关关闭时即使是导入者也强制私有。
    expect(imported.json<{ script: { visibility: string } }>().script.visibility).toBe('private');

    const share = await server.app.inject({
      method: 'POST',
      url: `/api/scripts/${imported.json<{ script: { id: string } }>().script.id}/share`,
      headers: { cookie: st2.cookie },
      payload: { shared: true },
    });
    expect(share.statusCode).toBe(403);
  });

  it('管理员开启全局共享后他人可见可选，收回后立即不可选', async () => {
    const imported = await importScript(st2.cookie, fixtureText);
    const scriptId = imported.json<{ script: { id: string } }>().script.id;

    process.env.ALLOW_GLOBAL_SCRIPTS = 'true';
    const shared = await buildServer({ pool: db.pool });
    await shared.app.ready();
    try {
      const share = await shared.app.inject({
        method: 'POST',
        url: `/api/scripts/${scriptId}/share`,
        headers: { cookie: st2.cookie },
        payload: { shared: true },
      });
      expect(share.statusCode).toBe(200);
      expect(share.json<{ script: { visibility: string } }>().script.visibility).toBe('shared');

      const visible = await shared.app.inject({
        method: 'GET',
        url: '/api/scripts',
        headers: { cookie: st.cookie },
      });
      expect(visible.json<{ scripts: Array<{ id: string }> }>().scripts.map((s) => s.id)).toContain(
        scriptId,
      );
      const room = await shared.app.inject({
        method: 'POST',
        url: '/api/games',
        headers: { cookie: st.cookie },
        payload: { nickname: 'ST', scriptId },
      });
      expect(room.statusCode).toBe(200);

      const revoke = await shared.app.inject({
        method: 'POST',
        url: `/api/scripts/${scriptId}/share`,
        headers: { cookie: st2.cookie },
        payload: { shared: false },
      });
      expect(revoke.statusCode).toBe(200);
      const hidden = await shared.app.inject({
        method: 'GET',
        url: '/api/scripts',
        headers: { cookie: st.cookie },
      });
      expect(
        hidden.json<{ scripts: Array<{ id: string }> }>().scripts.map((s) => s.id),
      ).not.toContain(scriptId);
    } finally {
      await shared.app.close();
      delete process.env.ALLOW_GLOBAL_SCRIPTS;
    }
  });

  it('CSP 只放行白名单图床，并带 Referrer-Policy', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/healthz' });
    const csp = String(response.headers['content-security-policy']);
    expect(csp).toContain('img-src');
    expect(csp).not.toContain('*');
    for (const host of [
      'oss.gstonegames.com',
      'clocktower-wiki.gstonegames.com',
      'raw.githubusercontent.com',
    ]) {
      expect(csp).toContain(host);
    }
    expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });
});

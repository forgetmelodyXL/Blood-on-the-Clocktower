import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount } from './helpers/auth';

let db: TestDatabase;
let server: BuiltServer;

beforeAll(async () => {
  db = await startTestDatabase(55443);
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
});

interface LogBody {
  ok: boolean;
  entries: Array<{
    id: string;
    ts: number;
    kind: string;
    channel?: string;
    text: string;
    mine: boolean;
    day: number;
    phase: string;
  }>;
  nextCursor: string | null;
  serverNow: number;
  newCount?: number;
}

async function command(cookie: string, gameId: string, type: string, payload: unknown = {}) {
  return server.app.inject({
    method: 'POST',
    url: `/api/games/${gameId}/commands`,
    headers: { cookie },
    payload: { id: randomUUID(), type, payload },
  });
}

/** 发牌后把夜晚推到白天（夜里每步都要说书人结算）。 */
async function toDay(cookie: string, gameId: string) {
  for (let guard = 0; guard < 30; guard += 1) {
    const view = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/view`,
      headers: { cookie },
    });
    if (view.json<{ view: { phase: string } }>().view.phase === 'day') return;
    expect((await command(cookie, gameId, 'phase.advance')).statusCode).toBe(200);
  }
  throw new Error('推进到白天失败');
}

async function fetchLog(cookie: string, key: string, query = '') {
  const response = await server.app.inject({
    method: 'GET',
    url: `/api/games/${key}/log${query}`,
    headers: { cookie },
  });
  return { status: response.statusCode, body: response.json<LogBody>() };
}

describe('对局日志接口（§2.18 / D37 / D38）', () => {
  it('说书人全量、玩家只看公共与自己的私聊、旁观者只看公共', async () => {
    const st = await registerAccount(server.app, 'log_st');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: { nickname: 'ST' },
    });
    const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

    const cookies: string[] = [];
    for (const [seat, name] of [
      [1, 'P1'],
      [2, 'P2'],
      [3, 'P3'],
    ] as const) {
      const session = await server.app.inject({
        method: 'POST',
        url: '/api/session',
        payload: { nickname: name },
      });
      const cookie = cookieOf(session.headers);
      cookies.push(cookie);
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${roomCode}/join`,
        headers: { cookie },
        payload: { nickname: name },
      });
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${gameId}/seat`,
        headers: { cookie },
        payload: { seat },
      });
    }
    const [p1, p2, p3] = cookies as [string, string, string];

    expect((await command(st.cookie, gameId, 'game.deal')).statusCode).toBe(200);
    await toDay(st.cookie, gameId);

    await command(p1, gameId, 'chat.send', { channel: 'public', text: '公聊一句' });
    await command(p1, gameId, 'whisper.invite', { seat: 2 });
    const p2View = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/view`,
      headers: { cookie: p2 },
    });
    const inviteId = p2View.json<{ view: { me: { invites: Array<{ id: string }> } } }>().view.me
      .invites[0]!.id;
    await command(p2, gameId, 'whisper.accept', { inviteId });
    await command(p1, gameId, 'chat.send', { channel: 'dm:1:2', text: '私下说' });
    await command(st.cookie, gameId, 'chat.send', { channel: 'st-announce', text: '公告' });
    await command(st.cookie, gameId, 'st.token.add', {
      seat: 1,
      token: { kind: 'poisoned', expiresAt: 'dawn' },
    });

    const stLog = await fetchLog(st.cookie, gameId, '?limit=200');
    expect(stLog.status).toBe(200);
    expect(stLog.body.entries.some((entry) => entry.channel === 'dm:1:2')).toBe(true);
    expect(stLog.body.entries.some((entry) => entry.text.includes('获得「'))).toBe(true);

    const p1Log = await fetchLog(p1, gameId, '?limit=200');
    expect(p1Log.body.entries.some((entry) => entry.channel === 'dm:1:2')).toBe(true);
    expect(p1Log.body.entries.some((entry) => entry.text.includes('获得「'))).toBe(false);

    const p3Log = await fetchLog(p3, gameId, '?limit=200');
    const p3Json = JSON.stringify(p3Log.body.entries);
    expect(p3Log.body.entries.some((entry) => entry.channel === 'dm:1:2')).toBe(false);
    expect(p3Log.body.entries.some((entry) => entry.text === '公聊一句')).toBe(true);
    for (const key of ['trueRole', 'tokens', 'grimoire', 'poisonedBy', 'nightQueue', 'payload']) {
      expect(p3Json).not.toContain(`"${key}"`);
    }

    // 旁观者：只看公共条目，且不含任何私聊内容。
    const outsiderSession = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { nickname: 'OUT' },
    });
    const spectator = await fetchLog(cookieOf(outsiderSession.headers), gameId, '?limit=200');
    expect(spectator.status).toBe(200);
    expect(spectator.body.entries.every((entry) => !entry.channel?.startsWith('dm:'))).toBe(true);
    expect(spectator.body.entries.some((entry) => entry.channel === 'public')).toBe(true);

    // 房间码同样可作为 :id 使用（`/g/:roomCode/log` 深链）。
    const byCode = await fetchLog(p1, roomCode, '?limit=5');
    expect(byCode.status).toBe(200);
    expect(byCode.body.entries.length).toBeLessThanOrEqual(5);
  });

  it('筛选、keyset 翻页与新记录计数', async () => {
    const st = await registerAccount(server.app, 'log_st2');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: { nickname: 'ST' },
    });
    const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

    const cookies: string[] = [];
    for (const [seat, name] of [
      [1, 'P1'],
      [2, 'P2'],
    ] as const) {
      const session = await server.app.inject({
        method: 'POST',
        url: '/api/session',
        payload: { nickname: name },
      });
      const cookie = cookieOf(session.headers);
      cookies.push(cookie);
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${roomCode}/join`,
        headers: { cookie },
        payload: { nickname: name },
      });
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${gameId}/seat`,
        headers: { cookie },
        payload: { seat },
      });
    }
    const p1 = cookies[0]!;
    expect((await command(st.cookie, gameId, 'game.deal')).statusCode).toBe(200);
    await toDay(st.cookie, gameId);
    await command(p1, gameId, 'chat.send', { channel: 'public', text: '我的发言' });

    const mine = await fetchLog(st.cookie, gameId, '?kind=mine&limit=200');
    expect(mine.body.entries.length).toBeGreaterThan(0);
    expect(mine.body.entries.every((entry) => entry.mine)).toBe(true);

    const chats = await fetchLog(st.cookie, gameId, '?kind=chat&limit=200');
    expect(chats.body.entries.every((entry) => entry.kind === 'chat')).toBe(true);

    const all = await fetchLog(st.cookie, gameId, '?limit=200');
    const first = await fetchLog(st.cookie, gameId, '?limit=2');
    expect(first.body.nextCursor).not.toBeNull();
    const second = await fetchLog(
      st.cookie,
      gameId,
      `?limit=2&cursor=${encodeURIComponent(first.body.nextCursor!)}`,
    );
    const firstIds = new Set(first.body.entries.map((entry) => entry.id));
    expect(second.body.entries.every((entry) => !firstIds.has(entry.id))).toBe(true);

    // 以第 4 条为游标：更新的 3 条都应计入 newCount。
    const pivot = all.body.entries[3]!;
    const cursor = Buffer.from(`${pivot.ts}:${pivot.id}`).toString('base64');
    const counting = await fetchLog(st.cookie, gameId, `?since=${encodeURIComponent(cursor)}`);
    expect(counting.body.entries).toEqual([]);
    expect(counting.body.newCount).toBe(3);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount } from './helpers/auth';

let db: TestDatabase;
let server: BuiltServer;

beforeAll(async () => {
  db = await startTestDatabase(55449);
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
  roomCode: string;
  scriptName: string;
  viewer: { kind: 'player' | 'storyteller' | 'spectator'; seat: number | null };
  seats: Array<{ seat: number; nickname: string }>;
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
    // D42：进行中的对局，非参与者一律 FORBIDDEN（否则等于可静默围观）。
    const outsiderSession = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { nickname: 'OUT' },
    });
    const outsider = await fetchLog(cookieOf(outsiderSession.headers), gameId, '?limit=200');
    expect(outsider.status).toBe(403);
    expect(outsider.body.ok).toBe(false);

    // context 只放不变字段：不得出现 alive / connected / role（D41-1）。
    expect(p1Log.body.viewer).toEqual({ kind: 'player', seat: 1 });
    expect(Object.keys(p1Log.body.seats[0]!).sort()).toEqual(['nickname', 'seat']);
    const contextJson = JSON.stringify({ ...p1Log.body, entries: [] });
    for (const key of ['alive', 'connected', 'trueRole', 'shownRole', 'roleId']) {
      expect(contextJson).not.toContain(`"${key}"`);
    }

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

    const action = await fetchLog(st.cookie, gameId, '?kind=action&limit=200');
    expect(action.body.entries.length).toBeGreaterThan(0);
    expect(action.body.entries.every((entry) => entry.kind === 'action')).toBe(true);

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

    // 以第 4 条为游标：更新的 3 条都应计入 newCount；上限 99。
    const pivot = all.body.entries[3]!;
    const cursor = Buffer.from(`${pivot.ts}:${pivot.id}`).toString('base64');
    const counting = await fetchLog(st.cookie, gameId, `?since=${encodeURIComponent(cursor)}`);
    expect(counting.body.entries).toEqual([]);
    expect(counting.body.newCount).toBe(3);
  });

  it('稠密源翻页：1000 条聊天 + 3 条事件连翻 3 页无丢重（D43）', async () => {
    const st = await registerAccount(server.app, 'log_dense');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: { nickname: 'ST' },
    });
    const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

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
    expect((await command(st.cookie, gameId, 'game.deal')).statusCode).toBe(200);
    await toDay(st.cookie, gameId);
    for (let index = 0; index < 3; index += 1) {
      await command(st.cookie, gameId, 'st.token.add', {
        seat: 1,
        token: { kind: 'poisoned', expiresAt: 'dawn' },
      });
    }

    // 直接写库造稠密源：时间戳晚于发牌清空点，避免被"等待厅发言"过滤掉。
    await db.pool.query(
      `INSERT INTO chats (id, game_id, channel, sender_seat, text, at, system)
       SELECT $1 || '-dense-' || to_char(i, 'FM0000'), $1, 'public', 1, '密集发言 ' || i,
              9000000000000 + i, false
       FROM generate_series(1, 1000) AS i`,
      [gameId],
    );

    const pages: string[][] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 3; page += 1) {
      const query = `?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const result = await fetchLog(st.cookie, gameId, query);
      expect(result.status).toBe(200);
      expect(result.body.entries).toHaveLength(200);
      pages.push(result.body.entries.map((entry) => entry.id));
      cursor = result.body.nextCursor;
      expect(cursor).not.toBeNull();
    }
    const firstThree = pages.flat();
    expect(new Set(firstThree).size).toBe(600);

    // 走到底：1000 条聊天与 3 条标记事件都恰好出现一次。
    const all: string[] = [];
    const texts: string[] = [];
    cursor = null;
    for (let guard = 0; guard < 20; guard += 1) {
      const query = `?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const result = await fetchLog(st.cookie, gameId, query);
      expect(result.status).toBe(200);
      all.push(...result.body.entries.map((entry) => entry.id));
      texts.push(...result.body.entries.map((entry) => entry.text));
      cursor = result.body.nextCursor;
      if (!cursor) break;
    }
    expect(new Set(all).size).toBe(all.length);
    expect(texts.filter((text) => text.startsWith('密集发言'))).toHaveLength(1000);
    expect(texts.filter((text) => text.includes('获得「'))).toHaveLength(3);
  });

  it('D45 迁移只改系统消息里的「耳语」，玩家手打内容不动', async () => {
    const st = await registerAccount(server.app, 'log_migrate');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: { nickname: 'ST' },
    });
    const { gameId } = created.json<{ gameId: string }>();

    await db.pool.query(
      `INSERT INTO chats (id, game_id, channel, sender_seat, text, at, system) VALUES
         ('mig-1', $1, 'public', NULL, '1 号与 2 号开始耳语', 1, true),
         ('mig-2', $1, 'public', NULL, '1 号与 2 号的耳语结束', 2, true),
         ('mig-3', $1, 'public', 1, '我刚才耳语了几句', 3, false)`,
      [gameId],
    );
    const sql = await readFile(
      new URL('../migrations/0004_whisper_system_text.sql', import.meta.url),
      'utf8',
    );
    await db.pool.query(sql);

    const rows = await db.pool.query<{ text: string }>(
      `SELECT text FROM chats WHERE id LIKE 'mig-%' ORDER BY id`,
    );
    expect(rows.rows.map((row) => row.text)).toEqual([
      '1 号与 2 号开始私聊',
      '1 号与 2 号的私聊结束',
      '我刚才耳语了几句',
    ]);
  });

  it('game.end：ST 专属终态，结束后非参与者可读日志、写命令被拒（D47）', async () => {
    const st = await registerAccount(server.app, 'log_end');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: { nickname: 'ST' },
    });
    const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

    const session = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { nickname: 'P1' },
    });
    const p1 = cookieOf(session.headers);
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${roomCode}/join`,
      headers: { cookie: p1 },
      payload: { nickname: 'P1' },
    });
    await server.app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/seat`,
      headers: { cookie: p1 },
      payload: { seat: 1 },
    });
    // 只有该局说书人可以结束。
    const denied = await command(p1, gameId, 'game.end');
    expect(denied.statusCode).toBe(403);
    expect(denied.json<{ error: { code: string } }>().error.code).toBe('AUTH_FORBIDDEN');

    const ended = await command(st.cookie, gameId, 'game.end');
    expect(ended.statusCode).toBe(200);
    expect(ended.json<{ view: { phase: string } }>().view.phase).toBe('ended');

    // 结束后全只读：写命令 GAME_ENDED，重复结束 GAME_ALREADY_ENDED。
    const write = await command(st.cookie, gameId, 'chat.send', {
      channel: 'public',
      text: '还能说话吗',
    });
    expect(write.statusCode).toBe(409);
    expect(write.json<{ error: { code: string } }>().error.code).toBe('GAME_ENDED');
    const again = await command(st.cookie, gameId, 'game.end');
    expect(again.json<{ error: { code: string } }>().error.code).toBe('GAME_ALREADY_ENDED');

    // 读接口正常（D42：已结束的对局对非参与者开放公共条目）。
    const view = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/view`,
      headers: { cookie: st.cookie },
    });
    expect(view.statusCode).toBe(200);

    const outsiderSession = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { nickname: 'OUT2' },
    });
    const outsider = await fetchLog(cookieOf(outsiderSession.headers), gameId, '?limit=200');
    expect(outsider.status).toBe(200);
    expect(outsider.body.entries.length).toBeGreaterThan(0);
    expect(outsider.body.entries.every((entry) => !entry.channel?.startsWith('dm:'))).toBe(true);

    // 大厅：默认不含已结束，status=all 才含。
    const active = await server.app.inject({ method: 'GET', url: '/api/games' });
    expect(
      active.json<{ games: Array<{ gameId: string }> }>().games.some((g) => g.gameId === gameId),
    ).toBe(false);
    const all = await server.app.inject({ method: 'GET', url: '/api/games?status=all' });
    expect(
      all.json<{ games: Array<{ gameId: string }> }>().games.some((g) => g.gameId === gameId),
    ).toBe(true);
  });
});

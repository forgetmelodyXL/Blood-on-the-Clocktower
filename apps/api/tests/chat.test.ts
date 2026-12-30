import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildServer, type BuiltServer } from '../src/server';
import { startTestDatabase, type TestDatabase } from './helpers/database';
import { cookieOf, registerAccount } from './helpers/auth';

let db: TestDatabase;
let server: BuiltServer;

beforeAll(async () => {
  db = await startTestDatabase(55445);
  server = await buildServer({ pool: db.pool });
  await server.app.ready();
});

afterAll(async () => {
  await server?.app.close();
  await db?.stop();
});

async function guest(app: FastifyInstance, nickname: string): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/session', payload: { nickname } });
  return cookieOf(response.headers);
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

function errorCode(response: { json: <T>() => T }): string {
  return response.json<{ error: { code: string } }>().error.code;
}

/** 建房 + 两名玩家就座 + 发牌并推进到白天。 */
async function dayGame(app: FastifyInstance, tag: string) {
  const st = await registerAccount(app, `ch_${tag}_${Date.now().toString(36).slice(-6)}`);
  const created = await app.inject({
    method: 'POST',
    url: '/api/games',
    headers: { cookie: st.cookie },
    payload: { nickname: 'ST' },
  });
  const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

  const seats: string[] = [];
  for (const seat of [1, 2]) {
    const cookie = await guest(app, `P${seat}`);
    await app.inject({
      method: 'POST',
      url: `/api/games/${roomCode}/join`,
      headers: { cookie },
      payload: { nickname: `P${seat}` },
    });
    await app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/seat`,
      headers: { cookie },
      payload: { seat },
    });
    seats.push(cookie);
  }

  const dealt = await command(app, st.cookie, gameId, 'game.deal');
  expect(dealt.statusCode).toBe(200);
  for (let i = 0; i < 20; i += 1) {
    const view = await app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/view`,
      headers: { cookie: st.cookie },
    });
    if (view.json<{ view: { phase: string } }>().view.phase === 'day') break;
    const advanced = await command(app, st.cookie, gameId, 'phase.advance');
    expect(advanced.statusCode).toBe(200);
  }
  return { st: st.cookie, p1: seats[0]!, p2: seats[1]!, gameId, roomCode };
}

describe('聊天历史接口（M6）', () => {
  it('夜间公共频道只读（历史可读），历史分页不重不漏，系统消息落库', async () => {
    const { st, p1, p2, gameId } = await dayGame(server.app, 'page');

    // 白天没有邪恶频道（频道计划不含），写入与读取都按 CHANNEL_CLOSED 处理。
    const nightDenied = await command(server.app, p1, gameId, 'chat.send', {
      channel: 'evil',
      text: '白天没有邪恶频道',
    });
    expect(nightDenied.statusCode).toBe(409);
    expect(errorCode(nightDenied)).toBe('CHANNEL_CLOSED');

    for (const [cookie, text] of [
      [p1, '一'],
      [p2, '二'],
      [p1, '三'],
      [p2, '四'],
    ] as const) {
      const sent = await command(server.app, cookie, gameId, 'chat.send', {
        channel: 'public',
        text,
      });
      expect(sent.statusCode).toBe(200);
    }

    // 与说书人私聊：未占线时可写，先留一条历史用于稍后验证"占线仍可读"。
    const dmToSt = await command(server.app, p1, gameId, 'chat.send', {
      channel: 'dm:st:1',
      text: '给说书人',
    });
    expect(dmToSt.statusCode).toBe(200);

    // 耳语：接受后在公共频道生成一条系统消息。
    const invited = await command(server.app, p1, gameId, 'whisper.invite', { seat: 2 });
    expect(invited.statusCode).toBe(200);
    const invite = invited.json<{ view: { me: { invites: Array<{ id: string }> } } }>().view.me
      .invites[0];
    expect(invite).toBeDefined();
    const accepted = await command(server.app, p2, gameId, 'whisper.accept', {
      inviteId: invite!.id,
    });
    expect(accepted.statusCode).toBe(200);

    const whisper = await command(server.app, p1, gameId, 'chat.send', {
      channel: 'dm:1:2',
      text: '悄悄话',
    });
    expect(whisper.statusCode).toBe(200);

    // 私聊进行中：与说书人私聊投影为只读（§17.3），但历史仍可读。
    const busyView = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/view`,
      headers: { cookie: p1 },
    });
    expect(busyView.statusCode).toBe(200);
    expect(
      busyView
        .json<{
          view: { channels: Array<{ id: string; canWrite: boolean; lockedReason?: string }> };
        }>()
        .view.channels.find((channel) => channel.id === 'dm:st:1'),
    ).toMatchObject({ canWrite: false, lockedReason: 'whisper' });
    const stDmWhileBusy = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=${encodeURIComponent('dm:st:1')}`,
      headers: { cookie: p1 },
    });
    expect(stDmWhileBusy.statusCode).toBe(200);
    expect(
      stDmWhileBusy
        .json<{ messages: Array<{ text: string }> }>()
        .messages.map((message) => message.text),
    ).toEqual(['给说书人']);

    const page = async (before?: { at: number; id: string }) => {
      const query = new URLSearchParams({ channel: 'public', limit: '2' });
      if (before) {
        query.set('beforeAt', String(before.at));
        query.set('beforeId', before.id);
      }
      const response = await server.app.inject({
        method: 'GET',
        url: `/api/games/${gameId}/chats?${query.toString()}`,
        headers: { cookie: p1 },
      });
      expect(response.statusCode).toBe(200);
      return response.json<{
        messages: Array<{ id: string; text: string; at: number; system?: boolean }>;
        hasMore: boolean;
      }>();
    };

    const first = await page();
    expect(first.hasMore).toBe(true);
    expect(first.messages).toHaveLength(2);
    const second = await page({ at: first.messages[0]!.at, id: first.messages[0]!.id });
    expect(second.hasMore).toBe(true);
    const third = await page({ at: second.messages[0]!.at, id: second.messages[0]!.id });
    expect(third.hasMore).toBe(false);
    expect(third.messages).toHaveLength(1);

    const all = [...third.messages, ...second.messages, ...first.messages];
    expect(all).toHaveLength(5);
    expect(new Set(all.map((message) => message.id)).size).toBe(5);
    expect(all.map((message) => message.text).sort()).toEqual(
      ['一', '二', '三', '四', '1 号与 2 号开始私聊'].sort(),
    );
    expect(all.filter((message) => message.system)).toHaveLength(1);

    // 私聊历史：参与者与说书人可读，第三方一律 CHANNEL_CLOSED。
    const ownDm = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=${encodeURIComponent('dm:1:2')}`,
      headers: { cookie: p2 },
    });
    expect(ownDm.statusCode).toBe(200);
    expect(
      ownDm.json<{ messages: Array<{ text: string }> }>().messages.map((message) => message.text),
    ).toEqual(['悄悄话']);

    const otherDm = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=${encodeURIComponent('dm:st:1')}`,
      headers: { cookie: p2 },
    });
    expect(otherDm.statusCode).toBe(409);
    expect(errorCode(otherDm)).toBe('CHANNEL_CLOSED');

    const stDm = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=${encodeURIComponent('dm:st:1')}`,
      headers: { cookie: st },
    });
    expect(stDm.statusCode).toBe(200);

    const outsider = await guest(server.app, 'OUT');
    const spectatorOk = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=spectator`,
      headers: { cookie: outsider },
    });
    expect(spectatorOk.statusCode).toBe(200);
    const spectatorDm = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=${encodeURIComponent('dm:1:2')}`,
      headers: { cookie: outsider },
    });
    expect(spectatorDm.statusCode).toBe(409);
    expect(errorCode(spectatorDm)).toBe('CHANNEL_CLOSED');

    // 复盘口径：玩家拿到脱敏聊天（私聊/耳语正文为 null），说书人 reveal 后可见全文。
    const review = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/review`,
      headers: { cookie: p1 },
    });
    const reviewChat = review.json<{
      review: { chat: Array<{ text: string | null; masked: boolean }> };
    }>().review.chat;
    expect(reviewChat.some((message) => message.text === '一')).toBe(true);
    expect(reviewChat.filter((message) => message.masked).map((message) => message.text)).toEqual([
      null,
      null,
    ]);

    const revealed = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/review?reveal=1`,
      headers: { cookie: st },
    });
    const revealedText = revealed
      .json<{ review: { chat: Array<{ text: string | null }> } }>()
      .review.chat.map((message) => message.text);
    expect(revealedText).toContain('悄悄话');
    expect(revealedText).toContain('给说书人');
  });

  it('夜晚公共频道：玩家写入被拒但历史可读并标记只读', async () => {
    const st = await registerAccount(server.app, `ch_night_${Date.now().toString(36).slice(-4)}`);
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: { nickname: 'ST' },
    });
    const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

    const players: string[] = [];
    for (const seat of [1, 2]) {
      const cookie = await guest(server.app, `N${seat}`);
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${roomCode}/join`,
        headers: { cookie },
        payload: { nickname: `N${seat}` },
      });
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${gameId}/seat`,
        headers: { cookie },
        payload: { seat },
      });
      players.push(cookie);
    }
    const dealt = await command(server.app, st.cookie, gameId, 'game.deal');
    expect(dealt.statusCode).toBe(200);

    const denied = await command(server.app, players[0]!, gameId, 'chat.send', {
      channel: 'public',
      text: '夜里说话',
    });
    expect(denied.statusCode).toBe(409);
    expect(errorCode(denied)).toBe('CHANNEL_CLOSED');

    const history = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=public`,
      headers: { cookie: players[0]! },
    });
    expect(history.statusCode).toBe(200);
    const view = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/view`,
      headers: { cookie: players[0]! },
    });
    const channel = view
      .json<{
        view: { channels: Array<{ id: string; canWrite: boolean; lockedReason?: string }> };
      }>()
      .view.channels.find((item) => item.id === 'public');
    expect(channel).toMatchObject({ canWrite: false, lockedReason: 'night' });
  });

  it('同一账号 5 秒内最多 5 条，超出发言返回 429 且不落库', async () => {
    const { p1, gameId } = await dayGame(server.app, 'rate');
    for (let i = 0; i < 5; i += 1) {
      const sent = await command(server.app, p1, gameId, 'chat.send', {
        channel: 'public',
        text: `刷屏 ${i}`,
      });
      expect(sent.statusCode).toBe(200);
    }
    const blocked = await command(server.app, p1, gameId, 'chat.send', {
      channel: 'public',
      text: '刷屏 5',
    });
    expect(blocked.statusCode).toBe(429);
    expect(errorCode(blocked)).toBe('RATE_LIMITED');

    const history = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/chats?channel=public&limit=50`,
      headers: { cookie: p1 },
    });
    expect(history.json<{ messages: unknown[] }>().messages).toHaveLength(5);
  });

  it('非法分页参数返回 400', async () => {
    const { p1, gameId } = await dayGame(server.app, 'query');
    for (const query of ['channel=public&limit=0', 'channel=public&limit=101', 'limit=3']) {
      const response = await server.app.inject({
        method: 'GET',
        url: `/api/games/${gameId}/chats?${query}`,
        headers: { cookie: p1 },
      });
      expect(response.statusCode).toBe(400);
      expect(errorCode(response)).toBe('INVALID_COMMAND');
    }
  });
});

describe('等待厅公聊', () => {
  it('三视角都能发言，发牌后公聊清空但复盘仍保留', async () => {
    const st = await registerAccount(server.app, `ch_lobby_${Date.now().toString(36).slice(-6)}`);
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/games',
      headers: { cookie: st.cookie },
      payload: { nickname: 'ST' },
    });
    const { gameId, roomCode } = created.json<{ gameId: string; roomCode: string }>();

    const p1 = await guest(server.app, 'L1');
    const p2 = await guest(server.app, 'L2');
    for (const [cookie, seat, nickname] of [
      [p1, 1, 'L1'],
      [p2, 2, 'L2'],
    ] as const) {
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${roomCode}/join`,
        headers: { cookie },
        payload: { nickname },
      });
      await server.app.inject({
        method: 'POST',
        url: `/api/games/${gameId}/seat`,
        headers: { cookie },
        payload: { seat },
      });
    }
    const spectator = await guest(server.app, 'LSP');

    for (const [cookie, text] of [
      [st.cookie, '说书人欢迎'],
      [p1, '玩家报到'],
      [spectator, '旁观路过'],
    ] as const) {
      const sent = await command(server.app, cookie, gameId, 'chat.send', {
        channel: 'public',
        text,
      });
      expect(sent.statusCode).toBe(200);
    }

    const page = async (cookie: string) => {
      const response = await server.app.inject({
        method: 'GET',
        url: `/api/games/${gameId}/chats?channel=public&limit=50`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);
      return response
        .json<{ messages: Array<{ text: string }> }>()
        .messages.map((message) => message.text);
    };
    expect((await page(spectator)).sort()).toEqual(['说书人欢迎', '玩家报到', '旁观路过'].sort());

    // 清空标记用毫秒时间戳，先让等待厅消息落在它之前一毫秒以上。
    await new Promise((resolve) => setTimeout(resolve, 5));
    const dealt = await command(server.app, st.cookie, gameId, 'game.deal');
    expect(dealt.statusCode).toBe(200);

    expect(await page(p1)).toEqual([]);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const fresh = await command(server.app, st.cookie, gameId, 'chat.send', {
      channel: 'public',
      text: '入夜旁白',
    });
    expect(fresh.statusCode).toBe(200);
    expect(await page(p1)).toEqual(['入夜旁白']);

    // 清空只影响投影与历史分页：复盘导出仍带等待厅公聊。
    const review = await server.app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/review`,
      headers: { cookie: p1 },
    });
    expect(review.statusCode).toBe(200);
    const texts = review
      .json<{ review: { chat: Array<{ text: string | null }> } }>()
      .review.chat.map((message) => message.text);
    expect(texts).toContain('玩家报到');
    expect(texts).toContain('旁观路过');
  });
});

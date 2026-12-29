import { describe, expect, it } from 'vitest';
import { createGame } from '../../src';
import { apply } from '../../src';
import { ctxFor, must, nextId, viewOf } from '../helpers';
import { parseCommand, type GameTruth } from '@botc/contracts';

function testLobby(): GameTruth {
  const created = createGame(
    { id: 'bot-game', roomCode: 'BOT123', scriptId: 'tb-test', seatCount: 5, isTest: true },
    ctxFor('st', { kind: 'st' }),
  );
  let state = created.state;
  for (let i = 1; i <= 2; i += 1) {
    state = must(state, `p${i}`, 'seat.take', { seat: i });
  }
  return state;
}

function attempt(
  state: GameTruth,
  actor: string,
  type: string,
  payload: unknown = {},
): ReturnType<typeof apply> {
  const parsed = parseCommand({ id: nextId(), type, payload });
  if (!parsed.ok) throw new Error(parsed.message);
  const seat = state.seats.find((item) => item.userId === actor);
  const viewer =
    state.stUserId === actor
      ? { kind: 'st' as const }
      : { kind: 'player' as const, seat: seat?.index ?? 1 };
  return apply(state, parsed.command, ctxFor(actor, viewer));
}

describe('测试机器人座位（§2.16）', () => {
  it('非测试局拒绝添加机器人', () => {
    const lobby = must(
      createGame(
        { id: 'normal', roomCode: 'NORMAL', scriptId: 'tb-test', seatCount: 5 },
        ctxFor('st', { kind: 'st' }),
      ).state,
      'p1',
      'seat.take',
      { seat: 1 },
    );
    expect(attempt(lobby, 'st', 'test.bot.add')).toMatchObject({
      ok: false,
      error: { code: 'NOT_TEST_GAME' },
    });
  });

  it('只有说书人可以补/撤机器人', () => {
    const lobby = testLobby();
    expect(attempt(lobby, 'p1', 'test.bot.add')).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FORBIDDEN' },
    });
  });

  it('不指定座位时取第一个空位，并走同一条 SeatTaken 事件', () => {
    const lobby = testLobby();
    const result = attempt(lobby, 'st', 'test.bot.add');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const seat = result.state.seats.find((item) => item.isBot);
    expect(seat?.index).toBe(3);
    expect(seat?.nickname).toBe('机器人3');
    expect(seat?.userId).toMatch(/^bot:/);
    expect(result.events).toMatchObject([{ type: 'SeatTaken', payload: { seat: 3, isBot: true } }]);
  });

  it('机器人计入配板人数，发牌后拿到真实角色', () => {
    let state = testLobby();
    for (let i = 0; i < 3; i += 1) state = must(state, 'st', 'test.bot.add');
    expect(state.seats.filter((seat) => seat.isBot)).toHaveLength(3);
    state = must(state, 'st', 'game.deal');
    const bots = state.seats.filter((seat) => seat.isBot);
    expect(bots).toHaveLength(3);
    expect(bots.every((seat) => seat.trueRoleId !== null)).toBe(true);
    expect(state.phase).toBe('night');
  });

  it('移除机器人：只接受机器人座位，事件仍是 SeatLeft', () => {
    const lobby = must(testLobby(), 'st', 'test.bot.add');
    const notBot = attempt(lobby, 'st', 'test.bot.remove', { seat: 1 });
    expect(notBot).toMatchObject({ ok: false, error: { code: 'SEAT_INVALID' } });

    const removed = attempt(lobby, 'st', 'test.bot.remove', { seat: 3 });
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.state.seats.find((seat) => seat.index === 3)).toMatchObject({
      userId: null,
      isBot: false,
    });
    expect(removed.events).toMatchObject([{ type: 'SeatLeft', payload: { seat: 3 } }]);
  });

  it('发牌后不能再补机器人', () => {
    const dealt = must(testLobby(), 'st', 'game.deal');
    expect(attempt(dealt, 'st', 'test.bot.add')).toMatchObject({
      ok: false,
      error: { code: 'PHASE_NOT_ALLOWED' },
    });
  });

  it('投影里 isBot 公开、room.isTest 只在测试局为真，且机器人恒在线', () => {
    const lobby = must(testLobby(), 'st', 'test.bot.add');
    const view = viewOf(lobby, { kind: 'spectator' });
    expect(view.room.isTest).toBe(true);
    const bot = view.seats.find((seat) => seat.index === 3);
    expect(bot?.isBot).toBe(true);
    expect(bot?.connected).toBe(true);

    const normal = createGame(
      { id: 'normal-2', roomCode: 'NORM2', scriptId: 'tb-test', seatCount: 5 },
      ctxFor('st', { kind: 'st' }),
    ).state;
    expect(viewOf(normal, { kind: 'st' }).room.isTest).toBe(false);
  });
});

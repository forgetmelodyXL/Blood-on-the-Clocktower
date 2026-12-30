import { describe, expect, it } from 'vitest';
import { createGame, replayEvents, type ReplayMeta } from '../../src';
import { act, createLobby, ctxFor, testScript } from '../helpers';
import type { GameEvent, GameTruth, ParsedCommand } from '@botc/contracts';

interface Journal {
  state: GameTruth;
  events: GameEvent[];
}

function playedGame(): Journal {
  const created = createGame(
    { id: 'game-1', roomCode: 'ABC123', scriptId: 'tb-test', seatCount: 5 },
    {
      now: 1_000,
      userId: 'st',
      nickname: 'ST',
      viewer: { kind: 'st' },
      ids: () => `create-${Math.random()}`,
      random: () => 0.42,
      script: testScript,
    },
  );
  const journal: Journal = { state: created.state, events: [...created.events] };

  const step = (actor: string, type: ParsedCommand['type'], payload: unknown = {}) => {
    const result = act(journal.state, actor, type, payload, { now: 1_000 });
    if (!result.ok) throw new Error(`${type} 失败: ${result.error.code}`);
    journal.state = result.state;
    journal.events.push(...result.events);
  };

  for (let seat = 1; seat <= 5; seat += 1) step(`p${seat}`, 'seat.take', { seat });
  step('st', 'game.deal');
  step('st', 'night.next', { note: '首夜行动' });
  while (journal.state.phase !== 'day') step('st', 'phase.advance');
  step('st', 'phase.advance');
  step('p1', 'chat.send', { channel: 'public', text: '白天好' });
  step('p1', 'whisper.invite', { seat: 2 });
  const acceptedInvite = journal.state.whisperInvites[0]!;
  step('p2', 'whisper.accept', { inviteId: acceptedInvite.id });
  step('p4', 'whisper.invite', { seat: 5 });
  const declinedInvite = journal.state.whisperInvites[0]!;
  step('p5', 'whisper.decline', { inviteId: declinedInvite.id });
  step('p1', 'nomination.make', { nominee: 3 });
  step('p2', 'vote.cast');
  step('p3', 'vote.cast');
  step('p4', 'vote.cast');
  step('st', 'vote.resolve');
  step('st', 'phase.advance');
  step('st', 'timer.set', { kind: 'vote', seconds: 120 });
  return journal;
}

function metaOf(state: GameTruth): ReplayMeta {
  return {
    id: state.id,
    roomCode: state.roomCode,
    scriptId: state.scriptId,
    stUserId: state.stUserId,
    seatCount: state.seats.length,
    settings: state.settings,
  };
}

describe('事件重放', () => {
  it('乱序事件按 seq 重放后与在线状态一致', () => {
    const journal = playedGame();
    const shuffled = [...journal.events].reverse();
    const replayed = replayEvents(metaOf(journal.state), shuffled);
    expect(replayed).toEqual(journal.state);
  });

  it('发牌结果与夜序步骤 id 可从事件恢复', () => {
    const journal = playedGame();
    const replayed = replayEvents(metaOf(journal.state), journal.events);
    expect(replayed.seats.map((seat) => seat.trueRoleId)).toEqual(
      journal.state.seats.map((seat) => seat.trueRoleId),
    );
    expect(replayed.nightQueue.map((step) => step.id)).toEqual(
      journal.state.nightQueue.map((step) => step.id),
    );
  });

  it('计时器与当日提名标记随事件重放恢复', () => {
    const journal = playedGame();
    const replayed = replayEvents(metaOf(journal.state), journal.events);
    expect(replayed.timer).toEqual(journal.state.timer);
    expect(replayed.timer).toEqual({ kind: 'vote', endsAt: 121_000 });
    expect(replayed.seats[0]!.hasNominatedToday).toBe(true);
    expect(replayed.seats[2]!.nominatedToday).toBe(true);
    expect(replayed.executions).toEqual(journal.state.executions);
    expect(replayed.executions.at(-1)).toEqual({ day: 1, seat: 3, reason: 'highest' });
  });

  it('发牌清空公聊：标记随事件恢复，等待厅消息重放后仍不可见', () => {
    const created = createGame(
      { id: 'game-1', roomCode: 'ABC123', scriptId: 'tb-test', seatCount: 5 },
      ctxFor('st', { kind: 'st' }),
    );
    let state = created.state;
    const events: GameEvent[] = [...created.events];
    const step = (actor: string, type: ParsedCommand['type'], payload: unknown, now: number) => {
      const result = act(state, actor, type, payload, { now });
      if (!result.ok) throw new Error(`${type} 失败: ${result.error.code}`);
      state = result.state;
      events.push(...result.events);
    };
    for (let seat = 1; seat <= 5; seat += 1) step(`p${seat}`, 'seat.take', { seat }, 1_000);
    step('p1', 'chat.send', { channel: 'public', text: '大厅闲聊' }, 2_000);
    step('st', 'game.deal', {}, 5_000);

    const replayed = replayEvents(metaOf(state), events);
    expect(replayed.publicChatClearedAt).toBe(5_000);
    const visible = replayed.chats.filter(
      (message) =>
        message.channel === 'public' && message.at >= (replayed.publicChatClearedAt ?? 0),
    );
    expect(visible).toEqual([]);
    // 只打标记不删行：复盘仍看得到等待厅聊天。
    expect(replayed.chats.map((message) => message.text)).toContain('大厅闲聊');
  });

  it('私聊邀请覆盖与接受结果可重放（D40）', () => {
    const created = createGame(
      { id: 'game-1', roomCode: 'ABC123', scriptId: 'tb-test', seatCount: 5 },
      ctxFor('st', { kind: 'st' }),
    );
    let state = created.state;
    const events: GameEvent[] = [...created.events];
    const step = (actor: string, type: ParsedCommand['type'], payload: unknown = {}) => {
      const result = act(state, actor, type, payload);
      if (!result.ok) throw new Error(`${type} 失败: ${result.error.code}`);
      state = result.state;
      events.push(...result.events);
    };
    for (let seat = 1; seat <= 5; seat += 1) step(`p${seat}`, 'seat.take', { seat });
    step('st', 'game.deal');
    while (state.phase !== 'day') step('st', 'phase.advance');

    step('p1', 'whisper.invite', { seat: 3 });
    step('p2', 'whisper.invite', { seat: 3 });
    const invite = state.whisperInvites.find((item) => item.toSeat === 3)!.id;
    step('p3', 'whisper.accept', { inviteId: invite });
    step('p1', 'whisper.invite', { seat: 4 });

    const replayed = replayEvents(metaOf(state), events);
    expect(replayed.whisperInvites).toEqual(state.whisperInvites);
    expect(replayed.whispers).toEqual(state.whispers);
  });

  it('重复或缺失序号直接拒绝，不返回残缺状态', () => {
    const journal = playedGame();
    expect(() =>
      replayEvents(metaOf(journal.state), [...journal.events, journal.events[0]!]),
    ).toThrow(/序号不连续/);
    const missing = journal.events.filter((event) => event.seq !== 3);
    expect(() => replayEvents(metaOf(journal.state), missing)).toThrow(/序号不连续/);
  });

  it('空日志恢复为初始大厅', () => {
    const state = createLobby();
    const replayed = replayEvents(metaOf(state), []);
    expect(replayed.seq).toBe(0);
    expect(replayed.phase).toBe('lobby');
    expect(replayed.seats).toHaveLength(state.seats.length);
  });
});

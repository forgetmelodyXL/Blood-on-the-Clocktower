import { describe, expect, it } from 'vitest';
import { act, createLobby, dealtGame, lobbyWithPlayers, must } from '../helpers';

function toDay(state = dealtGame()) {
  let current = state;
  let guard = 0;
  while (current.phase !== 'day') {
    current = must(current, 'st', 'phase.advance');
    guard += 1;
    if (guard > 30) throw new Error('阶段推进死循环');
  }
  return current;
}

function toNomination(state: ReturnType<typeof toDay>) {
  return must(state, 'st', 'phase.advance');
}

describe('状态机骨架', () => {
  it('建房：大厅 5 个空座，seq 从 0 开始', () => {
    const state = createLobby(5);
    expect(state.phase).toBe('lobby');
    expect(state.seats).toHaveLength(5);
    expect(state.seats.every((seat) => seat.userId === null)).toBe(true);
    expect(state.seq).toBe(1);
  });

  it('就座：重复占座与越界被拒绝', () => {
    let state = createLobby(4);
    state = must(state, 'p1', 'seat.take', { seat: 1 });
    state = must(state, 'p2', 'seat.take', { seat: 2 });
    expect(act(state, 'p9', 'seat.take', { seat: 1 })).toMatchObject({
      ok: false,
      error: { code: 'SEAT_TAKEN' },
    });
    state = must(state, 'p9', 'seat.take', { seat: 3 });
    expect(act(state, 'p10', 'seat.take', { seat: 5 })).toMatchObject({
      ok: false,
      error: { code: 'SEAT_INVALID' },
    });
    expect(act(state, 'p1', 'seat.take', { seat: 4 })).toMatchObject({
      ok: false,
      error: { code: 'SEAT_TAKEN' },
    });
  });

  it('发牌：说书人发牌后进入夜晚 1 并生成夜序', () => {
    const state = dealtGame();
    expect(state.phase).toBe('night');
    expect(state.day).toBe(1);
    expect(state.nightQueue.length).toBeGreaterThan(0);
    expect(state.seats.filter((seat) => seat.trueRoleId).length).toBe(5);
    expect(state.seats.some((seat) => seat.alignment === 'evil')).toBe(true);
  });

  it('非说书人不能发牌、推进阶段或加标记', () => {
    const lobby = lobbyWithPlayers();
    expect(act(lobby, 'p1', 'game.deal')).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FORBIDDEN' },
    });
    const state = dealtGame();
    expect(act(state, 'p1', 'phase.advance')).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FORBIDDEN' },
    });
    expect(
      act(state, 'p1', 'st.token.add', { seat: 1, token: { kind: 'drunk', expiresAt: 'dawn' } }),
    ).toMatchObject({ ok: false, error: { code: 'AUTH_FORBIDDEN' } });
  });

  it('完整白天流程：夜晚→白天→提名→投票→处决→下一夜', () => {
    let state = toDay();
    expect(state.phase).toBe('day');

    state = toNomination(state);
    expect(state.phase).toBe('nomination');

    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    expect(state.phase).toBe('voting');
    expect(state.nominations).toHaveLength(1);

    expect(act(state, 'p1', 'nomination.make', { nominee: 3 })).toMatchObject({
      ok: false,
      error: { code: 'PHASE_NOT_ALLOWED' },
    });

    state = must(state, 'p1', 'vote.cast');
    state = must(state, 'p2', 'vote.cast');
    state = must(state, 'p3', 'vote.cast');
    state = must(state, 'st', 'vote.resolve');
    // 结算只是记结果，处决留到说书人结束提名。
    expect(state.phase).toBe('nomination');
    expect(state.nominations[0]!.result).toBe('passed');
    expect(state.seats.every((seat) => seat.alive)).toBe(true);

    state = must(state, 'st', 'phase.advance');
    expect(state.phase).toBe('execution');
    expect(state.seats[1]!.alive).toBe(false);
    expect(state.executions.at(-1)).toEqual({ day: 1, seat: 2, reason: 'highest' });

    state = must(state, 'st', 'phase.advance');
    expect(state.phase).toBe('night');
    expect(state.day).toBe(2);
    expect(state.nightQueue.every((step) => step.night === 2)).toBe(true);
  });

  it('票数不过阈值不处决，进入处决阶段也不死人', () => {
    let state = toNomination(toDay());
    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    state = must(state, 'p1', 'vote.cast');
    state = must(state, 'p2', 'vote.cast');
    state = must(state, 'st', 'vote.resolve');
    expect(state.nominations[0]!.result).toBe('failed');

    state = must(state, 'st', 'phase.advance');
    expect(state.phase).toBe('execution');
    expect(state.seats.every((seat) => seat.alive)).toBe(true);
    expect(state.executions.at(-1)).toEqual({ day: 1, seat: null, reason: 'none' });
  });

  it('反对票不改变赞成票数（同一提名 3 票中 1 票反对仍不通过阈值）', () => {
    let state = toNomination(toDay());
    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    state = must(state, 'p1', 'vote.cast');
    state = must(state, 'p2', 'vote.cast');
    state = must(state, 'p3', 'vote.cast', { kind: 'against' });
    state = must(state, 'st', 'vote.resolve');
    expect(state.nominations[0]!.votes).toEqual([
      { seat: 1, kind: 'for' },
      { seat: 2, kind: 'for' },
      { seat: 3, kind: 'against' },
    ]);
    expect(state.nominations[0]!.result).toBe('failed');
  });

  it('一天多轮提名：最高赞成票被处决，同票则平票不处决', () => {
    let state = toNomination(toDay());
    // 第一轮：3 票赞成 → 2 号。
    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    state = must(state, 'p1', 'vote.cast');
    state = must(state, 'p2', 'vote.cast');
    state = must(state, 'p3', 'vote.cast');
    state = must(state, 'st', 'vote.resolve');
    expect(state.phase).toBe('nomination');

    // 第二轮：4 票赞成 → 4 号，超过第一轮的 3 票。
    state = must(state, 'p2', 'nomination.make', { nominee: 4 });
    state = must(state, 'p1', 'vote.cast');
    state = must(state, 'p2', 'vote.cast');
    state = must(state, 'p3', 'vote.cast');
    state = must(state, 'p4', 'vote.cast');
    state = must(state, 'st', 'vote.resolve');
    expect(state.nominations.map((item) => item.result)).toEqual(['passed', 'passed']);

    state = must(state, 'st', 'phase.advance');
    expect(state.phase).toBe('execution');
    expect(state.seats[1]!.alive).toBe(true);
    expect(state.seats[3]!.alive).toBe(false);
    expect(state.executions.at(-1)).toEqual({ day: 1, seat: 4, reason: 'highest' });
  });

  it('最高票并列时平票，无人被处决', () => {
    let state = toNomination(toDay());
    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    state = must(state, 'p1', 'vote.cast');
    state = must(state, 'p2', 'vote.cast');
    state = must(state, 'p3', 'vote.cast');
    state = must(state, 'st', 'vote.resolve');

    state = must(state, 'p2', 'nomination.make', { nominee: 4 });
    state = must(state, 'p3', 'vote.cast');
    state = must(state, 'p4', 'vote.cast');
    state = must(state, 'p5', 'vote.cast');
    state = must(state, 'st', 'vote.resolve');

    state = must(state, 'st', 'phase.advance');
    expect(state.phase).toBe('execution');
    expect(state.seats.every((seat) => seat.alive)).toBe(true);
    expect(state.nominations.map((item) => item.result)).toEqual(['tied', 'tied']);
    expect(state.executions.at(-1)).toEqual({ day: 1, seat: null, reason: 'tie' });
  });

  it('空座不计入存活人数（15 座只坐 2 人时两票即可处决）', () => {
    let state = createLobby(15);
    state = must(state, 'p1', 'seat.take', { seat: 1 });
    state = must(state, 'p2', 'seat.take', { seat: 2 });
    state = toDay(must(state, 'st', 'game.deal'));
    state = toNomination(state);
    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    state = must(state, 'p1', 'vote.cast');
    state = must(state, 'p2', 'vote.cast');
    state = must(state, 'st', 'vote.resolve');
    expect(state.nominations[0]!.result).toBe('passed');

    state = must(state, 'st', 'phase.advance');
    expect(state.seats[1]!.alive).toBe(false);
  });

  it('投票校验：重复投票、亡灵票一次性且只能赞成', () => {
    let state = toNomination(toDay());
    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    state = must(state, 'p1', 'vote.cast');
    expect(act(state, 'p1', 'vote.cast')).toMatchObject({
      ok: false,
      error: { code: 'VOTE_NOT_ALLOWED' },
    });

    // 手动制造一名死者，验证亡灵票只能赞成且只可用一次。
    state = {
      ...state,
      seats: state.seats.map((seat) => (seat.index === 2 ? { ...seat, alive: false } : seat)),
    };
    expect(act(state, 'p2', 'vote.cast', { kind: 'against' })).toMatchObject({
      ok: false,
      error: { code: 'VOTE_NOT_ALLOWED' },
    });
    state = must(state, 'p2', 'vote.cast');
    expect(state.seats[1]!.ghostVoteUsed).toBe(true);
    expect(state.nominations[0]!.votes.find((vote) => vote.seat === 2)?.kind).toBe('ghost');
    expect(act(state, 'p2', 'vote.cast')).toMatchObject({
      ok: false,
      error: { code: 'VOTE_NOT_ALLOWED' },
    });
  });

  it('提名校验：不能提名自己、死者不能提名', () => {
    let state = toNomination(toDay());
    expect(act(state, 'p1', 'nomination.make', { nominee: 1 })).toMatchObject({
      ok: false,
      error: { code: 'NOMINATION_NOT_ALLOWED' },
    });

    const deadNominator = {
      ...state,
      seats: state.seats.map((seat) => (seat.index === 4 ? { ...seat, alive: false } : seat)),
    };
    expect(act(deadNominator, 'p4', 'nomination.make', { nominee: 5 })).toMatchObject({
      ok: false,
      error: { code: 'NOMINATION_NOT_ALLOWED' },
    });

    state = must(state, 'p1', 'nomination.make', { nominee: 2 });
    expect(act(state, 'p5', 'nomination.make', { nominee: 3 })).toMatchObject({
      ok: false,
      error: { code: 'PHASE_NOT_ALLOWED' },
    });
  });

  it('房间设置在开局后锁定，且非说书人同样返回 SETTINGS_LOCKED', () => {
    let state = lobbyWithPlayers();
    const settings = { ...state.settings, whisperVisibility: 'hidden' as const };
    state = must(state, 'st', 'game.settings.update', { settings });
    expect(state.settings.whisperVisibility).toBe('hidden');

    expect(
      act(state, 'p1', 'game.settings.update', {
        settings: { ...settings, playerWhisperEnabled: false },
      }),
    ).toMatchObject({ ok: false, error: { code: 'SETTINGS_LOCKED' } });

    state = must(state, 'st', 'game.deal');
    expect(
      act(state, 'st', 'game.settings.update', {
        settings: { ...settings, playerWhisperEnabled: false },
      }),
    ).toMatchObject({ ok: false, error: { code: 'SETTINGS_LOCKED' } });
  });

  it('聊天走频道计划：夜间公共频道锁定、说书人私聊可用', () => {
    let state = toDay();
    state = must(state, 'p1', 'chat.send', { channel: 'public', text: '大家好' });
    expect(state.chats.at(-1)?.text).toBe('大家好');
    expect(act(state, 'p1', 'chat.send', { channel: 'dm:st:1', text: '私聊' })).toMatchObject({
      ok: true,
    });
    expect(act(state, 'p1', 'chat.send', { channel: 'dm:3:7', text: '越权' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });

    const night = dealtGame();
    expect(night.phase).toBe('night');
    expect(act(night, 'p1', 'chat.send', { channel: 'public', text: '夜间越权' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
  });

  it('标记与角色确认', () => {
    let state = dealtGame();
    state = must(state, 'st', 'st.token.add', {
      seat: 1,
      token: { kind: 'poisoned', sourceSeat: 2, expiresAt: 'dawn' },
    });
    expect(state.seats[0]!.tokens).toHaveLength(1);
    expect(act(state, 'p1', 'role.ack')).toMatchObject({ ok: true });
  });

  it('开局后不能换座，大厅离座释放座位', () => {
    let state = lobbyWithPlayers(3);
    state = must(state, 'p3', 'seat.leave');
    expect(state.seats[2]!.userId).toBeNull();
    state = must(state, 'p3', 'seat.take', { seat: 3 });
    state = must(state, 'st', 'game.deal');
    expect(act(state, 'p3', 'seat.leave')).toMatchObject({
      ok: false,
      error: { code: 'PHASE_NOT_ALLOWED' },
    });
  });
});

describe('终态 game.end（D47）', () => {
  it('只有说书人可以结束：写 GameEnded 并进入 ended', () => {
    const state = toDay();
    expect(act(state, 'p1', 'game.end')).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FORBIDDEN' },
    });

    const result = act(state, 'st', 'game.end', {}, { now: 9_999 });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.state.phase).toBe('ended');
    const ended = result.events.find((event) => event.type === 'GameEnded');
    expect(ended?.payload).toEqual({ endedBy: 'st', endedAt: 9_999 });
    expect(result.state.timer).toBeNull();
  });

  it('结束后全只读：写命令 GAME_ENDED，重复结束 GAME_ALREADY_ENDED', () => {
    const ended = must(toDay(), 'st', 'game.end');
    expect(act(ended, 'st', 'chat.send', { channel: 'public', text: '还在吗' })).toMatchObject({
      ok: false,
      error: { code: 'GAME_ENDED' },
    });
    expect(
      act(ended, 'st', 'st.token.add', {
        seat: 1,
        token: { kind: 'poisoned', expiresAt: 'dawn' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'GAME_ENDED' } });
    expect(act(ended, 'st', 'night.next')).toMatchObject({
      ok: false,
      error: { code: 'GAME_ENDED' },
    });
    expect(act(ended, 'st', 'game.end')).toMatchObject({
      ok: false,
      error: { code: 'GAME_ALREADY_ENDED' },
    });
  });
});

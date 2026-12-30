import { describe, expect, it } from 'vitest';
import { channelIdKey, type GameTruth } from '@botc/contracts';
import { planChannels } from '../../src';
import { act, createLobby, dealtGame, lobbyWithPlayers, must } from '../helpers';

function toDay(state: GameTruth = dealtGame()): GameTruth {
  let current = state;
  let guard = 0;
  while (current.phase !== 'day') {
    current = must(current, 'st', 'phase.advance');
    guard += 1;
    if (guard > 30) throw new Error('阶段推进死循环');
  }
  return current;
}

function hiddenDay(): GameTruth {
  let state = lobbyWithPlayers();
  state = must(state, 'st', 'game.settings.update', {
    settings: { ...state.settings, whisperVisibility: 'hidden' },
  });
  return toDay(must(state, 'st', 'game.deal'));
}

function openWhisper(state: GameTruth, from: string, to: string): GameTruth {
  const invite = inviteOf(state, from, to);
  expect(invite).toBeDefined();
  return must(state, to, 'whisper.accept', { inviteId: invite!.id });
}

function inviteOf(state: GameTruth, from: string, to: string) {
  const seatOf = (actor: string) => state.seats.find((seat) => seat.userId === actor)!.index;
  return state.whisperInvites.find(
    (item) => item.fromSeat === seatOf(from) && item.toSeat === seatOf(to),
  );
}

describe('耳语状态机', () => {
  it('邀请 → 接受 → 双方获得定向频道', () => {
    let state = toDay();
    const invited = act(state, 'p1', 'whisper.invite', { seat: 2 });
    expect(invited.ok).toBe(true);
    if (!invited.ok) return;
    expect(invited.events.map((event) => event.type)).toContain('WhisperInvited');
    state = invited.state;
    expect(state.whisperInvites).toHaveLength(1);

    const accepted = act(state, 'p2', 'whisper.accept', { inviteId: state.whisperInvites[0]!.id });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const opened = accepted.events.find((event) => event.type === 'WhisperOpened');
    expect(opened?.visibility).toBe('public');
    expect(accepted.state.whispers).toHaveLength(1);
    expect(accepted.state.whisperInvites).toHaveLength(0);
  });

  it('邀请自己 / 空座位 / 白天以外阶段被拒绝', () => {
    let lobby = createLobby(6);
    for (let i = 1; i <= 5; i += 1) {
      lobby = must(lobby, `p${i}`, 'seat.take', { seat: i });
    }
    const state = toDay(must(lobby, 'st', 'game.deal'));
    expect(act(state, 'p1', 'whisper.invite', { seat: 1 })).toMatchObject({
      ok: false,
      error: { code: 'WHISPER_UNAVAILABLE' },
    });
    expect(act(state, 'p1', 'whisper.invite', { seat: 6 })).toMatchObject({
      ok: false,
      error: { code: 'WHISPER_UNAVAILABLE' },
    });

    const night = dealtGame();
    expect(act(night, 'p1', 'whisper.invite', { seat: 2 })).toMatchObject({
      ok: false,
      error: { code: 'PHASE_NOT_ALLOWED' },
    });
  });

  it('对方占线时邀请照常送达；接受时自己占线返回 PEER_BUSY（hidden 合并为 UNAVAILABLE）', () => {
    for (const state of [toDay(), hiddenDay()]) {
      const hidden = state.settings.whisperVisibility === 'hidden';
      const current = openWhisper(must(state, 'p1', 'whisper.invite', { seat: 2 }), 'p1', 'p2');
      // 对方占线不预判：邀请照常进入 1 号的待处理收件箱。
      const invited = act(current, 'p3', 'whisper.invite', { seat: 1 });
      expect(invited.ok).toBe(true);
      if (!invited.ok) return;
      const pending = inviteOf(invited.state, 'p3', 'p1');
      expect(pending).toBeDefined();

      const accepted = act(invited.state, 'p1', 'whisper.accept', { inviteId: pending!.id });
      expect(accepted).toMatchObject({
        ok: false,
        error: { code: hidden ? 'WHISPER_UNAVAILABLE' : 'WHISPER_PEER_BUSY' },
      });
      // 自己占线是可恢复的：退出当前私聊后，同一张邀请可以立刻接受。
      const ended = must(invited.state, 'p1', 'whisper.end', {
        whisperId: invited.state.whispers[0]!.id,
      });
      const reopened = must(ended, 'p1', 'whisper.accept', { inviteId: pending!.id });
      expect(reopened.whispers.filter((item) => item.closedAt === null)).toHaveLength(1);
    }
  });

  it('邀请方在等待期间进入别的私聊：接受返回 PEER_BUSY，不建立第二条会话', () => {
    for (const state of [toDay(), hiddenDay()]) {
      const hidden = state.settings.whisperVisibility === 'hidden';
      // p1 先邀请 p2，随后 p1 接受 p3 的邀请进入私聊，p2 再接受 p1 的旧邀请。
      let current = must(state, 'p1', 'whisper.invite', { seat: 2 });
      current = must(current, 'p3', 'whisper.invite', { seat: 1 });
      current = must(current, 'p1', 'whisper.accept', {
        inviteId: inviteOf(current, 'p3', 'p1')!.id,
      });
      expect(current.whispers).toHaveLength(1);

      const stale = inviteOf(current, 'p1', 'p2');
      expect(stale).toBeDefined();
      const accepted = act(current, 'p2', 'whisper.accept', { inviteId: stale!.id });
      expect(accepted).toMatchObject({
        ok: false,
        error: { code: hidden ? 'WHISPER_UNAVAILABLE' : 'WHISPER_PEER_BUSY' },
      });
      if (accepted.ok) return;
      expect(current.whispers).toHaveLength(1);
    }
  });

  it('发起方自己占线返回 WHISPER_SELF_BUSY，hidden 模式也不合并', () => {
    for (const state of [toDay(), hiddenDay()]) {
      const current = openWhisper(must(state, 'p1', 'whisper.invite', { seat: 2 }), 'p1', 'p2');
      const busy = act(current, 'p1', 'whisper.invite', { seat: 3 });
      expect(busy).toMatchObject({ ok: false, error: { code: 'WHISPER_SELF_BUSY' } });
      if (busy.ok) return;
      expect(busy.error.message).toContain('2 号');
    }
  });

  it('玩家并发发起两次只有一次能建立；退出后可立即加入新私聊', () => {
    let state = toDay();
    // 一个玩家可以发出多条待回应邀请，但槽位只有一个：只有先被接受的那条能建立。
    state = must(state, 'p1', 'whisper.invite', { seat: 2 });
    state = must(state, 'p1', 'whisper.invite', { seat: 3 });
    state = must(state, 'p2', 'whisper.accept', { inviteId: inviteOf(state, 'p1', 'p2')!.id });
    expect(state.whispers).toHaveLength(1);

    const second = act(state, 'p3', 'whisper.accept', {
      inviteId: inviteOf(state, 'p1', 'p3')!.id,
    });
    expect(second).toMatchObject({ ok: false, error: { code: 'WHISPER_PEER_BUSY' } });
    if (second.ok) return;
    expect(state.whispers).toHaveLength(1);

    // 退出后槽位立刻释放，没有冷却。
    const ended = must(state, 'p1', 'whisper.end', { whisperId: state.whispers[0]!.id });
    const again = act(ended, 'p1', 'whisper.invite', { seat: 4 });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(inviteOf(again.state, 'p1', 'p4')).toBeDefined();
  });

  it('待处理邀请每座位最多 1 条，新邀请覆盖旧的', () => {
    let state = toDay();
    state = must(state, 'p1', 'whisper.invite', { seat: 3 });
    const old = inviteOf(state, 'p1', 'p3')!;
    state = must(state, 'p2', 'whisper.invite', { seat: 3 });
    expect(state.whisperInvites.filter((item) => item.toSeat === 3)).toHaveLength(1);
    expect(inviteOf(state, 'p2', 'p3')).toBeDefined();

    expect(act(state, 'p3', 'whisper.accept', { inviteId: old.id })).toMatchObject({
      ok: false,
      error: { code: 'WHISPER_UNAVAILABLE' },
    });
    state = must(state, 'p3', 'whisper.accept', { inviteId: inviteOf(state, 'p2', 'p3')!.id });
    expect(state.whispers).toHaveLength(1);
  });

  it('说书人多槽：可同时查看并在多条私聊中发言、逐个结束', () => {
    let state = toDay();
    state = openWhisper(must(state, 'p1', 'whisper.invite', { seat: 2 }), 'p1', 'p2');
    state = openWhisper(must(state, 'p3', 'whisper.invite', { seat: 4 }), 'p3', 'p4');
    expect(state.whispers).toHaveLength(2);

    const stPlan = planChannels(state, 0, 'st');
    const dmChannels = stPlan.text
      .filter((item) => item.channel.kind === 'dm')
      .map((item) => channelIdKey(item.channel));
    expect(dmChannels).toEqual(['dm:st:1', 'dm:st:2', 'dm:st:3', 'dm:st:4', 'dm:st:5']);
    expect(stPlan.canOpenWhisper).toBe(false);

    // 说书人可同时向两条私聊通道发言。
    state = must(state, 'st', 'chat.send', { channel: 'dm:st:1', text: '给 1 号' });
    state = must(state, 'st', 'chat.send', { channel: 'dm:st:3', text: '给 3 号' });
    // 玩家侧仍然只有自己那一条私聊频道（外加与说书人的私聊）。
    const playerPlan = planChannels(state, 1, 'player');
    expect(
      playerPlan.text.filter(
        (item) =>
          item.channel.kind === 'dm' &&
          item.channel.a.kind === 'seat' &&
          item.channel.b.kind === 'seat',
      ),
    ).toHaveLength(1);
    // 说书人可逐个结束，互不影响。
    state = must(state, 'st', 'whisper.end', { whisperId: state.whispers[0]!.id });
    expect(state.whispers.filter((item) => item.closedAt === null)).toHaveLength(1);
  });

  it('30 秒未响应自动失效', () => {
    const state = must(toDay(), 'p1', 'whisper.invite', { seat: 2 });
    const invite = state.whisperInvites[0]!;
    const late = act(
      state,
      'p2',
      'whisper.accept',
      { inviteId: invite.id },
      { now: invite.expiresAt },
    );
    expect(late).toMatchObject({ ok: false, error: { code: 'WHISPER_UNAVAILABLE' } });
  });

  it('被拒后 30 秒冷却，超时后可再次邀请', () => {
    let state = must(toDay(), 'p1', 'whisper.invite', { seat: 2 });
    state = must(state, 'p2', 'whisper.decline', { inviteId: state.whisperInvites[0]!.id });
    expect(act(state, 'p1', 'whisper.invite', { seat: 2 }, { now: 1_010 })).toMatchObject({
      ok: false,
      error: { code: 'WHISPER_UNAVAILABLE' },
    });
    expect(act(state, 'p1', 'whisper.invite', { seat: 2 }, { now: 31_500 })).toMatchObject({
      ok: true,
    });
  });

  it('60 秒内最多发起 3 次邀请', () => {
    let state = toDay();
    for (const target of ['p2', 'p3', 'p4']) {
      const seat = state.seats.find((item) => item.userId === target)!.index;
      state = must(state, 'p1', 'whisper.invite', { seat });
      state = openWhisper(state, 'p1', target);
      state = must(state, 'st', 'whisper.end', { whisperId: state.whispers.at(-1)!.id });
    }
    expect(act(state, 'p1', 'whisper.invite', { seat: 5 })).toMatchObject({
      ok: false,
      error: { code: 'WHISPER_RATE_LIMITED' },
    });
  });

  it('阶段切换（进入投票）强制结束耳语并清空邀请', () => {
    let state = toDay();
    state = must(state, 'p1', 'whisper.invite', { seat: 2 });
    state = openWhisper(state, 'p1', 'p2');
    expect(state.whispers[0]!.closedAt).toBeNull();

    state = must(state, 'st', 'phase.advance');
    state = must(state, 'p1', 'nomination.make', { nominee: 3 });
    expect(state.whispers[0]!.closedAt).not.toBeNull();
    expect(state.whispers[0]!.closedBy).toBe('phase');
    expect(state.whisperInvites).toHaveLength(0);
  });

  it('说书人可强制结束，非参与者不能结束', () => {
    let state = must(toDay(), 'p1', 'whisper.invite', { seat: 2 });
    state = openWhisper(state, 'p1', 'p2');
    const whisperId = state.whispers[0]!.id;
    expect(act(state, 'p3', 'whisper.end', { whisperId })).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FORBIDDEN' },
    });
    const ended = act(state, 'st', 'whisper.end', { whisperId });
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    expect(ended.state.whispers[0]!.closedBy).toBe('st');
  });

  it('hidden 模式下关系不进入公共事件，说书人仍拿到全量', () => {
    let state = must(hiddenDay(), 'p1', 'whisper.invite', { seat: 2 });
    const accepted = act(state, 'p2', 'whisper.accept', {
      inviteId: state.whisperInvites[0]!.id,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    // hidden 只对第三方隐藏：关系事件发给双方座位（说书人恒收），绝不是 public。
    expect(accepted.events.find((event) => event.type === 'WhisperOpened')?.visibility).toBe(
      'seats:1,2',
    );
    state = accepted.state;
    expect(state.settings.whisperVisibility).toBe('hidden');
  });

  it('关闭玩家耳语后不能发起', () => {
    let state = lobbyWithPlayers();
    state = must(state, 'st', 'game.settings.update', {
      settings: { ...state.settings, playerWhisperEnabled: false },
    });
    state = toDay(must(state, 'st', 'game.deal'));
    expect(act(state, 'p1', 'whisper.invite', { seat: 2 })).toMatchObject({
      ok: false,
      error: { code: 'PHASE_NOT_ALLOWED' },
    });
  });
});

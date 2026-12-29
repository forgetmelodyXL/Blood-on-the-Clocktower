import { describe, expect, it } from 'vitest';
import { act, createLobby, dealtGame, lobbyWithPlayers, must } from '../helpers';
import type { GameTruth } from '@botc/contracts';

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
  const invite = state.whisperInvites[0];
  expect(invite).toBeDefined();
  return must(state, to, 'whisper.accept', { inviteId: invite!.id });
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

  it('占线与“对方拒绝”返回同一错误码，且 hidden 模式下也一致', () => {
    for (const state of [toDay(), hiddenDay()]) {
      let current = state;
      current = must(current, 'p1', 'whisper.invite', { seat: 2 });
      current = openWhisper(current, 'p1', 'p2');

      const busy = act(current, 'p3', 'whisper.invite', { seat: 1 });
      expect(busy).toMatchObject({ ok: false, error: { code: 'WHISPER_UNAVAILABLE' } });
      if (busy.ok) return;

      let declinedState = must(current, 'p3', 'whisper.invite', { seat: 4 });
      declinedState = must(declinedState, 'p4', 'whisper.decline', {
        inviteId: declinedState.whisperInvites[0]!.id,
      });
      const declined = act(declinedState, 'p3', 'whisper.invite', { seat: 4 });
      expect(declined).toMatchObject({ ok: false, error: { code: busy.error.code } });
      if (declined.ok) return;
      expect(declined.error.message).toBe(busy.error.message);
    }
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

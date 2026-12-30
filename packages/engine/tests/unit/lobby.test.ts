import { describe, expect, it } from 'vitest';
import {
  COMMAND_TYPES,
  type CommandType,
  type GameSettings,
  type ParsedCommand,
} from '@botc/contracts';
import { assertProjectionSafe, project } from '../../src';
import {
  act,
  createLobby,
  dealtGame,
  lobbyWithPlayers,
  must,
  testScript,
  viewOf,
} from '../helpers';

/** 每条命令的最小合法负载，用于逐条断言旁观者被授权层拒绝。 */
const VALID_PAYLOADS: Record<CommandType, unknown> = {
  'game.create': {},
  'seat.take': { seat: 1 },
  'seat.leave': {},
  'role.ack': {},
  'game.deal': {},
  'night.next': {},
  'phase.advance': {},
  'nomination.make': { nominee: 1 },
  'vote.cast': {},
  'vote.resolve': {},
  'chat.send': { channel: 'public', text: '路过' },
  'whisper.invite': { seat: 1 },
  'whisper.accept': { inviteId: 'invite-1' },
  'whisper.decline': { inviteId: 'invite-1' },
  'whisper.end': { whisperId: 'whisper-1' },
  'st.token.add': { seat: 1, token: { kind: 'poisoned', expiresAt: 'dawn' } },
  'game.settings.update': { settings: undefined },
  'timer.set': { kind: 'discussion', seconds: 60 },
  'timer.clear': {},
  'game.end': {},
  'test.bot.add': {},
  'test.bot.remove': { seat: 1 },
};

/** 旁观者仍允许的两条命令：大厅就座（成员准入）与聊天（频道权限单独判定）。 */
const SPECTATOR_ALLOWED = new Set<CommandType>(['seat.take', 'chat.send']);

function settingsOf(maxPlayers: number): GameSettings {
  return {
    whisperVisibility: 'public',
    playerWhisperEnabled: true,
    publicChatLockedAtNight: true,
    maxPlayers,
    spectatorVision: 'player',
  };
}

describe('大厅人数上限（§2.17）', () => {
  it('人数上限不能低于已入座，且座位环只投影上限内的座位', () => {
    let state = createLobby(15);
    for (let i = 1; i <= 6; i += 1) state = must(state, `p${i}`, 'seat.take', { seat: i });

    expect(act(state, 'st', 'game.settings.update', { settings: settingsOf(5) })).toMatchObject({
      ok: false,
      error: { code: 'MAX_PLAYERS_BELOW_SEATED' },
    });

    state = must(state, 'st', 'game.settings.update', { settings: settingsOf(6) });
    expect(state.settings.maxPlayers).toBe(6);
    expect(viewOf(state, { kind: 'st' }).seats).toHaveLength(6);
    expect(viewOf(state, { kind: 'st' }).room).toMatchObject({ maxPlayers: 6, seated: 6 });

    // 上限外的座位不可再被占用，也不出现在玩家投影里。
    expect(act(state, 'p7', 'seat.take', { seat: 7 })).toMatchObject({
      ok: false,
      error: { code: 'SEAT_INVALID' },
    });
    expect(viewOf(state, { kind: 'spectator' }).seats).toHaveLength(6);
  });

  it('人数上限只在 5–15 之间，开局后设置锁定', () => {
    const lobby = createLobby(15);
    // 5–15 由契约 schema 保证：非法值在解析阶段就被拒绝。
    expect(() => act(lobby, 'st', 'game.settings.update', { settings: settingsOf(4) })).toThrow(
      /maxPlayers/,
    );
    const started = dealtGame(5);
    expect(act(started, 'st', 'game.settings.update', { settings: settingsOf(8) })).toMatchObject({
      ok: false,
      error: { code: 'SETTINGS_LOCKED' },
    });
  });
});

describe('旁观者授权先于投影（§2.5.2）', () => {
  it('除就座与聊天外，旁观者执行任何命令都被拒绝', () => {
    const state = dealtGame(5);
    const forbidden = COMMAND_TYPES.filter((type) => !SPECTATOR_ALLOWED.has(type));
    expect(forbidden).toHaveLength(COMMAND_TYPES.length - 2);
    for (const type of forbidden) {
      const payload =
        type === 'game.settings.update' ? { settings: state.settings } : VALID_PAYLOADS[type];
      expect(act(state, 'outsider', type as ParsedCommand['type'], payload), type).toMatchObject({
        ok: false,
        error: { code: 'AUTH_FORBIDDEN' },
      });
    }
  });

  it('大厅里旁观者仍可坐下并进入旁观频道', () => {
    const lobby = createLobby(15);
    const seated = act(lobby, 'outsider', 'seat.take', { seat: 3 });
    expect(seated.ok).toBe(true);
    expect(act(lobby, 'outsider', 'chat.send', { channel: 'public', text: '围观' }).ok).toBe(true);
  });
});

describe('旁观者两档视野（§2.5.2）', () => {
  function stVisionGame() {
    let state = lobbyWithPlayers(5);
    state = must(state, 'st', 'game.settings.update', {
      settings: { ...state.settings, spectatorVision: 'storyteller' },
    });
    return must(state, 'st', 'game.deal');
  }

  it('说书人视野旁观拿 ST 形字段，但 canAct 全 false', () => {
    const state = stVisionGame();
    const view = project(
      state,
      { kind: 'spectator' },
      {
        now: 5_000,
        script: testScript,
        connected: () => true,
      },
    );
    expect(view.me.view).toBe('spectator');
    expect(view.me.canAct).toEqual({ nominate: false, vote: false, whisper: false });
    expect(view.room.spectatorVision).toBe('storyteller');
    expect(view.me.seat).toBeNull();
    expect('nightQueue' in view && view.nightQueue.length > 0).toBe(true);
    expect(view.seats.some((seat) => 'trueRole' in seat)).toBe(true);
    // 该分支允许出现 ST 字段，但断言函数仍必须放行而不是误报。
    expect(() => assertProjectionSafe(view)).not.toThrow();
  });

  it('玩家视野旁观与玩家视图任何层级都不出现 ST 键', () => {
    const state = lobbyWithPlayers(5);
    const spectator = viewOf(state, { kind: 'spectator' });
    const player = viewOf(state, { kind: 'player', seat: 1 });
    for (const view of [spectator, player]) {
      const text = JSON.stringify(view);
      for (const key of [
        'trueRole',
        'trueRoleId',
        'tokens',
        'grimoire',
        'nightQueue',
        'nightLog',
      ]) {
        expect(text.includes(`"${key}"`), key).toBe(false);
      }
      expect(() => assertProjectionSafe(view)).not.toThrow();
    }
    expect(spectator.room.spectatorVision).toBe('player');
    expect(spectator.room.hasPassword).toBe(false);
  });
});

describe('结束对局（§2.17 / D47）', () => {
  it('说书人结束后全员只读，重复结束返回已结束', () => {
    const ended = must(dealtGame(5), 'st', 'game.end');
    expect(ended.phase).toBe('ended');
    expect(act(ended, 'p1', 'chat.send', { channel: 'public', text: '还在吗' })).toMatchObject({
      ok: false,
      error: { code: 'GAME_ENDED' },
    });
    expect(act(ended, 'st', 'game.end')).toMatchObject({
      ok: false,
      error: { code: 'GAME_ALREADY_ENDED' },
    });
  });
});

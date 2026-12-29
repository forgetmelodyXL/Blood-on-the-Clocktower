import { describe, expect, it } from 'vitest';
import { parseCommand, type GameTruth, type Viewer } from '@botc/contracts';
import { apply, createGame, type ScriptRules } from '../../src';
import { ctxFor, lobbyWithPlayers, nextId, testScript } from '../helpers';

const baronScript: ScriptRules = {
  id: 'baron-test',
  name: '男爵测试',
  isCustom: true,
  setupRatios: [{ players: 5, townsfolk: 3, outsider: 0, minion: 1, demon: 1, travelers: 0 }],
  roles: [
    {
      id: 'washerwoman',
      nameZh: 'washerwoman',
      abilityText: 'washerwoman 能力',
      team: 'townsfolk',
      firstNight: 0,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'chef',
      nameZh: 'chef',
      abilityText: 'chef 能力',
      team: 'townsfolk',
      firstNight: 1,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'monk',
      nameZh: 'monk',
      abilityText: 'monk 能力',
      team: 'townsfolk',
      firstNight: 0,
      otherNight: 1,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'soldier',
      nameZh: 'soldier',
      abilityText: 'soldier 能力',
      team: 'townsfolk',
      firstNight: 0,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'butler',
      nameZh: 'butler',
      abilityText: 'butler 能力',
      team: 'outsider',
      firstNight: 0,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'drunk',
      nameZh: 'drunk',
      abilityText: 'drunk 能力',
      team: 'outsider',
      firstNight: 0,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'recluse',
      nameZh: 'recluse',
      abilityText: 'recluse 能力',
      team: 'outsider',
      firstNight: 0,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'saint',
      nameZh: 'saint',
      abilityText: 'saint 能力',
      team: 'outsider',
      firstNight: 0,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
    },
    {
      id: 'baron',
      nameZh: 'baron',
      abilityText: 'baron 能力',
      team: 'minion',
      firstNight: 0,
      otherNight: 0,
      prompt: null,
      reminderTokens: [],
      setup: { townsfolk: -2, outsider: 2, minion: 0, demon: 0, travelers: 0 },
    },
    {
      id: 'imp',
      nameZh: '小恶魔',
      abilityText: '小恶魔能力',
      team: 'demon',
      firstNight: 0,
      otherNight: 2,
      prompt: null,
      reminderTokens: [],
    },
  ],
};

function run(
  state: GameTruth,
  script: ScriptRules,
  actor: string,
  viewer: Viewer,
  type: string,
  payload: unknown = {},
) {
  const parsed = parseCommand({ id: nextId(), type, payload });
  if (!parsed.ok) throw new Error(parsed.message);
  return apply(state, parsed.command, { ...ctxFor(actor, viewer), script });
}

function createWith(script: ScriptRules, count = 5): GameTruth {
  return createGame(
    { id: 'setup-game', roomCode: 'SETUP1', scriptId: script.id, seatCount: count },
    { ...ctxFor('st', { kind: 'st' }), script },
  ).state;
}

function seatAll(state: GameTruth, script: ScriptRules, count = 5): GameTruth {
  let current = state;
  for (let i = 1; i <= count; i += 1) {
    const result = run(current, script, `p${i}`, { kind: 'player', seat: i }, 'seat.take', {
      seat: i,
    });
    if (!result.ok) throw new Error(result.error.message);
    current = result.state;
  }
  return current;
}

function teams(state: GameTruth, script: ScriptRules): Record<string, number> {
  const count: Record<string, number> = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
  for (const seat of state.seats) {
    const role = script.roles.find((item) => item.id === seat.trueRoleId);
    if (role) count[role.team] = (count[role.team] ?? 0) + 1;
  }
  return count;
}

describe('配板与发牌校验', () => {
  it('自动发牌时男爵把 5 人板调整为 1 镇民 / 2 外来者 / 1 爪牙 / 1 恶魔', () => {
    const lobby = seatAll(createWith(baronScript), baronScript);
    const result = run(lobby, baronScript, 'st', { kind: 'st' }, 'game.deal');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(teams(result.state, baronScript)).toEqual({
      townsfolk: 1,
      outsider: 2,
      minion: 1,
      demon: 1,
    });
    expect(result.state.seats.some((seat) => seat.trueRoleId === 'baron')).toBe(true);
  });

  it('2 人局抽到男爵也不会发牌失败（按位移可行性过滤爪牙）', () => {
    // 2 人回退配比是 0 镇民 / 0 外来者；男爵 -2 镇民必然为负，必须被排除出抽取池。
    const script: ScriptRules = {
      ...testScript,
      roles: [
        ...testScript.roles,
        {
          id: 'baron',
          nameZh: '男爵',
          abilityText: '男爵能力',
          team: 'minion',
          firstNight: 0,
          otherNight: 0,
          prompt: null,
          reminderTokens: [],
          setup: { townsfolk: -2, outsider: 2, minion: 0, demon: 0, travelers: 0 },
        },
      ],
    };
    const lobby = seatAll(createWith(script, 2), script, 2);
    const result = run(lobby, script, 'st', { kind: 'st' }, 'game.deal');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.seats.some((seat) => seat.trueRoleId === 'baron')).toBe(false);
    expect(result.state.seats.some((seat) => seat.trueRoleId === 'poisoner')).toBe(true);
    expect(teams(result.state, script)).toEqual({
      townsfolk: 0,
      outsider: 0,
      minion: 1,
      demon: 1,
    });
  });

  it('手动发牌同样按 setup 位移校验', () => {
    const lobby = seatAll(createWith(baronScript), baronScript);
    const valid = run(lobby, baronScript, 'st', { kind: 'st' }, 'game.deal', {
      assignments: [
        { seat: 1, trueRoleId: 'imp' },
        { seat: 2, trueRoleId: 'baron' },
        { seat: 3, trueRoleId: 'monk' },
        { seat: 4, trueRoleId: 'butler' },
        { seat: 5, trueRoleId: 'drunk' },
      ],
    });
    expect(valid.ok).toBe(true);

    const invalid = run(lobby, baronScript, 'st', { kind: 'st' }, 'game.deal', {
      assignments: [
        { seat: 1, trueRoleId: 'imp' },
        { seat: 2, trueRoleId: 'baron' },
        { seat: 3, trueRoleId: 'monk' },
        { seat: 4, trueRoleId: 'chef' },
        { seat: 5, trueRoleId: 'soldier' },
      ],
    });
    expect(invalid).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND' } });
  });

  it('手动发牌拒绝重复角色与错误阵营数量', () => {
    const lobby = lobbyWithPlayers(5);
    const duplicate = run(lobby, testScript, 'st', { kind: 'st' }, 'game.deal', {
      assignments: [
        { seat: 1, trueRoleId: 'imp' },
        { seat: 2, trueRoleId: 'poisoner' },
        { seat: 3, trueRoleId: 'monk' },
        { seat: 4, trueRoleId: 'chef' },
        { seat: 5, trueRoleId: 'chef' },
      ],
    });
    expect(duplicate).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND' } });

    const wrongTeams = run(lobby, testScript, 'st', { kind: 'st' }, 'game.deal', {
      assignments: [
        { seat: 1, trueRoleId: 'imp' },
        { seat: 2, trueRoleId: 'poisoner' },
        { seat: 3, trueRoleId: 'monk' },
        { seat: 4, trueRoleId: 'chef' },
        { seat: 5, trueRoleId: 'butler' },
      ],
    });
    expect(wrongTeams).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND' } });

    const valid = run(lobby, testScript, 'st', { kind: 'st' }, 'game.deal', {
      assignments: [
        { seat: 1, trueRoleId: 'imp' },
        { seat: 2, trueRoleId: 'poisoner' },
        { seat: 3, trueRoleId: 'monk' },
        { seat: 4, trueRoleId: 'chef' },
        { seat: 5, trueRoleId: 'washerwoman' },
      ],
    });
    expect(valid.ok).toBe(true);
  });
});

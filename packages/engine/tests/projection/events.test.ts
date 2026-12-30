import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GAME_SETTINGS,
  EVENT_TYPES,
  type EventPayloads,
  type EventType,
  type EventVisibility,
  type Viewer,
} from '@botc/contracts';
import { assertEventPayloadSafe, canReceiveEvent } from '../../src';

/**
 * 越权测试基线（M5）：覆盖**每一种**事件类型。
 * - 路由：visibility → 收件人矩阵（ST / 两个玩家 / 旁观）。
 * - 载荷：非 ST 事件不得含 ST 专属键；键集合快照防止公开事件偷偷加字段。
 * - 新增事件类型时，`FIXTURES` / `CANONICAL_VISIBILITY` 缺项会直接编译失败。
 */
const FIXTURES: { [K in EventType]: EventPayloads[K] } = {
  GameCreated: {
    gameId: 'game-1',
    roomCode: 'ABC123',
    scriptId: 'tb',
    settings: DEFAULT_GAME_SETTINGS,
  },
  SeatTaken: { seat: 2, nickname: 'P2' },
  SeatLeft: { seat: 2 },
  RoleAssigned: {
    seat: 1,
    trueRoleId: 'washerwoman',
    shownRoleId: 'washerwoman',
    alignment: 'good',
  },
  RolesDealt: { count: 5 },
  RoleAcked: { seat: 1 },
  PhaseChanged: { phase: 'day', day: 1 },
  NightQueueBuilt: {
    steps: [
      {
        id: 'step-1',
        night: 1,
        roleId: 'washerwoman',
        seatIndex: 1,
        prompt: 'A',
        status: 'pending',
      },
    ],
  },
  NightStepResolved: { stepId: 'step-1', roleId: 'washerwoman', seatIndex: 1, note: null },
  NightInfoDelivered: { seat: 1, text: '你看到两个玩家中有一个是间谍' },
  PlayerWoken: { seat: 1, night: 1 },
  NominationMade: {
    nominationId: 'n1',
    nominatorSeat: 1,
    nomineeSeat: 2,
    kind: 'execution',
  },
  VoteCast: { nominationId: 'n1', seat: 1, kind: 'for' },
  NominationResolved: { nominationId: 'n1', result: 'passed', forCount: 3, threshold: 3 },
  ExecutionResolved: { day: 1, seat: 2, reason: 'highest' },
  SeatDied: { seat: 2, cause: 'execution' },
  TokenAdded: { seat: 2, token: { kind: 'poisoned', sourceSeat: 1, expiresAt: 'dawn' } },
  ChatMessageSent: {
    messageId: 'm1',
    channel: { kind: 'group', id: 'public' },
    senderSeat: 1,
    text: 'hi',
  },
  PublicChatCleared: { clearedAt: 1_000 },
  WhisperInvited: { inviteId: 'i1', fromSeat: 1, toSeat: 2 },
  WhisperOpened: { whisperId: 'w1', a: 1, b: 2 },
  WhisperDeclined: { inviteId: 'i1', fromSeat: 1 },
  WhisperClosed: { whisperId: 'w1', a: 1, b: 2, closedBy: 'st', closedSeat: null },
  SettingsUpdated: { settings: DEFAULT_GAME_SETTINGS },
  TimerSet: { kind: 'discussion', endsAt: 1_000 },
  TimerCleared: { reason: 'manual' },
  GameEnded: { endedBy: 'st-user', endedAt: 1_000 },
};

/** 每种事件在本局中的标准可见范围（事件可能按上下文升级/降级，但基线固定）。 */
const CANONICAL_VISIBILITY: { [K in EventType]: EventVisibility } = {
  GameCreated: 'public',
  SeatTaken: 'public',
  SeatLeft: 'public',
  RoleAssigned: 'st',
  RolesDealt: 'public',
  RoleAcked: 'public',
  PhaseChanged: 'public',
  NightQueueBuilt: 'st',
  NightStepResolved: 'st',
  NightInfoDelivered: 'seat:1',
  PlayerWoken: 'seat:1',
  NominationMade: 'public',
  VoteCast: 'public',
  NominationResolved: 'public',
  ExecutionResolved: 'public',
  SeatDied: 'public',
  TokenAdded: 'st',
  ChatMessageSent: 'public',
  PublicChatCleared: 'public',
  WhisperInvited: 'seat:2',
  WhisperOpened: 'public',
  WhisperDeclined: 'seat:2',
  WhisperClosed: 'public',
  SettingsUpdated: 'public',
  TimerSet: 'public',
  TimerCleared: 'public',
  GameEnded: 'public',
};

const viewers: Record<string, Viewer> = {
  st: { kind: 'st' },
  seat2: { kind: 'player', seat: 2 },
  seat3: { kind: 'player', seat: 3 },
  spectator: { kind: 'spectator' },
};

function keyPaths(node: unknown, prefix = ''): string[] {
  if (Array.isArray(node)) {
    return node.flatMap((item, index) => keyPaths(item, `${prefix}[${index}]`));
  }
  if (node && typeof node === 'object') {
    return Object.keys(node as Record<string, unknown>)
      .sort()
      .flatMap((key) => [
        prefix ? `${prefix}.${key}` : key,
        ...keyPaths((node as Record<string, unknown>)[key], `${prefix}.${key}`),
      ]);
  }
  return [prefix];
}

describe('事件越权基线（全部事件类型）', () => {
  it('基线覆盖了 EVENT_TYPES 的每一种事件', () => {
    expect(Object.keys(FIXTURES).sort()).toEqual([...EVENT_TYPES].sort());
    expect(Object.keys(CANONICAL_VISIBILITY).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it('visibility → 收件人矩阵', () => {
    const matrix: Record<string, Record<string, boolean>> = {};
    for (const visibility of ['public', 'st', 'seat:2', 'seat:3'] as const) {
      matrix[visibility] = Object.fromEntries(
        Object.entries(viewers).map(([name, viewer]) => [
          name,
          canReceiveEvent(visibility, viewer),
        ]),
      );
    }
    expect(matrix).toEqual({
      public: { st: true, seat2: true, seat3: true, spectator: true },
      st: { st: true, seat2: false, seat3: false, spectator: false },
      'seat:2': { st: true, seat2: true, seat3: false, spectator: false },
      'seat:3': { st: true, seat2: false, seat3: true, spectator: false },
    });
  });

  it('每种事件的载荷键集合基线', () => {
    const baseline = Object.fromEntries(
      EVENT_TYPES.map((type) => [
        type,
        { visibility: CANONICAL_VISIBILITY[type], keys: keyPaths(FIXTURES[type]) },
      ]),
    );
    expect(baseline).toMatchSnapshot();
  });

  it('非 ST 可见的事件载荷不含 ST 专属键', () => {
    for (const type of EVENT_TYPES) {
      const visibility = CANONICAL_VISIBILITY[type];
      expect(() =>
        assertEventPayloadSafe({ type, visibility, payload: FIXTURES[type] }),
      ).not.toThrow();
    }
  });

  it('把 ST 专属载荷按公开下发会被深扫拦下', () => {
    expect(() =>
      assertEventPayloadSafe({
        type: 'RoleAssigned',
        visibility: 'public',
        payload: FIXTURES.RoleAssigned,
      }),
    ).toThrow(/泄漏/);
    expect(() =>
      assertEventPayloadSafe({
        type: 'NightQueueBuilt',
        visibility: 'public',
        payload: { nightQueue: [] },
      }),
    ).toThrow(/泄漏/);

    // 这三类事件必须始终标 `st`，不能靠深扫兜底。
    expect(
      ['RoleAssigned', 'NightQueueBuilt', 'TokenAdded'].map(
        (type) => CANONICAL_VISIBILITY[type as EventType],
      ),
    ).toEqual(['st', 'st', 'st']);
  });

  it('ST 可见的事件在矩阵里只投递给说书人', () => {
    for (const type of EVENT_TYPES) {
      const visibility = CANONICAL_VISIBILITY[type];
      expect(canReceiveEvent(visibility, viewers.st!)).toBe(true);
      if (visibility === 'st') {
        expect(canReceiveEvent(visibility, viewers.seat2!)).toBe(false);
        expect(canReceiveEvent(visibility, viewers.spectator!)).toBe(false);
      }
    }
  });
});

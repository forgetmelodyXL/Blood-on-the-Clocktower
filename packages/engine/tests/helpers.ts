import {
  parseCommand,
  type GameEvent,
  type GameTruth,
  type ParsedCommand,
  type Viewer,
} from '@botc/contracts';
import {
  apply,
  createGame,
  project,
  type ActorContext,
  type EngineResult,
  type ProjectContext,
  type ScriptRules,
} from '../src';

export const testScript: ScriptRules = {
  id: 'tb-test',
  name: '测试剧本',
  isCustom: false,
  setupRatios: [{ players: 5, townsfolk: 3, outsider: 0, minion: 1, demon: 1, travelers: 0 }],
  roles: [
    {
      id: 'washerwoman',
      nameZh: '洗衣妇',
      abilityText: '测试能力 A',
      team: 'townsfolk',
      firstNight: 1,
      otherNight: 0,
      prompt: 'A',
      reminderTokens: [],
    },
    {
      id: 'chef',
      nameZh: '厨师',
      abilityText: '测试能力 B',
      team: 'townsfolk',
      firstNight: 2,
      otherNight: 0,
      prompt: 'B',
      reminderTokens: [],
    },
    {
      id: 'monk',
      nameZh: '僧侣',
      abilityText: '测试能力 C',
      team: 'townsfolk',
      firstNight: 0,
      otherNight: 1,
      prompt: 'C',
      reminderTokens: ['protected'],
    },
    {
      id: 'butler',
      nameZh: '管家',
      abilityText: '测试能力 D',
      team: 'outsider',
      firstNight: 3,
      otherNight: 2,
      prompt: 'D',
      reminderTokens: ['master'],
    },
    {
      id: 'poisoner',
      nameZh: '投毒者',
      abilityText: '测试能力 E',
      team: 'minion',
      firstNight: 4,
      otherNight: 3,
      prompt: 'E',
      reminderTokens: ['poisoned'],
    },
    {
      id: 'imp',
      nameZh: '小恶魔',
      abilityText: '测试能力 F',
      team: 'demon',
      firstNight: 0,
      otherNight: 4,
      prompt: 'F',
      reminderTokens: [],
    },
  ],
};

let idCounter = 0;
export function nextId(): string {
  idCounter += 1;
  return `id-${idCounter}`;
}

export function ctxFor(
  userId: string,
  viewer: Viewer,
  options: { now?: number; random?: () => number } = {},
): ActorContext {
  return {
    now: options.now ?? 1_000,
    userId,
    nickname: userId.toUpperCase(),
    viewer,
    ids: nextId,
    random: options.random ?? (() => 0.42),
    script: testScript,
  };
}

export function createLobby(seatCount = 5): GameTruth {
  const result = createGame(
    { id: 'game-1', roomCode: 'ABC123', scriptId: 'tb-test', seatCount },
    ctxFor('st', { kind: 'st' }),
  );
  return result.state;
}

export function act(
  state: GameTruth,
  actorId: string,
  type: ParsedCommand['type'],
  payload: unknown = {},
  options: { now?: number } = {},
): EngineResult {
  const seat = state.seats.find((item) => item.userId === actorId);
  const viewer: Viewer =
    state.stUserId === actorId
      ? { kind: 'st' }
      : seat
        ? { kind: 'player', seat: seat.index }
        : { kind: 'spectator' };
  const parsed = parseCommand({ id: nextId(), type, payload });
  if (!parsed.ok) throw new Error(`命令不合法: ${parsed.message}`);
  return apply(state, parsed.command, ctxFor(actorId, viewer, options));
}

export function must(
  state: GameTruth,
  actorId: string,
  type: ParsedCommand['type'],
  payload: unknown = {},
  options: { now?: number } = {},
): GameTruth {
  const result = act(state, actorId, type, payload, options);
  if (!result.ok) throw new Error(`${type} 失败: ${result.error.code} ${result.error.message}`);
  return result.state;
}

/** 建房 + 5 人就座（p1..p5），返回大厅状态。 */
export function lobbyWithPlayers(count = 5): GameTruth {
  let state = createLobby(count);
  for (let i = 1; i <= count; i += 1) {
    state = must(state, `p${i}`, 'seat.take', { seat: i });
  }
  return state;
}

/** 发牌后的状态（夜晚 1）。 */
export function dealtGame(count = 5): GameTruth {
  return must(lobbyWithPlayers(count), 'st', 'game.deal');
}

export function phaseOf(state: GameTruth): string {
  return state.phase;
}

export interface Journal {
  state: GameTruth;
  events: GameEvent[];
}

/** 顺序执行若干命令并收集引擎产生的事件，用于回放与复盘导出测试。 */
export function runJournal(
  state: GameTruth,
  steps: Array<[actor: string, type: ParsedCommand['type'], payload?: unknown]>,
): Journal {
  let current = state;
  const events: GameEvent[] = [];
  for (const [actor, type, payload] of steps) {
    const result = act(current, actor, type, payload);
    if (!result.ok) throw new Error(`${type} 失败: ${result.error.code} ${result.error.message}`);
    current = result.state;
    events.push(...result.events);
  }
  return { state: current, events };
}

/** 反复由说书人推进阶段直到目标阶段，事件追加到 `events`（默认新数组）。 */
export function advanceUntil(
  state: GameTruth,
  phase: GameTruth['phase'],
  events: GameEvent[] = [],
): Journal {
  let current = state;
  const collected = [...events];
  let guard = 0;
  while (current.phase !== phase) {
    const result = act(current, 'st', 'phase.advance');
    if (!result.ok) throw new Error(`阶段推进失败: ${result.error.code} ${result.error.message}`);
    current = result.state;
    collected.push(...result.events);
    guard += 1;
    if (guard > 40) throw new Error('阶段推进死循环');
  }
  return { state: current, events: collected };
}

/** 测试用投影：默认服务端时间固定、已就座即在线；需要断言 presence 时再显式覆盖。 */
export function viewOf(
  state: GameTruth,
  viewer: Viewer,
  options: { now?: number; connected?: (seat: number) => boolean } = {},
) {
  const ctx: ProjectContext = {
    now: options.now ?? 5_000,
    script: testScript,
    connected:
      options.connected ??
      ((seat) => state.seats.some((item) => item.index === seat && item.userId !== null)),
  };
  return project(state, viewer, ctx);
}

import { DEFAULT_GAME_SETTINGS } from '@botc/contracts';
import type {
  EventPayloads,
  EventVisibility,
  GameEvent,
  GameSettings,
  GameTruth,
} from '@botc/contracts';
import type { ActorContext, CreateGameInput, EngineSuccess } from './types';

export const DEFAULT_SEAT_COUNT = 15;
export const MIN_SEAT_COUNT = 2;
export const MAX_SEAT_COUNT = 20;

export function createGame(input: CreateGameInput, ctx: ActorContext): EngineSuccess {
  const seatCount = Math.min(
    MAX_SEAT_COUNT,
    Math.max(MIN_SEAT_COUNT, input.seatCount ?? DEFAULT_SEAT_COUNT),
  );
  const settings: GameSettings = { ...DEFAULT_GAME_SETTINGS, ...input.settings };

  const state: GameTruth = {
    id: input.id,
    roomCode: input.roomCode,
    scriptId: input.scriptId,
    stUserId: ctx.userId,
    isTest: input.isTest === true,
    phase: 'lobby',
    day: 0,
    seq: 0,
    seats: Array.from({ length: seatCount }, (_, i) => ({
      index: i + 1,
      userId: null,
      nickname: null,
      alive: true,
      ghostVoteUsed: false,
      trueRoleId: null,
      shownRoleId: null,
      alignment: 'good' as const,
      nominatedToday: false,
      hasNominatedToday: false,
      isBot: false,
      tokens: [],
    })),
    nominations: [],
    executions: [],
    nightQueue: [],
    nightLog: [],
    winner: null,
    settings,
    timer: null,
    whispers: [],
    whisperInvites: [],
    whisperCooldowns: [],
    whisperInviteLog: [],
    chats: [],
    publicChatClearedAt: null,
  };

  const events: GameEvent[] = [];
  const emit = createEmitter(state, events, ctx);
  emit(
    'GameCreated',
    {
      gameId: state.id,
      roomCode: state.roomCode,
      scriptId: state.scriptId,
      settings,
    },
    'public',
  );
  return { ok: true, state, events };
}

export interface Emit {
  <K extends keyof EventPayloads>(
    type: K,
    payload: EventPayloads[K],
    visibility: EventVisibility,
  ): void;
}

/** 事件是唯一的状态变更来源：每次 emit 都推进 `seq`。 */
export function createEmitter(state: GameTruth, events: GameEvent[], ctx: ActorContext): Emit {
  return (type, payload, visibility) => {
    state.seq += 1;
    events.push({
      seq: state.seq,
      type,
      payload,
      visibility,
      at: ctx.now,
      actorUserId: ctx.userId,
    } as GameEvent);
  };
}

export function seatOf(truth: GameTruth, userId: string) {
  return truth.seats.find((seat) => seat.userId === userId) ?? null;
}

export function isStoryteller(truth: GameTruth, ctx: ActorContext): boolean {
  return ctx.viewer.kind === 'st' && truth.stUserId === ctx.userId;
}

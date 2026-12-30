import { channelIdKey, type GameEvent, type GameSettings, type GameTruth } from '@botc/contracts';
import {
  WHISPER_CLOSING_PHASES,
  WHISPER_DECLINE_COOLDOWN_MS,
  WHISPER_INVITE_TTL_MS,
} from './whisper';

/**
 * 重放所需的、事件之外的身份信息。事件日志只记录变化，
 * 对局 id / 座位数 / 房主这类创建时确定的常量从 `games` 行读取。
 */
export interface ReplayMeta {
  id: string;
  roomCode: string;
  scriptId: string;
  stUserId: string;
  seatCount: number;
  settings: GameSettings;
  /** 旧快照没有该列时按正式局处理。 */
  isTest?: boolean;
}

export class ReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayError';
  }
}

function emptyTruth(meta: ReplayMeta): GameTruth {
  return {
    id: meta.id,
    roomCode: meta.roomCode,
    scriptId: meta.scriptId,
    stUserId: meta.stUserId,
    isTest: meta.isTest ?? false,
    phase: 'lobby',
    day: 0,
    seq: 0,
    seats: Array.from({ length: meta.seatCount }, (_, i) => ({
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
    settings: { ...meta.settings },
    timer: null,
    whispers: [],
    whisperInvites: [],
    whisperCooldowns: [],
    whisperInviteLog: [],
    chats: [],
    publicChatClearedAt: null,
  };
}

function seatAt(state: GameTruth, index: number) {
  const seat = state.seats.find((item) => item.index === index);
  if (!seat) throw new ReplayError(`事件引用了不存在的座位: ${index}`);
  return seat;
}

function applyEvent(state: GameTruth, event: GameEvent): void {
  switch (event.type) {
    case 'GameCreated': {
      if (event.payload.gameId !== state.id) {
        throw new ReplayError(`GameCreated 对局 id 不一致: ${event.payload.gameId}`);
      }
      state.settings = { ...event.payload.settings };
      return;
    }
    case 'SeatTaken': {
      const seat = seatAt(state, event.payload.seat);
      seat.userId = event.actorUserId;
      seat.nickname = event.payload.nickname;
      seat.isBot = event.payload.isBot === true;
      return;
    }
    case 'SeatLeft': {
      const seat = seatAt(state, event.payload.seat);
      seat.userId = null;
      seat.nickname = null;
      seat.isBot = false;
      return;
    }
    case 'RoleAssigned': {
      const seat = seatAt(state, event.payload.seat);
      seat.trueRoleId = event.payload.trueRoleId;
      seat.shownRoleId = event.payload.shownRoleId;
      seat.alignment = event.payload.alignment;
      seat.alive = true;
      seat.ghostVoteUsed = false;
      seat.nominatedToday = false;
      seat.hasNominatedToday = false;
      seat.tokens = [];
      return;
    }
    case 'RolesDealt':
      state.day = 1;
      return;
    case 'RoleAcked':
      return;
    case 'NightQueueBuilt':
      state.nightQueue = event.payload.steps.map((step) => ({ ...step }));
      return;
    case 'NightStepResolved': {
      const step = state.nightQueue.find((item) => item.id === event.payload.stepId);
      if (step) step.status = 'done';
      state.nightLog.push({
        id: event.payload.stepId,
        night: step?.night ?? state.day,
        roleId: event.payload.roleId,
        seatIndex: event.payload.seatIndex,
        actorSeat: event.payload.seatIndex,
        text: event.payload.note ?? '',
        at: event.at,
      });
      return;
    }
    case 'PhaseChanged': {
      state.phase = event.payload.phase;
      state.day = event.payload.day;
      // 阶段切换隐式清空计时器，不额外发事件。
      state.timer = null;
      if (event.payload.phase === 'day') {
        for (const seat of state.seats) {
          seat.nominatedToday = false;
          seat.hasNominatedToday = false;
        }
      }
      if (WHISPER_CLOSING_PHASES.has(event.payload.phase)) state.whisperInvites = [];
      return;
    }
    case 'NominationMade':
      seatAt(state, event.payload.nominatorSeat).hasNominatedToday = true;
      seatAt(state, event.payload.nomineeSeat).nominatedToday = true;
      state.nominations.push({
        id: event.payload.nominationId,
        day: state.day,
        nominatorSeat: event.payload.nominatorSeat,
        nomineeSeat: event.payload.nomineeSeat,
        kind: event.payload.kind,
        votes: [],
        result: 'pending',
      });
      return;
    case 'VoteCast': {
      const nomination = state.nominations.find((item) => item.id === event.payload.nominationId);
      if (!nomination)
        throw new ReplayError(`投票引用了不存在的提名: ${event.payload.nominationId}`);
      if (!nomination.votes.some((vote) => vote.seat === event.payload.seat)) {
        nomination.votes.push({ seat: event.payload.seat, kind: event.payload.kind });
      }
      if (event.payload.kind === 'ghost') seatAt(state, event.payload.seat).ghostVoteUsed = true;
      return;
    }
    case 'NominationResolved': {
      const nomination = state.nominations.find((item) => item.id === event.payload.nominationId);
      if (!nomination)
        throw new ReplayError(`结算引用了不存在的提名: ${event.payload.nominationId}`);
      nomination.result = event.payload.result;
      return;
    }
    case 'ExecutionResolved':
      state.executions.push({
        day: event.payload.day,
        seat: event.payload.seat,
        reason: event.payload.reason,
      });
      return;
    case 'SeatDied':
      seatAt(state, event.payload.seat).alive = false;
      return;
    case 'TokenAdded':
      seatAt(state, event.payload.seat).tokens.push({ ...event.payload.token });
      return;
    case 'ChatMessageSent': {
      const rawChannel: unknown = event.payload.channel;
      state.chats.push({
        id: event.payload.messageId,
        channel: typeof rawChannel === 'string' ? rawChannel : channelIdKey(event.payload.channel),
        senderSeat: event.payload.senderSeat,
        text: event.payload.text,
        at: event.at,
        ...(event.payload.system ? { system: true } : {}),
      });
      return;
    }
    case 'PublicChatCleared':
      state.publicChatClearedAt = event.payload.clearedAt;
      return;
    case 'WhisperInvited':
      // 与在线一致：每座位收件箱最多 1 条，新邀请覆盖旧的（D40）。
      state.whisperInvites = state.whisperInvites.filter(
        (item) => item.toSeat !== event.payload.toSeat,
      );
      state.whisperInvites.push({
        id: event.payload.inviteId,
        fromSeat: event.payload.fromSeat,
        toSeat: event.payload.toSeat,
        createdAt: event.at,
        expiresAt: event.at + WHISPER_INVITE_TTL_MS,
      });
      state.whisperInviteLog.push({ seat: event.payload.fromSeat, at: event.at });
      return;
    case 'WhisperOpened':
      // 接受后只清这一对之间的邀请，其它待回应邀请保留（与 accept 同口径）。
      state.whisperInvites = state.whisperInvites.filter(
        (item) =>
          !(
            (item.fromSeat === event.payload.a && item.toSeat === event.payload.b) ||
            (item.fromSeat === event.payload.b && item.toSeat === event.payload.a)
          ),
      );
      state.whispers.push({
        id: event.payload.whisperId,
        a: event.payload.a,
        b: event.payload.b,
        startedAt: event.at,
        closedAt: null,
        closedBy: null,
      });
      return;
    case 'WhisperDeclined': {
      const invite = state.whisperInvites.find((item) => item.id === event.payload.inviteId);
      state.whisperInvites = state.whisperInvites.filter(
        (item) => item.id !== event.payload.inviteId,
      );
      if (invite) {
        state.whisperCooldowns.push({
          fromSeat: invite.fromSeat,
          toSeat: invite.toSeat,
          until: event.at + WHISPER_DECLINE_COOLDOWN_MS,
        });
      }
      return;
    }
    case 'WhisperClosed': {
      const whisper = state.whispers.find((item) => item.id === event.payload.whisperId);
      if (whisper) {
        whisper.closedAt = event.at;
        whisper.closedBy = event.payload.closedBy;
      }
      return;
    }
    case 'SettingsUpdated':
      state.settings = { ...event.payload.settings };
      return;
    case 'TimerSet':
      state.timer = { kind: event.payload.kind, endsAt: event.payload.endsAt };
      return;
    case 'NightInfoDelivered':
      // 投递即事实，不改变状态；玩家个人日志由日志页按事件派生（D44）。
      return;
    case 'TimerCleared':
      state.timer = null;
      return;
    case 'PlayerWoken':
    case 'GameEnded':
      // 终态由 `PhaseChanged(ended)` 表达；唤醒只影响个人日志，二者都不改状态。
      return;
    default: {
      const unknown: never = event;
      throw new ReplayError(`未知事件类型: ${String(unknown)}`);
    }
  }
}

/**
 * 按事件日志重建服务端真相（§2.7）。事件可能从数据库乱序读入，
 * 这里按 `seq` 排序并校验连续性；重复或缺失会直接抛错，避免带着残缺状态启动。
 */
export function replayEvents(meta: ReplayMeta, events: GameEvent[]): GameTruth {
  const state = emptyTruth(meta);
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  let expected = 0;
  for (const event of ordered) {
    if (event.seq !== expected + 1) {
      throw new ReplayError(`事件序号不连续：期望 ${expected + 1}，实际 ${event.seq}`);
    }
    applyEvent(state, event);
    state.seq = event.seq;
    expected = event.seq;
  }
  return state;
}

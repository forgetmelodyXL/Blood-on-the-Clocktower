import {
  FORBIDDEN_PLAYER_KEYS,
  type ChatMessage,
  type GameEvent,
  type GameSettings,
  type GameTruth,
  type LogEntry,
  type LogQuery,
  type Phase,
  type RoleCard,
  type Viewer,
} from '@botc/contracts';
import { canReceiveEvent } from './visibility';
import { roleCardOf } from './project';
import type { ScriptRules } from './types';

/**
 * 对局日志投影（§2.18 / D37 / D41）。
 * - 可见性只走 `isVisibleTo`，其内部复用实时投递用的 `canReceiveEvent`，日志不会成为旁路；
 * - 事件正文只来自 `logSummary` 的白名单字段，`payload` 没有下发通道；
 * - 聊天正文在落库时已是外发文本，只需按频道可读性过滤；
 * - 分页由调用方按"有界多轮补取"驱动（D43），这里只提供单行投影与判权。
 */

/** `logSummary` 的唯一输出形状：没有 `payload` 透传通道。 */
export interface LogSummary {
  text: string;
  refs?: { seat?: number };
  roleCard?: RoleCard;
}

const PHASE_TEXT: Record<Phase, string> = {
  lobby: '大厅',
  setup: '配板',
  night: '夜晚',
  dawn: '黎明',
  day: '白天',
  nomination: '提名',
  voting: '投票',
  execution: '处决',
  ended: '结束',
};

function roleName(script: ScriptRules, roleId: string | null): string {
  return (roleId && roleCardOf(script, roleId)?.nameZh) || roleId || '未知角色';
}

/**
 * 事件级可见性（日志唯一入口）。`project()` 不消费事件，它的投递口径由 `canReceiveEvent`
 * 表达，这里直接复用同一个函数；额外只补两处事件语义：
 * - `hidden` 模式下的私聊关系即使落库为 `public`，也只给双方（§2.18.2 验收项）；
 * - `RoleAssigned` 只让本人看到"自己的牌"（§2.18.3 角色变更行）。
 */
export function isVisibleTo(event: GameEvent, viewer: Viewer, settings: GameSettings): boolean {
  if (viewer.kind === 'st') return true;
  if (event.type === 'WhisperOpened' || event.type === 'WhisperClosed') {
    const { a, b } = event.payload;
    const participant = viewer.kind === 'player' && (a === viewer.seat || b === viewer.seat);
    if (participant) return true;
    return settings.whisperVisibility === 'public' && canReceiveEvent(event.visibility, viewer);
  }
  if (event.type === 'RoleAssigned') {
    return viewer.kind === 'player' && event.payload.seat === viewer.seat;
  }
  return canReceiveEvent(event.visibility, viewer);
}

/**
 * 日志读取权限（D42）：参与者随时可读；非参与者（旁观）只在**已结束**的对局放行，
 * 按旁观 `player` 视野投影。进行中若也放行，任何人都能静默围观任意一局。
 */
export function canReadLog(truth: GameTruth, viewer: Viewer): boolean {
  return viewer.kind !== 'spectator' || truth.phase === 'ended';
}

function whisperLine(viewer: Viewer, a: number, b: number, action: string): string {
  if (viewer.kind === 'player' && (viewer.seat === a || viewer.seat === b)) {
    return `你与 ${viewer.seat === a ? b : a} 号 ${action}`;
  }
  return `${a} 号 与 ${b} 号 ${action}`;
}

/**
 * 事件 → 日志文本（§2.18.1 模板表）。只输出该收件人本就该知道的信息：
 * 说书人的身份类条目是文本，玩家侧只给"自己的牌"、"我收到的夜间信息"与"我参与的私聊"。
 */
export function logSummary(
  event: GameEvent,
  viewer: Viewer,
  script: ScriptRules,
): LogSummary | null {
  switch (event.type) {
    case 'GameCreated':
      return { text: `对局已创建（房间码 ${event.payload.roomCode}）` };
    case 'SeatTaken':
      return { text: `${event.payload.seat} 号 ${event.payload.nickname} 入座` };
    case 'SeatLeft':
      return { text: `${event.payload.seat} 号 离开座位` };
    case 'RoleAssigned': {
      const { seat, trueRoleId, shownRoleId } = event.payload;
      if (viewer.kind === 'player') {
        const card = roleCardOf(script, shownRoleId);
        if (!card) return null;
        return { text: `你拿到了一张牌：${card.nameZh}`, roleCard: card };
      }
      return {
        text: `${seat} 号 → ${roleName(script, trueRoleId)}（真）`,
        refs: { seat },
      };
    }
    case 'RolesDealt':
      return { text: `说书人已发牌（${event.payload.count} 名玩家）` };
    case 'RoleAcked':
      return { text: `${event.payload.seat} 号 已确认身份` };
    case 'PhaseChanged':
      return {
        text: `第 ${event.payload.day} 天 · ${PHASE_TEXT[event.payload.phase]}`,
      };
    case 'NightQueueBuilt':
      return viewer.kind === 'st'
        ? { text: `夜间行动顺序已排定（${event.payload.steps.length} 步）` }
        : null;
    case 'NightStepResolved': {
      if (viewer.kind !== 'st') return null;
      const { roleId, seatIndex, note } = event.payload;
      const who = seatIndex === null ? '' : `${seatIndex} 号 `;
      return { text: `${who}${roleName(script, roleId)} 已结算${note ? `：${note}` : ''}` };
    }
    case 'NightInfoDelivered': {
      // 说书人已有 `NightStepResolved` 的同一条原文，不重复生成（D44）。
      if (viewer.kind !== 'player' || viewer.seat !== event.payload.seat) return null;
      return {
        text: `你收到的夜间信息：${event.payload.text}`,
        refs: { seat: event.payload.seat },
      };
    }
    case 'PlayerWoken': {
      // 唤醒只给该座位，且不带角色/步骤名；与同夜的信息条目在投影期去重（D46）。
      if (viewer.kind !== 'player' || viewer.seat !== event.payload.seat) return null;
      return { text: '你被唤醒' };
    }
    case 'NominationMade': {
      const { nominatorSeat, nomineeSeat, kind } = event.payload;
      const verb = kind === 'exile' ? '发起驱逐' : '提名';
      return { text: `${nominatorSeat} 号 ${verb} ${nomineeSeat} 号`, refs: { seat: nomineeSeat } };
    }
    case 'VoteCast': {
      const label =
        event.payload.kind === 'for'
          ? '赞成'
          : event.payload.kind === 'against'
            ? '反对'
            : '亡灵票';
      return { text: `${event.payload.seat} 号 投了${label}`, refs: { seat: event.payload.seat } };
    }
    case 'NominationResolved': {
      const { result, forCount, threshold } = event.payload;
      const verdict = result === 'passed' ? '通过' : result === 'failed' ? '未通过' : '平票';
      return { text: `提名结算：${verdict}（赞成 ${forCount} / 需 ${threshold}）` };
    }
    case 'ExecutionResolved': {
      const { seat, reason } = event.payload;
      if (seat !== null) return { text: `${seat} 号 被处决`, refs: { seat } };
      return { text: reason === 'tie' ? '平票，今日无人被处决' : '今日无人被处决' };
    }
    case 'SeatDied':
      return {
        text: `${event.payload.seat} 号 死亡（${event.payload.cause === 'execution' ? '处决' : '夜间'}）`,
        refs: { seat: event.payload.seat },
      };
    case 'TokenAdded':
      return viewer.kind === 'st'
        ? {
            text: `${event.payload.seat} 号 获得「${event.payload.token.label ?? event.payload.token.kind}」`,
            refs: { seat: event.payload.seat },
          }
        : null;
    case 'ChatMessageSent':
      // 聊天条目取自 `chats`，不从事件重复生成。
      return null;
    case 'PublicChatCleared':
      return { text: '公共频道已清空' };
    case 'WhisperInvited': {
      const { fromSeat, toSeat } = event.payload;
      const text =
        viewer.kind === 'player'
          ? viewer.seat === toSeat
            ? `${fromSeat} 号 邀请你私聊`
            : `你邀请 ${toSeat} 号 私聊`
          : `${fromSeat} 号 → ${toSeat} 号 私聊邀请`;
      return {
        text,
        refs: { seat: viewer.kind === 'player' && viewer.seat === toSeat ? fromSeat : toSeat },
      };
    }
    case 'WhisperOpened':
      return { text: whisperLine(viewer, event.payload.a, event.payload.b, '开始私聊') };
    case 'WhisperDeclined':
      return {
        text: `${event.payload.fromSeat} 号 的私聊邀请被拒绝`,
        refs: { seat: event.payload.fromSeat },
      };
    case 'WhisperClosed':
      return { text: whisperLine(viewer, event.payload.a, event.payload.b, '的私聊结束') };
    case 'SettingsUpdated':
      return { text: '对局设置已更新' };
    case 'TimerSet': {
      const label =
        event.payload.kind === 'discussion'
          ? '讨论'
          : event.payload.kind === 'vote'
            ? '投票'
            : '夜间';
      return { text: `${label}计时开始` };
    }
    case 'TimerCleared':
      return { text: '计时已清除' };
    case 'GameEnded':
      return { text: '对局结束（由说书人结束）' };
    default:
      return null;
  }
}

/** 事件涉及的座位号（用于"与我有关"判定，不参与可见性）。 */
function eventSeats(event: GameEvent): number[] {
  switch (event.type) {
    case 'SeatTaken':
    case 'SeatLeft':
    case 'RoleAcked':
    case 'TokenAdded':
    case 'SeatDied':
    case 'RoleAssigned':
    case 'NightInfoDelivered':
    case 'PlayerWoken':
      return [event.payload.seat];
    case 'NightStepResolved':
      return event.payload.seatIndex === null ? [] : [event.payload.seatIndex];
    case 'NominationMade':
      return [event.payload.nominatorSeat, event.payload.nomineeSeat];
    case 'VoteCast':
      return [event.payload.seat];
    case 'ExecutionResolved':
      return event.payload.seat === null ? [] : [event.payload.seat];
    case 'WhisperInvited':
      return [event.payload.fromSeat, event.payload.toSeat];
    case 'WhisperOpened':
    case 'WhisperClosed':
      return [event.payload.a, event.payload.b];
    case 'WhisperDeclined':
      return [event.payload.fromSeat];
    default:
      return [];
  }
}

function eventKind(event: GameEvent): LogEntry['kind'] {
  switch (event.type) {
    case 'RoleAssigned':
    case 'NightStepResolved':
    case 'NightInfoDelivered':
    case 'PlayerWoken':
    case 'TokenAdded':
      return 'action';
    default:
      return 'system';
  }
}

function dmSeats(channel: string): number[] {
  if (!channel.startsWith('dm:')) return [];
  return channel
    .slice(3)
    .split(':')
    .flatMap((part) => (part === 'st' ? [] : [Number(part)]));
}

/**
 * 日志的频道可读性（§2.18.1 表）。聊天正文已是外发文本，这里只回答"这条历史消息能让谁回看"，
 * 与写入侧的 `planChannels` 不是同一问题（私聊结束后频道会从计划里消失，历史仍需可读）。
 */
export function canReadLogChannel(truth: GameTruth, viewer: Viewer, channel: string): boolean {
  if (viewer.kind === 'st') return true;
  if (channel === 'public' || channel === 'st-announce') return true;
  if (channel === 'spectator') return viewer.kind === 'spectator';
  if (channel === 'evil') {
    if (viewer.kind !== 'player') return false;
    return truth.seats.find((seat) => seat.index === viewer.seat)?.alignment === 'evil';
  }
  if (viewer.kind !== 'player') return false;
  return dmSeats(channel).includes(viewer.seat);
}

export interface LogCheckpoint {
  at: number;
  seq: number;
  day: number;
  phase: Phase;
}

/** 天/阶段只由 `PhaseChanged` 推导：历史视图不读当前态（D41-1）。 */
export function checkpointsOf(phaseEvents: GameEvent[]): LogCheckpoint[] {
  const list: LogCheckpoint[] = [{ at: -1, seq: -1, day: 0, phase: 'lobby' }];
  for (const event of phaseEvents) {
    if (event.type !== 'PhaseChanged') continue;
    list.push({ at: event.at, seq: event.seq, day: event.payload.day, phase: event.payload.phase });
  }
  return list.sort((a, b) => a.at - b.at || a.seq - b.seq);
}

function locate(
  checkpoints: LogCheckpoint[],
  at: number,
  seq: number,
): { day: number; phase: Phase } {
  let day = 0;
  let phase: Phase = 'lobby';
  for (const point of checkpoints) {
    if (point.at > at || (point.at === at && point.seq > seq)) break;
    day = point.day;
    phase = point.phase;
  }
  return { day, phase };
}

/** 一次投影请求的公共上下文：座位表与阶段检查点只算一次，逐行复用。 */
export interface LogContext {
  truth: GameTruth;
  viewer: Viewer;
  script: ScriptRules;
  checkpoints: LogCheckpoint[];
  seatOfUser: Map<string, number>;
  /** 已有夜间信息的 `座位:夜` 集合：同夜不再生成「你被唤醒」（D46 去重）。 */
  infoKeys: Set<string>;
}

export function logContextOf(
  truth: GameTruth,
  viewer: Viewer,
  script: ScriptRules,
  auxEvents: GameEvent[],
): LogContext {
  const seatOfUser = new Map<string, number>();
  for (const seat of truth.seats) {
    if (seat.userId) seatOfUser.set(seat.userId, seat.index);
  }
  const checkpoints = checkpointsOf(auxEvents.filter((event) => event.type === 'PhaseChanged'));
  const infoKeys = new Set<string>();
  for (const event of auxEvents) {
    if (event.type !== 'NightInfoDelivered') continue;
    const { day } = locate(checkpoints, event.at, event.seq);
    infoKeys.add(`${event.payload.seat}:${day}`);
  }
  return { truth, viewer, script, checkpoints, seatOfUser, infoKeys };
}

export function projectEventRow(ctx: LogContext, event: GameEvent): LogEntry | null {
  if (event.type === 'ChatMessageSent') return null;
  if (!isVisibleTo(event, ctx.viewer, ctx.truth.settings)) return null;
  const { day, phase } = locate(ctx.checkpoints, event.at, event.seq);
  if (event.type === 'PlayerWoken' && ctx.infoKeys.has(`${event.payload.seat}:${day}`)) {
    return null;
  }
  const summary = logSummary(event, ctx.viewer, ctx.script);
  if (!summary) return null;
  const actorSeat = event.actorUserId ? ctx.seatOfUser.get(event.actorUserId) : undefined;
  const seats = eventSeats(event);
  const mine =
    ctx.viewer.kind === 'st'
      ? event.actorUserId === ctx.truth.stUserId
      : ctx.viewer.kind === 'player' &&
        (seats.includes(ctx.viewer.seat) || actorSeat === ctx.viewer.seat);
  return {
    id: `evt:${event.seq}`,
    ts: event.at,
    seq: event.seq,
    kind: eventKind(event),
    ...(actorSeat === undefined ? {} : { actorSeat }),
    text: summary.text,
    ...(summary.refs ? { refs: summary.refs } : {}),
    day,
    phase,
    mine,
  };
}

export function projectChatRow(ctx: LogContext, message: ChatMessage): LogEntry | null {
  if (!canReadLogChannel(ctx.truth, ctx.viewer, message.channel)) return null;
  // 发牌清空公聊只影响展示：等待厅发言不算对局日志（与聊天历史同口径）。
  if (
    message.channel === 'public' &&
    ctx.truth.publicChatClearedAt !== null &&
    message.at < ctx.truth.publicChatClearedAt
  ) {
    return null;
  }
  const { day, phase } = locate(ctx.checkpoints, message.at, Number.POSITIVE_INFINITY);
  const seats = dmSeats(message.channel);
  const mine =
    ctx.viewer.kind === 'st'
      ? message.channel === 'st-announce' ||
        message.channel.startsWith('dm:st:') ||
        (message.channel === 'public' && message.senderSeat === null)
      : ctx.viewer.kind === 'player' &&
        (message.senderSeat === ctx.viewer.seat || seats.includes(ctx.viewer.seat));
  return {
    id: `msg:${message.id}`,
    ts: message.at,
    kind: 'chat',
    channel: message.channel,
    ...(message.senderSeat === null ? {} : { actorSeat: message.senderSeat }),
    text: message.text,
    day,
    phase,
    mine,
  };
}

/** 排序键 `(ts desc, id desc)`（§2.18.4）。 */
export function sortLogEntries(entries: LogEntry[]): LogEntry[] {
  return entries.sort((a, b) => b.ts - a.ts || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

export interface RawLogInput {
  events: GameEvent[];
  chats: ChatMessage[];
}

/** 全量投影（复盘脱敏/测试用）：调用方已拿到两个源的全部行。 */
export function projectLog(
  truth: GameTruth,
  viewer: Viewer,
  input: RawLogInput,
  script: ScriptRules,
): LogEntry[] {
  const ctx = logContextOf(
    truth,
    viewer,
    script,
    input.events.filter(
      (event) => event.type === 'PhaseChanged' || event.type === 'NightInfoDelivered',
    ),
  );
  const entries: LogEntry[] = [];
  for (const event of input.events) {
    const entry = projectEventRow(ctx, event);
    if (entry) entries.push(entry);
  }
  for (const message of input.chats) {
    const entry = projectChatRow(ctx, message);
    if (entry) entries.push(entry);
  }
  return sortLogEntries(entries);
}

/** keyset 游标：`base64(ts:id)`（§2.18.4）。 */
export function encodeLogCursor(entry: Pick<LogEntry, 'ts' | 'id'>): string {
  return btoa(`${entry.ts}:${entry.id}`);
}

export function decodeLogCursor(raw: string): { ts: number; id: string } | null {
  let decoded: string;
  try {
    decoded = atob(raw);
  } catch {
    return null;
  }
  const index = decoded.indexOf(':');
  if (index <= 0) return null;
  const ts = Number(decoded.slice(0, index));
  const id = decoded.slice(index + 1);
  if (!Number.isFinite(ts) || !id) return null;
  return { ts, id };
}

export interface LogSourcePositions {
  events: { at: number; seq: number } | null;
  chats: { at: number; id: string } | null;
}

/**
 * 把日志游标翻译成两个源各自的位置（D43：游标取最终返回的最后一条，不用任一源的 offset）。
 * 同一毫秒内 `msg:` 排在 `evt:` 之前（id 倒序），跨源边界用空串 / 最大 seq 表达；
 * 同一组位置既能用于"更早"（`<`）也能用于"更新"（`>`），方向由调用方的 SQL 比较符决定。
 */
export function logSourcePositions(cursor: string): LogSourcePositions | null {
  const point = decodeLogCursor(cursor);
  if (!point) return null;
  if (point.id.startsWith('evt:')) {
    const seq = Number(point.id.slice(4));
    if (!Number.isFinite(seq)) return null;
    return { events: { at: point.ts, seq }, chats: { at: point.ts, id: '' } };
  }
  return {
    // `events.seq` 是 int4：用 int4 上限当"同毫秒内所有事件都比聊天旧"的哨兵，不能溢出到 bigint。
    events: { at: point.ts, seq: 2_147_483_647 },
    chats: { at: point.ts, id: point.id.slice(4) },
  };
}

export function matchesQuery(entry: LogEntry, query: LogQuery): boolean {
  if (query.kind === 'chat' && entry.kind !== 'chat') return false;
  if (query.kind === 'action' && entry.kind !== 'action') return false;
  // "系统"是"系统记录"：含行动类条目（D41-6）。
  if (query.kind === 'system' && entry.kind === 'chat') return false;
  if (query.kind === 'mine' && !entry.mine) return false;
  if (query.day !== undefined && entry.day !== query.day) return false;
  if (query.channel !== undefined && entry.channel !== query.channel) return false;
  return true;
}

function olderThan(entry: LogEntry, cursor: { ts: number; id: string }): boolean {
  if (entry.ts !== cursor.ts) return entry.ts < cursor.ts;
  return entry.id < cursor.id;
}

/** 筛选 + keyset 翻页（入参已按 `(ts desc, id desc)` 排序）。 */
export function selectLogPage(
  entries: LogEntry[],
  query: LogQuery,
): { entries: LogEntry[]; nextCursor: string | null } {
  const cursor = query.cursor ? decodeLogCursor(query.cursor) : null;
  const pool = cursor ? entries.filter((entry) => olderThan(entry, cursor)) : entries;
  const filtered = pool.filter((entry) => matchesQuery(entry, query));
  const page = filtered.slice(0, query.limit);
  const nextCursor =
    filtered.length > page.length && page.length > 0
      ? encodeLogCursor(page[page.length - 1]!)
      : null;
  return { entries: page, nextCursor };
}

/** D41-2 的"N 条新记录"：只数可见条目，不返回正文。 */
export function countLogSince(entries: LogEntry[], query: LogQuery, cursor: string): number {
  const point = decodeLogCursor(cursor);
  if (!point) return 0;
  return entries.filter(
    (entry) =>
      (entry.ts !== point.ts ? entry.ts > point.ts : entry.id > point.id) &&
      matchesQuery(entry, query),
  ).length;
}

/**
 * 日志 DTO 的字符串级深扫（§2.18.2 验收项）：玩家侧任意层级不得出现真值键名或 `payload`。
 * 说书人视图跳过（他本就该看到身份类文本）。
 */
export function assertLogSafe(entries: LogEntry[], viewer: Viewer): void {
  if (viewer.kind === 'st') return;
  const json = JSON.stringify(entries);
  for (const key of [...FORBIDDEN_PLAYER_KEYS, 'payload']) {
    if (json.includes(`"${key}"`)) throw new Error(`日志泄漏：${key}`);
  }
}

import type {
  Alignment,
  ExecutionReason,
  GameSettings,
  NightStep,
  Phase,
  TimerKind,
  Token,
  VoteKind,
} from './domain';
import type { ChannelId } from './channels';

/**
 * 事件 = 事实（§2.4）。只有事件能改变状态，`seq` 由引擎在追加时单调递增。
 * `visibility` 决定推送路由；投影会再按收件人裁剪一次（I1/I2）。
 */
/**
 * 事件可见性（§2.6）。`seats:` 是定向多人（耳语双方、邪恶夜聊），
 * `spectators` 是"未就座的旁观者 + 说书人"——旁观者没有座位号，不能被服务端算成 `seat:0`。
 */
export type EventVisibility = 'public' | 'st' | 'spectators' | `seat:${number}` | `seats:${string}`;

export function seatVisibility(seat: number): EventVisibility {
  return `seat:${seat}`;
}

/** 座位号去重升序后拼成 `seats:3,7`；说话人自己也在列表里（收到自己的消息用于多端同步）。 */
export function seatsVisibility(seats: number[]): EventVisibility {
  return `seats:${[...new Set(seats)].sort((a, b) => a - b).join(',')}`;
}

/**
 * 事件类型清单（运行时可用）。越权测试据此枚举全部事件类型，
 * 新增事件忘记登记会先让这份清单与 `EventPayloads` 的编译期校验失败。
 */
export const EVENT_TYPES = [
  'GameCreated',
  'SeatTaken',
  'SeatLeft',
  'RoleAssigned',
  'RolesDealt',
  'RoleAcked',
  'PhaseChanged',
  'NightQueueBuilt',
  'NightStepResolved',
  'NightInfoDelivered',
  'PlayerWoken',
  'NominationMade',
  'VoteCast',
  'NominationResolved',
  'ExecutionResolved',
  'SeatDied',
  'TokenAdded',
  'ChatMessageSent',
  'PublicChatCleared',
  'WhisperInvited',
  'WhisperOpened',
  'WhisperDeclined',
  'WhisperClosed',
  'SettingsUpdated',
  'TimerSet',
  'TimerCleared',
  'GameEnded',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface EventPayloads {
  GameCreated: {
    gameId: string;
    roomCode: string;
    scriptId: string;
    settings: GameSettings;
  };
  SeatTaken: { seat: number; nickname: string; isBot?: boolean };
  SeatLeft: { seat: number };
  /** 发牌结果只投递给说书人；玩家侧只看到公开的 `RolesDealt` 计数（I1/I2）。 */
  RoleAssigned: {
    seat: number;
    trueRoleId: string;
    shownRoleId: string;
    alignment: Alignment;
  };
  RolesDealt: { count: number };
  RoleAcked: { seat: number };
  PhaseChanged: { phase: Phase; day: number };
  /** 夜序含步骤 id，必须入事件日志才能保证重启回放后步骤可对上。 */
  NightQueueBuilt: { steps: NightStep[] };
  NightStepResolved: {
    stepId: string;
    roleId: string;
    seatIndex: number | null;
    note: string | null;
  };
  /**
   * 夜间信息（§2.5 I4）：单播给该座位，并作为玩家个人日志"我收到的夜间信息"的**唯一载体**（D44）。
   * 说书人推进夜序时录入原文即发出；说书人另在 `dm:st` 手打的内容不重复生成日志条目。
   */
  NightInfoDelivered: { seat: number; text: string };
  /**
   * 玩家被唤醒但无信息（D46）：`NightStepResolved` 是 ST 专属，不能放宽它的可见性，
   * 否则玩家会在实时事件流里收到 ST 载荷。本事件只带座位与夜序，不含角色与步骤名。
   */
  PlayerWoken: { seat: number; night: number };
  NominationMade: {
    nominationId: string;
    nominatorSeat: number;
    nomineeSeat: number;
    kind: 'execution' | 'exile';
  };
  VoteCast: { nominationId: string; seat: number; kind: VoteKind };
  NominationResolved: {
    nominationId: string;
    result: 'passed' | 'failed' | 'tied';
    /** 该提名赞成票数（含亡灵票），由服务端计票，客户端不得反推。 */
    forCount: number;
    threshold: number;
  };
  /** 当日全部提名结算后的处决结论；平票或无人过阈值时 `seat` 为 null。 */
  ExecutionResolved: {
    day: number;
    seat: number | null;
    reason: ExecutionReason;
  };
  SeatDied: { seat: number; cause: 'execution' | 'night' };
  TokenAdded: { seat: number; token: Token };
  ChatMessageSent: {
    messageId: string;
    channel: ChannelId;
    senderSeat: number | null;
    text: string;
    /** 系统消息（耳语开始/结束等），`senderSeat` 恒为 null。 */
    system?: boolean;
  };
  /**
   * 发牌离开等待厅时清空公共频道。**不删除任何 `chats` 行**：投影与历史查询都按
   * 这个时间点截断，保证重连/复盘口径一致。
   */
  PublicChatCleared: { clearedAt: number };
  WhisperInvited: { inviteId: string; fromSeat: number; toSeat: number };
  WhisperOpened: { whisperId: string; a: number; b: number };
  WhisperDeclined: { inviteId: string; fromSeat: number };
  WhisperClosed: {
    whisperId: string;
    a: number;
    b: number;
    closedBy: 'st' | 'phase' | 'player';
    closedSeat: number | null;
  };
  SettingsUpdated: { settings: GameSettings };
  /** 计时器只落绝对截止时间；阶段切换由 `PhaseChanged` 隐式清空，不额外发事件。 */
  TimerSet: { kind: TimerKind; endsAt: number };
  TimerCleared: { reason: 'manual' | 'phase' };
  /** 终态由 ST 主动结束（D47），不可逆；R1 不做胜负自动判定。 */
  GameEnded: { endedBy: string; endedAt: number };
}

/** 编译期保证 `EVENT_TYPES` 与 `EventPayloads` 键集完全一致。 */
type EventTypeCheck = [EventType] extends [keyof EventPayloads]
  ? [keyof EventPayloads] extends [EventType]
    ? true
    : never
  : never;
const eventTypeCheck: EventTypeCheck = true;
void eventTypeCheck;

interface EventBase {
  seq: number;
  at: number;
  visibility: EventVisibility;
  actorUserId: string | null;
}

export type GameEvent = {
  [K in EventType]: EventBase & { type: K; payload: EventPayloads[K] };
}[EventType];

/** 服务端 → 客户端的事件信封（§2.6）。 */
export interface ServerEventEnvelope {
  seq: number;
  type: EventType;
  payload: unknown;
  ts: number;
}

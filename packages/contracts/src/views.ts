import { z } from 'zod';
import {
  AlignmentSchema,
  GameSettingsSchema,
  GameTimerSchema,
  NightEntrySchema,
  NightStepSchema,
  NominationResultSchema,
  PhaseSchema,
  TeamSchema,
  TokenSchema,
  VoteSchema,
  WinnerSchema,
} from './domain';

/**
 * 投影 DTO（§2.5.1，R1 冻结）。`GameView` 是**唯一**允许下发给客户端的形状：
 * 字段只增不改，新增必须先加进这里再进白名单。玩家视图里的座位对象**没有**
 * `trueRole` / `tokens` 键，而不是置空——从类型上就取不到（I2 默认拒绝）。
 */

export const RoleCardSchema = z.object({
  id: z.string().min(1),
  nameZh: z.string().min(1),
  team: TeamSchema,
  abilityText: z.string().min(1),
});
export type RoleCard = z.infer<typeof RoleCardSchema>;

export const CompositionEntrySchema = z.object({
  team: TeamSchema,
  count: z.number().int().nonnegative(),
});
export type CompositionEntry = z.infer<typeof CompositionEntrySchema>;

/**
 * 剧本摘要。`composition` 是**当前人数的阵营配比**（不是整张配比表）：
 * 来源由 `compositionSource` 整份标明——剧本自带配比表（`script`）
 * 或服务端按官方公式派生（`derived`，UI 必须标"配比由系统推算"）。
 */
export const ScriptInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  isCustom: z.boolean(),
  roleCount: z.number().int().nonnegative(),
  compositionSource: z.enum(['script', 'derived']),
  composition: z.array(CompositionEntrySchema),
});
export type ScriptInfo = z.infer<typeof ScriptInfoSchema>;

export const NominationViewSchema = z.object({
  id: z.string().min(1),
  day: z.number().int().positive(),
  nominatorSeat: z.number().int().positive(),
  nomineeSeat: z.number().int().positive(),
  kind: z.enum(['execution', 'exile']),
  result: NominationResultSchema,
  votes: z.array(VoteSchema),
});
export type NominationView = z.infer<typeof NominationViewSchema>;

/** 投票明细（D25 全程公开）。票型由服务端给单一枚举，前端直接渲染三态。 */
export const VotingViewSchema = z.object({
  id: z.string().min(1),
  threshold: z.number().int().nonnegative(),
  votes: z.array(VoteSchema),
  pendingSeats: z.array(z.number().int().positive()),
});
export type VotingView = z.infer<typeof VotingViewSchema>;

/** 频道渲染子集：不含 `ChannelPlan.voice`（本期恒为 null，下发等于留一个空分支）。 */
export const ChannelViewSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['group', 'direct']),
  label: z.string().min(1),
  canWrite: z.boolean(),
  /** `whisper`：玩家私聊进行中，与说书人私聊只读（§17.3、D40）。 */
  lockedReason: z.enum(['night', 'whisper', 'closed']).optional(),
});
export type ChannelView = z.infer<typeof ChannelViewSchema>;

export const WhisperViewSchema = z.object({
  id: z.string().min(1),
  a: z.number().int().positive(),
  b: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
});
export type WhisperView = z.infer<typeof WhisperViewSchema>;

const SeatBase = {
  index: z.number().int().positive(),
  nickname: z.string().nullable(),
  alive: z.boolean(),
  ghostVoteUsed: z.boolean(),
  isBot: z.boolean(),
  nominatedToday: z.boolean(),
  hasNominatedToday: z.boolean(),
  /** 内存 presence，不落库、不写事件（§2.6）；快照时现算。 */
  connected: z.boolean(),
};

export const StSeatViewSchema = z.object({
  ...SeatBase,
  /** ST 专属键：玩家视图里必须"键不存在"。 */
  trueRole: RoleCardSchema.nullable(),
  shownRole: RoleCardSchema.nullable(),
  alignment: AlignmentSchema,
  tokens: z.array(TokenSchema),
});
export type StSeatView = z.infer<typeof StSeatViewSchema>;

export const PlayerSeatViewSchema = z.object({
  ...SeatBase,
  isSelf: z.boolean(),
});
export type PlayerSeatView = z.infer<typeof PlayerSeatViewSchema>;

export const SpectatorSeatViewSchema = z.object({ ...SeatBase });
export type SpectatorSeatView = z.infer<typeof SpectatorSeatViewSchema>;

export const MeViewSchema = z.object({
  seat: z.number().int().positive().nullable(),
  view: z.enum(['st', 'player', 'spectator']),
  alive: z.boolean(),
  /** 只给"你以为的角色"；说书人未就座时为 null（ST 的真实角色在 `seats[].trueRole`）。 */
  shownRole: RoleCardSchema.nullable(),
  ghostVoteUsed: z.boolean(),
  canAct: z.object({
    nominate: z.boolean(),
    vote: z.boolean(),
    whisper: z.boolean(),
  }),
  /**
   * 待响应的耳语邀请（只含"与我有关"的），以及我当前所在的耳语 id。
   * 邀请有过期时间，视图按 `expiresAt` 下发绝对值，客户端用 `serverNow` 现算。
   */
  invites: z.array(
    z.object({
      id: z.string().min(1),
      fromSeat: z.number().int().positive(),
      toSeat: z.number().int().positive(),
      expiresAt: z.number().int().nonnegative(),
    }),
  ),
  whisperId: z.string().min(1).nullable(),
});
export type MeView = z.infer<typeof MeViewSchema>;

const ViewBase = {
  gameId: z.string().min(1),
  roomCode: z.string().min(1),
  seq: z.number().int().nonnegative(),
  /** epoch ms；客户端用它算 `timer.endsAt` 差值，不依赖设备时钟。 */
  serverNow: z.number().int().nonnegative(),
  phase: PhaseSchema,
  day: z.number().int().nonnegative(),
  settings: GameSettingsSchema,
  winner: WinnerSchema.nullable(),
  nominations: z.array(NominationViewSchema),
  voting: VotingViewSchema.nullable(),
  whispers: z.array(WhisperViewSchema),
  channels: z.array(ChannelViewSchema),
  /** 公共频道清空时间点：客户端据此隐藏等待厅遗留消息，服务端历史查询用同一个值。 */
  chatClearedAt: z.number().int().nonnegative().nullable(),
  timer: GameTimerSchema.nullable(),
  script: ScriptInfoSchema,
  notices: z.array(z.string().min(1)),
  /** 测试房间（§2.16.2）：正式局恒 false，前端据此决定是否显示机器人入口。 */
  room: z.object({
    isTest: z.boolean(),
    /** 人数上限（§2.17）：座位环只渲染 `index <= maxPlayers` 的座位。 */
    maxPlayers: z.number().int().min(5).max(15),
    /** 已入座玩家数，不含说书人与旁观。 */
    seated: z.number().int().nonnegative(),
    /** 房间是否设置了口令；哈希永不下发（§2.17.4）。 */
    hasPassword: z.boolean(),
    /** 个别旁观者以什么视野旁观（§2.5.2），对玩家公开。 */
    spectatorVision: z.enum(['player', 'storyteller']),
  }),
};

export const StGameViewSchema = z.object({
  ...ViewBase,
  me: MeViewSchema.extend({ view: z.literal('st') }),
  seats: z.array(StSeatViewSchema),
  /** 夜序只下发给说书人；玩家侧该键必须不存在（I2）。 */
  nightQueue: z.array(NightStepSchema),
  /** 夜间记录只给说书人，用于复查已完成步骤（含备注）。 */
  nightLog: z.array(NightEntrySchema),
});
export type StGameView = z.infer<typeof StGameViewSchema>;

export const PlayerGameViewSchema = z.object({
  ...ViewBase,
  me: MeViewSchema.extend({
    view: z.literal('player'),
    seat: z.number().int().positive(),
  }),
  seats: z.array(PlayerSeatViewSchema),
});
export type PlayerGameView = z.infer<typeof PlayerGameViewSchema>;

export const SpectatorGameViewSchema = z.object({
  ...ViewBase,
  me: MeViewSchema.extend({ view: z.literal('spectator') }),
  seats: z.array(SpectatorSeatViewSchema),
});
export type SpectatorGameView = z.infer<typeof SpectatorGameViewSchema>;

/**
 * 说书人视野旁观（§2.5.2）：与 ST 同形的**只读**视图——角色、标记、夜序都能看到，
 * 但 `me.view` 仍是 `spectator`，`canAct` 全 false，任何命令都在授权阶段被拒绝。
 */
export const SpectatorStGameViewSchema = z.object({
  ...ViewBase,
  me: MeViewSchema.extend({ view: z.literal('spectator') }),
  seats: z.array(StSeatViewSchema),
  nightQueue: z.array(NightStepSchema),
  nightLog: z.array(NightEntrySchema),
});
export type SpectatorStGameView = z.infer<typeof SpectatorStGameViewSchema>;

export const GameViewSchema = z.union([
  StGameViewSchema,
  PlayerGameViewSchema,
  SpectatorGameViewSchema,
  SpectatorStGameViewSchema,
]);
export type GameView = z.infer<typeof GameViewSchema>;

/** 玩家/旁观视图绝不能出现的键名（ST 专属），供运行时深扫与越权测试使用。 */
export const FORBIDDEN_PLAYER_KEYS = [
  'trueRole',
  'trueRoleId',
  'shownRoleId',
  'poisonedBy',
  'tokens',
  'alignment',
  'nightQueue',
  'nightLog',
  'grimoire',
] as const;

import { z } from 'zod';

/**
 * 领域契约（§2.3）。只描述数据形状，不包含任何规则或副作用。
 * 该文件一旦冻结，引擎、API、前端都按此结构读写；调整字段必须同步改三个包。
 */

export const TEAMS = ['townsfolk', 'outsider', 'minion', 'demon', 'traveler', 'fabled'] as const;
export const TeamSchema = z.enum(TEAMS);
export type Team = z.infer<typeof TeamSchema>;

export const PHASES = [
  'lobby',
  'setup',
  'night',
  'dawn',
  'day',
  'nomination',
  'voting',
  'execution',
  'ended',
] as const;
export const PhaseSchema = z.enum(PHASES);
export type Phase = z.infer<typeof PhaseSchema>;

/** 阶段按昼夜流程推进的固定顺序（`ended` 只从任意阶段跳出）。 */
export const PHASE_FLOW: readonly Phase[] = [
  'lobby',
  'setup',
  'night',
  'dawn',
  'day',
  'nomination',
  'voting',
  'execution',
];

export const AlignmentSchema = z.enum(['good', 'evil']);
export type Alignment = z.infer<typeof AlignmentSchema>;

export const TokenKindSchema = z.enum(['poisoned', 'drunk', 'mad', 'protected', 'custom']);
export type TokenKind = z.infer<typeof TokenKindSchema>;

export const TokenExpirySchema = z.enum(['dawn', 'dusk', 'never', 'manual']);
export type TokenExpiry = z.infer<typeof TokenExpirySchema>;

export const TokenSchema = z.object({
  kind: TokenKindSchema,
  label: z.string().min(1).optional(),
  sourceSeat: z.number().int().positive().optional(),
  expiresAt: TokenExpirySchema,
});
export type Token = z.infer<typeof TokenSchema>;

export const SeatSchema = z.object({
  index: z.number().int().positive(),
  userId: z.string().nullable(),
  nickname: z.string().nullable(),
  alive: z.boolean(),
  ghostVoteUsed: z.boolean(),
  trueRoleId: z.string().nullable(),
  shownRoleId: z.string().nullable(),
  alignment: AlignmentSchema,
  /** 今日已被提名（公开信息）。 */
  nominatedToday: z.boolean(),
  /** 今日已提名过别人（每人每天只能提名一次）。 */
  hasNominatedToday: z.boolean(),
  /** 测试机器人座位（§2.16）：正式局恒 false，不参与任何权限判定。 */
  isBot: z.boolean(),
  tokens: z.array(TokenSchema),
});
export type Seat = z.infer<typeof SeatSchema>;

/** 服务端计时器：只存绝对截止时间，剩余秒数由客户端用 `serverNow` 现算（§2.5.1）。 */
export const TimerKindSchema = z.enum(['discussion', 'vote', 'night']);
export type TimerKind = z.infer<typeof TimerKindSchema>;

export const GameTimerSchema = z.object({
  kind: TimerKindSchema,
  endsAt: z.number().int().nonnegative(),
});
export type GameTimer = z.infer<typeof GameTimerSchema>;

export const NightStepStatusSchema = z.enum(['pending', 'done', 'skipped']);
export type NightStepStatus = z.infer<typeof NightStepStatusSchema>;

export const NightStepSchema = z.object({
  id: z.string().min(1),
  night: z.number().int().positive(),
  roleId: z.string().min(1),
  seatIndex: z.number().int().positive().nullable(),
  prompt: z.string().nullable(),
  status: NightStepStatusSchema,
});
export type NightStep = z.infer<typeof NightStepSchema>;

export const NightEntrySchema = z.object({
  id: z.string().min(1),
  night: z.number().int().positive(),
  roleId: z.string().min(1),
  seatIndex: z.number().int().positive().nullable(),
  actorSeat: z.number().int().positive().nullable(),
  text: z.string(),
  at: z.number().int().nonnegative(),
});
export type NightEntry = z.infer<typeof NightEntrySchema>;

export const NominationKindSchema = z.enum(['execution', 'exile']);
export type NominationKind = z.infer<typeof NominationKindSchema>;

/** 投票三态：单一枚举互斥且穷尽，`ghost` 隐含赞成（v1.12）。 */
export const VoteKindSchema = z.enum(['for', 'against', 'ghost']);
export type VoteKind = z.infer<typeof VoteKindSchema>;

export const VoteSchema = z.object({
  seat: z.number().int().positive(),
  kind: VoteKindSchema,
});
export type Vote = z.infer<typeof VoteSchema>;

export const NominationResultSchema = z.enum(['pending', 'passed', 'failed', 'tied']);
export type NominationResult = z.infer<typeof NominationResultSchema>;

export const ExecutionReasonSchema = z.enum(['highest', 'tie', 'none']);
export type ExecutionReason = z.infer<typeof ExecutionReasonSchema>;

/** 当日处决结论（公开）；`seat` 为 null 表示平票或无人达成阈值。 */
export const ExecutionSchema = z.object({
  day: z.number().int().positive(),
  seat: z.number().int().positive().nullable(),
  reason: ExecutionReasonSchema,
});
export type Execution = z.infer<typeof ExecutionSchema>;

export const NominationSchema = z.object({
  id: z.string().min(1),
  day: z.number().int().positive(),
  nominatorSeat: z.number().int().positive(),
  nomineeSeat: z.number().int().positive(),
  kind: NominationKindSchema,
  votes: z.array(VoteSchema),
  result: NominationResultSchema,
});
export type Nomination = z.infer<typeof NominationSchema>;

export const GameSettingsSchema = z.object({
  /** 建局时写入，进入 setup 后只读（D19 / I6）。 */
  whisperVisibility: z.enum(['public', 'hidden']),
  playerWhisperEnabled: z.boolean(),
  publicChatLockedAtNight: z.boolean(),
  /** 人数上限 5–15，可在大厅下调但不能低于已入座人数（§2.17）。 */
  maxPlayers: z.number().int().min(5).max(15),
  /** 旁观者视野两档（§2.5.2）：`storyteller` 只扩投影，不扩权限。 */
  spectatorVision: z.enum(['player', 'storyteller']),
});
export type GameSettings = z.infer<typeof GameSettingsSchema>;

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  whisperVisibility: 'public',
  playerWhisperEnabled: true,
  publicChatLockedAtNight: true,
  maxPlayers: 15,
  spectatorVision: 'player',
};

export const WinnerSchema = z.object({
  team: z.enum(['good', 'evil']),
  reason: z.string().min(1),
});
export type Winner = z.infer<typeof WinnerSchema>;

/** 进行中/已结束的耳语；关系公开与否只由投影决定（I6）。 */
export const WhisperSchema = z.object({
  id: z.string().min(1),
  a: z.number().int().positive(),
  b: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
  closedAt: z.number().int().nonnegative().nullable(),
  closedBy: z.enum(['st', 'phase', 'player']).nullable(),
});
export type Whisper = z.infer<typeof WhisperSchema>;

/** 待响应的耳语邀请；30 秒未响应自动失效（由下一条命令顺带清理）。 */
export const WhisperInviteSchema = z.object({
  id: z.string().min(1),
  fromSeat: z.number().int().positive(),
  toSeat: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
});
export type WhisperInvite = z.infer<typeof WhisperInviteSchema>;

export const WhisperCooldownSchema = z.object({
  fromSeat: z.number().int().positive(),
  toSeat: z.number().int().positive(),
  until: z.number().int().nonnegative(),
});
export type WhisperCooldown = z.infer<typeof WhisperCooldownSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  channel: z.string().min(1),
  senderSeat: z.number().int().positive().nullable(),
  text: z.string().min(1),
  at: z.number().int().nonnegative(),
  /** 系统消息由服务端写入（耳语开始/结束），不归属任何座位。 */
  system: z.boolean().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/** 仅存在于服务端的真相（§2.3）。 */
export const GameTruthSchema = z.object({
  id: z.string().min(1),
  roomCode: z.string().min(1),
  scriptId: z.string().min(1),
  /** 测试局标记（§2.16.1）；正式局恒 false，用于入口可见性与数据保留策略。 */
  isTest: z.boolean(),
  /** 说书人（房主）身份；ST 权限只认这一条，不认客户端自报。 */
  stUserId: z.string().min(1),
  phase: PhaseSchema,
  day: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(),
  seats: z.array(SeatSchema),
  nominations: z.array(NominationSchema),
  /** 每日处决结论，用于公告与复盘。 */
  executions: z.array(ExecutionSchema),
  nightQueue: z.array(NightStepSchema),
  nightLog: z.array(NightEntrySchema),
  winner: WinnerSchema.nullable(),
  settings: GameSettingsSchema,
  /** 当前计时器；阶段切换自动清空。 */
  timer: GameTimerSchema.nullable(),
  whispers: z.array(WhisperSchema),
  whisperInvites: z.array(WhisperInviteSchema),
  whisperCooldowns: z.array(WhisperCooldownSchema),
  /** 发起记录，用于 60 秒 3 次限频；只保留最近窗口内的条目。 */
  whisperInviteLog: z.array(
    z.object({ seat: z.number().int().positive(), at: z.number().int().nonnegative() }),
  ),
  chats: z.array(ChatMessageSchema),
  /** 公共频道清空时间点（发牌时写入）；更早的 public 消息不再展示，但保留在历史里。 */
  publicChatClearedAt: z.number().int().nonnegative().nullable(),
});
export type GameTruth = z.infer<typeof GameTruthSchema>;

export type Viewer = { kind: 'st' } | { kind: 'player'; seat: number } | { kind: 'spectator' };

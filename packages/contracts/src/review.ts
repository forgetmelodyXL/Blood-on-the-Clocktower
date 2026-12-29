import { z } from 'zod';
import { AlignmentSchema, PhaseSchema, WinnerSchema } from './domain';
import { RoleCardSchema } from './views';

/**
 * 复盘导出（M5）。**默认脱敏**：不含真实角色/阵营、非 public 事件只保留"发生过"，
 * 载荷清空；说书人显式传 `reveal` 才带真相。导出内容永远只读，不能回灌状态。
 */

export const ReviewSeatSchema = z.object({
  index: z.number().int().positive(),
  nickname: z.string().nullable(),
  alive: z.boolean(),
  ghostVoteUsed: z.boolean(),
  /** 以下三项只在本局说书人显式 `reveal` 时出现。 */
  trueRole: RoleCardSchema.nullable().optional(),
  shownRole: RoleCardSchema.nullable().optional(),
  alignment: AlignmentSchema.optional(),
});
export type ReviewSeat = z.infer<typeof ReviewSeatSchema>;

export const ReviewEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  type: z.string().min(1),
  visibility: z.string().min(1),
  actorSeat: z.number().int().positive().nullable(),
  /** 载荷是否被裁剪（非 public 事件在脱敏导出里只留事件名与路由）。 */
  masked: z.boolean(),
  payload: z.record(z.unknown()),
});
export type ReviewEntry = z.infer<typeof ReviewEntrySchema>;

/**
 * 复盘里的聊天记录（§1.4 表）：默认只给 `public` / `st-announce` 的正文，
 * 定向频道（说书人私聊、耳语）与邪恶密谈一律只留"某时发生过一条"；
 * `hidden` 设置下连频道 id 都不给（否则可从 dm:3:7 反推耳语关系）。
 */
export const ReviewChatSchema = z.object({
  at: z.number().int().nonnegative(),
  /** `public` / `st-announce` / `evil` / `dm`（定向频道一律折叠为 dm）。 */
  channel: z.string().min(1),
  senderSeat: z.number().int().positive().nullable(),
  system: z.boolean(),
  masked: z.boolean(),
  text: z.string().nullable(),
});
export type ReviewChat = z.infer<typeof ReviewChatSchema>;

export const GameReviewSchema = z.object({
  gameId: z.string().min(1),
  roomCode: z.string().min(1),
  scriptId: z.string().min(1),
  scriptName: z.string().min(1),
  day: z.number().int().nonnegative(),
  phase: PhaseSchema,
  winner: WinnerSchema.nullable(),
  reveal: z.boolean(),
  seats: z.array(ReviewSeatSchema),
  entries: z.array(ReviewEntrySchema),
  chat: z.array(ReviewChatSchema),
});
export type GameReview = z.infer<typeof GameReviewSchema>;

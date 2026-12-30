import { z } from 'zod';
import { PhaseSchema } from './domain';

/**
 * 对局日志（§2.18 / D37 / D38）。日志是两个既有数据源（`events` + `chats`）的只读合并视图，
 * 没有独立存储；条目正文只有聊天原文或 `logSummary` 模板摘要，**不携带事件 payload**。
 */

export const LOG_KINDS = ['all', 'chat', 'system', 'action', 'mine'] as const;
export const LogKindSchema = z.enum(LOG_KINDS);
export type LogKind = z.infer<typeof LogKindSchema>;

export const LogEntryKindSchema = z.enum(['chat', 'system', 'action']);
export type LogEntryKind = z.infer<typeof LogEntryKindSchema>;

export const LogEntrySchema = z.object({
  /** `evt:<seq>` / `msg:<messageId>`：两个源各自稳定，可作 keyset 游标的第二排序键。 */
  id: z.string().min(1),
  ts: z.number().int().nonnegative(),
  /** 事件类条目带 `seq`；聊天类没有。 */
  seq: z.number().int().nonnegative().optional(),
  kind: LogEntryKindSchema,
  /** 聊天类才有（`public` / `dm:*` / `evil` / `st-announce` / `spectator`）。 */
  channel: z.string().min(1).optional(),
  actorSeat: z.number().int().positive().optional(),
  /** 聊天原文或模板摘要；说书人的身份信息同样是文本，不下发角色卡对象。 */
  text: z.string().min(1),
  /** 摘要引用的座位号（如被提名者），界面只做文本渲染。 */
  refs: z.object({ seat: z.number().int().positive().optional() }).optional(),
  day: z.number().int().nonnegative(),
  phase: PhaseSchema,
  /** 与该收件人有关（自己发出/参与，或事件指向自己）；由服务端判定，客户端不二次推导。 */
  mine: z.boolean(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const LogQuerySchema = z.object({
  kind: LogKindSchema.default('all'),
  day: z.coerce.number().int().nonnegative().optional(),
  channel: z.string().min(1).max(64).optional(),
  /** `base64(ts:id)`：加载更早的 keyset 游标。 */
  cursor: z.string().min(1).max(128).optional(),
  /** `base64(ts:id)`：只统计该位置之后的新条目数（D38 的"N 条新记录"）。 */
  since: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type LogQuery = z.infer<typeof LogQuerySchema>;

/**
 * 日志页的只读上下文：深链 `/g/:roomCode/log` 打开时没有房内快照，
 * 这些字段让页面不必再拉一次完整视图。**只允许不变字段**（D41-1）：
 * 禁止 `alive` / `connected` / `role`——历史视图里放"当前态"会被误渲染成历史事实。
 */
export const LogContextSchema = z.object({
  roomCode: z.string().min(1),
  scriptName: z.string().min(1),
  viewer: z.object({
    kind: z.enum(['player', 'storyteller', 'spectator']),
    seat: z.number().int().positive().nullable(),
  }),
  seats: z.array(z.object({ seat: z.number().int().positive(), nickname: z.string() })),
});
export type LogContext = z.infer<typeof LogContextSchema>;

export const LogPageSchema = LogContextSchema.extend({
  entries: z.array(LogEntrySchema),
  nextCursor: z.string().nullable(),
  serverNow: z.number().int().nonnegative(),
  /**
   * 轮询用（D41-2）：比 `since` 更新且**对该 viewer 可见**的条目数，上限 99（界面显示 `99+`）。
   * 只用于计数，不返回内容。
   */
  newCount: z.number().int().nonnegative().max(99).optional(),
});
export type LogPage = z.infer<typeof LogPageSchema>;

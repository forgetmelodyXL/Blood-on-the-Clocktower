import { z } from 'zod';
import { GameSettingsSchema, TimerKindSchema, TokenSchema } from './domain';

/**
 * 命令（§2.6）：客户端只表达"意图"，服务端校验后由纯函数产出事件。
 * 每个命令都带客户端生成的 `id`，API 层 5 分钟内去重（ack 幂等）。
 */

export const COMMAND_TYPES = [
  'game.create',
  'seat.take',
  'seat.leave',
  'role.ack',
  'game.deal',
  'night.next',
  'phase.advance',
  'nomination.make',
  'vote.cast',
  'vote.resolve',
  'chat.send',
  'whisper.invite',
  'whisper.accept',
  'whisper.decline',
  'whisper.end',
  'st.token.add',
  'game.settings.update',
  'timer.set',
  'timer.clear',
  'game.end',
  'test.bot.add',
  'test.bot.remove',
] as const;

export const CommandTypeSchema = z.enum(COMMAND_TYPES);
export type CommandType = z.infer<typeof CommandTypeSchema>;

export const CommandEnvelopeSchema = z.object({
  id: z.string().min(1).max(64),
  type: CommandTypeSchema,
  payload: z.unknown().optional(),
});
export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;

const empty = z.object({}).strict();

const DealAssignmentSchema = z
  .object({
    seat: z.number().int().positive(),
    trueRoleId: z.string().min(1),
    shownRoleId: z.string().min(1).optional(),
  })
  .strict();

export const COMMAND_PAYLOADS = {
  'game.create': z
    .object({
      scriptId: z.string().min(1).optional(),
      settings: GameSettingsSchema.partial().optional(),
    })
    .strict(),
  'seat.take': z.object({ seat: z.number().int().min(1).max(20) }).strict(),
  'seat.leave': empty,
  'role.ack': empty,
  'game.deal': z.object({ assignments: z.array(DealAssignmentSchema).optional() }).strict(),
  'night.next': z.object({ note: z.string().max(500).optional() }).strict(),
  'phase.advance': empty,
  'game.end': empty,
  'nomination.make': z.object({ nominee: z.number().int().positive() }).strict(),
  'vote.cast': z.object({ kind: z.enum(['for', 'against']).optional() }).strict(),
  'vote.resolve': empty,
  'chat.send': z
    .object({ channel: z.string().min(1).max(64), text: z.string().min(1).max(500) })
    .strict(),
  'whisper.invite': z.object({ seat: z.number().int().positive() }).strict(),
  'whisper.accept': z.object({ inviteId: z.string().min(1) }).strict(),
  'whisper.decline': z.object({ inviteId: z.string().min(1) }).strict(),
  'whisper.end': z.object({ whisperId: z.string().min(1) }).strict(),
  'st.token.add': z.object({ seat: z.number().int().positive(), token: TokenSchema }).strict(),
  'game.settings.update': z.object({ settings: GameSettingsSchema }).strict(),
  'timer.set': z
    .object({
      kind: TimerKindSchema,
      /** 秒数；截止时间由服务端按 `now + seconds*1000` 计算，客户端不参与。 */
      seconds: z.number().int().min(5).max(3600),
    })
    .strict(),
  'timer.clear': empty,
  'test.bot.add': z.object({ seat: z.number().int().min(1).max(20).optional() }).strict(),
  'test.bot.remove': z.object({ seat: z.number().int().min(1).max(20) }).strict(),
} satisfies Record<CommandType, z.ZodTypeAny>;

export type CommandPayloads = {
  [K in CommandType]: z.infer<(typeof COMMAND_PAYLOADS)[K]>;
};

export type ParsedCommand = {
  [K in CommandType]: { id: string; type: K; payload: CommandPayloads[K] };
}[CommandType];

export type ParseCommandResult =
  { ok: true; command: ParsedCommand } | { ok: false; message: string };

export function parseCommand(input: unknown): ParseCommandResult {
  const envelope = CommandEnvelopeSchema.safeParse(input);
  if (!envelope.success) return { ok: false, message: '命令信封不合法' };

  const { id, type } = envelope.data;
  const schema = COMMAND_PAYLOADS[type];
  const payload = schema.safeParse(envelope.data.payload ?? {});
  if (!payload.success) {
    const issue = payload.error.issues[0];
    return {
      ok: false,
      message: issue ? `${type}: ${issue.path.join('.') || 'payload'} ${issue.message}` : type,
    };
  }
  return { ok: true, command: { id, type, payload: payload.data } as ParsedCommand };
}

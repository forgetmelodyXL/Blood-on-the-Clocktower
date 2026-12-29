import { z } from 'zod';

/**
 * 通讯契约（§2.3 / §2.10）。频道权限只在 `planChannels` 判定一次，
 * 客户端只消费服务端下发的频道列表，不解析、不拼接频道 id。
 */

export const GroupChannelIdSchema = z.enum(['public', 'st-announce', 'evil', 'spectator']);
export type GroupChannelId = z.infer<typeof GroupChannelIdSchema>;

export const PartySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('seat'), index: z.number().int().positive() }),
  z.object({ kind: z.literal('st') }),
]);
export type Party = z.infer<typeof PartySchema>;

export const ChannelIdSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('group'), id: GroupChannelIdSchema }),
  z.object({ kind: z.literal('dm'), a: PartySchema, b: PartySchema }),
]);
export type ChannelId = z.infer<typeof ChannelIdSchema>;

/** 未就座的旁观者用 0 作为哨兵座位号，保证 `planChannels` 只有一个入口。 */
export const SPECTATOR_SEAT = 0;

function partyKey(party: Party): string {
  return party.kind === 'st' ? 'st' : String(party.index);
}

function partyOrder(party: Party): number {
  return party.kind === 'st' ? 0 : party.index;
}

/** 序列化为 DB / chats.channel 使用的字符串：`public`、`dm:st:3`、`dm:3:7`。 */
export function channelIdKey(channel: ChannelId): string {
  if (channel.kind === 'group') return channel.id;
  const [first, second] =
    partyOrder(channel.a) <= partyOrder(channel.b)
      ? [channel.a, channel.b]
      : [channel.b, channel.a];
  return `dm:${partyKey(first)}:${partyKey(second)}`;
}

export function parseChannelId(raw: string): ChannelId | null {
  const group = GroupChannelIdSchema.safeParse(raw);
  if (group.success) return { kind: 'group', id: group.data };

  const match = /^dm:(st|\d+):(st|\d+)$/.exec(raw);
  if (!match) return null;
  const [, left, right] = match;
  if (!left || !right || left === right) return null;
  const toParty = (value: string): Party | null => {
    if (value === 'st') return { kind: 'st' };
    const index = Number(value);
    return Number.isInteger(index) && index > 0 ? { kind: 'seat', index } : null;
  };
  const a = toParty(left);
  const b = toParty(right);
  if (!a || !b) return null;
  return { kind: 'dm', a, b };
}

export function isGroupChannel(channel: ChannelId, id: GroupChannelId): boolean {
  return channel.kind === 'group' && channel.id === id;
}

/** R2 语音挂载位；本期 `voice` 恒为 `null`。 */
export const VoiceRoomSchema = z.object({
  id: z.string().min(1),
});
export type VoiceRoom = z.infer<typeof VoiceRoomSchema>;

export const VoiceAssignmentSchema = z.object({
  room: VoiceRoomSchema,
  canPublish: z.boolean(),
});
export type VoiceAssignment = z.infer<typeof VoiceAssignmentSchema>;

export const ChannelPlanSchema = z.object({
  text: z.array(
    z.object({
      channel: ChannelIdSchema,
      canWrite: z.boolean(),
    }),
  ),
  canOpenWhisper: z.boolean(),
  voice: VoiceAssignmentSchema.nullable(),
});
export type ChannelPlan = z.infer<typeof ChannelPlanSchema>;

export const WhisperRelationSchema = z.object({
  id: z.string().min(1),
  a: z.number().int().positive(),
  b: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
});
export type WhisperRelation = z.infer<typeof WhisperRelationSchema>;

import { z } from 'zod';
import { TeamSchema } from './domain';

/**
 * 剧本与角色契约（§2.9 / §2.9.1）。内置 TB 与 JSON 导入共用这一份 schema：
 * 导入适配器只负责字段映射，产物必须通过 `ScriptDefinitionSchema` 才能入库。
 * 所有对象 `.strict()`，新增字段必须先改契约，避免导入数据静默夹带未知键。
 */

export const NightPromptInputSchema = z.enum(['seat', 'seats', 'role', 'number', 'none']);
export type NightPromptInput = z.infer<typeof NightPromptInputSchema>;

export const NightOrderSchema = z
  .object({
    /** 0 表示该夜晚不唤醒；同序号并列时按角色在 `roles` 中的顺序稳定排序。 */
    first: z.number().int().nonnegative(),
    other: z.number().int().nonnegative(),
  })
  .strict();

export const NightPromptSchema = z
  .object({
    text: z.string().min(1),
    input: NightPromptInputSchema,
    optional: z.boolean(),
  })
  .strict();

/** 配比位移：只调整阵营分布，四个基础阵营的合计必须为 0（旅行者另算）。 */
export const SetupDeltaSchema = z
  .object({
    townsfolk: z.number().int().default(0),
    outsider: z.number().int().default(0),
    minion: z.number().int().default(0),
    demon: z.number().int().default(0),
    travelers: z.number().int().default(0),
  })
  .strict();
export type SetupDelta = z.infer<typeof SetupDeltaSchema>;

export const DEFAULT_SETUP_DELTA: SetupDelta = {
  townsfolk: 0,
  outsider: 0,
  minion: 0,
  demon: 0,
  travelers: 0,
};

/**
 * `null` = 不影响配板；非 `null` = 该角色进入本局时需要调整配板。
 * 男爵用 delta 改配比；酒鬼只换“所见角色”，用 note 说明且 delta 为零。
 */
export const SetupModifierSchema = z
  .object({
    delta: SetupDeltaSchema.default(DEFAULT_SETUP_DELTA),
    note: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.delta.townsfolk + value.delta.outsider + value.delta.minion + value.delta.demon === 0,
    { message: '配比位移的四阵营合计必须为 0' },
  )
  .refine(
    (value) =>
      value.note !== undefined ||
      value.delta.townsfolk !== 0 ||
      value.delta.outsider !== 0 ||
      value.delta.minion !== 0 ||
      value.delta.demon !== 0 ||
      value.delta.travelers !== 0,
    { message: '没有配比位移时必须填写 setup.note' },
  );
export type SetupModifier = z.infer<typeof SetupModifierSchema>;

export const RoleDefinitionSchema = z
  .object({
    id: z.string().min(1),
    /** 导入剧本保留官方角色 id，加 `ext:<fingerprint>:` 命名空间；内置角色为空。 */
    extRoleId: z.string().min(1).optional(),
    nameZh: z.string().min(1),
    nameEn: z.string(),
    team: TeamSchema,
    abilityText: z.string().min(1),
    abilityTags: z.array(z.string().min(1)).default([]),
    nightOrder: NightOrderSchema.nullable(),
    nightPrompt: NightPromptSchema.nullable(),
    reminderTokens: z.array(z.string().min(1)).default([]),
    globalTokens: z.array(z.string().min(1)).default([]),
    setup: SetupModifierSchema.nullable().default(null),
    flavorText: z.string().optional(),
    imageUrl: z.string().url().optional(),
    /** 官方脚本的 edition 字段，原样保留用于溯源。 */
    sourceEdition: z.string().min(1).optional(),
    /** 导入时没有中文名/能力文案，需要人工翻译；内置角色为 false。 */
    needsTranslation: z.boolean().default(false),
    /** 官方 `setup` 标记存在但无法从格式推导具体改法，需要编辑者补规则。 */
    needsSetupRule: z.boolean().default(false),
  })
  .strict();
export type RoleDefinition = z.infer<typeof RoleDefinitionSchema>;

export const SetupRatioSchema = z
  .object({
    /** 基础阵营人数；不包含中途加入的旅行者。 */
    players: z.number().int().min(5).max(15),
    townsfolk: z.number().int().nonnegative(),
    outsider: z.number().int().nonnegative(),
    minion: z.number().int().nonnegative(),
    demon: z.number().int().nonnegative(),
    travelers: z.number().int().nonnegative().default(0),
  })
  .strict();
export type SetupRatio = z.infer<typeof SetupRatioSchema>;

export const ScriptDefinitionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    version: z.number().int().positive(),
    source: z.enum(['builtin', 'imported']),
    description: z.string().optional(),
    /** 导入脚本的玩法介绍/长描述，与 description 分开保存。 */
    intro: z.string().optional(),
    logoUrl: z.string().url().optional(),
    roles: z.array(RoleDefinitionSchema).min(5).max(200),
    /** 官方脚本格式本身不含配比表：导入剧本允许为空，投影按 D26 派生。 */
    setupRatios: z.array(SetupRatioSchema).max(11),
  })
  .strict();
export type ScriptDefinition = z.infer<typeof ScriptDefinitionSchema>;

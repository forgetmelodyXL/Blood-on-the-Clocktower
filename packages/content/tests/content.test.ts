import { describe, expect, it } from 'vitest';
import { ScriptDefinitionSchema, getScript, tbScript, toScriptRules } from '../src';

const NIGHT_ORDER: Record<string, [number, number] | null> = {
  poisoner: [17, 8],
  washerwoman: [32, 0],
  librarian: [33, 0],
  investigator: [34, 0],
  chef: [35, 0],
  empath: [36, 53],
  fortune_teller: [37, 54],
  butler: [38, 55],
  spy: [48, 68],
  monk: [0, 13],
  scarlet_woman: [0, 20],
  imp: [0, 24],
  ravenkeeper: [0, 42],
  undertaker: [0, 56],
  virgin: null,
  slayer: null,
  soldier: null,
  mayor: null,
  drunk: null,
  recluse: null,
  saint: null,
  baron: null,
};

const REMINDERS: Record<string, { reminders: string[]; global: string[] }> = {
  washerwoman: { reminders: ['镇民', '错误'], global: [] },
  librarian: { reminders: ['外来者', '错误'], global: [] },
  investigator: { reminders: ['爪牙', '错误'], global: [] },
  chef: { reminders: [], global: [] },
  empath: { reminders: [], global: [] },
  fortune_teller: { reminders: ['干扰项'], global: [] },
  undertaker: { reminders: ['死于今日'], global: [] },
  monk: { reminders: ['保护'], global: [] },
  ravenkeeper: { reminders: [], global: [] },
  virgin: { reminders: ['失去能力'], global: [] },
  slayer: { reminders: ['失去能力'], global: [] },
  soldier: { reminders: [], global: [] },
  mayor: { reminders: [], global: [] },
  butler: { reminders: ['主人'], global: [] },
  drunk: { reminders: [], global: ['是酒鬼'] },
  recluse: { reminders: [], global: [] },
  saint: { reminders: [], global: [] },
  poisoner: { reminders: ['中毒'], global: [] },
  spy: { reminders: [], global: [] },
  scarlet_woman: { reminders: [], global: ['是恶魔'] },
  baron: { reminders: [], global: [] },
  imp: { reminders: ['死亡'], global: [] },
};

describe('Trouble Brewing 内容', () => {
  it('22 个角色，阵营数量与 id 集合正确', () => {
    expect(tbScript.roles).toHaveLength(22);
    expect(tbScript.version).toBe(3);
    const count = (team: string) => tbScript.roles.filter((role) => role.team === team).length;
    expect(count('townsfolk')).toBe(13);
    expect(count('outsider')).toBe(4);
    expect(count('minion')).toBe(4);
    expect(count('demon')).toBe(1);
    expect(tbScript.roles.map((role) => role.id).sort()).toEqual(Object.keys(NIGHT_ORDER).sort());
  });

  it('每个角色都通过 schema 且能力文本非空', () => {
    for (const role of tbScript.roles) {
      expect(ScriptDefinitionSchema.safeParse(tbScript).success).toBe(true);
      expect(role.abilityText.length).toBeGreaterThan(0);
    }
  });

  it('夜序与官方 TB 表一致', () => {
    for (const role of tbScript.roles) {
      const expected = NIGHT_ORDER[role.id];
      if (expected === null) {
        expect(role.nightOrder).toBeNull();
      } else {
        expect(role.nightOrder).toEqual({ first: expected[0], other: expected[1] });
      }
    }
  });

  it('首夜信息角色都有首夜序与提示', () => {
    for (const id of ['washerwoman', 'librarian', 'investigator', 'chef']) {
      const role = tbScript.roles.find((item) => item.id === id)!;
      expect(role.nightOrder?.first).toBeGreaterThan(0);
      expect(role.nightPrompt?.text.length).toBeGreaterThan(0);
      expect(role.nightPrompt?.input).toBeTruthy();
    }
  });

  it('关键能力文本已校对（官方原文）', () => {
    const text = (id: string) => tbScript.roles.find((role) => role.id === id)!.abilityText;
    expect(text('virgin')).toContain('提名你的玩家是镇民');
    expect(text('virgin')).not.toContain('不是镇民');
    expect(text('fortune_teller')).toContain('善良玩家');
    expect(text('baron')).toContain('额外的外来者');
    expect(text('drunk')).toContain('你不知道你是酒鬼');
    expect(text('scarlet_woman')).toContain('大于等于五名玩家存活');
  });

  it('setup 改配比规则只落在男爵与酒鬼', () => {
    const setupRoles = tbScript.roles.filter((role) => role.setup !== null);
    expect(setupRoles.map((role) => role.id).sort()).toEqual(['baron', 'drunk']);
    const baron = tbScript.roles.find((role) => role.id === 'baron')!;
    expect(baron.setup?.delta).toEqual({
      townsfolk: -2,
      outsider: 2,
      minion: 0,
      demon: 0,
      travelers: 0,
    });
    const drunk = tbScript.roles.find((role) => role.id === 'drunk')!;
    expect(drunk.setup?.delta).toEqual({
      townsfolk: 0,
      outsider: 0,
      minion: 0,
      demon: 0,
      travelers: 0,
    });
    expect(drunk.setup?.note).toBeTruthy();
  });

  it('提醒标记与官方数据一致', () => {
    for (const role of tbScript.roles) {
      expect({ reminders: role.reminderTokens, global: role.globalTokens }).toEqual(
        REMINDERS[role.id],
      );
    }
  });

  it('配比覆盖 5~15 人且四阵营合计等于人数', () => {
    const players = tbScript.setupRatios.map((ratio) => ratio.players);
    expect(players).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    for (const ratio of tbScript.setupRatios) {
      expect(ratio.townsfolk + ratio.outsider + ratio.minion + ratio.demon).toBe(ratio.players);
    }
  });

  it('按 id 取剧本', () => {
    expect(getScript('tb')?.name).toBe('暗流涌动');
    expect(getScript('missing')).toBeNull();
  });

  it('转换为引擎规则', () => {
    const rules = toScriptRules(tbScript);
    expect(rules.roles).toHaveLength(22);
    const monk = rules.roles.find((role) => role.id === 'monk');
    expect(monk).toMatchObject({ firstNight: 0, otherNight: 13 });
    const spy = rules.roles.find((role) => role.id === 'spy');
    expect(spy).toMatchObject({ firstNight: 48, otherNight: 68 });
    const baron = rules.roles.find((role) => role.id === 'baron');
    expect(baron?.setup).toMatchObject({ townsfolk: -2, outsider: 2 });
  });
});

describe('ScriptDefinition schema 冻结', () => {
  const imported = () => ({
    id: 'import:abc123',
    name: 'Imported Trouble Brewing',
    version: 1,
    source: 'imported' as const,
    description: '导入剧本',
    intro: '官方 JSON 经适配器映射后的产物',
    logoUrl: 'https://example.com/logo.png',
    roles: tbScript.roles.map((role, i) => ({
      ...role,
      extRoleId: `ext:abc123:${i + 1}`,
      sourceEdition: 'custom',
      needsTranslation: false,
      needsSetupRule: false,
    })),
    setupRatios: tbScript.setupRatios,
  });

  it('JSON 导入产物复用同一 schema', () => {
    const result = ScriptDefinitionSchema.safeParse(imported());
    expect(result.success).toBe(true);
  });

  it('拒绝未知字段', () => {
    const value = imported() as Record<string, unknown>;
    value.extra = true;
    expect(ScriptDefinitionSchema.safeParse(value).success).toBe(false);
    const badRole = imported();
    (badRole.roles[0] as Record<string, unknown>).legacySetup = true;
    expect(ScriptDefinitionSchema.safeParse(badRole).success).toBe(false);
  });

  it('拒绝空能力文本与过少角色', () => {
    const noAbility = imported();
    noAbility.roles[0]!.abilityText = '';
    expect(ScriptDefinitionSchema.safeParse(noAbility).success).toBe(false);

    const tooFew = imported();
    tooFew.roles = tooFew.roles.slice(0, 4);
    expect(ScriptDefinitionSchema.safeParse(tooFew).success).toBe(false);
  });

  it('配板人数限制为 5~15', () => {
    const low = imported();
    low.setupRatios[0] = { ...low.setupRatios[0]!, players: 4 };
    expect(ScriptDefinitionSchema.safeParse(low).success).toBe(false);

    const high = imported();
    high.setupRatios[0] = { ...high.setupRatios[0]!, players: 16 };
    expect(ScriptDefinitionSchema.safeParse(high).success).toBe(false);
  });

  it('setup 位移必须保持总人数且零位移需说明', () => {
    const uneven = imported();
    const baron = uneven.roles.find((role) => role.id === 'baron')!;
    baron.setup = { delta: { townsfolk: -1, outsider: 2, minion: 0, demon: 0, travelers: 0 } };
    expect(ScriptDefinitionSchema.safeParse(uneven).success).toBe(false);

    const silent = imported();
    const drunk = silent.roles.find((role) => role.id === 'drunk')!;
    drunk.setup = { delta: { townsfolk: 0, outsider: 0, minion: 0, demon: 0, travelers: 0 } };
    expect(ScriptDefinitionSchema.safeParse(silent).success).toBe(false);
  });
});

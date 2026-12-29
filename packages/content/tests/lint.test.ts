import { describe, expect, it } from 'vitest';
import { lintScript, tbScript, validateSetup } from '../src';

const errors = (issues: ReturnType<typeof lintScript>) =>
  issues.filter((issue) => issue.level === 'error');

describe('内容 lint', () => {
  it('内置 TB 无 lint 问题', () => {
    expect(lintScript(tbScript)).toEqual([]);
  });

  it('夜序并列按稳定排序处理，只给 warning', () => {
    const script = structuredClone(tbScript);
    const source = script.roles.find((role) => role.id === 'poisoner')!;
    const target = script.roles.find((role) => role.id === 'monk')!;
    target.nightOrder = { first: source.nightOrder!.first, other: target.nightOrder!.other };
    const issues = lintScript(script);
    const tie = issues.find((issue) => issue.message.includes('夜序并列'));
    expect(tie?.level).toBe('warning');
  });

  it('检测缺少恶魔与恶魔数量异常', () => {
    const script = structuredClone(tbScript);
    script.roles = script.roles.filter((role) => role.team !== 'demon');
    const issues = lintScript(script);
    expect(issues.some((issue) => issue.path.endsWith('.demon'))).toBe(true);
    expect(issues.some((issue) => issue.message.includes('恶魔数量'))).toBe(true);
  });

  it('检测重复角色 id', () => {
    const script = structuredClone(tbScript);
    script.roles.push(script.roles[0]!);
    const issues = lintScript(script);
    expect(issues.some((issue) => issue.message.includes('角色 id 重复'))).toBe(true);
  });

  it('检测缺少 5~15 人配比与越界人数', () => {
    const script = structuredClone(tbScript);
    script.setupRatios = script.setupRatios.filter((ratio) => ratio.players !== 15);
    expect(lintScript(script).some((issue) => issue.message === '缺少 15 人配比')).toBe(true);

    const outOfRange = structuredClone(tbScript);
    outOfRange.setupRatios[0]!.players = 16;
    const issues = lintScript(outOfRange);
    expect(issues.some((issue) => issue.message.includes('5~15'))).toBe(true);
    expect(issues.some((issue) => issue.message === '缺少 5 人配比')).toBe(true);
  });

  it('男爵位移后要求更多外来者，角色不足要报错', () => {
    const script = structuredClone(tbScript);
    script.roles = script.roles.filter((role) => !['recluse', 'saint'].includes(role.id));
    const issues = lintScript(script);
    expect(
      issues.some(
        (issue) =>
          issue.level === 'error' &&
          issue.message.includes('角色数量不足') &&
          issue.path.includes('baron'),
      ),
    ).toBe(true);
  });

  it('检测非法 setup 位移与缺失说明', () => {
    const script = structuredClone(tbScript);
    const baron = script.roles.find((role) => role.id === 'baron')!;
    baron.setup = {
      delta: { townsfolk: -1, outsider: 2, minion: 0, demon: 0, travelers: 0 },
      note: '错误位移',
    };
    expect(lintScript(script).some((issue) => issue.message.includes('合计必须为 0'))).toBe(true);

    const silent = structuredClone(tbScript);
    const drunk = silent.roles.find((role) => role.id === 'drunk')!;
    drunk.setup = { delta: { townsfolk: 0, outsider: 0, minion: 0, demon: 0, travelers: 0 } };
    expect(lintScript(silent).some((issue) => issue.message.includes('setup.note'))).toBe(true);
  });

  it('检测空能力文本与空提醒标记', () => {
    const script = structuredClone(tbScript);
    script.roles[0]!.abilityText = '';
    script.roles[1]!.reminderTokens = [''];
    const issues = lintScript(script);
    expect(issues.some((issue) => issue.message.includes('能力文本'))).toBe(true);
    expect(issues.some((issue) => issue.message.includes('提醒标记'))).toBe(true);
  });
});

describe('手动配板校验', () => {
  it('5 人基础板可开局（3 镇民 / 1 爪牙 / 1 恶魔）', () => {
    const issues = validateSetup(tbScript, 5, ['imp', 'poisoner', 'monk', 'chef', 'soldier']);
    expect(errors(issues)).toEqual([]);
  });

  it('男爵把 5 人板改成 1 镇民 / 2 外来者 / 1 爪牙 / 1 恶魔', () => {
    const valid = validateSetup(tbScript, 5, ['imp', 'baron', 'monk', 'butler', 'drunk']);
    expect(errors(valid)).toEqual([]);

    const invalid = validateSetup(tbScript, 5, ['imp', 'baron', 'monk', 'chef', 'soldier']);
    expect(errors(invalid).some((issue) => issue.message.includes('outsider'))).toBe(true);
  });

  it('酒鬼不改变配比，6 人板可正常通过', () => {
    const issues = validateSetup(tbScript, 6, [
      'imp',
      'poisoner',
      'monk',
      'chef',
      'soldier',
      'drunk',
    ]);
    expect(errors(issues)).toEqual([]);
  });

  it('拒绝越界人数、重复角色与剧本外角色', () => {
    expect(errors(validateSetup(tbScript, 4, ['imp', 'monk', 'chef', 'soldier']))).not.toHaveLength(
      0,
    );
    expect(
      errors(validateSetup(tbScript, 5, ['imp', 'monk', 'monk', 'chef', 'soldier'])),
    ).not.toHaveLength(0);
    expect(
      errors(validateSetup(tbScript, 5, ['imp', 'monk', 'chef', 'soldier', 'not_a_role'])),
    ).not.toHaveLength(0);
  });

  it('拒绝阵营数量错误与多个恶魔', () => {
    const wrongTeams = validateSetup(tbScript, 5, ['imp', 'poisoner', 'monk', 'chef', 'butler']);
    expect(errors(wrongTeams).length).toBeGreaterThan(0);

    const twoDemons = validateSetup(tbScript, 5, ['imp', 'imp', 'monk', 'chef', 'soldier']);
    expect(errors(twoDemons).some((issue) => issue.message.includes('重复上板'))).toBe(true);
  });
});

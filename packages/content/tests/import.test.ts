import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tbScript, importOfficialScript, sanitizeRichText, sourceFingerprint } from '../src';
import type { ScriptImportOptions } from '../src';

const fixtureRaw = readFileSync(new URL('./fixtures/dark-tide.json', import.meta.url));
/**
 * 换行符随 `.gitattributes`（`*.json text eol=lf`）与 core.autocrlf 变化，
 * 所以基线统一在 LF 规范化后比对，避免"检出版本"决定测试结果。
 */
const fixtureLf = fixtureRaw.toString('utf8').replace(/\r\n?/g, '\n');
const fixture = JSON.parse(fixtureLf) as Array<Record<string, unknown>>;

const HOSTS = [
  'oss.gstonegames.com',
  'clocktower-wiki.gstonegames.com',
  'raw.githubusercontent.com',
];

function options(overrides: Partial<ScriptImportOptions> = {}): ScriptImportOptions {
  return {
    scriptId: 'imported-test',
    rawBytes: Buffer.byteLength(JSON.stringify(fixture)),
    imageHosts: HOSTS,
    ...overrides,
  };
}

function run(input: unknown, overrides: Partial<ScriptImportOptions> = {}) {
  return importOfficialScript(input, options(overrides));
}

function meta(): Record<string, unknown> {
  return { _meta: { name: '测试剧本', description: '', logo: '' } };
}

function role(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `r-${Math.random().toString(36).slice(2, 8)}`,
    name: `角色${Math.random().toString(36).slice(2, 6)}`,
    team: 'townsfolk',
    ability: '测试能力',
    ...overrides,
  };
}

/** 只保留 fixture 的前 n 个角色（附加一个恶魔，避免只测 E8 时到处是警告）。 */
function subset(count: number, mutate?: (role: Record<string, unknown>) => void): unknown[] {
  const roles = fixture.filter((item) => !isMeta(item)).slice(0, count);
  if (mutate) roles.forEach(mutate);
  return [fixture[0], ...roles];
}

/** 真实文件首条是 `{"id":"_meta",...}`，不是 `{"_meta":{...}}` 包装。 */
function isMeta(item: Record<string, unknown>): boolean {
  return '_meta' in item || item.id === '_meta';
}

function errorsOf(result: ReturnType<typeof run>) {
  return result.issues.filter((issue) => issue.level === 'error');
}

describe('官方脚本映射（§2.9.1）', () => {
  it('fixture 与官方原件一致（LF 规范化后比对，防止被格式化/改写）', () => {
    expect(Buffer.byteLength(fixtureLf)).toBe(17_437);
    expect(createHash('sha256').update(fixtureLf).digest('hex')).toBe(
      'bb205c33ad3c24902746d1783e16e1943f3a976e4c203c681a67f05f0fc2d787',
    );
  });

  it('附件 fixture：1 + 27 条、5 旅行者、配比派生与图标保留', () => {
    expect(fixture[0]!.id).toBe('_meta');
    const result = run(fixture);
    expect(errorsOf(result)).toEqual([]);
    expect(result.script).not.toBeNull();
    expect(result.script!.roles).toHaveLength(27);
    expect(result.stats).toMatchObject({ roles: 27, travelers: 5, images: 28, imageFallbacks: 0 });
    expect(result.script!.setupRatios).toEqual([]);
    expect(result.script!.name).toBe('暗流涌动');
    expect(result.script!.logoUrl).toBe(
      'https://oss.gstonegames.com/static/image/team/202206/c_5935045915561_5940ef2d.jpg',
    );
    expect(result.script!.description).toContain('暗流涌动');
    expect(result.script!.description).toContain('<br>');
    for (const role of result.script!.roles) {
      expect(role.extRoleId).toMatch(/^\d+_\d+$/);
      expect(role.id.startsWith('ext:')).toBe(true);
      expect(role.imageUrl?.startsWith('https://')).toBe(true);
      expect(role.needsTranslation).toBe(true);
    }
    const drunk = result.script!.roles.find((item) => item.nameZh === '酒鬼');
    expect(drunk?.setup).not.toBeNull();
    expect(drunk?.needsSetupRule).toBe(true);
    expect(drunk?.globalTokens).toEqual(['是酒鬼']);
    const baron = result.script!.roles.find((item) => item.nameZh === '男爵');
    expect(baron?.setup).not.toBeNull();
    expect(baron?.needsSetupRule).toBe(true);
    const scarlet = result.script!.roles.find((item) => item.nameZh === '红唇女郎');
    expect(scarlet?.globalTokens).toEqual(['是恶魔']);
  });

  it('旅行者文案按文件原文，不改写不翻译', () => {
    const result = run(fixture);
    const rawTravelers = fixture.filter((item) => item.team === 'traveler');
    expect(rawTravelers).toHaveLength(5);
    for (const raw of rawTravelers) {
      const mapped = result.script!.roles.find((role) => role.nameZh === raw.name);
      expect(mapped, `缺少旅行者 ${String(raw.name)}`).toBeDefined();
      expect(mapped!.abilityText).toBe(raw.ability);
      expect(mapped!.nightOrder).toEqual({
        first: Number(raw.firstNight ?? 0),
        other: Number(raw.otherNight ?? 0),
      });
    }
  });

  it('与内置 TB 对拍：22 个非旅行者角色的规则字段一致', () => {
    const result = run(fixture);
    const imported = result.script!.roles.filter((role) => role.team !== 'traveler');
    expect(imported).toHaveLength(22);
    for (const builtin of tbScript.roles) {
      const mapped = imported.find(
        (role) => role.extRoleId !== undefined && role.nameZh === builtin.nameZh,
      );
      expect(mapped, `缺少对拍角色 ${builtin.id}`).toBeDefined();
      expect(mapped!.team).toBe(builtin.team);
      expect(mapped!.abilityText).toBe(builtin.abilityText);
      expect(mapped!.nightOrder).toEqual({
        first: builtin.nightOrder?.first ?? 0,
        other: builtin.nightOrder?.other ?? 0,
      });
      expect(mapped!.nightPrompt?.text ?? null).toBe(builtin.nightPrompt?.text ?? null);
      expect(mapped!.reminderTokens).toEqual(builtin.reminderTokens);
      expect(mapped!.globalTokens).toEqual(builtin.globalTokens);
      expect(mapped!.flavorText).toBe(builtin.flavorText);
      // 官员格式只给 setup=1 标记，具体位移需导入者补；内置数据则有具体 delta。
      expect(mapped!.setup === null).toBe(builtin.setup === null);
    }
  });

  it('fingerprint 与 ext 命名空间稳定：同输入同 id，内容变化换 fingerprint', () => {
    const first = run(fixture);
    const second = run(fixture);
    expect(first.script!.roles[0]!.id).toBe(second.script!.roles[0]!.id);
    const changed = structuredClone(fixture);
    changed[1]!.ability = '被改过的能力';
    const third = run(changed);
    expect(third.script!.roles[0]!.id).not.toBe(first.script!.roles[0]!.id);
    expect(sourceFingerprint(changed)).not.toBe(sourceFingerprint(fixture));
    // 清洗后只剩纯文本，允许的富文本标签保留。
    expect(sanitizeRichText('<p onclick="x()">hi<br><em>there</em></p>')).toBe(
      '<p>hi<br><em>there</em></p>',
    );
  });
});

describe('E1–E10 校验', () => {
  it('E1 顶层数组与唯一 _meta', () => {
    expect(errorsOf(run({ roles: [] }))[0]!.message).toContain('E1');
    expect(errorsOf(run([meta(), meta()]))[0]!.message).toContain('E1');
  });

  it('E2 名称非空、角色数 5–200', () => {
    const noName = run([{ _meta: { name: ' ' } }, ...subset(5).slice(1)]);
    expect(noName.issues.some((issue) => issue.path === '_meta.name')).toBe(true);
    const few = run([meta(), role()]);
    expect(few.issues.some((issue) => issue.path === 'roles' && issue.message.includes('E2'))).toBe(
      true,
    );
  });

  it('E3 必填字段与阵营白名单', () => {
    const result = run([
      meta(),
      ...[0, 1, 2, 3, 4].map((i) =>
        role(
          i === 0 ? { ability: '' } : i === 1 ? { team: 'villager' } : i === 2 ? { name: '' } : {},
        ),
      ),
    ]);
    const errors = errorsOf(result);
    expect(errors.some((issue) => issue.path === 'roles[0].ability')).toBe(true);
    expect(errors.some((issue) => issue.path === 'roles[1].team')).toBe(true);
    expect(errors.some((issue) => issue.path === 'roles[2].name')).toBe(true);
  });

  it('E4 id / name 重复', () => {
    const result = run([
      meta(),
      role({ id: 'a', name: '甲' }),
      role({ id: 'a', name: '乙' }),
      role({ id: 'b', name: '甲' }),
      role(),
      role(),
    ]);
    const paths = errorsOf(result).map((issue) => issue.path);
    expect(paths).toContain('roles[1].id');
    expect(paths).toContain('roles[2].name');
  });

  it('E5 夜序必须是非负整数', () => {
    const result = run([
      meta(),
      ...[1, -2, 1.5, 0, 0].map((value, index) =>
        role({ firstNight: value, id: `r${index}`, name: `N${index}` }),
      ),
    ]);
    const paths = errorsOf(result).map((issue) => issue.path);
    expect(paths).toContain('roles[1].firstNight');
    expect(paths).toContain('roles[2].firstNight');
  });

  it('E6 脚本注入特征被拦截', () => {
    const result = run([
      meta(),
      role({ ability: '<script>alert(1)</script>' }),
      role({ name: 'x" onclick="evil()' }),
      role({ flavor: 'javascript:alert(1)' }),
      role(),
      role(),
    ]);
    const errors = errorsOf(result);
    expect(errors.some((issue) => issue.path === 'roles[0].ability')).toBe(true);
    expect(errors.some((issue) => issue.path === 'roles[1].name')).toBe(true);
    expect(errors.some((issue) => issue.path === 'roles[2].flavor')).toBe(true);
  });

  it('E7 文件大小与角色上限', () => {
    const big = run(fixture, { rawBytes: 1024 * 1024 + 1 });
    expect(errorsOf(big).some((issue) => issue.message.includes('E7'))).toBe(true);
    const many = run([meta(), ...Array.from({ length: 201 }, () => role())]);
    expect(errorsOf(many).some((issue) => issue.message.includes('E2'))).toBe(true);
  });

  it('E8 恶魔数量警告', () => {
    const roles = subset(5).slice(1) as Array<Record<string, unknown>>;
    roles[4] = role({ team: 'demon', name: '恶魔甲', id: 'demon-1' });
    roles[3] = role({ team: 'demon', name: '恶魔乙', id: 'demon-2' });
    const result = run([meta(), ...roles]);
    expect(
      result.issues.filter((issue) => issue.level === 'warning').map((i) => i.message),
    ).toEqual(expect.arrayContaining([expect.stringContaining('E8')]));
  });

  it('E9 配比覆盖不到 5–15 人时警告', () => {
    const roles = Array.from({ length: 5 }, (_, index) =>
      role({ id: `t${index}`, name: `镇民${index}`, team: 'townsfolk' }),
    );
    const result = run([meta(), ...roles]);
    expect(result.issues.some((issue) => issue.message.includes('E9'))).toBe(true);
  });

  it('E10 非白名单域名 / .svg / http 的降级口径', () => {
    const result = run([
      {
        _meta: {
          name: '图标剧本',
          logo: 'https://evil.example.com/logo.svg',
        },
      },
      role({ image: 'https://evil.example.com/a.png' }),
      role({ image: 'https://oss.gstonegames.com/a.svg' }),
      role({ image: 'http://oss.gstonegames.com/a.png' }),
      role(),
      role(),
    ]);
    const warning = result.issues.find((issue) => issue.message.includes('E10'));
    expect(warning?.message).toContain('3 个图标');
    const [first, second, third] = result.script!.roles;
    expect(first!.imageUrl).toBeUndefined();
    expect(second!.imageUrl).toBeUndefined();
    expect(third!.imageUrl).toBe('https://oss.gstonegames.com/a.png');
    expect(result.script!.logoUrl).toBeUndefined();
  });
});

import {
  RoleDefinitionSchema,
  ScriptDefinitionSchema,
  type RoleDefinition,
  type ScriptDefinition,
  type SetupRatio,
} from '@botc/contracts';
import { z } from 'zod';

import washerwoman from '../roles/tb/washerwoman.json';
import librarian from '../roles/tb/librarian.json';
import investigator from '../roles/tb/investigator.json';
import chef from '../roles/tb/chef.json';
import empath from '../roles/tb/empath.json';
import fortuneTeller from '../roles/tb/fortune_teller.json';
import undertaker from '../roles/tb/undertaker.json';
import monk from '../roles/tb/monk.json';
import ravenkeeper from '../roles/tb/ravenkeeper.json';
import virgin from '../roles/tb/virgin.json';
import slayer from '../roles/tb/slayer.json';
import soldier from '../roles/tb/soldier.json';
import mayor from '../roles/tb/mayor.json';
import butler from '../roles/tb/butler.json';
import drunk from '../roles/tb/drunk.json';
import recluse from '../roles/tb/recluse.json';
import saint from '../roles/tb/saint.json';
import poisoner from '../roles/tb/poisoner.json';
import spy from '../roles/tb/spy.json';
import scarletWoman from '../roles/tb/scarlet_woman.json';
import baron from '../roles/tb/baron.json';
import imp from '../roles/tb/imp.json';
import tbMeta from '../scripts/tb.json';

const ROLE_FILES: Record<string, unknown> = {
  washerwoman,
  librarian,
  investigator,
  chef,
  empath,
  fortune_teller: fortuneTeller,
  undertaker,
  monk,
  ravenkeeper,
  virgin,
  slayer,
  soldier,
  mayor,
  butler,
  drunk,
  recluse,
  saint,
  poisoner,
  spy,
  scarlet_woman: scarletWoman,
  baron,
  imp,
};

/** 内置剧本清单复用 ScriptDefinition 的字段约束，只把 roles 换成 roleIds。 */
const ScriptMetaSchema = ScriptDefinitionSchema.omit({ roles: true })
  .extend({
    roleIds: z.array(z.string().min(1)).min(5).max(200),
  })
  .strict();

function buildScript(metaInput: unknown): ScriptDefinition {
  const meta = ScriptMetaSchema.parse(metaInput);
  if (meta.setupRatios.length === 0) {
    throw new Error('scripts/tb.json: 内置剧本必须提供配比表');
  }
  if (new Set(meta.roleIds).size !== meta.roleIds.length) {
    throw new Error('scripts/tb.json: roleIds 不能重复');
  }
  const roles: RoleDefinition[] = meta.roleIds.map((id) => {
    const raw = ROLE_FILES[id];
    if (!raw) throw new Error(`缺少角色文件: roles/tb/${id}.json`);
    return RoleDefinitionSchema.parse(raw);
  });
  return ScriptDefinitionSchema.parse({
    id: meta.id,
    name: meta.name,
    version: meta.version,
    source: meta.source,
    description: meta.description,
    intro: meta.intro,
    logoUrl: meta.logoUrl,
    roles,
    setupRatios: meta.setupRatios,
  });
}

export const tbScript: ScriptDefinition = buildScript(tbMeta);

const scripts = new Map<string, ScriptDefinition>([[tbScript.id, tbScript]]);

export function getScript(id: string): ScriptDefinition | null {
  return scripts.get(id) ?? null;
}

export type ContentIssueLevel = 'error' | 'warning';

export interface ContentIssue {
  path: string;
  message: string;
  level: ContentIssueLevel;
}

function issue(
  issues: ContentIssue[],
  level: ContentIssueLevel,
  path: string,
  message: string,
): void {
  issues.push({ level, path, message });
}

const TEAM_KEYS = ['townsfolk', 'outsider', 'minion', 'demon'] as const;

function totalPlayers(ratio: SetupRatio): number {
  return ratio.townsfolk + ratio.outsider + ratio.minion + ratio.demon;
}

function adjustedRatio(ratio: SetupRatio, deltas: RoleDefinition['setup'][]): SetupRatio {
  const next: SetupRatio = { ...ratio };
  for (const setup of deltas) {
    if (!setup) continue;
    next.townsfolk += setup.delta.townsfolk;
    next.outsider += setup.delta.outsider;
    next.minion += setup.delta.minion;
    next.demon += setup.delta.demon;
  }
  return next;
}

function checkRatio(
  ratio: SetupRatio,
  countByTeam: Map<string, number>,
  path: string,
  issues: ContentIssue[],
): void {
  if (ratio.players < 5 || ratio.players > 15) {
    issue(issues, 'error', `${path}.players`, `配板人数必须在 5~15 之间: ${ratio.players}`);
  }
  if (totalPlayers(ratio) !== ratio.players) {
    issue(issues, 'error', path, '四阵营人数合计与 players 不一致');
  }
  for (const team of TEAM_KEYS) {
    if (ratio[team] < 0) {
      issue(issues, 'error', `${path}.${team}`, `配比位移后 ${team} 人数为负`);
    } else if ((countByTeam.get(team) ?? 0) < ratio[team]) {
      issue(
        issues,
        'error',
        `${path}.${team}`,
        `角色数量不足: 需要 ${ratio[team]} 名 ${team}，剧本只有 ${countByTeam.get(team) ?? 0} 名`,
      );
    }
  }
}

/** 内容 lint：结构、夜序、配比可满足性与角色数量约束。 */
export function lintScript(script: ScriptDefinition): ContentIssue[] {
  const issues: ContentIssue[] = [];
  if (script.roles.length < 5 || script.roles.length > 200) {
    issue(issues, 'error', 'roles', `角色数必须在 5~200 之间: ${script.roles.length}`);
  }

  const seen = new Set<string>();
  script.roles.forEach((role, i) => {
    if (seen.has(role.id)) {
      issue(issues, 'error', `roles[${i}].id`, `角色 id 重复: ${role.id}`);
    }
    seen.add(role.id);
    if (!role.nameZh.trim()) {
      issue(issues, 'error', `roles[${i}].nameZh`, '中文名不能为空');
    }
    if (!role.abilityText.trim()) {
      issue(issues, 'error', `roles[${i}].abilityText`, '能力文本不能为空');
    }
    for (const [field, tokens] of [
      ['reminderTokens', role.reminderTokens],
      ['globalTokens', role.globalTokens],
    ] as const) {
      if (new Set(tokens).size !== tokens.length) {
        issue(issues, 'error', `roles[${i}].${field}`, '提醒标记不能重复');
      }
      for (const token of tokens) {
        if (!token.trim()) {
          issue(issues, 'error', `roles[${i}].${field}`, '提醒标记不能为空');
        }
      }
    }
    if (role.needsSetupRule) {
      issue(issues, 'warning', `roles[${i}].setup`, '配板规则待补，无法自动校验');
    }
  });

  const orderKeys = new Map<string, string>();
  for (const role of script.roles) {
    if (!role.nightOrder) continue;
    for (const night of ['first', 'other'] as const) {
      const order = role.nightOrder[night];
      if (order <= 0) continue;
      const key = `${night}:${order}`;
      const existing = orderKeys.get(key);
      if (existing) {
        issue(
          issues,
          'warning',
          `roles.${role.id}.nightOrder.${night}`,
          `夜序并列: ${key}（${existing} 与 ${role.id} 按角色顺序稳定排序）`,
        );
      } else {
        orderKeys.set(key, role.id);
      }
    }
    const wakes = role.nightOrder.first > 0 || role.nightOrder.other > 0;
    if (!wakes && role.nightPrompt) {
      issue(issues, 'warning', `roles.${role.id}.nightPrompt`, '有夜间提示但两个夜序都为 0');
    }
    if (wakes && !role.nightPrompt) {
      issue(issues, 'warning', `roles.${role.id}.nightPrompt`, '有夜序但缺少夜间提示');
    }
  }

  const countByTeam = new Map<string, number>();
  for (const role of script.roles) {
    countByTeam.set(role.team, (countByTeam.get(role.team) ?? 0) + 1);
  }
  const demonCount = countByTeam.get('demon') ?? 0;
  if (demonCount !== 1) {
    issue(issues, 'warning', 'roles.demon', `恶魔数量为 ${demonCount}，本期引擎只支持 1 名`);
  }

  const seenPlayers = new Set<number>();
  const setupRoles = script.roles.filter((role) => role.setup !== null);
  for (const role of setupRoles) {
    const delta = role.setup!.delta;
    const sum = delta.townsfolk + delta.outsider + delta.minion + delta.demon;
    if (sum !== 0) {
      issue(issues, 'error', `roles.${role.id}.setup`, '配比位移的四阵营合计必须为 0');
    }
    const changed =
      delta.townsfolk !== 0 ||
      delta.outsider !== 0 ||
      delta.minion !== 0 ||
      delta.demon !== 0 ||
      delta.travelers !== 0;
    if (!changed && !role.setup!.note) {
      issue(issues, 'error', `roles.${role.id}.setup`, '没有配比位移时必须填写 setup.note');
    }
  }
  for (const [i, ratio] of script.setupRatios.entries()) {
    if (seenPlayers.has(ratio.players)) {
      issue(issues, 'error', `setupRatios[${i}].players`, `重复的配板人数: ${ratio.players}`);
    }
    seenPlayers.add(ratio.players);
    checkRatio(ratio, countByTeam, `setupRatios[${i}]`, issues);
    // 每个 setup 角色的位移都要单独成立：男爵会要求额外外来者。
    for (const role of setupRoles) {
      const adjusted = adjustedRatio(ratio, [role.setup]);
      if (totalPlayers(adjusted) !== ratio.players) {
        issue(issues, 'error', `roles.${role.id}.setup`, '配比位移改变了基础总人数');
      }
      checkRatio(adjusted, countByTeam, `setupRatios[${i}]+${role.id}`, issues);
    }
  }
  for (let players = 5; players <= 15; players += 1) {
    if (!seenPlayers.has(players)) {
      issue(
        issues,
        script.source === 'builtin' ? 'error' : 'warning',
        `setupRatios.players.${players}`,
        `缺少 ${players} 人配比`,
      );
    }
  }

  return issues;
}

/** 基础配比查表；没有对应人数返回 null（由调用方给出业务错误）。 */
export function setupRatioFor(script: ScriptDefinition, players: number): SetupRatio | null {
  return script.setupRatios.find((ratio) => ratio.players === players) ?? null;
}

/**
 * 手动配板校验：人数、阵容是否属于剧本、角色唯一、阵营数量与 setup 位移。
 * 返回空数组表示可开局；`warning` 表示可继续但需要说书人确认（如规则待补）。
 */
export function validateSetup(
  script: ScriptDefinition,
  players: number,
  roleIds: string[],
): ContentIssue[] {
  const issues: ContentIssue[] = [];
  if (players < 5 || players > 15) {
    issue(issues, 'error', 'players', `配板人数必须在 5~15 之间: ${players}`);
  }
  const base = setupRatioFor(script, players);
  if (!base) issue(issues, 'error', 'players', `剧本没有 ${players} 人配比`);

  if (new Set(roleIds).size !== roleIds.length) {
    issue(issues, 'error', 'roles', '同一角色不能重复上板');
  }
  if (roleIds.length !== players) {
    issue(issues, 'error', 'roles', `上板角色数应为 ${players}，实际 ${roleIds.length}`);
  }

  const byId = new Map(script.roles.map((role) => [role.id, role]));
  const selected: RoleDefinition[] = [];
  roleIds.forEach((id, i) => {
    const role = byId.get(id);
    if (!role) {
      issue(issues, 'error', `roles[${i}]`, `角色不在剧本中: ${id}`);
      return;
    }
    selected.push(role);
  });

  const countByTeam = new Map<string, number>();
  for (const role of selected) {
    countByTeam.set(role.team, (countByTeam.get(role.team) ?? 0) + 1);
    if (role.needsSetupRule) {
      issue(issues, 'warning', `roles.${role.id}.setup`, '该角色配板规则待补，无法自动校验');
    }
  }
  if ((countByTeam.get('demon') ?? 0) !== 1) {
    issue(
      issues,
      'error',
      'roles.demon',
      `必须且只能有 1 名恶魔，实际 ${countByTeam.get('demon') ?? 0} 名`,
    );
  }

  if (!base) return issues;
  const expected = adjustedRatio(
    base,
    selected.map((role) => role.setup),
  );
  if (totalPlayers(expected) !== players) {
    issue(issues, 'error', 'setup', '配比位移后总人数与上板人数不一致');
  }
  for (const team of TEAM_KEYS) {
    if (expected[team] < 0) {
      issue(issues, 'error', `setup.${team}`, `配比位移后 ${team} 人数为负`);
      continue;
    }
    const actual = countByTeam.get(team) ?? 0;
    if (actual !== expected[team]) {
      issue(issues, 'error', `roles.${team}`, `${team} 人数应为 ${expected[team]}，实际 ${actual}`);
    }
  }
  return issues;
}

/** 转换为引擎注入的规则形态（引擎不读文件，也不依赖 content）。 */
export function toScriptRules(script: ScriptDefinition) {
  return {
    id: script.id,
    name: script.name,
    isCustom: script.source === 'imported',
    setupRatios: script.setupRatios,
    roles: script.roles.map((role) => ({
      id: role.id,
      nameZh: role.nameZh,
      abilityText: role.abilityText,
      team: role.team,
      firstNight: role.nightOrder?.first ?? 0,
      otherNight: role.nightOrder?.other ?? 0,
      prompt: role.nightPrompt?.text ?? null,
      reminderTokens: role.reminderTokens,
      setup: role.setup?.delta,
    })),
  };
}

export { RoleDefinitionSchema, ScriptDefinitionSchema };
export {
  importOfficialScript,
  sanitizeRichText,
  sourceFingerprint,
  stripHtml,
  type ScriptImportIssue,
  type ScriptImportOptions,
  type ScriptImportResult,
  type ScriptImportStats,
} from './adapters/officialScript';

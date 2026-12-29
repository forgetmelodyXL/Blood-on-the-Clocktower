import { createHash } from 'node:crypto';
import {
  DEFAULT_SETUP_DELTA,
  RoleDefinitionSchema,
  ScriptDefinitionSchema,
  officialRatio,
  type RoleDefinition,
  type ScriptDefinition,
} from '@botc/contracts';

/**
 * 官方脚本格式适配器（§2.9.1）：`_meta` + 角色数组 → 内部 `ScriptDefinition`。
 * 纯函数、不联网：图片只做 URL 校验与降级，不下载；E1–E10 一次返回全部问题。
 */

export type ScriptImportIssueLevel = 'error' | 'warning';

export interface ScriptImportIssue {
  level: ScriptImportIssueLevel;
  /** 稳定字段路径，前端可直接定位：`_meta.name` / `roles[3].ability`。 */
  path: string;
  message: string;
}

export interface ScriptImportStats {
  roles: number;
  travelers: number;
  images: number;
  imageFallbacks: number;
}

export interface ScriptImportResult {
  script: ScriptDefinition | null;
  issues: ScriptImportIssue[];
  stats: ScriptImportStats;
}

export interface ScriptImportOptions {
  /** 由 API 生成：`imported-<owner 短 id>-<名称哈希>`，同名校验版本时沿用。 */
  scriptId: string;
  /** 原始文本字节数，用于 E7。 */
  rawBytes: number;
  /** `IMAGE_HOST_ALLOWLIST`；未列入的图标降级占位。 */
  imageHosts: string[];
  maxBytes?: number;
}

const TEAMS: ReadonlySet<string> = new Set([
  'townsfolk',
  'outsider',
  'minion',
  'demon',
  'traveler',
  'fabled',
]);

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const DEFAULT_MAX_BYTES = 1024 * 1024;
const DANGEROUS = [/<\s*script/i, /\son[a-z]+\s*=/i, /javascript:/i];
const RICH_TAG = /<(\/?)(br|b|strong|em|p)(?:\s[^>]*)?>/gi;

function push(
  issues: ScriptImportIssue[],
  level: ScriptImportIssueLevel,
  path: string,
  message: string,
): void {
  issues.push({ level, path, message });
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 安全扫描只针对原文，命中即报错；清洗稍后再做，避免"先洗后漏"。 */
function scanDangerous(issues: ScriptImportIssue[], value: unknown, path: string): void {
  if (typeof value !== 'string') return;
  if (DANGEROUS.some((pattern) => pattern.test(value))) {
    push(issues, 'error', path, 'E6 文本含脚本注入特征（<script> / on*= / javascript:）');
  }
}

function scanRoleText(
  issues: ScriptImportIssue[],
  role: Record<string, unknown>,
  index: number,
): void {
  for (const key of [
    'name',
    'ability',
    'flavor',
    'firstNightReminder',
    'otherNightReminder',
    'image',
    'reminders',
    'remindersGlobal',
  ]) {
    const value = role[key];
    if (Array.isArray(value)) {
      value.forEach((item, i) => scanDangerous(issues, item, `roles[${index}].${key}[${i}]`));
    } else {
      scanDangerous(issues, value, `roles[${index}].${key}`);
    }
  }
}

/** 纯文本清洗：去掉全部标签并还原常见实体（能力/名称/标记用）。 */
export function stripHtml(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .trim();
}

/**
 * 富文本白名单清洗：先把合法标签换成占位符，清掉其余标签，再还原合法标签。
 * 只保留 `br/b/strong/em/p`，与 §2.9.1 定稿一致；不保留任何属性。
 */
export function sanitizeRichText(raw: string): string {
  const tokens: string[] = [];
  const marked = raw.replace(RICH_TAG, (_match, slash: string, tag: string) => {
    tokens.push(`<${slash}${tag.toLowerCase()}>`);
    return `\uE000${tokens.length - 1}\uE000`;
  });
  const stripped = stripHtml(marked);
  return stripped.replace(
    /\uE000(\d+)\uE000/g,
    (_match, index: string) => tokens[Number(index)] ?? '',
  );
}

/** 规范化 JSON（键排序）用于 fingerprint 与 ext 角色 id 命名空间。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(',')}}`;
}

export function sourceFingerprint(input: unknown): string {
  return createHash('sha256').update(canonicalJson(input)).digest('hex').slice(0, 12);
}

interface ImageDecision {
  url?: string;
  fallback: boolean;
}

function resolveImage(raw: unknown, hosts: ReadonlySet<string>): ImageDecision {
  const value = text(raw);
  if (!value) return { fallback: false };
  // 混合内容：https 页面会拦 http 图，导入时统一升级。
  const upgraded = value.startsWith('http://') ? `https://${value.slice('http://'.length)}` : value;
  let url: URL;
  try {
    url = new URL(upgraded);
  } catch {
    return { fallback: true };
  }
  if (url.protocol !== 'https:') return { fallback: true };
  if (!hosts.has(url.hostname.toLowerCase())) return { fallback: true };
  const extension = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1]?.toLowerCase();
  if (extension && !IMAGE_EXTENSIONS.has(extension)) return { fallback: true };
  return { url: url.toString(), fallback: false };
}

function safeNightOrder(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => stripHtml(text(item))).filter((item) => item.length > 0);
}

function buildRole(
  raw: Record<string, unknown>,
  index: number,
  fingerprint: string,
  image: ImageDecision,
  issues: ScriptImportIssue[],
): RoleDefinition | null {
  const rawId = text(raw.id);
  const promptText = stripHtml(text(raw.firstNightReminder) || text(raw.otherNightReminder));
  const hasSetup = raw.setup === 1 || raw.setup === '1' || raw.setup === true;
  const parsed = RoleDefinitionSchema.safeParse({
    id: `ext:${fingerprint}:${rawId}`,
    extRoleId: rawId || undefined,
    nameZh: stripHtml(text(raw.name)),
    nameEn: '',
    team: text(raw.team),
    abilityText: stripHtml(text(raw.ability)),
    nightOrder: { first: safeNightOrder(raw.firstNight), other: safeNightOrder(raw.otherNight) },
    nightPrompt: promptText ? { text: promptText, input: 'none', optional: false } : null,
    reminderTokens: stringList(raw.reminders),
    globalTokens: stringList(raw.remindersGlobal),
    setup: hasSetup
      ? { delta: { ...DEFAULT_SETUP_DELTA }, note: '官方 setup 标记：具体配板规则需导入者补全' }
      : null,
    flavorText: stripHtml(text(raw.flavor)) || undefined,
    imageUrl: image.url,
    sourceEdition: text(raw.edition) || undefined,
    needsTranslation: true,
    needsSetupRule: hasSetup,
  });
  if (parsed.success) return parsed.data;
  for (const error of parsed.error.issues) {
    push(
      issues,
      'error',
      error.path.length > 0 ? `roles[${index}].${error.path.join('.')}` : `roles[${index}]`,
      error.message,
    );
  }
  return null;
}

export function importOfficialScript(
  input: unknown,
  options: ScriptImportOptions,
): ScriptImportResult {
  const issues: ScriptImportIssue[] = [];
  const stats: ScriptImportStats = { roles: 0, travelers: 0, images: 0, imageFallbacks: 0 };
  const hosts = new Set(options.imageHosts.map((host) => host.toLowerCase()));
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  if (!Number.isFinite(options.rawBytes) || options.rawBytes > maxBytes) {
    push(issues, 'error', '', `E7 文件超过 ${Math.floor(maxBytes / 1024)} KB`);
  }
  if (!Array.isArray(input)) {
    push(issues, 'error', '', 'E1 顶层必须是数组');
    return { script: null, issues, stats };
  }

  const isObject = (item: unknown): item is Record<string, unknown> =>
    Boolean(item) && typeof item === 'object' && !Array.isArray(item);
  // 官方文件有两种元信息写法：`{"_meta":{...}}` 包装体，或首条直接是 `{"id":"_meta",...}`。
  const isMetaEntry = (item: unknown): boolean =>
    isObject(item) && ('_meta' in item || item.id === '_meta');

  const metas = input.filter(isMetaEntry);
  if (metas.length !== 1) {
    push(issues, 'error', '', 'E1 必须且只能包含一个 _meta');
    return { script: null, issues, stats };
  }
  const metaEntry = metas[0]!;
  const meta = '_meta' in metaEntry ? metaEntry._meta : metaEntry;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    push(issues, 'error', '_meta', 'E1 _meta 必须是对象');
    return { script: null, issues, stats };
  }
  const metaObject = meta as Record<string, unknown>;

  const rawRoles = input.filter((item) => !isMetaEntry(item));
  const roles = rawRoles.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === 'object' && !Array.isArray(item),
  );
  stats.roles = roles.length;
  for (const [index, item] of rawRoles.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      push(issues, 'error', `roles[${index}]`, 'E1 角色条目必须是对象');
    }
  }

  const name = stripHtml(text(metaObject.name));
  if (!name) push(issues, 'error', '_meta.name', 'E2 _meta.name 不能为空');
  if (roles.length < 5 || roles.length > 200) {
    push(issues, 'error', 'roles', `E2 角色数必须在 5~200 之间（当前 ${roles.length}）`);
  }

  scanDangerous(issues, metaObject.name, '_meta.name');
  scanDangerous(issues, metaObject.description, '_meta.description');
  scanDangerous(issues, metaObject.logo, '_meta.logo');
  const additional = Array.isArray(metaObject.additional) ? metaObject.additional : [];
  const introRaw = additional
    .map((item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? text((item as Record<string, unknown>)['剧本介绍'])
        : '',
    )
    .find((item) => item.length > 0);
  scanDangerous(issues, introRaw, '_meta.additional.剧本介绍');

  const seenIds = new Map<string, number>();
  const seenNames = new Map<string, number>();
  const teamCount = new Map<string, number>();
  const images: ImageDecision[] = [];

  roles.forEach((role, index) => {
    scanRoleText(issues, role, index);
    const id = text(role.id);
    const roleName = text(role.name);
    const team = text(role.team);
    const ability = text(role.ability);
    if (!id) push(issues, 'error', `roles[${index}].id`, 'E3 缺少 id');
    if (!roleName) push(issues, 'error', `roles[${index}].name`, 'E3 缺少 name');
    if (!team) push(issues, 'error', `roles[${index}].team`, 'E3 缺少 team');
    else if (!TEAMS.has(team)) {
      push(issues, 'error', `roles[${index}].team`, `E3 未知阵营: ${team}`);
    }
    if (!ability) push(issues, 'error', `roles[${index}].ability`, 'E3 缺少 ability');

    for (const [field, value] of [
      ['firstNight', role.firstNight],
      ['otherNight', role.otherNight],
    ] as const) {
      if (value === undefined || value === null) continue;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        push(issues, 'error', `roles[${index}].${field}`, 'E5 夜序必须是非负整数');
      }
    }

    if (id) {
      const first = seenIds.get(id);
      if (first !== undefined) {
        push(issues, 'error', `roles[${index}].id`, `E4 角色 id 与 roles[${first}] 重复: ${id}`);
      } else {
        seenIds.set(id, index);
      }
    }
    if (roleName) {
      const first = seenNames.get(roleName);
      if (first !== undefined) {
        push(
          issues,
          'error',
          `roles[${index}].name`,
          `E4 角色名与 roles[${first}] 重复: ${roleName}`,
        );
      } else {
        seenNames.set(roleName, index);
      }
    }
    if (TEAMS.has(team)) teamCount.set(team, (teamCount.get(team) ?? 0) + 1);
    images.push(resolveImage(role.image, hosts));
  });

  const demons = teamCount.get('demon') ?? 0;
  if (demons !== 1) {
    push(issues, 'warning', 'roles', `E8 恶魔数量为 ${demons}，本期引擎只支持 1 名`);
  }
  stats.travelers = teamCount.get('traveler') ?? 0;

  const uncovered: number[] = [];
  for (let players = 5; players <= 15; players += 1) {
    const ratio = officialRatio(players);
    if (!ratio) continue;
    const enough =
      (teamCount.get('townsfolk') ?? 0) >= ratio.townsfolk &&
      (teamCount.get('outsider') ?? 0) >= ratio.outsider &&
      (teamCount.get('minion') ?? 0) >= ratio.minion &&
      (teamCount.get('demon') ?? 0) >= ratio.demon;
    if (!enough) uncovered.push(players);
  }
  if (uncovered.length > 0) {
    push(issues, 'warning', 'setupRatios', `E9 阵营配比无法覆盖 ${uncovered.join('、')} 人局`);
  }

  const fingerprint = sourceFingerprint(input);
  const mappedRoles: RoleDefinition[] = [];
  roles.forEach((role, index) => {
    const image = images[index] ?? { fallback: false };
    if (image.fallback) stats.imageFallbacks += 1;
    else if (image.url) stats.images += 1;
    const mapped = buildRole(role, index, fingerprint, image, issues);
    if (mapped) mappedRoles.push(mapped);
  });

  const logo = resolveImage(metaObject.logo, hosts);
  if (logo.fallback) stats.imageFallbacks += 1;
  else if (logo.url) stats.images += 1;
  if (stats.imageFallbacks > 0) {
    push(
      issues,
      'warning',
      'image',
      `E10 ${stats.imageFallbacks} 个图标域名不在白名单或格式不受支持，已回退占位`,
    );
  }

  const candidate = {
    id: options.scriptId,
    name: name || '未命名剧本',
    version: 1,
    source: 'imported' as const,
    description: sanitizeRichText(text(metaObject.description)) || undefined,
    intro: introRaw ? sanitizeRichText(introRaw) : undefined,
    logoUrl: logo.url,
    roles: mappedRoles,
    setupRatios: [],
  };
  const parsed = ScriptDefinitionSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const error of parsed.error.issues) {
      push(issues, 'error', error.path.join('.'), error.message);
    }
  }

  const hasError = issues.some((issue) => issue.level === 'error');
  return {
    script: hasError || !parsed.success ? null : parsed.data,
    issues,
    stats,
  };
}

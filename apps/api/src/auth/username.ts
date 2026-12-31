import type { EngineError } from '@botc/contracts';

/**
 * 登录名（username）与显示名（nickname）分离（§2.15.10 / D29 修订）：
 * - username：仅 `[A-Za-z0-9_]`，字母开头，3–20 位，大小写不敏感唯一，R1 注册后不可改；
 * - nickname：桌面显示名，1–20 个可见字符，沿用唯一约束。
 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
export const NICKNAME_MIN = 1;
export const NICKNAME_MAX = 20;

const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

/** 保留词（大小写不敏感）：避免冒充官方身份。 */
const RESERVED_USERNAMES = new Set([
  'admin',
  'official',
  'system',
  'support',
  'storyteller',
  // 中文保留词同样登记：即使当前字符集不允许，也不给未来放宽留坑。
  '说书人',
  '管理员',
  '系统',
  '官方',
  '客服',
]);

/** C0/C1 控制字符与零宽/方向控制：昵称里不可见但有副作用，一律拒绝。 */
function hasInvisibleControl(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

export function charLength(value: string): number {
  return [...value].length;
}

/** 大小写不敏感比较只认小写形态；展示仍用用户输入的原样。 */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsername(raw: string): EngineError | null {
  const username = raw.trim();
  const length = charLength(username);
  if (length < USERNAME_MIN || length > USERNAME_MAX) {
    return {
      code: 'INVALID_USERNAME',
      message: `用户名需 ${USERNAME_MIN}–${USERNAME_MAX} 位`,
    };
  }
  if (!USERNAME_PATTERN.test(username)) {
    return {
      code: 'INVALID_USERNAME',
      message: '用户名只能使用字母、数字与下划线，且必须以字母开头',
    };
  }
  if (RESERVED_USERNAMES.has(username.toLowerCase())) {
    return { code: 'INVALID_USERNAME', message: '该用户名为保留词，请换一个' };
  }
  return null;
}

export function validateNickname(raw: string): EngineError | null {
  const nickname = raw.trim();
  const length = charLength(nickname);
  if (length < NICKNAME_MIN || length > NICKNAME_MAX) {
    return {
      code: 'INVALID_COMMAND',
      message: `昵称需 ${NICKNAME_MIN}–${NICKNAME_MAX} 个字符`,
    };
  }
  if (hasInvisibleControl(nickname)) {
    return { code: 'INVALID_COMMAND', message: '昵称不能包含控制字符' };
  }
  return null;
}

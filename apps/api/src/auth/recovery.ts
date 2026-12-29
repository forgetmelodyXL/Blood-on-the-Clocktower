import { randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from './password';

/**
 * 恢复码（§2.15.2）：12 位 base32，展示为 `XXXX-XXXX-XXXX`。
 * 服务端只存哈希，明文只在注册/重置响应里出现一次。
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const RECOVERY_LENGTH = 12;

export function generateRecoveryCode(): string {
  const bytes = randomBytes(RECOVERY_LENGTH);
  let raw = '';
  for (const byte of bytes) raw += ALPHABET[byte % ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** 用户可能带空格/小写/漏写分隔符，统一归一化后再比对。 */
export function normalizeRecoveryCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export function hashRecoveryCode(code: string): Promise<string> {
  return hashPassword(normalizeRecoveryCode(code));
}

export async function verifyRecoveryCode(hash: string | null, code: string): Promise<boolean> {
  if (!hash || normalizeRecoveryCode(code).length !== RECOVERY_LENGTH) {
    // 长度不对也走一次哈希，避免"格式错误立刻返回"形成可测量的分支。
    await verifyPassword(hash, normalizeRecoveryCode(code) || 'x');
    return false;
  }
  return verifyPassword(hash, normalizeRecoveryCode(code));
}

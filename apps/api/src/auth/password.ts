import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import type { EngineError } from '@botc/contracts';

/**
 * 密码存储（§2.15.3）：argon2id，OWASP 基线 m=19456KiB / t=2 / p=1。
 * 全局限并发 2 是资源预算的硬约束（api 容器 768m），不是性能优化。
 */
const ARGON_OPTIONS = {
  algorithm: 2, // argon2id
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72;
export const HASH_CONCURRENCY = 2;
export const HASH_QUEUE_LIMIT = 16;

/** 内置弱口令（小写比较）：只挡最常被扫的那批，不做字典工程。 */
const WEAK_PASSWORDS = new Set([
  '1234567890',
  '12345678901',
  'password',
  'password1',
  'password123',
  'qwertyuiop',
  'qwerty123',
  '1111111111',
  'abc1234567',
  'iloveyou12',
  'admin12345',
  'letmein123',
  'welcome123',
  'passw0rd12',
]);

export class HashQueueFullError extends Error {
  constructor() {
    super('密码校验排队已满');
    this.name = 'HashQueueFullError';
  }
}

/**
 * 并发闸门：最多 2 个哈希在跑，排队上限 16，超了直接拒绝（不排队到内存爆）。
 * 单实例内存计数足够（§2.15.7 明确不引 Redis）。
 */
class HashGate {
  private active = 0;
  private queued: Array<() => void> = [];

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= HASH_CONCURRENCY) {
      if (this.queued.length >= HASH_QUEUE_LIMIT) throw new HashQueueFullError();
      await new Promise<void>((resolve) => this.queued.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queued.shift();
      if (next) next();
    }
  }
}

const gate = new HashGate();

/** 只用于测试断言"是否真的跑了一次哈希"，不含任何敏感信息。 */
export const hashStats = { hashed: 0, verified: 0 };

/** 用户不存在时也跑一次真实哈希，保证响应路径与耗时一致（防枚举/时序侧信道）。 */
let dummyHash: Promise<string> | null = null;
function dummyHashValue(): Promise<string> {
  dummyHash ??= argonHash('botc-dummy-password-for-timing', ARGON_OPTIONS);
  return dummyHash;
}

export function hashPassword(password: string): Promise<string> {
  return gate.run(async () => {
    hashStats.hashed += 1;
    return argonHash(password, ARGON_OPTIONS);
  });
}

export async function verifyPassword(hash: string | null, password: string): Promise<boolean> {
  if (!hash) {
    // 用户不存在也走一次真实校验，响应路径与耗时一致（防枚举）。
    await gate.run(async () => {
      hashStats.verified += 1;
      await argonVerify(await dummyHashValue(), password).catch(() => false);
      return true;
    });
    return false;
  }
  return gate.run(async () => {
    hashStats.verified += 1;
    return argonVerify(hash, password).catch(() => false);
  });
}

export function validatePassword(password: string): EngineError | null {
  if (password.length < PASSWORD_MIN) {
    return {
      code: 'WEAK_PASSWORD',
      message: `密码至少 ${PASSWORD_MIN} 位`,
    };
  }
  if (password.length > PASSWORD_MAX) {
    return { code: 'WEAK_PASSWORD', message: `密码最多 ${PASSWORD_MAX} 位` };
  }
  if (WEAK_PASSWORDS.has(password.toLowerCase())) {
    return { code: 'WEAK_PASSWORD', message: '密码过于常见，请换一个' };
  }
  return null;
}

/** 用户名规则：3–20 位字母数字下划线，注册后不可改（防冒充说书人）。 */
export function validateUsername(username: string): EngineError | null {
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    return { code: 'INVALID_COMMAND', message: '登录名需 3–20 位字母、数字或下划线' };
  }
  return null;
}

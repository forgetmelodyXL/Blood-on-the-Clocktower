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

/**
 * 房间口令比登录口令轻一档（§2.17.4）：低熵短口令，且"15 人同时进房"是常态。
 * 独立并发闸 4：与登录闸 2 分开排队，进房高峰不会把登录堵住。
 */
const ROOM_ARGON_OPTIONS = {
  algorithm: 2,
  memoryCost: 9216,
  timeCost: 2,
  parallelism: 1,
} as const;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72;
export const HASH_CONCURRENCY = 2;
export const HASH_QUEUE_LIMIT = 16;
export const ROOM_PASSWORD_MIN = 4;
export const ROOM_PASSWORD_MAX = 32;
export const ROOM_HASH_CONCURRENCY = 4;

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

  constructor(
    private readonly concurrency = HASH_CONCURRENCY,
    private readonly queueLimit = HASH_QUEUE_LIMIT,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      if (this.queued.length >= this.queueLimit) throw new HashQueueFullError();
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
const roomGate = new HashGate(ROOM_HASH_CONCURRENCY);

/** 只用于测试断言"是否真的跑了一次哈希"，不含任何敏感信息。 */
export const hashStats = { hashed: 0, verified: 0, roomHashed: 0, roomVerified: 0 };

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

export function validatePassword(
  password: string,
  identity: { username?: string | null; email?: string | null } = {},
): EngineError | null {
  const length = [...password].length;
  if (length < PASSWORD_MIN) {
    return {
      code: 'WEAK_PASSWORD',
      message: `密码至少 ${PASSWORD_MIN} 位`,
    };
  }
  if (length > PASSWORD_MAX) {
    return { code: 'WEAK_PASSWORD', message: `密码最多 ${PASSWORD_MAX} 位` };
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return { code: 'WEAK_PASSWORD', message: '密码需同时包含字母与数字' };
  }
  const lower = password.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) {
    return { code: 'WEAK_PASSWORD', message: '密码过于常见，请换一个' };
  }
  // 用户名/邮箱前缀不能出现在密码里：太短的片段（<3）会造成大面积误杀，忽略。
  const fragments = [
    identity.username?.trim().toLowerCase(),
    identity.email?.split('@')[0]?.trim().toLowerCase(),
  ].filter((item): item is string => typeof item === 'string' && item.length >= 3);
  if (fragments.some((fragment) => lower.includes(fragment))) {
    return { code: 'WEAK_PASSWORD', message: '密码不能包含用户名或邮箱前缀' };
  }
  return null;
}

/** 房间口令（§2.17.4）：4–32 位，允许纯数字，靠限频而不是复杂度兜底。 */
export function validateRoomPassword(password: string): EngineError | null {
  if (password.length < ROOM_PASSWORD_MIN || password.length > ROOM_PASSWORD_MAX) {
    return {
      code: 'INVALID_COMMAND',
      message: `房间口令需 ${ROOM_PASSWORD_MIN}–${ROOM_PASSWORD_MAX} 位`,
    };
  }
  return null;
}

/** 房间口令与登录口令各用一个闸；这里额外保留一份 dummy 哈希以对齐失败耗时。 */
let roomDummyHash: Promise<string> | null = null;
function roomDummyHashValue(): Promise<string> {
  roomDummyHash ??= argonHash('botc-room-dummy-password', ROOM_ARGON_OPTIONS);
  return roomDummyHash;
}

export function hashRoomPassword(password: string): Promise<string> {
  return roomGate.run(async () => {
    hashStats.roomHashed += 1;
    return argonHash(password, ROOM_ARGON_OPTIONS);
  });
}

/** 校验失败与限流都走这一条路径，避免时间侧信道区分错误原因。 */
export async function verifyRoomPassword(hash: string | null, password: string): Promise<boolean> {
  if (!hash) {
    await roomGate.run(async () => {
      hashStats.roomVerified += 1;
      await argonVerify(await roomDummyHashValue(), password).catch(() => false);
      return true;
    });
    return false;
  }
  return roomGate.run(async () => {
    hashStats.roomVerified += 1;
    return argonVerify(hash, password).catch(() => false);
  });
}

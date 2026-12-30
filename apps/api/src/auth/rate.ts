/** 限流与锁定（§2.15.7）：单实例内存计数，不引 Redis；失败另写 auth_events 审计。 */

export interface WindowRule {
  limit: number;
  windowMs: number;
}

export const LOGIN_IP_RULE: WindowRule = { limit: 20, windowMs: 10 * 60 * 1000 };
export const REGISTER_IP_RULE: WindowRule = { limit: 5, windowMs: 60 * 60 * 1000 };
/** 改昵称（§2.15.13）：同一账号 10 分钟最多 3 次，挡"抢注—改名—再抢注"。 */
export const NICKNAME_RENAME_RULE: WindowRule = { limit: 3, windowMs: 10 * 60 * 1000 };
export const ACCOUNT_FAILURE_LIMIT = 5;
export const ACCOUNT_LOCK_MS = 15 * 60 * 1000;

interface Bucket {
  count: number;
  resetAt: number;
}

export class FixedWindowLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /** 返回 false 表示超限（调用方统一转 `RATE_LIMITED`）。 */
  hit(key: string, rule: WindowRule, now = Date.now()): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + rule.windowMs });
      return true;
    }
    if (bucket.count >= rule.limit) return false;
    bucket.count += 1;
    return true;
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}

/**
 * 账号级连续失败计数：到 5 次交给调用方写 `users.locked_until`。
 * 计数只在内存里，重启归零——锁定本身在库里仍然生效。
 */
export class FailureTracker {
  private readonly failures = new Map<string, number>();

  noteFailure(userId: string): boolean {
    const next = (this.failures.get(userId) ?? 0) + 1;
    if (next >= ACCOUNT_FAILURE_LIMIT) {
      this.failures.delete(userId);
      return true;
    }
    this.failures.set(userId, next);
    return false;
  }

  reset(userId: string): void {
    this.failures.delete(userId);
  }
}

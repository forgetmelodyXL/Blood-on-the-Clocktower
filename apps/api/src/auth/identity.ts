import type { UserRepository } from '../db/users';
import { normalizeEmail } from './email';
import { verifyPassword } from './password';
import { normalizeUsername } from './username';

/**
 * 登录方式扩展位（D29）：把"这次请求是谁"与"拿到身份之后做什么"切开。
 * 会话、座位归属、权限判定只认 userId；本期只有 password 一个 resolver。
 *
 * 标识符同时支持用户名与已绑定邮箱（§2.15.10 修订）：用户名只含 [A-Za-z0-9_]，
 * 因此带 `@` 的一律按邮箱查；邮箱查找只命中已绑定的行。
 */
export interface AuthInput {
  /** 用户名或已绑定邮箱（调用方已 trim）。 */
  identifier: string;
  password: string;
}

export interface ResolvedIdentity {
  userId: string;
}

export interface IdentityResolver {
  readonly id: 'password' | (string & {});
  resolve(input: AuthInput): Promise<ResolvedIdentity | null>;
}

export interface PasswordResolverDeps {
  users: UserRepository;
  /** 校验成功后由调用方处理锁定/失败计数，这里只回答"凭据对不对"。 */
  onResolved?: (userId: string) => void | Promise<void>;
  onRejected?: (userId: string | null) => void | Promise<void>;
}

export function createPasswordResolver(deps: PasswordResolverDeps): IdentityResolver {
  return {
    id: 'password',
    async resolve(input) {
      const byEmail = input.identifier.includes('@')
        ? await deps.users.findCredentialByEmail(normalizeEmail(input.identifier))
        : await deps.users.findCredentialByUsername(normalizeUsername(input.identifier));
      // 用户不存在也跑一次 dummy 哈希：响应路径与耗时一致（防枚举）。
      const ok = await verifyPassword(byEmail?.passwordHash ?? null, input.password);
      if (!byEmail || !ok) {
        await deps.onRejected?.(byEmail?.userId ?? null);
        return null;
      }
      if (byEmail.lockedUntil !== null && byEmail.lockedUntil > Date.now()) {
        await deps.onRejected?.(byEmail.userId);
        return null;
      }
      await deps.onResolved?.(byEmail.userId);
      return { userId: byEmail.userId };
    },
  };
}

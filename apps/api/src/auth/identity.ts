import type { UserRepository } from '../db/users';
import { verifyPassword } from './password';

/**
 * 登录方式扩展位（D29）：把"这次请求是谁"与"拿到身份之后做什么"切开。
 * 会话、座位归属、权限判定只认 userId；本期只有 password 一个 resolver。
 */
export interface AuthInput {
  /** 登录邮箱（已规范化）；两段式迁移期间也可能是旧 username。 */
  email: string;
  password: string;
}

export interface ResolvedIdentity {
  userId: string;
  /** true = 旧 username 账号，尚未补邮箱；调用方必须引导补邮箱。 */
  legacy: boolean;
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
      const byEmail = await deps.users.findCredentialByEmail(input.email);
      // 两段式迁移第一段：旧 username 账号没有邮箱，允许用旧登录名继续登录并补邮箱。
      const credential =
        byEmail ??
        (input.email.includes('@') ? null : await deps.users.findCredentialByUsername(input.email));
      // 用户不存在也跑一次 dummy 哈希：响应路径与耗时一致（防枚举）。
      const ok = await verifyPassword(credential?.passwordHash ?? null, input.password);
      if (!credential || !ok) {
        await deps.onRejected?.(credential?.userId ?? null);
        return null;
      }
      if (credential.lockedUntil !== null && credential.lockedUntil > Date.now()) {
        await deps.onRejected?.(credential.userId);
        return null;
      }
      await deps.onResolved?.(credential.userId);
      return { userId: credential.userId, legacy: credential.email === null };
    },
  };
}

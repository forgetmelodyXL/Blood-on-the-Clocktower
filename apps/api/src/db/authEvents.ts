import type { PgPool } from './pool';

export type AuthEventKind =
  | 'register'
  | 'upgrade'
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'logout_all'
  | 'logout_others'
  | 'recover'
  | 'locked'
  | 'bind_email'
  | 'nickname_change'
  | 'password_change'
  | 'cli_reset';

/**
 * 审计（§2.15.7）：只记"发生了什么"，绝不记密码/恢复码/令牌。
 * 保留 30 天由 M8 的清理任务负责，这里只写。
 */
export class AuthEventRepository {
  constructor(private readonly pool: PgPool) {}

  async record(kind: AuthEventKind, userId: string | null, ip: string | null): Promise<void> {
    await this.pool.query('INSERT INTO auth_events (user_id, ip, kind) VALUES ($1, $2, $3)', [
      userId,
      ip,
      kind,
    ]);
  }
}

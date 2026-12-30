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
  | 'cli_reset'
  | 'admin.user.disabled'
  | 'admin.user.enabled'
  | 'admin.user.force_logout';

export interface AdminAuditMeta {
  /** 执行操作的管理员。 */
  actorUserId?: string | null;
  /** 被操作的账号。 */
  targetUserId?: string | null;
  /** 仅禁用操作记录原因（v1.24，2–100 字）。 */
  reason?: string | null;
}

/**
 * 审计（§2.15.7 / §2.20.6）：只记"发生了什么"，绝不记密码/恢复码/令牌。
 * 保留 30 天由 M8 的清理任务负责，这里只写。
 */
export class AuthEventRepository {
  constructor(private readonly pool: PgPool) {}

  async record(
    kind: AuthEventKind,
    userId: string | null,
    ip: string | null,
    meta: AdminAuditMeta = {},
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO auth_events (user_id, ip, kind, actor_user_id, target_user_id, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        userId,
        ip,
        kind,
        meta.actorUserId ?? null,
        meta.targetUserId ?? null,
        meta.reason ?? null,
      ],
    );
  }
}

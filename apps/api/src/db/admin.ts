import type { PoolClient } from 'pg';
import type { EngineError } from '@botc/contracts';
import type { PgPool } from './pool';
import type { UserRole } from './users';
import { maskEmail } from '../auth/email';

export type AdminUserStatus = 'active' | 'disabled';

export interface AdminUserRow {
  id: string;
  nickname: string;
  /** 掩码邮箱：完整邮箱没有下发入口（§2.20.3）。 */
  emailMasked: string | null;
  role: UserRole;
  status: AdminUserStatus;
  disabledAt: number | null;
  /** 最近一条 `admin.user.disabled` 的原因；仅禁用状态下发（v1.24）。 */
  disabledReason: string | null;
  lastLoginAt: number | null;
  createdAt: number;
  sessionCount: number;
  /** keyset 游标用的完整精度文本，不进入 DTO。 */
  createdAtCursor: string;
}

export interface AdminUserPage {
  users: AdminUserRow[];
  nextCursor: string | null;
}

export interface AdminAuditRow {
  kind: string;
  actorNickname: string | null;
  targetNickname: string | null;
  reason: string | null;
  ip: string | null;
  createdAt: number;
}

export type AdminMutationResult =
  | { ok: true; revokedSessions: number; waitingRoomIds: string[] }
  | { ok: false; error: EngineError };

interface UserListSqlRow {
  id: string;
  nickname: string;
  email: string | null;
  role: UserRole;
  disabled_at: Date | null;
  disabled_reason: string | null;
  last_login_at: Date | null;
  created_at: Date;
  created_at_ms: string | number;
  created_at_text: string;
  session_count: number;
}

function failed(code: EngineError['code'], message: string): { ok: false; error: EngineError } {
  return { ok: false, error: { code, message } };
}

/**
 * 管理端读写（§2.20）：列表只 select 展示字段，密码与恢复码哈希永不出库；
 * 禁用/启用/强制下线与审计在同一事务里完成，避免"会话还在、状态已变"。
 */
export class AdminRepository {
  constructor(private readonly pool: PgPool) {}

  async listUsers(query: {
    q: string;
    status: AdminUserStatus | 'all';
    cursor: { createdAt: string; id: string } | null;
    limit: number;
  }): Promise<AdminUserPage> {
    const params: unknown[] = [];
    const clauses = [`u.kind = 'account'`];
    if (query.q) {
      params.push(query.q);
      clauses.push(
        `(u.nickname ILIKE $${params.length} || '%' OR lower(u.email) LIKE lower($${params.length}) || '%')`,
      );
    }
    if (query.status === 'active') clauses.push('u.disabled_at IS NULL');
    if (query.status === 'disabled') clauses.push('u.disabled_at IS NOT NULL');
    if (query.cursor) {
      params.push(query.cursor.createdAt, query.cursor.id);
      clauses.push(`(u.created_at, u.id) < ($${params.length - 1}::timestamptz, $${params.length}::text)`);
    }
    params.push(query.limit + 1);
    const result = await this.pool.query<UserListSqlRow>(
      `SELECT u.id, u.nickname, u.email, u.role, u.disabled_at, u.last_login_at,
              u.created_at, u.created_at::text AS created_at_text,
              (extract(epoch FROM u.created_at) * 1000)::bigint AS created_at_ms,
              (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id) AS session_count,
              (SELECT e.reason
                 FROM auth_events e
                WHERE e.target_user_id = u.id AND e.kind = 'admin.user.disabled'
                ORDER BY e.created_at DESC, e.id DESC
                LIMIT 1) AS disabled_reason
         FROM users u
        WHERE ${clauses.join(' AND ')}
        ORDER BY u.created_at DESC, u.id DESC
        LIMIT $${params.length}`,
      params,
    );
    const rows = result.rows.slice(0, query.limit);
    const last = rows[rows.length - 1];
    return {
      users: rows.map((row) => ({
        id: row.id,
        nickname: row.nickname,
        emailMasked: maskEmail(row.email),
        role: row.role,
        status: row.disabled_at ? 'disabled' : 'active',
        disabledAt: row.disabled_at ? row.disabled_at.getTime() : null,
        disabledReason: row.disabled_at ? row.disabled_reason : null,
        lastLoginAt: row.last_login_at ? row.last_login_at.getTime() : null,
        createdAt: Number(row.created_at_ms),
        sessionCount: Number(row.session_count),
        createdAtCursor: row.created_at_text,
      })),
      nextCursor:
        result.rows.length > query.limit && last ? `${last.created_at_text}|${last.id}` : null,
    };
  }

  /**
   * 禁用（§2.20.4 / §2.20.5）：
   * - 不能禁用自己；
   * - 事务内锁住全部可用 admin，避免两个 admin 同时互禁；
   * - 进行中房间的说书人拒绝禁用，等待中房间随禁用一起结束（返回房间 id 由调用方 game.end）。
   */
  async disable(input: {
    actorId: string;
    targetId: string;
    reason: string;
    ip: string | null;
  }): Promise<AdminMutationResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (input.actorId === input.targetId) {
        await client.query('ROLLBACK');
        return failed('SELF_ADMIN_ACTION_FORBIDDEN', '不能禁用自己');
      }
      const target = await client.query<{ id: string; role: UserRole; disabled_at: Date | null }>(
        'SELECT id, role, disabled_at FROM users WHERE id = $1 FOR UPDATE',
        [input.targetId],
      );
      const row = target.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        return failed('USER_NOT_FOUND', '用户不存在');
      }
      if (row.disabled_at) {
        await client.query('ROLLBACK');
        return { ok: true, revokedSessions: 0, waitingRoomIds: [] };
      }
      if (row.role === 'admin') {
        const admins = await client.query<{ id: string }>(
          "SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL FOR UPDATE",
        );
        if (admins.rows.length <= 1) {
          await client.query('ROLLBACK');
          return failed('LAST_ADMIN_REQUIRED', '至少保留一名可用管理员');
        }
      }
      const playing = await client.query<{ id: string }>(
        "SELECT id FROM games WHERE st_user_id = $1 AND status = 'playing' LIMIT 1",
        [input.targetId],
      );
      if (playing.rows.length > 0) {
        await client.query('ROLLBACK');
        return failed('DISABLE_REQUIRES_GAME_END', '该用户是进行中对局的说书人，请先结束对局');
      }
      const waiting = await client.query<{ id: string }>(
        "SELECT id FROM games WHERE st_user_id = $1 AND status = 'lobby'",
        [input.targetId],
      );
      await client.query(
        'UPDATE users SET disabled_at = now(), disabled_by = $2 WHERE id = $1',
        [input.targetId, input.actorId],
      );
      const sessions = await this.deleteSessions(client, input.targetId);
      await this.writeAudit(
        client,
        'admin.user.disabled',
        input.actorId,
        input.targetId,
        input.ip,
        input.reason,
      );
      await client.query('COMMIT');
      return {
        ok: true,
        revokedSessions: sessions,
        waitingRoomIds: waiting.rows.map((item) => item.id),
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** 启用只清禁用标记：旧会话不会恢复，用户需重新登录（§2.20.4）。 */
  async enable(input: {
    actorId: string;
    targetId: string;
    ip: string | null;
  }): Promise<AdminMutationResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (input.actorId === input.targetId) {
        await client.query('ROLLBACK');
        return failed('SELF_ADMIN_ACTION_FORBIDDEN', '不能操作自己');
      }
      const updated = await client.query(
        'UPDATE users SET disabled_at = NULL, disabled_by = NULL WHERE id = $1 RETURNING id',
        [input.targetId],
      );
      if (updated.rowCount === 0) {
        await client.query('ROLLBACK');
        return failed('USER_NOT_FOUND', '用户不存在');
      }
      await this.writeAudit(
        client,
        'admin.user.enabled',
        input.actorId,
        input.targetId,
        input.ip,
        null,
      );
      await client.query('COMMIT');
      return { ok: true, revokedSessions: 0, waitingRoomIds: [] };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** 强制下线：只删会话，不改账号状态、不动座位（§2.20.3）。 */
  async forceLogout(input: {
    actorId: string;
    targetId: string;
    ip: string | null;
  }): Promise<AdminMutationResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (input.actorId === input.targetId) {
        await client.query('ROLLBACK');
        return failed('SELF_ADMIN_ACTION_FORBIDDEN', '不能操作自己');
      }
      const exists = await client.query('SELECT 1 FROM users WHERE id = $1', [input.targetId]);
      if (exists.rowCount === 0) {
        await client.query('ROLLBACK');
        return failed('USER_NOT_FOUND', '用户不存在');
      }
      const sessions = await this.deleteSessions(client, input.targetId);
      await this.writeAudit(
        client,
        'admin.user.force_logout',
        input.actorId,
        input.targetId,
        input.ip,
        null,
      );
      await client.query('COMMIT');
      return { ok: true, revokedSessions: sessions, waitingRoomIds: [] };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async audit(limit: number): Promise<AdminAuditRow[]> {
    const result = await this.pool.query<{
      kind: string;
      reason: string | null;
      ip: string | null;
      created_at_ms: string | number;
      actor_nickname: string | null;
      target_nickname: string | null;
    }>(
      `SELECT e.kind, e.reason, e.ip,
              (extract(epoch FROM e.created_at) * 1000)::bigint AS created_at_ms,
              a.nickname AS actor_nickname,
              t.nickname AS target_nickname
         FROM auth_events e
         LEFT JOIN users a ON a.id = e.actor_user_id
         LEFT JOIN users t ON t.id = e.target_user_id
        WHERE e.kind LIKE 'admin.%'
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => ({
      kind: row.kind,
      actorNickname: row.actor_nickname,
      targetNickname: row.target_nickname,
      reason: row.reason,
      ip: row.ip,
      createdAt: Number(row.created_at_ms),
    }));
  }

  private async deleteSessions(client: PoolClient, userId: string): Promise<number> {
    const result = await client.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    return result.rowCount ?? 0;
  }

  private async writeAudit(
    client: PoolClient,
    kind: string,
    actorId: string,
    targetId: string,
    ip: string | null,
    reason: string | null = null,
  ): Promise<void> {
    await client.query(
      `INSERT INTO auth_events (user_id, ip, kind, actor_user_id, target_user_id, reason)
       VALUES ($1, $2, $3, $4, $1, $5)`,
      [targetId, ip, kind, actorId, reason],
    );
  }
}

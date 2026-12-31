import { randomUUID } from 'node:crypto';
import type { PgPool } from './pool';
import type { StoredUser, UserKind } from './users';

interface SessionRow {
  id: string;
  token_hash: string;
  expires_at: Date;
  last_seen_at: Date;
  created_at: Date;
  user_agent: string | null;
  ip: string | null;
  user_id: string;
  nickname: string;
  username: string | null;
  kind: UserKind;
  role: 'user' | 'admin';
  email: string | null;
  email_verified_at: Date | null;
  disabled_at: Date | null;
}

export interface SessionRecord {
  sessionId: string;
  userId: string;
  expiresAt: number;
  lastSeenAt: number;
  user: StoredUser;
}

interface SessionListSqlRow {
  id: string;
  token_hash: string;
  expires_at: Date;
  last_seen_at: Date;
  created_at: Date;
  user_agent: string | null;
  ip: string | null;
}

/** 设备列表行：`token_hash` 只用于判断"当前会话"，不离开服务端。 */
export interface SessionListRow {
  sessionId: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  userAgent: string | null;
}

function toRecord(row: SessionRow): SessionRecord {
  return {
    sessionId: row.id,
    userId: row.user_id,
    expiresAt: row.expires_at.getTime(),
    lastSeenAt: row.last_seen_at.getTime(),
    user: {
      userId: row.user_id,
      nickname: row.nickname,
      username: row.username,
      kind: row.kind,
      email: row.email,
      emailVerified: row.email_verified_at !== null,
      role: row.role,
      disabledAt: row.disabled_at ? row.disabled_at.getTime() : null,
    },
  };
}

/** 会话表只存 `sha256(token)`（§2.15.4）：库被读也无法冒充。 */
export class SessionRepository {
  constructor(private readonly pool: PgPool) {}

  async create(input: {
    userId: string;
    tokenHash: string;
    expiresAt: number;
    userAgent: string | null;
    ip: string | null;
  }): Promise<string> {
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, user_agent, ip)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, input.userId, input.tokenHash, new Date(input.expiresAt), input.userAgent, input.ip],
    );
    return id;
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const result = await this.pool.query<SessionRow>(
      `SELECT s.id, s.token_hash, s.expires_at, s.last_seen_at, s.created_at, s.user_agent, s.ip,
              s.user_id, u.nickname, u.username, u.kind, u.role, u.email, u.email_verified_at, u.disabled_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1`,
      [tokenHash],
    );
    const row = result.rows[0];
    return row ? toRecord(row) : null;
  }

  async listForUser(userId: string): Promise<SessionListRow[]> {
    const result = await this.pool.query<SessionListSqlRow>(
      `SELECT id, token_hash, expires_at, last_seen_at, created_at, user_agent, ip
         FROM sessions
        WHERE user_id = $1
        ORDER BY last_seen_at DESC`,
      [userId],
    );
    return result.rows.map((row) => ({
      sessionId: row.id,
      tokenHash: row.token_hash,
      createdAt: row.created_at.getTime(),
      lastSeenAt: row.last_seen_at.getTime(),
      expiresAt: row.expires_at.getTime(),
      userAgent: row.user_agent,
    }));
  }

  async touch(sessionId: string): Promise<void> {
    await this.pool.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [sessionId]);
  }

  async deleteByTokenHash(tokenHash: string): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async deleteAllForUser(userId: string): Promise<number> {
    const result = await this.pool.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    return result.rowCount ?? 0;
  }

  /** 单设备登出：必须带 user_id，防止拿别人的 sessionId 踢人。 */
  async deleteForUser(userId: string, sessionId: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM sessions WHERE user_id = $1 AND id = $2', [
      userId,
      sessionId,
    ]);
    return (result.rowCount ?? 0) > 0;
  }

  /** 登出其他设备：保留当前 token 对应的那一行（§2.15.4）。 */
  async deleteOthersForUser(userId: string, keepTokenHash: string): Promise<number> {
    const result = await this.pool.query(
      'DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2',
      [userId, keepTokenHash],
    );
    return result.rowCount ?? 0;
  }

  async purgeExpired(now = Date.now()): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE expires_at < $1', [new Date(now)]);
  }
}

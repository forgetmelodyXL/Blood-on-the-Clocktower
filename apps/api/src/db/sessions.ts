import { randomUUID } from 'node:crypto';
import type { PgPool } from './pool';
import type { StoredUser, UserKind } from './users';

interface SessionRow {
  id: string;
  token_hash: string;
  expires_at: Date;
  last_seen_at: Date;
  user_id: string;
  nickname: string;
  kind: UserKind;
  username: string | null;
}

export interface SessionRecord {
  sessionId: string;
  userId: string;
  expiresAt: number;
  lastSeenAt: number;
  user: StoredUser;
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
      kind: row.kind,
      username: row.username,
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
      `SELECT s.id, s.token_hash, s.expires_at, s.last_seen_at, s.user_id,
              u.nickname, u.kind, u.username
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1`,
      [tokenHash],
    );
    const row = result.rows[0];
    return row ? toRecord(row) : null;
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

  async purgeExpired(now = Date.now()): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE expires_at < $1', [new Date(now)]);
  }
}

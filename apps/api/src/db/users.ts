import { randomUUID } from 'node:crypto';
import type { PgPool } from './pool';

export type UserKind = 'guest' | 'account' | 'bot';

export interface StoredUser {
  userId: string;
  nickname: string;
  kind: UserKind;
  username: string | null;
}

/** 登录校验需要的凭据列；`passwordHash` 为 null 表示该身份没有密码（游客/机器人）。 */
export interface CredentialRow {
  userId: string;
  nickname: string;
  kind: UserKind;
  username: string | null;
  passwordHash: string | null;
  recoveryCodeHash: string | null;
  lockedUntil: number | null;
}

interface UserRow {
  id: string;
  nickname: string;
  kind: UserKind;
  username: string | null;
  password_hash: string | null;
  recovery_code_hash: string | null;
  locked_until: Date | null;
}

function toUser(row: UserRow): StoredUser {
  return { userId: row.id, nickname: row.nickname, kind: row.kind, username: row.username };
}

function toCredential(row: UserRow): CredentialRow {
  return {
    userId: row.id,
    nickname: row.nickname,
    kind: row.kind,
    username: row.username,
    passwordHash: row.password_hash,
    recoveryCodeHash: row.recovery_code_hash,
    lockedUntil: row.locked_until ? row.locked_until.getTime() : null,
  };
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

/**
 * 身份只有一张表（§2.15.1）：游客是"没有凭据的行"，
 * 升级为账号是 UPDATE 同一行，保证 seats/scripts 的历史归属不丢。
 */
export class UserRepository {
  constructor(private readonly pool: PgPool) {}

  async findById(userId: string): Promise<StoredUser | null> {
    const result = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
    const row = result.rows[0];
    return row ? toUser(row) : null;
  }

  /** 登录名大小写不敏感（与 `users_username_key` 索引一致）。 */
  async findCredential(username: string): Promise<CredentialRow | null> {
    const result = await this.pool.query<UserRow>(
      'SELECT * FROM users WHERE lower(username) = lower($1)',
      [username],
    );
    const row = result.rows[0];
    return row ? toCredential(row) : null;
  }

  async createGuest(nickname: string): Promise<StoredUser> {
    const userId = randomUUID();
    await this.pool.query('INSERT INTO users (id, nickname, kind) VALUES ($1, $2, $3)', [
      userId,
      nickname,
      'guest',
    ]);
    return { userId, nickname, kind: 'guest', username: null };
  }

  /** 机器人没有凭据、不可登录，只用于座位归属与统计排除（§2.16.4）。 */
  async createBot(nickname: string): Promise<StoredUser> {
    const userId = randomUUID();
    await this.pool.query('INSERT INTO users (id, nickname, kind) VALUES ($1, $2, $3)', [
      userId,
      nickname,
      'bot',
    ]);
    return { userId, nickname, kind: 'bot', username: null };
  }

  async createAccount(input: {
    username: string;
    nickname: string;
    passwordHash: string;
    recoveryCodeHash: string;
  }): Promise<StoredUser> {
    const userId = randomUUID();
    await this.pool.query(
      `INSERT INTO users (id, nickname, kind, username, password_hash, recovery_code_hash, last_login_at)
       VALUES ($1, $2, 'account', $3, $4, $5, now())`,
      [userId, input.nickname, input.username, input.passwordHash, input.recoveryCodeHash],
    );
    return { userId, nickname: input.nickname, kind: 'account', username: input.username };
  }

  /** 游客升级：同一行补凭据，`id` 不变（座位/剧本/历史对局全部保留）。 */
  async upgradeToAccount(
    userId: string,
    input: { username: string; passwordHash: string; recoveryCodeHash: string },
  ): Promise<StoredUser> {
    const result = await this.pool.query<UserRow>(
      `UPDATE users
          SET kind = 'account', username = $2, password_hash = $3, recovery_code_hash = $4,
              locked_until = NULL, last_login_at = now()
        WHERE id = $1
        RETURNING *`,
      [userId, input.username, input.passwordHash, input.recoveryCodeHash],
    );
    const row = result.rows[0];
    if (!row) throw new Error('升级失败：用户不存在');
    return toUser(row);
  }

  async updateNickname(userId: string, nickname: string): Promise<void> {
    await this.pool.query('UPDATE users SET nickname = $2 WHERE id = $1', [userId, nickname]);
  }

  async setPassword(userId: string, passwordHash: string, recoveryCodeHash: string): Promise<void> {
    await this.pool.query(
      `UPDATE users
          SET password_hash = $2, recovery_code_hash = $3, locked_until = NULL, last_login_at = now()
        WHERE id = $1`,
      [userId, passwordHash, recoveryCodeHash],
    );
  }

  async setLockedUntil(userId: string, lockedUntil: number | null): Promise<void> {
    await this.pool.query('UPDATE users SET locked_until = $2 WHERE id = $1', [
      userId,
      lockedUntil === null ? null : new Date(lockedUntil),
    ]);
  }

  /** 注销：清空凭据并匿名化，保留 user_id 以维持历史对局完整（§2.15.9）。 */
  async anonymize(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE users
          SET username = NULL, password_hash = NULL, recovery_code_hash = NULL,
              kind = 'guest', nickname = '已注销玩家', locked_until = NULL
        WHERE id = $1`,
      [userId],
    );
  }
}

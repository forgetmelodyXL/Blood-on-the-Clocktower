import { randomUUID } from 'node:crypto';
import type { PgPool } from './pool';

export type UserKind = 'guest' | 'account' | 'bot';
export type UserRole = 'user' | 'admin';

export interface StoredUser {
  userId: string;
  nickname: string;
  /** 登录名：账号必有（登记后不可改）；游客/机器人为 null。 */
  username: string | null;
  kind: UserKind;
  /** 规范化后的小写邮箱；游客/机器人/未绑定为 null。 */
  email: string | null;
  /** 本期不验证邮箱（D35），注册/绑定恒为 false；字段保留供未来投递任务使用。 */
  emailVerified: boolean;
  /** 管理权限（§2.20.1）：首个 admin 由 setup 创建，本期没有授予接口。 */
  role: UserRole;
  /** 非空即全站不可用（§2.20.4）；会话层每个请求检查一次。 */
  disabledAt: number | null;
}

/** 登录校验需要的凭据列；`passwordHash` 为 null 表示该身份没有密码（游客/机器人）。 */
export interface CredentialRow extends StoredUser {
  passwordHash: string | null;
  recoveryCodeHash: string | null;
  lockedUntil: number | null;
}

export interface UserProfile {
  user: StoredUser;
  createdAt: number;
  /** 参与过（就座或当说书人）的对局数；昵称/邮箱都不是主键，只有 user_id 是。 */
  gameCount: number;
}

interface UserRow {
  id: string;
  nickname: string;
  kind: UserKind;
  role: UserRole;
  email: string | null;
  email_verified_at: Date | null;
  username: string | null;
  password_hash: string | null;
  recovery_code_hash: string | null;
  locked_until: Date | null;
  disabled_at: Date | null;
  created_at: Date;
  game_count?: number;
}

function toUser(row: UserRow): StoredUser {
  return {
    userId: row.id,
    nickname: row.nickname,
    username: row.username,
    kind: row.kind,
    email: row.email,
    emailVerified: row.email_verified_at !== null,
    role: row.role,
    disabledAt: row.disabled_at ? row.disabled_at.getTime() : null,
  };
}

function toCredential(row: UserRow): CredentialRow {
  return {
    ...toUser(row),
    passwordHash: row.password_hash,
    recoveryCodeHash: row.recovery_code_hash,
    lockedUntil: row.locked_until ? row.locked_until.getTime() : null,
  };
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

/**
 * 身份只有一张表（§2.15.1）：`kind` 区分 account / guest / bot。
 * R1 起不再创建游客账号；历史 guest 行保留，用于座位与历史对局的归属展示。
 */
export class UserRepository {
  constructor(private readonly pool: PgPool) {}

  async findById(userId: string): Promise<StoredUser | null> {
    const result = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
    const row = result.rows[0];
    return row ? toUser(row) : null;
  }

  async findCredentialById(userId: string): Promise<CredentialRow | null> {
    const result = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
    const row = result.rows[0];
    return row ? toCredential(row) : null;
  }

  /** 登录邮箱已由调用方规范化；索引建在 lower(email) 上，这里再 lower 一次只是兜底。 */
  async findCredentialByEmail(email: string): Promise<CredentialRow | null> {
    const result = await this.pool.query<UserRow>(
      'SELECT * FROM users WHERE lower(email) = lower($1)',
      [email],
    );
    const row = result.rows[0];
    return row ? toCredential(row) : null;
  }

  /** 登录名大小写不敏感；`users_account_username_key` 保证账号内唯一。 */
  async findCredentialByUsername(username: string): Promise<CredentialRow | null> {
    const result = await this.pool.query<UserRow>(
      'SELECT * FROM users WHERE lower(username) = lower($1)',
      [username],
    );
    const row = result.rows[0];
    return row ? toCredential(row) : null;
  }

  async emailExists(email: string): Promise<boolean> {
    const result = await this.pool.query(
      'SELECT 1 FROM users WHERE lower(email) = lower($1) LIMIT 1',
      [email],
    );
    return result.rowCount !== null && result.rowCount > 0;
  }

  /**
   * 昵称唯一只约束账号；`excludeUserId` 用于改名时排除自己。
   * 账号不再要求先绑定邮箱，唯一索引覆盖全部 account。
   */
  async nicknameTaken(nickname: string, excludeUserId: string | null = null): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM users
        WHERE lower(nickname) = lower($1)
          AND kind = 'account'
          AND ($2::text IS NULL OR id <> $2)
        LIMIT 1`,
      [nickname, excludeUserId],
    );
    return result.rowCount !== null && result.rowCount > 0;
  }

  /** 登录名唯一同样只约束账号（游客/机器人没有登录名）。 */
  async usernameTaken(username: string, excludeUserId: string | null = null): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM users
        WHERE lower(username) = lower($1)
          AND kind = 'account'
          AND ($2::text IS NULL OR id <> $2)
        LIMIT 1`,
      [username, excludeUserId],
    );
    return result.rowCount !== null && result.rowCount > 0;
  }

  async profile(userId: string): Promise<UserProfile | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT u.*,
              (SELECT count(*)::int
                 FROM games g
                WHERE g.st_user_id = u.id
                   OR EXISTS (SELECT 1 FROM seats s WHERE s.game_id = g.id AND s.user_id = u.id)
              ) AS game_count
         FROM users u
        WHERE u.id = $1`,
      [userId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      user: toUser(row),
      createdAt: row.created_at.getTime(),
      gameCount: row.game_count ?? 0,
    };
  }

  /** 机器人没有凭据、不可登录，只用于座位归属与统计排除（§2.16.4）。 */
  async createBot(nickname: string): Promise<StoredUser> {
    const userId = randomUUID();
    await this.pool.query('INSERT INTO users (id, nickname, kind) VALUES ($1, $2, $3)', [
      userId,
      nickname,
      'bot',
    ]);
    return {
      userId,
      nickname,
      username: null,
      kind: 'bot',
      email: null,
      emailVerified: false,
      role: 'user',
      disabledAt: null,
    };
  }

  /** 注册账号：用户名必填，邮箱留空（个人主页再绑定）。 */
  async createAccount(input: {
    nickname: string;
    username: string;
    email?: string | null;
    passwordHash: string | null;
    recoveryCodeHash: string | null;
    /** 只有 setup 创建首个管理员时用 `admin`；注册一律 `user`。 */
    role?: UserRole;
  }): Promise<StoredUser> {
    const userId = randomUUID();
    const role = input.role ?? 'user';
    const email = input.email ?? null;
    await this.pool.query(
      `INSERT INTO users (id, nickname, username, kind, email, password_hash, recovery_code_hash, role, last_login_at)
       VALUES ($1, $2, $3, 'account', $4, $5, $6, $7, now())`,
      [
        userId,
        input.nickname,
        input.username,
        email,
        input.passwordHash,
        input.recoveryCodeHash,
        role,
      ],
    );
    return {
      userId,
      nickname: input.nickname,
      username: input.username,
      kind: 'account',
      email,
      emailVerified: false,
      role,
      disabledAt: null,
    };
  }

  async updateNickname(userId: string, nickname: string): Promise<void> {
    await this.pool.query('UPDATE users SET nickname = $2 WHERE id = $1', [userId, nickname]);
  }

  /** 个人主页绑定邮箱：只在 email 为 NULL 时生效，绑定后不可自行换绑（§2.15.10）。 */
  async bindEmail(userId: string, email: string): Promise<StoredUser | null> {
    const result = await this.pool.query<UserRow>(
      `UPDATE users SET email = $2 WHERE id = $1 AND email IS NULL RETURNING *`,
      [userId, email],
    );
    const row = result.rows[0];
    return row ? toUser(row) : null;
  }

  /** 主页改密：保留恢复码（恢复码只在注册/找回时轮换）。 */
  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.pool.query(
      'UPDATE users SET password_hash = $2, locked_until = NULL WHERE id = $1',
      [userId, passwordHash],
    );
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

  /** setup 的幂等判断（§2.19.3）：库里已有可用 admin 时不重复创建。 */
  async firstActiveAdminId(): Promise<string | null> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT id FROM users
        WHERE role = 'admin' AND disabled_at IS NULL
        ORDER BY created_at
        LIMIT 1`,
    );
    return result.rows[0]?.id ?? null;
  }

  /** 注销：清空凭据并匿名化，保留 user_id 以维持历史对局完整（§2.15.9）。 */
  async anonymize(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE users
          SET username = NULL, email = NULL, email_verified_at = NULL,
              password_hash = NULL, recovery_code_hash = NULL,
              kind = 'guest', nickname = '已注销玩家', locked_until = NULL
        WHERE id = $1`,
      [userId],
    );
  }
}

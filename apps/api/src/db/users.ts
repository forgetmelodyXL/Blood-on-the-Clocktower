import { randomUUID } from 'node:crypto';
import type { PgPool } from './pool';

export type UserKind = 'guest' | 'account' | 'bot';
export type UserRole = 'user' | 'admin';

export interface StoredUser {
  userId: string;
  nickname: string;
  kind: UserKind;
  /** 规范化后的小写邮箱；游客/机器人/旧账号为 null。 */
  email: string | null;
  /** 本期不验证邮箱（D35），注册恒为 false；字段保留供未来投递任务使用。 */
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

  /** 仅两段式迁移第一段使用：旧 username 账号用旧用户名登录，登录后强制补邮箱。 */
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
   * `includeUnbound` 用于补邮箱前的旧账号：索引覆盖不到它们，改名/绑定时要应用层补查。
   */
  async nicknameTaken(
    nickname: string,
    excludeUserId: string | null = null,
    includeUnbound = false,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM users
        WHERE lower(nickname) = lower($1)
          AND kind = 'account'
          AND (email IS NOT NULL OR $3::boolean)
          AND ($2::text IS NULL OR id <> $2)
        LIMIT 1`,
      [nickname, excludeUserId, includeUnbound],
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

  async createGuest(nickname: string): Promise<StoredUser> {
    const userId = randomUUID();
    await this.pool.query('INSERT INTO users (id, nickname, kind) VALUES ($1, $2, $3)', [
      userId,
      nickname,
      'guest',
    ]);
    return {
      userId,
      nickname,
      kind: 'guest',
      email: null,
      emailVerified: false,
      role: 'user',
      disabledAt: null,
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
      kind: 'bot',
      email: null,
      emailVerified: false,
      role: 'user',
      disabledAt: null,
    };
  }

  async createAccount(input: {
    nickname: string;
    email: string;
    passwordHash: string | null;
    recoveryCodeHash: string | null;
    /** 只有 setup 创建首个管理员时用 `admin`；注册一律 `user`。 */
    role?: UserRole;
  }): Promise<StoredUser> {
    const userId = randomUUID();
    const role = input.role ?? 'user';
    await this.pool.query(
      `INSERT INTO users (id, nickname, kind, email, password_hash, recovery_code_hash, role, last_login_at)
       VALUES ($1, $2, 'account', $3, $4, $5, $6, now())`,
      [userId, input.nickname, input.email, input.passwordHash, input.recoveryCodeHash, role],
    );
    return {
      userId,
      nickname: input.nickname,
      kind: 'account',
      email: input.email,
      emailVerified: false,
      role,
      disabledAt: null,
    };
  }

  /** 游客升级：同一行补昵称/邮箱/凭据，`id` 不变（座位/剧本/历史对局全部保留）。 */
  async upgradeToAccount(
    userId: string,
    input: {
      nickname: string;
      email: string;
      passwordHash: string;
      recoveryCodeHash: string;
    },
  ): Promise<StoredUser> {
    const result = await this.pool.query<UserRow>(
      `UPDATE users
          SET kind = 'account', nickname = $2, email = $3, username = NULL,
              password_hash = $4, recovery_code_hash = $5,
              locked_until = NULL, last_login_at = now()
        WHERE id = $1
        RETURNING *`,
      [userId, input.nickname, input.email, input.passwordHash, input.recoveryCodeHash],
    );
    const row = result.rows[0];
    if (!row) throw new Error('升级失败：用户不存在');
    return toUser(row);
  }

  async updateNickname(userId: string, nickname: string): Promise<void> {
    await this.pool.query('UPDATE users SET nickname = $2 WHERE id = $1', [userId, nickname]);
  }

  /** 旧 username 账号补邮箱：只在 email 为 NULL 时生效，绑定后不可改（§2.15.10）。 */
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

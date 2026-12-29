import { createHash, randomBytes } from 'node:crypto';
import type { SessionRecord, SessionRepository } from '../db/sessions';

/** 会话（§2.15.4）：不透明 token + 库内 sha256；30 天绝对有效期，24 小时才写一次滑动续期。 */
export const SESSION_COOKIE = 'botc_sid';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_MS = 24 * 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface SessionMeta {
  userAgent?: string | null;
  ip?: string | null;
}

export interface IssuedSession {
  token: string;
  expiresAt: number;
}

export class SessionService {
  constructor(private readonly repo: SessionRepository) {}

  /** 与登录方式无关（D29）：换 OAuth 时这个签名一行都不用改。 */
  async issueSession(userId: string, meta: SessionMeta = {}): Promise<IssuedSession> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    await this.repo.create({
      userId,
      tokenHash: hashToken(token),
      expiresAt,
      userAgent: meta.userAgent ?? null,
      ip: meta.ip ?? null,
    });
    return { token, expiresAt };
  }

  async resolve(token: string): Promise<SessionRecord | null> {
    const record = await this.repo.findByTokenHash(hashToken(token));
    if (!record) return null;
    const now = Date.now();
    if (record.expiresAt <= now) {
      await this.repo.deleteByTokenHash(hashToken(token));
      return null;
    }
    if (now - record.lastSeenAt > SESSION_TOUCH_MS) {
      await this.repo.touch(record.sessionId);
    }
    return record;
  }

  async revoke(token: string): Promise<void> {
    await this.repo.deleteByTokenHash(hashToken(token));
  }

  /** 拿不到 token 原文时按用户批量撤销（改密、恢复码、logout-all）。 */
  async revokeAllForUser(userId: string): Promise<number> {
    return this.repo.deleteAllForUser(userId);
  }
}

export interface CookieOptions {
  httpOnly: true;
  sameSite: 'lax';
  path: '/';
  secure: boolean;
  maxAge: number;
}

export function sessionCookieOptions(secure: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

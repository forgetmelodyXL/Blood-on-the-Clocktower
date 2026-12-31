import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

// 取消访客后，测试里的每个玩家都要真实注册；注册限流默认 5/小时，测试进程内放宽。
process.env.AUTH_REGISTER_RATE_LIMIT ??= '1000';

export interface TestAccount {
  cookie: string;
  userId: string;
  nickname: string;
  username: string;
  email: string | null;
  password: string;
  recoveryCode: string;
}

export function cookieOf(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie'];
  const value = Array.isArray(raw) ? String(raw[0]) : String(raw);
  return value.split(';')[0] ?? '';
}

export const TEST_PASSWORD = 'correct-horse-9';

let sequence = 0;

/** 测试用户名：字母开头、随机后缀，避免并行文件/共享测试库撞唯一索引。 */
function uniqueUsername(): string {
  return `u${randomBytes(6).toString('hex')}`;
}

/**
 * 注册一个账号并返回其 cookie。
 * 默认给昵称加序号后缀，避免并行测试文件撞昵称唯一约束；
 * 需要精确昵称（断言用）时传 `exactNickname: true`。
 */
export async function registerAccount(
  app: FastifyInstance,
  nickname: string,
  options: {
    username?: string;
    password?: string;
    /** 传了就顺手绑定邮箱（个人主页绑定需要当前密码）。 */
    email?: string;
    exactNickname?: boolean;
  } = {},
): Promise<TestAccount> {
  sequence += 1;
  const password = options.password ?? TEST_PASSWORD;
  const username = options.username ?? uniqueUsername();
  const finalNickname = options.exactNickname ? nickname : `${nickname.slice(0, 16)}_${sequence}`;
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { nickname: finalNickname, username, password },
  });
  if (response.statusCode !== 200) throw new Error(`注册失败: ${response.body}`);
  const body = response.json<{
    user: { userId: string };
    recoveryCode: string;
  }>();
  const account: TestAccount = {
    cookie: cookieOf(response.headers),
    userId: body.user.userId,
    nickname: finalNickname,
    username,
    email: null,
    password,
    recoveryCode: body.recoveryCode,
  };
  if (options.email) {
    const bound = await app.inject({
      method: 'POST',
      url: '/api/auth/bind-email',
      headers: { cookie: account.cookie },
      payload: { email: options.email, currentPassword: password },
    });
    if (bound.statusCode !== 200) throw new Error(`绑定邮箱失败: ${bound.body}`);
    account.email = options.email.toLowerCase();
  }
  return account;
}

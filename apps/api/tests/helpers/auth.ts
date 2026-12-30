import type { FastifyInstance } from 'fastify';

export interface TestAccount {
  cookie: string;
  userId: string;
  nickname: string;
  email: string;
  password: string;
  recoveryCode: string;
}

export function cookieOf(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie'];
  const value = Array.isArray(raw) ? String(raw[0]) : String(raw);
  return value.split(';')[0] ?? '';
}

export const TEST_PASSWORD = 'correct-horse-9';

/** 注册一个账号并返回其 cookie（M1.5 起建房必须账号）。 */
export async function registerAccount(
  app: FastifyInstance,
  nickname: string,
  options: { email?: string; password?: string } = {},
): Promise<TestAccount> {
  const password = options.password ?? TEST_PASSWORD;
  const email = options.email ?? `${nickname.toLowerCase()}@example.com`;
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { nickname, email, password },
  });
  if (response.statusCode !== 200) throw new Error(`注册失败: ${response.body}`);
  const body = response.json<{
    user: { userId: string };
    recoveryCode: string;
  }>();
  return {
    cookie: cookieOf(response.headers),
    userId: body.user.userId,
    nickname,
    email,
    password,
    recoveryCode: body.recoveryCode,
  };
}

import { expect, type BrowserContext, type Page } from '@playwright/test';

export const E2E_PASSWORD = 'e2e-password-1';

export interface AccountInput {
  nickname: string;
  username?: string;
  password?: string;
}

export interface TestAccount {
  nickname: string;
  username: string;
  password: string;
}

let sequence = 0;

/** 用户名规则 [A-Za-z][A-Za-z0-9_]{2,19}；测试内保持唯一。 */
export function uniqueUsername(prefix = 'e2e'): string {
  sequence += 1;
  const tag = `${Date.now().toString(36)}${sequence}`.replace(/[^a-z0-9]/g, '').slice(-9);
  return `${prefix}_${tag}`.slice(0, 20);
}

/** 昵称 1–20 个字符且账号内唯一；测试里统一加随机后缀。 */
export function uniqueNickname(prefix: string): string {
  sequence += 1;
  const tag = Date.now().toString(36).slice(-5);
  return `${prefix}${tag}${sequence}`.slice(0, 20);
}

/**
 * 从独立 /register 页完成注册（昵称/用户名/密码/确认），勾选恢复码后进入大厅。
 * 恢复码必须勾选"已保存"才能继续，这是设计 §15.6 的硬约束。
 */
export async function registerViaUi(page: Page, input: AccountInput): Promise<TestAccount> {
  const password = input.password ?? E2E_PASSWORD;
  const username = input.username ?? uniqueUsername();
  await page.goto('/register');
  await page.getByTestId('register-nickname').fill(input.nickname);
  await page.getByTestId('register-username').fill(username);
  await page.getByTestId('register-password').fill(password);
  await page.getByTestId('register-confirm').fill(password);
  await page.getByTestId('register-submit').click();
  await expect(page.getByTestId('recovery-code')).toBeVisible();
  await page.getByTestId('recovery-saved').check();
  await page.getByTestId('recovery-continue').click();
  await expect(page.getByTestId('hall-create')).toBeVisible();
  return { nickname: input.nickname, username, password };
}

/** 用浏览器上下文的 cookie 罐直接注册，供只需要登录态的用例省掉表单步骤。 */
export async function registerViaApi(
  context: BrowserContext,
  input: AccountInput,
): Promise<TestAccount> {
  const password = input.password ?? E2E_PASSWORD;
  const username = input.username ?? uniqueUsername();
  const response = await context.request.post('/api/auth/register', {
    data: { nickname: input.nickname, username, password },
  });
  expect(response.status()).toBe(200);
  return { nickname: input.nickname, username, password };
}

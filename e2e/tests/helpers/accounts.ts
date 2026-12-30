import { expect, type Page } from '@playwright/test';

export const E2E_PASSWORD = 'e2e-password-1';

export interface AccountInput {
  nickname: string;
  email: string;
  password?: string;
}

/**
 * 从独立 /register 页完成注册并回到大厅。
 * 恢复码必须勾选"已保存"才能进入，这是设计 §15.6 的硬约束。
 */
export async function registerViaUi(page: Page, input: AccountInput): Promise<void> {
  const password = input.password ?? E2E_PASSWORD;
  await page.goto('/register');
  await page.getByTestId('register-nickname').fill(input.nickname);
  await page.getByTestId('register-email').fill(input.email);
  await page.getByTestId('register-password').fill(password);
  await page.getByTestId('register-confirm').fill(password);
  await page.getByTestId('register-submit').click();
  await expect(page.getByTestId('recovery-code')).toBeVisible();
  await page.getByTestId('recovery-saved').check();
  await page.getByTestId('recovery-continue').click();
  // 注册完成后落到首页大厅；建房入口在 /create。
  await expect(page.getByTestId('hall-create')).toBeVisible();
}

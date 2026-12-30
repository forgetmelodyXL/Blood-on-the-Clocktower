import { expect, test, type BrowserContext } from '@playwright/test';
import { E2E_PASSWORD } from './helpers/accounts';

function account(prefix: string) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  return {
    nickname: `${prefix}_${tag}`.slice(0, 16),
    email: `${prefix}_${tag}@example.com`,
    password: E2E_PASSWORD,
  };
}

async function registerViaApi(context: BrowserContext, input: ReturnType<typeof account>) {
  const response = await context.request.post('/api/auth/register', { data: input });
  expect(response.status()).toBe(200);
  return (await response.json()) as { user: { nickname: string; email: string } };
}

test('注册校验、邮箱只读与 ?next= 安全回跳（设计 §15.6）', async ({ browser }) => {
  const input = account('auth');
  const context = await browser.newContext();
  await registerViaApi(context, input);

  const duplicateNickname = await context.request.post('/api/auth/register', {
    data: { ...account('other'), nickname: input.nickname },
  });
  expect(duplicateNickname.status()).toBe(409);
  expect((await duplicateNickname.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'NICKNAME_TAKEN' },
  });

  const duplicateEmail = await context.request.post('/api/auth/register', {
    data: { ...account('other'), email: input.email.toUpperCase() },
  });
  expect(duplicateEmail.status()).toBe(409);
  expect((await duplicateEmail.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'EMAIL_TAKEN' },
  });

  // 玩家主页：邮箱只读；PATCH 带 email 在服务端被拒。
  const page = await context.newPage();
  await page.goto('/me');
  await expect(page.getByTestId('account-nickname')).toHaveText(input.nickname);
  await expect(page.getByTestId('email-readonly')).not.toBeEditable();
  await expect(page.getByTestId('email-readonly')).toHaveValue(/^a\*\*\*@example\.com$/);
  const patch = await context.request.patch('/api/me/profile', {
    data: { nickname: input.nickname, email: 'hijack@example.com' },
  });
  expect(patch.status()).toBe(400);
  expect((await patch.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'UNKNOWN_FIELD' },
  });

  // 开放重定向：`//evil.example` 必须回落到站内首页，而不是跳出去。
  const unsafe = await browser.newContext();
  const unsafePage = await unsafe.newPage();
  await unsafePage.goto('/login?next=//evil.example');
  await unsafePage.getByTestId('login-email').fill(input.email.toUpperCase());
  await unsafePage.getByTestId('login-password').fill(input.password);
  await unsafePage.getByTestId('login-submit').click();
  await expect(unsafePage.getByTestId('account-panel')).toBeVisible();
  expect(new URL(unsafePage.url()).pathname).toBe('/');
  expect(unsafePage.url()).not.toContain('evil.example');

  // 合法站内路径照常回跳。
  const safe = await browser.newContext();
  const safePage = await safe.newPage();
  await safePage.goto('/login?next=/me');
  await safePage.getByTestId('login-email').fill(input.email);
  await safePage.getByTestId('login-password').fill(input.password);
  await safePage.getByTestId('login-submit').click();
  await expect(safePage.getByTestId('account-page')).toBeVisible();
  expect(new URL(safePage.url()).pathname).toBe('/me');

  await context.close();
  await unsafe.close();
  await safe.close();
});

test('设备列表与退出其他设备（设计 §15.7）', async ({ browser }) => {
  const input = account('dev');
  const first = await browser.newContext();
  await registerViaApi(first, input);

  const second = await browser.newContext();
  const login = await second.request.post('/api/auth/login', {
    data: { email: input.email, password: input.password },
  });
  expect(login.status()).toBe(200);

  const page = await first.newPage();
  await page.goto('/me');
  await expect(page.getByTestId('session-row')).toHaveCount(2);

  await page.getByTestId('logout-others').click();
  await expect(page.getByTestId('logout-others-confirm')).toBeVisible();
  await page.getByRole('button', { name: '确认退出' }).click();
  await expect(page.getByTestId('only-current-device')).toBeVisible();
  await expect(page.getByTestId('session-row')).toHaveCount(1);

  const kicked = await second.request.get('/api/auth/me');
  expect(kicked.status()).toBe(401);
  const still = await first.request.get('/api/auth/me');
  expect(still.status()).toBe(200);

  await first.close();
  await second.close();
});

test('登录页统一失败文案与恢复码入口（设计 §15.6）', async ({ browser }) => {
  const input = account('login');
  const context = await browser.newContext();
  await registerViaApi(context, input);
  await context.close();

  const pageContext = await browser.newContext();
  const page = await pageContext.newPage();
  await page.goto('/login');
  await page.getByTestId('login-email').fill(input.email);
  await page.getByTestId('login-password').fill('wrong-password-1');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toContainText('邮箱或密码不正确');
  await expect(page.getByTestId('login-password')).toHaveValue('wrong-password-1');

  await page.getByTestId('auth-recover-link').click();
  await expect(page.getByTestId('recover-email')).toBeVisible();
  await expect(page.getByTestId('recover-code')).toBeVisible();
  await pageContext.close();
});

test('账号三页在 430px 窄屏无横向滚动、隐藏品牌块（响应式 v1.1）', async ({ browser }) => {
  const viewport = { width: 430, height: 900 };
  const guest = await browser.newContext({ viewport });
  const loginPage = await guest.newPage();
  const overflow = (page: typeof loginPage) =>
    page.evaluate(
      () => document.scrollingElement!.scrollWidth - document.scrollingElement!.clientWidth,
    );

  await loginPage.goto('/login');
  await expect(loginPage.getByTestId('login-email')).toBeVisible();
  await expect(loginPage.locator('.auth-brand')).toBeHidden();
  expect(await overflow(loginPage)).toBe(0);
  await guest.close();

  const input = account('narrow');
  const context = await browser.newContext({ viewport });
  await registerViaApi(context, input);
  const page = await context.newPage();
  await page.goto('/me');
  await expect(page.getByTestId('profile-card')).toBeVisible();
  await expect(page.getByTestId('sessions-card')).toBeVisible();
  expect(await overflow(page)).toBe(0);
  await context.close();
});

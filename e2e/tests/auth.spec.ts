import { expect, test, type BrowserContext } from '@playwright/test';
import { E2E_PASSWORD, uniqueNickname, uniqueUsername } from './helpers/accounts';

function account(prefix: string) {
  return {
    nickname: uniqueNickname(prefix),
    username: uniqueUsername(prefix),
    password: E2E_PASSWORD,
  };
}

async function registerViaApi(context: BrowserContext, input: ReturnType<typeof account>) {
  const response = await context.request.post('/api/auth/register', { data: input });
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    user: { nickname: string; username: string; email: string | null };
  };
}

test('注册校验、邮箱绑定与 ?next= 安全回跳（设计 §15.6）', async ({ browser }) => {
  const input = account('auth');
  const context = await browser.newContext();
  const registered = await registerViaApi(context, input);
  // 注册不再收邮箱：未绑定为 null。
  expect(registered.user).toMatchObject({
    nickname: input.nickname,
    username: input.username.toLowerCase(),
    email: null,
  });

  const duplicateNickname = await context.request.post('/api/auth/register', {
    data: { ...account('other'), nickname: input.nickname },
  });
  expect(duplicateNickname.status()).toBe(409);
  expect((await duplicateNickname.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'NICKNAME_TAKEN' },
  });

  const duplicateUsername = await context.request.post('/api/auth/register', {
    data: { ...account('other'), username: input.username.toUpperCase() },
  });
  expect(duplicateUsername.status()).toBe(409);
  expect((await duplicateUsername.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'USERNAME_TAKEN' },
  });

  const reserved = await context.request.post('/api/auth/register', {
    data: { ...account('other'), username: 'Admin' },
  });
  expect(reserved.status()).toBe(400);
  expect((await reserved.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'INVALID_USERNAME' },
  });

  // 玩家主页：用户名只读、邮箱未绑定、PATCH 带 email/username 都被拒。
  const page = await context.newPage();
  await page.goto('/me');
  await expect(page.getByTestId('nickname-input')).toHaveValue(input.nickname);
  await expect(page.getByTestId('username-readonly')).toHaveValue(input.username.toLowerCase());
  await expect(page.getByTestId('username-readonly')).not.toBeEditable();
  await expect(page.getByTestId('email-readonly')).toHaveValue('未绑定');
  await expect(page.getByTestId('bind-email-card')).toBeVisible();

  const patch = await context.request.patch('/api/me/profile', {
    data: { nickname: input.nickname, email: 'hijack@example.com' },
  });
  expect(patch.status()).toBe(400);
  expect((await patch.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'UNKNOWN_FIELD' },
  });
  const patchUsername = await context.request.patch('/api/me/profile', {
    data: { username: 'renamed' },
  });
  expect(patchUsername.status()).toBe(400);

  // 绑定邮箱：错密码 401；成功后掩码；再次绑定 409。
  const bindEmail = `bind_${Date.now().toString(36)}@example.com`;
  await page.getByTestId('bind-email-input').fill(bindEmail);
  await page.getByTestId('bind-email-password').fill('wrong-password-1');
  await page.getByTestId('bind-email-save').click();
  await expect(page.getByTestId('bind-email-card')).toContainText('当前密码不正确');

  await page.getByTestId('bind-email-password').fill(input.password);
  await page.getByTestId('bind-email-save').click();
  await expect(page.getByTestId('email-readonly')).toHaveValue(/^b\*\*\*@example\.com$/);
  await expect(page.getByTestId('bind-email-card')).toHaveCount(0);

  const rebind = await context.request.post('/api/auth/bind-email', {
    data: { email: 'another@example.com', currentPassword: input.password },
  });
  expect(rebind.status()).toBe(409);
  expect((await rebind.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'EMAIL_ALREADY_BOUND' },
  });

  // 被占用邮箱：另一个账号绑定同一邮箱 409（大小写不敏感）。
  const second = await browser.newContext();
  const secondInput = account('dup');
  await second.request.post('/api/auth/register', { data: secondInput });
  const taken = await second.request.post('/api/auth/bind-email', {
    data: { email: bindEmail.toUpperCase(), currentPassword: secondInput.password },
  });
  expect(taken.status()).toBe(409);
  expect((await taken.json()) as { error: { code: string } }).toMatchObject({
    error: { code: 'EMAIL_TAKEN' },
  });

  // 绑定后邮箱登录生效；用户名登录大小写不敏感。
  const byEmail = await browser.newContext();
  const emailLogin = await byEmail.request.post('/api/auth/login', {
    data: { identifier: bindEmail.toUpperCase(), password: input.password },
  });
  expect(emailLogin.status()).toBe(200);
  await byEmail.close();

  // 开放重定向：`//evil.example` 必须回落到站内首页，而不是跳出去。
  const unsafe = await browser.newContext();
  const unsafePage = await unsafe.newPage();
  await unsafePage.goto('/login?next=//evil.example');
  await unsafePage.getByTestId('login-identifier').fill(input.username.toUpperCase());
  await unsafePage.getByTestId('login-password').fill(input.password);
  await unsafePage.getByTestId('login-submit').click();
  await expect(unsafePage.getByTestId('hall-create')).toBeVisible();
  expect(new URL(unsafePage.url()).pathname).toBe('/');
  expect(unsafePage.url()).not.toContain('evil.example');

  // 合法站内路径照常回跳。
  const safe = await browser.newContext();
  const safePage = await safe.newPage();
  await safePage.goto('/login?next=/me');
  await safePage.getByTestId('login-identifier').fill(input.username);
  await safePage.getByTestId('login-password').fill(input.password);
  await safePage.getByTestId('login-submit').click();
  await expect(safePage.getByTestId('account-page')).toBeVisible();
  expect(new URL(safePage.url()).pathname).toBe('/me');

  await context.close();
  await second.close();
  await unsafe.close();
  await safe.close();
});

test('设备列表与退出其他设备（设计 §15.7）', async ({ browser }) => {
  const input = account('dev');
  const first = await browser.newContext();
  await registerViaApi(first, input);

  const second = await browser.newContext();
  const login = await second.request.post('/api/auth/login', {
    data: { identifier: input.username, password: input.password },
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
  await page.getByTestId('login-identifier').fill(input.username);
  await page.getByTestId('login-password').fill('wrong-password-1');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toContainText('用户名或密码不正确');
  await expect(page.getByTestId('login-password')).toHaveValue('wrong-password-1');

  // 不存在的用户名与密码错误同一个文案（防枚举）。
  await page.getByTestId('login-identifier').fill('no_such_user_9');
  await page.getByTestId('login-password').fill('wrong-password-1');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toContainText('用户名或密码不正确');

  await page.getByTestId('auth-recover-link').click();
  await expect(page.getByTestId('recover-identifier')).toBeVisible();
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
  await expect(loginPage.getByTestId('login-identifier')).toBeVisible();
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

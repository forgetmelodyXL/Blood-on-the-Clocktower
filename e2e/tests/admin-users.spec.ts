import { expect, test } from '@playwright/test';
import pg from 'pg';

const DB_URL = process.env.DATABASE_URL ?? 'postgres://postgres:dev@127.0.0.1:55432/botc';
const PASSWORD = 'correct-horse-9';

async function promoteAdmin(userId: string): Promise<void> {
  const client = new pg.Client({ connectionString: DB_URL });
  await client.connect();
  await client.query("UPDATE users SET role = 'admin' WHERE id = $1", [userId]);
  await client.end();
}

test('非管理员访问用户管理得到 403，入口只对管理员显示（设计 §20.1）', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 900 });
  await page.goto('/hall');
  await expect(page.getByTestId('hall-admin-entry')).toHaveCount(0);

  await page.goto('/admin/users');
  await expect(page.getByTestId('admin-forbidden')).toBeVisible();
  await expect(page.getByTestId('admin-users')).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});

test('管理员：列表/搜索/禁用（原因校验）/启用/强制下线/不能操作自己（设计 §20）', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36).slice(-5);
  const adminUsername = `admin_${stamp}`;
  const adminNickname = `管理${stamp}`;

  const registered = await page.request.post('/api/auth/register', {
    data: { nickname: adminNickname, username: adminUsername, password: PASSWORD },
  });
  expect(registered.ok()).toBeTruthy();
  const me = (await (await page.request.get('/api/auth/me')).json()) as {
    user: { userId: string };
  };
  await promoteAdmin(me.user.userId);
  // 角色提权后重建会话，拿到带 admin 的缓存。
  await page.request.post('/api/auth/logout');
  const login = await page.request.post('/api/auth/login', {
    data: { identifier: adminUsername, password: PASSWORD },
  });
  expect(login.ok()).toBeTruthy();

  const targetNickname = `玩家${stamp}`;
  const targetUsername = `target_${stamp}`;
  const target = await request.post('/api/auth/register', {
    data: { nickname: targetNickname, username: targetUsername, password: PASSWORD },
  });
  expect(target.ok()).toBeTruthy();

  await page.goto('/hall');
  await expect(page.getByTestId('hall-admin-entry')).toBeVisible();
  await page.getByTestId('hall-admin-entry').click();
  await expect(page.getByTestId('admin-users')).toBeVisible();

  // 自己的行不提供任何操作按钮。
  const selfRow = page.getByTestId(`admin-user-${me.user.userId}`);
  await expect(selfRow).toContainText('不能操作自己');
  await expect(selfRow.getByRole('button')).toHaveCount(0);

  // 搜索按昵称过滤。
  await page.getByTestId('admin-search').fill(targetNickname);
  await expect(page.getByTestId('admin-users')).toContainText(targetNickname);
  await expect(selfRow).toHaveCount(0);
  await page.getByTestId('admin-search').fill('');
  await expect(selfRow).toBeVisible();

  const targetId = await (async () => {
    const list = (await (
      await page.request.get('/api/admin/users?q=' + encodeURIComponent(targetNickname))
    ).json()) as {
      users: Array<{ id: string; nickname: string }>;
    };
    return list.users.find((item) => item.nickname === targetNickname)?.id ?? '';
  })();
  expect(targetId).toBeTruthy();
  const targetRow = page.getByTestId(`admin-user-${targetId}`);
  await expect(targetRow).toContainText('正常');

  // 禁用：二次确认 + 原因 2–100 字必填；成功后列表显示原因。
  await page.getByTestId(`admin-disable-${targetId}`).click();
  const confirm = page.getByTestId('admin-confirm');
  await expect(confirm).toBeVisible();
  const confirmButton = page.getByTestId('admin-confirm-submit');
  await expect(confirmButton).toBeDisabled();
  await page.getByTestId('admin-reason').fill('x');
  await expect(confirmButton).toBeDisabled();
  await page.getByTestId('admin-reason').fill('恶意刷屏，多次提醒无效');
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();

  await expect(page.getByTestId('admin-confirm')).toHaveCount(0);
  await expect(targetRow).toContainText('已禁用');
  await expect(targetRow).toContainText('恶意刷屏，多次提醒无效');
  await expect(page.getByTestId('admin-users')).toBeVisible();

  // 被禁用者的会话与登录立即失效，且错误码与密码错误一致。
  const meAfter = await request.get('/api/auth/me');
  expect(meAfter.status()).toBe(401);
  const loginAfter = await request.post('/api/auth/login', {
    data: { identifier: targetUsername, password: PASSWORD },
  });
  expect(loginAfter.status()).toBe(401);
  expect((await loginAfter.json()).error.code).toBe('INVALID_CREDENTIALS');

  // 启用：旧会话不恢复，但可以重新登录。
  await page.getByTestId(`admin-enable-${targetId}`).click();
  await page.getByTestId('admin-confirm-submit').click();
  await expect(targetRow).toContainText('正常');
  const relogin = await request.post('/api/auth/login', {
    data: { identifier: targetUsername, password: PASSWORD },
  });
  expect(relogin.ok()).toBeTruthy();

  // 强制下线：会话立即失效，账号仍可用。
  await page.getByTestId('admin-refresh').click();
  await expect(page.getByTestId(`admin-logout-${targetId}`)).toBeVisible();
  await page.getByTestId(`admin-logout-${targetId}`).click();
  await page.getByTestId('admin-confirm-submit').click();
  await expect(page.getByTestId('admin-confirm')).toHaveCount(0);
  expect((await request.get('/api/auth/me')).status()).toBe(401);

  // 430 窄屏：列表变卡片且无横向溢出。
  await page.setViewportSize({ width: 430, height: 900 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
  await expect(page.getByTestId('hall-admin-entry')).toHaveCount(0);
});

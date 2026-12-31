import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  registerViaApi,
  registerViaUi,
  uniqueNickname,
  type AccountInput,
} from './helpers/accounts';

test.setTimeout(180_000);

async function openStoryteller(browser: Browser, nickname: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('hall-create')).toBeVisible();
  const stamp = Date.now().toString(36);
  await registerViaUi(page, {
    nickname: `${nickname}${stamp}`.slice(0, 20),
    username: `st_${stamp}`.slice(0, 20),
  });
  await page.getByTestId('hall-create').click();
  await expect(page.getByTestId('create-room')).toBeEnabled();
  return { page, context };
}

async function createTestRoom(st: Page): Promise<string> {
  await st.getByTestId('test-room').check();
  await st.getByTestId('create-room').click();
  await expect(st.getByTestId('phase')).toHaveText('大厅');
  const roomCode = (await st.getByTestId('room-code').innerText()).trim();
  expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
  return roomCode;
}

async function openHall(browser: Browser): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('hall-create')).toBeVisible();
  return { page, context };
}

/** 未登录访问 `/g/:code`：跳登录并带 next；注册后回到原房间页。 */
async function registerFromLoginGate(page: Page, next: string, input: AccountInput): Promise<void> {
  await expect(page.getByTestId('auth-page-login')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('next')).toBe(next);
  await page.getByTestId('to-register').click();
  await expect(page.getByTestId('auth-page-register')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('next')).toBe(next);
  await page.getByTestId('register-nickname').fill(input.nickname);
  await page.getByTestId('register-username').fill(input.username ?? `gate_${Date.now()}`);
  await page.getByTestId('register-password').fill(input.password ?? 'e2e-password-1');
  await page.getByTestId('register-confirm').fill(input.password ?? 'e2e-password-1');
  await page.getByTestId('register-submit').click();
  await expect(page.getByTestId('recovery-code')).toBeVisible();
  await page.getByTestId('recovery-saved').check();
  await page.getByTestId('recovery-continue').click();
  await expect(page).toHaveURL(new RegExp(`${next.replace('/', '\\/')}$`));
  await expect(page.getByTestId('room-detail')).toBeVisible();
}

test('大厅：匿名可浏览详情；建房、入座与 /g 深链需要登录；窄屏无横向滚动', async ({ browser }) => {
  const st = await openStoryteller(browser, '厅主');
  const roomCode = await createTestRoom(st.page);

  const anonymous = await openHall(browser);
  // 需求第 1 条：取消邀请码加入——首页没有任何房间码输入/加入表单。
  await expect(anonymous.page.getByTestId('room-code-input')).toHaveCount(0);
  await expect(anonymous.page.getByTestId('join-room')).toHaveCount(0);

  const card = anonymous.page.getByTestId(`hall-card-${roomCode}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText(roomCode);
  await expect(card).toContainText('0');
  await expect(card).toContainText('/ 15');

  // 匿名可以看房间详情，但加入按钮会引导登录。
  await card.click();
  await expect(anonymous.page.getByTestId('room-detail')).toBeVisible();
  await expect(anonymous.page.getByTestId('room-detail')).toContainText('说书人');
  await expect(anonymous.page.getByTestId('room-login-hint')).toBeVisible();
  await anonymous.page.getByTestId('drawer').getByRole('button', { name: '关闭' }).click();
  await expect(anonymous.page.getByTestId('room-detail')).toHaveCount(0);

  // `?room=CODE` 仍只是详情浏览。
  await anonymous.page.goto(`/?room=${roomCode}`);
  await expect(anonymous.page.getByTestId('drawer')).toContainText(roomCode);

  // 建房入口匿名点击 → 登录页，next 指回 /create。
  await anonymous.page.goto('/');
  await anonymous.page.getByTestId('hall-create').click();
  await expect(anonymous.page.getByTestId('auth-page-login')).toBeVisible();
  expect(new URL(anonymous.page.url()).searchParams.get('next')).toBe('/create');

  // `/g/:code` 直接打开：匿名跳登录；注册成功后回到同一房间页并入座。
  const player = await browser.newContext();
  const playerPage = await player.newPage();
  await playerPage.goto(`/g/${roomCode}`);
  const nickname = uniqueNickname('路人');
  await registerFromLoginGate(playerPage, `/g/${roomCode}`, { nickname });
  await playerPage.getByTestId('room-join').click();
  await expect(playerPage.getByTestId('phase')).toHaveText('大厅');
  await expect(playerPage.getByTestId('seat-1')).toContainText(nickname);

  // 窄屏：430px 下大厅与详情都不产生横向滚动。
  const mobile = await browser.newContext({ viewport: { width: 430, height: 900 } });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto('/');
  await expect(mobilePage.getByTestId(`hall-card-${roomCode}`)).toBeVisible();
  const overflow = await mobilePage.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await mobilePage.goto(`/?room=${roomCode}`);
  await expect(mobilePage.getByTestId('room-detail')).toBeVisible();
  const detailOverflow = await mobilePage.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(detailOverflow).toBeLessThanOrEqual(1);
  await mobile.close();
  await player.close();
  await anonymous.context.close();
  await st.context.close();
});

test('房间口令：设置后需口令加入，错误统一提示，正确后入座', async ({ browser }) => {
  const st = await openStoryteller(browser, '锁主');
  const roomCode = await createTestRoom(st.page);

  await st.page.getByTestId('open-settings').click();
  await st.page.getByTestId('room-password-new').fill('1234');
  await st.page.getByTestId('room-password-set').click();
  await expect(st.page.getByTestId('room-password-clear')).toBeEnabled();
  await st.page.getByTestId('drawer').getByRole('button', { name: '关闭' }).click();

  const context = await browser.newContext();
  const account = await registerViaApi(context, { nickname: uniqueNickname('口令客') });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId(`hall-card-${roomCode}`)).toContainText('需口令');
  await page.getByTestId(`hall-card-${roomCode}`).click();
  await page.getByTestId('room-join').click();
  await expect(page.getByTestId('room-password-modal')).toBeVisible();

  await page.getByTestId('room-password-input').fill('0000');
  await page.getByTestId('room-password-submit').click();
  await expect(page.getByTestId('room-password-error')).toContainText('房间码或口令不正确');

  await page.getByTestId('room-password-input').fill('1234');
  await page.getByTestId('room-password-submit').click();
  await expect(page.getByTestId('phase')).toHaveText('大厅');
  await expect(page.getByTestId('seat-1')).toContainText(account.nickname);

  await context.close();
  await st.context.close();
});

test('结束对局：二次确认后全只读，大厅 status=all 可见已结束且不可加入', async ({ browser }) => {
  const st = await openStoryteller(browser, '终局');
  const roomCode = await createTestRoom(st.page);

  await st.page.getByTestId('open-settings').click();
  await st.page.getByTestId('end-game').click();
  await expect(st.page.getByTestId('end-game-modal')).toBeVisible();
  await st.page.getByTestId('end-game-confirm').click();
  await expect(st.page.getByTestId('ended-banner')).toBeVisible();
  await expect(st.page.getByTestId('settings-readonly')).toBeVisible();
  await st.page.getByTestId('drawer').getByRole('button', { name: '关闭' }).click();

  await st.page.getByTestId('leave-room').click();
  await expect(st.page.getByTestId('hall-grid')).toBeVisible();
  const card = st.page.getByTestId(`hall-card-${roomCode}`);
  await expect(card).toContainText('已结束');
  await card.click();
  await expect(st.page.getByTestId('room-join')).toBeDisabled();
  await expect(st.page.getByTestId('room-join')).toHaveText('对局已结束');
  await st.context.close();
});

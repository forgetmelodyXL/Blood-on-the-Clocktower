import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { registerViaUi } from './helpers/accounts';

test.setTimeout(180_000);

async function openStoryteller(browser: Browser, nickname: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('hall-create')).toBeVisible();
  const stamp = Date.now().toString(36);
  await registerViaUi(page, {
    nickname: `${nickname}${stamp}`.slice(0, 16),
    email: `lobby_${stamp}@example.com`,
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

test('大厅：首页即大厅、无邀请码表单；深链打开详情并加入；窄屏无横向滚动', async ({ browser }) => {
  const st = await openStoryteller(browser, '厅主');
  const roomCode = await createTestRoom(st.page);

  const guest = await openHall(browser);
  // 需求第 1 条：取消邀请码加入——首页没有任何房间码输入/加入表单。
  await expect(guest.page.getByTestId('room-code-input')).toHaveCount(0);
  await expect(guest.page.getByTestId('join-room')).toHaveCount(0);

  const card = guest.page.getByTestId(`hall-card-${roomCode}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText(roomCode);
  await expect(card).toContainText('0');
  await expect(card).toContainText('/ 15');

  await card.click();
  await expect(guest.page.getByTestId('room-detail')).toBeVisible();
  await expect(guest.page.getByTestId('room-detail')).toContainText('说书人');
  await guest.page.getByTestId('drawer').getByRole('button', { name: '关闭' }).click();
  await expect(guest.page.getByTestId('room-detail')).toHaveCount(0);

  // `?room=CODE` 与 `/g/:CODE` 是房间深链：都解析到同一间房详情，加入仍走详情按钮。
  await guest.page.goto(`/?room=${roomCode}`);
  await expect(guest.page.getByTestId('drawer')).toContainText(roomCode);
  await guest.page.goto(`/g/${roomCode}`);
  await expect(guest.page.getByTestId('drawer')).toContainText(roomCode);
  await guest.page.getByTestId('hall-nickname').fill('路人甲');
  await guest.page.getByTestId('room-join').click();
  await expect(guest.page.getByTestId('phase')).toHaveText('大厅');
  await expect(guest.page.getByTestId('seat-1')).toContainText('路人甲');

  // 窄屏：430px 下大厅与深链详情都不产生横向滚动。
  const mobile = await browser.newContext({ viewport: { width: 430, height: 900 } });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto('/');
  await expect(mobilePage.getByTestId(`hall-card-${roomCode}`)).toBeVisible();
  const overflow = await mobilePage.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await mobilePage.goto(`/g/${roomCode}`);
  await expect(mobilePage.getByTestId('room-detail')).toBeVisible();
  const detailOverflow = await mobilePage.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(detailOverflow).toBeLessThanOrEqual(1);
  await mobile.close();
  await guest.context.close();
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

  const guest = await openHall(browser);
  await expect(guest.page.getByTestId(`hall-card-${roomCode}`)).toContainText('需口令');
  await guest.page.getByTestId(`hall-card-${roomCode}`).click();
  await guest.page.getByTestId('hall-nickname').fill('口令客');
  await guest.page.getByTestId('room-join').click();
  await expect(guest.page.getByTestId('room-password-modal')).toBeVisible();

  await guest.page.getByTestId('room-password-input').fill('0000');
  await guest.page.getByTestId('room-password-submit').click();
  await expect(guest.page.getByTestId('room-password-error')).toContainText('房间码或口令不正确');

  await guest.page.getByTestId('room-password-input').fill('1234');
  await guest.page.getByTestId('room-password-submit').click();
  await expect(guest.page.getByTestId('phase')).toHaveText('大厅');
  await expect(guest.page.getByTestId('seat-1')).toContainText('口令客');

  await guest.context.close();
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

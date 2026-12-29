import { expect, test, type Browser, type Page } from '@playwright/test';

test.setTimeout(150_000);

async function openStoryteller(browser: Browser, nickname: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByTestId('nickname').fill(nickname);
  await page.getByTestId('auth-tab-register').click();
  await page.getByTestId('auth-username').fill(`ui_${Date.now().toString(36)}`);
  await page.getByTestId('auth-password').fill('ui-password-1');
  await page.getByTestId('auth-submit').click();
  await expect(page.getByTestId('auth-state')).toContainText('已登录');
  return { page, context };
}

async function createRoom(st: Page) {
  // 测试房间允许 2 人开局；正式房间的 5 人门槛由界面提示与禁用。
  await st.getByTestId('test-room').check();
  await st.getByTestId('create-room').click();
  await expect(st.getByTestId('room-code')).toBeVisible();
  await expect(st.getByTestId('phase')).toHaveText('大厅');
  const roomCode = (await st.getByTestId('room-code').innerText()).trim();
  expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
  return roomCode;
}

async function deal(st: Page) {
  await st.getByTestId('deal').click();
  await expect(st.getByTestId('deal-modal')).toBeVisible();
  await expect(st.getByTestId('deal-modal')).toContainText('全程实时公开');
  await st.getByTestId('deal-confirm').click();
  await expect(st.getByTestId('phase')).toHaveText('夜晚');
}

async function joinRoom(browser: Browser, roomCode: string, nickname: string, seat: number) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByTestId('nickname').fill(nickname);
  await page.getByTestId('room-code-input').fill(roomCode);
  await page.getByTestId('join-room').click();
  await expect(page.getByTestId('phase')).toHaveText('大厅');
  await page.getByTestId(`seat-take-${seat}`).click();
  await expect(page.getByTestId(`seat-${seat}`)).toContainText(nickname);
  return { page, context };
}

async function advanceUntil(page: Page, target: string) {
  for (let i = 0; i < 20; i += 1) {
    if ((await page.getByTestId('phase').innerText()).trim() === target) return;
    await page.getByTestId('advance').click();
    await page.waitForTimeout(250);
  }
  await expect(page.getByTestId('phase')).toHaveText(target);
}

test('P0 界面：双视角 / 座位角标 / 夜序 / 实时计票 / 频道 / 耳语 / 断线', async ({ browser }) => {
  const st = await openStoryteller(browser, '说书人');
  const roomCode = await createRoom(st.page);
  await expect(st.page.getByTestId('lobby-seats')).toBeVisible();

  // 设置抽屉：开局后剧本切换必须禁用（锁定由服务端保证）。
  await st.page.getByTestId('open-settings').click();
  await expect(st.page.getByTestId('script-switch')).toBeEnabled();
  await st.page.getByTestId('drawer').getByRole('button', { name: '关闭' }).click();

  const p1 = await joinRoom(browser, roomCode, '玩家甲', 1);
  const p2 = await joinRoom(browser, roomCode, '玩家乙', 2);
  await expect(st.page.getByTestId('seat-1')).toContainText('玩家甲');

  // 等待厅公聊：已就座玩家发言，说书人同一频道可见。
  await p1.page.getByTestId('chat-input').fill('等待厅报到');
  await p1.page.getByTestId('chat-send').click();
  await expect(st.page.getByTestId('chat-messages')).toContainText('等待厅报到');

  // 离线角标：关掉玩家丙…这里关掉 p2，再在同一会话里重新进来。
  await p2.page.close();
  await expect(p1.page.locator('[data-testid="seat-2"] .flag-offline')).toBeVisible();
  const resumed = await p2.context.newPage();
  await resumed.goto('/');
  await resumed.getByTestId('nickname').fill('玩家乙');
  await resumed.getByTestId('room-code-input').fill(roomCode);
  await resumed.getByTestId('join-room').click();
  await expect(resumed.getByTestId('phase')).toHaveText('大厅');
  const p2page = resumed;
  await expect(p1.page.locator('[data-testid="seat-2"] .flag-offline')).toHaveCount(0);

  // 发牌：二次确认后说书人进入魔典，玩家进入角色卡 + 聊天。
  await deal(st.page);
  await expect(st.page.getByTestId('grimoire')).toBeVisible();
  await expect(st.page.getByTestId('night-queue')).toBeVisible();
  // 2 人测试局的角色可能整夜没有唤醒步骤，此时显示空态而不是步骤卡。
  await expect(st.page.getByTestId('night-queue')).toContainText(/进行中 \d+ \/ \d+/);
  await expect(st.page.getByTestId('timer')).toHaveText('未开始');
  await st.page.getByTestId('open-settings').click();
  await expect(st.page.getByTestId('script-switch')).toBeDisabled();
  await st.page.getByTestId('drawer').getByRole('button', { name: '关闭' }).click();
  await expect(p1.page.getByTestId('role-card')).toBeVisible();
  await expect(p1.page.getByTestId('chat')).toBeVisible();
  await expect(p1.page.getByTestId('grimoire')).toHaveCount(0);
  expect(await p1.page.content()).not.toContain('nightQueue');
  expect(await p1.page.content()).not.toContain('trueRole');
  await expect(p1.page.getByTestId('chat-input')).toBeDisabled();
  await expect(p1.page.getByTestId('night-card')).toBeVisible();
  // 发牌清空公聊：等待厅的聊天不再渲染（服务端历史同源截断）。
  await expect(p1.page.getByTestId('chat-empty')).toBeVisible();

  await advanceUntil(st.page, '白天');
  await expect(p1.page.getByTestId('chat-input')).toBeEnabled();

  // 频道只渲染服务端下发集合：好人玩家没有邪恶频道；界面无语音入口。
  await expect(p1.page.getByTestId('channel-public')).toBeVisible();
  await expect(p1.page.getByTestId('channel-st-announce')).toBeVisible();
  await expect(p1.page.getByTestId('channel-evil')).toHaveCount(0);
  await expect(p1.page.getByText('语音')).toHaveCount(0);

  // 耳语 public：邀请 → 接受 → 进行中条 → 系统消息 → 结束。
  await p1.page.getByTestId('whisper-open').click();
  await p1.page.getByTestId('whisper-target').selectOption('2');
  await p1.page.getByTestId('whisper-invite').click();
  await expect(p1.page.getByTestId('whisper-waiting')).toContainText('邀请中');
  await expect(p1.page.getByTestId('whisper-waiting')).toContainText('30 秒内未回应自动失效');
  await expect(p2page.getByTestId('invite-1')).toBeVisible();
  await expect(p2page.getByTestId('invite-countdown')).toContainText('00:');
  await p2page.getByTestId('invite-accept-1').click();
  await expect(p1.page.getByTestId('whisper-bar')).toBeVisible();
  await expect(p1.page.getByTestId('chat-messages')).toContainText('开始耳语');
  await expect(p1.page.locator('[data-testid="seat-2"] .flag-whisper')).toBeVisible();
  await p1.page.getByTestId('whisper-bar').getByRole('button', { name: '结束' }).click();
  await expect(p1.page.getByTestId('whisper-bar')).toHaveCount(0);

  // 断线：横幅出现、写操作禁用；恢复后自动消失。
  await p1.context.setOffline(true);
  await expect(p1.page.getByTestId('connection-banner')).toBeVisible();
  await expect(p1.page.getByTestId('chat-input')).toBeDisabled();
  // 设置抽屉打开时整体下移到横幅下方，不遮住内容。
  await p1.page.getByTestId('open-settings').click();
  await expect(p1.page.getByTestId('drawer')).toBeVisible();
  await expect
    .poll(async () => {
      const banner = await p1.page.locator('.connection-banner').boundingBox();
      const drawer = await p1.page.getByTestId('drawer').boundingBox();
      return banner && drawer ? drawer.y >= banner.y + banner.height - 1 : false;
    })
    .toBe(true);
  await p1.page.getByTestId('drawer').getByRole('button', { name: '关闭' }).click();
  await p1.context.setOffline(false);
  await expect(p1.page.getByTestId('connection-banner')).toHaveCount(0, { timeout: 15_000 });

  await advanceUntil(st.page, '提名');
  await p1.page.getByTestId('nominate-2').click();
  await expect(st.page.getByTestId('phase')).toHaveText('投票');
  await expect(p1.page.locator('[data-testid="seat-2"] .flag-nominated')).toBeVisible();
  await expect(st.page.getByTestId('nomination')).toBeVisible();
  await expect(st.page.locator('.vote-required')).toHaveText('需 2 票');
  await expect(st.page.getByTestId('nomination')).toContainText('未达通过线');

  await expect(p1.page.getByTestId('follow-hint')).toContainText('不可撤回');
  await expect(p1.page.getByTestId('follow-hint')).toContainText('即时公开');
  await p1.page.getByTestId('vote').click();
  await expect(p1.page.getByTestId('vote')).toHaveText('已投 赞成');
  await expect(p1.page.getByTestId('vote')).toBeDisabled();
  await expect(p1.page.getByTestId('vote-against')).toBeDisabled();
  await expect(p1.page.getByTestId('vote-against')).toHaveAttribute('aria-disabled', 'true');
  await expect(p1.page.getByTestId('vote-against')).toHaveCSS('opacity', '0.42');
  await expect(p1.page.getByRole('button', { name: /撤回/ })).toHaveCount(0);
  await expect(p1.page.getByTestId('follow-hint')).toContainText('你已投');
  await expect(p1.page.getByTestId('follow-hint')).toContainText('当前多数');

  await expect(p2page.getByTestId('vote-tally')).toContainText('赞成 1');
  await p2page.getByTestId('vote').click();
  await expect(st.page.getByTestId('nomination')).toContainText('票数 2');
  await expect(st.page.getByTestId('nomination')).toContainText('已达通过线');

  await st.page.getByTestId('resolve').click();
  await expect(st.page.getByTestId('phase')).toHaveText('提名');
  await st.page.getByTestId('advance').click();
  await expect(st.page.getByTestId('phase')).toHaveText('处决');
  await expect(p1.page.getByTestId('seat-2')).toContainText('已死亡');
  await expect(p1.page.locator('[data-testid="seat-2"] .flag-dead')).toBeVisible();
  await expect(p1.page.getByTestId('review-export')).toBeVisible();
  await expect(st.page.getByTestId('review-export-reveal')).toContainText('仅说书人');

  // 430px：顶栏只留房间码/阶段/菜单，阶段操作收进底部条 + 抽屉。
  await p1.page.setViewportSize({ width: 430, height: 900 });
  await expect(p1.page.locator('.brand')).toBeHidden();
  await expect(p1.page.getByTestId('topbar-menu')).toBeVisible();
  await expect(p1.page.getByTestId('open-actions')).toBeVisible();
  await p1.page.getByTestId('open-actions').click();
  await expect(p1.page.locator('.rail-right.is-open')).toBeVisible();

  for (const context of [st.context, p1.context, p2.context]) {
    await context.close();
  }
});

test('hidden 耳语：第三方看不到耳语系统消息', async ({ browser }) => {
  const st = await openStoryteller(browser, '说书人');
  await st.page.getByTestId('open-wizard').click();
  await st.page.getByRole('button', { name: '下一步' }).click();
  await st.page.getByRole('button', { name: '隐藏', exact: true }).click();
  await st.page.getByTestId('wizard-test-room').check();
  await st.page.getByRole('button', { name: '下一步' }).click();
  await st.page.getByTestId('wizard-create').click();
  await expect(st.page.getByTestId('phase')).toHaveText('大厅');
  const roomCode = (await st.page.getByTestId('room-code').innerText()).trim();
  await expect(st.page.getByTestId('lobby-controls')).toContainText('耳语可见性：隐藏');

  const p1 = await joinRoom(browser, roomCode, '玩家甲', 1);
  const p2 = await joinRoom(browser, roomCode, '玩家乙', 2);

  await deal(st.page);
  await advanceUntil(st.page, '白天');

  await p1.page.getByTestId('whisper-open').click();
  await p1.page.getByTestId('whisper-target').selectOption('2');
  await p1.page.getByTestId('whisper-invite').click();
  await p2.page.getByTestId('invite-accept-1').click();
  await expect(p1.page.getByTestId('whisper-bar')).toBeVisible();
  await expect(p1.page.getByTestId('chat-messages')).not.toContainText('开始耳语');

  for (const context of [st.context, p1.context, p2.context]) {
    await context.close();
  }
});

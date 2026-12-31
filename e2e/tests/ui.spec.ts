import { expect, test, type Browser, type Page } from '@playwright/test';
import { registerViaApi, registerViaUi, uniqueNickname } from './helpers/accounts';

test.setTimeout(150_000);

async function openStoryteller(browser: Browser, nickname: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('hall-create')).toBeVisible();
  const stamp = Date.now().toString(36);
  await registerViaUi(page, {
    nickname: `${nickname}${stamp}`.slice(0, 20),
    username: `ui_${stamp}`.slice(0, 20),
  });
  await page.getByTestId('hall-create').click();
  await expect(page.getByTestId('create-room')).toBeEnabled();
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
  const account = await registerViaApi(context, { nickname: uniqueNickname(nickname) });
  await page.goto(`/g/${roomCode}`);
  await expect(page.getByTestId('room-detail')).toBeVisible();
  await page.getByTestId('room-join').click();
  await expect(page.getByTestId('phase')).toHaveText('大厅');
  // 加入即由服务端分配最低空位，不再需要额外点空座。
  await expect(page.getByTestId(`seat-${seat}`)).toContainText(account.nickname);
  return { page, context, nickname: account.nickname };
}

async function advanceUntil(page: Page, target: string) {
  for (let i = 0; i < 20; i += 1) {
    if ((await page.getByTestId('phase').innerText()).trim() === target) return;
    await page.getByTestId('advance').click();
    await page.waitForTimeout(250);
  }
  await expect(page.getByTestId('phase')).toHaveText(target);
}

async function startWhisper(from: Page, to: Page, fromSeat: number, toSeat: number) {
  await from.getByTestId('whisper-open').click();
  await from.getByTestId('whisper-target').selectOption(String(toSeat));
  await from.getByTestId('whisper-invite').click();
  await to.getByTestId(`invite-accept-${fromSeat}`).click();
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
  await expect(st.page.getByTestId('seat-1')).toContainText(p1.nickname);

  // 等待厅公聊：已就座玩家发言，说书人同一频道可见。
  await p1.page.getByTestId('chat-input').fill('等待厅报到');
  await p1.page.getByTestId('chat-send').click();
  await expect(st.page.getByTestId('chat-messages')).toContainText('等待厅报到');

  // 离线角标：关掉玩家丙…这里关掉 p2，再在同一会话里重新进来。
  await p2.page.close();
  await expect(p1.page.locator('[data-testid="seat-2"] .flag-offline')).toBeVisible();
  const resumed = await p2.context.newPage();
  await resumed.goto(`/?room=${roomCode}`);
  await expect(resumed.getByTestId('room-detail')).toBeVisible();
  // 同一账号重进：服务端按 userId 恢复原座位，不再填昵称。
  await resumed.getByTestId('room-join').click();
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
  await expect(p1.page.getByTestId('chat-messages')).toContainText('开始私聊');
  await expect(p1.page.locator('[data-testid="seat-2"] .flag-whisper')).toBeVisible();
  // D39：私聊进行中公聊照常可写，输入框不因私聊置灰或加限制提示。
  await expect(p1.page.getByTestId('chat-input')).toBeEnabled();
  await expect(p1.page.getByTestId('composer-disabled-reason')).toHaveCount(0);
  await p1.page.getByTestId('chat-input').fill('私聊中仍可公聊');
  await p1.page.getByTestId('chat-send').click();
  await expect(p2page.getByTestId('chat-messages')).toContainText('私聊中仍可公聊');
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

  // 对局日志（§2.18）：顶栏进入只读回看页，按天分组；玩家负载不含真值。
  await p1.page.getByTestId('open-log').click();
  await expect(p1.page.getByTestId('log-page')).toBeVisible();
  await expect(p1.page.getByTestId('log-page')).toContainText('对局日志');
  await expect(p1.page.getByTestId('log-entry').first()).toBeVisible();
  await expect(p1.page.getByTestId('log-kind-chat')).toBeVisible();
  await expect(p1.page.getByTestId('log-kind-action')).toBeVisible();
  await expect(p1.page.locator('.log-day-h').first()).toContainText(/开局前|第 \d+ 天/);
  expect(await p1.page.content()).not.toContain('nightQueue');
  expect(await p1.page.content()).not.toContain('trueRole');
  await p1.page.getByTestId('log-back').click();
  await expect(p1.page.getByTestId('chat')).toBeVisible();

  // 说书人日志为全量：身份类条目带"身份"徽标。
  await st.page.getByTestId('open-log').click();
  await expect(st.page.getByTestId('log-page')).toContainText('说书人 · 全量');
  await expect(st.page.getByTestId('log-identity').first()).toBeVisible();
  await st.page.getByTestId('log-back').click();
  await expect(st.page.getByTestId('grimoire')).toBeVisible();

  // 深链：/g/:roomCode/log 无房内快照也能打开；返回落到大厅并打开该房间详情。
  await p2page.goto(`/g/${roomCode}/log`);
  await expect(p2page.getByTestId('log-page')).toBeVisible();
  await expect(p2page.getByTestId('log-entry').first()).toBeVisible();
  await p2page.getByTestId('log-back').click();
  await expect(p2page.getByTestId('drawer')).toContainText(roomCode);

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

test('说书人控制台同时展示多路私聊，公聊不被私聊禁用', async ({ browser }) => {
  const st = await openStoryteller(browser, '说书人');
  const roomCode = await createRoom(st.page);
  const p1 = await joinRoom(browser, roomCode, '玩家甲', 1);
  const p2 = await joinRoom(browser, roomCode, '玩家乙', 2);
  const p3 = await joinRoom(browser, roomCode, '玩家丙', 3);
  const p4 = await joinRoom(browser, roomCode, '玩家丁', 4);

  await deal(st.page);
  // 4 人局可能有夜序步骤，先跳过再推进到白天。
  for (let i = 0; i < 30; i += 1) {
    if ((await st.page.getByTestId('night-skip').count()) === 0) break;
    await st.page.getByTestId('night-skip').click();
    await st.page.waitForTimeout(100);
  }
  await advanceUntil(st.page, '白天');

  for (const [from, to, fromSeat, toSeat] of [
    [p1.page, p2.page, 1, 2],
    [p3.page, p4.page, 3, 4],
  ] as const) {
    await startWhisper(from, to, fromSeat, toSeat);
  }

  // 私聊进行中：与说书人私聊仍可读但输入禁用，并给出先退出的原因（§17.3）。
  await p1.page.getByTestId('channel-dm:st:1').click();
  await expect(p1.page.getByTestId('chat-input')).toBeDisabled();
  await expect(p1.page.getByTestId('composer-disabled-reason')).toContainText(
    '你正在与 2 号私聊，先退出才能与说书人私聊',
  );
  await p1.page.getByTestId('channel-public').click();
  await expect(p1.page.getByTestId('chat-input')).toBeEnabled();

  // 说书人控制台同时展示两路进行中的私聊，并可逐个结束。
  await expect(st.page.getByTestId('st-whispers')).toContainText('1 号 ↔ 2 号');
  await expect(st.page.getByTestId('st-whispers')).toContainText('3 号 ↔ 4 号');
  await st.page.getByTestId('st-whisper-end-1-2').click();
  await expect(st.page.getByTestId('st-whispers')).not.toContainText('1 号 ↔ 2 号');
  await expect(st.page.getByTestId('st-whispers')).toContainText('3 号 ↔ 4 号');

  // 退出私聊后「与说书人私聊」立即恢复可写。
  await p1.page.getByTestId('channel-dm:st:1').click();
  await expect(p1.page.getByTestId('chat-input')).toBeEnabled();
  await expect(p1.page.getByTestId('composer-disabled-reason')).toHaveCount(0);

  // D39：身处私聊的玩家仍能正常公聊，输入框不置灰。
  await p1.page.getByTestId('channel-public').click();
  await p3.page.getByTestId('channel-public').click();
  await expect(p3.page.getByTestId('chat-input')).toBeEnabled();
  await p3.page.getByTestId('chat-input').fill('两路私聊时的公聊');
  await p3.page.getByTestId('chat-send').click();
  await expect(p1.page.getByTestId('chat-messages')).toContainText('两路私聊时的公聊');

  for (const context of [st.context, p1.context, p2.context, p3.context, p4.context]) {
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
  await expect(p1.page.getByTestId('chat-messages')).not.toContainText('开始私聊');

  for (const context of [st.context, p1.context, p2.context]) {
    await context.close();
  }
});

test('结束对局：ST 专属终态，结束后非参与者可查看日志、写命令被拒（D47）', async ({ browser }) => {
  const st = await openStoryteller(browser, '说书人');
  await st.page.getByTestId('test-room').check();
  const roomCode = await createRoom(st.page);
  const p1 = await joinRoom(browser, roomCode, '玩家甲', 1);

  // 命令通途按 gameId 寻址：从大厅列表拿一次 id（房间码只在读接口上兼容）。
  const list = await st.page.request.get('/api/games');
  const { games } = (await list.json()) as {
    games: Array<{ gameId: string; roomCode: string }>;
  };
  const gameId = games.find((game) => game.roomCode === roomCode)?.gameId;
  expect(gameId).toBeTruthy();

  const ended = await st.page.request.post(`/api/games/${gameId}/commands`, {
    data: { id: 'e2e-end-1', type: 'game.end', payload: {} },
  });
  expect(ended.ok()).toBeTruthy();

  // 结束后写命令一律 409（GAME_ENDED）。
  const rejected = await st.page.request.post(`/api/games/${gameId}/commands`, {
    data: {
      id: 'e2e-end-2',
      type: 'chat.send',
      payload: { channel: 'public', text: '还能说吗' },
    },
  });
  expect(rejected.status()).toBe(409);

  // 非参与者（另一个登录用户）打开日志页：可读公共条目，不出现 403 卡。
  const outsider = await browser.newContext();
  await registerViaApi(outsider, { nickname: uniqueNickname('路人') });
  const page = await outsider.newPage();
  await page.goto(`/g/${roomCode}/log`);
  await expect(page.getByTestId('log-entry').first()).toBeVisible();
  await expect(page.getByTestId('log-forbidden')).toHaveCount(0);

  for (const context of [st.context, p1.context, outsider]) {
    await context.close();
  }
});

/**
 * 响应式与缩放矩阵（《响应式与缩放策略 v1.0》§8.2 / §8.3）。
 *
 * 用 `setViewportSize` 模拟 Windows 显示缩放：缩放改变的是 CSS 视口，
 * 不能用 `deviceScaleFactor`（那只改 DPR，不改布局视口）。
 */
type Tier = 'T3' | 'T2' | 'T1' | 'T0';

interface MatrixRow {
  name: string;
  viewport: { width: number; height: number };
  tier: Tier;
}

const MATRIX: MatrixRow[] = [
  { name: '1366x768@100', viewport: { width: 1366, height: 768 }, tier: 'T3' },
  { name: '1366x768@125', viewport: { width: 1092, height: 614 }, tier: 'T3' },
  { name: '1440x900@125', viewport: { width: 1152, height: 720 }, tier: 'T3' },
  { name: '1440x900@150', viewport: { width: 960, height: 600 }, tier: 'T2' },
  { name: '1920x1080@150', viewport: { width: 1280, height: 720 }, tier: 'T3' },
  { name: '1920x1080@175', viewport: { width: 1097, height: 617 }, tier: 'T3' },
  { name: '2560x1440@100', viewport: { width: 2560, height: 1440 }, tier: 'T3' },
  { name: '2560x1440@150', viewport: { width: 1707, height: 960 }, tier: 'T3' },
  { name: 'tablet-768x1024', viewport: { width: 768, height: 1024 }, tier: 'T2' },
  { name: 'tablet-768x1024@125', viewport: { width: 614, height: 819 }, tier: 'T1' },
  { name: 'phone-430x932', viewport: { width: 430, height: 932 }, tier: 'T0' },
  { name: 'phone-375x667', viewport: { width: 375, height: 667 }, tier: 'T0' },
  { name: '1024x768@100', viewport: { width: 1024, height: 768 }, tier: 'T2' },
];

/** DOM 顺序固定：座位条 → 左栏 → 中栏 → 右栏 → 底部条（网格区域只做视觉重排）。 */
async function arenaOrder(page: Page): Promise<string[]> {
  return page
    .getByTestId('arena')
    .evaluate((element) =>
      Array.from(element.children).map((child) => child.getAttribute('data-testid') ?? 'unnamed'),
    );
}

/** A：页面与各滚动区都没有横向滚动条（座位条是规范允许的横滑区，单独断言）。 */
async function horizontalOverflow(page: Page): Promise<{ target: string; delta: number }[]> {
  return page.evaluate(() => {
    const targets: Element[] = [document.scrollingElement!];
    document.querySelectorAll('.rail, .chat-scroll').forEach((node) => targets.push(node));
    return targets
      .map((node) => ({
        target: node === document.scrollingElement ? 'document' : node.className,
        delta: node.scrollWidth - node.clientWidth,
      }))
      .filter((item) => item.delta > 0);
  });
}

test('响应式矩阵：三档塌陷 / 无横向溢出 / 底部条安全区 / 横幅不重排', async ({ browser }) => {
  test.setTimeout(300_000);
  const st = await openStoryteller(browser, '说书人');
  const roomCode = await createRoom(st.page);
  const p1 = await joinRoom(browser, roomCode, '玩家甲', 1);
  const p2 = await joinRoom(browser, roomCode, '玩家乙', 2);
  await deal(st.page);
  await advanceUntil(st.page, '白天');

  try {
    for (const row of MATRIX) {
      await st.page.setViewportSize(row.viewport);
      await p1.page.setViewportSize(row.viewport);
      await expect(st.page.getByTestId('arena')).toHaveAttribute('data-tier', row.tier);
      await expect(p1.page.getByTestId('arena')).toHaveAttribute('data-tier', row.tier);
      // 就位一帧，让魔典的 ResizeObserver 写回 --seat-size / --ring-radius
      await st.page.waitForTimeout(120);

      // 三档塌陷的 DOM 顺序与 data-tier 无关，任何宽度都必须一致
      expect(await arenaOrder(st.page)).toEqual([
        'rail-left',
        'center',
        'rail-right',
        'seat-strip',
        'action-bar',
      ]);

      // A：无横向溢出
      expect(await horizontalOverflow(st.page)).toEqual([]);
      expect(await horizontalOverflow(p1.page)).toEqual([]);

      // 日志页（§2.18）：窄屏整页无横向溢出，筛选触控 ≥44，可返回房内。
      if (row.tier === 'T0') {
        await p1.page.getByTestId('open-log').click();
        await expect(p1.page.getByTestId('log-page')).toBeVisible();
        await expect(p1.page.getByTestId('log-kind-mine')).toBeVisible();
        const logOverflow = await p1.page.evaluate(() =>
          [document.scrollingElement!, document.querySelector('.log-scroll')!]
            .map((node) => node.scrollWidth - node.clientWidth)
            .filter((delta) => delta > 0),
        );
        expect(logOverflow).toEqual([]);
        expect(
          (await p1.page.getByTestId('log-kind-all').boundingBox())!.height,
        ).toBeGreaterThanOrEqual(44);
        await p1.page.getByTestId('log-back').click();
        await expect(p1.page.getByTestId('chat')).toBeVisible();
      }

      const strip = st.page.getByTestId('seat-strip');
      const center = st.page.getByTestId('center');
      const left = st.page.getByTestId('rail-left');
      const right = st.page.getByTestId('rail-right');
      const bar = p1.page.getByTestId('action-bar');

      if (row.tier === 'T3') {
        // 三栏同时可见，主操作在右栏
        await expect(strip).toBeHidden();
        await expect(bar).toBeHidden();
        await expect(st.page.getByTestId('st-console')).toBeVisible();
        const leftBox = (await left.boundingBox())!;
        const centerBox = (await center.boundingBox())!;
        const rightBox = (await right.boundingBox())!;
        expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(centerBox.x + 1);
        expect(centerBox.x + centerBox.width).toBeLessThanOrEqual(rightBox.x + 1);
        expect(rightBox.width).toBeGreaterThanOrEqual(279);
      } else if (row.tier === 'T2') {
        // 左栏先塌：座位条在顶部，魔典进抽屉；右栏保持完整
        await expect(strip).toBeVisible();
        await expect(bar).toBeHidden();
        await expect(st.page.getByTestId('st-console')).toBeVisible();
        const leftBox = (await left.boundingBox())!;
        expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(1);
        const stripBox = (await strip.boundingBox())!;
        const centerBox = (await center.boundingBox())!;
        expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(centerBox.y + 1);
        // 座位条可横滑（放不下时靠滚动，不压缩 chip）
        expect(await strip.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');

        await st.page.getByTestId('seat-chip-1').click();
        await expect(left).toHaveClass(/is-open/);
        // 抽屉有过渡动画，等它滑到位再量
        await expect
          .poll(async () => Math.round((await left.boundingBox())!.x), { timeout: 3000 })
          .toBeGreaterThanOrEqual(0);
        await left.getByRole('button', { name: '收起' }).click();
        await expect(left).not.toHaveClass(/is-open/);
        // 等抽屉滑回屏外，避免在过渡中途量几何
        await expect
          .poll(
            async () => {
              const box = (await left.boundingBox())!;
              return Math.round(box.x + box.width);
            },
            { timeout: 3000 },
          )
          .toBeLessThanOrEqual(1);
      } else {
        // 右栏后塌：底部操作条常驻，右栏全文进抽屉
        await expect(strip).toBeVisible();
        await expect(bar).toBeVisible();
        const barBox = (await bar.boundingBox())!;
        expect(barBox.y + barBox.height).toBeLessThanOrEqual(row.viewport.height + 0.5);
        // 底部条走安全区：padding-bottom 不低于 --space-3（env() 在无刘海环境为 0）
        expect(
          await bar.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom)),
        ).toBeGreaterThanOrEqual(6);
        expect(await strip.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');
        // 窄屏放不下 15 个 chip，必须真的能横滑而不是压缩
        if (row.viewport.width < 760) {
          expect(await strip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
        }

        const rightBox = (await right.boundingBox())!;
        expect(rightBox.y).toBeGreaterThanOrEqual(row.viewport.height - 2);

        // 主操作一键可达，且命中 ≥ 44
        const primary = p1.page.locator('[data-testid="action-bar"] [data-primary]');
        await expect(primary).toBeInViewport();
        expect((await primary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        // 底部条不盖输入框
        const composer = (await p1.page.getByTestId('chat-composer').boundingBox())!;
        expect(composer.y + composer.height).toBeLessThanOrEqual(barBox.y + 1);

        await p1.page.getByTestId('open-actions').click();
        const playerRight = p1.page.getByTestId('rail-right');
        await expect(playerRight).toHaveClass(/is-open/);
        await expect(playerRight).toBeInViewport();
        await playerRight.getByRole('button', { name: '收起' }).click();
        await expect(playerRight).not.toHaveClass(/is-open/);
        await expect
          .poll(async () => Math.round((await playerRight.boundingBox())!.y), { timeout: 3000 })
          .toBeGreaterThanOrEqual(row.viewport.height - 2);
      }

      // 魔典：内容宽 ≥ 311 走环（净距 ≥ S + 8、不出环）；不足 311 退列表（§4.4）
      const ring = st.page.getByTestId('seat-ring');
      // 环与座位必须在同一帧量：分两次取会把过渡中的抽屉位移混进来
      const geometry = await st.page.evaluate(() => {
        const element = document.querySelector('[data-testid="seat-ring"]') as HTMLElement | null;
        const stage = document.querySelector(
          '[data-testid="seat-ring-stage"]',
        ) as HTMLElement | null;
        if (!element || !stage) return null;
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return {
          stageWidth: stage.clientWidth,
          seatSize: Number.parseFloat(style.getPropertyValue('--seat-size')),
          mode: element.getAttribute('data-mode'),
          ring: { x: box.x, width: box.width },
          overflow: element.scrollWidth - element.clientWidth,
          seats: [...document.querySelectorAll('[data-seat]')].map((card) => {
            const rect = card.getBoundingClientRect();
            return {
              cx: rect.x + rect.width / 2,
              cy: rect.y + rect.height / 2,
              height: rect.height,
            };
          }),
        };
      });
      expect(geometry).not.toBeNull();
      const { stageWidth, seatSize, seats } = geometry!;
      expect(seatSize).toBeGreaterThanOrEqual(44);
      expect(seats.length).toBe(15);
      expect(geometry!.overflow).toBe(0);

      if (stageWidth >= 311) {
        await expect(ring).toHaveAttribute('data-mode', 'ring');
        expect(geometry!.mode).toBe('ring');
        const ringBox = geometry!.ring;
        for (let i = 0; i < seats.length; i += 1) {
          for (let j = i + 1; j < seats.length; j += 1) {
            expect(
              Math.hypot(seats[i]!.cx - seats[j]!.cx, seats[i]!.cy - seats[j]!.cy),
            ).toBeGreaterThanOrEqual(seatSize + 8 - 0.6);
          }
          // 卡片中心落在环内（扣除半个卡宽与外圈 8）
          expect(seats[i]!.cx - seatSize / 2).toBeGreaterThanOrEqual(ringBox.x + 7);
          expect(seats[i]!.cx + seatSize / 2).toBeLessThanOrEqual(ringBox.x + ringBox.width - 7);
        }
      } else {
        // 311 以下不硬塞：退网格，但命中区仍 ≥ 44
        await expect(ring).toHaveAttribute('data-mode', 'list');
        expect(geometry!.mode).toBe('list');
        for (const seat of seats) expect(seat.height).toBeGreaterThanOrEqual(44);
      }
    }

    // 断线横幅：覆盖层，不参与高度链（不把战局下推）
    await st.page.setViewportSize({ width: 1092, height: 614 });
    await expect(st.page.getByTestId('arena')).toHaveAttribute('data-tier', 'T3');
    const arenaBefore = (await st.page.getByTestId('arena').boundingBox())!;
    const centerBefore = (await st.page.getByTestId('center').boundingBox())!;
    await st.context.setOffline(true);
    const banner = st.page.getByTestId('connection-banner');
    await expect(banner).toBeVisible();
    expect(await banner.evaluate((el) => getComputedStyle(el).position)).toBe('absolute');
    const arenaAfter = (await st.page.getByTestId('arena').boundingBox())!;
    const centerAfter = (await st.page.getByTestId('center').boundingBox())!;
    expect(Math.abs(arenaAfter.y - arenaBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(arenaAfter.height - arenaBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(centerAfter.height - centerBefore.height)).toBeLessThanOrEqual(1);
    await st.context.setOffline(false);
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
  } finally {
    for (const context of [st.context, p1.context, p2.context]) {
      await context.close();
    }
  }
});

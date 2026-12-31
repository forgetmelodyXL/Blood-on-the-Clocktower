import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { registerViaApi, registerViaUi, uniqueNickname } from './helpers/accounts';

const DARK_TIDE = readFileSync(
  fileURLToPath(new URL('../../packages/content/tests/fixtures/dark-tide.json', import.meta.url)),
  'utf8',
);

/** 说书人必须是账号（§2.15.8）：从独立注册页完成注册，再进入建房页。 */
async function openAsStoryteller(browser: Browser, nickname: string) {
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
  // 测试房间允许 2 人开局（正式房间 UI 至少 5 人）。
  await page.getByTestId('test-room').check();
  return { page, context };
}

async function advanceUntil(page: Page, target: string): Promise<void> {
  for (let i = 0; i < 15; i += 1) {
    const phase = (await page.getByTestId('phase').innerText()).trim();
    if (phase === target) return;
    await page.getByTestId('advance').click();
    await page.waitForTimeout(300);
  }
  await expect(page.getByTestId('phase')).toHaveText(target);
}

test('备案页脚按 config 渲染，无编号时不渲染', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { config: Record<string, unknown> };
    await route.fulfill({
      response,
      json: {
        ...body,
        config: {
          ...body.config,
          icpNumber: '京ICP备12345678号-1',
          icpPoliceNumber: '京公网安备11010502030123号',
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.getByTestId('site-footer')).toContainText('京ICP备12345678号-1');
  await expect(page.getByTestId('site-footer')).toContainText('京公网安备11010502030123号');
  await expect(page.getByTestId('site-footer').getByRole('link')).toHaveAttribute(
    'href',
    'https://beian.miit.gov.cn/',
  );
  await context.close();

  const bare = await browser.newContext();
  const barePage = await bare.newPage();
  await barePage.goto('/');
  await barePage.waitForResponse((response) => response.url().includes('/api/config'));
  await expect(barePage.getByTestId('site-footer')).toHaveCount(0);
  await bare.close();
});

test('导入剧本 → 建房 → 就座 → 发牌 → 一夜 → 一次投票', async ({ browser }) => {
  const st = await openAsStoryteller(browser, '说书人');
  // M10：官方格式 JSON 导入后直接用于建房（《暗流涌动》27 角色）。
  await st.page.getByTestId('script-library').waitFor();
  await st.page.locator('details.import summary').click();
  await st.page.getByTestId('import-json').fill(DARK_TIDE);
  await st.page.getByTestId('import-script').click();
  await expect(st.page.getByTestId('import-note')).toContainText('暗流涌动');
  await expect(st.page.getByTestId('import-note')).toContainText('27 个角色');

  await st.page.getByTestId('create-room').click();
  await expect(st.page.getByTestId('room-code')).toBeVisible();
  await expect(st.page.getByTestId('custom-script')).toBeVisible();
  await expect(st.page.getByTestId('custom-script-note')).toContainText('未经官方质保');
  await expect(st.page.getByTestId('script-name')).toHaveText('暗流涌动');
  const roomCode = (await st.page.getByTestId('room-code').innerText()).trim();
  expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);

  const createPlayer = async (name: string, seat: number) => {
    const context = await browser.newContext();
    const nickname = uniqueNickname(name);
    const account = await registerViaApi(context, { nickname });
    const page = await context.newPage();
    // 登录后通过房间码深链直接进入详情并加入。
    await page.goto(`/g/${roomCode}`);
    await expect(page.getByTestId('room-detail')).toBeVisible();
    await page.getByTestId('room-join').click();
    await expect(page.getByTestId('phase')).toHaveText('大厅');
    // 加入即由服务端分配最低空位，不再需要额外点空座。
    await expect(page.getByTestId(`seat-${seat}`)).toContainText(account.nickname);
    return { page, context, nickname };
  };

  const p1 = await createPlayer('玩家甲', 1);
  const p2 = await createPlayer('玩家乙', 2);

  await expect(st.page.getByTestId('seat-1')).toContainText(p1.nickname);
  await expect(st.page.getByTestId('seat-2')).toContainText(p2.nickname);
  await st.page.getByTestId('deal').click();
  await expect(st.page.getByTestId('deal-modal')).toBeVisible();
  await expect(st.page.getByTestId('deal-modal')).toContainText('全程实时公开');
  await st.page.getByTestId('deal-confirm').click();
  await expect(st.page.getByTestId('phase')).toHaveText('夜晚');

  await advanceUntil(st.page, '白天');
  await st.page.getByTestId('advance').click();
  await expect(st.page.getByTestId('phase')).toHaveText('提名');

  // M6：公共频道消息实时互通（白天/提名可写）。
  await p1.page.getByTestId('chat-input').fill('今晚投 2 号');
  await p1.page.getByTestId('chat-send').click();
  await expect(p2.page.getByTestId('chat-messages')).toContainText('今晚投 2 号');

  await expect(p1.page.getByTestId('nominate-2')).toBeVisible();
  await p1.page.getByTestId('nominate-2').click();
  await expect(st.page.getByTestId('phase')).toHaveText('投票');

  await p1.page.getByTestId('vote').click();
  await expect(p1.page.getByTestId('vote')).toHaveText('已投 赞成');
  await p2.page.getByTestId('vote').click();
  await expect(p2.page.getByTestId('vote')).toHaveText('已投 赞成');

  await expect(st.page.getByTestId('nomination')).toContainText('票数 2');
  await st.page.getByTestId('resolve').click();
  await expect(st.page.getByTestId('phase')).toHaveText('提名');
  await st.page.getByTestId('advance').click();
  await expect(st.page.getByTestId('phase')).toHaveText('处决');
  await expect(st.page.getByTestId('seat-2')).toContainText('已死亡');
  // 复盘导出入口：脱敏版所有参与者可用，含真相版仅说书人。
  await expect(p1.page.getByTestId('review-export')).toBeVisible();
  await expect(st.page.getByTestId('review-export-reveal')).toBeVisible();

  for (const session of [st, p1, p2]) await session.context.close();
});

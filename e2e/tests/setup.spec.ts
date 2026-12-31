import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import pg from 'pg';

const ROOT = path.resolve(process.cwd(), '..');
const WEB_DIST = path.join(ROOT, 'apps/web/dist');
const DB_URL = process.env.DATABASE_URL ?? 'postgres://postgres:dev@127.0.0.1:55432/botc';

let dataDir: string;
let databaseName: string;
let port: number;
let child: ChildProcess | null = null;
let token = '';
let logs = '';

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

async function waitReady(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child?.exitCode !== null) {
      throw new Error(`setup 进程提前退出（${child?.exitCode}）：\n${logs}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // 还没监听，继续等。
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`等待 ${url} 超时：\n${logs}`);
}

async function dropDatabase(name: string): Promise<void> {
  const url = new URL(DB_URL);
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${name}"`);
  await client.end();
}

test.beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'botc-setup-e2e-'));
  databaseName = `botc_setup_${Date.now().toString(36)}`;
  port = await freePort();
  child = spawn(process.execPath, [path.join(ROOT, 'apps/api/dist/index.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      BOTC_DATA_DIR: dataDir,
      SETUP_PORT: String(port),
      // 安装/验收模式：允许通过 `IP:端口/setup` 打开，口令仍只认请求头。
      SETUP_HOST: '0.0.0.0',
      WEB_DIST,
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    logs += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    logs += chunk.toString();
  });
  await waitReady(`http://127.0.0.1:${port}/healthz`);
  token = (await readFile(path.join(dataDir, 'setup-token'), 'utf8')).trim();
});

test.afterAll(async () => {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  await dropDatabase(databaseName).catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
});

test('首次安装四步：口令 → 测试连接 → 建库迁移 → 管理员 → 完成（设计 §19）', async ({ page }) => {
  test.setTimeout(180_000);
  const base = `http://127.0.0.1:${port}`;
  await page.goto(`${base}/setup`);

  await expect(page.getByTestId('setup-token')).toBeVisible();
  await expect(page.getByText('首次安装', { exact: false }).first()).toBeVisible();

  // 口令只走 POST 头，不进 URL；错误文案统一，不区分"过期/错误"。
  await page.locator('input[type="password"]').fill('A'.repeat(52));
  await page.getByTestId('setup-token-submit').click();
  await expect(page.getByTestId('setup-token-error')).toContainText('口令不正确或已过期');

  await page.locator('input[type="password"]').fill(token);
  await page.getByTestId('setup-token-submit').click();
  await expect(page.getByTestId('setup-db')).toBeVisible();

  // 测试通过前不允许建库。
  const initButton = page.getByTestId('setup-db-init');
  await expect(initButton).toBeDisabled();

  const url = new URL(DB_URL);
  await page.getByTestId('setup-db-host').fill(url.hostname);
  await page.getByTestId('setup-db-port').fill(url.port || '5432');
  await page.getByTestId('setup-db-name').fill(databaseName);
  await page.getByTestId('setup-db-user').fill(decodeURIComponent(url.username));
  await page.getByTestId('setup-db-password').fill(decodeURIComponent(url.password));
  await page.getByTestId('setup-db-test').click();
  await expect(page.getByTestId('setup-db-ok')).toContainText('连接成功');
  await expect(page.getByTestId('setup-db-ok')).toContainText('数据库不存在');
  await expect(initButton).toBeEnabled();

  await initButton.click();
  await expect(page.getByTestId('setup-admin')).toBeVisible({ timeout: 90_000 });

  await page.getByTestId('setup-admin-nickname').fill('安装管理员');
  await page.getByTestId('setup-admin-username').fill('root_admin');
  await page.getByTestId('setup-admin-password').fill('correct-horse-9');
  await page.getByTestId('setup-admin-confirm').fill('correct-horse-9');
  await page.getByTestId('setup-admin-submit').click();

  await expect(page.getByTestId('setup-done')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('setup-done')).toContainText('安装完成');

  // finish 写 0600 配置并删除口令；进程随后退出，由 systemd 拉起正常模式。
  const configPath = path.join(dataDir, 'instance.json');
  const config = JSON.parse(await readFile(configPath, 'utf8')) as {
    databaseUrl: string;
    adminUserId: string;
  };
  expect(config.databaseUrl).toContain(databaseName);
  expect(config.adminUserId).toBeTruthy();
  expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  let tokenGone = false;
  try {
    await stat(path.join(dataDir, 'setup-token'));
  } catch {
    tokenGone = true;
  }
  expect(tokenGone).toBe(true);
});

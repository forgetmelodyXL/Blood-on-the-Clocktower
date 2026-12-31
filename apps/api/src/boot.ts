import {
  dataDirOf,
  instanceConfigPath,
  readInstanceConfig,
  type InstanceConfig,
} from './setup/instance';
import { SetupToken } from './setup/token';
import { buildSetupServer } from './setup/server';
import { createPool } from './db/pool';
import { runMigrations } from './db/migrate';
import { buildServer } from './server';

export type BootMode =
  | { kind: 'setup'; configPath: string; dataDir: string }
  | { kind: 'normal'; config: InstanceConfig | null }
  | { kind: 'config-error'; reason: string };

/**
 * 启动判据只有一条（§2.19.1）：`instance.json` 是否存在。
 * 本地开发（非 production）没有该文件时按 `DATABASE_URL` 起正常模式，
 * 保证 `pnpm dev` 与 e2e 不需要先跑安装向导；生产缺文件则进入 setup 模式。
 */
export async function resolveBootMode(env: NodeJS.ProcessEnv = process.env): Promise<BootMode> {
  const configPath = instanceConfigPath(env);
  let config: InstanceConfig | null;
  try {
    config = await readInstanceConfig(configPath);
  } catch (error) {
    return {
      kind: 'config-error',
      reason: `${configPath} 解析失败：${error instanceof Error ? error.message : '未知错误'}。请修复或删除该文件后重启。`,
    };
  }
  if (config) return { kind: 'normal', config };
  if (env.NODE_ENV === 'production' || env.BOTC_FORCE_SETUP === 'true') {
    return { kind: 'setup', configPath, dataDir: dataDirOf(env) };
  }
  return { kind: 'normal', config: null };
}

function banner(options: {
  configPath: string;
  token: string;
  tokenPath: string;
  host: string;
  port: number;
}): string {
  const line = '='.repeat(64);
  return [
    '',
    line,
    '  BOTC 首次安装（setup 模式）',
    line,
    `  未找到 ${options.configPath}`,
    `  只监听 ${options.host}:${options.port}，不连接数据库`,
    '',
    `  安装口令：${options.token}`,
    `  口令文件：${options.tokenPath}（0600）`,
    '  累计 3 次口令错误会退出进程，由 systemd 拉起后重新生成口令',
    `  请通过 HTTPS 或 SSH 隧道打开：http://${options.host === '0.0.0.0' ? '<主机IP>' : options.host}:${options.port}/setup`,
    line,
    '',
  ].join('\n');
}

export interface StartOptions {
  env?: NodeJS.ProcessEnv;
  exit?: (code: number) => void;
}

/**
 * setup 模式监听地址（§2.19）：默认只监听本机；安装/验收环境可用
 * `SETUP_HOST=0.0.0.0` 通过 `IP:端口/setup` 打开安装页。
 * 口令仍只认 `X-Setup-Token` 头，不随监听地址放宽。
 */
export function setupHostOf(env: NodeJS.ProcessEnv = process.env): string {
  return env.SETUP_HOST?.trim() || '127.0.0.1';
}

/** 进程入口（`index.ts` 只负责读环境文件后调用这里）。 */
export async function startServer(options: StartOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const mode = await resolveBootMode(env);

  if (mode.kind === 'config-error') {
    console.error(`[boot] ${mode.reason}`);
    exit(1);
    return;
  }

  if (mode.kind === 'setup') {
    const host = setupHostOf(env);
    const port = Number(env.SETUP_PORT ?? 8080);
    const token = await SetupToken.create({
      dataDir: mode.dataDir,
      onExhausted: () => {
        console.error('[setup] 安装口令累计 3 次校验失败，进程退出；重启后会生成新口令。');
        exit(1);
      },
    });
    console.log(
      banner({
        configPath: mode.configPath,
        token: token.reveal(),
        tokenPath: token.path,
        host,
        port,
      }),
    );
    const { app } = await buildSetupServer({ token, configPath: mode.configPath, exit });
    await app.listen({ host, port });
    const shutdown = async () => {
      await app.close();
      exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  const port = Number(env.PORT ?? 3000);
  const host = env.HOST ?? '0.0.0.0';
  const pool = createPool(mode.config?.databaseUrl);
  try {
    await runMigrations(pool);
    const { app } = await buildServer({ pool });
    await app.listen({ port, host });
    const testBots = env.ENABLE_TEST_BOTS === 'true';
    console.log(
      `[config] testBots=${testBots} (ENABLE_TEST_BOTS=${env.ENABLE_TEST_BOTS ?? '未设置'}, BOT_LATENCY=${env.BOT_LATENCY ?? '默认 500'})`,
    );
    if (!mode.config) {
      console.log(
        '[config] 未找到 instance.json：按 DATABASE_URL 以开发模式启动；生产环境请完成 /setup。',
      );
    }

    const shutdown = async () => {
      await app.close();
      await pool.end();
      exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error('API 启动失败', error);
    await pool.end().catch(() => undefined);
    exit(1);
  }
}

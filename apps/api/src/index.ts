import { loadEnvFile } from './env';
import { createPool } from './db/pool';
import { runMigrations } from './db/migrate';
import { buildServer } from './server';

await loadEnvFile();
const port = Number(process.env.PORT ?? 3000);
const pool = createPool();

try {
  await runMigrations(pool);
  const { app } = await buildServer({ pool });
  await app.listen({ port, host: '0.0.0.0' });
  // 自查用：把真正生效的开关打出来，避免「勾选框灰着却不知道原因」。
  const testBots = process.env.ENABLE_TEST_BOTS === 'true';
  console.log(
    `[config] testBots=${testBots} (ENABLE_TEST_BOTS=${process.env.ENABLE_TEST_BOTS ?? '未设置'}, BOT_LATENCY=${process.env.BOT_LATENCY ?? '默认 500'})`,
  );

  const shutdown = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (error) {
  console.error('API 启动失败', error);
  await pool.end().catch(() => undefined);
  process.exit(1);
}

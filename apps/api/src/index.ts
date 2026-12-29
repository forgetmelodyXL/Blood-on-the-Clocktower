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

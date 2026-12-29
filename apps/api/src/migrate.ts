import { createPool } from './db/pool';
import { runMigrations } from './db/migrate';

const pool = createPool();
try {
  const applied = await runMigrations(pool);
  console.log(applied.length > 0 ? `已应用迁移: ${applied.join(', ')}` : '数据库已是最新');
} catch (error) {
  console.error('迁移失败', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}

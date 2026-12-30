import { cp } from 'node:fs/promises';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/migrate.ts',
    'src/cli/reset-password.ts',
    'src/cli/finalize-accounts.ts',
  ],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/^@botc\//],
  // SQL 迁移随构建产物一起进镜像，`dist/migrations` 由 migrate.ts 直接读取。
  onSuccess: async () => {
    await cp('migrations', 'dist/migrations', { recursive: true });
  },
});

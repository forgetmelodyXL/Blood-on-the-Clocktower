import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 覆盖率口径包含投影基线用例：`project.ts` 的越权白名单由 projection 门守卫，
    // 但领域层覆盖率必须把它算进去，否则新增投影字段会把整体数字稀释掉。
    include: ['tests/unit/**/*.test.ts', 'tests/projection/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts', 'src/types.ts'],
      reporter: ['text', 'json-summary'],
      thresholds: { lines: 80, functions: 80, branches: 75, statements: 80 },
    },
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/**/*.test.ts', 'examples/cashback/**/*.test.ts', 'examples/trace-run-*/**/*.test.ts'] },
});

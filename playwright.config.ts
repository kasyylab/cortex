import { defineConfig } from '@playwright/test';

/** Electron end-to-end tests (run `npm run build` first; `npm run test:e2e` does both). */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: process.env['CORTEX_E2E_OUTPUT'] ?? 'test-results',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});

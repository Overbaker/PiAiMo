// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const localOptionsPath = process.env.AIMO_BROWSER_OPTIONS ?? resolve('.aimo-build/browser-libs/launch-options.json');
const localOptions = existsSync(localOptionsPath) ? JSON.parse(readFileSync(localOptionsPath, 'utf8')) : {};
const port = Number(process.env.AIMO_E2E_PORT ?? 38173);

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  // The shard runner executes this fixture under its dedicated server/config after the general shards.
  ...(process.env.AIMO_E2E_SKIP_PDF_CONSTRAINTS === '1' ? { testIgnore: '**/design-canvas-pdf-constraints.spec.ts' } : {}),
  timeout: 45_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  outputDir: '.aimo-build/e2e-results',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    headless: true,
    launchOptions: { ...localOptions, env: { ...process.env, ...localOptions.env }, args: ['--disable-dev-shm-usage'] },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node --import tsx tests/e2e/server.ts',
    url: `http://127.0.0.1:${port}`,
    timeout: 30_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
});

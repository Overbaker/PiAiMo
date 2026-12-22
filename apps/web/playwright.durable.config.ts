// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config.js';

export default defineConfig({
  ...base,
  testDir: '../../tests/e2e',
  testMatch: 'durable-conversation.spec.ts',
  webServer: {
    command: 'node --import tsx test/durable-static-server.ts',
    cwd: import.meta.dirname,
    url: `http://127.0.0.1:${process.env.AIMO_E2E_PORT ?? 38173}`,
    reuseExistingServer: false,
    timeout: 10000,
  },
});

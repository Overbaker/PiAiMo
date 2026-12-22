// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config.js';
process.env.AIMO_DEVICE_E2E = '1';
const port = Number(process.env.AIMO_E2E_PORT ?? 38175);
export default defineConfig({ ...base, testDir: '.', testMatch: 'local-draft-device.spec.ts', outputDir: '../../.aimo-build/local-draft-device-e2e-results', use: { ...base.use, ignoreHTTPSErrors: true, baseURL: `https://127.0.0.1:${port}` }, webServer: { command: 'node --import tsx tests/e2e/local-draft-device-server.ts', cwd: process.cwd(), url: `https://127.0.0.1:${port}`, timeout: 30_000, reuseExistingServer: false, ignoreHTTPSErrors: true, gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 } } });

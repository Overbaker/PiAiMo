// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';
import base from './playwright.config.js';

export default defineConfig({ ...base, metadata: { ...base.metadata, canvasFast: true }, testMatch: '**/design-canvas-ai-edit.spec.ts', testIgnore: [],
  webServer: { ...(base.webServer as Exclude<PlaywrightTestConfig['webServer'], unknown[]>), env: { AIMO_E2E_CANVAS_FAST: '1' } } });

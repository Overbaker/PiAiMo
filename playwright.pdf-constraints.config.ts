import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';
import base from './playwright.config.js';

export default defineConfig({ ...base, testMatch: '**/design-canvas-pdf-constraints.spec.ts', testIgnore: [], webServer: { ...(base.webServer as Exclude<PlaywrightTestConfig['webServer'], unknown[]>), env: { AIMO_E2E_PDF_CONSTRAINTS: '1' } } });

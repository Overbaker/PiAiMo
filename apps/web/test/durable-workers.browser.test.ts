// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { join } from 'node:path';

test('browser: worker projection renders, stop posts the task identity and shows the settled result', { timeout: 15000, skip: process.env.AIMO_SKIP_PLAYWRIGHT === '1' }, async () => {
  const bundle = await build({ stdin: { contents: `
    import { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { DurableWorkerTasks } from './src/design-canvas/durable-workers.ts';
    import { ApiClient } from './src/api.ts';
    const api = new ApiClient(); api.session = { csrfToken: 'fixture-csrf' };
    const controller = { api };

    createRoot(document.getElementById('root')).render(h(DurableWorkerTasks, { controller, conversationId: 'conversation-1', runId: 'run-1' }));`, resolveDir: join(import.meta.dirname, '..'), loader: 'ts' }, bundle: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ locale: 'en-US' }); let stopped = false, stopBody: unknown;
    await page.route('http://worker-test.local/**', async route => {
      if (route.request().url().endsWith('/worker-tasks')) {
        await route.fulfill({ json: stopped ? { tasks: [], results: { '42': { runId: 'run-1', purpose: 'Geometry package', state: 'aborted' } } }
          : { tasks: [{ id: 42, kind: 'aimo.worker', runId: 'run-1', purpose: 'Geometry package', abortRequested: false, state: { status: 'running', phase: 'wait' } }], results: {} } });
      } else if (route.request().url().endsWith('/workers/control')) {
        assert.equal(route.request().headers()['x-csrf-token'], 'fixture-csrf'); stopBody = route.request().postDataJSON(); stopped = true;
        await route.fulfill({ json: { tasks: [], nextCursor: 0, pending: [] } });
      } else await route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    });
    await page.goto('http://worker-test.local/'); await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    await page.getByTestId('durable-worker-tasks').waitFor();
    assert.match(await page.getByTestId('durable-worker-tasks').innerText(), /Geometry package.*Running/s);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByText('· Stopped', { exact: true }).waitFor();
    assert.deepEqual(stopBody, { action: 'cancel', taskIds: ['42'] });
  } finally { await browser.close(); }
});

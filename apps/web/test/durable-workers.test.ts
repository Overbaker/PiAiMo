// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import { ApiClient } from '../src/api.js';
import { TaskCardLog } from '../src/design-canvas/task-card.js';
import { DurableWorkerTasks } from '../src/design-canvas/durable-workers.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import type { Run } from '@aimo/contracts/web';
import { readWorkerTasks } from '../src/design-canvas/durable-workers.js';

test('workers projection uses the published ApiClient operation and forwards conversation identity and abort signal', async () => {
  const abort = new AbortController(), value = { tasks: [], results: {} }, api = new ApiClient();
  let request: unknown;
  api.request = async <T>(operation, options) => { request = { operation, options }; return value as T; };
  assert.deepEqual(await readWorkerTasks(api, 'conversation/id', abort.signal), value);
  assert.deepEqual(request, { operation: 'getConversationWorkerTasks', options: { params: { id: 'conversation/id' }, signal: abort.signal } });
});
test('workers projection propagates API refusals', async () => {
  const api = new ApiClient(); api.request = async () => { throw new Error('denied'); };
  await assert.rejects(readWorkerTasks(api, 'id'), /denied/);
});


test('Durable task logs show only Durable tasks even when the run retains legacy worker summaries', () => {
  const controller = new DesignCanvasController(new ApiClient(), 'project', 'board');
  controller.state.conversationViews = {};
  controller.featureEnabled = feature => feature === 'workers';
  const run = { runId: 'run', conversationId: 'conversation', phase: 'terminal', outcome: 'succeeded', acceptedAt: '', frozenInput: { intent: 'test' },
    artifactRefs: [], workerTasks: [{ taskId: 'legacy', purpose: 'Legacy package', requestedModel: { provider: 'test', id: 'model' }, resolvedModel: { provider: 'test', id: 'model' }, modelVerification: 'unverified', state: 'succeeded', tier: 'fast', usage: { input: 1, cacheRead: 0, output: 0, cost: 0 } }] } as unknown as Run;
  try {
    for (const runtime of ['durable-1', 'legacy-pi'] as const) {
      controller.state.conversationViews.conversation = { conversationId: 'conversation', cursor: 0, metadataCursor: 0, executions: {}, runtime };
      let body: ReturnType<typeof TaskCardLog> | undefined;
      function Probe() { body = TaskCardLog({ controller, run, devices: [], decisions: [] }); return null; }
      renderToStaticMarkup(createElement(Probe));
      assert.ok(body);
      const children = body.props.children.flat().filter(Boolean);
      assert.equal(children.some(child => child.type === DurableWorkerTasks), runtime === 'durable-1');
      assert.equal(children.some(child => child.type === 'ul' && child.props['aria-label'] === '子任务'), runtime !== 'durable-1');
    }
  } finally { controller.dispose(); }
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectFastCanvasJobs, type FastCanvasJobIndex } from '../src/durable/fast-canvas-job-index.js';

for (const history of [100, 1000]) test(`busy lookup reads zero historical tasks with ${history} receipts, including after restart`, async () => {
  const jobs: FastCanvasJobIndex = { requests: Object.fromEntries(Array.from({ length: history }, (_, index) => [`user:${index}`, { taskId: index + 1, terminal: true }])), active: {} };
  let reads = 0;
  const read = async () => { reads++; return 'terminal' as const; };
  assert.equal((await inspectFastCanvasJobs(jobs, new Set(), read)).busy, false);
  assert.equal((await inspectFastCanvasJobs(structuredClone(jobs), new Set(), read)).busy, false);
  assert.equal(reads, 0);
  jobs.requests['user:active'] = { taskId: history + 1 }; jobs.active!['user:active'] = history + 1;
  assert.equal((await inspectFastCanvasJobs(jobs, new Set(), async id => { reads++; assert.equal(id, history + 1); return 'live'; })).busy, true);
  assert.equal(reads, 1);
});

test('legacy index rebuild skips known terminal/delivered entries and reconciles only unknown tasks', async () => {
  const jobs: FastCanvasJobIndex = { requests: { done: { taskId: 1, terminal: true }, delivered: { taskId: 2, delivered: true }, unknown: { taskId: 3 } } };
  const reads: number[] = [];
  const result = await inspectFastCanvasJobs(jobs, new Set(), async id => { reads.push(id); return 'terminal'; });
  assert.deepEqual(reads, [3]); assert.equal(result.busy, false); assert.equal(result.rebuild, true);
  assert.deepEqual(result.terminal, ['done', 'delivered', 'unknown']);
  jobs.active = result.active;
  result.terminal.forEach(key => { jobs.requests[key]!.terminal = true; });
  await inspectFastCanvasJobs(jobs, new Set(), async id => { reads.push(id); return 'terminal'; });
  assert.deepEqual(reads, [3]); assert.equal(Object.keys(jobs.requests).length, 3);
});

test('terminal commit cache avoids redundant reads and missing task evidence remains busy', async () => {
  const jobs: FastCanvasJobIndex = { requests: { ended: { taskId: 1 }, missing: { taskId: 2 } }, active: { ended: 1, missing: 2 } };
  const reads: number[] = [];
  const result = await inspectFastCanvasJobs(jobs, new Set([1]), async id => { reads.push(id); return 'missing'; });
  assert.deepEqual(reads, [2]); assert.equal(result.busy, true); assert.deepEqual(result.terminal, ['ended']);
  assert.deepEqual(result.active, { missing: 2 });
});

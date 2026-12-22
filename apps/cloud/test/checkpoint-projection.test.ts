// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { projectEntry } from '@aimo/durable-host';
import { mapProjectionRun } from '../src/durable/projection-run-ids.js';
import { assertContract } from '@aimo/contracts';

test('actual checkpoint projection maps durable task identity to public run and preserves artifact attachment', () => {
  const conversationId = 'conversation', runId = 'public-run', taskId = '42';
  const artifactRef = { artifactId: 'file', version: 1 };
  const entries = projectEntry(conversationId, { id: 1, conversationId: 7, kind: 'aimo.checkpoint',
    data: { deliveryId: 'batch', taskId, summary: 'First verified module', deliverables: [{ artifactRef }] } } as never,
    {} as never, undefined, '2026-10-21T00:01:00.000Z');
  const records = new Map<string, unknown>([['durable_task_run:42', runId], ['run:' + runId, { run: { conversationId } }]]);
  const store = { get: <T>(bucket: string, key: string) => records.get(bucket + ':' + key) as T | undefined };
  const projected = mapProjectionRun(store, conversationId, entries[0]!);
  assert.equal(projected!.runId, runId);
  assert.equal(projected!.type, 'message.completed');
  if (projected!.type !== 'message.completed') throw new Error('Missing message');
  assert.equal(projected!.payload.runId, runId);
  assert.deepEqual(projected!.payload.artifactRefs, [artifactRef]);
  assertContract('Message', projected!.payload);
});

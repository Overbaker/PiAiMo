// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Conversation, MessageDeltaEvent, ProductEvent } from '@aimo/contracts/events';
import { closableTransfers, EventProjection, runLabel } from '../src/events.js';
import { routeUrl } from '../src/api.js';

const snapshot: Conversation = { conversationId: 'conversation.one', projectId: 'project.one', title: 'Design', createdAt: '2026-09-05T12:00:00.000Z', updatedAt: '2026-09-05T12:00:00.000Z', messages: [], currentRun: null, eventCursor: 10 };
const delta: MessageDeltaEvent = { schemaVersion: 'aimo/events/v1', eventId: 'event.11', conversationId: 'conversation.one', runId: 'run.one', sequence: 11, type: 'message.delta', occurredAt: '2026-09-05T12:00:01.000Z', payload: { messageId: 'message.one', delta: '你好', offset: 0 } };

test('event replay deduplicates by cursor and event ID without appending a repeated text delta', () => {
  const projection = new EventProjection(snapshot);
  assert.equal(projection.accept(delta), 'applied'); assert.equal(projection.accept(delta), 'duplicate'); assert.equal(projection.messages[0]?.text, '你好');
  assert.equal(projection.accept({ ...delta, eventId: 'replayed.event', sequence: 12 }), 'applied'); assert.equal(projection.messages[0]?.text, '你好');
});

test('event or message fragment gaps require authoritative resynchronization', () => {
  const projection = new EventProjection(snapshot);
  assert.equal(projection.accept({ ...delta, sequence: 12 }), 'resync'); assert.equal(projection.cursor, 10);
  assert.equal(projection.accept({ ...delta, payload: { ...delta.payload, offset: 5 } }), 'resync'); assert.equal(projection.cursor, 10);
});

test('message completed replaces its own partial projection without duplicating the message', () => {
  const projection = new EventProjection(snapshot); projection.accept(delta);
  const completed: ProductEvent = { ...delta, eventId: 'event.12', sequence: 12, type: 'message.completed', payload: { messageId: 'message.one', runId: 'run.one', role: 'assistant', text: '你好，设计师。', artifactRefs: [], createdAt: delta.occurredAt } };
  assert.equal(projection.accept(completed), 'applied'); assert.equal(projection.messages.length, 1); assert.equal(projection.messages[0]?.text, '你好，设计师。');
});

test('status language separates cancellation intent, unknown execution and closed tracking', () => {
  assert.equal(runLabel({ phase: 'accepted', outcome: null }), '已受理'); assert.equal(runLabel({ phase: 'cancelling', outcome: null }), '取消处理中');
  assert.equal(runLabel({ phase: 'recovery_required', outcome: null }), '执行结果待核查'); assert.equal(runLabel({ phase: 'terminal', outcome: 'abandoned' }), '已关闭跟踪');
});

test('API route construction uses the frozen registry and escapes path and query values', () => {
  assert.equal(routeUrl('submitRun', { id: 'conversation.one' }), '/api/v1/conversations/conversation.one/runs');
  assert.equal(routeUrl('getArtifact', { id: 'artifact/a' }, { version: 2 }), '/api/v1/artifacts/artifact%2Fa?version=2');
  assert.throws(() => routeUrl('getArtifact'));
});

test('only a transfer that is established as broken is offered for closing', () => {
  const execution = (over: Record<string, unknown> = {}) => ({
    executionId: 'execution.one', revision: 6, dispatchState: 'terminal', cancelState: 'none',
    outcome: 'succeeded', resultCompleteness: 'incomplete',
    targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [],
    error: { code: 'artifact_upload_failed', category: 'storage', message: 'Output upload failed (HTTP 500).', retryPolicy: 'reconcile_first', traceId: 'trace.one' },
    ...over,
  });
  const asRun = (phase: string, executionSummaries: unknown[]) => ({ phase, executionSummaries } as unknown as Parameters<typeof closableTransfers>[0]);

  // The 2026-09-14 shape: host outcome known, outputs missing, failure recorded.
  assert.equal(closableTransfers(asRun('recovery_required', [execution()])).length, 1);
  assert.equal(closableTransfers(asRun('interrupted', [execution()])).length, 1);

  // An unknown outcome belongs to reconciliation, not to writing off a transfer.
  assert.equal(closableTransfers(asRun('recovery_required', [execution({ outcome: 'unknown' })])).length, 0);
  assert.equal(closableTransfers(asRun('recovery_required', [execution({ resultCompleteness: 'complete' })])).length, 0);
  assert.equal(closableTransfers(asRun('recovery_required', [execution({ error: undefined })])).length, 0);
  // Already written off: the action must not be offered twice.
  assert.equal(closableTransfers(asRun('recovery_required', [execution({ transferClosed: { closedAt: 'x', errorCode: 'artifact_upload_failed', attempts: 2, missingOutputs: [] } })])).length, 0);
  // A running or finished task is not where this decision belongs.
  assert.equal(closableTransfers(asRun('running', [execution()])).length, 0);
  assert.equal(closableTransfers(asRun('terminal', [execution()])).length, 0);
  assert.equal(closableTransfers(null).length, 0);
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContract, assertResponse } from '../src/index.js';
import type { ExecutionNotice, ProductEvent } from '../src/index.js';

const executionId = '8c8d19f0-0000-4000-8000-000000000011', runId = '8c8d19f0-0000-4000-8000-000000000012';
const target = { kind: 'host_selector', deviceId: '8c8d19f0-0000-4000-8000-000000000013', hostInstanceId: '8c8d19f0-0000-4000-8000-000000000014', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '8c8d19f0-0000-4000-8000-000000000015' } as const;
const notice: ExecutionNotice = { executionId, runId, target, kind: 'failed', headline: '脚本执行失败，已在 wall.3dm 新增 3 个对象', revision: 0, createdAt: '2026-09-25T00:00:00Z',
  effects: { createdCount: 3, deletedCount: 0, createdIds: [], deletedIds: [], createdIdsTruncated: true, deletedIdsTruncated: false }, actions: [{ action: 'view_changes', label: '查看变化' }] };

test('execution notices: effects are optional (unobserved), actions are closed, and the event carries run and execution identity', () => {
  assertContract('ExecutionNotice', notice);
  const { effects: _effects, ...unobserved } = notice;
  assertContract('ExecutionNotice', { ...unobserved, kind: 'unknown', actions: [] });
  assert.throws(() => assertContract('ExecutionNotice', { ...notice, actions: [{ action: 'answer_question', label: '回答' }] }));
  // Generic Document.Undo cannot prove whose undo record it removes; no automated undo until a host proves identity.
  assert.throws(() => assertContract('ExecutionNotice', { ...notice, actions: [{ action: 'undo_execution', label: '撤销这次执行' }] }));
  assert.throws(() => assertContract('ExecutionNoticeActionRequest', { action: 'undo_execution', clientRequestId: '8c8d19f0-0000-4000-8000-00000000001a' }));
  assert.throws(() => assertContract('ExecutionNotice', { ...notice, kind: 'requires_user' }));
  assertContract('ExecutionNotice', { ...notice, actionResults: [{ action: 'view_changes', clientRequestId: '8c8d19f0-0000-4000-8000-000000000016', state: 'unknown', modelDelivery: 'undelivered', message: '服务重启，这次操作的结果未知', actionExecutionId: '8c8d19f0-0000-4000-8000-000000000017', requestedAt: '2026-09-25T00:00:01Z', completedAt: '2026-09-25T00:00:02Z' }] });
  const event = { schemaVersion: 'aimo/events/v1', eventId: '8c8d19f0-0000-4000-8000-000000000018', conversationId: '8c8d19f0-0000-4000-8000-000000000019', runId, executionId, sequence: 4, type: 'execution.notice', occurredAt: '2026-09-25T00:00:00Z', payload: notice };
  assertContract<ProductEvent>('ProductEvent', event);
  assert.equal(assertResponse<ProductEvent>('ProductEvent', event).type, 'execution.notice');
  const { executionId: _missing, ...anonymous } = event;
  assert.throws(() => assertContract('ProductEvent', anonymous));
  assertContract('ExecutionNoticeActionRequest', { action: 'view_changes', clientRequestId: '8c8d19f0-0000-4000-8000-00000000001a' });
});

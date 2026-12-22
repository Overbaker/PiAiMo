// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/index.js';

test('host-process replacement reason is query-side evidence, not a new execution outcome', () => {
  const payload = { executionId: 'execution', routerRunId: '00000000-0000-4000-8000-000000000001', revision: 1, dispatchState: 'dispatch_intent', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] };
  const envelope = { schemaVersion: 'aimo/v1', kind: 'execution.snapshot', commandId: 'query', connectionEpoch: 'epoch', sentAt: new Date().toISOString(), payload, originalActivity: 'not_running', originalActivityReason: 'host_process_replaced' };
  assertContract('DeviceEnvelope', envelope);
  assert.throws(() => assertContract('DeviceEnvelope', { ...envelope, originalActivity: 'running' }));
  assert.throws(() => assertContract('DeviceEnvelope', { ...envelope, originalActivity: undefined }));
  assert.throws(() => assertContract('DeviceEnvelope', { ...envelope, originalActivityReason: 'deadline_elapsed' }));
  assert.throws(() => assertContract('ExecutionSnapshot', { ...payload, originalActivityReason: 'host_process_replaced' }));
});

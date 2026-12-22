// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContract, assertResponse } from '../src/index.js';

const target = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-222222222222' };
const notice = { executionId: 'execution', runId: 'run', target, kind: 'failed', headline: 'Legacy headline', actions: [], revision: 0, createdAt: '2026-10-13T00:00:00Z' };
const result = { action: 'view_changes', clientRequestId: 'request', state: 'failed', message: 'Legacy result', requestedAt: notice.createdAt };
const receipt = { actionId: 'action', executionId: 'execution', action: 'view_restore', operation: { name: 'prepare_viewport', version: '1.0.0' }, sourceTarget: target, observation: { deviceId: 'device', observedAt: notice.createdAt, completeness: 'complete', targets: [] }, artifactRefs: [], message: 'Legacy receipt' };
const facts = { subject: 'script', timedOut: true, changeState: 'observed', documentName: 'wall.3dm', createdCount: 1, deletedCount: 2, modifiedCount: 3, remedy: 'undo' };

test('legacy notice, action result and restore receipt payloads remain valid without copy fields', () => {
  for (const [name, value] of [['ExecutionNotice', notice], ['ExecutionNoticeActionResult', result], ['CanvasDocumentActionReceipt', receipt]] as const) {
    assertContract(name, value);
    assertResponse(name, value);
  }
});

test('all additive notice variants and restoration counts validate without closing the code vocabulary', () => {
  for (const messageCode of ['execution_failed_unchanged', 'execution_rolled_back', 'execution_changes_unobserved', 'execution_changes_uncounted', 'execution_changes_observed', 'future_notice_code']) {
    const value = { ...notice, messageCode, headlineFacts: facts };
    assertContract('ExecutionNotice', value);
    assert.equal(assertResponse('ExecutionNotice', value), value);
  }
  for (const messageCode of ['notice_view_changes_failed', 'notice_action_not_dispatched_after_restart', 'future_action_code']) {
    const value = { ...result, messageCode, errorCode: 'HostRefused' };
    assertContract('ExecutionNoticeActionResult', value);
    assertResponse('ExecutionNoticeActionResult', value);
    assertResponse('ExecutionNotice', { ...notice, actionResults: [value] });
  }
  for (const messageCode of ['view_restore_completed', 'future_restore_code']) {
    const value = { ...receipt, messageCode, restoreCounts: { selected: 2, missing: 1 } };
    assertContract('CanvasDocumentActionReceipt', value);
    assertResponse('CanvasDocumentActionReceipt', value);
  }
});

test('copy facts are typed and bounded; malformed facts do not weaken existing required fields', () => {
  for (const extra of [{ subject: 'future_subject' }, { timedOut: 'yes' }, { createdCount: -1 }, { modifiedCount: 0.5 }, { documentName: 'x'.repeat(121) }]) {
    assert.throws(() => assertContract('ExecutionNotice', { ...notice, headlineFacts: { ...facts, ...extra } }));
  }
  assert.throws(() => assertResponse('ExecutionNotice', { ...notice, kind: 'future_kind', messageCode: 'future_code' }));
  assert.throws(() => assertContract('ExecutionNoticeActionResult', { ...result, errorCode: 'x'.repeat(513) }));
  assert.throws(() => assertContract('CanvasDocumentActionReceipt', { ...receipt, restoreCounts: { selected: 1, missing: -1 } }));
  assert.throws(() => assertResponse('CanvasDocumentActionReceipt', { ...receipt, restoreCounts: { selected: 1 } }));
});

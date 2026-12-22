// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanvasDocumentActionReceipt, ExecutionNotice, ExecutionNoticeActionResult } from '@aimo/contracts/web';

Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const base = { kind: 'failed', headline: 'Verbatim server headline' } as ExecutionNotice;
const facts: NonNullable<ExecutionNotice['headlineFacts']> = { subject: 'script', timedOut: true, changeState: 'observed', documentName: 'wall.3dm', createdCount: 1, deletedCount: 2, modifiedCount: 3, remedy: 'undo' };

test('the existing notice renderer maps every headline code using all structured facts', async () => {
  const { noticeHeadlineText } = await import('../src/design-canvas/execution-notices.js');
  for (const [messageCode, headlineFacts] of [
    ['execution_failed_unchanged', { ...facts, changeState: 'unchanged' }],
    ['execution_rolled_back', { ...facts, remedy: 'rolled_back' }],
    ['execution_changes_unobserved', { ...facts, changeState: 'unobserved' }],
    ['execution_changes_uncounted', { ...facts, changeState: 'uncounted' }],
    ['execution_changes_observed', facts],
  ] as const) {
    const line = noticeHeadlineText({ ...base, messageCode, headlineFacts });
    assert.notEqual(line, base.headline); assert.doesNotMatch(line, /\p{Script=Han}/u);
  }
  const observed = noticeHeadlineText({ ...base, messageCode: 'execution_changes_observed', headlineFacts: facts });
  assert.match(observed, /script timed out/); assert.match(observed, /wall\.3dm/);
  assert.match(observed, /1 object was added, 2 objects were deleted, 3 objects were modified/); assert.match(observed, /Ctrl\+Z/);
  const unexpected = noticeHeadlineText({ ...base, kind: 'unexpected_effects', messageCode: 'execution_changes_observed', headlineFacts: { ...facts, subject: 'operation', remedy: 'check' } });
  assert.match(unexpected, /read-only operation/); assert.match(unexpected, /check these changes in Rhino/);
});

test('unknown/missing codes and incomplete headline facts keep the verbatim server fallback', async () => {
  const { noticeHeadlineText } = await import('../src/design-canvas/execution-notices.js');
  for (const extra of [
    {}, { messageCode: 'future_code', headlineFacts: facts }, { messageCode: 'execution_changes_observed' },
    { messageCode: 'execution_changes_observed', headlineFacts: { ...facts, createdCount: undefined } },
    { messageCode: 'execution_changes_observed', headlineFacts: { ...facts, remedy: undefined } },
    { messageCode: 'execution_changes_observed', headlineFacts: { ...facts, changeState: 'unconfirmed' as const } },
    { messageCode: 'execution_rolled_back', headlineFacts: facts },
  ]) assert.equal(noticeHeadlineText({ ...base, ...extra }), base.headline);
  assert.equal(noticeHeadlineText({ ...base, kind: 'unknown', messageCode: 'future_code' }), base.headline);
});

test('selection failure and restart codes render in English, preserving opaque host codes', async () => {
  const { noticeResultMessage } = await import('../src/design-canvas/execution-notices.js');
  const result = { action: 'view_changes', state: 'failed', message: 'Verbatim result' } as ExecutionNoticeActionResult;
  assert.equal(noticeResultMessage({ ...result, messageCode: 'notice_view_changes_failed' }), 'Objects could not be selected');
  assert.equal(noticeResultMessage({ ...result, messageCode: 'notice_view_changes_failed', errorCode: 'HostRefused' }), 'Objects could not be selected: HostRefused');
  assert.equal(noticeResultMessage({ ...result, messageCode: 'notice_view_changes_failed', errorCode: '' }), 'Objects could not be selected: ');
  assert.equal(noticeResultMessage({ ...result, messageCode: 'notice_action_not_dispatched_after_restart' }), 'This action was not run before the service restarted');
  assert.equal(noticeResultMessage(result), result.message);
  for (const state of ['failed', 'running', 'succeeded', 'unknown'] as const) assert.equal(noticeResultMessage({ ...result, state, messageCode: 'future_code' }), result.message);
});

test('restore counts cover receipts without detailed restore facts and retain legacy/future fallbacks', async () => {
  const { restoreMessage, documentActionMessage } = await import('../src/design-canvas/view-capture.js');
  const receipt = { action: 'view_restore', message: 'Verbatim restore receipt' } as CanvasDocumentActionReceipt;
  const withCounts = { ...receipt, messageCode: 'view_restore_completed', restoreCounts: { selected: 2, missing: 1 } };
  assert.equal(restoreMessage(withCounts), 'View restored in Rhino with 2 objects selected; 1 object selected in the capture no longer exists');
  assert.equal(documentActionMessage(withCounts), restoreMessage(withCounts));
  assert.equal(restoreMessage({ ...withCounts, restoreCounts: { selected: 0, missing: 0 } }), 'View restored in Rhino with 0 objects selected');
  assert.equal(restoreMessage({ ...receipt, restore: { selected: 2, missing: ['deleted'] } }), restoreMessage(withCounts));
  assert.equal(restoreMessage(receipt), receipt.message);
  assert.equal(restoreMessage({ ...receipt, messageCode: 'view_restore_completed' }), receipt.message);
  assert.equal(restoreMessage({ ...receipt, restoreCounts: { selected: 2, missing: 1 } }), receipt.message);
  assert.equal(restoreMessage({ ...withCounts, messageCode: 'future_code', restore: { selected: 2, missing: ['deleted'] } }), receipt.message);
});

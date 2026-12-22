// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { RunIntent } from '@aimo/contracts';
import { defaultApprovalMode, resolveApprovalMode, approvalModeOf, freezeApprovalMode } from '../src/approval-mode.js';

test('environment fallback defaults to ask and accepts only the configured modes', () => {
  for (const [setting, expected] of [[undefined, 'ask'], ['ask', 'ask'], ['yolo', 'yolo'], ['YOLO', 'ask'], ['', 'ask']] as const) {
    assert.equal(defaultApprovalMode(setting === undefined ? {} : { AIMO_DEFAULT_APPROVAL_MODE: setting }), expected);
  }
});

test('legacy resolution uses the environment only without an explicit project or intent setting; frozen runs stay fixed', () => {
  const previous = process.env.AIMO_DEFAULT_APPROVAL_MODE;
  try {
    process.env.AIMO_DEFAULT_APPROVAL_MODE = 'yolo';
    const intent = {} as RunIntent;
    assert.deepEqual(resolveApprovalMode(intent, undefined), { approvalMode: 'yolo', approvalResolution: { source: 'default', projectSettingsRevision: 0 } });
    assert.equal(resolveApprovalMode(intent, { approvalMode: 'ask', revision: 0 }).approvalMode, 'ask');
    assert.equal(resolveApprovalMode({ ...intent, approvalMode: 'ask' }, { approvalMode: 'yolo', revision: 4 }).approvalMode, 'ask');
    const frozen = freezeApprovalMode({ approvalMode: 'yolo' as const });
    process.env.AIMO_DEFAULT_APPROVAL_MODE = 'ask';
    assert.equal(resolveApprovalMode(intent, { approvalMode: 'yolo', revision: 4 }).approvalMode, 'yolo');
    assert.equal(approvalModeOf(frozen), 'yolo'); assert.equal(approvalModeOf(undefined), 'ask');
  } finally {
    if (previous === undefined) delete process.env.AIMO_DEFAULT_APPROVAL_MODE;
    else process.env.AIMO_DEFAULT_APPROVAL_MODE = previous;
  }
});

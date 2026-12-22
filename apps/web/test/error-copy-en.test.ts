// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

// The locale is fixed when i18n loads, so this file sets an English browser before importing anything that uses it.
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

test('error copy and recovery lines follow an English browser instead of leaking Chinese', async () => {
  const { errorCopy, actionErrorCopy } = await import('../src/design-canvas/error-copy.js');
  const { recoveryText } = await import('../src/design-canvas/target-recovery-text.js');
  for (const code of ['target_not_observed', 'target_recovery_pending', 'blocker_unverified', 'completion_unverified', 'model_response_incomplete', 'device_offline']) {
    const copy = errorCopy(code, '服务端原文');
    assert.doesNotMatch(copy.line + copy.action, /\p{Script=Han}/u, code);
  }
  assert.equal(errorCopy('future_code', 'A new error').line, 'A new error');
  assert.doesNotMatch(actionErrorCopy(undefined).line, /\p{Script=Han}/u);
  for (const line of [recoveryText.rhinoOutputUnavailable(), recoveryText.samePathReopened(), recoveryText.continue()]) assert.doesNotMatch(line, /\p{Script=Han}/u);
});

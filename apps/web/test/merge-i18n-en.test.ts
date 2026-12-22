// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

// Exercise the production fallback independently of the suite's Chinese preload.
Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
const { locale } = await import('../src/i18n.js');
const { controllerFeatureText, controllerFeatureTextByLocale } = await import('../src/design-canvas/controller-feature.text.js');
const { workflowRunModelText, workflowRunModelTextByLocale } = await import('../src/design-canvas/workflow-run-model.text.js');

test('merged conversation and workflow copy uses English by default and keeps Chinese available', () => {
  assert.equal(locale, 'en');
  assert.equal(controllerFeatureText, controllerFeatureTextByLocale.en);
  assert.equal(workflowRunModelText, workflowRunModelTextByLocale.en);
  for (const line of [controllerFeatureText.conversationUnavailable, controllerFeatureText.extensionNotSelected('workers'), controllerFeatureText.workflowsNotSelected, workflowRunModelText.durableDag, workflowRunModelText.adaptiveWorkers]) {
    assert.doesNotMatch(line, /\p{Script=Han}/u);
  }
  assert.match(workflowRunModelText.durableDag, /same document run sequentially/);
  assert.match(workflowRunModelTextByLocale.zh.durableDag, /同一文档的写入依次执行/);
  assert.match(controllerFeatureTextByLocale.zh.conversationUnavailable, /此会话不可用/);
});

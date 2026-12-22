// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

// Copy tables resolve the locale at import time.
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const samples: Record<string, unknown[]> = {
  'advisory-reviews.obligationLabel': ['Sample', 'Sample'],
  'advisory-reviews.reasonLabel': ['Sample'],
  'artifact-viewer.bytes': [2],
  'artifact-viewer.contentHash': ['Sample'],
  'artifact-viewer.defaultValueLabel': [2],
  'artifact-viewer.enumOptionsLabel': [2],
  'artifact-viewer.indexState': [true, 'Sample'],
  'artifact-viewer.indexed': [2, 2],
  'artifact-viewer.kilobytes': [2],
  'artifact-viewer.maximumLabel': [2],
  'artifact-viewer.megabytes': ['Sample'],
  'artifact-viewer.metadata': ['Sample', 2, 'Sample', 'Sample'],
  'artifact-viewer.metricCount': [2],
  'artifact-viewer.metricSource': ['Sample', 2, 2],
  'artifact-viewer.minimumLabel': [2],
  'artifact-viewer.pageAlt': ['Sample', 2],
  'artifact-viewer.pageLabel': [2, 2],
  'artifact-viewer.parameterDisplayLabel': [2],
  'artifact-viewer.parameterLabel': [2],
  'artifact-viewer.parameterNameLabel': [2],
  'artifact-viewer.parameterTypeLabel': [2],
  'artifact-viewer.stepLabel': [2],
  'artifact-viewer.unitLabel': [2],
  'continuation-facts.earlier': ['Sample'],
  'continuation-facts.execution': ['Sample', 'Sample', 'Sample'],
  'continuation-facts.previous': ['Sample'],
  'continuation-facts.remaining': [2],
  'continuation-facts.showRemaining': [2],
  'continuation-facts.title': [2],
  'conversation-controls.elapsedLine': [2],
  'conversation-controls.observedLabel': [],
  'conversation-controls.snapshotLabel': [],
  'conversation-controls.threadLine': ['Sample'],
  'conversation-inputs.position': ['Sample', 'Sample'],
  'conversation-inputs.referenceContext': [2, 'Sample', 'Sample', 2],
  'conversation-inputs.referenceFailed': ['Sample'],
  'conversation-inputs.region': ['Sample', 'Sample', 'Sample', 'Sample'],
  'conversation-inputs.snapshotName': ['Sample'],
  'conversation-inputs.snapshotUnsupported': ['Sample'],
  'dialogue-dock.answerContext': ['Sample'],
  'dialogue-dock.answerContextName': ['Sample'],
  'dialogue-dock.answerLabel': ['Sample'],
  'dialogue-dock.automaticModel': ['Sample'],
  'dialogue-dock.candidateAction': ['Sample', 'Sample'],
  'dialogue-dock.choiceLabel': ['Sample', 'Sample'],
  'dialogue-dock.documentInputTitle': ['Sample', 'Sample'],
  'dialogue-dock.localInputName': ['Sample', 'Sample'],
  'dialogue-dock.localInputTitle': ['Sample', true],
  'dialogue-dock.onlyModel': ['Sample'],
  'dialogue-dock.referenceTitle': ['Sample', 2],
  'dialogue-dock.removeLocal': ['Sample'],
  'dialogue-dock.removeReference': ['Sample'],
  'dialogue-dock.thread': [2, 2],
  'document-role-editor.removeUnused': [2],
  'document-status.badgeLabel': ['Sample', 'Sample'],
  'document-status.kilobytes': [2],
  'document-status.megabytes': ['Sample'],
  'document-status.omitted': [2],
  'document-status.versionLine': ['Sample', 'Sample', 'Sample', true],
  'library-drawer.addedLocally': [2],
  'library-drawer.bytes': [2],
  'library-drawer.copyName': ['Sample'],
  'library-drawer.copySource': ['Sample'],
  'library-drawer.inputMessage': ['Sample'],
  'library-drawer.kilobytes': ['Sample'],
  'library-drawer.localUsage': ['Sample'],
  'library-drawer.megabytes': ['Sample'],
  'library-drawer.moreActionsLabel': ['Sample'],
  'library-drawer.noMatch': ['Sample'],
  'library-drawer.placedMessage': ['Sample'],
  'library-drawer.resourceActions': ['Sample'],
  'library-drawer.resourceCount': [2],
  'library-drawer.uploadProgress': [true, 2],
  'library-drawer.uploaded': [2],
  'marked-inputs.generationFailed': ['Sample'],
  'shortcuts-modal.toolDescription': ['Sample', 'Sample'],
  'status-bar.checking': [2],
  'status-bar.decisions': [2],
  'status-bar.deviceCount': [2],
  'status-bar.deviceDetails': ['Sample', true, 'Sample'],
  'status-bar.deviceLabel': ['Sample', 'Sample', 'Sample'],
  'status-bar.pairingExpiry': ['Sample'],
  'status-bar.pairingId': ['Sample'],
  'status-bar.reauthorizeConfirm': ['Sample', 'Sample'],
  'status-bar.step': [2, 2, 'Sample'],
  'status-bar.unknownCapacity': [2],
  'status-bar.workers': [2],
  'task-actions.assumed': ['Sample'],
  'task-actions.assumedOption': ['Sample'],
  'task-actions.markFilename': ['Sample'],
  'task-actions.markTitle': ['Sample'],
  'task-actions.targetLabel': ['Sample', 'Sample', 'Sample'],
  'task-actions.waiting': ['Sample', 'Sample'],
  'task-card.cacheRatio': [2],
  'task-card.cost': ['Sample', true],
  'task-card.step': [2, 2, 'Sample'],
  'task-card.tokenCount': ['Sample'],
  'task-card.workerLabel': ['Sample', 'Sample', 'Sample', 'Sample', 'Sample', 2],
  'task-details.artifactLabel': ['Sample', 'Sample', 2],
  'task-details.deliverables': [2],
  'task-details.executionDetails': [2],
  'task-details.executionLine': ['Sample', 'Sample', 2],
  'task-details.process': [2],
  'task-details.progressCount': [2, 2],
  'task-details.rawConversation': [2],
  'task-details.toolLabel': ['Sample'],
  'task-input.hint': [true],
  'task-outputs.count': [2],
  'task-outputs.locateLabel': [2],
  'task-outputs.placeLabel': [2, 2],
  'task-outputs.unplacedHint': [2],
  'task-projection.beforeCancel': ['Sample'],
  'task-recovery.executionLine': ['Sample', 'Sample', 'Sample'],
  'task-recovery.reconcile': ['Sample'],
  'task-recovery.recoveryLabel': ['Sample'],
  'task-scope.availableFiles': [2],
  'task-scope.checked': ['Sample'],
  'task-scope.device': ['Sample', 'Sample'],
  'task-scope.summary': [2],
  'task-scope.unnamedDocument': ['Sample'],
  'upload-card.bytes': [2],
  'upload-card.kilobytes': ['Sample'],
  'upload-card.megabytes': ['Sample'],
  'upload-card.pastedFilename': ['Sample', 2, 'Sample'],
  'upload-card.progress': ['Sample'],
  'upload-card.uploadLabel': ['Sample'],
};

function checkCopy(zh: Record<string, unknown>, en: Record<string, unknown>, path: string): void {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), path);
  for (const [key, value] of Object.entries(en)) {
    const own = `${path}.${key}`;
    assert.equal(typeof value, typeof zh[key], own);
    if (typeof value === 'object' && value !== null) {
      checkCopy(zh[key] as Record<string, unknown>, value as Record<string, unknown>, own);
      continue;
    }
    const args = samples[own] ?? [];
    const values = typeof value === 'function'
      ? [Reflect.apply(value, undefined, args), Reflect.apply(value, undefined, args.map(arg => typeof arg === 'number' ? 1 : arg)), Reflect.apply(value, undefined, args.map(arg => typeof arg === 'boolean' ? false : arg)), Reflect.apply(value, undefined, args.map(() => undefined))]
      : [value];
    for (const line of values) {
      assert.equal(typeof line, 'string', own);
      assert.doesNotMatch(line as string, /\p{Script=Han}/u, own);
    }
  }
}

test('w4 copy tables have matching Chinese and English keys and complete English copy', async () => {
  const tables = [
    ['advisory-reviews', await import('../src/design-canvas/advisory-reviews.text.js'), 'advisoryReviewsText'],
    ['approval-mode', await import('../src/design-canvas/approval-mode.text.js'), 'approvalModeText'],
    ['artifact-viewer', await import('../src/design-canvas/artifact-viewer.text.js'), 'artifactViewerText'],
    ['continuation-facts', await import('../src/design-canvas/continuation-facts.text.js'), 'continuationFactsText'],
    ['conversation-controls', await import('../src/design-canvas/conversation-controls.text.js'), 'conversationControlsText'],
    ['conversation-inputs', await import('../src/design-canvas/conversation-inputs.text.js'), 'conversationInputsText'],
    ['dialogue-dock', await import('../src/design-canvas/dialogue-dock.text.js'), 'dialogueDockText'],
    ['document-action-journal', await import('../src/design-canvas/document-action-journal.text.js'), 'documentActionJournalText'],
    ['document-host-adapters', await import('../src/design-canvas/document-host-adapters.text.js'), 'documentHostAdaptersText'],
    ['document-role-editor', await import('../src/design-canvas/document-role-editor.text.js'), 'documentRoleEditorText'],
    ['document-status', await import('../src/design-canvas/document-status.text.js'), 'documentStatusText'],
    ['frozen-workspace', await import('../src/design-canvas/frozen-workspace.text.js'), 'frozenWorkspaceText'],
    ['library-drawer', await import('../src/design-canvas/library-drawer.text.js'), 'libraryDrawerText'],
    ['marked-inputs', await import('../src/design-canvas/marked-inputs.text.js'), 'markedInputsText'],
    ['shortcuts-modal', await import('../src/design-canvas/shortcuts-modal.text.js'), 'shortcutsModalText'],
    ['status-bar', await import('../src/design-canvas/status-bar.text.js'), 'statusBarText'],
    ['task-actions', await import('../src/design-canvas/task-actions.text.js'), 'taskActionsText'],
    ['task-card', await import('../src/design-canvas/task-card.text.js'), 'taskCardText'],
    ['task-details', await import('../src/design-canvas/task-details.text.js'), 'taskDetailsText'],
    ['task-input', await import('../src/design-canvas/task-input.text.js'), 'taskInputText'],
    ['task-outputs', await import('../src/design-canvas/task-outputs.text.js'), 'taskOutputsText'],
    ['task-projection', await import('../src/design-canvas/task-projection.text.js'), 'taskProjectionText'],
    ['task-recovery', await import('../src/design-canvas/task-recovery.text.js'), 'taskRecoveryText'],
    ['task-scope', await import('../src/design-canvas/task-scope.text.js'), 'taskScopeText'],
    ['upload-card', await import('../src/design-canvas/upload-card.text.js'), 'uploadCardText'],
    ['upload-queue', await import('../src/design-canvas/upload-queue.text.js'), 'uploadQueueText'],
    ['upload-reference', await import('../src/design-canvas/upload-reference.text.js'), 'uploadReferenceText'],
  ] as const;
  for (const [name, module, key] of tables) {
    const exports = module as unknown as Record<string, Record<string, unknown>>;
    const table = exports[key + 'ByLocale'] as { zh: Record<string, unknown>; en: Record<string, unknown> };
    assert.equal(exports[key], table.en, name);
    checkCopy(table.zh, table.en, name);
  }
  const { locale } = await import('../src/i18n.js');
  assert.equal(locale, 'en');
});

test('w4 English counters use singular and plural forms', async () => {
  const { statusBarText: status } = await import('../src/design-canvas/status-bar.text.js');
  const { taskOutputsText: outputs } = await import('../src/design-canvas/task-outputs.text.js');
  const { conversationInputsText: inputs } = await import('../src/design-canvas/conversation-inputs.text.js');
  assert.equal(status.deviceCount(1), '1 device');
  assert.equal(status.deviceCount(2), '2 devices');
  assert.equal(status.decisions(1), '1 pending decision');
  assert.equal(status.decisions(2), '2 pending decisions');
  assert.equal(outputs.count(1), '1 output');
  assert.equal(outputs.count(2), '2 outputs');
  assert.match(inputs.referenceContext(1, 'page-1', 'Whole page', 1), /1 mark$/);
  assert.match(inputs.referenceContext(1, 'page-1', 'Whole page', 2), /2 marks$/);
});

test('w4 API errors use mapped code copy and preserve unknown service messages', async () => {
  const { ApiFailure } = await import('../src/api.js');
  const { interfaceError, interfaceErrorMessage } = await import('../src/design-canvas/interface-error.js');
  const error = (code: string, message: string) => new ApiFailure(409, { code, message, category: 'execution', retryPolicy: 'never', traceId: 'test' });
  assert.equal(interfaceError(error('device_offline', '设备已断开'), 'Fallback'), 'The device is offline; continue once it reconnects');
  assert.equal(interfaceError(error('future_code', '服务端原文'), 'Fallback'), '服务端原文');
  assert.equal(interfaceErrorMessage('future_code', 'Future service message'), 'Future service message');
  assert.equal(interfaceError(new Error('Original error'), 'Fallback'), 'Original error');
  assert.equal(interfaceError(null, 'Fallback'), 'Fallback');
});

test('the status bar includes the compact language switch', async () => {
  const { createElement: h } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { StatusBar } = await import('../src/design-canvas/status-bar.js');
  const { languageSwitchText } = await import('../src/ui/language-switch.text.js');
  const controller = { subscribe: () => () => {}, snapshot: () => ({ devicesOpen: false, devices: [] }), flush: async () => {} };
  const html = renderToStaticMarkup(h(StatusBar, { controller: controller as never, devices: [], decisions: [], onOpenTimeline() {}, onFocusDecision() {}, viewMode: 'detail', onViewMode() {} }));
  assert.match(html, new RegExp(`aria-label="${languageSwitchText.label}"`));
  assert.match(html, new RegExp(`>${languageSwitchText.short}</button>`));
});

test('switching language persists the choice and waits for canvas edits before reloading', async () => {
  const { setLocale } = await import('../src/i18n.js');
  const original = Object.fromEntries(['localStorage', 'sessionStorage', 'location'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const calls: string[] = [];
  let saved = '', finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem: (key: string, value: string) => { assert.equal(key, 'aimo.locale'); saved = value; calls.push('store'); } } });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { reload: () => { calls.push('reload'); } } });
  const controller = { flush: async () => { calls.push('flush'); await pending; calls.push('saved'); } };
  try {
    const switching = setLocale('zh', () => controller.flush());
    assert.equal(saved, 'zh');
    assert.deepEqual(calls, ['store', 'flush']);
    finish();
    assert.equal(await switching, true);
    assert.deepEqual(calls, ['store', 'flush', 'saved', 'reload']);
    calls.length = 0;
    await assert.rejects(setLocale('zh', async () => { throw new Error('Save failed'); }), /Save failed/);
    assert.deepEqual(calls, ['store'], 'a failed flush must prevent the reload');
  } finally {
    for (const [key, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

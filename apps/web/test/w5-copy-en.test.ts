// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const tables = [
  ['auto-layout', () => import('../src/design-canvas/auto-layout.text.js')],
  ['canvas-history', () => import('../src/design-canvas/canvas-history.text.js')],
  ['canvas-ink', () => import('../src/design-canvas/canvas-ink.text.js')],
  ['canvas-note', () => import('../src/design-canvas/canvas-note.text.js')],
  ['canvas-search', () => import('../src/design-canvas/canvas-search.text.js')],
  ['card-view', () => import('../src/design-canvas/card-view.text.js')],
  ['context-menu', () => import('../src/design-canvas/context-menu.text.js')],
  ['drawing-controls', () => import('../src/design-canvas/drawing-controls.text.js')],
  ['drawing', () => import('../src/design-canvas/drawing.text.js')],
  ['focus-mode', () => import('../src/design-canvas/focus-mode.text.js')],
  ['group-card', () => import('../src/design-canvas/group-card.text.js')],
  ['group-model', () => import('../src/design-canvas/group-model.text.js')],
  ['group-relations', () => import('../src/design-canvas/group-relations.text.js')],
  ['intent-edge', () => import('../src/design-canvas/intent-edge.text.js')],
  ['intent-link-editor', () => import('../src/design-canvas/intent-link-editor.text.js')],
  ['intent-links', () => import('../src/design-canvas/intent-links.text.js')],
  ['layout-worker', () => import('../src/design-canvas/layout-worker.text.js')],
  ['location', () => import('../src/design-canvas/location.text.js')],
  ['reference-selection', () => import('../src/design-canvas/reference-selection.text.js')],
  ['relation-panel', () => import('../src/design-canvas/relation-panel.text.js')],
  ['relations', () => import('../src/design-canvas/relations.text.js')],
  ['resource-relation-creator', () => import('../src/design-canvas/resource-relation-creator.text.js')],
  ['sketch-pad', () => import('../src/design-canvas/sketch-pad.text.js')],
  ['tool-rail', () => import('../src/design-canvas/tool-rail.text.js')],
  ['view-capture', () => import('../src/design-canvas/view-capture.text.js')],
  ['error-copy', () => import('../src/design-canvas/error-copy.text.js')],
  ['execution-notices', () => import('../src/design-canvas/execution-notices.text.js')],
  ['run-status', () => import('../src/design-canvas/run-status.text.js')]
] as const;
const samples: Record<string, unknown[]> = {
  systemMessage: ['Service message'],
  lockNotice: [['model-a', 'model-b']], affected: [2, ['First', 'Second'], '…'],
  region: ['10%', '20%', '30%', '40%'],
};
const evaluate = (value: unknown, key: string): unknown => typeof value === 'function' ? value(...(samples[key] ?? [1, 'Sample', 'Sample', 'Sample'])) : value;

for (const [name, load] of tables) test(`${name} copy has matching language keys and complete English values`, async () => {
  const exports = await load();
  const textName = name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()) + 'Text';
  const values = exports as unknown as Record<string, Record<string, unknown>>;
  const { zh, en } = values[textName + 'ByLocale'] as unknown as Record<'zh' | 'en', Record<string, unknown>>, selected = values[textName]!;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of Object.keys(zh)) {
    assert.equal(typeof en[key], typeof zh[key], key);
    const line = evaluate(en[key], key);
    assert.equal(typeof line, 'string', key);
    assert.doesNotMatch(line as string, /\p{Script=Han}/u, key);
    assert.equal(evaluate(selected[key], key), line, key);
  }
});

test('English counts use singular and plural forms', async () => {
  const { canvasSearchText } = await import('../src/design-canvas/canvas-search.text.js');
  const { groupCardText } = await import('../src/design-canvas/group-card.text.js');
  const { referenceSelectionText } = await import('../src/design-canvas/reference-selection.text.js');
  const { toolRailText } = await import('../src/design-canvas/tool-rail.text.js');
  const { viewCaptureText } = await import('../src/design-canvas/view-capture.text.js');
  assert.equal(canvasSearchText.projectMatches(1), '1 matching project workflow');
  assert.equal(canvasSearchText.projectMatches(2), '2 matching project workflows');
  assert.equal(canvasSearchText.matches(1), '1 matching object');
  assert.equal(canvasSearchText.matches(2), '2 matching objects');
  assert.equal(groupCardText.cardCount(1), '1 card');
  assert.equal(groupCardText.cardCount(2), '2 cards');
  assert.equal(groupCardText.outputs(1), '1 deliverable');
  assert.equal(groupCardText.outputs(2), '2 deliverables');
  assert.equal(groupCardText.attentionCount(1), '1 task needs attention');
  assert.equal(groupCardText.attentionCount(2), '2 tasks need attention');
  assert.equal(referenceSelectionText.cardCount('Group', 1), 'Group · 1 card');
  assert.equal(toolRailText.selected(2), '2 cards selected');
  assert.match(viewCaptureText.restored(1, ''), /1 object selected/);
  assert.match(viewCaptureText.restored(2, ''), /2 objects selected/);
  assert.match(viewCaptureText.missing(1), /1 object selected in the capture no longer exists/);
  assert.match(viewCaptureText.missing(2), /2 objects selected in the capture no longer exist/);
});

test('mapped API codes use English and unmapped service text stays verbatim', async () => {
  const { errorCopyTextByLocale: { en: errorCopyTextEn } } = await import('../src/design-canvas/error-copy.text.js');
  const { errorCopy, actionErrorCopy, errorMessage } = await import('../src/design-canvas/error-copy.js');
  const { ApiFailure } = await import('../src/api.js');
  for (const [code, line] of Object.entries(errorCopyTextEn)) {
    if (['refresh', 'change', 'continue', 'incomplete', 'systemMessage'].includes(code)) continue;
    assert.equal(errorCopy(code, '服务端原文').line, line);
    const failure = new ApiFailure(409, { code, message: '服务端原文', category: 'conflict', retryPolicy: 'never', traceId: 'test' });
    assert.doesNotMatch(actionErrorCopy(failure).line, /\p{Script=Han}/u);
    assert.equal(errorMessage(failure), line);
  }
  for (const code of [undefined, 'future_code', 'toString', '__proto__']) {
    assert.equal(errorCopy(code, '未来服务端消息').line, '未来服务端消息');
    assert.equal(errorCopy(code, 'Future service message').line, 'Future service message');
  }
  assert.equal(errorMessage(new Error('Host diagnostic')), 'Host diagnostic');
  assert.equal(errorMessage(new ApiFailure(409, { code: 'future_code', message: '未来服务端消息', category: 'conflict', retryPolicy: 'never', traceId: 'test' })), '未来服务端消息');
});

test('notices map stable semantics and preserve details without a message code', async () => {
  const { noticeHeadlineText, noticeActionLabel, noticeResultMessage } = await import('../src/design-canvas/execution-notices.js');
  const unknown = { kind: 'unknown', headline: '连接中断' } as Parameters<typeof noticeHeadlineText>[0];
  assert.doesNotMatch(noticeHeadlineText(unknown), /\p{Script=Han}/u);
  assert.equal(noticeHeadlineText({ ...unknown, kind: 'failed', headline: '模型修改详情' }), '模型修改详情');
  assert.equal(noticeHeadlineText({ ...unknown, kind: 'unexpected_effects', headline: '不可丢失的变化详情' }), '不可丢失的变化详情');
  assert.equal(noticeHeadlineText({ ...unknown, kind: 'future_kind' as typeof unknown.kind, headline: '新通知原文' }), '新通知原文');
  assert.equal(noticeActionLabel({ action: 'view_changes', label: '查看变化' }), 'View changes');
  assert.equal(noticeActionLabel({ action: 'future_action', label: '新操作原文' } as Parameters<typeof noticeActionLabel>[0]), '新操作原文');
  const result = { action: 'view_changes', message: '服务端结果', state: 'running' } as Parameters<typeof noticeResultMessage>[0];
  for (const state of ['running', 'succeeded', 'unknown'] as const) assert.doesNotMatch(noticeResultMessage({ ...result, state }), /\p{Script=Han}/u);
  assert.equal(noticeResultMessage({ ...result, state: 'failed', message: '未能选中对象：host_error' }), '未能选中对象：host_error');
});

test('editing a sketch region recognizes persisted prefixes from either language', async () => {
  const { withSketchRegion } = await import('../src/design-canvas/sketch-pad.js');
  const { sketchPadTextByLocale: { zh: sketchPadTextZh } } = await import('../src/design-canvas/sketch-pad.text.js');
  const note = `Keep my note\n${sketchPadTextZh.region('1%', '2%', '3%', '4%')}\nSketch region: previous`;
  const updated = withSketchRegion(note, { x: .1, y: .2, width: .3, height: .4 });
  assert.match(updated, /^Keep my note\nSketch region:/);
  assert.equal(updated.split('Sketch region:').length, 2);
  assert.doesNotMatch(updated, /\p{Script=Han}/u);
  assert.equal(withSketchRegion(updated, undefined), 'Keep my note');
});

test('new ink names use English and sketches saved in either language remain recognizable', async () => {
  const { inkName, isInkArtifact, INK_PREFIX } = await import('../src/design-canvas/canvas-ink.js');
  const name = inkName(new Date('2026-10-12T10:00:00.000Z'));
  assert.equal(name, 'Sketch-2026-10-12T10-00-00-000Z.png');
  const artifact = { name, mediaType: 'image/png', kind: 'drawing2d' };
  assert.equal(isInkArtifact(artifact), true);
  assert.equal(isInkArtifact({ ...artifact, name: INK_PREFIX + 'legacy.png' }), true);
  assert.equal(isInkArtifact({ ...artifact, kind: 'image' }), false);
  assert.equal(isInkArtifact({ ...artifact, name: 'User title.png' }), false);
});

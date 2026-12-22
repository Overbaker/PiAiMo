// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RunIntent } from '@aimo/contracts/web';
import { composerIntent, REFERENCE_ONLY_INTENT, sameSubmissionInput, shouldSubmitComposer } from '../src/composer-state.js';

test('composer distinguishes no content, a typed intent and an explicit reference-only analysis', () => {
  assert.equal(composerIntent('   ', false), null);
  assert.equal(composerIntent('  保留庭院  ', true), '保留庭院');
  assert.equal(composerIntent('', true), REFERENCE_ONLY_INTENT);
  assert.match(REFERENCE_ONLY_INTENT, /分析/); assert.match(REFERENCE_ONLY_INTENT, /不修改模型/);
});

test('Enter sends only outside IME composition and its confirmation interval; Shift+Enter stays native', () => {
  const enter = { key: 'Enter' };
  assert.equal(shouldSubmitComposer(enter, false, null, 1000), true);
  assert.equal(shouldSubmitComposer({ ...enter, shiftKey: true }, false, null, 1000), false);
  assert.equal(shouldSubmitComposer({ ...enter, isComposing: true }, false, null, 1000), false);
  assert.equal(shouldSubmitComposer(enter, true, null, 1000), false);
  assert.equal(shouldSubmitComposer({ ...enter, keyCode: 229 }, false, null, 1000), false);
  assert.equal(shouldSubmitComposer(enter, false, 900, 1000), false);
  assert.equal(shouldSubmitComposer(enter, false, 880, 1000), true);
  assert.equal(shouldSubmitComposer({ ...enter, defaultPrevented: true }, false, null, 1000), false);
});

test('a save revision can advance but source identity, references, annotations and intended text cannot drift', () => {
  const before: RunIntent = { clientRequestId: 'request.one', intent: '分析参考', boardId: 'board.one', expectedBoardRevision: 3, inputArtifactRefs: [{ artifactId: 'artifact.one', version: 1 }], selectionRefs: [], annotations: [] };
  assert.equal(sameSubmissionInput(before, { ...before, clientRequestId: 'request.two', expectedBoardRevision: 4 }), true);
  assert.equal(sameSubmissionInput(before, { ...before, boardId: 'board.two' }), false);
  assert.equal(sameSubmissionInput(before, { ...before, intent: '改成另一段意图' }), false);
  assert.equal(sameSubmissionInput(before, { ...before, inputArtifactRefs: [{ artifactId: 'artifact.one', version: 2 }] }), false);
  assert.equal(sameSubmissionInput(before, { ...before, annotations: [{ annotationId: 'annotation.new', artifactRef: { artifactId: 'artifact.one', version: 1 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, kind: 'text', position: { x: .2, y: .3 }, text: '新批注', color: '#b95736' }] }), false);
});

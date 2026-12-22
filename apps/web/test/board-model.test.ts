// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Board, BoardCard } from '@aimo/contracts/web';
import { artifactKey, freezeRunIntent } from '../src/board-model.js';

const card: BoardCard = { cardId: 'card.one', artifactRef: { artifactId: 'artifact.one', version: 1 }, pageId: 'page-2', position: { x: 25, y: 40 }, width: 300, height: 400, rotation: 0 };
const board: Board = { boardId: 'board.one', projectId: 'project.one', name: 'Reference board', revision: 4, cards: [card], annotations: [{ annotationId: 'annotation.one', artifactRef: card.artifactRef, pageId: 'page-2', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: '#b95736', kind: 'text', position: { x: .3, y: .4 }, text: '保留这里' }], updatedAt: '2026-09-05T12:00:00.000Z' };

test('run input freezes artifact version, PDF page identity and normalized annotations independently of later edits', () => {
  const current = structuredClone(board);
  const frozen = freezeRunIntent({ clientRequestId: 'request.one', intent: '修改这里', board: current, selectedCardIds: new Set([card.cardId]), preference: 'auto' });
  current.cards[0] = { ...card, artifactRef: { ...card.artifactRef, version: 2 }, pageId: 'page-3' }; current.annotations.length = 0;
  assert.equal(frozen.expectedBoardRevision, 4); assert.equal(frozen.inputArtifactRefs[0]?.version, 1); assert.equal(frozen.selectionRefs[0]?.pageId, 'page-2');
  assert.equal(frozen.annotations[0]?.kind, 'text'); assert.deepEqual(frozen.annotations[0]?.coordinateSpace, { kind: 'normalized', width: 1, height: 1 });
  assert.notEqual(artifactKey(current.cards[0]!.artifactRef), artifactKey(frozen.inputArtifactRefs[0]!));
});


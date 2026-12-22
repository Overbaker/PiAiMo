// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasAreaDraft, BoardCard } from '@aimo/contracts/web';
import { removeDraftReferences } from '../src/design-canvas/remove-reference.js';

test('removing one presentation retains a shared model view until its last exact-version reference is removed', () => {
  const card: BoardCard = { cardId: 'first', artifactRef: { artifactId: 'model', version: 1 }, pageId: 'page-1', position: { x: 0, y: 0 }, width: 300, height: 200, rotation: 0 };
  const draft: CanvasAreaDraft = { intent: 'Inspect', references: [card, { ...card, cardId: 'second' }, { ...card, cardId: 'new-version', artifactRef: { artifactId: 'model', version: 2 } }], modelViews: [{ artifactRef: card.artifactRef, camera: { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 }, meaning: 'visual_reference' }] };
  const frozen = structuredClone(draft);
  const first = removeDraftReferences(draft, value => value.cardId === 'first');
  assert.equal(first.modelViews?.length, 1);
  const second = removeDraftReferences(first, value => value.cardId === 'second');
  assert.deepEqual(second.modelViews, []);
  assert.equal(second.references[0]?.artifactRef.version, 2);
  assert.deepEqual(draft, frozen);
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, DesignGraphRelation } from '@aimo/contracts/web';
import { inputResourceIds, intentLinkLabel, intentLinkState, isIntentLink, linkSides, suggestionText } from '../src/design-canvas/intent-links.js';
import { projectResourceRelations } from '../src/design-canvas/resource-relations.js';

const relation = (patch: Partial<DesignGraphRelation>): DesignGraphRelation => ({ relationId: 'l', projectId: 'p', kind: 'references', sourceResourceId: 'a', targetResourceId: 'b', owner: 'user', revision: 0, createdAt: '', updatedAt: '', ...patch } as DesignGraphRelation);

test('a link is suggested until a person confirms it, and stale when a confirmed end changed', () => {
  assert.equal(isIntentLink(relation({})), false, 'a plain reference is not an intent link');
  assert.equal(intentLinkState(relation({ purpose: 'constraint', provenance: 'decision_gate' })), 'suggested');
  assert.equal(intentLinkLabel(relation({ purpose: 'constraint', provenance: 'decision_gate' })), '约束 ?');
  assert.equal(intentLinkState(relation({ purpose: 'constraint', provenance: 'user' })), 'confirmed');
  assert.equal(intentLinkLabel(relation({ purpose: 'iterated_from', provenance: 'user', stale: true })), '迭代自 · 连线端点内容已变化');
});

test('drawn sides face each other and never depend on where the drag started (property)', () => {
  let seed = 3;
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647 * 4000 - 2000;
  const opposite: Record<string, string> = { '@side-right': '@side-left', '@side-left': '@side-right', '@side-top': '@side-bottom', '@side-bottom': '@side-top' };
  for (let index = 0; index < 500; index++) {
    const a = { x: next(), y: next(), width: 320, height: 210 }, b = { x: next(), y: next(), width: 320, height: 210 };
    const forward = linkSides(a, b), backward = linkSides(b, a);
    assert.equal(opposite[forward.sourceHandle], forward.targetHandle);
    assert.deepEqual([backward.sourceHandle, backward.targetHandle], [forward.targetHandle, forward.sourceHandle]);
  }
});

test('only resource input cards are sent as input resources; artifact inputs are resolved by the service', () => {
  const area = { placements: [{ placementId: 'p1', resourceRef: { kind: 'resource', resourceId: 'r1' } }, { placementId: 'p2', resourceRef: { kind: 'artifact', resourceId: 'x', version: 1 } }], draft: { references: [{ cardId: 'p1' }, { cardId: 'p1' }, { cardId: 'p2' }, { cardId: 'gone' }] } } as unknown as CanvasTaskArea;
  assert.deepEqual(inputResourceIds(area), ['r1']);
});

test('task resources are drawn at their run\'s task card', () => {
  const resources = [{ resourceId: 't', kind: 'task', runId: 'run-1' }, { resourceId: 'r', kind: 'artifact', artifactRef: { artifactId: 'x', version: 1 } }] as never;
  const placements = [{ placementId: 'task-card', resourceRef: { kind: 'task', resourceId: 'run-1' } }, { placementId: 'image', resourceRef: { kind: 'artifact', resourceId: 'x', version: 1 } }] as never;
  const projected = projectResourceRelations(resources, placements, [relation({ sourceResourceId: 'r', targetResourceId: 't', purpose: 'input_data', provenance: 'user' })]);
  assert.deepEqual(projected.relations.map(value => [value.source.nodeId, value.target.nodeId]), [['image', 'task-card']]);
  assert.equal(projected.unmapped, 0);
});

test('a fallback suggestion never reads as a real one', () => {
  assert.equal(suggestionText(undefined), undefined);
  assert.equal(suggestionText({ gate: 'link_purpose', purpose: 'unspecified', fallback: true, reason: 'gate_unavailable', suggestedAt: '' }), '未能建议（建议服务未配置），请选择用途');
  assert.equal(suggestionText({ gate: 'link_purpose', purpose: 'constraint', confidence: .92, fallback: false, suggestedAt: '' }), '建议用途：约束（把握 92%）');
  assert.equal(intentLinkLabel(relation({ purpose: 'unspecified', provenance: 'decision_gate' })), '未能建议 ?');
});

test('a sketched link says so, and a sketch keeps the image undistorted', async () => {
  assert.equal(intentLinkLabel(relation({ purpose: 'constraint', provenance: 'user', sketchAnnotationRef: { artifactId: 's', version: 1 } } as Partial<DesignGraphRelation>)), '约束 · 草图 · 连线已确认');
  const { containRect } = await import('../src/design-canvas/sketch-pad.js');
  assert.deepEqual(containRect({ width: 600, height: 800 }), { x: 300, y: 0, width: 600, height: 800 });
  assert.deepEqual(containRect({ width: 2400, height: 800 }), { x: 0, y: 200, width: 1200, height: 400 });
  assert.deepEqual(containRect({ width: 0, height: 10 }), { x: 0, y: 0, width: 0, height: 0 });
});

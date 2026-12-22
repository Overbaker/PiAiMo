// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { VisualObligation } from '@aimo/contracts/web';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Message } from '@aimo/contracts/web';
import { ACQUISITION_NOTE, VisualObligationCard, taskMessages, visualObligationView } from '../src/design-canvas/visual-obligation.js';

// aimo-continuation-integrity 4.8: an earlier run's review is history, not the current state.
const obligation = (state: VisualObligation['state'], reviewRunId?: string): VisualObligation => ({
  obligationId: 'o1', conversationId: 'c1', runId: 'run-1', originRunId: 'run-1', target: { kind: 'router_local', deviceId: 'd1' } as VisualObligation['target'],
  title: 'Pavilion', criteria: ['Full model visible'], referenceRefs: [], state, corrections: 0, modelExecutionIds: [], updatedAt: '2026-09-25T00:00:00.000Z',
  reviews: reviewRunId ? [{ reviewId: 'r1', runId: reviewRunId, previewRef: { artifactId: 'a1', version: 1 }, captureExecutionId: 'e1', readCallId: 'call', observedAt: '2026-09-25T00:00:00.000Z', observation: 'effects_require_review 阻止写入', differences: ['Write blocked'], decision: 'blocked', visible: true, framed: true, modelExecutionIds: [] }] : [],
});

test('an earlier run blocked review is marked 上一轮 and the obligation awaits a current review', () => {
  const view = visualObligationView(obligation('blocked', 'run-1'), 'run-2');
  assert.equal(view.status, '待本轮复核');
  assert.equal(view.awaitingCurrentReview, true);
  assert.deepEqual(view.latest, { label: '上一轮', decision: '受阻', observation: 'effects_require_review 阻止写入' });
});

test('a review from the shown run is current', () => {
  const view = visualObligationView(obligation('blocked', 'run-2'), 'run-2');
  assert.equal(view.status, '视觉复核受阻');
  assert.equal(view.awaitingCurrentReview, false);
  assert.equal(view.latest!.label, '本轮');
});

test('an earlier passed review keeps its state but is labelled historical', () => {
  const view = visualObligationView({ ...obligation('passed', 'run-1'), reviews: obligation('passed', 'run-1').reviews.map(r => ({ ...r, decision: 'pass' as const })) }, 'run-2');
  assert.equal(view.status, '视觉已复核');
  assert.equal(view.latest!.label, '上一轮');
});

test('an obligation without reviews shows its own state', () => {
  const view = visualObligationView(obligation('pending'), 'run-2');
  assert.equal(view.status, '视觉待复核');
  assert.equal(view.latest, undefined);
});

test('a current-run review with an unusable image shows evidence-acquisition blockage, not a geometry blockage', () => {
  const base = obligation('blocked', 'run-2');
  const unusable = { ...base, reviews: base.reviews.map(r => ({ ...r, visible: false })) };
  const view = visualObligationView(unusable, 'run-2');
  assert.equal(view.status, '视觉证据采集受阻');
  assert.equal(view.acquisitionBlocked, true);
  assert.equal(view.note, ACQUISITION_NOTE);
  const unframed = visualObligationView({ ...base, reviews: base.reviews.map(r => ({ ...r, framed: false })) }, 'run-2');
  assert.equal(unframed.status, '视觉证据采集受阻');
  // A visible, framed blocked review is a geometry/review blockage.
  assert.equal(visualObligationView(base, 'run-2').acquisitionBlocked, false);
  // An earlier run's acquisition blockage is history: the obligation awaits a current review.
  const earlier = visualObligationView(unusable, 'run-3');
  assert.equal(earlier.status, '待本轮复核');
  assert.equal(earlier.acquisitionBlocked, false);
  assert.match(renderToStaticMarkup(h(VisualObligationCard, { obligation: unusable, runId: 'run-2' })), /视觉证据采集受阻[\s\S]*属证据采集故障，不是几何差异/);
});

test('task details of a continuation show the carried obligation from its own perspective', () => {
  // conversation() projects a carried obligation into the latest run of its task chain (Cloud visual-workflow messages).
  const carried: Message = { messageId: 'visual-o1', runId: 'run-2', role: 'assistant', text: 'Pavilion · 待本轮复核', artifactRefs: [], createdAt: '2026-09-25T00:00:00.000Z', visualObligation: obligation('blocked', 'run-1') };
  const own: Message = { messageId: 'm1', runId: 'run-1', role: 'assistant', text: 'earlier', artifactRefs: [], createdAt: '2026-09-25T00:00:00.000Z' };
  assert.deepEqual(taskMessages([own, carried], 'run-2').map(m => m.messageId), ['visual-o1']);
  const html = renderToStaticMarkup(h(VisualObligationCard, { obligation: carried.visualObligation!, runId: 'run-2' }));
  assert.match(html, /待本轮复核/);
  assert.match(html, /上一轮/);
  assert.match(html, /data-awaiting-current-review/);
});

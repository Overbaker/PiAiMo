// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactRef, TargetAddress, VisualReviewRequest } from '@aimo/contracts';
import type { RunRecord, ExecutionRecord } from '../src/records.js';
import { Store, id, now } from '../src/store.js';
import { VisualWorkflow } from '../src/visual-workflow.js';

// aimo-continuation-integrity 4.7 (blank captures never pass) and 4.8 (visual obligations show their origin run).

type Validity = 'valid' | 'invalid_blank' | 'unknown' | undefined;

function fixture(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'aimo-visual-integrity-')); const store = new Store(path, true);
  t.after(() => { store.close(); rmSync(path, { recursive: true, force: true }); });
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() } as TargetAddress;
  const run = { projectId: 'project', run: { runId: id(), conversationId: id(), acceptedAt: now(), frozenInput: { intent: 'Build this reference model' }, frozenInputRefs: [] } } as unknown as RunRecord;
  store.put('run', run.run.runId, run); const visual = new VisualWorkflow(store);
  const execute = (current: RunRecord, visualChange = false, validity?: Validity) => {
    const e = { submit: { executionId: id(), runId: current.run.runId, conversationId: current.run.conversationId, target }, snapshot: { outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [] }, visualChange,
      result: { snapshot: {}, sourceEvidence: 'router', report: { success: true, status: 'succeeded', code: '', summary: 'Captured.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], ...(validity ? { captureValidity: validity, captureDetectorVersion: 'preview-blankness/1' } : {}) } } } as unknown as ExecutionRecord;
    store.put('execution', e.submit.executionId, e); visual.changed(current, e); return e;
  };
  const capture = (current: RunRecord, validity: Validity): ArtifactRef => {
    const e = execute(current, false, validity); const ref = { artifactId: id(), version: 1 };
    store.put('artifact', ref.artifactId + ':1', { ...ref, projectId: run.projectId, kind: 'image', mediaType: 'image/png', availability: 'available', contentHash: 'sha256:' + id(), sourceExecutionId: e.submit.executionId });
    e.snapshot.artifactRefs.push(ref); store.put('execution', e.submit.executionId, e);
    visual.read(current, ref, 'read-' + ref.artifactId); return ref;
  };
  const obligation = visual.declare(run, { action: 'declare', title: 'Pavilion', criteria: ['Full model visible'], referenceRefs: [] }, target);
  const review = (current: RunRecord, previewRef: ArtifactRef, extra: Partial<VisualReviewRequest> = {}) => visual.review(current, { action: 'review', obligationId: obligation.obligationId, previewRef, observation: 'Model visible and framed.', differences: [], decision: 'pass', visible: true, framed: true, ...extra });
  const continuation = (from: RunRecord, offset: number) => {
    const next = structuredClone(from); next.run.runId = id(); next.run.acceptedAt = new Date(Date.now() + offset).toISOString(); next.run.frozenInput.intent = '继续';
    store.put('run', next.run.runId, next); return next;
  };
  return { store, visual, run, target, obligation, execute, capture, review, continuation };
}

/** Deterministic PRNG so a failing case reproduces. */
function prng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; }

test('a uniform grey capture classified invalid_blank keeps its record but cannot pass', t => {
  const f = fixture(t); f.execute(f.run, true);
  const blank = f.capture(f.run, 'invalid_blank');
  assert.throws(() => f.review(f.run, blank), (error: any) => error.error.code === 'visual_preview_blank');
  const record = f.store.all<ExecutionRecord>('execution').at(-1)!;
  assert.equal(record.snapshot.outcome, 'succeeded', 'the capture execution stays a successful record');
  assert.throws(() => f.visual.assertComplete(f.run), 'a blank capture never completes visual work');
  // Recording the acquisition problem is still possible.
  assert.equal(f.review(f.run, blank, { decision: 'blocked', visible: false, differences: ['Background only'], nextAction: 'Frame the model and capture again' }).state, 'blocked');
});

test('property: no forged pass request passes on invalid_blank evidence', t => {
  const f = fixture(t); f.execute(f.run, true);
  const random = prng(20260925);
  const words = ['Model visible', 'Both openings framed', 'Matches the reference', 'Looks correct', '通过', 'All criteria met'];
  // Every blank form the host detector recognises (uniform image, sparse axis gizmo, near-uniform noise) reaches
  // the Cloud as the same classification; the review must refuse a pass whatever the model claims about the image.
  for (let i = 0; i < 64; i++) {
    const blank = f.capture(f.run, 'invalid_blank');
    const forged: Partial<VisualReviewRequest> = {
      observation: words[Math.floor(random() * words.length)]! + ' #' + i,
      visible: true, framed: true, differences: [],
      ...(random() < 0.5 ? { nextAction: 'None' } : {}),
    };
    assert.throws(() => f.review(f.run, blank, forged), (error: any) => error.error.code === 'visual_preview_blank', 'forged pass #' + i);
    assert.notEqual(f.visual.list(f.run)[0]!.state, 'passed');
  }
});

test('valid and unclassified captures can pass once the image was read', t => {
  for (const validity of ['valid', 'unknown', undefined] as const) {
    const f = fixture(t); f.execute(f.run, true);
    const picture = f.capture(f.run, validity);
    assert.equal(f.review(f.run, picture).state, 'passed', String(validity));
  }
});

test('a later non-blank capture can pass after a blank one', t => {
  const f = fixture(t); f.execute(f.run, true);
  const blank = f.capture(f.run, 'invalid_blank');
  f.review(f.run, blank, { decision: 'blocked', visible: false, differences: ['Background only'], nextAction: 'Frame and capture again' });
  const framed = f.capture(f.run, 'valid');
  assert.equal(f.review(f.run, framed).state, 'passed');
});

test('list and message projections identify the origin run and each review run', t => {
  const f = fixture(t); f.execute(f.run, true);
  const first = f.capture(f.run, 'valid');
  f.review(f.run, first, { decision: 'blocked', observation: 'effects_require_review 阻止写入', differences: ['Write blocked'], nextAction: 'Report the blocker' });
  const [listed] = f.visual.list(f.run);
  assert.equal(listed!.originRunId, f.run.run.runId);
  assert.equal(listed!.reviews[0]!.runId, f.run.run.runId);
  assert.match(f.visual.message(listed!, f.run.run.runId).text, /视觉复核受阻\neffects_require_review/);

  const next = f.continuation(f.run, 1000);
  const [carried] = f.visual.list(next);
  assert.equal(carried!.originRunId, f.run.run.runId, 'a continuation shares the task-chain origin');
  const current = f.visual.message(carried!, next.run.runId).text;
  assert.match(current, /待本轮复核/);
  assert.match(current, /上一轮复核（受阻）：effects_require_review/);
  assert.doesNotMatch(current, /视觉复核受阻/, 'the earlier blocked review is not shown as the current state');

  // A write in the continuation projects the message into that run; the snapshot projection agrees with the live one.
  f.execute(next, true);
  const projected = f.visual.messages(f.run.run.conversationId).find(message => message.visualObligation?.obligationId === f.obligation.obligationId)!;
  assert.equal(projected.runId, next.run.runId);
  assert.match(projected.text, /待本轮复核/);
  assert.equal(projected.visualObligation!.originRunId, f.run.run.runId);

  // A review in the current run is current again.
  const fresh = f.capture(next, 'valid');
  const reviewed = f.review(next, fresh);
  assert.equal(reviewed.reviews.at(-1)!.runId, next.run.runId);
  const text = f.visual.message(reviewed, next.run.runId).text;
  assert.match(text, /视觉已复核/);
  assert.doesNotMatch(text, /上一轮/);
});

test('a passed review from an earlier run stays passed but is marked historical', t => {
  const f = fixture(t); f.execute(f.run, true);
  f.review(f.run, f.capture(f.run, 'valid'));
  const next = f.continuation(f.run, 1000);
  const text = f.visual.message(f.visual.list(next)[0]!, next.run.runId).text;
  assert.match(text, /视觉已复核/);
  assert.match(text, /上一轮复核（通过）/);
});

test('stored obligations written before originRunId was projected still list and project', t => {
  const f = fixture(t);
  const stored = f.store.get<Record<string, unknown>>('visual_obligation', f.obligation.obligationId)!;
  delete stored.projectedRunId; f.store.put('visual_obligation', f.obligation.obligationId, stored);
  const [message] = f.visual.messages(f.run.run.conversationId);
  assert.equal(message!.runId, f.run.run.runId);
  assert.equal(f.visual.list(f.run)[0]!.originRunId, f.run.run.runId);
});

// —— review 5: a carried obligation is projected from the viewing continuation at once, without a mutation ——

const visualEvents = (f: ReturnType<typeof fixture>, runId: string) =>
  f.store.replay(f.run.run.conversationId, 0).filter(e => e.type === 'message.completed' && e.runId === runId && (e.payload as { visualObligation?: unknown }).visualObligation);

test('conversation snapshot projects a carried obligation into the accepted continuation before any write', t => {
  const f = fixture(t); f.execute(f.run, true);
  f.review(f.run, f.capture(f.run, 'valid'), { decision: 'blocked', observation: 'effects_require_review 阻止写入', differences: ['Write blocked'], nextAction: 'Report the blocker' });
  const before = structuredClone(f.store.get<Record<string, unknown>>('visual_obligation', f.obligation.obligationId));
  const next = f.continuation(f.run, 1000); // accepted only: no list, no write

  const [message] = f.visual.messages(f.run.run.conversationId);
  assert.equal(message!.runId, next.run.runId);
  assert.match(message!.text, /待本轮复核/);
  assert.match(message!.text, /上一轮复核（受阻）：effects_require_review/);
  assert.equal(message!.visualObligation!.runId, f.run.run.runId, 'the declaring run is not rewritten');
  assert.equal(message!.visualObligation!.reviews[0]!.runId, f.run.run.runId, 'the review keeps its run');
  assert.deepEqual(f.store.get('visual_obligation', f.obligation.obligationId), before, 'a snapshot read changes nothing');

  // An unrelated later task in the same conversation does not claim the card.
  const unrelated = structuredClone(next); unrelated.run.runId = id(); unrelated.run.acceptedAt = new Date(Date.now() + 2000).toISOString(); unrelated.run.frozenInput.intent = 'Build another building';
  f.store.put('run', unrelated.run.runId, unrelated);
  assert.equal(f.visual.messages(f.run.run.conversationId)[0]!.runId, next.run.runId);
});

test('listing in a continuation publishes one live projection without rewriting history', t => {
  const f = fixture(t); f.execute(f.run, true);
  f.review(f.run, f.capture(f.run, 'valid'), { decision: 'blocked', observation: 'Earlier blocker', differences: ['Blocked'], nextAction: 'Report' });
  const updatedAt = f.visual.list(f.run)[0]!.updatedAt;
  const next = f.continuation(f.run, 1000);

  const [listed] = f.visual.list(next);
  assert.equal(listed!.updatedAt, updatedAt, 'projection is not a mutation');
  assert.equal(listed!.reviews[0]!.runId, f.run.run.runId);
  const events = visualEvents(f, next.run.runId);
  assert.equal(events.length, 1);
  assert.match((events[0]!.payload as { text: string }).text, /待本轮复核/);

  f.visual.list(next);
  assert.equal(visualEvents(f, next.run.runId).length, 1, 'projected once per run');
  f.visual.list(f.run);
  assert.equal(visualEvents(f, f.run.run.runId).filter(e => (e.payload as { text: string }).text.includes('待本轮复核')).length, 0, 'an older run never pulls the card back');
  assert.equal(f.visual.messages(f.run.run.conversationId)[0]!.runId, next.run.runId);
});

test('an unchanged redeclaration in a continuation projects the carried obligation', t => {
  const f = fixture(t); f.execute(f.run, true);
  f.review(f.run, f.capture(f.run, 'valid'), { decision: 'blocked', observation: 'Earlier blocker', differences: ['Blocked'], nextAction: 'Report' });
  const next = f.continuation(f.run, 1000);
  const same = f.visual.declare(next, { action: 'declare', title: 'Pavilion', criteria: ['Full model visible'], referenceRefs: [] }, f.target);
  assert.equal(same.obligationId, f.obligation.obligationId);
  assert.equal(same.runId, f.run.run.runId);
  assert.equal(visualEvents(f, next.run.runId).length, 1);
});

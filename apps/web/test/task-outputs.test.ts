// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, ArtifactRef, CanvasTaskArea, DesignResource, Run, TaskStep } from '@aimo/contracts/web';
import { outputLinkSides, outputLinks, outputSlots, placedArtifacts, projectTaskOutputs, runDetailTask, sourceChip } from '../src/design-canvas/task-outputs.js';

type Placement = CanvasTaskArea['placements'][number];
const run = (runId: string, extra: Partial<Run> = {}): Run => ({ runId, conversationId: 'conversation', phase: 'terminal', outcome: 'succeeded', acceptedAt: '2026-09-21T00:00:00Z', revision: 0, eventCursor: 0, frozenInput: { clientRequestId: 'request', intent: `Intent ${runId}`, boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, skillBundleHash: 'sha256:' + 'a'.repeat(64), ...extra });
const place = (placementId: string, resourceRef: Placement['resourceRef'], x = 0, y = 0): Placement => ({ placementId, resourceRef, position: { x, y }, width: 340, height: 250, collapsed: false, locked: false });
const artifact = (placementId: string, ref: ArtifactRef, x = 0, y = 0) => place(placementId, { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: 'page-1' }, x, y);
const a1 = { artifactId: 'a1', version: 1 }, a2 = { artifactId: 'a2', version: 1 }, process = { artifactId: 'code', version: 1 }, input = { artifactId: 'input', version: 3 };

test('source chip derives turn, acceptance time and frozen provenance without mutating data', () => {
  const r = run('r2', { acceptedAt: '2026-10-14T09:41:00Z', skillBundleHash: 'sha256:abcdef0123456789', frozenInput: {
    ...run('r2').frozenInput, intent: 'Design a facade.\nKeep the courtyard.', programArtifactRef: { artifactId: 'facade-program', version: 3 },
    selectedTarget: { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'doc', displayName: 'Tower.3dm' },
  }, executionSummaries: [{ targetObservation: { state: 'available', observedAt: '2026-10-14T09:40:00Z' } } as Run['executionSummaries'][number]] });
  const a = { runRefs: ['r1', 'r2'] } as CanvasTaskArea, file = { createdAt: '2026-10-14T10:00:00Z' } as Artifact;
  const before = structuredClone({ r, a, file }), chip = sourceChip(r, file, a)!;
  assert.equal(chip.label, '第 2 轮 · 09:41'); assert.equal(chip.runId, 'r2');
  assert.match(chip.title, /Design a facade\./); assert.doesNotMatch(chip.title, /Keep the courtyard/);
  assert.match(chip.title, /facade-program@v3/); assert.match(chip.title, /Tower\.3dm@2026-10-14T09:40:00Z/); assert.match(chip.title, /abcdef0/);
  assert.deepEqual({ r, a, file }, before);
});

test('source chip falls back to artifact time and omits absent provenance or foreign turns', () => {
  const r = run('r', { acceptedAt: undefined as unknown as string, skillBundleHash: undefined }), a = { runRefs: ['r'] } as CanvasTaskArea;
  const chip = sourceChip(r, { createdAt: '2026-10-14T09:42:00Z' } as Artifact, a)!;
  assert.equal(chip.label, '第 1 轮 · 09:42'); assert.equal(chip.title, 'Intent r');
  assert.equal(sourceChip(run('other'), undefined, a), undefined);
});

test('delivered results link to the card already showing them and unplaced results are counted, without duplicates', () => {
  const runs = [run('r1', { deliverableRefs: [a1, a2, a1], artifactRefs: [a1, process] })];
  const placements = [place('task', { kind: 'task', resourceId: 'r1' }), artifact('card-a1', a1, 0, 400), artifact('copy-a1', a1, 400, 400)];
  const [outputs] = projectTaskOutputs(placements, runs, []);
  assert.deepEqual(outputs, { taskPlacementId: 'task', runId: 'r1', placed: [{ ref: a1, placementId: 'card-a1' }], unplaced: [a2] });
});

test('process artifacts join only when placed, inputs never do, and resource cards resolve to their artifact', () => {
  const resources = [{ resourceId: 'res', artifactRef: process } as DesignResource];
  const runs = [run('r1', { artifactRefs: [process, input], frozenInput: { ...run('r1').frozenInput, inputArtifactRefs: [input] } })];
  const placements = [place('task', { kind: 'task', resourceId: 'r1' }), place('code-card', { kind: 'resource', resourceId: 'res' }), artifact('input-card', input)];
  assert.equal(placedArtifacts(placements, resources).get('code@1'), 'code-card');
  assert.deepEqual(projectTaskOutputs(placements, runs, resources).map(value => value.placed.map(item => item.placementId)), [['code-card']]);
  assert.deepEqual(projectTaskOutputs([place('task', { kind: 'task', resourceId: 'r1' })], [run('r1', { artifactRefs: [process] })], []), []);
});

test('each run is projected once, on its first task card; runs without placements or results are skipped', () => {
  const runs = [run('r1', { deliverableRefs: [a1] }), run('r2')];
  const placements = [place('t1', { kind: 'task', resourceId: 'r1' }), place('t1-copy', { kind: 'task', resourceId: 'r1' }), place('t2', { kind: 'task', resourceId: 'r2' }), place('t3', { kind: 'task', resourceId: 'missing' })];
  assert.deepEqual(projectTaskOutputs(placements, runs, []).map(value => value.taskPlacementId), ['t1']);
});

test('output links leave the task bottom and enter the side facing the result', () => {
  const task = { x: 0, y: 0, width: 340, height: 250 };
  assert.deepEqual(outputLinkSides(task, { x: 0, y: 300, width: 340, height: 250 }), { sourceHandle: '@side-bottom', targetHandle: '@side-top' });
  assert.deepEqual(outputLinkSides(task, { x: 500, y: 0, width: 340, height: 250 }), { sourceHandle: '@side-bottom', targetHandle: '@side-left' });
  assert.deepEqual(outputLinkSides(task, { x: -500, y: 0, width: 340, height: 250 }), { sourceHandle: '@side-bottom', targetHandle: '@side-right' });
  const boxes = new Map([['task', task], ['child', { x: 0, y: 320, width: 340, height: 250 }]]);
  const links = outputLinks([{ taskPlacementId: 'task', runId: 'r', placed: [{ ref: a1, placementId: 'child' }, { ref: a2, placementId: 'gone' }], unplaced: [] }], boxes);
  assert.deepEqual(links, [{ id: 'output:task:child', source: 'task', target: 'child', sourceHandle: '@side-bottom', targetHandle: '@side-top' }]);
});

test('new result cards take free slots right of the task card', () => {
  const task = { x: 100, y: 0, width: 340, height: 250 };
  const blocker = { x: 100, y: 310, width: 340, height: 250 };
  assert.deepEqual(outputSlots(task, [task, blocker], 2), [{ x: 470, y: 0 }, { x: 840, y: 0 }]);
  assert.equal(outputSlots(task, [task], 0).length, 0);
});

test('the expanded detail covers the whole run rather than one step', () => {
  const step = (stepId: string): TaskStep => ({ stepId, title: stepId, activity: '', proposedStatus: 'completed', status: 'completed', dependencies: [], artifactRefs: [], messageIds: [], toolCallIds: [] });
  const detail = runDetailTask(run('r1', { taskPlan: { schemaVersion: 'aimo/task-plan/v1', planId: 'p', runId: 'r1', revision: 1, goal: 'Whole goal', steps: [step('a'), step('b')], updatedAt: '2026-09-21T00:00:00Z' } }));
  assert.equal(detail.step, undefined);
  assert.equal(detail.title, 'Whole goal');
  assert.equal(detail.group, 'completed');
});

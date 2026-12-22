// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 5.2: content observation, external native edits and the baseline check before a cloud revision is applied.
// Simulated trusted host receipts exercise the cloud evidence rules; they are not native GH acceptance.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { ArtifactRef, ExecutionResult, ExecutionSnapshot, ExecutionSubmit, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../src/auth.js';
import { Auth } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { CloudError, Store, bytesHash, durableWrite } from '../src/store.js';
import { ContentBaselines } from '../src/design-workflows/content-baselines.js';
import type { ExecutionRecord } from '../src/records.js';
import { actor as user } from './support/round2.js';
import { workflowFixture } from './support/workflow-fixture.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222', targetGeneration: 3 };

/** A verified GH snapshot export of `content`, taken at document lifetime `generation`. */
async function snapshotExport(store: Store, artifacts: Artifacts, documentTarget: TargetAddress, projectId: string, content: string, generation = 3, owner = 'owner', format?: string) {
  const executionId = randomUUID(), runId = randomUUID(), sourceTarget = { ...documentTarget, targetGeneration: generation } as TargetAddress;
  // GH definitions export with gh_export_snapshot (.gh); Rhino documents with export_snapshot (.3dm).
  const rhino = documentTarget.kind === 'host_selector' && documentTarget.targetKind === 'Rhino', file = rhino ? 'model.3dm' : 'definition.gh';
  const base = { executionId, runId, conversationId: randomUUID(), agentId: 'agent', deadlineUtc: new Date(Date.now() + 60000).toISOString(), projectId, target: sourceTarget, operationOrCode: { kind: 'operation' as const, name: rhino ? 'export_snapshot' : 'gh_export_snapshot', version: '1.0.0', expectedGeneration: generation, parameters: { Path: 'aimo-managed-output' } }, inputBindings: [], managedOutput: { name: file } };
  const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
  // Stored like a Connector upload of this execution's output (no run-state side effects on the host service).
  const put = (name: string, text: string, kind: 'model' | 'json', mediaType: string): ArtifactRef => {
    const bytes = Buffer.from(text, 'utf8'), ref = { artifactId: randomUUID(), version: 1 };
    durableWrite(artifacts.path(ref), bytes, true);
    store.put('artifact', `${ref.artifactId}:1`, assertContract('Artifact', { ...ref, projectId, name, mediaType, kind, size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', origin: 'generated', previewRefs: [], sourceRunId: runId, sourceExecutionId: executionId, parentRefs: [], createdAt: new Date().toISOString() }));
    return ref;
  };
  const ref = put(file, content, 'model', 'application/octet-stream');
  const a = artifacts.get(ref);
  const documentId = documentTarget.kind === 'host_selector' && 'documentId' in documentTarget ? documentTarget.documentId : '';
  const dataRef = put('receipt.json', JSON.stringify(rhino ? { DocumentId: documentId, SourceModified: false, Format: format ?? '3dm', ByteLength: a.size, ContentHash: a.contentHash } : { DocumentId: documentId, SourceModified: false, SourceEnabled: false, ObjectCount: 3, Format: format ?? 'gh', ByteLength: a.size, ContentHash: a.contentHash }), 'json', 'application/json');
  const snapshot = assertContract<ExecutionSnapshot>('ExecutionSnapshot', { executionId, routerRunId: randomUUID(), revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [ref, dataRef] });
  const result = assertContract<ExecutionResult>('ExecutionResult', { snapshot, sourceEvidence: 'router_response', report: { success: true, status: 'succeeded', code: '', summary: 'Simulated native snapshot', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], dataArtifactRef: dataRef } });
  if (!store.get('run', runId)) store.put('run', runId, { projectId, principalId: owner, run: { runId } });
  store.put('execution', executionId, { submit, snapshot, result, sent: true, cancelRequested: false, toolCallId: 'snapshot', toolDigest: submit.requestDigest, readOnlySteps: [0] } satisfies ExecutionRecord);
  return { executionId, ref, hash: a.contentHash };
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-content-baseline-'));
  const store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'owner', projectIds: ['project'], google: { subject: 'owner' } }]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const baselines = new ContentBaselines(store, artifacts);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const capture = (content: string, generation = 3) => snapshotExport(store, artifacts, target, 'project', content, generation);
  /** A ledgered cloud write to the document (not proven read-only). */
  const write = async () => {
    const executionId = randomUUID();
    const base = { executionId, runId: randomUUID(), conversationId: randomUUID(), agentId: 'agent', deadlineUtc: new Date(Date.now() + 60000).toISOString(), projectId: 'project', target, operationOrCode: { kind: 'operation' as const, name: 'gh_set_value', version: '1.0.0', parameters: {} }, inputBindings: [] };
    const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
    store.put('execution', executionId, { submit, snapshot: { executionId, revision: 1, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }, sent: true, cancelRequested: false, toolCallId: 'write', toolDigest: submit.requestDigest, mutatesGh: true } satisfies ExecutionRecord);
    return executionId;
  };
  return { store, artifacts, baselines, capture, write };
}

test('5.2 lifecycle generation is never content evidence; only a verified snapshot establishes a baseline', async t => {
  const f = fixture(t);
  assert.throws(() => f.baselines.checkApply('project', target, 'sha256:' + 'a'.repeat(64)), denied('native_baseline_required'));
  const first = await f.capture('definition v1');
  const receipt = f.baselines.observe(actor, 'project', first.executionId, first.ref);
  assert.equal(receipt.observation.changed, false); assert.equal(receipt.observation.externalEdit, false);
  assert.equal(f.baselines.checkApply('project', target, first.hash).status, 'current');
  // Same lifetime generation, different bytes: the content changed although the generation did not.
  const edited = await f.capture('definition v1 edited in GH', 3);
  const observed = f.baselines.observe(actor, 'project', edited.executionId, edited.ref).observation;
  assert.equal(observed.generation, receipt.observation.generation);
  assert.equal(observed.changed, true); assert.equal(observed.externalEdit, true, 'no ledgered write explains it: a native edit');
  assert.equal(observed.previousContentHash, first.hash);
  // A different generation with identical bytes is not a content change either.
  const reopened = await f.capture('definition v1 edited in GH', 9);
  const same = f.baselines.observe(actor, 'project', reopened.executionId, reopened.ref).observation;
  assert.equal(same.changed, false); assert.equal(same.externalEdit, false);
  // Replay of an observation is idempotent and never rewrites history.
  assert.deepEqual(f.baselines.observe(actor, 'project', first.executionId, first.ref).observation, receipt.observation);
  assert.throws(() => f.baselines.observe(actor, 'project', first.executionId, edited.ref), (error: unknown) => error instanceof CloudError);
});

test('5.2 applying an older cloud revision over a native edit is an explicit conflict that keeps both sides', async t => {
  const f = fixture(t);
  const cloud = await f.capture('cloud baseline');
  f.baselines.observe(actor, 'project', cloud.executionId, cloud.ref);
  const native = await f.capture('native edit');
  f.baselines.observe(actor, 'project', native.executionId, native.ref);
  let conflict: CloudError | undefined;
  try { f.baselines.checkApply('project', target, cloud.hash); } catch (error) { conflict = error as CloudError; }
  assert.equal(conflict?.error.code, 'native_baseline_conflict');
  assert.match(conflict!.error.message, /Both versions are kept/);
  assert.deepEqual(conflict!.error.details, { executionId: native.executionId, expectedContentHash: cloud.hash, observedContentHash: native.hash, resolutionOptions: ['publish_native_as_new_version', 'rebase_cloud_revision', 'save_cloud_revision_as_copy'] });
  // Both observations remain; the native edit is the current head and the cloud revision is untouched.
  const observations = f.store.all<{ contentHash: string }>('design_content_observation').map(value => value.contentHash).sort();
  assert.deepEqual(observations, [cloud.hash, native.hash].sort());
  assert.equal(f.baselines.head('project', target)?.contentHash, native.hash);
  assert.equal(f.baselines.checkApply('project', target, native.hash).status, 'current');
});

test('5.2 a ledgered write after the last observation makes the baseline unverified until observed again', async t => {
  const f = fixture(t);
  const observed = await f.capture('before write');
  const sequence = f.baselines.observe(actor, 'project', observed.executionId, observed.ref).observation.sequence;
  const writeId = await f.write();
  assert.equal(f.baselines.current('project', target), undefined);
  assert.throws(() => f.baselines.checkApply('project', target, observed.hash), denied('native_baseline_unverified'));
  assert.equal(f.baselines.verifiedAfterWrite('project', target, writeId), undefined, 'a prior write is history until content is observed after it');
  // Our own write explains the change: the next observation is not an external edit, and it verifies the write.
  const after = await f.capture('after cloud write');
  const next = f.baselines.observe(actor, 'project', after.executionId, after.ref).observation;
  assert.equal(next.changed, true); assert.equal(next.externalEdit, false);
  assert.ok(f.baselines.verifiedAfterWrite('project', target, writeId));
  assert.equal(f.baselines.externalEditSince('project', target, sequence), undefined, 'a run admitted before our own write is not blocked by it');
  // A later native edit is found by any run admitted before it.
  const native = await f.capture('native edit after cloud write');
  const edit = f.baselines.observe(actor, 'project', native.executionId, native.ref).observation;
  assert.equal(f.baselines.externalEditSince('project', target, sequence)?.observationId, edit.observationId);
  assert.equal(f.baselines.externalEditSince('project', target, edit.sequence), undefined);
});

test('5.2 a native edit observed after admission stops the run\'s cloud write to that document and keeps the edit', async t => {
  const f = await workflowFixture(t, { mutating: true, grasshopper: true }); f.hold();
  const writer = await f.module('Writer');
  const frozen = await f.freeze('Guarded write', { documentRoles: [f.role()], nodes: [{ instanceId: 'write', title: 'Write', kind: 'module', moduleRef: { moduleId: writer.module.moduleId, version: 1 }, ports: [], parameters: { height: 2, width: 1 }, documentRoleId: 'model' }], relations: [], publicPorts: [] });
  const baselines = new ContentBaselines(f.service.store, f.service.artifacts);
  const before = await snapshotExport(f.service.store, f.service.artifacts, f.target, f.project.projectId, 'before admission', 4, user.principalId);
  baselines.observe(user, f.project.projectId, before.executionId, before.ref);
  const edit = await snapshotExport(f.service.store, f.service.artifacts, f.target, f.project.projectId, 'edited natively after admission', 4, user.principalId);
  const accepted = await f.runtime.submit(user, frozen.input);
  const observed = baselines.observe(user, f.project.projectId, edit.executionId, edit.ref);
  assert.equal(observed.observation.externalEdit, true);
  assert.deepEqual(observed.affectedRuns, [{ workflowRunId: accepted.runId, instancePaths: [['write']] }], 'the observation names the dependent run instance');
  await f.settled(accepted.runId);
  const run = f.service.getRun(user, accepted.runId).run;
  assert.equal(run.outcome, 'failed'); assert.equal(run.error?.code, 'native_baseline_conflict');
  assert.equal(f.submissions.length, 0, 'the cloud write was not applied over the native edit');
  assert.equal(baselines.head(f.project.projectId, f.target)?.contentHash, edit.hash, 'the native edit stays the current content');
});

test('5.2 a Rhino document snapshot export is content evidence too, with the same native-edit and conflict rules', async t => {
  const f = fixture(t);
  const rhinoTarget = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '33333333-3333-4333-8333-333333333333', targetGeneration: 2 } as TargetAddress;
  const first = await snapshotExport(f.store, f.artifacts, rhinoTarget, 'project', 'rhino model v1', 2);
  const observed = f.baselines.observe(actor, 'project', first.executionId, first.ref).observation;
  assert.equal(observed.contentHash, first.hash); assert.equal(observed.generation, 2);
  const edited = await snapshotExport(f.store, f.artifacts, rhinoTarget, 'project', 'rhino model edited by hand', 2);
  assert.equal(f.baselines.observe(actor, 'project', edited.executionId, edited.ref).observation.externalEdit, true);
  assert.throws(() => f.baselines.checkApply('project', rhinoTarget, first.hash), denied('native_baseline_conflict'));
  // A receipt that does not describe exactly a .3dm of that document is not content evidence.
  const forged = await snapshotExport(f.store, f.artifacts, rhinoTarget, 'project', 'forged', 2, 'owner', 'gh');
  assert.throws(() => f.baselines.observe(actor, 'project', forged.executionId, forged.ref), denied('native_snapshot_receipt_invalid'));
});

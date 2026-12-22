// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 3.5 (software part): exact identity check, controlled open plan and receipt verification, explicit rebind and
// publish-return from the bound document. Host receipts are simulated records and the archive reader is a fake
// sidecar standing in for GH_IO; nothing here is a Windows/GH acceptance.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { ArtifactRef, ExecutionResult, ExecutionSnapshot, ExecutionSubmit, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../src/auth.js';
import { Auth } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { CloudError, Store, bytesHash, durableWrite } from '../src/store.js';
import { DesignModules } from '../src/design-workflows/modules.js';
import { NativeModuleReturns } from '../src/design-workflows/native-module-returns.js';
import { NativeModuleOpens } from '../src/design-workflows/native-open.js';
import type { ExecutionRecord } from '../src/records.js';

// The offline archive reader is operator-provisioned; this fake reads a JSON "archive" whose `facts` stand in for GH_IO facts.
const readerDirectory = mkdtempSync(join(tmpdir(), 'aimo-native-open-reader-'));
const readerService = join(readerDirectory, 'AiMo.Compile.Service.dll'), readerDotnet = join(readerDirectory, 'fake-dotnet.mjs');
writeFileSync(readerService, 'fake sidecar');
writeFileSync(readerDotnet, `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const format = process.argv.at(-1), bytes = readFileSync(0);
let facts; try { facts = JSON.parse(bytes.toString('utf8')).facts; } catch { process.exit(3); }
if (!facts) process.exit(3);
process.stdout.write(JSON.stringify({ contentHash: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), format, byteLength: bytes.length, ...facts }));
`);
chmodSync(readerDotnet, 0o755);
process.env.AIMO_GH_ARCHIVE_READER = readerService; process.env.AIMO_DOTNET = readerDotnet;
process.on('exit', () => rmSync(readerDirectory, { recursive: true, force: true }));

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const hostInstanceId = '11111111-1111-4111-8111-111111111111';
const ghHost: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId, targetKind: 'Grasshopper', scope: 'Host' } as TargetAddress;
const slider = (value: number) => ({ id: '00000001-0000-4000-8000-000000000000', name: 'Height', nickname: 'H', minimum: 0, maximum: 100, value });
const archive = (marker: string, value = 12) => JSON.stringify({ marker, facts: { objectCount: 3, parameters: [slider(value)], ports: [], trees: [{ ownerId: '00000002-0000-4000-8000-000000000000', branches: [{ path: [0, 0], items: [] }, { path: [0, 1], items: [] }] }], dependencies: { libraries: [], objectTypes: [], complete: true } } });

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-native-open-'));
  const store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'owner', projectIds: ['project'], google: { subject: 'owner' } }]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const modules = new DesignModules(store, (user, project) => auth.authorize(user, project), artifacts);
  const returns = new NativeModuleReturns(store, modules, artifacts);
  const opens = new NativeModuleOpens(store, modules, artifacts, returns);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  /** Stored like a Connector output of one execution, or (without a run) like a user upload. */
  const put = (runId: string | undefined, executionId: string | undefined, name: string, text: string, kind: 'model' | 'json', mediaType: string): ArtifactRef => {
    const bytes = Buffer.from(text), ref = { artifactId: randomUUID(), version: 1 };
    durableWrite(artifacts.path(ref), bytes, true);
    store.put('artifact', `${ref.artifactId}:1`, assertContract('Artifact', { ...ref, projectId: 'project', name, mediaType, kind, size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', previewRefs: [], parentRefs: [], createdAt: new Date().toISOString(),
      ...(runId && executionId ? { origin: 'generated', sourceRunId: runId, sourceExecutionId: executionId } : { origin: 'uploaded', uploadedBy: 'owner' }) }));
    return ref;
  };
  const record = async (target: TargetAddress, call: ExecutionSubmit['operationOrCode'], inputBindings: ExecutionSubmit['inputBindings'], outputs: (runId: string, executionId: string) => { refs: ArtifactRef[]; data: ArtifactRef }, managedOutput?: { name: string }) => {
    const executionId = randomUUID(), runId = randomUUID();
    const base = { executionId, runId, conversationId: randomUUID(), agentId: 'agent', deadlineUtc: new Date(Date.now() + 60000).toISOString(), projectId: 'project', target, operationOrCode: call, inputBindings, ...(managedOutput ? { managedOutput } : {}) };
    const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
    const { refs, data } = outputs(runId, executionId);
    const snapshot = assertContract<ExecutionSnapshot>('ExecutionSnapshot', { executionId, routerRunId: randomUUID(), revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [...refs, data] });
    const result = assertContract<ExecutionResult>('ExecutionResult', { snapshot, sourceEvidence: 'router_response', report: { success: true, status: 'succeeded', code: '', summary: 'Simulated host receipt', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], dataArtifactRef: data } });
    store.put('run', runId, { projectId: 'project', principalId: 'owner', run: { runId } });
    store.put('execution', executionId, { submit, snapshot, result, sent: true, cancelRequested: false, toolCallId: 'native', toolDigest: submit.requestDigest } satisfies ExecutionRecord);
    return executionId;
  };
  /** A module pinned to the exact archive bytes. */
  const module = () => {
    const entry = put(undefined, undefined, 'definition.gh', archive('pinned'), 'model', 'application/octet-stream');
    return { entry, created: modules.create(actor, 'project', { kind: 'gh_definition', title: 'Facade', entry: 'definition.gh', files: [{ path: 'definition.gh', artifactRef: entry }], ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'unknown' }) };
  };
  /** A simulated `gh_open_exact_definition` receipt; `receipt`/`call` override what the host reported or was asked. */
  const open = async (moduleId: string, receipt: Record<string, unknown> = {}, call: Record<string, unknown> = {}) => {
    const plan = opens.plan(actor, { moduleId, version: 1 });
    const documentId = randomUUID();
    const executionId = await record(ghHost, { ...plan.call, parameters: { ...plan.call.parameters, ...call } } as ExecutionSubmit['operationOrCode'], plan.inputBindings, (runId, id) => ({ refs: [], data: put(runId, id, 'result.json', JSON.stringify({ DocumentId: documentId, ContentHash: plan.entry.contentHash, ByteLength: plan.entry.byteLength, Format: 'gh', ObjectCount: 3, Enabled: false, Modified: false, CanvasFocus: 'unavailable', ...receipt }), 'json', 'application/json') }));
    return { executionId, documentId };
  };
  /** A simulated `gh_export_snapshot` of the opened document. */
  const snapshot = async (documentId: string, text: string, sourceModified = false, generation = 1) => {
    const target = { kind: 'host_selector', deviceId: 'device', hostInstanceId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId, targetGeneration: generation } as TargetAddress;
    let snapshotRef!: ArtifactRef;
    const executionId = await record(target, { kind: 'operation', name: 'gh_export_snapshot', version: '1.0.0', expectedGeneration: generation, parameters: { Path: 'aimo-managed-output' } }, [], (runId, id) => {
      snapshotRef = put(runId, id, 'definition.gh', text, 'model', 'application/octet-stream');
      const a = artifacts.get(snapshotRef);
      return { refs: [snapshotRef], data: put(runId, id, 'receipt.json', JSON.stringify({ DocumentId: documentId, SourceModified: sourceModified, SourceEnabled: false, ObjectCount: 3, Format: 'gh', ByteLength: a.size, ContentHash: a.contentHash }), 'json', 'application/json') };
    }, { name: 'definition.gh' });
    return { executionId, snapshotRef };
  };
  return { store, artifacts, modules, returns, opens, module, open, snapshot };
}

test('3.5 the controlled open plan pins exact bytes and declares its effects; focus is truthfully unavailable', t => {
  const f = fixture(t), { entry, created } = f.module();
  const plan = f.opens.plan(actor, { moduleId: created.module.moduleId, version: 1 });
  const artifact = f.artifacts.get(entry);
  assert.deepEqual(plan.call, { kind: 'operation', name: 'gh_open_exact_definition', version: '1.0.0', parameters: { Path: '', ExpectedContentHash: artifact.contentHash, ExpectedByteLength: artifact.size } });
  assert.deepEqual(plan.inputBindings, [{ artifactRef: entry, slot: { kind: 'parameter', pointer: '/Path' } }], 'only the pinned entry is bound, never a same-named file');
  assert.equal(plan.effects.mutability, 'mutating');
  assert.deepEqual(plan.effects.excluded, ['solve', 'save', 'file_path', 'canvas_focus']);
  assert.deepEqual(plan.focus, { capability: 'focus_native_ui', available: false, reason: 'gh_canvas_focus_schedules_solution' });
  assert.throws(() => f.opens.plan(actor, { moduleId: created.module.moduleId, version: 1 }, 'other-project'), denied('module_project_mismatch'));
});

test('3.5 an open receipt is accepted only for the exact bytes, without solving, saving or focus effects', async t => {
  const f = fixture(t), { created } = f.module(), ref = { moduleId: created.module.moduleId, version: 1 };
  const good = await f.open(ref.moduleId);
  assert.equal(f.opens.verifyOpen(actor, ref, 'project', good.executionId).documentId, good.documentId);
  for (const [receipt, code] of [
    [{ ContentHash: 'sha256:' + 'f'.repeat(64) }, 'native_open_receipt_invalid'],
    [{ Enabled: true }, 'native_open_effects_unverified'],
    [{ Modified: true }, 'native_open_effects_unverified'],
    [{ CanvasFocus: 'focused' }, 'native_open_effects_unverified'],
    [{ DocumentId: 'not-a-uuid' }, 'native_open_receipt_invalid'],
  ] as const) {
    const bad = await f.open(ref.moduleId, receipt);
    assert.throws(() => f.opens.verifyOpen(actor, ref, 'project', bad.executionId), denied(code), JSON.stringify(receipt));
  }
  const otherBytes = await f.open(ref.moduleId, {}, { ExpectedContentHash: 'sha256:' + 'e'.repeat(64) });
  assert.throws(() => f.opens.verifyOpen(actor, ref, 'project', otherBytes.executionId), denied('native_open_operation_invalid'));
});

test('3.5 rebind requires the unmodified snapshot of the opened document; publish-return then creates a new version and keeps the old', async t => {
  const f = fixture(t), { entry, created } = f.module(), ref = { moduleId: created.module.moduleId, version: 1 };
  assert.throws(() => f.opens.bindingView(actor, ref), denied('native_binding_missing'), 'no binding is inferred');
  assert.throws(() => f.returns.origin(actor, ref.moduleId, 1), denied('native_return_baseline_unverified'), 'an upload has no native origin until it is rebound');
  const opened = await f.open(ref.moduleId);
  // A different document, a modified document, or different content are refused and keep both sides.
  const elsewhere = await f.snapshot(randomUUID(), archive('elsewhere'));
  assert.throws(() => f.opens.rebind(actor, ref, { clientRequestId: 'r1', openExecutionId: opened.executionId, snapshotExecutionId: elsewhere.executionId, snapshotRef: elsewhere.snapshotRef }), denied('native_rebind_target_mismatch'));
  const modified = await f.snapshot(opened.documentId, archive('modified'), true);
  assert.throws(() => f.opens.rebind(actor, ref, { clientRequestId: 'r2', openExecutionId: opened.executionId, snapshotExecutionId: modified.executionId, snapshotRef: modified.snapshotRef }), denied('native_rebind_content_mismatch'));
  const edited = await f.snapshot(opened.documentId, archive('edited', 40));
  assert.throws(() => f.opens.rebind(actor, ref, { clientRequestId: 'r3', openExecutionId: opened.executionId, snapshotExecutionId: edited.executionId, snapshotRef: edited.snapshotRef }), denied('native_rebind_content_mismatch'));
  assert.equal(f.store.all('design_native_module_binding').length, 0);
  // GH re-serializes the bytes on save; equal archived facts bind the exact version to this live document.
  const unchanged = await f.snapshot(opened.documentId, archive('resaved-by-gh'));
  const origin = f.opens.rebind(actor, ref, { clientRequestId: 'bind', openExecutionId: opened.executionId, snapshotExecutionId: unchanged.executionId, snapshotRef: unchanged.snapshotRef });
  assert.equal(origin.generation, 1);
  assert.equal(f.opens.rebind(actor, ref, { clientRequestId: 'bind', openExecutionId: opened.executionId, snapshotExecutionId: unchanged.executionId, snapshotRef: unchanged.snapshotRef }).moduleRef.version, 1, 'rebind replays');
  assert.equal(f.opens.bindingView(actor, ref).documentId, opened.documentId);
  assert.equal(f.returns.baselines.head('project', { kind: 'host_selector', deviceId: 'device', hostInstanceId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: opened.documentId, targetGeneration: 1 } as TargetAddress)?.snapshotRef.artifactId, unchanged.snapshotRef.artifactId, 'the bound snapshot is the content baseline');
  // The user edits the definition in GH and publishes the return: a new immutable version, the old one intact.
  const returned = await f.snapshot(opened.documentId, archive('returned', 55));
  const receipt = f.returns.publish(actor, ref.moduleId, { clientRequestId: 'publish', expectedRevision: 0, sourceVersion: 1, executionId: returned.executionId, snapshotRef: returned.snapshotRef });
  assert.equal(receipt.version.version, 2); assert.equal(receipt.verification, 'source_only');
  assert.deepEqual(f.modules.read(actor, ref).manifest.files[0]!.artifactRef, entry, 'version 1 still pins the original bytes');
  // A snapshot of another document lifetime cannot publish against this origin.
  const reopened = await f.snapshot(opened.documentId, archive('reopened', 60), false, 2);
  assert.throws(() => f.returns.publish(actor, ref.moduleId, { clientRequestId: 'publish-2', expectedRevision: 1, sourceVersion: 2, executionId: reopened.executionId, snapshotRef: reopened.snapshotRef }), denied('native_return_target_changed'));
});

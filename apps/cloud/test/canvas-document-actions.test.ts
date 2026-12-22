// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Artifact, CapabilityCatalog, DiscoveryResult, ExecutionResult, TargetAddress } from '@aimo/contracts';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';
import { readViewCapture, VIEW_CAPTURE_MEDIA_TYPE } from '../src/canvas/view-capture.js';
import { CanvasDocumentActions } from '../src/canvas/document-actions.js';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { bytesHash, CloudError, durableWrite, id, now } from '../src/store.js';
import type { ExecutionRecord } from '../src/records.js';

const host = '11111111-1111-4111-8111-111111111111';
const oldDocument = '22222222-2222-4222-8222-222222222222';
const newDocument = '33333333-3333-4333-8333-333333333333';

test('a document identity is returned only after one host-confirmed action and fresh exact discovery', async t => {
  const f = fixture(t), source = target(f.deviceId, oldDocument), created = target(f.deviceId, newDocument);
  let dispatched = 0;
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, dispatched ? [source, created] : [source], [operation('new_document', '1.0.0', 'RhinoDocument', { TemplatePath: { type: 'string' } }, ['TemplatePath'])]));
  t.mock.method(f.service.devices, 'submit', execution => {
    dispatched++;
    complete(f.service, execution, { DocumentId: newDocument, DocumentName: 'Untitled', DocumentPath: '', Modified: false });
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const request = { clientRequestId: 'new-rhino', action: 'new' as const, target: source };
  const first = await f.actions.execute(f.actor, f.projectId, request);
  assert.equal(first.target && 'documentId' in first.target ? first.target.documentId : '', newDocument);
  assert.equal(first.operation.name, 'new_document');
  assert.equal(dispatched, 1);
  assert.deepEqual(await f.actions.execute(f.actor, f.projectId, request), first);
  assert.equal(dispatched, 1, 'same user action must never dispatch twice');
});

test('missing capability and an unsaved close refusal never produce a successful identity change', async t => {
  const f = fixture(t), selected = ghTarget(f.deviceId, oldDocument), executor = ghTarget(f.deviceId, newDocument);
  let dispatches = 0;
  t.mock.method(f.service.devices, 'discover', async (_deviceId, requested) => {
    const includeClose = requested && requested.kind === 'host_selector' && requested.scope === 'GhDocument' && requested.documentId === newDocument;
    return discovery(f.deviceId, [selected, executor], includeClose ? [operation('gh_close_document', '1.0.0', 'GhDocument', { DocumentId: { type: 'string' } }, ['DocumentId'])] : []);
  });
  t.mock.method(f.service.devices, 'submit', execution => {
    dispatches++;
    const result = successful(execution.submit.executionId);
    result.snapshot.outcome = 'failed';
    result.report = { ...result.report!, success: false, status: 'failed', code: 'DocumentUnsavedChanges', summary: 'That definition has unsaved changes; save it before closing.' };
    const saved = f.service.store.require<ExecutionRecord>('execution', execution.submit.executionId);
    saved.sent = true; saved.snapshot = result.snapshot; saved.result = result; f.service.store.put('execution', execution.submit.executionId, saved);
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'close-gh', action: 'close', target: selected }), error => error instanceof CloudError && error.error.code === 'DocumentUnsavedChanges');
  assert.equal(dispatches, 1);
  assert.equal(f.service.store.all<{ receipt?: unknown }>('canvas_document_action').some(value => !!value.receipt), false);

  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'new-without-capability', action: 'new', target: selected }), error => error instanceof CloudError && error.error.code === 'document_capability_unavailable');
  assert.equal(dispatches, 1, 'missing capability must fail before creating or sending an execution');
});

function fixture(t: Parameters<typeof test>[1] extends (arg: infer T) => unknown ? T : never) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-document-actions-'));
  const options: ConstructorParameters<typeof AiMoSessionService>[0] = {
    dataDirectory: directory, initialize: true, publicUrl: 'http://localhost',
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }],
    piFactory: { history: () => [], open: async () => { throw new Error('No model'); } },
  };
  let service = new AiMoSessionService(options);
  const login = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Canvas');
  const pairing = service.devices.pairing('owner', 'Studio');
  const paired = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: 'studio', connectorInstanceId: id(), connectorVersion: 'test' });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  return { service, actor, projectId: project.projectId, deviceId: paired.deviceId, actions: new CanvasDocumentActions(service), reopen: async () => { await service.close(); service = new AiMoSessionService({ ...options, initialize: false }); return service; } };
}

function target(deviceId: string, documentId: string): TargetAddress {
  return { kind: 'host_selector', deviceId, hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId };
}
function ghTarget(deviceId: string, documentId: string): TargetAddress {
  return { kind: 'host_selector', deviceId, hostInstanceId: host, targetKind: 'Grasshopper', scope: 'GhDocument', documentId };
}
function operation(name: string, version: string, scope: 'RhinoDocument' | 'GhDocument', properties: Record<string, unknown>, required: string[]) {
  return { name, version, source: 'host' as const, targetKind: scope === 'RhinoDocument' ? 'Rhino' as const : 'Grasshopper' as const, scope, parameterSchema: { type: 'object', properties, required, additionalProperties: false }, resultSchema: { type: 'object' }, fileParameterPointers: [], description: name, mutability: 'mutating' as const };
}
function discovery(deviceId: string, targets: TargetAddress[], operations: CapabilityCatalog['operations']): DiscoveryResult {
  return {
    targets: { deviceId, observedAt: now(), completeness: 'complete', targets: targets.map(value => ({ target: value, availability: 'Ready', displayName: 'Document', observation: { state: 'available', observedAt: now() } })) },
    capabilities: { deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: [], supportsHostContinuation: false },
  };
}
function successful(executionId: string): ExecutionResult {
  return { sourceEvidence: 'router_response', snapshot: { executionId, revision: 1, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: now() }, artifactRefs: [] }, report: { success: true, status: 'succeeded', code: '', summary: 'Host confirmed.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } };
}
function complete(service: AiMoSessionService, execution: ExecutionRecord, payload: Record<string, unknown>): void {
  const bytes = Buffer.from(JSON.stringify(payload)), ref = { artifactId: id(), version: 1 };
  const artifact: Artifact = { ...ref, projectId: execution.submit.projectId, name: 'result.json', mediaType: 'application/json', kind: 'json', size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], sourceRunId: execution.submit.runId, sourceExecutionId: execution.submit.executionId, createdAt: now() };
  durableWrite(service.artifacts.path(ref), bytes, true); service.store.put('artifact', ref.artifactId + ':1', artifact);
  const result = successful(execution.submit.executionId); result.snapshot.artifactRefs = [ref]; result.report!.dataArtifactRef = ref;
  const saved = service.store.require<ExecutionRecord>('execution', execution.submit.executionId);
  saved.sent = true; saved.snapshot = result.snapshot; saved.result = result; service.store.put('execution', execution.submit.executionId, saved);
}


test('snapshot action freezes the observed lifetime, verifies returned bytes and retries without redispatch', async t => {
  const f = fixture(t), source = { ...ghTarget(f.deviceId, oldDocument), targetGeneration: 7 } as TargetAddress;
  const capability = { ...operation('gh_export_snapshot', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']), mutability: 'read_only' as const };
  let dispatched = 0;
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, [source], [capability]));
  t.mock.method(f.service.devices, 'submit', execution => {
    dispatched++;
    assert.equal(execution.submit.operationOrCode.kind, 'operation');
    if (execution.submit.operationOrCode.kind !== 'operation') throw Error('operation expected');
    assert.equal(execution.submit.operationOrCode.expectedGeneration, 7);
    const ref = f.service.artifacts.createManaged(f.projectId, execution.submit.runId, 'captured.gh', 'simulated native definition', 'model', 'application/octet-stream');
    const artifact = f.service.artifacts.get(ref);
    f.service.store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...artifact, sourceExecutionId: execution.submit.executionId });
    complete(f.service, execution, { DocumentId: oldDocument, SourceModified: true, SourceEnabled: false, ObjectCount: 2, Format: 'gh', ByteLength: artifact.size, ContentHash: artifact.contentHash });
    const row = f.service.store.require<ExecutionRecord>('execution', execution.submit.executionId);
    row.snapshot.routerRunId = id(); row.result!.snapshot.routerRunId = row.snapshot.routerRunId;
    row.snapshot.artifactRefs.push(ref); row.result!.snapshot.artifactRefs = row.snapshot.artifactRefs;
    f.service.store.put('execution', execution.submit.executionId, row);
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const request = { clientRequestId: 'snapshot-one', action: 'snapshot' as const, target: source, name: 'captured.gh' };
  const receipt = await f.actions.execute(f.actor, f.projectId, request);
  assert.equal(receipt.action, 'snapshot'); assert.equal(receipt.artifactRefs.length, 1);
  assert.deepEqual(receipt.target, source); assert.match(receipt.message, /快照/);
  assert.deepEqual(await f.actions.execute(f.actor, f.projectId, request), receipt); assert.equal(dispatched, 1);
});

test('snapshot action rejects missing generation, stale lifetimes and mutating-only capabilities before dispatch', async t => {
  const f = fixture(t), source = ghTarget(f.deviceId, oldDocument);
  const capability = { ...operation('gh_export_snapshot', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']), mutability: 'read_only' as const };
  let observed = source, advertised: CapabilityCatalog['operations'] = [capability];
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, [observed], advertised));
  t.mock.method(f.service.devices, 'submit', () => { throw Error('must not dispatch'); });
  const request = { clientRequestId: 'snapshot-rejected', action: 'snapshot' as const, target: source, name: 'captured.gh' };
  await assert.rejects(f.actions.execute(f.actor, f.projectId, request), error => error instanceof CloudError && error.error.code === 'document_generation_unavailable');
  observed = { ...source, targetGeneration: 7 } as TargetAddress;
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { ...request, target: { ...source, targetGeneration: 6 } as TargetAddress }), error => error instanceof CloudError && error.error.code === 'document_target_stale');
  advertised = [{ ...capability, mutability: 'mutating' }];
  await assert.rejects(f.actions.execute(f.actor, f.projectId, request), error => error instanceof CloudError && error.error.code === 'document_capability_unavailable');
  assert.equal(f.service.store.all('execution').length, 0);
});

/** Completes a snapshot execution with one managed output and a typed receipt built from that output. */
function completeSnapshot(f: ReturnType<typeof fixture>, execution: ExecutionRecord, name: string, receipt: (artifact: Artifact) => Record<string, unknown>): void {
  const ref = f.service.artifacts.createManaged(f.projectId, execution.submit.runId, name, 'simulated native bytes', 'model', 'application/octet-stream');
  const artifact = f.service.artifacts.get(ref);
  f.service.store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...artifact, sourceExecutionId: execution.submit.executionId });
  complete(f.service, execution, receipt(artifact));
  const row = f.service.store.require<ExecutionRecord>('execution', execution.submit.executionId);
  row.snapshot.routerRunId = id(); row.result!.snapshot.routerRunId = row.snapshot.routerRunId;
  row.snapshot.artifactRefs.push(ref); row.result!.snapshot.artifactRefs = row.snapshot.artifactRefs;
  f.service.store.put('execution', execution.submit.executionId, row);
}

test('Rhino snapshot maps to the read-only export_snapshot with the observed generation and one verified .3dm artifact', async t => {
  const f = fixture(t), source = { ...target(f.deviceId, oldDocument), targetGeneration: 4 } as TargetAddress;
  const capability = { ...operation('export_snapshot', '1.0.0', 'RhinoDocument', { Path: { type: 'string' } }, ['Path']), mutability: 'read_only' as const };
  let dispatched = 0, corrupt = false;
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, [source], [capability]));
  t.mock.method(f.service.devices, 'submit', execution => {
    dispatched++;
    const call = execution.submit.operationOrCode;
    if (call.kind !== 'operation') throw Error('operation expected');
    assert.equal(call.name, 'export_snapshot'); assert.equal(call.expectedGeneration, 4);
    assert.deepEqual(call.parameters, { Path: 'aimo-managed-output' }); assert.match(execution.submit.managedOutput!.name, /\.3dm$/);
    completeSnapshot(f, execution, execution.submit.managedOutput!.name, artifact => ({ DocumentId: oldDocument, SourcePath: 'C:\\Models\\tower.3dm', SourceModified: true, ObjectCount: 3, Format: '3dm', ByteLength: artifact.size, ContentHash: corrupt ? 'sha256:' + 'f'.repeat(64) : artifact.contentHash }));
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const request = { clientRequestId: 'rhino-snapshot', action: 'snapshot' as const, target: source, name: 'tower-snapshot.3dm' };
  const receipt = await f.actions.execute(f.actor, f.projectId, request);
  assert.equal(receipt.operation.name, 'export_snapshot'); assert.equal(receipt.artifactRefs.length, 1);
  assert.deepEqual(receipt.target, source); assert.match(receipt.message, /Rhino 文档快照/);
  assert.deepEqual(await f.actions.execute(f.actor, f.projectId, request), receipt); assert.equal(dispatched, 1);

  await assert.rejects(f.actions.execute(f.actor, f.projectId, { ...request, clientRequestId: 'rhino-snapshot-gh-name', name: 'tower.gh' }), error => error instanceof CloudError && error.error.code === 'document_output_incompatible');
  corrupt = true;
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { ...request, clientRequestId: 'rhino-snapshot-corrupt' }), error => error instanceof CloudError && error.error.code === 'native_snapshot_receipt_invalid');
});

test('a device-path GH open runs on the Host target only when that host has no open definition', async t => {
  const f = fixture(t), ghHost: TargetAddress = { kind: 'host_selector', deviceId: f.deviceId, hostInstanceId: host, targetKind: 'Grasshopper', scope: 'Host' };
  const opened = ghTarget(f.deviceId, newDocument), existing = ghTarget(f.deviceId, oldDocument);
  const resourceId = id(), timestamp = now();
  f.service.store.put('design_resource', resourceId, { resourceId, projectId: f.projectId, kind: 'file', title: 'Tower.gh', revision: 0, location: { deviceId: f.deviceId, path: 'C:\\Projects\\Tower.gh' }, createdAt: timestamp, updatedAt: timestamp });
  const hostOpen = { ...operation('gh_open_document_path', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']), scope: 'Host' as const, targetKind: 'Any' as const, fileParameterPointers: ['/Path'] };
  const docOpen = { ...operation('gh_open_document', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']), fileParameterPointers: ['/Path'] };
  let observed: TargetAddress[] = [ghHost];
  const submitted: ExecutionRecord[] = [];
  t.mock.method(f.service.devices, 'supportsDevicePathInput', () => true);
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, observed, [hostOpen, docOpen]));
  t.mock.method(f.service.devices, 'submit', execution => {
    submitted.push(execution);
    observed = [...observed, opened];
    complete(f.service, execution, { DocumentId: newDocument, DisplayName: 'Tower', FilePath: 'C:\\Projects\\Tower.gh', Modified: false, OpenDocumentCount: 1 });
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const receipt = await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'gh-host-open', action: 'open', target: ghHost, resourceId });
  const call = submitted[0]!.submit.operationOrCode;
  if (call.kind !== 'operation') throw Error('operation expected');
  assert.equal(call.name, 'gh_open_document_path'); assert.equal(call.expectedGeneration, 1); assert.deepEqual(call.parameters, { Path: '' });
  assert.deepEqual(submitted[0]!.submit.target, ghHost);
  assert.deepEqual(submitted[0]!.submit.deviceFileInputs, [{ slot: { kind: 'parameter', pointer: '/Path' }, path: 'C:\\Projects\\Tower.gh' }]);
  assert.deepEqual(receipt.target, opened);
  assert.equal(f.service.store.require<{ liveDocument?: { documentId: string } }>('design_resource', resourceId).liveDocument?.documentId, newDocument);

  // With a definition already open on that host, the existing document-scope open runs there instead.
  observed = [ghHost, existing];
  await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'gh-host-open-existing', action: 'open', target: ghHost, resourceId });
  const second = submitted[1]!.submit.operationOrCode;
  assert.equal(second.kind === 'operation' ? second.name : '', 'gh_open_document');
  assert.deepEqual(submitted[1]!.submit.target, existing);

  // The Host target never opens uploads, and other Host actions are still refused.
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'gh-host-save', action: 'save_as', target: ghHost, name: 'x.gh' }), error => error instanceof CloudError && error.error.code === 'document_target_invalid');
  assert.equal(submitted.length, 2);
  assert.equal(submitted.length, 2);
});

test('mutating document actions carry the exact generation the host requires (host-integration 9.6 / P7)', async t => {
  const f = fixture(t), selected = { ...ghTarget(f.deviceId, oldDocument), targetGeneration: 4 } as TargetAddress;
  const hostTarget: TargetAddress = { kind: 'host_selector', deviceId: f.deviceId, hostInstanceId: host, targetKind: 'Grasshopper', scope: 'Host' };
  const create = { ...operation('gh_create_document', '1.1.0', 'GhDocument', {}, []), scope: 'Host' as const };
  const saveAs = operation('gh_save_document_as', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']);
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, [selected, hostTarget], [create, saveAs]));
  const submitted: Array<{ name: string; expectedGeneration?: number }> = [];
  t.mock.method(f.service.devices, 'submit', execution => {
    const call = execution.submit.operationOrCode;
    if (call.kind === 'operation') submitted.push({ name: call.name, expectedGeneration: call.expectedGeneration });
    throw Error('stop after dispatch');
  });
  await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'gh-new', action: 'new', target: selected }).catch(() => undefined);
  await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'gh-save-as', action: 'save_as', target: selected, name: 'copy.gh' }).catch(() => undefined);
  assert.deepEqual(submitted, [{ name: 'gh_create_document', expectedGeneration: 1 }, { name: 'gh_save_document_as', expectedGeneration: 4 }]);
});

test('save-as goes to the merged save operation, or to the legacy one an older plugin advertises (host-integration 9.4)', async t => {
  const f = fixture(t), selected = { ...ghTarget(f.deviceId, oldDocument), targetGeneration: 2 } as TargetAddress;
  const merged = operation('gh_save_document', '1.1.0', 'GhDocument', { Path: { type: 'string' } }, []);
  const legacy = operation('gh_save_document_as', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']);
  let operations = [merged, legacy];
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, [selected], operations));
  const submitted: Array<{ name: string; version: string; parameters: unknown; managedOutput?: unknown }> = [];
  t.mock.method(f.service.devices, 'submit', execution => {
    const call = execution.submit.operationOrCode;
    if (call.kind === 'operation') submitted.push({ name: call.name, version: call.version, parameters: call.parameters, managedOutput: execution.submit.managedOutput });
    throw Error('stop after dispatch');
  });
  await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'merged', action: 'save_as', target: selected, name: 'a.gh' }).catch(() => undefined);
  operations = [legacy];
  await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'legacy', action: 'save_as', target: selected, name: 'b.gh' }).catch(() => undefined);
  operations = [];
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'neither', action: 'save_as', target: selected, name: 'c.gh' }),
    error => error instanceof CloudError && error.error.code === 'document_capability_unavailable' && /gh_save_document@1\.1\.0/.test(error.message));
  assert.deepEqual(submitted, [
    { name: 'gh_save_document', version: '1.1.0', parameters: { Path: 'aimo-managed-output' }, managedOutput: { name: 'a.gh' } },
    { name: 'gh_save_document_as', version: '1.0.0', parameters: { Path: 'aimo-managed-output' }, managedOutput: { name: 'b.gh' } },
  ]);
});

function viewFixture(t: Parameters<typeof fixture>[0], options: { count?: number; longNames?: boolean; page?: boolean; invalidCamera?: boolean; changeAfter?: number; labels?: boolean; driftCamera?: boolean; driftSelection?: boolean } = {}) {
  const f = fixture(t), source = { ...target(f.deviceId, oldDocument), targetGeneration: 7 } as TargetAddress;
  const ids = Array.from({ length: options.count ?? 3 }, () => id()), viewportId = id(), modeId = id();
  let dispatched = 0, missing: string[] = [];
  const calls: ExecutionRecord['submit']['operationOrCode'][] = [];
  const properties: Record<string, Record<string, unknown>> = {
    get_display_state: {}, get_selected_objects_info: { IncludeLights: { type: 'boolean' }, Page: { type: 'object' } },
    capture_viewport: { ViewName: { type: 'string' }, AnnotateIds: { type: 'array', maxItems: 50, items: { type: 'string' } }, FitSelection: { const: false }, ZoomExtents: { const: false } },
    query_objects: { Ids: { type: 'array' }, Page: { type: 'object' } },
    prepare_viewport: { ViewportId: { type: 'string' }, ViewName: { type: 'string' }, DisplayModeId: { type: 'string' }, DisplayMode: { type: 'string' }, Projection: { type: 'string' }, LensLengthMillimeters: { type: 'number' }, CameraLocation: { type: 'object', required: ['X', 'Y', 'Z'] }, CameraTarget: { type: 'object', required: ['X', 'Y', 'Z'] }, CameraUp: { type: 'object', required: ['X', 'Y', 'Z'] } },
    select_objects: { Ids: { type: 'array' }, Replace: { const: true } },
  };
  const capabilities = Object.entries(properties).map(([name, props]) => ({ ...operation(name, ['get_display_state', 'prepare_viewport'].includes(name) ? '1.0.0' : '1.1.0', 'RhinoDocument', props, []), mutability: name === 'prepare_viewport' ? 'mutating' as const : 'read_only' as const }));
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, [{ ...source, targetGeneration: options.changeAfter !== undefined && dispatched >= options.changeAfter ? 8 : 7 } as TargetAddress], capabilities));
  const readReports = (after = false) => [
        { Success: true, Payload: { ActiveViewKnown: true, ActiveViewName: 'Perspective', ActiveViewportId: viewportId, Viewports: [{ Id: viewportId, Name: 'Perspective', IsActiveView: true, IsPageView: options.page ?? false, CameraValid: !options.invalidCamera, CameraLocation: { X: after && options.driftCamera ? 11 : 10, Y: 20, Z: 30 }, CameraTarget: { X: 0, Y: 0, Z: 0 }, CameraUp: { X: 0, Y: 0, Z: 1 }, LensLengthMillimeters: 50, Projection: 'Perspective', DisplayMode: 'Shaded', DisplayModeId: modeId }] } },
        { Success: true, Payload: { Objects: ids.map((Id, n) => ({ Id: after && options.driftSelection && n === 0 ? newDocument : Id, ObjectType: 'Brep', Layer: 'Building::Columns', Name: options.longNames ? `Column ${n} ` + '柱'.repeat(500) : `Column ${n}` })), TotalCount: ids.length, Truncated: false } },
      ];
  t.mock.method(f.service.devices, 'submit', execution => {
    dispatched++; const call = execution.submit.operationOrCode; calls.push(structuredClone(call));
    const steps = call.kind === 'sequence' ? call.steps : [call];
    for (const step of steps) assert.equal('expectedGeneration' in step ? step.expectedGeneration : undefined, 7);
    if (call.kind === 'sequence' && call.steps[0].kind === 'operation' && call.steps[0].name === 'get_display_state') {
      assert.deepEqual(call.steps[1], { kind: 'operation', name: 'get_selected_objects_info', version: '1.1.0', expectedGeneration: 7, parameters: { IncludeLights: false, Page: { Offset: 0, Limit: 1000 } } });
      complete(f.service, execution, { Ok: true, CompletedSteps: 2, FailedStepIndex: -1, Reports: readReports() });
    } else if (call.kind === 'sequence' && call.steps[0].kind === 'operation' && call.steps[0].name === 'capture_viewport') {
      const capture = call.steps[0];
      assert.deepEqual(call.steps.slice(1).map(step => step.kind === 'operation' ? step.name : ''), ['get_display_state', 'get_selected_objects_info']);
      assert.deepEqual(capture.parameters, { ViewName: 'Perspective', AnnotateIds: options.labels === false ? [] : ids.slice(0, 50), FitSelection: false, ZoomExtents: false });
      const image = f.service.artifacts.createManaged(f.projectId, execution.submit.runId, 'preview-0.png', 'scripted image', 'image', 'image/png');
      f.service.store.put('artifact', `${image.artifactId}:1`, { ...f.service.artifacts.get(image), sourceExecutionId: execution.submit.executionId });
      complete(f.service, execution, { Ok: true, CompletedSteps: 3, FailedStepIndex: -1, Reports: [{ Success: true, Payload: { Width: 800, Height: 600, AnnotatedCount: (capture.parameters.AnnotateIds as string[]).length, ViewName: 'Perspective' } }, ...readReports(true)] });
      const row = f.service.store.require<ExecutionRecord>('execution', execution.submit.executionId); row.snapshot.artifactRefs.push(image); row.result!.snapshot.artifactRefs = row.snapshot.artifactRefs; f.service.store.put('execution', execution.submit.executionId, row);
    } else if (call.kind === 'operation' && call.name === 'query_objects') {
      const found = (call.parameters.Ids as string[]).filter(value => !missing.includes(value));
      complete(f.service, execution, { Objects: found.map(Id => ({ Id })), TotalCount: found.length, Truncated: false });
    } else if (call.kind === 'sequence') {
      assert.equal(call.steps[0].kind, 'operation');
      const prepare = call.steps[0] as import('@aimo/contracts').OperationCall;
      assert.deepEqual(prepare.parameters, { ViewportId: viewportId, DisplayModeId: modeId, Projection: 'Perspective', LensLengthMillimeters: 50, CameraLocation: { X: 10, Y: 20, Z: 30 }, CameraTarget: { X: 0, Y: 0, Z: 0 }, CameraUp: { X: 0, Y: 0, Z: 1 } });
      const select = call.steps[1] as import('@aimo/contracts').OperationCall | undefined;
      if (select) assert.deepEqual(select.parameters, { Ids: ids.filter(value => !missing.includes(value)), Replace: true });
      complete(f.service, execution, { Ok: true, Reports: [{ Success: true, Payload: {} }, ...(select ? [{ Success: true, Payload: { SelectedCount: (select.parameters.Ids as string[]).length } }] : [])] });
    } else throw Error('Unexpected view call');
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const request = { clientRequestId: 'capture', action: 'view_capture' as const, target: source, ...(options.labels === false ? { labelSelection: false } : {}) };
  const capture = () => f.actions.execute(f.actor, f.projectId, request);
  return { ...f, request, source, ids, calls, capture, setMissing: (values: string[]) => { missing = values; } };
}

test('view capture stores a validated derived record and deduplicates concurrent requests and retries', async t => {
  const f = viewFixture(t), [receipt, same] = await Promise.all([f.capture(), f.capture()]);
  assert.deepEqual(receipt, same); assert.deepEqual(await f.capture(), receipt); assert.equal(f.calls.length, 2);
  assert.equal(receipt.operation.name, 'capture_viewport'); assert.equal(receipt.artifactRefs.length, 1);
  const record = readViewCapture(f.service.artifacts, f.actor, f.projectId, receipt.viewCaptureRef!);
  assert.deepEqual(record.imageRef, receipt.artifactRefs[0]); assert.equal(record.labelled, 3); assert.equal(record.selection.total, 3);
  assert.deepEqual(record.document, { deviceId: f.deviceId, hostInstanceId: host, targetKind: 'Rhino', documentId: oldDocument });
  assert.deepEqual(f.service.artifacts.get(receipt.viewCaptureRef!).parentRefs, receipt.artifactRefs);
});
for (const [label, options, code] of [
  ['generation change', { changeAfter: 1 }, 'view_capture_document_changed'],
  ['page viewport', { page: true }, 'view_capture_page_viewport'],
  ['invalid camera', { invalidCamera: true }, 'view_capture_camera_invalid'],
] as const) test(`view capture refuses ${label} before capture and stores no image or record`, async t => {
  const f = viewFixture(t, options);
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.error.code === code);
  assert.equal(f.calls.length, 1);
  assert.equal(f.service.store.all<Artifact>('artifact').filter(value => value.mediaType === 'image/png' || value.mediaType === VIEW_CAPTURE_MEDIA_TYPE).length, 0);
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.error.code === code); assert.equal(f.calls.length, 1);
});
test('view capture caps the stored selection at 1000 and labels at 50', async t => {
  const f = viewFixture(t, { count: 1005 }), receipt = await f.capture(), record = readViewCapture(f.service.artifacts, f.actor, f.projectId, receipt.viewCaptureRef!);
  assert.equal(record.selection.objects.length, 1000); assert.equal(record.selection.total, 1005); assert.equal(record.selection.truncated, true); assert.equal(record.labelled, 50);
});
test('view capture can disable selection labels', async t => {
  const f = viewFixture(t, { labels: false }), receipt = await f.capture();
  assert.equal(readViewCapture(f.service.artifacts, f.actor, f.projectId, receipt.viewCaptureRef!).labelled, 0);
});
for (const deleted of [0, 1, 3]) test(`view restore filters ${deleted} deleted objects and restores the exact camera`, async t => {
  const f = viewFixture(t), captured = await f.capture(); f.setMissing(f.ids.slice(0, deleted));
  const request = { clientRequestId: 'restore', action: 'view_restore' as const, target: f.source, artifactRef: captured.viewCaptureRef! };
  const receipt = await f.actions.execute(f.actor, f.projectId, request);
  assert.deepEqual(receipt.restore, { selected: 3 - deleted, missing: f.ids.slice(0, deleted) });
  assert.equal(f.calls.length, 4); assert.deepEqual(await f.actions.execute(f.actor, f.projectId, request), receipt); assert.equal(f.calls.length, 4);
  if (deleted === 3) assert.equal((f.calls[3] as import('@aimo/contracts').SequenceCall).steps.length, 2);
});
test('view restore rejects a different document without issuing an execution', async t => {
  const f = viewFixture(t), captured = await f.capture();
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'restore-other', action: 'view_restore', target: { ...f.source, documentId: newDocument } as TargetAddress, artifactRef: captured.viewCaptureRef! }), error => error instanceof CloudError && error.error.code === 'view_restore_document_mismatch');
  assert.equal(f.calls.length, 2);
});
test('view actions reject Grasshopper rather than invoking a lifecycle action', async t => {
  const f = fixture(t);
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'gh-view', action: 'view_capture', target: ghTarget(f.deviceId, oldDocument) }), error => error instanceof CloudError && error.error.code === 'view_action_target_invalid');
  assert.equal(f.service.store.all('execution').length, 0);
});

test('project copy retains the device location and live identity and can open by resourceId', async t => {
  const f = fixture(t), source = target(f.deviceId, oldDocument), opened = target(f.deviceId, newDocument);
  const location = { deviceId: f.deviceId, path: 'D:\\Models\\site.3dm' }, liveDocument = { deviceId: f.deviceId, hostInstanceId: host, targetKind: 'Rhino' as const, documentId: oldDocument };
  const graph = new DesignResourceGraph(f.service.store, (actor, projectId) => { f.service.project(actor, projectId); }, f.service.artifacts, { deviceOnline: () => true, document: () => ({ observed: true, filePath: location.path }) });
  const original = graph.create(f.actor, f.projectId, 'file', 'Site', undefined, undefined, { fromDocument: liveDocument });
  const copy = graph.copy(f.actor, original.resourceId, { clientRequestId: 'copy-path', expectedRevision: original.revision, title: 'Site copy' });
  assert.deepEqual(copy.location, location); assert.deepEqual(copy.liveDocument, liveDocument);
  let dispatched = false;
  t.mock.method(f.service.devices, 'supportsDevicePathInput', () => true);
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, dispatched ? [source, opened] : [source], [{ ...operation('open_document', '1.0.0', 'RhinoDocument', { Path: { type: 'string' } }, ['Path']), fileParameterPointers: ['/Path'] }]));
  t.mock.method(f.service.devices, 'submit', execution => { dispatched = true; assert.deepEqual(execution.submit.deviceFileInputs, [{ slot: { kind: 'parameter', pointer: '/Path' }, path: location.path }]); complete(f.service, execution, { DocumentId: newDocument }); });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const receipt = await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'open-copy', action: 'open', target: source, resourceId: copy.resourceId });
  assert.deepEqual(receipt.target, opened); assert.equal(dispatched, true);
});

test('acceptance freezes view-capture context and resume reuses it without reading the artifact again', async t => {
  const f = viewFixture(t), capture = await f.capture(), project = f.service.project(f.actor, f.projectId);
  const conversation = f.service.createConversation(f.actor, f.projectId, { title: 'Captured view' });
  const prompts: string[] = [];
  t.mock.method(f.service as unknown as { start(runId: string, prompt: string): void }, 'start', (_runId, prompt) => { prompts.push(prompt); });
  const accepted = f.service.submit(f.actor, conversation.conversationId, { clientRequestId: 'send-capture', intent: 'Review this view', boardId: project.defaultBoardId, expectedBoardRevision: f.service.board(f.actor, project.defaultBoardId).revision, inputArtifactRefs: [capture.artifactRefs[0]!, capture.viewCaptureRef!], selectionRefs: [], annotations: [], preference: 'auto' });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(prompts[0]!, /Rhino view capture:.*Perspective.*Shaded/);
  const row = f.service.store.require<import('../src/records.js').RunRecord>('run', accepted.runId); row.run.phase = 'interrupted'; f.service.store.put('run', accepted.runId, row);
  t.mock.method(f.service.artifacts, 'path', () => { throw Error('Must not reread a frozen input on resume'); });
  f.service.resume(f.actor, accepted.runId, { resumeRequestId: 'resume-capture', expectedRunRevision: row.run.revision });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts.length, 2); assert.equal(prompts[1], prompts[0]);
});

test('view restore with an empty captured selection restores the view without querying and explicitly clears the selection', async t => {
  const f = viewFixture(t, { count: 0 }), capture = await f.capture();
  const receipt = await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'restore-empty', action: 'view_restore', target: f.source, artifactRef: capture.viewCaptureRef! });
  assert.deepEqual(receipt.restore, { selected: 0, missing: [] }); assert.equal(f.calls.length, 3);
  assert.equal((f.calls[2] as import('@aimo/contracts').SequenceCall).steps.length, 2);
});
test('view restore rejects a capture artifact from another accessible project before dispatch', async t => {
  const f = viewFixture(t), capture = await f.capture(), other = f.service.createProject(f.actor, 'Other');
  const ref = capture.viewCaptureRef!, artifact = f.service.artifacts.get(ref);
  f.service.store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...artifact, projectId: other.projectId });
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'cross-project', action: 'view_restore', target: f.source, artifactRef: ref }), error => error instanceof CloudError && error.error.code === 'artifact_forbidden');
  assert.equal(f.calls.length, 2);
});
test('view restore rejects an image in place of a capture record before dispatch', async t => {
  const f = viewFixture(t), capture = await f.capture();
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'wrong-media', action: 'view_restore', target: f.source, artifactRef: capture.artifactRefs[0]! }), error => error instanceof CloudError && error.error.code === 'view_capture_record_invalid');
  assert.equal(f.calls.length, 2);
});
test('view action retry reconciles the original stage rather than dispatching another read', async t => {
  const f = viewFixture(t); let first = true;
  t.mock.method(f.service.devices, 'wait', async executionId => { if (first) { first = false; throw new CloudError(504, 'execution_unresolved', 'execution', 'The result is delayed.'); } return f.service.store.require<ExecutionRecord>('execution', executionId).result!; });
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.error.code === 'document_action_unresolved');
  assert.equal(f.calls.length, 1); const receipt = await f.capture(); assert.ok(receipt.viewCaptureRef); assert.equal(f.calls.length, 2);
});
test('capture refuses a missing document generation before dispatch', async t => {
  const f = viewFixture(t);
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, [target(f.deviceId, oldDocument)], []));
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.error.code === 'document_generation_unavailable'); assert.equal(f.calls.length, 0);
});

test('capture can read and restore 1000 objects with long UTF-8 names beyond the lifecycle receipt bound', async t => {
  const f = viewFixture(t, { count: 1000, longNames: true }), capture = await f.capture();
  const record = readViewCapture(f.service.artifacts, f.actor, f.projectId, capture.viewCaptureRef!);
  assert.equal(record.selection.objects.length, 1000); assert.ok(f.service.artifacts.get(capture.viewCaptureRef!).size > 524_288);
  const receipt = await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'restore-long-selection', action: 'view_restore', target: f.source, artifactRef: capture.viewCaptureRef! });
  assert.deepEqual(receipt.restore, { selected: 1000, missing: [] });
});

for (const drift of ['camera', 'selection'] as const) test(`capture refuses ${drift} drift at an unchanged generation and withholds the record`, async t => {
  const f = viewFixture(t, { driftCamera: drift === 'camera', driftSelection: drift === 'selection' });
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.status === 409 && error.error.category === 'conflict' && error.error.code === 'view_capture_view_changed');
  assert.equal(f.calls.length, 2);
  assert.equal(f.service.store.all<Artifact>('artifact').filter(value => value.mediaType === VIEW_CAPTURE_MEDIA_TYPE).length, 0);
  assert.equal(f.service.store.all<Artifact>('artifact').filter(value => value.mediaType === 'image/png').length, 1, 'the PNG remains execution evidence');
});

for (const code of ['connector_busy', 'device_offline'] as const) test(`a proven non-dispatched ${code} stage can retry with a new execution identity`, async t => {
  const f = viewFixture(t), submit = f.service.devices.submit.bind(f.service.devices); let refused: string | undefined;
  t.mock.method(f.service.devices, 'submit', execution => {
    if (f.calls.length !== 1 || refused) { submit(execution); return; }
    refused = execution.submit.executionId;
    const row = f.service.store.require<ExecutionRecord>('execution', refused), failure = new CloudError(code === 'connector_busy' ? 409 : 503, code, code === 'connector_busy' ? 'busy' : 'transport', 'Try again.');
    row.snapshot = { ...row.snapshot, dispatchState: 'terminal', outcome: 'failed', resultCompleteness: 'complete', error: failure.error };
    row.result = { snapshot: row.snapshot, report: null, sourceEvidence: 'not_dispatched' }; f.service.store.put('execution', refused, row);
  });
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.error.code === code && error.error.retryPolicy === 'retry_same_request');
  const stored = f.service.store.all<{ failure?: unknown; executions: string[] }>('canvas_view_action')[0]!;
  assert.equal(stored.failure, undefined); assert.equal(stored.executions.length, 1); assert.equal(f.calls.length, 1);
  const receipt = await new CanvasDocumentActions(f.service).execute(f.actor, f.projectId, f.request);
  assert.notEqual(receipt.executionId, refused); assert.equal(f.calls.length, 2);
  assert.equal(f.service.store.require<ExecutionRecord>('execution', refused!).sent, false);
  assert.equal(f.service.store.all('execution').length, 3, 'the refused execution remains immutable evidence');
});

test('record storage capacity failure reuses completed capture stages after capacity returns', async t => {
  const f = viewFixture(t), create = f.service.artifacts.createManaged.bind(f.service.artifacts); let full = true;
  t.mock.method(f.service.artifacts, 'createManaged', (...args) => { if (args[5] === VIEW_CAPTURE_MEDIA_TYPE && full) throw new CloudError(507, 'artifact_capacity', 'storage', 'Full.'); return create(...args); });
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.error.code === 'artifact_capacity');
  assert.equal(f.calls.length, 2); assert.equal(f.service.store.all<{ failure?: unknown }>('canvas_view_action')[0]!.failure, undefined);
  full = false;
  t.mock.method(f.service.devices, 'discover', async () => { throw Error('Completed stages must not be rediscovered'); });
  const receipt = await new CanvasDocumentActions(f.service).execute(f.actor, f.projectId, f.request);
  assert.ok(receipt.viewCaptureRef); assert.equal(f.calls.length, 2);
  assert.equal(f.service.store.all<Artifact>('artifact').filter(value => value.mediaType === VIEW_CAPTURE_MEDIA_TYPE).length, 1);
});

for (const action of ['view_capture', 'view_restore'] as const) test(`${action} finalizes after service restart following a crash after the final host result`, async t => {
  const f = viewFixture(t), capture = action === 'view_restore' ? await f.capture() : undefined;
  const request = capture ? { clientRequestId: 'restore-crash', action, target: f.source, artifactRef: capture.viewCaptureRef! } : f.request;
  const expectedCalls = capture ? 4 : 2, discover = f.service.devices.discover.bind(f.service.devices);
  t.mock.method(f.service.devices, 'discover', async (...args) => { if (f.calls.length === expectedCalls) throw Error('Simulated crash after final result'); return discover(...args); });
  await assert.rejects(f.actions.execute(f.actor, f.projectId, request), /Simulated crash/);
  assert.equal(f.calls.length, expectedCalls);
  const service = await f.reopen();
  t.mock.method(service.devices, 'discover', async () => { throw Error('The document may now be closed or changed; do not replay a completed stage'); });
  t.mock.method(service.devices, 'submit', () => { throw Error('Must not dispatch again after restart'); });
  const actions = new CanvasDocumentActions(service), receipt = await actions.execute(f.actor, f.projectId, request);
  assert.equal(receipt.action, action); assert.equal(receipt.observation.completeness, 'unknown', 'do not fabricate a fresh observation after the crash');
  if (action === 'view_capture') assert.ok(receipt.viewCaptureRef); else assert.deepEqual(receipt.restore, { selected: 3, missing: [] });
  assert.deepEqual(await actions.execute(f.actor, f.projectId, request), receipt);
});

test('a persisted incomplete stage reconciles its original execution after service restart', async t => {
  const f = viewFixture(t), wait = f.service.devices.wait.bind(f.service.devices); let completed: ExecutionResult | undefined, executionId = '';
  t.mock.method(f.service.devices, 'wait', async id => {
    const result = await wait(id);
    if (f.calls.length === 2) {
      executionId = id; completed = structuredClone(result);
      const row = f.service.store.require<ExecutionRecord>('execution', id);
      row.result!.snapshot.resultCompleteness = 'incomplete'; row.snapshot.resultCompleteness = 'incomplete'; f.service.store.put('execution', id, row);
      return row.result!;
    }
    return result;
  });
  await assert.rejects(f.capture(), error => error instanceof CloudError && error.error.code === 'document_action_unresolved');
  const service = await f.reopen(); let queries = 0;
  t.mock.method(service.devices, 'reconcile', async id => {
    queries++; assert.equal(id, executionId);
    const row = service.store.require<ExecutionRecord>('execution', id); row.snapshot = completed!.snapshot; row.result = completed!; service.store.put('execution', id, row); return completed!;
  });
  t.mock.method(service.devices, 'discover', async () => { throw Error('Reconciliation must not depend on a new live generation'); });
  t.mock.method(service.devices, 'submit', () => { throw Error('Never replay an uncertain execution'); });
  const receipt = await new CanvasDocumentActions(service).execute(f.actor, f.projectId, f.request);
  assert.equal(receipt.executionId, executionId); assert.equal(queries, 1); assert.ok(receipt.viewCaptureRef);
});

for (const fault of ['once', 'repeated', 'unauthorized'] as const) test(`superseded post-action discovery is bounded and never repeats the host action: ${fault}`, async t => {
  const f = fixture(t), source = target(f.deviceId, oldDocument), created = target(f.deviceId, newDocument);
  let dispatched = 0, observations = 0;
  t.mock.method(f.service.devices, 'discover', async (_deviceId, requested, fresh) => {
    if (dispatched && !requested) {
      assert.equal(fresh, true, 'Receipt publication requires a fresh authenticated observation');
      observations++;
      if (fault !== 'once' || observations === 1) throw new CloudError(fault === 'unauthorized' ? 403 : 409,
        fault === 'unauthorized' ? 'device_revoked' : 'discovery_superseded', fault === 'unauthorized' ? 'auth' : 'conflict', 'Discovery was refused.');
    }
    return discovery(f.deviceId, dispatched ? [source, created] : [source], [operation('new_document', '1.0.0', 'RhinoDocument', { TemplatePath: { type: 'string' } }, ['TemplatePath'])]);
  });
  t.mock.method(f.service.devices, 'submit', execution => {
    dispatched++; complete(f.service, execution, { DocumentId: newDocument, DocumentName: 'Untitled', DocumentPath: '', Modified: false });
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const request = { clientRequestId: 'post-action-' + fault, action: 'new' as const, target: source };
  if (fault === 'once') {
    const receipt = await f.actions.execute(f.actor, f.projectId, request);
    assert.equal(receipt.target && 'documentId' in receipt.target ? receipt.target.documentId : '', newDocument);
    assert.deepEqual(await f.actions.execute(f.actor, f.projectId, request), receipt, 'A replay returns the same stored receipt');
  } else {
    await assert.rejects(f.actions.execute(f.actor, f.projectId, request), error => error instanceof CloudError
      && error.error.code === (fault === 'unauthorized' ? 'device_revoked' : 'discovery_superseded'));
    assert.equal(f.service.store.all<{ receipt?: unknown }>('canvas_document_action').some(value => !!value.receipt), false);
  }
  assert.equal(dispatched, 1, 'Observation recovery must never repeat the host effect');
  assert.equal(observations, fault === 'unauthorized' ? 1 : 2, 'Retry only one superseded read');
});

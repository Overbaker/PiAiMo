// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// design-workflow 8.6: dispatch-time byte hashes of device-path files and version-change handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract } from '@aimo/contracts';
import type { Artifact, CapabilityCatalog, DesignFileVersion, DiscoveryResult, ExecutionResult, TargetAddress } from '@aimo/contracts';
import { CanvasDocumentActions } from '../src/canvas/document-actions.js';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { bytesHash, CloudError, durableWrite, id, now } from '../src/store.js';
import type { ExecutionRecord } from '../src/records.js';
import { DesignResourceGraph, type DesignHostObservations } from '../src/design-workflows/resource-graph.js';

const host = '11111111-1111-4111-8111-111111111111';
const openDocument = '33333333-3333-4333-8333-333333333333';
const path = 'C:\\models\\site.3dm';
const version = (content: string, mtime = '2026-09-25T01:00:00.000Z'): DesignFileVersion => ({ size: Buffer.byteLength(content), mtime, sha256: bytesHash(Buffer.from(content)) });

function fixture(t: Parameters<typeof test>[1] extends (arg: infer T) => unknown ? T : never) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-device-file-reads-'));
  const service = new AiMoSessionService({
    dataDirectory: directory, initialize: true, publicUrl: 'http://localhost',
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }],
    piFactory: { history: () => [], open: async () => { throw new Error('No model'); } },
  });
  const login = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Canvas');
  const pairing = service.devices.pairing('owner', 'Studio');
  const paired = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: 'studio', connectorInstanceId: id(), connectorVersion: 'test' });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const documents = new Map<string, string | undefined>();
  const hosts: DesignHostObservations = { deviceOnline: () => true, document: (_actor, _project, identity) => documents.has(identity.documentId) ? { observed: true, generation: 1, ...(documents.get(identity.documentId) ? { filePath: documents.get(identity.documentId)! } : {}) } : { observed: false } };
  const graph = new DesignResourceGraph(service.store, (who, projectId) => { service.project(who, projectId); }, service.artifacts, hosts);
  return { service, actor, projectId: project.projectId, deviceId: paired.deviceId, actions: new CanvasDocumentActions(service), graph, documents };
}
const rhino = (deviceId: string, documentId: string): TargetAddress => ({ kind: 'host_selector', deviceId, hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId });
function discovery(deviceId: string, targets: TargetAddress[]): DiscoveryResult {
  const operations: CapabilityCatalog['operations'] = [{ name: 'open_document', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties: { Path: { type: 'string' } }, required: ['Path'], additionalProperties: false }, resultSchema: { type: 'object' }, fileParameterPointers: ['/Path'], description: 'open', mutability: 'mutating' }];
  return {
    targets: { deviceId, observedAt: now(), completeness: 'complete', targets: targets.map(value => ({ target: value, availability: 'Ready', displayName: 'Document', observation: { state: 'available', observedAt: now() } })) },
    capabilities: { deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: [], supportsHostContinuation: false },
  };
}
/** A host-confirmed open whose Connector reported the bytes it handed to the host (or none, like an older Connector). */
function opened(service: AiMoSessionService, execution: ExecutionRecord, documentId: string, reads?: ExecutionResult['deviceFileReads']): void {
  const bytes = Buffer.from(JSON.stringify({ DocumentId: documentId, DocumentName: 'site', DocumentPath: path, Modified: false })), ref = { artifactId: id(), version: 1 };
  const artifact: Artifact = { ...ref, projectId: execution.submit.projectId, name: 'result.json', mediaType: 'application/json', kind: 'json', size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], sourceRunId: execution.submit.runId, sourceExecutionId: execution.submit.executionId, createdAt: now() };
  durableWrite(service.artifacts.path(ref), bytes, true); service.store.put('artifact', ref.artifactId + ':1', artifact);
  const result: ExecutionResult = { sourceEvidence: 'router_response', snapshot: { executionId: execution.submit.executionId, revision: 1, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: now() }, artifactRefs: [ref] }, report: { success: true, status: 'succeeded', code: '', summary: 'Opened.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], dataArtifactRef: ref }, ...(reads ? { deviceFileReads: reads } : {}) };
  // The same validation the gateway applies to a Connector result.
  (service as unknown as { validateExecutionResult(execution: ExecutionRecord, result: ExecutionResult): void }).validateExecutionResult(execution, assertContract('ExecutionResult', result));
  const saved = service.store.require<ExecutionRecord>('execution', execution.submit.executionId);
  saved.sent = true; saved.snapshot = result.snapshot; saved.result = result; service.store.put('execution', execution.submit.executionId, saved);
}

test('8.6 the hash read at dispatch becomes the file version; a changed hash makes its intent links stale', async t => {
  const f = fixture(t), source = rhino(f.deviceId, id());
  const site = f.graph.create(f.actor, f.projectId, 'file', 'Site', undefined, undefined, { location: { deviceId: f.deviceId, path } });
  const brief = f.graph.create(f.actor, f.projectId, 'file', 'Brief', undefined, undefined, { location: { deviceId: f.deviceId, path: 'C:\\models\\brief.3dm' } });
  let content = 'site bytes v1', mtime = '2026-09-25T01:00:00.000Z', dispatched = 0, documentId = openDocument;
  t.mock.method(f.service.devices, 'supportsDevicePathInput', () => true);
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, dispatched ? [source, rhino(f.deviceId, documentId)] : [source]));
  t.mock.method(f.service.devices, 'submit', (execution: ExecutionRecord) => {
    dispatched++;
    assert.deepEqual(execution.submit.deviceFileInputs, [{ slot: { kind: 'parameter', pointer: '/Path' }, path }]);
    opened(f.service, execution, documentId, [{ slot: { kind: 'parameter', pointer: '/Path' }, path, version: version(content, mtime) }]);
  });
  t.mock.method(f.service.devices, 'wait', async (executionId: string) => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const request = { clientRequestId: 'open-site', action: 'open' as const, target: source, resourceId: site.resourceId };
  const first = await f.actions.execute(f.actor, f.projectId, request);
  assert.deepEqual(first.fileRead, { resourceId: site.resourceId, read: version('site bytes v1'), changed: true }, 'the first read establishes the version');
  assert.deepEqual(await f.actions.execute(f.actor, f.projectId, request), first, 'a replay neither dispatches nor records again');
  assert.equal(dispatched, 1);
  let resource = f.graph.list(f.actor, f.projectId).resources.find(value => value.resourceId === site.resourceId)!;
  assert.deepEqual(resource.observedVersion, version('site bytes v1')); assert.equal(resource.observedEvidence, 'execution');
  f.graph.relate(f.actor, f.projectId, { relationId: 'site-brief', kind: 'references', sourceResourceId: site.resourceId, targetResourceId: brief.resourceId, purpose: 'input_data', provenance: 'user' });
  const link = () => f.graph.list(f.actor, f.projectId).relations.find(value => value.relationId === 'site-brief')!;
  assert.equal(link().stale, false);
  // Same bytes, touched mtime: not a new content version, the link stays current.
  documentId = id(); mtime = '2026-09-25T02:00:00.000Z';
  const touched = await f.actions.execute(f.actor, f.projectId, { ...request, clientRequestId: 'open-again' });
  assert.equal(touched.fileRead?.changed, false);
  assert.equal(link().stale, false);
  mtime = '2026-09-25T03:00:00.000Z';
  // The file was edited on the device: the hash read at dispatch differs and becomes the new version.
  content = 'site bytes v2 edited in Rhino'; documentId = id();
  const edited = await f.actions.execute(f.actor, f.projectId, { ...request, clientRequestId: 'open-edited' });
  assert.deepEqual(edited.fileRead, { resourceId: site.resourceId, read: version('site bytes v2 edited in Rhino', mtime), prior: version('site bytes v1', '2026-09-25T02:00:00.000Z'), changed: true });
  resource = f.graph.list(f.actor, f.projectId).resources.find(value => value.resourceId === site.resourceId)!;
  assert.deepEqual(resource.observedVersion, version('site bytes v2 edited in Rhino', mtime));
  assert.equal(link().stale, true); assert.deepEqual(link().affectedResourceIds, [brief.resourceId]);
  assert.equal(f.service.store.all('design_file_read').length, 3);
});

test('8.6 without a reported read nothing is recorded, and a read of an unbound path is refused', async t => {
  const f = fixture(t), source = rhino(f.deviceId, id());
  const site = f.graph.create(f.actor, f.projectId, 'file', 'Site', undefined, undefined, { location: { deviceId: f.deviceId, path } });
  let dispatched = 0, reads: ExecutionResult['deviceFileReads'];
  t.mock.method(f.service.devices, 'supportsDevicePathInput', () => true);
  t.mock.method(f.service.devices, 'discover', async () => discovery(f.deviceId, dispatched ? [source, rhino(f.deviceId, openDocument)] : [source]));
  t.mock.method(f.service.devices, 'submit', (execution: ExecutionRecord) => { dispatched++; opened(f.service, execution, openDocument, reads); });
  t.mock.method(f.service.devices, 'wait', async (executionId: string) => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const legacy = await f.actions.execute(f.actor, f.projectId, { clientRequestId: 'older-connector', action: 'open', target: source, resourceId: site.resourceId });
  assert.equal(legacy.fileRead, undefined);
  assert.equal(f.graph.list(f.actor, f.projectId).resources.find(value => value.resourceId === site.resourceId)!.observedVersion, undefined, 'no version is guessed');
  reads = [{ slot: { kind: 'parameter', pointer: '/Path' }, path: 'C:\\models\\other.3dm', version: version('other') }];
  await assert.rejects(f.actions.execute(f.actor, f.projectId, { clientRequestId: 'forged-read', action: 'open', target: source, resourceId: site.resourceId }), (error: unknown) => error instanceof CloudError && error.error.code === 'result_file_read_forbidden');
  assert.equal(f.service.store.all('design_file_read').length, 0);
});

test('8.6 an unsaved document cannot become a file resource; a saved one takes its path from discovery', t => {
  const f = fixture(t);
  const unsaved = { deviceId: f.deviceId, hostInstanceId: host, targetKind: 'Rhino' as const, documentId: id() };
  f.documents.set(unsaved.documentId, undefined);
  assert.throws(() => f.graph.create(f.actor, f.projectId, 'file', 'Unsaved', undefined, undefined, { fromDocument: unsaved }), (error: unknown) => error instanceof CloudError && error.error.code === 'document_path_unavailable');
  const saved = { ...unsaved, documentId: id() };
  f.documents.set(saved.documentId, path);
  const resource = f.graph.create(f.actor, f.projectId, 'file', 'Saved', undefined, undefined, { fromDocument: saved });
  assert.deepEqual(resource.location, { deviceId: f.deviceId, path });
  assert.equal(resource.observedVersion, undefined, 'discovery never reads bytes');
});

test('8.6 an upload read whose bytes differ from its recorded hash is an integrity failure, never a new version', t => {
  const f = fixture(t);
  const bytes = Buffer.from('uploaded site'), ref = { artifactId: id(), version: 1 };
  durableWrite(f.service.artifacts.path(ref), bytes, true);
  f.service.store.put('artifact', ref.artifactId + ':1', { ...ref, projectId: f.projectId, name: 'site.3dm', mediaType: 'application/octet-stream', kind: 'model', size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', origin: 'uploaded', previewRefs: [], parentRefs: [], uploadedBy: 'owner', createdAt: now() } satisfies Artifact);
  const upload = f.graph.create(f.actor, f.projectId, 'file', 'Uploaded site', undefined, undefined, { location: { upload: ref } });
  const runId = id(); f.service.store.put('run', runId, { projectId: f.projectId, principalId: 'owner', run: { runId } });
  assert.throws(() => f.graph.recordFileRead(runId, upload.resourceId, version('tampered')), (error: unknown) => error instanceof CloudError && error.error.code === 'resource_content_mismatch');
  const same = f.graph.recordFileRead(runId, upload.resourceId, { ...upload.observedVersion! });
  assert.equal(same.changed, false);
  assert.deepEqual(f.graph.list(f.actor, f.projectId).resources.find(value => value.resourceId === upload.resourceId)!.observedVersion, upload.observedVersion);
});

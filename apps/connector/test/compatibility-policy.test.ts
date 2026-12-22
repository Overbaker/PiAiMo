// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFileSync, existsSync } from 'node:fs';
import { DeviceSession } from '../src/channel.js';
import { CloudArtifacts, contentHash } from '../src/artifacts.js';
import { RouterAdapter } from '../src/router.js';
import { DocumentPathLedger } from '../src/document-paths.js';
import type { RouterPort } from '../src/router.js';
import { ConnectorEngine } from '../src/engine.js';
import { assertContract } from '@aimo/contracts/executor';
import { harness, submit, hostId, documentId, FakeArtifacts, success } from './helpers.js';

test('server optional welcome, heartbeat, artifact metadata and ticket fields remain compatible; commands and producers stay strict', async () => {
  const h = harness();
  try {
    const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'secret', protocolVersion: 'aimo/v1', channelUrl: 'wss://cloud.test/connector/v1/channel' }, cloudUrl: 'https://cloud.test', connectorInstanceId: randomUUID(), engine: h.engine }, () => undefined);
    await session.receive(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch-one', heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString(), optionalFutureCapability: true }));
    await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'heartbeat', commandId: 'heartbeat-one', connectionEpoch: 'epoch-one', sentAt: new Date().toISOString(), optionalEnvelopeField: true, payload: { observedAt: new Date().toISOString(), unsettledExecutions: 0, optionalServerLoad: 0.5 } }));
    const input = await submit();
    await assert.rejects(session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'execution.submit', commandId: 'submit-one', connectionEpoch: 'epoch-one', sentAt: new Date().toISOString(), optionalButUnsupportedCommandField: true, payload: input })));
    assert.throws(() => session.send('heartbeat', { observedAt: new Date().toISOString(), unsettledExecutions: 0, unknownProducerField: true }));
    assert.equal(h.adapter.dispatched.length, 0);
    const bytes = Buffer.from('archive');
    const port = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal, 1000, async url => {
      if (String(url).includes('artifact-content')) return new Response(new Uint8Array(bytes));
      if (String(url).includes('download-ticket')) return new Response(JSON.stringify({ artifactRef: { artifactId: 'file-one', version: 1, futureNestedField: true }, downloadUrl: '/api/v1/artifact-content/ticket', expiresAt: new Date(Date.now() + 60_000).toISOString(), contentHash: contentHash(bytes), size: bytes.length, optionalFutureTicketField: true }));
      return new Response(JSON.stringify({ artifactId: 'file-one', version: 1, projectId: input.projectId, name: 'input.gh', origin: 'uploaded', mediaType: 'application/octet-stream', kind: 'model', size: bytes.length, contentHash: contentHash(bytes), availability: 'available', previewRefs: [], parentRefs: [], uploadedBy: 'user-one', createdAt: new Date().toISOString(), optionalFutureMetadataField: true }));
    });
    assert.deepEqual((await port.download({ artifactId: 'file-one', version: 1 }, input, randomUUID())).bytes, bytes);
  } finally { h.close(); }
});

function descriptor(name: string, scope: string, properties: Record<string, unknown>, required: string[] = Object.keys(properties), version = '1.0.0') {
  return { Name: name, Version: version, Scope: scope, ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties, required }), ResultSchema: '{"type":"object"}' };
}

class FilePolicyRouter implements RouterPort {
  dispatches = 0;
  discoveryNames: unknown[] = [];
  async status() { return { State: 'Ready' }; }
  async listInstances() {
    return ['Rhino', 'Grasshopper'].map(Kind => ({ HostInstanceId: hostId, Kind, State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: Kind + ' document' }], Lanes: [{ Name: 'AiMo.' + Kind, State: 'Ready' }] }));
  }
  async describeCapabilities() {
    return { Operations: [descriptor('gh_read_gh_file', 'Host', { FilePath: { type: 'string' } }), descriptor('gh_scan_gh_folder', 'Host', { FolderPath: { type: 'string' } })] };
  }
  async execute(request: Record<string, unknown>) {
    this.discoveryNames.push(request.operationName);
    return { ...success(String(request.runId)), Payload: { Operations: [
      descriptor('gh_open_document', 'GhDocument', { Path: { type: 'string' } }),
      descriptor('gh_save_document_as', 'GhDocument', { Path: { type: 'string' } }),
      { ...descriptor('gh_export_snapshot', 'GhDocument', { Path: { type: 'string' } }), Mutability: 'ReadOnly' },
      descriptor('open_document', 'RhinoDocument', { Path: { type: 'string' } }),
      descriptor('new_document', 'RhinoDocument', { TemplatePath: { type: 'string' } }, []),
      descriptor('save_document_as', 'RhinoDocument', { Path: { type: 'string' } }),
      descriptor('test_operation', 'RhinoDocument', {}),
      descriptor('gh_test_operation', 'GhDocument', {}),
    ] } };
  }
  async call() { this.dispatches++; return { V: 3, Kind: 'Result' }; }
  async sequence() { this.dispatches++; return { Ok: true }; }
  async compose() { this.dispatches++; return { Ok: true }; }
  async getRun() { return {}; }
  async cancelRun() { return 'CancelAccepted'; }
}

const rhinoTarget = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId };
const ghTarget = { ...rhinoTarget, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const };

test('remote discovery describes pinned GH input slots and exposes managed GH save-as and omits unsupported directory operations', async () => {
  const router = new FilePolicyRouter(); const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
  const discovery = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: ghTarget });
  const open = discovery.capabilities.operations.find(operation => operation.name === 'gh_open_document')!;
  assert.deepEqual(open.fileParameterPointers, ['/Path']); assert.match(open.description, /immutable artifact binding/); assert.match(open.description, /mixed scopes/);
  assert.equal(discovery.capabilities.operations.some(operation => operation.name === 'gh_scan_gh_folder'), false);
  assert.match(discovery.capabilities.operations.find(operation => operation.name === 'gh_save_document_as')!.description, /managedOutput/);
  assert.equal(discovery.capabilities.completeness, 'partial');
  const input = await submit({ target: ghTarget, operationOrCode: { kind: 'operation', name: 'gh_open_document', version: '1.0.0', parameters: { Path: '' } }, inputBindings: [{ artifactRef: { artifactId: 'gh-input', version: 1 }, slot: { kind: 'parameter', pointer: '/Path' } }] });
  const prepared = await adapter.prepare(input, randomUUID());
  assert.deepEqual(prepared.request.parameters, { Path: '/managed/input.gh' });
  assert.equal(prepared.request.scope, 'GhDocument'); assert.equal(router.dispatches, 0);
});

test('Rhino template default stays usable and a nonempty template/open file requires a verified binding and format', async () => {
  const router = new FilePolicyRouter(); const artifacts = new FakeArtifacts(); const adapter = new RouterAdapter('device-one', router, artifacts);
  const emptyTemplate = await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'new_document', version: '1.0.0', parameters: { TemplatePath: '' } } });
  assert.deepEqual((await adapter.prepare(emptyTemplate, randomUUID())).request.parameters, { TemplatePath: '' }); assert.equal(artifacts.downloads.length, 0);
  const open = await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'open_document', version: '1.0.0', parameters: { Path: '' } }, inputBindings: [{ artifactRef: { artifactId: 'rhino-input', version: 1 }, slot: { kind: 'parameter', pointer: '/Path' } }] });
  await assert.rejects(adapter.prepare(open, randomUUID()), /format is not permitted/);
  artifacts.download = async ref => { artifacts.downloads.push(ref); return { path: '/managed/model.3dm', bytes: Buffer.from('model') }; };
  assert.deepEqual((await adapter.prepare(open, randomUUID())).request.parameters, { Path: '/managed/model.3dm' });
  await assert.rejects(adapter.prepare(await submit({ ...emptyTemplate, operationOrCode: { kind: 'operation', name: 'new_document', version: '1.0.0', parameters: { TemplatePath: 'relative.3dm' } } }), randomUUID()), /artifact binding/);
});

test('a blocked later sequence step and mixed GH scopes are rejected before any execution dispatch', async () => {
  const h = harness();
  try {
    const router = new FilePolicyRouter(); const adapter = new RouterAdapter('device-one', router, new FakeArtifacts()); const engine = new ConnectorEngine('device-one', h.journal, adapter);
    const input = await submit({ target: rhinoTarget, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [{ kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: {} }, { kind: 'operation', name: 'save_document_as', version: '1.0.0', parameters: { Path: '' } }] } });
    await engine.submit(input); await engine.drain();
    const result = h.journal.get(input.executionId)!.result!;
    assert.equal(result.sourceEvidence, 'not_dispatched'); assert.equal(result.snapshot.error!.code, 'managed_output_path_forbidden' /* E10: specific forbidden sequence/path cause. */);
    const mixed = await submit({ target: { ...ghTarget, scope: 'GhComponent', componentId: randomUUID() }, operationOrCode: { kind: 'sequence', onFailure: 'Continue', steps: [{ kind: 'code', lane: 'GhCode', codeArtifactRef: { artifactId: 'code-one', version: 1 } }, { kind: 'operation', name: 'gh_test_operation', version: '1.0.0', parameters: {} }] } });
    await engine.submit(mixed); await engine.drain();
    assert.equal(h.journal.get(mixed.executionId)!.snapshot.error!.code, 'sequence_scope_unsupported');
    assert.equal(router.dispatches, 0); assert.equal(router.discoveryNames.every(name => name === 'describe_capabilities'), true);
  } finally { h.close(); }
});

test('additive upload completion references are projected before becoming strict Connector output', async () => {
  const h = harness();
  try {
    const input = await submit(); h.journal.reserve(input);
    const bytes = Buffer.from('{"ok":true}');
    const ref = { artifactId: 'generated-result', version: 1 };
    const port = new CloudArtifacts('https://cloud.test', 'credential', join(h.directory, 'workspace'), h.journal, 1000, async url => {
      const body = String(url).endsWith('/uploads')
        ? { uploadId: 'upload-one', maxBytes: 1000, expiresAt: new Date(Date.now() + 60_000).toISOString(), uploadUrl: '/api/v1/uploads/upload-one/content', uploadToken: 'upload-secret', optionalTicketField: true }
        : String(url).endsWith('/content') ? { uploadId: 'upload-one', receivedBytes: bytes.length }
          : { artifactRef: { ...ref, optionalRefField: true }, optionalCompletionField: true, artifact: { ...ref, projectId: input.projectId, name: 'result.json', origin: 'generated', mediaType: 'application/json', kind: 'json', size: bytes.length, contentHash: contentHash(bytes), availability: 'available', previewRefs: [], parentRefs: [], sourceRunId: input.runId, sourceExecutionId: input.executionId, createdAt: new Date().toISOString(), optionalMetadataField: true } };
      return new Response(JSON.stringify(body));
    });
    const output = { key: 'structured-result', name: 'result.json', mediaType: 'application/json', kind: 'json' as const, bytes };
    const first = await port.upload(output, input);
    assert.deepEqual(first, ref); assertContract('ArtifactRef', first);
    assert.deepEqual(await port.upload(output, input), ref);
  } finally { h.close(); }
});


test('managed GH save-as binds a new confined output and never accepts remote paths or overwrite', async () => {
  const h = harness();
  try {
    const router = new FilePolicyRouter();
    const files = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal);
    const adapter = new RouterAdapter('device-one', router, files);
    const request = await submit({ target: ghTarget, operationOrCode: { kind: 'operation', name: 'gh_save_document_as', version: '1.0.0', expectedGeneration: 1, parameters: { Path: 'aimo-managed-output' } }, managedOutput: { name: 'pavilion.gh' } });
    const routerRunId = randomUUID();
    const prepared = await adapter.prepare(request, routerRunId);
    assert.equal((prepared.request.parameters as any).Path, prepared.managedOutputPath);
    assert.equal(prepared.managedOutputPath, join(h.directory, 'workspace', 'outputs', 'pavilion-' + routerRunId.slice(0, 8) + '.gh'));
    assert.equal(existsSync(prepared.managedOutputPath!), false); assert.equal(router.dispatches, 0);
    writeFileSync(prepared.managedOutputPath!, 'saved-model');
    const outputs = await files.outputFiles({ managedOutput: { outputPath: prepared.managedOutputPath } }, routerRunId);
    assert.deepEqual(outputs, [], 'native models stay on the device');
    await assert.rejects(adapter.prepare(request, routerRunId), /never overwrites/);
    const { managedOutput: _output, ...withoutOutput } = request;
    await assert.rejects(adapter.prepare(await submit(withoutOutput), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, operationOrCode: { kind: 'operation', name: 'gh_save_document_as', version: '1.0.0', parameters: { Path: 'D:\\secret.gh' } } }), randomUUID()), /managed output/);
    assert.throws(() => files.allocateOutput('../escape.gh', randomUUID()));
    assert.equal(router.dispatches, 0);
  } finally { h.close(); }
});

test('managed Rhino save-as binds a new confined output and never accepts remote paths or overwrite', async () => {
  const h = harness();
  try {
    const router = new FilePolicyRouter();
    const files = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal);
    const adapter = new RouterAdapter('device-one', router, files);
    const request = await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'save_document_as', version: '1.0.0', expectedGeneration: 1, parameters: { Path: 'aimo-managed-output' } }, managedOutput: { name: 'pavilion.3dm' } });
    const routerRunId = randomUUID();
    const prepared = await adapter.prepare(request, routerRunId);
    assert.equal((prepared.request.parameters as any).Path, prepared.managedOutputPath);
    assert.equal(prepared.managedOutputPath, join(h.directory, 'workspace', 'outputs', 'pavilion-' + routerRunId.slice(0, 8) + '.3dm'));
    assert.equal(existsSync(prepared.managedOutputPath!), false); assert.equal(router.dispatches, 0);
    writeFileSync(prepared.managedOutputPath!, 'saved-model');
    const outputs = await files.outputFiles({ managedOutput: { outputPath: prepared.managedOutputPath } }, routerRunId);
    assert.deepEqual(outputs, [], 'native models stay on the device');
    await assert.rejects(adapter.prepare(request, routerRunId), /never overwrites/);
    const { managedOutput: _output, ...withoutOutput } = request;
    await assert.rejects(adapter.prepare(await submit(withoutOutput), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, operationOrCode: { kind: 'operation', name: 'save_document_as', version: '1.0.0', parameters: { Path: 'D:\\secret.3dm' } } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, managedOutput: { name: 'wrong.gh' } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, target: ghTarget }), randomUUID()), /managed output/);
    assert.throws(() => files.allocateOutput('../escape.3dm', randomUUID()));
    assert.equal(router.dispatches, 0);
  } finally { h.close(); }
});


test('native GH snapshot export is read-only and requires a confined managed output', async () => {
  const h = harness();
  try {
    const router = new FilePolicyRouter();
    const files = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal);
    const adapter = new RouterAdapter('device-one', router, files);
    const catalog = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: ghTarget });
    const capability = catalog.capabilities.operations.find(value => value.name === 'gh_export_snapshot')!;
    assert.equal(capability.mutability, 'read_only'); assert.match(capability.description, /managedOutput/);
    const call = { kind: 'operation' as const, name: 'gh_export_snapshot', version: '1.0.0', expectedGeneration: 1, parameters: { Path: 'aimo-managed-output' } };
    const request = await submit({ target: ghTarget, operationOrCode: call, managedOutput: { name: 'snapshot.gh' } });
    const id = randomUUID(), prepared = await adapter.prepare(request, id);
    assert.equal((prepared.request.parameters as any).Path, join(h.directory, 'workspace', 'outputs', 'snapshot-' + id.slice(0, 8) + '.gh'));
    assert.equal(prepared.managedOutputPath, (prepared.request.parameters as any).Path);
    writeFileSync(prepared.managedOutputPath!, 'native-snapshot');
    await assert.rejects(adapter.prepare(request, id), /never overwrites/);
    const { managedOutput: _output, ...missing } = request;
    await assert.rejects(adapter.prepare(await submit(missing), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, operationOrCode: { ...call, parameters: { Path: 'C:\\private\\overwrite.gh' } } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, managedOutput: { name: 'snapshot.3dm' } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, operationOrCode: { ...call, version: '2.0.0' } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, target: rhinoTarget }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ target: ghTarget, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [call] } }), randomUUID()), /separate managed execution/);
    assert.equal(router.dispatches, 0);
  } finally { h.close(); }
});

class DocumentPathRouter extends FilePolicyRouter {
  override async listInstances() {
    // Grasshopper is loaded but has no definition open; Rhino has a document for plugin discovery.
    return [
      { HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'Rhino document', TargetGeneration: 4 }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] },
      { HostInstanceId: hostId, Kind: 'Grasshopper', State: 'Ready', Documents: [], Lanes: [{ Name: 'AiMo.Grasshopper', State: 'Ready' }] },
    ] as any;
  }
  override async execute(request: Record<string, unknown>) {
    const base = await super.execute(request) as Record<string, any>;
    base.Payload.Operations.push(
      { ...descriptor('export_snapshot', 'RhinoDocument', { Path: { type: 'string' } }), Mutability: 'ReadOnly' },
      { ...descriptor('gh_open_document_path', 'Host', { Path: { type: 'string' } }), Mutability: 'Mutating' },
    );
    return base as any;
  }
}

test('Rhino export_snapshot is read-only and requires a confined managed .3dm output', async () => {
  const h = harness();
  try {
    const router = new DocumentPathRouter();
    const files = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal);
    const adapter = new RouterAdapter('device-one', router, files);
    const catalog = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: rhinoTarget });
    const capability = catalog.capabilities.operations.find(value => value.name === 'export_snapshot')!;
    assert.equal(capability.mutability, 'read_only'); assert.equal(capability.targetKind, 'Rhino'); assert.match(capability.description, /managedOutput/);
    const call = { kind: 'operation' as const, name: 'export_snapshot', version: '1.0.0', expectedGeneration: 4, parameters: { Path: 'aimo-managed-output' } };
    const request = await submit({ target: rhinoTarget, operationOrCode: call, managedOutput: { name: 'snapshot.3dm' } });
    const id = randomUUID(), prepared = await adapter.prepare(request, id);
    assert.equal((prepared.request.parameters as any).Path, join(h.directory, 'workspace', 'outputs', 'snapshot-' + id.slice(0, 8) + '.3dm'));
    assert.equal(prepared.managedOutputPath, (prepared.request.parameters as any).Path);
    assert.equal((prepared.request as any).expectedGeneration, 4);
    writeFileSync(prepared.managedOutputPath!, 'native-snapshot');
    await assert.rejects(adapter.prepare(request, id), /never overwrites/);
    const { managedOutput: _output, ...missing } = request;
    await assert.rejects(adapter.prepare(await submit(missing), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, operationOrCode: { ...call, parameters: { Path: 'C:\\private\\overwrite.3dm' } } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, managedOutput: { name: 'snapshot.gh' } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ target: rhinoTarget, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [call] } }), randomUUID()), /separate managed execution/);
    assert.equal(router.dispatches, 0);
  } finally { h.close(); }
});

test('GH Host-scope path open binds only a device path this device reported, never an artifact or a literal path', async () => {
  const h = harness();
  try {
    const ledger = new DocumentPathLedger();
    ledger.observe(['C:\\Projects\\Tower.gh']);
    const router = new DocumentPathRouter();
    const adapter = new RouterAdapter('device-one', router, new FakeArtifacts(), ledger);
    const ghHost = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Grasshopper' as const, scope: 'Host' as const };
    const catalog = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: ghHost });
    const capability = catalog.capabilities.operations.find(value => value.name === 'gh_open_document_path')!;
    assert.deepEqual(capability.fileParameterPointers, ['/Path']); assert.match(capability.description, /reported as a saved document/);
    const call = { kind: 'operation' as const, name: 'gh_open_document_path', version: '1.0.0', expectedGeneration: 1, parameters: { Path: '' } };
    const slot = { kind: 'parameter' as const, pointer: '/Path' };
    // Case and separator differences still name the reported file; the locally reported spelling is what binds.
    const prepared = await adapter.prepare(await submit({ target: ghHost, operationOrCode: call, deviceFileInputs: [{ slot, path: 'c:/projects/tower.gh' }] }), randomUUID());
    assert.equal((prepared.request.parameters as any).Path, 'C:\\Projects\\Tower.gh');
    assert.equal((prepared.request as any).scope, 'Host');
    await assert.rejects(adapter.prepare(await submit({ target: ghHost, operationOrCode: call, deviceFileInputs: [{ slot, path: 'C:\\Projects\\Other.gh' }] }), randomUUID()), /not reported/);
    await assert.rejects(adapter.prepare(await submit({ target: ghHost, operationOrCode: call, inputBindings: [{ artifactRef: { artifactId: 'file-one', version: 1 }, slot }] }), randomUUID()), /accepts only a device path/);
    await assert.rejects(adapter.prepare(await submit({ target: ghHost, operationOrCode: { ...call, parameters: { Path: 'C:\\Projects\\Tower.gh' } } }), randomUUID()), /artifact references instead of local filesystem paths/);
    await assert.rejects(adapter.prepare(await submit({ target: ghHost, operationOrCode: call }), randomUUID()), /authorized immutable artifact binding/);
    await assert.rejects(adapter.prepare(await submit({ target: ghHost, operationOrCode: call, deviceFileInputs: [{ slot, path: 'C:\\Projects\\Tower.3dm' }] }), randomUUID()), /not permitted/);
    assert.equal(router.dispatches, 0);
  } finally { h.close(); }
});

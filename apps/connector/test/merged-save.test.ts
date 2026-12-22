// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CloudArtifacts } from '../src/artifacts.js';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { managedOutputStep, managedOutputPolicy, writesManagedOutput } from '../src/managed-output-policy.js';
import { harness, submit, hostId, documentId, success } from './helpers.js';

// host-integration 9.4: save_document / gh_save_document@1.1.0 take an optional Path. Without one they save in place
// and need no binding; with one they are a save-as and must be the Connector-managed output, like the retired
// save_document_as / gh_save_document_as@1.0.0 that older plugins still advertise.

function descriptor(name: string, scope: string, properties: Record<string, unknown>, version: string) {
  return { Name: name, Version: version, Scope: scope, Mutability: 'Mutating', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties, required: [] }), ResultSchema: '{"type":"object"}' };
}

class SaveRouter implements RouterPort {
  dispatches = 0;
  constructor(private readonly operations: ReturnType<typeof descriptor>[]) {}
  async status() { return { State: 'Ready' }; }
  async listInstances() {
    return ['Rhino', 'Grasshopper'].map(Kind => ({ HostInstanceId: hostId, Kind, State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: Kind + ' document' }], Lanes: [{ Name: 'AiMo.' + Kind, State: 'Ready' }] }));
  }
  async describeCapabilities() { return { Operations: [] }; }
  async execute(request: Record<string, unknown>) { return { ...success(String(request.runId)), Payload: { Operations: this.operations } }; }
  async call() { this.dispatches++; return { V: 3, Kind: 'Result' }; }
  async sequence() { this.dispatches++; return { Ok: true }; }
  async compose() { this.dispatches++; return { Ok: true }; }
  async getRun() { return {}; }
  async cancelRun() { return 'CancelAccepted'; }
}

const rhinoTarget = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId };
const ghTarget = { ...rhinoTarget, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const };
const merged = [
  descriptor('save_document', 'RhinoDocument', { Path: { type: 'string' } }, '1.1.0'),
  descriptor('gh_save_document', 'GhDocument', { Path: { type: 'string' } }, '1.1.0'),
  descriptor('test_operation', 'RhinoDocument', {}, '1.0.0'),
];

test('the merged save writes a managed output only when it names a Path; unknown versions of a governed name count as writing', () => {
  const rhino = managedOutputPolicy('host', 'save_document', '1.1.0', 'RhinoDocument');
  assert.equal(writesManagedOutput(rhino, {}), false);
  assert.equal(writesManagedOutput(rhino, { Path: '' }), false);
  assert.equal(writesManagedOutput(rhino, { Path: 'aimo-managed-output' }), true);
  assert.equal(writesManagedOutput(managedOutputPolicy('host', 'save_document_as', '1.0.0', 'RhinoDocument'), {}), true);
  assert.equal(writesManagedOutput(managedOutputPolicy('host', 'save_document', '1.0.0', 'RhinoDocument'), { Path: 'x' }), false);
  assert.equal(managedOutputPolicy('host', 'save_document', '1.1.0', 'GhDocument'), undefined);
  assert.equal(managedOutputStep('gh_save_document', '1.1.0', {}), false);
  assert.equal(managedOutputStep('gh_save_document', '1.1.0', { Path: 'aimo-managed-output' }), true);
  assert.equal(managedOutputStep('gh_save_document', '9.9.9', {}), true);
  assert.equal(managedOutputStep('test_operation', '1.0.0', { Path: 'x' }), false);
});

test('merged save: discovery explains both uses; in place needs no binding; save-as binds only the managed output', async () => {
  const h = harness();
  try {
    const router = new SaveRouter(merged);
    const files = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal);
    const adapter = new RouterAdapter('device-one', router, files);
    const discovery = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: rhinoTarget });
    assert.match(discovery.capabilities.operations.find(operation => operation.name === 'save_document')!.description, /Omit Path to save in place.*aimo-managed-output/);

    const inPlace = await adapter.prepare(await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'save_document', version: '1.1.0', expectedGeneration: 1, parameters: {} } }), randomUUID());
    assert.deepEqual(inPlace.request.parameters, {}); assert.equal(inPlace.managedOutputPath, undefined);

    const request = await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'save_document', version: '1.1.0', expectedGeneration: 1, parameters: { Path: 'aimo-managed-output' } }, managedOutput: { name: 'pavilion.3dm' } });
    const routerRunId = randomUUID();
    const saveAs = await adapter.prepare(request, routerRunId);
    assert.equal(saveAs.managedOutputPath, join(h.directory, 'workspace', 'outputs', 'pavilion-' + routerRunId.slice(0, 8) + '.3dm'));
    assert.equal((saveAs.request.parameters as { Path: string }).Path, saveAs.managedOutputPath);

    const { managedOutput: _output, ...withoutOutput } = request;
    await assert.rejects(adapter.prepare(await submit(withoutOutput), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, operationOrCode: { kind: 'operation', name: 'save_document', version: '1.1.0', parameters: { Path: 'D:\\secret.3dm' } } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, operationOrCode: { kind: 'operation', name: 'save_document', version: '1.1.0', parameters: {} } }), randomUUID()), /managed output/);
    await assert.rejects(adapter.prepare(await submit({ ...request, managedOutput: { name: 'wrong.gh' } }), randomUUID()), /managed output/);

    const gh = await submit({ target: ghTarget, operationOrCode: { kind: 'operation', name: 'gh_save_document', version: '1.1.0', expectedGeneration: 1, parameters: { Path: 'aimo-managed-output' } }, managedOutput: { name: 'pavilion.gh' } });
    const ghRun = randomUUID();
    assert.equal((await adapter.prepare(gh, ghRun)).managedOutputPath, join(h.directory, 'workspace', 'outputs', 'pavilion-' + ghRun.slice(0, 8) + '.gh'));
    assert.equal(router.dispatches, 0);
  } finally { h.close(); }
});

test('merged save in a sequence: an in-place save is an ordinary step, a save-as is refused before dispatch', async () => {
  const h = harness();
  try {
    const adapter = new RouterAdapter('device-one', new SaveRouter(merged), new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal));
    const step = (parameters: Record<string, unknown>) => ({ kind: 'operation' as const, name: 'save_document', version: '1.1.0', parameters });
    const inPlace = await adapter.prepare(await submit({ target: rhinoTarget, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [{ kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: {} }, step({})] } }), randomUUID());
    assert.ok(inPlace.request);
    await assert.rejects(adapter.prepare(await submit({ target: rhinoTarget, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [{ kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: {} }, step({ Path: 'aimo-managed-output' })] } }), randomUUID()), /separate managed execution/);
  } finally { h.close(); }
});

test('an older plugin keeps its path-less in-place save and its separate save-as', async () => {
  const h = harness();
  try {
    const router = new SaveRouter([
      descriptor('save_document', 'RhinoDocument', {}, '1.0.0'),
      descriptor('save_document_as', 'RhinoDocument', { Path: { type: 'string' } }, '1.0.0'),
    ]);
    const adapter = new RouterAdapter('device-one', router, new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal));
    const operations = (await adapter.discover({ includeTargets: true, includeCapabilities: true, target: rhinoTarget })).capabilities.operations;
    assert.deepEqual(operations.map(operation => operation.name + '@' + operation.version).sort(), ['save_document@1.0.0', 'save_document_as@1.0.0']);
    assert.doesNotMatch(operations.find(operation => operation.name === 'save_document')!.description, /managedOutput/);
    const inPlace = await adapter.prepare(await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'save_document', version: '1.0.0', expectedGeneration: 1, parameters: {} } }), randomUUID());
    assert.equal(inPlace.managedOutputPath, undefined);
  } finally { h.close(); }
});

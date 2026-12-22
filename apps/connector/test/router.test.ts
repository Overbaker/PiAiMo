// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts/executor';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { outputArtifacts, reportSummary } from '../src/reports.js';
import { routerSourceHash } from '../src/generated/provenance.js';
import { RouterClient } from '../src/generated/router-client.js';
import { hostId, documentId, FakeArtifacts, submit, success } from './helpers.js';

const parameterSchema = JSON.stringify({ type: 'object', additionalProperties: false, properties: { value: { type: 'number' } }, required: ['value'] });
const catalog = (scope = 'RhinoDocument') => ({ CatalogHash: 'observed-router-hash', Operations: [{ Name: 'test_operation', Version: '1.0.0', Scope: scope, ParameterSchema: parameterSchema, ResultSchema: '{"type":"object"}' }] });
class RouterFixture implements RouterPort {
  discoveryRequests: Record<string, unknown>[] = [];
  sentFrames: Record<string, unknown>[] = [];
  gh = false;
  status = async () => ({ State: 'Ready' });
  listInstances = async () => [
    { HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'A document' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }, { Name: 'AiMo.Grasshopper', State: this.gh ? 'Ready' : 'NotAdvertised' }] },
    ...(this.gh ? [{ HostInstanceId: hostId, Kind: 'Grasshopper', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'GH document', SolverState: 'Solving' }], Lanes: [{ Name: 'AiMo.Grasshopper', State: 'Ready' }] }] : []),
  ];
  describeCapabilities = async () => ({ CatalogHash: 'router-only-hash', Operations: [{ Name: 'gh_read_gh_file', Version: '1.0.0', Scope: 'Host', ParameterSchema: '{"type":"object","additionalProperties":false,"properties":{"FilePath":{"type":"string"}},"required":["FilePath"]}', ResultSchema: '{"type":"object"}' }] });
  execute = async (request: Record<string, unknown>) => {
    this.discoveryRequests.push(request);
    return { ...success(), Payload: this.gh ? { Operations: [...catalog().Operations, ...catalog('GhDocument').Operations.map(entry => ({ ...entry, Name: 'gh_test' }))] } : catalog() };
  };
  sequence = async () => ({ Ok: true });
  compose = async () => ({ Ok: true });
  getRun = async () => ({});
  cancelRun = async () => 'CancelAccepted';
  call = async (frame: Record<string, unknown>) => { this.sentFrames.push(frame); return { V: 3, Kind: 'Result', RequestId: frame.requestId, Execution: success() }; };
}

test('canonical reference source copies match the generated provenance', () => {
  const source = readFileSync(new URL('../../../skills/aimo/scripts/aimo-router-client.ts', import.meta.url), 'utf8');
  const mirror = readFileSync(new URL('../../../clients/ts/aimo-router-client.ts', import.meta.url), 'utf8');
  assert.equal(source, mirror);
  assert.equal(createHash('sha256').update(source).digest('hex'), routerSourceHash);
  const copy = readFileSync(new URL('../src/generated/router-client.ts', import.meta.url), 'utf8');
  assert.equal(copy.slice(copy.indexOf('\n', copy.indexOf('\n') + 1) + 1), source.replace(/^#![^\n]*\n/, ''));
});

test('host operation maps exact selectors, stable session/deadline and fixed complete frame', async () => {
  const router = new RouterFixture(); const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
  const input = await submit({ target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId }, operationOrCode: { kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: { value: 2 } } });
  const runId = randomUUID(); const prepared = await adapter.prepare(input, runId);
  assert.equal(prepared.request.runId, runId); assert.equal(prepared.request.deadlineUtc, input.deadlineUtc);
  assert.equal(prepared.request.agentId, input.agentId); assert.equal(prepared.request.conversationId, input.conversationId);
  assert.deepEqual(prepared.request.target, { kind: 'Rhino', rhinoDocumentId: documentId });
  assert.equal(prepared.request.expectedGeneration, undefined);
  const result = await adapter.dispatch(prepared);
  assert.equal(result.frame!.RequestId, prepared.frame!.requestId);
  assert.deepEqual(router.sentFrames[0], prepared.frame);
  await assert.rejects(adapter.prepare(await submit({ ...input, operationOrCode: { ...input.operationOrCode as object, parameters: { value: 2, unknown: true } } as never }), randomUUID()));
});

test('router-local file operation has no host address, only permitted artifact path injection', async () => {
  const router = new RouterFixture(); const artifacts = new FakeArtifacts(); const adapter = new RouterAdapter('device-one', router, artifacts);
  const input = await submit({ operationOrCode: { kind: 'operation', name: 'gh_read_gh_file', version: '1.0.0', parameters: { FilePath: '' } }, inputBindings: [{ artifactRef: { artifactId: 'file-one', version: 1 }, slot: { kind: 'parameter', pointer: '/FilePath' } }] });
  const prepared = await adapter.prepare(input, randomUUID());
  assert.equal(prepared.request.hostInstanceId, undefined); assert.equal(prepared.request.targetRef, undefined); assert.equal(prepared.request.scope, 'Host');
  assert.deepEqual(prepared.request.parameters, { FilePath: '/managed/input.gh' });
  assert.equal(router.discoveryRequests.length, 0);
  await assert.rejects(adapter.prepare(await submit({ ...input, inputBindings: [] }), randomUUID()), /artifact binding/);
  await assert.rejects(adapter.prepare(await submit({ ...input, operationOrCode: { kind: 'operation', name: 'gh_read_gh_file', version: '1.0.0', parameters: { FilePath: 'C:\\user\\file.gh' } } }), randomUUID()), /filesystem paths/);
});

test('GH discovery queries the same host through Rhino lane, preserves unknown generation and busy observation', async () => {
  const router = new RouterFixture(); router.gh = true;
  const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
  const result = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId } });
  assert.equal(router.discoveryRequests[0]!.hostInstanceId, hostId);
  assert.deepEqual(router.discoveryRequests[0]!.target, { kind: 'Rhino', rhinoDocumentId: documentId });
  assert.equal(result.capabilities.operations.some(operation => operation.source === 'router'), true);
  assert.equal(result.capabilities.operations.some(operation => operation.name === 'gh_test' && operation.source === 'host'), true);
  const target = result.targets.targets.find(entry => entry.target.kind === 'host_selector' && entry.target.scope === 'GhDocument')!;
  assert.equal(target.observation.state, 'busy'); assert.equal('targetGeneration' in target.target, false);
});

test('code bytes expand from immutable artifact and sequence/compose handles are refused before sending', async () => {
  const router = new RouterFixture(); const artifacts = new FakeArtifacts(); const adapter = new RouterAdapter('device-one', router, artifacts);
  const target = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId };
  const input = await submit({ target, operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: 'code-one', version: 2 } } });
  const prepared = await adapter.prepare(input, randomUUID());
  assert.equal(prepared.request.fullCode, 'return 1;'); assert.deepEqual(artifacts.downloads, [{ artifactId: 'code-one', version: 2 }]);
  artifacts.inputBytes = Buffer.alloc(4 * 1024 * 1024 + 1, 'a');
  await assert.rejects(adapter.prepare(input, randomUUID()), /payload limit/);
  const { kind: _kind, deviceId: _deviceId, ...metadata } = target;
  await assert.rejects(submit({ target: { kind: 'host_handle', deviceId: 'device-one', opaqueHandle: 'real-response-handle', metadata }, operationOrCode: { kind: 'sequence', steps: [{ kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: { value: 1 } }], onFailure: 'Abort' } }));
});

test('public report keeps exact outcome, compilation and effects while paths/base64 move out', async () => {
  const input = await submit();
  const id = randomUUID();
  const raw = { ...success(), Summary: 'Saved C:\\Users\\secret\\file.3dm', CompilationPhase: 'Succeeded', CompileSucceeded: true, Effects: { CreatedCount: 1, CreatedIds: [id], CreatedIdsTruncated: false, DeletedCount: 0, DeletedIds: [], DeletedIdsTruncated: false }, Payload: { DocumentPath: 'C:\\secret\\file', Text: 'from /home/private/file', Count: 1 } };
  const report = reportSummary(input, raw);
  assert.equal(report.compilation.phase, 'Succeeded'); assert.equal(report.effects!.createdCount, 1); assert.equal(report.target, null);
  assert.equal(report.summary.includes('C:'), false); assertContract('ReportSummary', report);
  const outputs = outputArtifacts(raw, false);
  assert.equal(outputs[0]!.bytes.toString().includes('/home/'), false); assert.equal(outputs[0]!.bytes.toString().includes('C:'), false);
});

test('reference client sends the persisted frame identity and returns full original response', async () => {
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\aimo-connector-test-' + randomUUID() : join(tmpdir(), 'aimo-wire-' + randomUUID() + '.sock');
  let received: unknown;
  const server = createServer(socket => {
    let buffered = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length < 4 || buffered.length < 4 + buffered.readUInt32LE(0)) return;
      received = JSON.parse(buffered.subarray(4, 4 + buffered.readUInt32LE(0)).toString('utf8'));
      const body = Buffer.from(JSON.stringify({ V: 3, Kind: 'Result', RequestId: (received as Record<string, unknown>).requestId, Execution: success() }));
      const header = Buffer.alloc(4); header.writeUInt32LE(body.length); socket.end(Buffer.concat([header, body]));
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
  try {
    const router = new RouterFixture(); const artifacts = new FakeArtifacts();
    const adapter = new RouterAdapter('device-one', router, artifacts);
    const input = await submit({ operationOrCode: { kind: 'operation', name: 'gh_read_gh_file', version: '1.0.0', parameters: { FilePath: '' } }, inputBindings: [{ artifactRef: { artifactId: 'input-one', version: 1 }, slot: { kind: 'parameter', pointer: '/FilePath' } }] });
    const prepared = await adapter.prepare(input, randomUUID());
    const actual = new RouterAdapter('device-one', new RouterClient(undefined, path), artifacts);
    const response = await actual.dispatch(prepared);
    assert.deepEqual(received, prepared.frame); assert.equal(response.frame!.RequestId, prepared.frame!.requestId);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('a reported document generation reaches discovery, and an unreported one is absent rather than zero', async () => {
  const router = new RouterFixture(); router.gh = true;
  // The Rhino document reports a real generation; the GH document is served by a host build that
  // does not track one and therefore answers with the 0 sentinel.
  router.listInstances = async () => [
    { HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'A document', TargetGeneration: 7 }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }, { Name: 'AiMo.Grasshopper', State: 'Ready' }] },
    { HostInstanceId: hostId, Kind: 'Grasshopper', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'GH document', SolverState: 'Idle', TargetGeneration: 0 }], Lanes: [{ Name: 'AiMo.Grasshopper', State: 'Ready' }] },
  ];
  const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
  const discovery = await adapter.discover({ includeTargets: true, includeCapabilities: false });
  const entries = discovery.targets.targets.filter(entry => entry.target.kind === 'host_selector' && 'documentId' in entry.target);

  const rhino = entries.find(entry => (entry.target as { targetKind: string }).targetKind === 'Rhino')!;
  assert.equal((rhino.target as { targetGeneration?: number }).targetGeneration, 7, 'a reported generation is carried verbatim');

  const gh = entries.find(entry => (entry.target as { targetKind: string }).targetKind === 'Grasshopper')!;
  assert.ok(!('targetGeneration' in gh.target), 'the 0 sentinel means "not reported" and must not become a generation');

  // Host-scope targets have no document and therefore never carry one.
  const host = discovery.targets.targets.find(entry => entry.target.kind === 'host_selector' && (entry.target as { scope: string }).scope === 'Host')!;
  assert.ok(!('targetGeneration' in host.target));
});

test('a missing or nonsensical generation is ignored rather than guessed', async () => {
  for (const reported of [undefined, -1, 1.5, 'seven', null]) {
    const router = new RouterFixture();
    router.listInstances = async () => [
      { HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'A document', ...(reported === undefined ? {} : { TargetGeneration: reported }) }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] },
    ];
    const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
    const discovery = await adapter.discover({ includeTargets: true, includeCapabilities: false });
    const document = discovery.targets.targets.find(entry => entry.target.kind === 'host_selector' && 'documentId' in entry.target)!;
    assert.ok(!('targetGeneration' in document.target), `rejected ${String(reported)}`);
    assert.equal(discovery.targets.completeness, 'complete', 'an unreported generation is not a discovery gap');
  }
});

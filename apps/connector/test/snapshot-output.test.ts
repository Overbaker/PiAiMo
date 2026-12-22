// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CloudArtifacts } from '../src/artifacts.js';
import { RouterAdapter, type RouterPort } from '../src/router.js';
import { ConnectorEngine } from '../src/engine.js';
import { ConnectorFailure } from '../src/errors.js';
import { harness, submit, hostId, documentId, success } from './helpers.js';

class SnapshotRouter implements RouterPort {
  dispatched: Record<string, unknown>[] = [];
  async status() { return { State: 'Ready' }; }
  async listInstances() { return ['Rhino', 'Grasshopper'].map(Kind => ({ HostInstanceId: hostId, Kind, State: 'Ready', ProcessId: 5432, ProcessStartUtc: '2026-01-01T00:00:00.000Z', Documents: [{ DocumentId: documentId, DisplayName: 'Unsaved definition', IsModified: true, TargetGeneration: 7 }], Lanes: [{ Name: 'AiMo.' + Kind, State: 'Ready' }] })); }
  async describeCapabilities() { return { Operations: [] }; }
  async execute(request: Record<string, unknown>) {
    if (request.operationName === 'describe_capabilities') return { ...success(String(request.runId)), Payload: { Operations: [{ Name: 'gh_export_snapshot', Version: '1.0.0', Scope: 'GhDocument', Mutability: 'ReadOnly', ParameterSchema: JSON.stringify({ type: 'object', properties: { Path: { type: 'string' } }, required: ['Path'] }), ResultSchema: '{"type":"object"}' }] } };
    this.dispatched.push(request);
    return success(String(request.runId));
  }
  async call(frame: Record<string, unknown>) {
    const run = (frame.execute as { run: Record<string, unknown> }).run;
    return { v: 3, requestId: frame.requestId, kind: 'Result', execution: await this.execute(run) };
  }
  async sequence() { throw new Error('Unexpected sequence'); }
  async compose() { throw new Error('Unexpected compose'); }
  async getRun() { return {}; }
  async cancelRun() { return 'CancelAccepted'; }
}
const target = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId };
const snapshot = { kind: 'operation' as const, name: 'gh_export_snapshot', version: '1.0.0', expectedGeneration: 7, parameters: { Path: 'aimo-managed-output' } };

test('snapshot output is bound to an allocated file, never translated to save-as or a source path', async () => {
  const h = harness();
  try {
    const router = new SnapshotRouter();
    const files = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal);
    const adapter = new RouterAdapter('device-one', router, files);
    const request = await submit({ target, operationOrCode: snapshot, managedOutput: { name: 'Original_Backup.gh' } });
    const runId = randomUUID();
    const prepared = await adapter.prepare(request, runId);
    assert.equal(prepared.managedOutputPath, join(h.directory, 'workspace', 'outputs', 'Original_Backup-' + runId.slice(0, 8) + '.gh'));
    assert.equal((prepared.request.parameters as any).Path, prepared.managedOutputPath);
    assert.equal(prepared.request.operationName, 'gh_export_snapshot');
    assert.equal(prepared.request.expectedGeneration, 7);
    assert.equal(request.operationOrCode.kind === 'operation' && request.operationOrCode.parameters.Path, 'aimo-managed-output', 'the immutable submission stays unchanged');
    assert.equal(router.dispatched.length, 0);
    for (const [code, change] of [
      ['managed_output_missing', { managedOutput: undefined }],
      ['managed_output_name_invalid', { managedOutput: { name: 'wrong.3dm' } }],
      ['managed_output_unsupported_version', { operationOrCode: { ...snapshot, version: '9.9.9' } }],
      ['managed_output_path_forbidden', { operationOrCode: { ...snapshot, parameters: { Path: 'D:\\source.gh' } } }],
    ] as const) {
      await assert.rejects(adapter.prepare(await submit(JSON.parse(JSON.stringify({ ...request, ...change }))), randomUUID()), error => error instanceof ConnectorFailure && error.code === code);
    }
    assert.equal(router.dispatched.length, 0);
  } finally { h.close(); }
});

test('E10 seeded snapshot replays and changed identities never allocate or dispatch twice', async () => {
  const h = harness();
  try {
    const router = new SnapshotRouter();
    const files = new CloudArtifacts('https://cloud.test', 'secret', join(h.directory, 'workspace'), h.journal);
    // The host/artifact transfer is a fixture; real policy, allocation, adapter and durable dispatch are exercised.
    files.outputFiles = async () => [];
    const adapter = new RouterAdapter('device-one', router, files);
    const engine = new ConnectorEngine('device-one', h.journal, adapter);
    let allocations = 0;
    const allocate = files.allocateOutput.bind(files);
    files.allocateOutput = (name, runId) => { allocations++; return allocate(name, runId); };
    let seed = 10052;
    for (let i = 0; i < 12; i++) {
      const request = await submit({ target, operationOrCode: snapshot, managedOutput: { name: 'Backup_' + i + '.gh' } });
      seed = seed * 16807 % 2147483647;
      await Promise.all(Array.from({ length: seed % 5 + 2 }, () => engine.submit(request)));
      await engine.drain();
      assert.equal(h.journal.get(request.executionId)!.snapshot.outcome, 'succeeded', JSON.stringify(h.journal.get(request.executionId)!.snapshot));
      const kept = h.journal.get(request.executionId)!;
      assert.equal(kept.result!.report!.localOutputPath, kept.prepared!.managedOutputPath, 'the native snapshot stays local and its path is reported');
      assert.match(kept.prepared!.managedOutputPath!, /Backup_\d+-[0-9a-f]{8}\.gh$/);
      const restarted = new ConnectorEngine('device-one', h.journal, adapter);
      await restarted.submit(request); await restarted.drain();
      await assert.rejects(restarted.submit(await submit({ ...request, managedOutput: { name: 'Changed.gh' } })), /another immutable request/);
      assert.equal(allocations, i + 1);
      assert.equal(router.dispatched.length, i + 1);
    }
  } finally { h.close(); }
});

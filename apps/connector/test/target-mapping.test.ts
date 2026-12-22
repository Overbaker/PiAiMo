// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 4.4 / H5-bootstrap-selector / H5-resume-handle / H5-router-local-no-host: the three TargetAddress
// mappings and the stable agentId, over the real v3 client and a local socket Router fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionSubmit, TargetAddress } from '@aimo/contracts/executor';
import { ConnectorEngine } from '../src/engine.js';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { RouterClient, field } from '../src/generated/router-client.js';
import { LocalRouterFixture, selector, targetInfo, within } from './round2-support.js';
import { FakeArtifacts, harness, submit, success } from './helpers.js';

const agentId = 'agent.stable-conversation';
const operation = { kind: 'operation' as const, name: 'fixture_write', version: '1.0.0', parameters: {} };
const runOf = (frame: Record<string, unknown>) => (frame.execute as { run: Record<string, unknown> }).run;

async function execute(engine: ConnectorEngine, input: ExecutionSubmit) {
  await engine.submit(input); await within(engine.drain());
  return engine.journal.get(input.executionId)!;
}

test('4.4 first selector dispatch returns a real report handle that the next execution sends as targetRef with the same agentId', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.resultFactory = (_verb, request) => ({ ...success(String(request.runId)), TargetInfo: targetInfo(), TargetHandle: 'opaque-router-handle-1' });
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const first = await execute(engine, await submit({ agentId, target: selector, operationOrCode: operation }));
    const firstFrame = wire.requests.filter(frame => frame.verb === 'Execute' && runOf(frame).operationName === 'fixture_write')[0]!;
    assert.equal(runOf(firstFrame).targetRef, undefined, 'A first execution addresses the observed selector, not a guessed handle.');
    assert.equal(runOf(firstFrame).hostInstanceId, selector.hostInstanceId); assert.equal(runOf(firstFrame).agentId, agentId);
    const handle = first.result!.report!.target as Extract<TargetAddress, { kind: 'host_handle' }>;
    assert.equal(handle.kind, 'host_handle'); assert.equal(handle.opaqueHandle, 'opaque-router-handle-1');
    assert.equal(handle.metadata.documentId, selector.documentId); assert.equal(handle.metadata.targetGeneration, 3, 'Generation is passed through from the report, never incremented.');
    // The next execution resumes the same binding through the real report handle.
    const second = await execute(engine, await submit({ agentId, target: handle, operationOrCode: operation }));
    const secondFrame = wire.requests.filter(frame => frame.verb === 'Execute' && runOf(frame).operationName === 'fixture_write')[1]!;
    assert.equal(runOf(secondFrame).targetRef, 'opaque-router-handle-1');
    assert.equal(runOf(secondFrame).agentId, agentId, 'The conversation agentId is stable across executions.');
    assert.equal(runOf(secondFrame).hostInstanceId, selector.hostInstanceId);
    assert.equal(second.snapshot.outcome, 'succeeded');
  } finally { h.close(); await wire.close(); }
});

test('4.4 an invalidated handle fails without reselecting another document', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.resultFactory = (_verb, request) => ({ ...success(String(request.runId)), Status: 'Failed', Success: false, ErrorCode: 'TargetHandleExpired', ErrorDetail: 'The host session behind this handle is gone.', TargetInfo: null });
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const { kind: _kind, deviceId: _deviceId, ...metadata } = selector;
    const stale: TargetAddress = { kind: 'host_handle', deviceId: 'device-one', opaqueHandle: 'expired-router-handle', metadata: { ...metadata, targetGeneration: 3 } };
    const before = wire.executions;
    const row = await execute(engine, await submit({ agentId, target: stale, operationOrCode: operation }));
    assert.equal(row.snapshot.outcome, 'failed'); assert.equal(row.result!.report!.code, 'TargetHandleExpired');
    assert.equal(wire.executions - before, 1, 'Exactly the one handle-addressed call; no retry against another selector.');
    const frame = wire.requests.filter(candidate => candidate.verb === 'Execute' && runOf(candidate).operationName === 'fixture_write').at(-1)!;
    assert.equal(runOf(frame).targetRef, 'expired-router-handle');
    await engine.submit(await submit({ agentId, target: stale, operationOrCode: operation, executionId: row.executionId })).catch(() => undefined);
    await engine.recover(); await within(engine.drain());
    assert.equal(wire.executions - before, 1, 'Recovery and duplicates never turn a failed handle into a new selection.');
  } finally { h.close(); await wire.close(); }
});

test('4.4 the router-local lane is legal with no Rhino instance at all', async () => {
  const h = harness();
  const frames: Record<string, unknown>[] = [];
  const router: RouterPort = {
    status: async () => ({ State: 'Listening', StartedUtc: '2026-09-25T00:00:00.0000001+00:00' }),
    listInstances: async () => [],
    describeCapabilities: async () => ({ CatalogHash: 'router-only', Operations: [{ Name: 'archive_list', Version: '1.0.0', Scope: 'Host', ParameterSchema: '{"type":"object","additionalProperties":false,"properties":{}}' }] }),
    execute: async () => { throw new Error('No host execution is expected'); },
    sequence: async () => ({}), compose: async () => ({}), getRun: async () => ({}), cancelRun: async () => 'CancelAccepted',
    call: async frame => { frames.push(frame); const run = runOf(frame); return { V: 3, Kind: 'Result', RequestId: frame.requestId, Execution: { ...success(String(run.runId)), TargetInfo: null, TargetHandle: '' } }; },
  };
  try {
    const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
    const discovery = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: { kind: 'router_local', deviceId: 'device-one' } });
    assert.deepEqual(discovery.targets.targets.map(entry => entry.target.kind), ['router_local']);
    assert.equal(discovery.capabilities.completeness, 'complete'); assert.equal(discovery.capabilities.hostStatus, 'Unknown');
    const engine = new ConnectorEngine('device-one', h.journal, adapter);
    const row = await execute(engine, await submit({ agentId, target: { kind: 'router_local', deviceId: 'device-one' }, operationOrCode: { kind: 'operation', name: 'archive_list', version: '1.0.0', parameters: {} } }));
    assert.equal(row.snapshot.outcome, 'succeeded'); assert.equal(row.result!.report!.target, null, 'No host target is invented for the local lane.');
    const run = runOf(frames[0]!);
    assert.equal(run.targetRef, undefined); assert.equal(field(run, 'hostInstanceId') || '', ''); assert.equal(run.agentId, agentId);
  } finally { h.close(); }
});

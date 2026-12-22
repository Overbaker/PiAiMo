// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Journal } from '../src/journal.js';
import { RouterAdapter } from '../src/router.js';
import { RouterError } from '../src/generated/router-client.js';
import { harness, submit, hostId, FakeArtifacts } from './helpers.js';

test('heartbeat count and bounded snapshots never deserialize execution history; payload bytes survive reopen', async () => {
  const h = harness();
  try {
    const input = await submit(); h.journal.reserve(input);
    const png = 'A'.repeat(200_000);
    h.journal.update(input.executionId, row => { row.raw = { Payload: { PngBase64: png } }; });
    const stored = h.journal.db.prepare('SELECT record FROM executions').get() as { record: string };
    assert.ok(stored.record.length < 10_000);
    h.journal.all = () => { throw new Error('history scan'); };
    assert.equal(h.journal.unsettledCount(), 1);
    assert.equal(h.journal.unsettledSnapshots(1).length, 1);
    const reopened = new Journal(h.journal.filename, 'test-identity');
    try { assert.equal((reopened.get(input.executionId)!.raw!.Payload as any).PngBase64, png); }
    finally { reopened.close(); }
  } finally { h.close(); }
});

test('DescribeLane discovers a host without any Rhino document', async () => {
  let calls = 0;
  const router: any = {
    status: async () => ({}), listInstances: async () => [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }], Documents: [] }],
    describeCapabilities: async () => ({ Operations: [] }),
    describeLane: async (id: string, lane: string) => { assert.equal(id, hostId); assert.equal(lane, 'AiMo.Rhino'); calls++; return { Operations: [] }; },
    execute: async () => { throw new Error('must not execute'); },
  };
  const result = await new RouterAdapter('device-one', router, new FakeArtifacts()).discover({ includeTargets: true, includeCapabilities: true, target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino', scope: 'Host' } });
  assert.equal(calls, 1); assert.equal(result.capabilities.completeness, 'complete');
});

test('query activity requires no job, positive Router absence and idle host; does not rewrite result', async () => {
  const h = harness();
  try {
    const input = await submit(); const row = h.journal.reserve(input).row;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {} }, Date.now());
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    (h.adapter.router as any).listInstances = async () => [];
    assert.equal(await h.engine.originalActivity(input.executionId), 'not_running');
    h.engine.jobs.set(input.executionId, Promise.resolve());
    assert.equal(await h.engine.originalActivity(input.executionId), 'running');
    h.engine.jobs.clear();
    h.adapter.router.getRun = async () => ({ RunId: row.snapshot.routerRunId, State: 'Running' });
    assert.equal(await h.engine.originalActivity(input.executionId), 'running');
    h.adapter.router.getRun = async () => ({});
    assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
  } finally { h.close(); }
});

test('HTTPS timings cover success and failure without logging authority or payload', async () => {
  const { CloudArtifacts } = await import('../src/artifacts.js');
  const h = harness();
  try {
    const events: any[] = [];
    const artifacts = new CloudArtifacts('https://cloud.test', 'secret-token', h.directory, h.journal, 1024, async () => new Response('{}', { status: 503 }));
    artifacts.onHttpTiming = event => events.push(event);
    await assert.rejects(artifacts.json('/secret-path?token=secret', 'POST', { secret: 'body' }, 'Artifact'));
    assert.equal(events.length, 1); assert.equal(events[0].status, 503); assert.ok(events[0].durationMs >= 0);
    assert.ok(!JSON.stringify(events).includes('secret'));
    const failed = new CloudArtifacts('https://cloud.test', 'secret-token', h.directory, h.journal, 1024, async () => { throw new Error('private-url'); });
    failed.onHttpTiming = event => events.push(event);
    await assert.rejects(failed.json('/private-url', 'GET', undefined, 'Artifact'));
    assert.equal(events.length, 2); assert.equal(events[1].status, undefined);
  } finally { h.close(); }
});

test('host activity: busy, missing, failed and legacy lane observations never become time-only proof', async () => {
  const h = harness(100, async processId => ({ state: 'alive', processId, processStartUtc: '2026-01-01T00:00:00.000Z' }));
  try {
    const input = await submit({ target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino', scope: 'Host' } });
    h.journal.reserve(input); h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, hostProcess: { hostInstanceId: hostId, processId: 123, processStartUtc: '2026-01-01T00:00:00.000Z' }, routerObservation: { startedUtc: '2026-01-01T00:00:00Z', observedAt: '2026-01-01T00:00:00Z' } }, Date.now());
    (h.adapter.router as any).status = async () => ({ StartedUtc: '2026-01-02T00:00:00Z' });
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    for (const busy of [123, 0, null, undefined, 'invalid']) {
      (h.adapter.router as any).listInstances = async () => [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', ProcessId: 123, ProcessStartUtc: '2026-01-01T00:00:00.000Z', Lanes: [{ Name: 'AiMo.Rhino', UiThreadBusyMs: busy }] }];
      const before = JSON.stringify(h.journal.get(input.executionId));
      assert.equal(await h.engine.originalActivity(input.executionId), busy == null || busy === 0 ? 'not_running' : 'unknown');
      assert.equal(JSON.stringify(h.journal.get(input.executionId)), before);
    }
    (h.adapter.router as any).listInstances = async () => [];
    assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
    (h.adapter.router as any).listInstances = async () => { throw new Error('offline'); };
    assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
    (h.adapter.router as any).status = async () => ({});
    h.adapter.router.getRun = async () => { throw new Error('offline'); };
    assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
  } finally { h.close(); }
});

test('DescribeLane falls back only for old Router/host, not a busy or broken modern host', async () => {
  for (const code of ['UnknownRequest', 'HostVersionUnsupported', 'HostUnresponsive', 'LaneNotRegistered']) {
    let executed = 0;
    const router: any = {
      status: async () => ({}), listInstances: async () => [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: hostId }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] }],
      describeCapabilities: async () => ({ Operations: [] }), describeLane: async () => { throw new RouterError(code, 'fixture'); },
      execute: async () => { executed++; return { Success: true, Payload: { Operations: [] } }; },
    };
    await new RouterAdapter('device-one', router, new FakeArtifacts()).discover({ includeTargets: true, includeCapabilities: true, target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino', scope: 'Host' } });
    assert.equal(executed, ['UnknownRequest', 'HostVersionUnsupported'].includes(code) ? 1 : 0);
  }
});

test('query receipt field is optional, forwarded on the channel, and never stored in execution facts', async () => {
  const { DeviceSession } = await import('../src/channel.js');
  const { assertContract, assertResponse } = await import('@aimo/contracts/executor');
  const h = harness();
  try {
    const input = await submit(); h.journal.reserve(input); h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {} }, Date.now());
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    const messages: any[] = [];
    const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'secret', channelUrl: 'wss://cloud.test', protocolVersion: 'aimo/v1' }, connectorInstanceId: 'instance', cloudUrl: 'https://cloud.test', engine: h.engine }, text => messages.push(JSON.parse(text)));
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4194304, serverTime: new Date().toISOString() });
    const before = JSON.stringify(h.journal.get(input.executionId));
    await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'execution.query', commandId: 'query', connectionEpoch: 'epoch', sentAt: new Date().toISOString(), payload: { executionId: input.executionId } }));
    const receipt = messages.at(-1);
    assert.equal(receipt.originalActivity, 'not_running'); assertContract('DeviceEnvelope', receipt);
    assert.equal(JSON.stringify(h.journal.get(input.executionId)), before);
    delete receipt.originalActivity; assertResponse('DeviceEnvelope', receipt);
    assert.throws(() => assertContract('ExecutionSnapshot', { ...receipt.payload, originalActivity: 'not_running' }));
    session.close();
  } finally { h.close(); }
});

test('journal index migrates legacy records once; acknowledgements and rollback remain atomic', async () => {
  const h = harness();
  try {
    const input = await submit(); await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    h.journal.db.prepare('DELETE FROM metadata WHERE key=?').run('unsettled_index_v1');
    h.journal.db.exec('DELETE FROM unsettled_executions');
    const reopened = new Journal(h.journal.filename, 'test-identity');
    try {
      assert.equal(reopened.unsettledCount(), 1);
      assert.throws(() => reopened.update(input.executionId, current => { current.raw = { Png: 'A'.repeat(100000) }; throw new Error('rollback'); }));
      assert.equal(JSON.stringify(reopened.get(input.executionId)), JSON.stringify(row));
      reopened.acknowledge(input.executionId, row.snapshot.revision);
      assert.equal(reopened.unsettledCount(), 0); assert.deepEqual(reopened.unsettledSnapshots(), []);
      reopened.update(input.executionId, current => { current.raw = { Png: 'A'.repeat(100000) }; });
      reopened.db.exec("UPDATE execution_payloads SET body='corrupt'");
      assert.throws(() => reopened.get(input.executionId), /missing or corrupt/);
      assert.equal(reopened.unsettledCount(), 1, 'heartbeat does not load payload blobs');
    } finally { reopened.close(); }
  } finally { h.close(); }
});

test('old Cloud response validator accepts the additive activity receipt; new producer still validates its enum', async () => {
  const { readFileSync } = await import('node:fs');
  const { Ajv2020 } = await import('ajv/dist/2020.js');
  const addFormats = (await import('ajv-formats')).default;
  const { consumerSchema } = await import('../../../packages/contracts/scripts/standalone.mjs');
  const { assertContract } = await import('@aimo/contracts/executor');
  const schema = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/schema.json', import.meta.url), 'utf8'));
  delete schema.$defs.ExecutionSnapshotEnvelope.properties.originalActivity;
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
  const validate = ajv.compile(consumerSchema({ $ref: '#/$defs/ExecutionSnapshotEnvelope', $defs: schema.$defs }));
  const h = harness();
  try {
    const input = await submit(); const row = h.journal.reserve(input).row;
    const receipt = { schemaVersion: 'aimo/v1', kind: 'execution.snapshot', commandId: 'query', connectionEpoch: 'epoch', sentAt: new Date().toISOString(), payload: row.snapshot, originalActivity: 'not_running' };
    assert.ok(validate(receipt), JSON.stringify(validate.errors));
    assertContract('DeviceEnvelope', receipt);
    assert.throws(() => assertContract('DeviceEnvelope', { ...receipt, originalActivity: 'expired' }));
  } finally { h.close(); }
});

test('not-running query still recovers durable output bytes when artifact delivery is incomplete', async () => {
  const { DeviceSession } = await import('../src/channel.js');
  const h = harness();
  try {
    h.adapter.artifacts.failUpload = true;
    const input = await submit(); await h.engine.submit(input); await h.engine.drain();
    h.journal.update(input.executionId, row => { row.snapshot.resultCompleteness = 'incomplete'; });
    const before = h.journal.get(input.executionId)!;
    assert.ok(before.raw);
    h.adapter.artifacts.failUpload = false;
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    const messages: any[] = [];
    const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'secret', channelUrl: 'wss://cloud.test', protocolVersion: 'aimo/v1' }, connectorInstanceId: 'instance', cloudUrl: 'https://cloud.test', engine: h.engine }, text => messages.push(JSON.parse(text)));
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4194304, serverTime: new Date().toISOString() });
    await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'execution.query', commandId: 'query', connectionEpoch: 'epoch', sentAt: new Date().toISOString(), payload: { executionId: input.executionId } }));
    assert.equal(h.journal.get(input.executionId)!.snapshot.resultCompleteness, 'complete');
    assert.equal(h.adapter.dispatched.length, 1); session.close();
  } finally { h.close(); }
});

for (const changedRouter of [false, true]) test(`GH activity never borrows an idle Rhino lane (Router changed=${changedRouter})`, async () => {
  const h = harness();
  try {
    for (const kind of ['host_selector', 'host_handle'] as const) {
      const metadata = { hostInstanceId: hostId, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId: hostId };
      const target = kind === 'host_selector' ? { kind, deviceId: 'device-one', ...metadata } : { kind, deviceId: 'device-one', opaqueHandle: 'gh-target', metadata };
      const input = await submit({ target });
      h.journal.reserve(input); h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, routerObservation: { startedUtc: '2026-01-01T00:00:00Z', observedAt: '2026-01-01T00:00:00Z' } }, Date.now());
      (h.adapter.router as any).status = async () => ({ StartedUtc: changedRouter ? '2026-01-02T00:00:00Z' : '2026-01-01T00:00:00Z' });
      h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
      (h.adapter.router as any).listInstances = async () => [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Lanes: [{ Name: 'AiMo.Rhino', UiThreadBusyMs: null }, { Name: 'AiMo.Grasshopper', State: 'Ready' }] }];
      const before = JSON.stringify(h.journal.get(input.executionId));
      assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
      assert.equal(JSON.stringify(h.journal.get(input.executionId)), before);
    }
  } finally { h.close(); }
});

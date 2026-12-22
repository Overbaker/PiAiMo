import test from 'node:test';
import assert from 'node:assert/strict';
import { harness, submit, hostId } from './helpers.js';
import { RouterError } from '../src/generated/router-client.js';
import { DeviceSession } from '../src/channel.js';

const started = '2026-01-01T00:00:00.000Z';
const replacement = '2026-01-02T00:00:00.000Z';
const host = (time = started) => ({ HostInstanceId: hostId, Kind: 'Grasshopper', State: 'Ready', ProcessId: 123, ProcessStartUtc: time, Lanes: [] });
const target = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId: hostId };

test('dispatch persists the observed original host process before a lost response', async () => {
  const h = harness();
  try {
    (h.adapter.router as any).listInstances = async () => [host()];
    h.adapter.dispatch = async () => { throw new RouterError('TransportClosed', 'lost'); };
    const input = await submit({ target }); await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.outcome, 'unknown');
    assert.deepEqual((row.prepared as any).hostProcess, { hostInstanceId: hostId, processId: 123, processStartUtc: started });
  } finally { h.close(); }
});

for (const gone of [false, true]) test(`host process ${gone ? 'gone' : 'replaced'} releases GH activity without rewriting unknown results, including manual query`, async () => {
  const h = harness(100, async processId => gone ? { state: 'exited', processId } : { state: 'alive', processId, processStartUtc: replacement });
  try {
    const input = await submit({ target });
    h.journal.reserve(input);
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, routerObservation: { startedUtc: started, observedAt: started }, hostProcess: { hostInstanceId: hostId, processId: 123, processStartUtc: started } } as any, Date.now());
    (h.adapter.router as any).status = async () => ({ StartedUtc: replacement, Features: ['AuthoritativeHostDiscovery'] });
    (h.adapter.router as any).listInstances = async () => gone ? [] : [host(replacement)];
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'lost'); };
    const before = JSON.stringify(h.journal.get(input.executionId));
    assert.equal(await h.engine.originalActivity(input.executionId), 'not_running');
    await h.engine.query(input.executionId);
    assert.equal(JSON.stringify(h.journal.get(input.executionId)), before);
    const messages: any[] = [];
    const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'secret', channelUrl: 'wss://cloud.test', protocolVersion: 'aimo/v1' }, connectorInstanceId: 'instance', cloudUrl: 'https://cloud.test', engine: h.engine }, text => messages.push(JSON.parse(text)));
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4194304, serverTime: new Date().toISOString() });
    await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'execution.query', commandId: 'manual', connectionEpoch: 'epoch', sentAt: new Date().toISOString(), payload: { executionId: input.executionId } }));
    const receipt = messages.find(m => m.commandId === 'manual' && m.kind === 'execution.snapshot');
    assert.equal(receipt.originalActivity, 'not_running');
    assert.equal(receipt.originalActivityReason, 'host_process_replaced');
    assert.equal(JSON.stringify(h.journal.get(input.executionId)), before);
    assert.equal(h.adapter.dispatched.length, 0); session.close();
  } finally { h.close(); }
});

test('Router-only restart, legacy empty discovery and unresponsive hosts never prove host replacement', async () => {
  const h = harness(100, async processId => ({ state: 'alive', processId, processStartUtc: started }));
  try {
    const input = await submit({ target }); h.journal.reserve(input);
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, routerObservation: { startedUtc: started, observedAt: started }, hostProcess: { hostInstanceId: hostId, processId: 123, processStartUtc: started } } as any, Date.now());
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    for (const [features, instances] of [[['AuthoritativeHostDiscovery'], [host()]], [[], []], [['AuthoritativeHostDiscovery'], [{ ...host(), State: 'Unresponsive' }]], [['AuthoritativeHostDiscovery'], [{ ...host(), ProcessStartUtc: undefined }]]] as const) {
      (h.adapter.router as any).status = async () => ({ StartedUtc: replacement, Features: features });
      (h.adapter.router as any).listInstances = async () => instances;
      assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
    }
    (h.adapter.router as any).listInstances = async () => { throw new Error('discovery failed'); };
    assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
  } finally { h.close(); }
});

test('a host without process metadata still dispatches normally', async () => {
  const h = harness();
  try {
    (h.adapter.router as any).listInstances = async () => [{ HostInstanceId: hostId, Kind: 'Grasshopper', State: 'Ready' }];
    const input = await submit({ target }); await h.engine.submit(input); await h.engine.drain();
    assert.equal(h.adapter.dispatched.length, 1);
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'succeeded');
    assert.equal(h.journal.get(input.executionId)!.prepared?.hostProcess, undefined);
  } finally { h.close(); }
});

for (const scenario of [
  { name: 'same process alive without a pipe', table: { state: 'alive', processId: 123, processStartUtc: started }, pipes: [], expected: 'unknown' },
  { name: 'PID exited while its old pipe report remains', table: { state: 'exited', processId: 123 }, pipes: [host()], expected: 'not_running' },
  { name: 'PID reused with a different creation time', table: { state: 'alive', processId: 123, processStartUtc: replacement }, pipes: [host()], expected: 'not_running' },
  { name: 'failed process-table probe despite empty pipes', table: { state: 'unknown', processId: 123 }, pipes: [], expected: 'unknown' },
]) test(`OS process evidence: ${scenario.name}`, async () => {
  const { ConnectorEngine } = await import('../src/engine.js');
  const h = harness();
  try {
    const input = await submit({ target }); h.journal.reserve(input);
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, routerObservation: { startedUtc: started, observedAt: started }, hostProcess: { hostInstanceId: hostId, processId: 123, processStartUtc: started } } as any, Date.now());
    (h.adapter.router as any).status = async () => ({ StartedUtc: replacement, Features: ['AuthoritativeHostDiscovery'] });
    (h.adapter.router as any).listInstances = async () => scenario.pipes;
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    const engine = new ConnectorEngine('device-one', h.journal, h.adapter, 4, async () => scenario.table as any);
    assert.equal(await engine.originalActivity(input.executionId), scenario.expected);
  } finally { h.close(); }
});

test('an available Running Router record takes precedence over an exited PID and replaced Router', async () => {
  const { ConnectorEngine } = await import('../src/engine.js');
  const h = harness(); let probes = 0;
  try {
    const input = await submit({ target }); const row = h.journal.reserve(input).row;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, routerObservation: { startedUtc: started, observedAt: started }, hostProcess: { hostInstanceId: hostId, processId: 123, processStartUtc: started } } as any, Date.now());
    (h.adapter.router as any).status = async () => ({ StartedUtc: replacement, Features: ['AuthoritativeHostDiscovery'] });
    (h.adapter.router as any).listInstances = async () => [];
    h.adapter.router.getRun = async () => ({ RunId: row.snapshot.routerRunId, State: 'Running' });
    const engine = new ConnectorEngine('device-one', h.journal, h.adapter, 4, async () => { probes++; return { state: 'exited', processId: 123 }; });
    assert.equal(await engine.originalActivity(input.executionId), 'running');
    assert.equal(probes, 0);
  } finally { h.close(); }
});

test('Running observed after the OS probe still wins over termination evidence', async () => {
  const { ConnectorEngine } = await import('../src/engine.js');
  const h = harness(); let probed = false;
  try {
    const input = await submit({ target }); const row = h.journal.reserve(input).row;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, hostProcess: { hostInstanceId: hostId, processId: 123, processStartUtc: started } } as any, Date.now());
    h.adapter.router.getRun = async () => { if (probed) return { RunId: row.snapshot.routerRunId, State: 'Running' }; throw new RouterError('RunNotFound', 'gone'); };
    const engine = new ConnectorEngine('device-one', h.journal, h.adapter, 4, async () => { probed = true; return { state: 'exited', processId: 123 }; });
    assert.equal(await engine.originalActivity(input.executionId), 'running');
  } finally { h.close(); }
});

test('an injected process-probe rejection cannot change the unknown record or release capacity', async () => {
  const h = harness(100, async () => { throw new Error('OS probe timeout'); });
  try {
    const input = await submit({ target }); h.journal.reserve(input);
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: {}, hostProcess: { hostInstanceId: hostId, processId: 123, processStartUtc: started } } as any, Date.now());
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    const before = JSON.stringify(h.journal.get(input.executionId));
    assert.equal(await h.engine.originalActivity(input.executionId), 'unknown');
    assert.equal(JSON.stringify(h.journal.get(input.executionId)), before);
  } finally { h.close(); }
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '@aimo/contracts/executor';
import { RouterAdapter, type RouterPort } from '../src/router.js';
import { ConnectorEngine } from '../src/engine.js';
import { RouterError } from '../src/generated/router-client.js';
import { holdsCapacity } from '../../cloud/src/unknown-reconcile.js';
import { harness, submit, hostId, documentId, success } from './helpers.js';

const target = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId };
const start = '2026-01-01T00:00:00.000Z';

for (const identity of ['missing', 'malformed', 'present'] as const) test(`${identity} process identity is optional private preparation evidence, never an admission gate`, async () => {
  const h = harness(); let lists = 0, writes = 0;
  try {
    const router: RouterPort = {
      status: async () => ({ State: 'Ready' }),
      listInstances: async () => {
        assert.equal(++lists, 1, 'optional identity must reuse discovery, not add another lookup');
        return [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'Old host' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }],
          ...(identity === 'missing' ? {} : { ProcessId: 123, ProcessStartUtc: identity === 'present' ? start : 'unavailable' }) }];
      },
      describeCapabilities: async () => ({ Operations: [] }),
      execute: async request => {
        if (request.operationName === 'describe_capabilities') return { ...success(String(request.runId)), Payload: { Operations: [{ Name: 'fixture_write', Version: '1.0.0', Scope: 'RhinoDocument', TargetKind: 'Rhino', Mutability: 'Mutating', ParameterSchema: '{"type":"object","properties":{},"additionalProperties":false}' }] } };
        assert.equal(request.operationName, 'fixture_write'); writes++; return success(String(request.runId));
      },
      sequence: async () => { throw new Error('unexpected'); }, compose: async () => { throw new Error('unexpected'); },
      getRun: async () => { throw new RouterError('RunNotFound', 'gone'); }, cancelRun: async () => 'CancelAccepted',
    };
    router.call = async frame => ({ V: 3, Kind: 'Result', RequestId: frame.requestId, Execution: await router.execute((frame.execute as any).run) });
    const adapter = new RouterAdapter('device-one', router, h.adapter.artifacts);
    const discover = adapter.discover.bind(adapter);
    adapter.discover = async request => { const result = await discover(request); assertContract('DiscoveryResult', result); assert.equal('hostProcess' in result, false); return result; };
    const engine = new ConnectorEngine('device-one', h.journal, adapter);
    const input = await submit({ target, operationOrCode: { kind: 'operation', name: 'fixture_write', version: '1.0.0', parameters: {} } });
    await engine.submit(input); await engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.outcome, 'succeeded', JSON.stringify(row.snapshot));
    assert.equal(writes, 1); assert.equal(lists, 1);
    assert.deepEqual(row.prepared?.hostProcess, identity === 'present' ? { hostInstanceId: hostId, processId: 123, processStartUtc: start } : undefined);
    assert.equal(holdsCapacity({ sent: true, submit: input, snapshot: row.snapshot } as any, false), false, 'actual terminal result releases capacity normally');
  } finally { h.close(); }
});

for (const kind of ['missing', 'failed', 'unsupported'] as const) test(`unobservable process metadata (${kind}) permits dispatch but cannot prove host replacement`, async () => {
  let osQueries = 0;
  const h = harness(100, async processId => { osQueries++; return { state: 'exited', processId }; });
  try {
    if (kind === 'unsupported') (h.adapter.router as any).listInstances = undefined;
    else h.adapter.router.listInstances = async () => {
      if (kind === 'failed') throw new Error('optional metadata lookup failed');
      return [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready' }];
    };
    h.adapter.dispatch = async prepared => { h.adapter.dispatched.push(prepared); throw new RouterError('TransportClosed', 'lost reply'); };
    const input = await submit({ target }); await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(h.adapter.dispatched.length, 1);
    assert.equal(row.snapshot.outcome, 'unknown'); assert.equal(row.prepared?.hostProcess, undefined);
    const before = JSON.stringify(row);
    h.adapter.router.getRun = async () => { throw new RouterError('RunNotFound', 'gone'); };
    assert.deepEqual(await h.engine.originalActivityEvidence(input.executionId), { activity: 'unknown' });
    assert.equal(osQueries, 0);
    assert.equal(holdsCapacity({ sent: true, submit: input, snapshot: row.snapshot } as any, false, Date.parse(input.deadlineUtc) + 1), true);
    h.adapter.router.getRun = async () => ({ RunId: row.snapshot.routerRunId, State: 'Running' });
    assert.equal(await h.engine.originalActivity(input.executionId), 'running', 'existing running evidence still works');
    assert.equal(JSON.stringify(h.journal.get(input.executionId)), before);
  } finally { h.close(); }
});

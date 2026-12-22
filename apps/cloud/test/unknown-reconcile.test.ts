// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { UnknownReconciler, holdsCapacity } from '../src/unknown-reconcile.js';
import { assertContract } from '@aimo/contracts';
import type { ExecutionRecord } from '../src/records.js';
const execution = (id = 'one') => ({ sent: true, submit: { executionId: id, deadlineUtc: new Date(0).toISOString(), target: { deviceId: 'device' } }, snapshot: { outcome: 'unknown', dispatchState: 'dispatch_intent' }, result: { report: null, sourceEvidence: 'unresolved' } }) as ExecutionRecord;

test('bounded persisted schedule queries only, at 30/60/120 second intervals then five minutes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reconcile-')); const store = new Store(dir, true);
  try {
    const e = execution(); store.put('execution', 'one', e); const bytes = JSON.stringify(e); const queries: string[] = [];
    let scheduler = new UnknownReconciler(store, id => { queries.push(id); return true; });
    scheduler.tick(29_999); assert.equal(queries.length, 0);
    let at = 0;
    for (let i = 0; i < 12; i++) {
      at += [30_000, 60_000, 120_000][i] ?? 300_000;
      scheduler.tick(at); assert.equal(queries.length, i + 1);
      scheduler = new UnknownReconciler(store, id => { queries.push(id); return true; });
    }
    scheduler.tick(at + 9999999); assert.equal(queries.length, 12);
    assert.equal(JSON.stringify(store.get('execution', 'one')), bytes);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('PBT: arbitrary activity sequences release iff terminal or affirmative not_running, never elapsed time', () => {
  let seed = 3104;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let trial = 0; trial < 1000; trial++) {
    const e = execution(); const before = JSON.stringify(e);
    let released = false;
    for (let step = 0; step < 30; step++) {
      const receipt = ['running', 'unknown', 'not_running', undefined][next() % 4] as any;
      released ||= receipt === 'not_running';
      assert.equal(holdsCapacity(e, released, 1 + next()), !released);
      assert.equal(JSON.stringify(e), before);
    }
    e.snapshot.outcome = 'failed'; e.snapshot.dispatchState = 'terminal';
    assert.equal(holdsCapacity(e, false, 0), false);
  }
  assert.equal(holdsCapacity(execution(), true, -1), true, 'not_running only releases after deadline');
});

test('gateway admission: four unknowns hold capacity until matching not_running receipts; result bytes stay fixed', async () => {
  const { DeviceGateway } = await import('../src/gateway.js');
  const { submit } = await import('../../connector/test/helpers.js');
  const dir = mkdtempSync(join(tmpdir(), 'capacity-')); const store = new Store(dir, true);
  const gateway = new DeviceGateway(store, { principal: () => ({ principalId: 'owner', projectIds: [] }), executionDevice: () => {} } as any, 'http://localhost', () => {}, () => {});
  try {
    store.put('device', 'device-one', { device: { deviceId: 'device-one', ownerPrincipalId: 'owner', connectionState: 'online' } });
    const sent: any[] = [];
    const connection = { socket: { readyState: 1, send: (text: string) => sent.push(JSON.parse(text)) }, deviceId: 'device-one', epoch: 'epoch', knownExecutions: new Set(), commands: new Map(), capabilities: { maxConcurrentExecutions: 4 } };
    (gateway as any).connections.set('device-one', connection);
    const make = async (past: boolean) => {
      const input = await submit(past ? { deadlineUtc: new Date(0).toISOString() } : {});
      const snapshot = { executionId: input.executionId, routerRunId: '00000000-0000-4000-8000-000000000001', revision: 2, dispatchState: 'dispatch_intent', outcome: 'unknown', cancelState: 'none', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] };
      const record = { submit: input, snapshot, sent: past, result: past ? { snapshot: structuredClone(snapshot), report: null, sourceEvidence: 'unresolved' } : undefined } as ExecutionRecord;
      store.put('execution', input.executionId, record); return record;
    };
    const originals = await Promise.all(Array.from({ length: 4 }, () => make(true)));
    const bytes = originals.map(e => JSON.stringify(e.result));
    assert.equal(gateway.list('owner')[0]?.unknownCapacity, 4);
    for (const activity of ['running', 'unknown', undefined, 'not_running']) {
      for (const e of originals) {
        gateway.control(e, false);
        const command = sent.at(-1)!;
        (gateway as any).receive(connection, { ...command, kind: 'execution.snapshot', payload: { ...e.snapshot }, ...(activity ? { originalActivity: activity } : {}) });
      }
      assert.equal(gateway.list('owner')[0]?.unknownCapacity, activity === 'not_running' ? 0 : 4);
      const next = await make(false); gateway.submit(next);
      const saved = store.get<ExecutionRecord>('execution', next.submit.executionId)!;
      assert.equal(saved.sent, activity === 'not_running');
      if (activity !== 'not_running') assert.equal(saved.snapshot.error?.code, 'connector_busy');
      originals.forEach((e, i) => assert.equal(JSON.stringify(store.get<ExecutionRecord>('execution', e.submit.executionId)!.result), bytes[i]));
    }
    assert.equal(gateway.unknownCapacity('device-one'), 0, 'new work inside its deadline is not reported as stuck unknown capacity');
    const e = originals[0]!;
    assert.throws(() => (gateway as any).receive(connection, { kind: 'execution.snapshot', commandId: 'unsolicited', payload: { ...e.snapshot }, originalActivity: 'not_running' }), /original query/);
  } finally { gateway.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('scheduler processes bounded due work without deserializing the full execution history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reconcile-bounded-')); const store = new Store(dir, true);
  try {
    for (let i = 0; i < 100; i++) store.put('execution', String(i), execution(String(i)));
    const calls: string[] = []; const scheduler = new UnknownReconciler(store, id => { calls.push(id); return true; });
    store.all = () => { throw new Error('full-history scan'); };
    scheduler.tick(30000); assert.equal(calls.length, 32);
    scheduler.tick(30000); assert.equal(calls.length, 64); assert.equal(new Set(calls).size, 64);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('manual host-process replacement receipts free all four slots and expose the reason without changing results', async () => {
  const { DeviceGateway } = await import('../src/gateway.js');
  const { submit } = await import('../../connector/test/helpers.js');
  const dir = mkdtempSync(join(tmpdir(), 'host-reconcile-')); const store = new Store(dir, true);
  const gateway = new DeviceGateway(store, { principal: () => ({ principalId: 'owner', projectIds: [] }), executionDevice: () => {} } as any, 'http://localhost', () => {}, () => {});
  try {
    store.put('device', 'device-one', { device: { deviceId: 'device-one', ownerPrincipalId: 'owner', connectionState: 'online' } });
    const sent: any[] = [];
    const connection = { socket: { readyState: 1, send: (text: string) => sent.push(JSON.parse(text)) }, deviceId: 'device-one', epoch: 'epoch', knownExecutions: new Set(), commands: new Map(), capabilities: { maxConcurrentExecutions: 4 } };
    (gateway as any).connections.set('device-one', connection);
    const ghTarget = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: '00000000-0000-4000-8000-000000000010', targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId: '00000000-0000-4000-8000-000000000011' };
    const records: ExecutionRecord[] = [];
    for (let i = 0; i < 4; i++) {
      const input = await submit({ target: ghTarget, deadlineUtc: new Date(0).toISOString() });
      const snapshot = { executionId: input.executionId, routerRunId: '00000000-0000-4000-8000-000000000001', revision: 2, dispatchState: 'dispatch_intent', outcome: 'unknown', cancelState: 'none', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] };
      const record = { submit: input, snapshot, sent: true, result: { snapshot: structuredClone(snapshot), report: null, sourceEvidence: 'unresolved' } } as ExecutionRecord;
      store.put('execution', input.executionId, record); records.push(record);
    }
    assert.equal(gateway.unknownCapacity('device-one'), 4);
    for (const record of records) {
      const before = JSON.stringify(store.get('execution', record.submit.executionId));
      const pending = gateway.reconcile(record.submit.executionId, undefined, 100);
      const rejected = assert.rejects(pending, (e: any) => { assertContract('ApiError', e.error); return e.error?.code === 'execution_unresolved' && e.error.details?.reason === 'host_process_replaced' && e.error.details?.capacityReleased === true; });
      const query = sent.at(-1)!;
      (gateway as any).receive(connection, { ...query, kind: 'execution.snapshot', payload: record.snapshot, originalActivity: 'not_running', originalActivityReason: 'host_process_replaced' });
      await Promise.all([rejected, new Promise(resolve => setTimeout(resolve, 125))]);
      assert.equal((gateway.unknownReconciler.state(record.submit.executionId) as any).reason, 'host_process_replaced');
      assert.equal(JSON.stringify(store.get('execution', record.submit.executionId)), before);
    }
    assert.equal(gateway.unknownCapacity('device-one'), 0);
    const input = await submit({ target: { ...ghTarget, hostInstanceId: '00000000-0000-4000-8000-000000000012' } }); const next = { ...records[0]!, submit: input, sent: false, result: undefined, snapshot: { ...records[0]!.snapshot, executionId: input.executionId } };
    store.put('execution', input.executionId, next); gateway.submit(next);
    assert.equal(store.get<ExecutionRecord>('execution', input.executionId)!.sent, true);
  } finally { gateway.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('seeded PBT: capacity releases iff terminal, lane inactivity or OS-proven host-process replacement', async () => {
  const { hostProcessReplaced } = await import('../../connector/src/host-process.js');
  const hostInstanceId = '00000000-0000-4000-8000-000000000001';
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId, targetKind: 'Grasshopper' as const, scope: 'Host' as const };
  const original = { hostInstanceId, processId: 123, processStartUtc: '2026-01-01T00:00:00.000Z', imagePath: 'D:\\Rhino\\Rhino.exe' };
  let seed = 0x240410;
  const next = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  for (let trial = 0; trial < 1200; trial++) {
    const scenario = trial % 8;
    const observations = [
      { state: 'alive', processId: 123, processStartUtc: original.processStartUtc },
      { state: 'alive', processId: 123, processStartUtc: '2026-01-02T00:00:00.000Z' },
      { state: 'exited', processId: 123 },
      { state: 'unknown', processId: 123 },
      { state: 'alive', processId: 456, processStartUtc: '2026-01-02T00:00:00.000Z' },
      { state: 'alive', processId: 123, processStartUtc: original.processStartUtc, imagePath: 'D:\\Other.exe' },
      { state: 'alive', processId: 123, processStartUtc: '2026-01-02T00:00:00.000Z', imagePath: original.imagePath },
      { state: 'alive', processId: 123, processStartUtc: 'invalid' },
    ] as const;
    const observed = observations[scenario]!;
    const replaced = hostProcessReplaced(target, original, observed);
    assert.equal(replaced, [1, 2, 6].includes(scenario));
    const terminal = next() % 5 === 0;
    const laneMatches = trial % 2 === 0;
    const laneNotRunning = laneMatches && next() % 7 === 0;
    const e = execution(String(trial));
    if (terminal) { e.snapshot.outcome = 'failed'; e.snapshot.dispatchState = 'terminal'; }
    const before = JSON.stringify(e);
    assert.equal(!holdsCapacity(e, laneNotRunning || replaced), terminal || laneNotRunning || [1, 2, 6].includes(scenario));
    assert.equal(JSON.stringify(e), before);
    assert.equal(hostProcessReplaced(target, undefined, observed), false, 'no retroactive process identity');
  }
});

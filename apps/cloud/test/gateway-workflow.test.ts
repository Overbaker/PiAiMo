// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { executionDigest } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, connectedDevice, executionResult, ManagedPiFactory, newTask, serviceAt, eventually, waitForAbort, call } from './support/round2.js';

test('discovery coalesces only an identical target on the same connection and returns independent values', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-discovery-flight-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  let device: Awaited<ReturnType<typeof connectedDevice>> | undefined;
  try {
    const task = newTask(service); device = await connectedDevice(service, task.project.projectId, () => assert.fail('No dispatch expected'));
    await eventually(() => service.devices.observed(device!.credentials.deviceId).capabilities.observedAt !== null, 'Initial discovery');
    let requests = 0; device.socket.on('message', bytes => { if (JSON.parse(bytes.toString()).kind === 'discovery.request') requests++; });
    const deviceId = device.credentials.deviceId;
    const target = { kind: 'router_local' as const, deviceId };
    const results = await Promise.all([service.devices.discover(deviceId, target), service.devices.discover(deviceId, target), service.devices.discover(deviceId, target)]);
    assert.equal(requests, 1);
    results[0].capabilities.operations.length = 0;
    assert.notEqual(results[0].capabilities.operations.length, results[1].capabilities.operations.length);
    const inventory = service.devices.discover(deviceId);
    const superseded = assert.rejects(inventory, (error: unknown) => error instanceof CloudError && error.error.code === 'discovery_superseded');
    await service.devices.discover(deviceId, target);
    await superseded;
    assert.equal(requests, 3, 'device-wide and targeted queries cannot share their scope');
  } finally { if (device) await device.close(); else await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('reconciliation cancellation and timeout clean waits while a late original result remains authoritative', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-reconciliation-wait-'));
  const service = serviceAt(directory, new ManagedPiFactory(async (_manager, _cb, _context, signal) => waitForAbort(signal)), true);
  let device: Awaited<ReturnType<typeof connectedDevice>> | undefined;
  try {
    const task = newTask(service); let dispatches = 0; let queries = 0;
    device = await connectedDevice(service, task.project.projectId, () => { dispatches++; });
    device.socket.on('message', bytes => { if (JSON.parse(bytes.toString()).kind === 'execution.query') queries++; });
    const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'running', 'Model starts');
    const seed = async () => {
      const executionId = id(); const result = executionResult(executionId); result.snapshot.resultCompleteness = 'incomplete';
      const base = { executionId, projectId: task.project.projectId, conversationId: task.conversation.conversationId, runId: receipt.runId, agentId: id(), deadlineUtc: new Date(Date.now() + 60_000).toISOString(), target: { kind: 'router_local' as const, deviceId: device!.credentials.deviceId }, operationOrCode: call, inputBindings: [] };
      const execution: ExecutionRecord = { submit: { ...base, requestDigest: await executionDigest(base) }, snapshot: result.snapshot, result, sent: true, cancelRequested: false, toolCallId: id(), toolDigest: digest(call) };
      service.store.put('execution', executionId, execution); return execution;
    };
    const first = await seed(); const controller = new AbortController();
    const pending = service.devices.reconcile(first.submit.executionId, controller.signal, 1000);
    const cancelled = assert.rejects(pending, (e: unknown) => e instanceof CloudError && e.error.code === 'model_cancelled');
    controller.abort(); await cancelled;
    await eventually(() => queries === 1, 'One original query');
    const late = structuredClone(first.result!); late.snapshot.revision++; late.snapshot.resultCompleteness = 'complete';
    device.send('execution.result', late);
    await eventually(() => service.store.require<ExecutionRecord>('execution', first.submit.executionId).snapshot.resultCompleteness === 'complete', 'Late result must be stored');
    assert.equal((service.devices as any).waiters.size, 0);
    const second = await seed();
    await assert.rejects(service.devices.reconcile(second.submit.executionId, undefined, 25), (e: unknown) => e instanceof CloudError && e.error.code === 'reconciliation_pending');
    assert.equal((service.devices as any).waiters.size, 0);
    assert.equal(service.store.require<ExecutionRecord>('execution', second.submit.executionId).snapshot.resultCompleteness, 'incomplete');
    const before = queries;
    await assert.rejects(service.devices.reconcile(second.submit.executionId, AbortSignal.abort(), 25));
    assert.equal(queries, before); assert.equal(dispatches, 0); assert.deepEqual(device.errors, []);
  } finally { if (device) await device.close(); else await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

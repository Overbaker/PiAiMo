// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actor, call, connectedDevice, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

test('Cloud deadlines remain inside the Connector horizon with a two-second clock difference', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-admission-budget-'));
  let horizonError: unknown; let observed = false;
  const service = serviceAt(directory, new ManagedPiFactory(async (_manager, callbacks, _context, signal) => {
    await callbacks.execute('read-only-budget', call, [], signal);
  }), true);
  const task = newTask(service);
  const device = await connectedDevice(service, task.project.projectId, (submit, reply) => {
    try {
      const connectorNow = Date.now() - 2000;
      const remaining = Date.parse(submit.deadlineUtc) - connectorNow;
      assert.ok(remaining > 0 && remaining <= 600_000, `Connector would reject a ${remaining} ms horizon`);
    } catch (error) { horizonError = error; }
    observed = true; reply(executionResult(submit.executionId));
  });
  try {
    service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: { kind: 'router_local', deviceId: device.credentials.deviceId } });
    await eventually(() => observed, 'No execution was received');
    assert.ifError(horizonError);
  } finally { await service.close(); await device.close(); rmSync(directory, { recursive: true, force: true }); }
});

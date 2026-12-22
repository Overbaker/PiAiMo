// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract } from '@aimo/contracts';
import type { ExecutionRecord } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { id } from '../src/store.js';
import { actor, serviceAt, ManagedPiFactory } from './support/round2.js';
import { submit } from '../../connector/test/helpers.js';

test('device API projects current unknown capacity, including offline devices, without changing execution facts', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'device-capacity-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1' }); await http.listen(0);
  try {
    const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const auth = service.auth.login('round2', 'round2-test-only');
    const ticket = service.devices.pairing(actor.principalId, 'Owner PC');
    const credentials = service.devices.pair({ ...ticket, deviceIdentity: id(), connectorInstanceId: id(), connectorVersion: '0.1.0' });
    const input = await submit({ target: { kind: 'router_local', deviceId: credentials.deviceId }, deadlineUtc: new Date(0).toISOString() });
    const record = { submit: input, sent: true, snapshot: { executionId: input.executionId, outcome: 'unknown', dispatchState: 'dispatch_intent' } } as ExecutionRecord;
    service.store.put('execution', input.executionId, record);
    const before = JSON.stringify(service.store.get('execution', input.executionId));
    const list = async () => {
      const res = await fetch(`http://127.0.0.1:${address.port}/api/v1/devices`, { headers: { Cookie: 'aimo_session=' + auth.sessionId } });
      assert.equal(res.status, 200);
      const body = await res.json() as { devices: Array<{ unknownCapacity?: number; connectionState: string }> };
      assertContract('DeviceList', body); return body.devices;
    };
    assert.deepEqual((await list()).map(d => [d.connectionState, d.unknownCapacity]), [['offline', 1]]);
    service.devices.unknownReconciler.receipt(input.executionId, 'unknown');
    assert.equal((await list())[0]!.unknownCapacity, 1);
    service.devices.unknownReconciler.receipt(input.executionId, 'not_running');
    assert.equal((await list())[0]!.unknownCapacity, 0);
    assert.equal(JSON.stringify(service.store.get('execution', input.executionId)), before);
  } finally { await http.close(); rmSync(directory, { recursive: true, force: true }); }
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pairDevice } from '../src/pair.js';

test('manual pairing posts strict one-time identity and validates returned credentials', async () => {
  const pairingId = randomUUID(), pairingCode = 'p'.repeat(43), deviceId = randomUUID(); let submitted: any;
  const credentials = await pairDevice({ cloudUrl: 'https://cloud.test', pairingId, pairingCode, request: async (input, init) => {
    assert.equal(String(input), 'https://cloud.test/connector/v1/pair'); assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error'); submitted = JSON.parse(String(init?.body));
    return Response.json({ deviceId, deviceCredential: 'fixture-private', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, { status: 201 });
  }});
  assert.equal(submitted.pairingId, pairingId); assert.equal(submitted.pairingCode, pairingCode);
  assert.notEqual(submitted.deviceIdentity, submitted.connectorInstanceId); assert.equal(credentials.deviceId, deviceId);
});

test('manual pairing exposes only a stable rejection code', async () => {
  await assert.rejects(pairDevice({ cloudUrl: 'https://cloud.test', pairingId: randomUUID(), pairingCode: 'p'.repeat(43),
    request: async () => new Response('', { status: 401 }) }), { code: 'pairing_rejected' });
});

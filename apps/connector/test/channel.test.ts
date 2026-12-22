// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DeviceSession } from '../src/channel.js';
import { harness, submit } from './helpers.js';
import { assertContract } from '@aimo/contracts/executor';

test('handshake is distinct from business epoch, rejects stale and pre-welcome commands', async () => {
  const h = harness();
  try {
    const messages: string[] = [];
    const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'local-secret', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, connectorInstanceId: randomUUID(), cloudUrl: 'https://cloud.test', engine: h.engine }, text => messages.push(text));
    assertContract('ConnectorHello', session.hello()); assert.equal('connectionEpoch' in session.hello(), false);
    const input = await submit();
    const envelope = { schemaVersion: 'aimo/v1', commandId: randomUUID(), connectionEpoch: 'epoch-one', kind: 'execution.submit', sentAt: new Date().toISOString(), payload: input };
    await assert.rejects(session.receive(JSON.stringify(envelope)));
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch-one', heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString() });
    await assert.rejects(session.receive(JSON.stringify({ ...envelope, connectionEpoch: 'old-epoch' })), /current device connection/);
    await session.receive(JSON.stringify(envelope)); await h.engine.drain();
    const parsed = messages.map(message => JSON.parse(message));
    parsed.forEach(message => assertContract('DeviceEnvelope', message));
    assert.equal(parsed.some(message => message.kind === 'execution.received' && message.commandId === envelope.commandId), true);
    assert.equal(parsed.some(message => message.kind === 'execution.result'), true); assert.equal(h.adapter.dispatched.length, 1);
    const result = h.journal.get(input.executionId)!.result!;
    await session.receive(JSON.stringify({ ...envelope, kind: 'result.stored', payload: { executionId: input.executionId, revision: result.snapshot.revision, storedAt: new Date().toISOString() } }));
    assert.equal(h.journal.unsettled().length, 0);
  } finally { h.close(); }
});

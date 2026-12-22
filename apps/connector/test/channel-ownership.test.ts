// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { ConnectorChannel, DeviceSession } from '../src/channel.js';
import { ConnectorFailure } from '../src/errors.js';
import { harness, submit } from './helpers.js';

test('H4 a new welcomed connection owns the engine and invalidates old delayed commands', async () => {
  const h = harness();
  try {
    const firstMessages: string[] = []; const currentMessages: string[] = [];
    const options = { credentials: { deviceId: 'device-one', deviceCredential: 'fixture-only', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' as const }, connectorInstanceId: id(), cloudUrl: 'https://cloud.test', engine: h.engine };
    const first = new DeviceSession(options, text => firstMessages.push(text));
    const current = new DeviceSession(options, text => currentMessages.push(text));
    const welcome = { schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', heartbeatIntervalMs: 1000, maxMessageBytes: 1024 * 1024, serverTime: new Date().toISOString() };
    first.welcome({ ...welcome, connectionEpoch: 'first-epoch' });
    current.welcome({ ...welcome, connectionEpoch: 'current-epoch' });
    const input = await submit();
    const command = { schemaVersion: 'aimo/v1', commandId: id(), kind: 'execution.submit', sentAt: new Date().toISOString(), payload: input };
    await assert.rejects(first.receive(JSON.stringify({ ...command, connectionEpoch: 'first-epoch' })));
    assert.equal(h.journal.get(input.executionId), null);
    assert.equal(h.adapter.dispatched.length, 0);
    await current.receive(JSON.stringify({ ...command, connectionEpoch: 'current-epoch' }));
    await h.engine.drain();
    assert.equal(h.adapter.dispatched.length, 1);
    assert.equal(firstMessages.length, 0);
    assert.ok(currentMessages.some(message => JSON.parse(message).kind === 'execution.result'));
    first.close();
    const secondInput = await submit();
    await current.receive(JSON.stringify({ ...command, payload: secondInput, connectionEpoch: 'current-epoch' }));
    await h.engine.drain();
    assert.equal(h.adapter.dispatched.length, 2, 'closing an old session does not clear the new owner');
  } finally { await h.engine.drain(); h.close(); }
});

test('H4 negotiated message limits reject oversized commands before admission', async () => {
  const h = harness();
  try {
    const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'fixture-only', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, connectorInstanceId: id(), cloudUrl: 'https://cloud.test', engine: h.engine }, () => {});
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 1024, serverTime: new Date().toISOString() });
    assert.equal(session.maxMessageBytes, 1024); assert.equal(session.heartbeatIntervalMs, 1000);
    const input = await submit({ operationOrCode: { kind: 'operation', name: 'test_read', version: '1.0.0', parameters: { note: 'x'.repeat(1500) } } });
    await assert.rejects(session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', connectionEpoch: 'epoch', commandId: id(), kind: 'execution.submit', sentAt: new Date().toISOString(), payload: input })), /message byte limit/);
    assert.equal(h.journal.get(input.executionId), null); assert.equal(h.adapter.dispatched.length, 0);
    session.close();
    assert.throws(() => session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'other', heartbeatIntervalMs: 1000, maxMessageBytes: 1024, serverTime: new Date().toISOString() }), /cannot be reactivated/);
  } finally { await h.engine.drain(); h.close(); }
});

test('H4 Connector recognizes the stable handshake close reason and supported versions', async () => {
  const h = harness();
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  try {
    await once(server, 'listening');
    server.on('connection', socket => socket.on('message', () => socket.close(1008, JSON.stringify({ code: 'protocol_incompatible', supportedVersions: ['aimo/v1'] }))));
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const channel = new ConnectorChannel({ credentials: { deviceId: 'device-one', deviceCredential: 'fixture-only', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, connectorInstanceId: id(), cloudUrl: 'https://cloud.test', engine: h.engine });
    // Exercise only the internal handshake decoder; the separate WSS test covers run() TLS policy.
    const transport = channel as unknown as { connect(endpoint: URL): Promise<void> };
    await assert.rejects(transport.connect(new URL('ws://127.0.0.1:' + address.port)), error => error instanceof ConnectorFailure && error.code === 'protocol_incompatible' && error.message.includes('aimo/v1'));
    assert.equal(h.adapter.dispatched.length, 0);
  } finally { for (const socket of server.clients) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve())); h.close(); }
});

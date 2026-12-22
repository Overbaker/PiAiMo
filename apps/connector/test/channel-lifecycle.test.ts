// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as immediate } from 'node:timers/promises';
import { ConnectorChannel, DeviceSession, type ChannelOptions } from '../src/channel.js';
import { harness, submit } from './helpers.js';

function options(engine: ChannelOptions['engine']): ChannelOptions {
  return { credentials: { deviceId: 'device-one', deviceCredential: 'fixture-only',
    channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' },
  cloudUrl: 'https://cloud.test', connectorInstanceId: randomUUID(), engine };
}
test('closed protocol sessions cannot admit new execution records', async () => {
  const h = harness();
  try {
    const session = new DeviceSession(options(h.engine), () => {});
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1',
      connectionEpoch: 'epoch-one', heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString() });
    session.close();
    const input = await submit();
    await assert.rejects(session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', commandId: randomUUID(),
      connectionEpoch: 'epoch-one', kind: 'execution.submit', sentAt: new Date().toISOString(), payload: input })), /session is closed/);
    assert.equal(h.journal.get(input.executionId), null);
    assert.equal(h.adapter.dispatched.length, 0);
  } finally { h.close(); }
});
test('stopping a channel interrupts reconnect delay without opening another connection', async () => {
  const h = harness();
  try {
    let attempts = 0;
    let sawOffline!: () => void;
    const offline = new Promise<void>(resolve => { sawOffline = resolve; });
    const channel = new ConnectorChannel({ ...options(h.engine), onConnectionState: state => { if (state === 'offline') sawOffline(); } });
    (channel as unknown as { connect: () => Promise<void> }).connect = async () => { attempts++; throw new Error('fixture offline'); };
    const run = channel.run();
    await offline; await immediate();
    channel.stop();
    await Promise.race([run, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('stop did not interrupt backoff')), 500); timer.unref(); })]);
    assert.equal(attempts, 1);
  } finally { h.close(); }
});
test('drain waits for other executions before propagating a failed execution', async () => {
  const h = harness();
  let release!: () => void;
  try {
    const slow = new Promise<void>(resolve => { release = resolve; });
    h.engine.jobs.set('slow', slow);
    h.engine.jobs.set('failed', Promise.reject(new Error('fixture execution failure')));
    let settled = false;
    const drain = h.engine.drain().then(() => { settled = true; }, error => { settled = true; throw error; });
    const checked = assert.rejects(drain, /fixture execution failure/);
    await immediate(); assert.equal(settled, false);
    release(); await checked;
  } finally { release?.(); h.engine.jobs.clear(); h.close(); }
});
test('startup recovery stops before reading another row when connection ownership ends', async () => {
  const h = harness();
  try {
    const input = await submit(); h.journal.reserve(input);
    let queried = 0;
    h.engine.query = async () => { queried++; throw new Error('query must not run'); };
    await h.engine.recover(() => false);
    assert.equal(queried, 0);
  } finally { h.close(); }
});

test('revoked credential stays in reconnect loop until web authorization is restored', async () => {
  const h = harness();
  try {
    const { ConnectorFailure } = await import('../src/errors.js');
    const notices: string[] = [];
    const channel = new ConnectorChannel({ ...options(h.engine), onDiagnostic: code => notices.push(code) });
    let attempts = 0;
    (channel as unknown as { connect: () => Promise<void> }).connect = async () => {
      if (++attempts === 1) throw new ConnectorFailure('device_revoked', 'Revoked', 'auth');
      channel.stop();
    };
    await channel.run();
    assert.equal(attempts, 2); assert.deepEqual(notices, ['device_revoked']);
  } finally { h.close(); }
});

test('recovery-only revocation notice reaches UI without disabling old result traffic', async () => {
  const h = harness();
  try {
    const notices: string[] = [], sent: string[] = [];
    const session = new DeviceSession({ ...options(h.engine), onDiagnostic: code => notices.push(code) }, text => sent.push(text));
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch-one', heartbeatIntervalMs: 1000, maxMessageBytes: 4194304, serverTime: new Date().toISOString() });
    await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', commandId: randomUUID(), connectionEpoch: 'epoch-one', kind: 'error', sentAt: new Date().toISOString(), payload: { error: { code: 'device_revoked', category: 'auth', message: 'Reauthorize in web', retryPolicy: 'never', traceId: randomUUID() } } }));
    assert.deepEqual(notices, ['device_revoked']);
    session.send('heartbeat', { observedAt: new Date().toISOString(), unsettledExecutions: 0 });
    assert.equal(sent.length, 1); assert.equal(session.epoch, 'epoch-one');
  } finally { h.close(); }
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ConnectorFailure } from '../src/errors.js';
import { LauncherController, launcherProtocol, launcherErrorCode, parseLauncherCommand, type LauncherCommand, type LauncherService } from '../src/launcher-protocol.js';

const command = (action: Exclude<LauncherCommand['action'], 'pair'>): LauncherCommand => ({ schemaVersion: launcherProtocol, requestId: randomUUID(), action });
const pairCommand = (): Extract<LauncherCommand, { action: 'pair' }> => ({ schemaVersion: launcherProtocol, requestId: randomUUID(), action: 'pair', pairingId: randomUUID(), pairingCode: 'p'.repeat(43) });
function service(): LauncherService {
  return { snapshot: () => ({ phase: 'paired', paired: true, cloudUrl: 'https://cloud.test', deviceId: 'device-one', activeExecutions: 0, errorCode: null }),
    collectDiagnostics: async () => {}, login: async () => {}, pair: async () => {}, connect: async () => {}, beginStop: () => {}, disconnect: async () => {}, close: async () => {} };
}
test('launcher commands reject extra fields, duplicated keys and unknown versions/actions', () => {
  const valid = command('connect');
  assert.deepEqual(parseLauncherCommand(JSON.stringify(valid)), valid);
  for (const bad of [{ ...valid, token: 'must-not-be-read' }, { ...valid, schemaVersion: 'future' }, { ...valid, action: 'exec' }])
    assert.throws(() => parseLauncherCommand(JSON.stringify(bad)));
  assert.throws(() => parseLauncherCommand(JSON.stringify(valid).replace('{', '{"action":"login",')));
  const pair = pairCommand(); assert.deepEqual(parseLauncherCommand(JSON.stringify(pair)), pair);
  for (const bad of [{ ...pair, pairingCode: 'short' }, { ...pair, pairingId: 'not-an-id' }, { ...pair, token: 'secret' },
    { ...valid, pairingCode: 'p'.repeat(43), pairingId: randomUUID() }]) assert.throws(() => parseLauncherCommand(JSON.stringify(bad)));
});
test('untrusted failure text or codes cannot disclose secrets to the launcher', () => {
  const secret = 'private-credential-value';
  assert.equal(launcherErrorCode(new Error(secret)), 'connector_control_failed');
  assert.equal(launcherErrorCode(new ConnectorFailure(secret, secret)), 'connector_control_failed');
  assert.equal(launcherErrorCode(new ConnectorFailure('login_denied', secret)), 'login_denied');
});
test('shutdown cancels pending browser login and waits before closing storage', async () => {
  const events: string[] = [];
  const actions = service();
  actions.login = signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { events.push('login-cancelled'); reject(new ConnectorFailure('login_cancelled', 'cancelled')); }, { once: true });
  });
  actions.beginStop = () => { events.push('admission-stopped'); };
  actions.disconnect = async () => { events.push('disconnected'); };
  actions.close = async () => { events.push('closed'); };
  const controller = new LauncherController(actions, () => {});
  const login = controller.execute(command('login'));
  const shutdown = await controller.execute(command('shutdown'));
  assert.equal((await login).errorCode, 'login_cancelled');
  assert.equal(shutdown.ok, true);
  assert.deepEqual(events, ['login-cancelled', 'admission-stopped', 'disconnected', 'closed']);
  assert.equal((await controller.execute(command('connect'))).errorCode, 'launcher_stopping');
});
test('overlapping start actions do not launch a second connection', async () => {
  let release!: () => void; let starts = 0;
  const actions = service(); actions.connect = () => { starts++; return new Promise<void>(resolve => { release = resolve; }); };
  const controller = new LauncherController(actions, () => {});
  const first = controller.execute(command('connect'));
  assert.equal((await controller.execute(command('connect'))).errorCode, 'launcher_busy');
  release(); assert.equal((await first).ok, true); assert.equal(starts, 1);
});

test('manual pairing forwards one-time fields only to the service and returns no secret', async () => {
  const calls: string[][] = []; const actions = service();
  actions.pair = async (id, code) => { calls.push([id, code]); };
  const pair = pairCommand(); const result = await new LauncherController(actions, () => {}).execute(pair);
  assert.deepEqual(calls, [[pair.pairingId, pair.pairingCode]]); assert.deepEqual(result, { requestId: pair.requestId, ok: true, errorCode: null });
  assert.equal(JSON.stringify(result).includes(pair.pairingCode), false);
});

test('shutdown during disconnect cannot acknowledge completion before in-flight work drains', async () => {
  let release!: () => void; let disconnects = 0; let closes = 0; let acknowledged = false;
  const drain = new Promise<void>(resolve => { release = resolve; });
  const actions = service();
  actions.disconnect = async () => { disconnects++; await drain; };
  actions.close = async () => { closes++; };
  const controller = new LauncherController(actions, () => {});
  const disconnect = controller.execute(command('disconnect'));
  const shutdown = controller.execute(command('shutdown')).then(reply => { acknowledged = true; return reply; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(disconnects, 1); assert.equal(closes, 0); assert.equal(acknowledged, false);
  assert.equal((await controller.execute(command('connect'))).errorCode, 'launcher_stopping');
  release();
  assert.equal((await disconnect).ok, true); assert.equal((await shutdown).ok, true);
  assert.equal(disconnects, 1); assert.equal(closes, 1);
});

test('a failed drain does not close storage or report successful shutdown', async () => {
  let closes = 0;
  const actions = service();
  actions.disconnect = async () => { throw new ConnectorFailure('recovery_pending', 'Work has not settled.'); };
  actions.close = async () => { closes++; };
  const controller = new LauncherController(actions, () => {});
  const result = await controller.execute(command('shutdown'));
  assert.equal(result.ok, false); assert.equal(result.errorCode, 'recovery_pending');
  assert.equal(closes, 0);
});

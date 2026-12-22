// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, randomBytes } from 'node:crypto';
import { Auth, credentialHash, type Account } from '../src/auth.js';
import { Store } from '../src/store.js';
import { DeviceGateway } from '../src/gateway.js';
import { DeviceLogin } from '../src/device-login.js';
import { sha256 } from '../src/google-login.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'aimo-device-login-')); const store = new Store(root, true);
  const accounts: Account[] = [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('test-only') }, { principalId: 'bob', accountName: 'bob', displayName: 'Bob', credentialHash: credentialHash('test-only') }];
  const auth = new Auth(store, accounts); auth.grant('alice', 'project-a'); auth.grant('bob', 'project-b'); store.put('project', 'project-a', {}); store.put('project', 'project-b', {});
  const devices = new DeviceGateway(store, auth, 'https://pi.example', () => {}, () => {});
  const flow = new DeviceLogin(store, auth, devices, 'https://pi.example');
  const alice = auth.authenticate('aimo_session=' + auth.login('alice', 'test-only').sessionId, undefined);
  const bob = auth.authenticate('aimo_session=' + auth.login('bob', 'test-only').sessionId, undefined);
  const verifier = randomBytes(32).toString('base64url');
  const request = { deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', displayName: 'Designer PC', redirectUri: 'http://127.0.0.1:45678/aimo/callback', state: randomBytes(32).toString('base64url'), codeChallenge: sha256(verifier), codeChallengeMethod: 'S256' as const };
  return { store, accounts, auth, devices, flow, alice, bob, verifier, request, close: () => { devices.close(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
test('device approval is account scoped, private, PKCE bound and redeemed exactly once', () => {
  const r = setup();
  try {
    const ticket = r.flow.start(r.request);
    const view = r.flow.view(r.alice, ticket.requestId);
    for (const key of ['state', 'codeChallenge', 'redirectUri', 'deviceCredential']) assert.equal(Object.hasOwn(view, key), false);
    assert.throws(() => r.flow.decide(r.bob, ticket.requestId, { decision: 'approve', projectId: 'project-a' } as any), /Invalid/);
    const reply = r.flow.decide(r.alice, ticket.requestId, { decision: 'approve' });
    assert.equal(r.store.all('device').length, 0); assert.equal(reply.authorizationUrl.includes('deviceCredential'), false);
    const callback = new URL(reply.authorizationUrl); assert.equal(callback.searchParams.get('state'), r.request.state);
    const exchange = { requestId: ticket.requestId, code: callback.searchParams.get('code')!, codeVerifier: r.verifier };
    assert.throws(() => r.flow.exchange({ ...exchange, codeVerifier: 'a'.repeat(43) }), /cannot be redeemed/);
    assert.throws(() => r.flow.decide(r.alice, ticket.requestId, { decision: 'deny' }), /already been decided/);
    assert.throws(() => r.flow.view(r.bob, ticket.requestId), /different account/);
    const credential = r.flow.exchange(exchange); assert.equal(r.devices.list('alice')[0]!.ownerPrincipalId, 'alice');
    assert.equal(r.store.all('device').length, 1); assert.equal(r.store.all('pairing').length, 0);
    assert.throws(() => r.flow.exchange(exchange), /cannot be redeemed/); assert.equal(r.store.all('device').length, 1);
    r.devices.revoke(credential.deviceId); assert.throws(() => r.auth.device(credential.deviceCredential), /invalid or revoked/);
  } finally { r.close(); }
});
test('callbacks cannot redirect outside the local fixed endpoint', () => {
  const r = setup();
  try {
    for (const redirectUri of ['https://attacker.invalid/aimo/callback', 'http://localhost:45678/aimo/callback', 'http://127.0.0.1:45678/other', 'http://127.0.0.1:45678/aimo/callback?next=bad', 'http://user@127.0.0.1:45678/aimo/callback', 'http://127.0.0.1:80/aimo/callback']) assert.throws(() => r.flow.start({ ...r.request, redirectUri }), /callback/);
    assert.equal(r.store.all('device_login').length, 0);
  } finally { r.close(); }
});
test('denial, expiry and permission revocation never issue credentials; expired requests can be cleaned independently of execution records', () => {
  const r = setup();
  try {
    const denied = r.flow.start(r.request); const declined = r.flow.decide(r.alice, denied.requestId, { decision: 'deny' });
    assert.equal(new URL(declined.authorizationUrl).searchParams.get('error'), 'access_denied');
    assert.throws(() => r.flow.exchange({ requestId: denied.requestId, code: 'a'.repeat(43), codeVerifier: r.verifier }), /cannot be redeemed/);
    const expired = r.flow.start(r.request); const old = r.store.require<any>('device_login', expired.requestId); old.expiresAt = new Date(0).toISOString(); r.store.put('device_login', expired.requestId, old);
    assert.throws(() => r.flow.view(r.alice, expired.requestId), /expired/);
    r.store.put('execution', 'retained', { marker: 'never clear this during auth cleanup' });
    const revoked = r.flow.start(r.request); assert.equal(r.store.get('device_login', expired.requestId), undefined);
    const redirect = r.flow.decide(r.alice, revoked.requestId, { decision: 'approve' });
    r.accounts.splice(r.accounts.findIndex(a => a.principalId === 'alice'), 1);
    assert.throws(() => r.flow.exchange({ requestId: revoked.requestId, code: new URL(redirect.authorizationUrl).searchParams.get('code')!, codeVerifier: r.verifier }), /configured/);
    assert.equal(r.store.all('device').length, 0); assert.equal(r.store.all('execution').length, 1);
  } finally { r.close(); }
});

test('pending authorization capacity is bounded and a storage failure rolls back credential issuance', () => {
  const r = setup();
  try {
    for (let index = 0; index < 1000; index++) r.store.put('device_login', 'fixture-' + index, { requestId: 'fixture-' + index, expiresAt: new Date(Date.now() + 60000).toISOString() });
    assert.throws(() => r.flow.start(r.request), /Too many device authorizations/);
    for (let index = 0; index < 1000; index++) r.store.delete('device_login', 'fixture-' + index);
    const ticket = r.flow.start(r.request); const approved = r.flow.decide(r.alice, ticket.requestId, { decision: 'approve' });
    const exchange = { requestId: ticket.requestId, code: new URL(approved.authorizationUrl).searchParams.get('code')!, codeVerifier: r.verifier };
    r.store.db.exec("CREATE TRIGGER reject_device BEFORE INSERT ON records WHEN NEW.bucket='device' BEGIN SELECT RAISE(ABORT,'test storage failure'); END;");
    assert.throws(() => r.flow.exchange(exchange), /test storage failure/);
    assert.equal(r.store.all('device').length, 0); assert.equal(r.store.all('pairing').length, 0); assert.equal(r.flow.view(r.alice, ticket.requestId).status, 'approved');
    r.store.db.exec('DROP TRIGGER reject_device');
    assert.ok(r.flow.exchange(exchange).deviceId); assert.equal(r.store.all('device').length, 1);
  } finally { r.close(); }
});


test('an account with no projects can approve a device; old project approvals cannot be redeemed after upgrade', () => {
  const r = setup();
  try {
    r.store.delete('membership', 'alice:project-a');
    const ticket = r.flow.start(r.request);
    const redirect = r.flow.decide(r.alice, ticket.requestId, { decision: 'approve' });
    const request = { requestId: ticket.requestId, code: new URL(redirect.authorizationUrl).searchParams.get('code')!, codeVerifier: r.verifier };
    const approved = r.store.require<any>('device_login', ticket.requestId); delete approved.ownershipModel; r.store.put('device_login', ticket.requestId, approved);
    assert.throws(() => r.flow.exchange(request), /again to confirm account ownership/);
    approved.ownershipModel = 'account'; r.store.put('device_login', ticket.requestId, approved);
    const device = r.flow.exchange(request); assert.equal(r.devices.list('alice')[0]!.deviceId, device.deviceId);
  } finally { r.close(); }
});

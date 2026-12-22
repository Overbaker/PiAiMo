// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, sign } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { Auth, credentialHash, type Account } from '../src/auth.js';
import { Store } from '../src/store.js';
import { GoogleOidc, GoogleLogin, type GoogleProvider } from '../src/google-login.js';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const clientId = 'test.apps.googleusercontent.com';
const identity = { subject: 'google-123', email: 'owner@gmail.com', emailVerified: true };
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'aimo-google-')); const store = new Store(root, true);
  const accounts: Account[] = [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture-password'), google: { email: identity.email } }, { principalId: 'other', accountName: 'other', displayName: 'Other', google: { subject: 'google-other' } }];
  const auth = new Auth(store, accounts); auth.grant('owner', 'existing-project');
  const close = () => { store.close(); rmSync(root, { recursive: true, force: true }); };
  return { store, auth, accounts, close };
}
test('Google OIDC uses the real SDK to verify signatures, issuer, audience, nonce and expiry', async t => {
  const client = new OAuth2Client({ clientId });
  const signer = (overrides: Record<string, unknown> = {}, key = keys.privateKey) => {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: clientId, sub: identity.subject, email: identity.email, email_verified: true, nonce: 'expected-nonce', iat: Math.floor(Date.now() / 1000) - 1, exp: Math.floor(Date.now() / 1000) + 120, ...overrides })).toString('base64url');
    return header + '.' + payload + '.' + sign('RSA-SHA256', Buffer.from(header + '.' + payload), key).toString('base64url');
  };
  let token = signer();
  t.mock.method(client, 'getToken', async () => ({ tokens: { id_token: token } }));
  t.mock.method(client, 'getFederatedSignonCertsAsync', async () => ({ certs: { fixture: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() }, format: 'PEM' }));
  const google = new GoogleOidc({ clientId, clientSecret: 'test-only' }, 'https://pi.example/api/v1/auth/google/callback', client);
  const url = new URL(google.authorizationUrl('browser-state', 'expected-nonce', 'challenge'));
  assert.equal(url.origin, 'https://accounts.google.com'); assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.deepEqual(await google.exchange('code', 'verifier', 'expected-nonce'), identity);
  for (const bad of [{ iss: 'https://attacker.invalid' }, { aud: 'other-client' }, { nonce: 'wrong' }, { exp: Math.floor(Date.now() / 1000) - 3600 }, { exp: 'not-a-number' }, { sub: 123 }, { email_verified: false }, { azp: 'other-client' }]) {
    token = signer(bad); await assert.rejects(google.exchange('code', 'verifier', 'expected-nonce'), /could not be verified/);
  }
  token = signer({}, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey);
  await assert.rejects(google.exchange('code', 'verifier', 'expected-nonce'), /could not be verified/);
});
test('Google identity retains the original principal and project, pins sub, and rejects unlisted or ambiguous users', () => {
  const rig = setup();
  try {
    const result = rig.auth.googleLogin(identity);
    assert.equal(result.session.principal.principalId, 'owner'); assert.deepEqual(result.session.principal.projectIds, ['existing-project']);
    assert.equal(rig.auth.googleLogin({ ...identity, email: 'renamed@gmail.com' }).session.principal.principalId, 'owner');
    assert.throws(() => rig.auth.googleLogin({ ...identity, subject: 'different-google-user' }), /different Google identity/);
    assert.throws(() => rig.auth.googleLogin({ subject: 'unlisted', email: 'unlisted@gmail.com', emailVerified: true }), /not authorized/);
    assert.throws(() => rig.auth.googleLogin({ ...identity, emailVerified: false }), /not authorized/);
    assert.throws(() => rig.auth.login('other', 'fixture-password'), /Invalid account/);
    assert.equal(rig.auth.login('owner', 'fixture-password').session.principal.principalId, 'owner');
    assert.throws(() => new Auth(rig.store, [rig.accounts[0]!, { ...rig.accounts[0]!, accountName: 'duplicate-id' }]), /duplicate/);
    delete rig.accounts[0]!.google;
    assert.throws(() => rig.auth.googleLogin(identity), /not authorized/);
  } finally { rig.close(); }
});
test('bootstrap by email needs Google authority, while an explicit Google sub can admit an external email', () => {
  const rig = setup();
  try {
    rig.accounts[0]!.google = { email: 'owner@external.example' };
    assert.throws(() => rig.auth.googleLogin({ ...identity, email: 'owner@external.example' }), /not authorized/);
    assert.equal(rig.auth.googleLogin({ ...identity, email: 'owner@external.example', hostedDomain: 'external.example' }).session.principal.principalId, 'owner');
    assert.equal(rig.auth.googleLogin({ subject: 'google-other', email: 'legacy@external.example', emailVerified: true }).session.principal.principalId, 'other');
  } finally { rig.close(); }
});
test('browser state is private, one-shot and expiry bounded; denied and invalid callbacks never create sessions', async () => {
  const rig = setup(); let calls = 0;
  const provider: GoogleProvider = { authorizationUrl: state => 'https://accounts.google.com/o/oauth2/v2/auth?state=' + state, exchange: async () => { calls++; return identity; } };
  const flow = new GoogleLogin(rig.store, rig.auth, provider);
  try {
    assert.throws(() => flow.start('https://attacker.invalid'), /Return location/);
    assert.throws(() => flow.start('//attacker.invalid'), /Return location/);
    const started = flow.start('/'); const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    await assert.rejects(flow.callback(state, 'wrong-browser', 'code'), /another browser/); assert.equal(calls, 0);
    const results = await Promise.allSettled([flow.callback(state, started.cookie, 'code'), flow.callback(state, started.cookie, 'code')]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1); assert.equal(calls, 1); assert.equal(rig.store.all('auth').length, 1);
    const denied = flow.start('/'); const deniedState = new URL(denied.authorizationUrl).searchParams.get('state')!;
    assert.equal((await flow.callback(deniedState, denied.cookie, '', true)).location, '/?authError=google_cancelled');
    const expired = flow.start('/'); const expiredState = new URL(expired.authorizationUrl).searchParams.get('state')!;
    const saved = rig.store.require<any>('google_login', expiredState); saved.expiresAt = Date.now() - 1; rig.store.put('google_login', expiredState, saved);
    await assert.rejects(flow.callback(expiredState, expired.cookie, 'code'), /expired/); assert.equal(calls, 1);
    const failed = flow.start('/'); const failedState = new URL(failed.authorizationUrl).searchParams.get('state')!;
    provider.exchange = async () => { throw new Error('SENSITIVE_PROVIDER_MESSAGE'); };
    assert.equal((await flow.callback(failedState, failed.cookie, 'code')).location, '/?authError=google_verification_failed');
  } finally { rig.close(); }
});

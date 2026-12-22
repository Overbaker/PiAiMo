// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { browserLogin } from '../src/login.js';
import { ConnectorFailure } from '../src/errors.js';

function fixture() {
  const cloudUrl = 'https://pi.example'; const requestId = randomUUID(); const credential = 'test-device-credential';
  let started: any; let exchanges = 0;
  const request: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/connector/v1/login')) {
      started = JSON.parse(String(init?.body));
      return Response.json({ requestId, authorizationUrl: cloudUrl + '/connect?request=' + requestId, expiresAt: new Date(Date.now() + 60_000).toISOString() }, { status: 201 });
    }
    exchanges++; const exchange = JSON.parse(String(init?.body));
    assert.equal(exchange.requestId, requestId); assert.equal(exchange.code, 'c'.repeat(43));
    assert.equal(createHash('sha256').update(exchange.codeVerifier).digest('base64url'), started.codeChallenge);
    return Response.json({ deviceId: randomUUID(), deviceCredential: credential, channelUrl: 'wss://pi.example/connector/v1/channel', protocolVersion: 'aimo/v1' });
  };
  return { cloudUrl, request, get start() { return started; }, get exchanges() { return exchanges; }, credential };
}
test('native login rejects wrong state, matches PKCE and closes the callback listener after success', async () => {
  const f = fixture(); let callback = '';
  const credentials = await browserLogin({ cloudUrl: f.cloudUrl, request: f.request, timeoutMs: 5000, openBrowser: async url => {
    assert.equal(new URL(url).origin, f.cloudUrl); callback = f.start.redirectUri;
    const invalid = await fetch(callback + '?state=' + 'x'.repeat(43) + '&code=' + 'c'.repeat(43)); assert.equal(invalid.status, 400);
    assert.equal(f.exchanges, 0);
    const valid = await fetch(callback + '?' + new URLSearchParams({ state: f.start.state, code: 'c'.repeat(43) })); assert.equal(valid.status, 200); await valid.text();
  } });
  assert.equal(credentials.deviceCredential, f.credential); assert.equal(f.exchanges, 1);
  await assert.rejects(fetch(callback));
});
test('cancel and timeout stop native authorization without redeeming or keeping a listener', async () => {
  for (const kind of ['cancel', 'timeout'] as const) {
    const f = fixture(); const controller = new AbortController(); let callback = '';
    await assert.rejects(browserLogin({ cloudUrl: f.cloudUrl, request: f.request, timeoutMs: kind === 'timeout' ? 100 : 5000, signal: controller.signal, openBrowser: async () => { callback = f.start.redirectUri; if (kind === 'cancel') controller.abort(); } }), error => error instanceof ConnectorFailure && error.code === (kind === 'cancel' ? 'login_cancelled' : 'login_expired'));
    assert.equal(f.exchanges, 0); await assert.rejects(fetch(callback));
  }
});
test('native login does not open untrusted origins and preserves stable startup errors', async () => {
  let opened = false;
  await assert.rejects(browserLogin({ cloudUrl: 'https://pi.example', timeoutMs: 5000, request: async () => Response.json({ requestId: randomUUID(), authorizationUrl: 'https://attacker.invalid/connect', expiresAt: new Date(Date.now() + 60_000).toISOString() }), openBrowser: async () => { opened = true; } }), /paired cloud origin/);
  assert.equal(opened, false);
  const f = fixture();
  await assert.rejects(browserLogin({ cloudUrl: f.cloudUrl, request: f.request, timeoutMs: 5000, openBrowser: async () => { throw new Error('PRIVATE_BROWSER_FAILURE'); } }), error => error instanceof ConnectorFailure && error.code === 'login_failed' && !error.message.includes('PRIVATE_BROWSER_FAILURE'));
  assert.equal(f.exchanges, 0); await assert.rejects(fetch(f.start.redirectUri));
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { browserLogin } from '../src/login.js';
import { callbackLanguage, loginText } from '../src/login-text.js';
import { ConnectorFailure } from '../src/errors.js';

for (const [header, expected] of [[undefined, 'en'], ['en-US', 'en'], ['zh-CN', 'zh'],
  ['fr, zh;q=0.8', 'zh'], ['en-GB, zh-CN', 'en'], ['de-DE, fr', 'en'], ['zh-TW', 'zh']] as const) {
  test('callback language: ' + String(header), () => assert.equal(callbackLanguage(header), expected));
}

for (const header of [undefined, 'en-US', 'zh-CN', 'fr, zh;q=0.8']) {
  test('callback responses and security headers follow ' + String(header), async context => {
    let listener!: (incoming: any, outgoing: any) => void;
    const server = Object.assign(new EventEmitter(), { listen: (_port: number, _host: string, ready: () => void) => ready(),
      address: () => ({ port: 12345 }), closeAllConnections: () => {}, close: (closed: () => void) => closed() });
    context.mock.method(http, 'createServer', (callback: typeof listener) => { listener = callback; return server as never; });
    syncBuiltinESMExports();
    let started: any;
    const requestId = randomUUID();
    const request: typeof fetch = async url => {
      assert.ok(String(url).startsWith('https://cloud.test/connector/v1/login'));
      return Response.json(String(url).endsWith('/token')
        ? { deviceId: randomUUID(), deviceCredential: 'private', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }
        : { requestId, authorizationUrl: 'https://cloud.test/connect?request=' + requestId, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    };
    const copy = loginText[callbackLanguage(header)];
    const callback = (url: string, method = 'GET', host = '127.0.0.1:12345') => {
      const headers: Record<string, string> = {}; let status = 200; let body = '';
      listener({ url, method, headers: { host, 'accept-language': header } }, {
        setHeader: (key: string, value: string) => { headers[key] = value; },
        writeHead: (value: number) => { status = value; }, end: (text: string) => { body = text; },
      });
      assert.deepEqual(headers, { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'", 'Content-Type': 'text/plain; charset=utf-8' });
      return { status, body };
    };
    try {
      for (const outcome of ['success', 'cancelled', 'invalidResponse'] as const) {
        const operation = browserLogin({ cloudUrl: 'https://cloud.test', timeoutMs: 5000,
          request: async (url, init) => { if (!String(url).endsWith('/token')) started = JSON.parse(String(init?.body)); return request(url, init); },
          openBrowser: async () => {
            assert.deepEqual(callback('http://['), { status: 400, body: copy.invalidUrl });
            assert.deepEqual(callback('/other'), { status: 404, body: copy.notFound });
            assert.deepEqual(callback('/aimo/callback', 'POST'), { status: 404, body: copy.notFound });
            assert.deepEqual(callback('/aimo/callback', 'GET', 'evil.test'), { status: 404, body: copy.notFound });
            assert.deepEqual(callback('/aimo/callback?state=wrong'), { status: 400, body: copy.stateMismatch });
            const path = '/aimo/callback?state=' + started.state;
            assert.deepEqual(callback(path + '&state=' + started.state), { status: 400, body: copy.stateMismatch });
            assert.deepEqual(callback(path + '&code=a&code=b'), { status: 400, body: copy.stateMismatch });
            assert.deepEqual(callback(path + (outcome === 'cancelled' ? '&error=denied' : '&code=' + (outcome === 'success' ? 'c'.repeat(43) : 'short'))),
              { status: outcome === 'invalidResponse' ? 400 : 200, body: copy[outcome] });
            assert.deepEqual(callback(path), { status: 409, body: copy.alreadyReceived });
          } });
        if (outcome === 'success') await operation;
        else await assert.rejects(operation, error => error instanceof ConnectorFailure && error.code === (outcome === 'cancelled' ? 'login_denied' : 'login_response_invalid'));
      }
    } finally { context.mock.restoreAll(); syncBuiltinESMExports(); }
  });
}

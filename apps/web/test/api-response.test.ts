// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiClient, ApiFailure } from '../src/api.js';

const file = new File(['reference bytes'], 'reference.jpg', { type: 'image/jpeg' });
const ticketUrl = '/api/v1/uploads/upload.test/content';
Object.defineProperty(globalThis, 'location', { value: { origin: 'https://example.test' }, configurable: true, writable: true });
test.after(() => { Reflect.deleteProperty(globalThis, 'location'); });

test('HTML upload denial exposes HTTP 403 without parsing or displaying the gateway page', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('<html><title>blocked</title>private gateway detail</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }));
  t.mock.property(globalThis, 'location', { origin: 'https://example.test' });
  await assert.rejects(new ApiClient().uploadContent(ticketUrl, 'private-ticket', file), error => {
    assert.ok(error instanceof ApiFailure); assert.equal(error.status, 403);
    assert.match(error.message, /上传.*403/); assert.doesNotMatch(error.message, /JSON offset|private|<html>/); return true;
  });
});

test('empty proxy size rejection retains status and explains the upload limit', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 413 }));
  t.mock.property(globalThis, 'location', { origin: 'https://example.test' });
  await assert.rejects(new ApiClient().uploadContent(ticketUrl, 'ticket', file), error => {
    assert.ok(error instanceof ApiFailure); assert.equal(error.status, 413); assert.match(error.message, /大小.*413/); return true;
  });
});

test('wrapped and direct Cloud upload errors retain their authoritative error fields', async t => {
  const detail = { code: 'upload_ticket_expired', category: 'auth', message: 'Upload ticket is invalid or expired.', retryPolicy: 'never', traceId: 'cloud.test' };
  t.mock.property(globalThis, 'location', { origin: 'https://example.test' });
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const body of [{ error: detail }, detail]) {
    fetch.mock.mockImplementation(async () => Response.json(body, { status: 401 }));
    await assert.rejects(new ApiClient().uploadContent(ticketUrl, 'ticket', file), error => {
      assert.ok(error instanceof ApiFailure); assert.equal(error.status, 401); assert.deepEqual(error.detail, detail); return true;
    });
  }
});

test('a malformed successful upload response never becomes successful completion', async t => {
  t.mock.property(globalThis, 'location', { origin: 'https://example.test' });
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>login</html>', { status: 200 }));
  await assert.rejects(new ApiClient().uploadContent(ticketUrl, 'ticket', file), error => {
    assert.ok(error instanceof ApiFailure); assert.equal(error.status, 200); assert.equal(error.detail.code, 'invalid_response'); return true;
  });
});

test('valid upload receipts still pass strict response validation', async t => {
  t.mock.property(globalThis, 'location', { origin: 'https://example.test' });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ uploadId: 'upload.test', receivedBytes: file.size }));
  await new ApiClient().uploadContent(ticketUrl, 'ticket', file);
  fetch.mock.mockImplementation(async () => Response.json({ receivedBytes: file.size }));
  await assert.rejects(new ApiClient().uploadContent(ticketUrl, 'ticket', file));
});

test('gateway failure during a regular API request keeps the HTTP status for retry handling', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Bad Gateway', { status: 502 }));
  await assert.rejects(new ApiClient().request('authProviders'), error => {
    assert.ok(error instanceof ApiFailure); assert.equal(error.status, 502); assert.equal(error.detail.retryPolicy, 'reconcile_first'); assert.match(error.message, /502/); return true;
  });
});

test('JSON with an invalid error shape uses an HTTP error without leaking its body', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'upstream private details' }, { status: 503 }));
  await assert.rejects(new ApiClient().request('authProviders'), error => {
    assert.ok(error instanceof ApiFailure); assert.equal(error.status, 503); assert.doesNotMatch(error.message, /private/); return true;
  });
});

test('regular API success, structured errors and no-content responses retain existing behavior', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ google: true, password: true }));
  assert.deepEqual(await new ApiClient().request('authProviders'), { google: true, password: true });
  const detail = { code: 'forbidden', category: 'auth', message: 'Not authorized.', retryPolicy: 'never', traceId: 'test.auth' };
  fetch.mock.mockImplementation(async () => Response.json({ error: detail }, { status: 403 }));
  await assert.rejects(new ApiClient().request('authProviders'), error => { assert.ok(error instanceof ApiFailure); assert.deepEqual(error.detail, detail); return true; });
  fetch.mock.mockImplementation(async () => new Response(null, { status: 204 }));
  assert.equal(await new ApiClient().request('logout'), undefined);
});

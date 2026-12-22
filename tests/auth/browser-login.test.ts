// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer, request as httpsRequest } from 'node:https';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { credentialHash } from '../../apps/cloud/src/auth.js';
import { sha256, type GoogleProvider } from '../../apps/cloud/src/google-login.js';
import { browserLogin } from '../../apps/connector/src/login.js';

// Real Cloud, TLS, browser, cookies, callback listener, PKCE and device issuer.
// Only Google is a deliberate fixture. No Google account or Windows host is used.
test('browser Google login returns to the initiating Connector, approves the project, and keeps device credentials out of the Web', { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-browser-login-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem')], { stdio: 'ignore' });
  const cert = readFileSync(join(root, 'cert.pem')); const pin = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  let http: CloudHttp | undefined;
  const tls = createServer({ cert, key: readFileSync(join(root, 'key.pem')) }, (request, response) => { http!.server.emit('request', request, response); });
  tls.on('upgrade', (request, socket, head) => { http!.server.emit('upgrade', request, socket, head); });
  await new Promise<void>(resolve => tls.listen(0, '127.0.0.1', resolve));
  const address = tls.address(); assert.ok(address && typeof address !== 'string'); const origin = 'https://127.0.0.1:' + address.port;
  const transport: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const send = () => new Promise<Response>((resolve, reject) => {
      const request = httpsRequest(url, { ca: cert, method: init.method, headers: Object.fromEntries(new Headers(init.headers).entries()), signal: init.signal ?? undefined }, response => {
        const parts: Buffer[] = []; response.on('data', data => parts.push(data)); response.on('error', reject);
        response.on('end', () => resolve(new Response(Buffer.concat(parts), { status: response.statusCode, headers: response.headers as Record<string, string> })));
      });
      request.on('error', reject); request.end(init.body as string | undefined);
    });
    if (url.pathname === '/connector/v1/login/token') {
      const replies = await Promise.all([send(), send()]);
      assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 401]);
      return replies.find(reply => reply.ok)!;
    }
    return send();
  };
  const googleRequests = new Map<string, string>();
  const google: GoogleProvider = {
    authorizationUrl(state, nonce, challenge) { googleRequests.set(nonce, challenge); return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ state, nonce }); },
    async exchange(code, verifier, nonce) { assert.equal(code, 'fixture-' + nonce); assert.equal(sha256(verifier), googleRequests.get(nonce)); return { subject: 'fixture-google-owner', email: 'owner@gmail.com', emailVerified: true }; },
  };
  const service = new AiMoSessionService({ dataDirectory: join(root, 'cloud'), initialize: true, publicUrl: origin, accounts: [{ principalId: 'owner', accountName: 'owner', displayName: '设计师', credentialHash: credentialHash('fixture-only'), google: { subject: 'fixture-google-owner' } }] });
  http = new CloudHttp(service, { publicUrl: origin, webRoot: resolve('apps/web/dist'), googleProvider: google });
  const owner = service.auth.authenticate('aimo_session=' + service.auth.login('owner', 'fixture-only').sessionId, undefined);
  const project = service.createProject(owner, '设备授权测试项目');
  const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--ignore-certificate-errors-spki-list=' + pin] });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage(); page.setDefaultTimeout(15_000);
  await page.route('https://accounts.google.com/**', async route => {
    const url = new URL(route.request().url());
    await route.fulfill({ status: 302, headers: { location: origin + '/api/v1/auth/google/callback?' + new URLSearchParams({ state: url.searchParams.get('state')!, code: 'fixture-' + url.searchParams.get('nonce')! }) } });
  });
  const browserUrls: string[] = [];
  page.on('request', request => { browserUrls.push(request.url()); });
  const controller = new AbortController();
  try {
    let callbackPort = 0;
    const login = browserLogin({ cloudUrl: origin, displayName: '测试执行设备', signal: controller.signal, timeoutMs: 45_000, request: transport, openBrowser: async url => { await page.goto(url); } });
    void login.catch(() => {});
    await expect(page.getByRole('button', { name: '使用 Google 账号登录' })).toBeVisible();
    await page.getByRole('button', { name: '使用 Google 账号登录' }).click();
    await expect(page.getByRole('heading', { name: '连接 AiMo 执行端' })).toBeVisible();
    await expect(page.locator('.authorization-device')).toHaveText('测试执行设备');
    await expect(page.locator('.authorization-account')).toContainText('设计师（owner）');
    await page.getByRole('button', { name: '允许连接' }).click();
    await expect(page.locator('.form-error')).toHaveText('请先选择项目。');
    assert.equal(service.store.all('device').length, 0);
    await page.getByLabel('授权项目', { exact: true }).selectOption(project.projectId);
    const record = service.store.all<any>('device_login')[0]; callbackPort = Number(new URL(record.request.redirectUri).port);
    await page.getByRole('button', { name: '允许连接' }).click();
    const credentials = await login;
    assert.equal(service.auth.device(credentials.deviceCredential).projectId, project.projectId);
    assert.equal(service.store.all('device').length, 1);
    assert.equal(browserUrls.some(url => url.includes(credentials.deviceCredential) || url.includes('/connector/v1/login/token')), false);
    assert.equal(JSON.stringify(await context.cookies()).includes(credentials.deviceCredential), false);
    await assert.rejects(fetch('http://127.0.0.1:' + callbackPort + '/aimo/callback'));
    await page.goto(origin + '/');
    await expect(page.locator('.project-select')).toHaveValue(project.projectId);
    assert.equal(service.store.all('google_identity').length, 1);
    assert.equal(service.store.all('run').length, 0);
    // A second device can reuse the Google-backed browser session and be declined.
    const declined = browserLogin({ cloudUrl: origin, request: transport, displayName: '拒绝测试设备', timeoutMs: 15_000, signal: controller.signal, openBrowser: async url => { await page.goto(url); } });
    void declined.catch(() => {});
    await expect(page.locator('.authorization-device')).toHaveText('拒绝测试设备');
    const declinedNavigation = page.waitForURL(url => url.pathname === '/aimo/callback', { waitUntil: 'load' });
    await page.getByRole('button', { name: '拒绝', exact: true }).click();
    await assert.rejects(declined, /declined/); await declinedNavigation;
    await expect(page.locator('body')).toContainText('设备授权已取消'); assert.equal(service.store.all('device').length, 1);
    const expired = service.store.all<any>('device_login').at(-1); expired.expiresAt = new Date(0).toISOString(); service.store.put('device_login', expired.requestId, expired);
    await page.goto(origin + '/connect?request=' + expired.requestId);
    await expect(page.getByRole('status')).toContainText('expired');
    await context.clearCookies(); await page.goto(origin + '/?authError=google_identity_denied');
    await expect(page.getByRole('alert')).toContainText('尚未开通访问权限');
  } finally {
    controller.abort(); await browser.close(); await http.close(); tls.closeAllConnections(); await new Promise<void>(resolve => tls.close(() => resolve())); rmSync(root, { recursive: true, force: true });
  }
});

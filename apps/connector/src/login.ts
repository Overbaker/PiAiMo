// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { assertContract, assertResponse, parseJson } from '@aimo/contracts/executor';
import type { ConnectorCredentials, ConnectorLoginTicket } from '@aimo/contracts/executor';
import { secureUrl } from './security.js';
import { boundedBody } from './artifacts.js';
import { ConnectorFailure } from './errors.js';
import { callbackLanguage, loginText } from './login-text.js';

export interface BrowserLoginOptions {
  cloudUrl: string; displayName?: string; signal?: AbortSignal; timeoutMs?: number;
  openBrowser?: (url: string) => Promise<void>; request?: typeof fetch;
  onWaiting?: () => void;
}
export async function openSystemBrowser(url: string): Promise<void> {
  // The application constructs a fixed HTTPS URL. No shell string or credentials are used.
  const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', () => reject(new ConnectorFailure('browser_unavailable', 'Cannot open the system browser. Check the default browser and start login again.')));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
export async function browserLogin(options: BrowserLoginOptions): Promise<ConnectorCredentials> {
  const cloud = secureUrl(options.cloudUrl).origin;
  const timeoutMs = options.timeoutMs ?? 600_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 600_000) throw new ConnectorFailure('login_timeout_invalid', 'Login deadline is invalid.');
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])]);
  const request = options.request ?? fetch;
  const verifier = randomBytes(32).toString('base64url'); const state = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let resolveCode!: (code: string) => void; let rejectCode!: (reason: Error) => void;
  const codePromise = new Promise<string>((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
  void codePromise.catch(() => {}); // Browser callbacks may settle while the start request is in flight.
  let expectedHost = ''; let received = false;
  const server = createServer((incoming, outgoing) => {
    const copy = loginText[callbackLanguage(incoming.headers['accept-language'])];
    outgoing.setHeader('Cache-Control', 'no-store'); outgoing.setHeader('Referrer-Policy', 'no-referrer');
    outgoing.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    outgoing.setHeader('Content-Type', 'text/plain; charset=utf-8');
    let url: URL;
    try { url = new URL(incoming.url ?? '/', 'http://127.0.0.1'); }
    catch { outgoing.writeHead(400); outgoing.end(copy.invalidUrl); return; }
    if (incoming.method !== 'GET' || incoming.headers.host !== expectedHost || url.pathname !== '/aimo/callback') { outgoing.writeHead(404); outgoing.end(copy.notFound); return; }
    if (url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state || url.searchParams.getAll('code').length > 1 || url.searchParams.getAll('error').length > 1) { outgoing.writeHead(400); outgoing.end(copy.stateMismatch); return; }
    if (received) { outgoing.writeHead(409); outgoing.end(copy.alreadyReceived); return; }
    received = true;
    if (url.searchParams.has('error')) {
      outgoing.end(copy.cancelled); rejectCode(new ConnectorFailure('login_denied', 'Device authorization was declined.')); return;
    }
    const code = url.searchParams.get('code') ?? '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) { outgoing.writeHead(400); outgoing.end(copy.invalidResponse); rejectCode(new ConnectorFailure('login_response_invalid', 'The browser returned an invalid authorization response.')); return; }
    outgoing.end(copy.success); resolveCode(code);
  });
  server.headersTimeout = 5000; server.requestTimeout = 5000; server.keepAliveTimeout = 1000; server.maxHeadersCount = 32;
  const abort = () => rejectCode(new ConnectorFailure(options.signal?.aborted ? 'login_cancelled' : 'login_expired', 'Device login was cancelled or expired. Start login again.'));
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); if (!address || typeof address === 'string') throw new ConnectorFailure('login_listener_unavailable', 'Cannot receive the browser authorization result.');
    expectedHost = '127.0.0.1:' + address.port;
    const payload = assertContract('ConnectorLoginStart', { deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', displayName: options.displayName ?? hostname(), redirectUri: 'http://' + expectedHost + '/aimo/callback', state, codeChallenge: challenge, codeChallengeMethod: 'S256' });
    const started = await request(cloud + '/connector/v1/login', { method: 'POST', redirect: 'error', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!started.ok) throw new ConnectorFailure('login_start_rejected', 'Cloud could not start device login. Try again later.', 'auth');
    const ticket = assertResponse<ConnectorLoginTicket>('ConnectorLoginTicket', parseJson((await boundedBody(started, 32768)).toString('utf8')));
    const authorize = secureUrl(ticket.authorizationUrl, cloud);
    if (authorize.pathname !== '/connect' || authorize.searchParams.size !== 1 || authorize.searchParams.get('request') !== ticket.requestId || Date.parse(ticket.expiresAt) <= Date.now()) throw new ConnectorFailure('login_url_invalid', 'Cloud returned an invalid device login URL.', 'auth');
    await (options.openBrowser ?? openSystemBrowser)(authorize.href); options.onWaiting?.();
    const code = await codePromise;
    const response = await request(cloud + '/connector/v1/login/token', { method: 'POST', redirect: 'error', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(assertContract('ConnectorLoginExchange', { requestId: ticket.requestId, code, codeVerifier: verifier })) });
    if (!response.ok) throw new ConnectorFailure('login_exchange_rejected', 'Device authorization expired, was already used, or lost account authorization. Start login again.', 'auth');
    const credentials = assertResponse<ConnectorCredentials>('ConnectorCredentials', parseJson((await boundedBody(response, 32768)).toString('utf8')));
    const channel = new URL(credentials.channelUrl);
    if (channel.href !== cloud.replace(/^https:/, 'wss:') + '/connector/v1/channel') throw new ConnectorFailure('login_channel_invalid', 'Cloud returned a channel outside the authorized service.', 'auth');
    return credentials;
  } catch (error) {
    if (error instanceof ConnectorFailure) throw error;
    if (signal.aborted) throw new ConnectorFailure(options.signal?.aborted ? 'login_cancelled' : 'login_expired', 'Device login was cancelled or expired. Start login again.');
    throw new ConnectorFailure('login_failed', 'Device login could not complete. Check the cloud connection and try again.');
  } finally {
    signal.removeEventListener('abort', abort); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

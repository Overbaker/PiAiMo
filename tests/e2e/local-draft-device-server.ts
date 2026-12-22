// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer as createHttpsServer } from 'node:https';
import { request as proxyRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { credentialHash } from '../../apps/cloud/src/auth.js';
import { LocalFileTransferService } from '../../apps/connector/src/local-files.js';
import { startBrowserDurable } from './durable-harness.js';

const directory = mkdtempSync(join(tmpdir(), 'aimo-local-device-browser-'));
const port = Number(process.env.AIMO_E2E_PORT ?? 38175), publicUrl = `https://127.0.0.1:${port}`, innerUrl = `http://127.0.0.1:${port + 1}`;
const service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl, taskProgress: true,
  piFactory: { history: () => [], async open() { throw new Error('Legacy browser execution is forbidden.'); } }, accounts: [{ principalId: 'browser-test-designer', accountName: 'designer', displayName: '本机浏览器验收', credentialHash: credentialHash('test-only-browser-credential') }, { principalId: 'other-browser-designer', accountName: 'other', displayName: '其他账号验收', credentialHash: credentialHash('test-only-other-credential') }] });
const harness = await startBrowserDurable(service, join(directory, 'cloud'), innerUrl, true);
const server = new CloudHttp(service, { durable: harness.durable, publicUrl, webRoot: resolve('apps/web/dist'), designWorkflows: true, localFileTransfer: true });
await server.listen(port + 1);
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'fixture.key'), '-out', join(directory, 'fixture.crt'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
const proxy = createHttpsServer({ key: readFileSync(join(directory, 'fixture.key')), cert: readFileSync(join(directory, 'fixture.crt')) }, (request, response) => {
  const upstream = proxyRequest(new URL(request.url ?? '/', innerUrl), { method: request.method, headers: request.headers }, result => { response.writeHead(result.statusCode ?? 502, result.headers); result.pipe(response); });
  upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); }); request.pipe(upstream);
});
await new Promise<void>(resolveListen => proxy.listen(port, '127.0.0.1', resolveListen));

const login = await fetch(innerUrl + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountName: 'designer', credential: 'test-only-browser-credential' }) });
if (!login.ok) throw new Error('Device UI fixture login failed.');
const session = await login.json() as { csrfToken: string }, cookie = login.headers.get('set-cookie')!.split(';')[0]!;
const pairing = await (await fetch(innerUrl + '/api/v1/device-pairings', { method: 'POST', headers: { Cookie: cookie, 'X-CSRF-Token': session.csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: '本机文件验收电脑' }) })).json() as { pairingId: string; pairingCode: string };
const paired = await fetch(innerUrl + '/connector/v1/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' }) });
if (!paired.ok) throw new Error('Device UI fixture pairing failed.');
const credentials = await paired.json() as { deviceId: string; deviceCredential: string }, connectorInstanceId = randomUUID();
const localFiles = new LocalFileTransferService({ directory: join(directory, 'device-inputs'), enabled: true, deviceId: credentials.deviceId, connectorInstanceId, origin: publicUrl,
  register: async (transferId, fileRef) => { const response = await fetch(innerUrl + `/connector/v1/local-transfers/${transferId}/register`, { method: 'POST', headers: { Authorization: 'Bearer ' + credentials.deviceCredential, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileRef }) }); if (!response.ok) throw new Error('Device registration rejected: ' + response.status); const value = await response.json() as { fileRef: typeof fileRef }; return value.fileRef; } });
const descriptor = await localFiles.start();
const target = { kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId: randomUUID(), targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: randomUUID(), targetGeneration: 1 };
const socket = new WebSocket(innerUrl.replace(/^http/, 'ws') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
let epoch = '';
const send = (kind: string, payload: unknown, commandId = randomUUID()) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, payload, commandId, sentAt: new Date().toISOString() })));
const ready = new Promise<void>((resolveReady, reject) => {
  socket.once('error', reject);
  socket.on('message', bytes => { void (async () => {
    const message = JSON.parse(bytes.toString());
    if (message.kind === 'welcome') { epoch = message.connectionEpoch; localFiles.setConnected(true); resolveReady(); return; }
    if (message.kind === 'discovery.request') { send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target, observation: { state: 'available', observedAt: new Date().toISOString() }, availability: 'Ready', displayName: '本机模型文档' }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false } }, message.commandId); }
    else if (message.kind === 'local.transfer.install') { localFiles.installGrant(message.payload); send('local.transfer.ready', { transferId: message.payload.transferId }, message.commandId); }
    else if (message.kind === 'local.transfer.authorize') { localFiles.authorize(message.payload.transferId); send('local.transfer.ready', { transferId: message.payload.transferId }, message.commandId); }
    else if (message.kind === 'local.transfer.revoke') { localFiles.revoke(message.payload.transferId); send('local.transfer.ready', { transferId: message.payload.transferId }, message.commandId); }
    else if (message.kind === 'local.files.pin') { await localFiles.pinFiles(message.payload); send('local.files.pinned', { leaseId: message.payload.leaseId }, message.commandId); }
    else if (message.kind === 'local.files.release') { localFiles.releaseFiles(message.payload.leaseId); send('local.files.pinned', { leaseId: message.payload.leaseId }, message.commandId); }
  })().catch(error => { if (epoch) send('error', { error: { code: 'fixture_local_file_error', category: 'storage', message: error instanceof Error ? error.message : 'Fixture failed', retryPolicy: 'never', traceId: 'browser.local-device.fixture' } }); }); });
});
socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId, connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, supportsLocalFileTransfer: true, supportsDeviceFileInput: true }, localTransfer: descriptor, unsettledExecutions: [] })));
await ready;
const heartbeat = setInterval(() => { if (socket.readyState === WebSocket.OPEN) send('heartbeat', { observedAt: new Date().toISOString(), unsettledExecutions: 0 }); }, 10_000);
mkdirSync(resolve('.aimo-build'), { recursive: true });
writeFileSync(resolve('.aimo-build/local-draft-device-runtime.json'), JSON.stringify({ directory: localFiles.directory, descriptor, target }), { mode: 0o600 });
console.log('AiMo isolated local-device browser fixture ready.');
let closing = false;
async function stop(): Promise<void> { if (closing) return; closing = true; clearInterval(heartbeat); socket.terminate(); localFiles.setConnected(false); await localFiles.close(); proxy.closeAllConnections(); await new Promise<void>(resolveClose => proxy.close(() => resolveClose())); await harness.close(); await server.close(); rmSync(directory, { recursive: true, force: true }); }
process.on('SIGTERM', () => { void stop(); }); process.on('SIGINT', () => { void stop(); });

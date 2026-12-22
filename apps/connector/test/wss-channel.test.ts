// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request as httpsRequest } from 'node:https';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExecutionResult, ExecutionSnapshot } from '@aimo/contracts/executor';
import { assertContract } from '@aimo/contracts/executor';
import { Auth, credentialHash } from '../../cloud/src/auth.js';
import { DeviceGateway } from '../../cloud/src/gateway.js';
import { Store, digest } from '../../cloud/src/store.js';
import type { ExecutionRecord } from '../../cloud/src/records.js';
import { Journal } from '../src/journal.js';
import { submit } from './helpers.js';
import { within } from './round2-support.js';

interface WorkerResult {
  failureCode?: string;
  tlsAuthorized: boolean;
  listenCalls: number;
  dispatches: number;
  queried: number;
  diagnostics: string[];
  unsettled: number;
  acknowledgedRevision: number;
  snapshot: ExecutionSnapshot;
  result: ExecutionResult;
}

function createTestCertificates(directory: string): { ca: string; key: string; cert: string } {
  const ca = join(directory, 'ca.pem'); const key = join(directory, 'server.key'); const cert = join(directory, 'server.pem');
  const caKey = join(directory, 'ca.key'); const csr = join(directory, 'server.csr'); const extensions = join(directory, 'server.ext');
  const run = (args: string[]) => execFileSync('openssl', args, { stdio: 'pipe', timeout: 5000 });
  run(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', caKey, '-out', ca, '-days', '1', '-subj', '/CN=AiMo-WSS-Test-CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
  run(['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', csr, '-subj', '/CN=127.0.0.1']);
  writeFileSync(extensions, 'subjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n', { mode: 0o600 });
  run(['x509', '-req', '-in', csr, '-CA', ca, '-CAkey', caKey, '-CAcreateserial', '-out', cert, '-days', '1', '-extfile', extensions]);
  return { ca, key, cert };
}

test('production ConnectorChannel uses trusted outbound WSS, rejects unauthorized upgrade and retains one acknowledged execution', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-wss-channel-'));
  let store: Store | undefined; let gateway: DeviceGateway | undefined;
  let server: ReturnType<typeof createServer> | undefined; let worker: ReturnType<typeof fork> | undefined;
  try {
    const certificates = createTestCertificates(directory);
    server = createServer({ key: readFileSync(certificates.key), cert: readFileSync(certificates.cert), minVersion: 'TLSv1.2' }, (_request, response) => { response.writeHead(404); response.end(); });
    await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const origin = 'https://127.0.0.1:' + address.port;
    const cloudDirectory = join(directory, 'cloud');
    store = new Store(cloudDirectory, true);
    const auth = new Auth(store, [{ principalId: 'wss-test-user', accountName: 'wss-test', displayName: 'WSS fixture', credentialHash: credentialHash('fixture-only-account-credential') }]);
    gateway = new DeviceGateway(store, auth, origin, record => {
      store!.append(record.submit.conversationId, 'execution.updated', record.snapshot, record.submit.runId, record.submit.executionId);
    }, (record, result) => {
      assertContract('ExecutionResult', result);
      assert.equal(result.snapshot.executionId, record.submit.executionId);
    });
    gateway.attach(server);
    const projectId = 'wss-test-project'; auth.grant('wss-test-user', projectId);
    const pairing = gateway.pairing('wss-test-user', 'WSS fixture Connector');
    const connectorInstanceId = randomUUID();
    const credentials = gateway.pair(assertContract('ConnectorPairRequest', { pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: 'fixture-device-identity', connectorInstanceId, connectorVersion: '0.1.0' }));
    assert.equal(credentials.channelUrl, origin.replace('https:', 'wss:') + '/connector/v1/channel');

    // An explicitly trusted local CA still requires valid device authorization at upgrade.
    const unauthorizedStatus = await within(new Promise<number>((resolve, reject) => {
      const request = httpsRequest(new URL('/connector/v1/channel', origin), { ca: readFileSync(certificates.ca), headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), Authorization: 'Bearer fixture-invalid-credential',
      } }, response => { const status = response.statusCode!; response.resume(); resolve(status); });
      request.once('error', reject); request.setTimeout(2500, () => request.destroy(new Error('Unauthorized upgrade probe timed out'))); request.end();
    }));
    assert.equal(unauthorizedStatus, 401); assert.equal(gateway.list('wss-test-user')[0]!.connectionState, 'offline');

    const input = await submit({ projectId, target: { kind: 'router_local', deviceId: credentials.deviceId } });
    const configPath = join(directory, 'worker.json');
    writeFileSync(configPath, JSON.stringify({ directory, origin, credentials, connectorInstanceId, executionId: input.executionId }), { mode: 0o600 });
    const tlsMessages: Array<{ authorized: boolean; protocol: string }> = [];
    worker = fork(fileURLToPath(new URL('./fixtures/wss-channel-worker.ts', import.meta.url)), [configPath], {
      execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      // The temporary CA is read at process startup. Certificate verification remains enabled.
      env: { PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '', NODE_EXTRA_CA_CERTS: certificates.ca, NODE_TLS_REJECT_UNAUTHORIZED: '1' },
    });
    let stderr = ''; worker.stderr?.on('data', bytes => { stderr += String(bytes); });
    const exit = once(worker, 'exit');
    worker.on('message', message => { if (message && typeof message === 'object' && 'kind' in message && message.kind === 'tls-open') tlsMessages.push(message as { authorized: boolean; protocol: string }); });
    await within((async () => {
      while (gateway!.list('wss-test-user')[0]!.connectionState !== 'online' || tlsMessages.length === 0) {
        if (worker!.exitCode !== null || worker!.signalCode !== null) throw new Error('WSS worker exited before handshake: ' + stderr);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    })(), 8000);
    const discovered = await within(gateway.discover(credentials.deviceId));
    assert.equal(discovered.targets.deviceId, credentials.deviceId); assert.equal(discovered.capabilities.deviceId, credentials.deviceId);
    assert.equal(tlsMessages.length, 1); assert.equal(tlsMessages[0]!.authorized, true); assert.match(tlsMessages[0]!.protocol, /^TLSv1\.[23]$/);
    const record: ExecutionRecord = {
      submit: input, snapshot: { executionId: input.executionId, revision: 0, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] },
      toolCallId: 'wss-fixture-call', toolDigest: digest({ fixture: 'wss' }), sent: false, cancelRequested: false,
    };
    store.put('run', input.runId, { principalId: 'wss-test-user', projectId, run: { conversationId: input.conversationId } });
    store.put('execution', input.executionId, record);
    gateway.submit(record);
    const result = await within(gateway.wait(input.executionId), 4000);
    assert.equal(result.snapshot.outcome, 'succeeded'); assert.equal(result.snapshot.resultCompleteness, 'complete');
    assert.equal(result.sourceEvidence, 'router_response');
    worker.send({ kind: 'stop' });
    const [exitCode, signal] = await within(exit, 5000);
    assert.equal(signal, null); assert.equal(exitCode, 0, stderr);
    const report = JSON.parse(readFileSync(join(directory, 'worker-result.json'), 'utf8')) as WorkerResult;
    assert.equal(report.failureCode, undefined); assert.equal(report.tlsAuthorized, true); assert.equal(report.listenCalls, 0);
    assert.equal(report.dispatches, 1); assert.equal(report.queried, 0); assert.deepEqual(report.diagnostics, []);
    assert.equal(report.unsettled, 0); assert.equal(report.acknowledgedRevision, report.snapshot.revision);
    assert.deepEqual(report.result, result); assert.deepEqual(store.require<ExecutionRecord>('execution', input.executionId).result, result);
    assert.ok(store.replay(input.conversationId, 0).some(event => event.type === 'execution.updated' && event.executionId === input.executionId));
    const restoredConnector = new Journal(join(directory, 'connector.sqlite'), credentials.deviceId);
    try { assert.equal(restoredConnector.unsettled().length, 0); assert.deepEqual(restoredConnector.get(input.executionId)!.result, result); }
    finally { restoredConnector.close(); }
    gateway.close(); gateway = undefined; store.close(); store = new Store(cloudDirectory);
    assert.deepEqual(store.require<ExecutionRecord>('execution', input.executionId).result, result);
  } finally {
    if (worker && worker.exitCode === null && worker.signalCode === null) { const exited = once(worker, 'exit'); worker.kill('SIGKILL'); await within(exited, 3000); }
    gateway?.close();
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    store?.close(); rmSync(directory, { recursive: true, force: true });
  }
});

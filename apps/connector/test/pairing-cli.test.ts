// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { assertContract, assertResponse, parseJson } from '@aimo/contracts/executor';
import type { ConnectorCredentials, ConnectorPairRequest } from '@aimo/contracts/executor';
import { main } from '../src/main.js';
import { Journal } from '../src/journal.js';

test('real pair CLI submits a contract-valid instance identity and safely persists one pairing', { skip: process.platform !== 'linux', timeout: 15_000 }, async context => {
  const directory = mkdtempSync(join(os.tmpdir(), 'aimo-pairing-cli-'));
  const dataDirectory = join(directory, 'connector');
  const fixtureHome = join(directory, 'home');
  const ownerLock = join(fixtureHome, '.aimo', 'connector.lock');
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const nativeFetch = globalThis.fetch;
  const origin = 'https://pairing.fixture';
  const pairingId = randomUUID();
  const pairingCode = 'one-time-fixture-code';
  const ownerSid = 'S-1-5-21-111111111-222222222-333333333-1001';
  const credentials = assertResponse<ConnectorCredentials>('ConnectorCredentials', {
    deviceId: randomUUID(), deviceCredential: 'fixture-only-device-credential',
    channelUrl: origin.replace('https:', 'wss:') + '/connector/v1/channel', protocolVersion: 'aimo/v1',
  });
  const received: ConnectorPairRequest[] = [];
  const serverErrors: unknown[] = [];
  const aclTargets: string[] = [];
  let mappedRequests = 0;
  const server = createServer((request, response) => {
    void (async () => {
      assert.equal(request.method, 'POST'); assert.equal(request.url, '/connector/v1/pair');
      assert.equal(request.headers['content-type'], 'application/json');
      assert.equal(request.headers.authorization, undefined);
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of request) {
        size += chunk.length; assert.ok(size <= 32_768, 'Pairing request must remain bounded');
        chunks.push(Buffer.from(chunk));
      }
      received.push(assertContract<ConnectorPairRequest>('ConnectorPairRequest', parseJson(Buffer.concat(chunks).toString('utf8'))));
      response.writeHead(201, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(credentials));
    })().catch(error => {
      serverErrors.push(error);
      if (response.headersSent) response.destroy();
      else { response.writeHead(400); response.end('Invalid fixture pairing request'); }
    });
  });
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const loopbackOrigin = 'http://127.0.0.1:' + address.port;
    // Initialize Node's HTTP body support before the explicitly simulated platform branch.
    await new Response('fixture').text();
    context.mock.method(os, 'homedir', () => fixtureHome);
    context.mock.method(childProcess, 'execFileSync', ((executable: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      if (executable.endsWith('\\System32\\whoami.exe')) return '"fixture-user","' + ownerSid + '"\r\n';
      assert.ok(executable.endsWith('\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), 'No other child process may run in this fixture');
      assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
      const target = options.env?.AIMO_ACL_TARGET;
      assert.equal(typeof target, 'string');
      const pathFromRoot = relative(directory, target!);
      assert.ok(pathFromRoot && !pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot), 'ACL operations must stay inside the temporary fixture');
      assert.equal(options.env?.AIMO_ACL_OWNER, ownerSid);
      aclTargets.push(target!);
      return Buffer.alloc(0);
    }) as typeof childProcess.execFileSync);
    syncBuiltinESMExports();
    context.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      assert.equal(url.origin, origin); assert.equal(url.pathname, '/connector/v1/pair');
      assert.equal(url.search, ''); assert.equal(init?.method, 'POST'); assert.equal(init?.redirect, 'error');
      mappedRequests++;
      // Real bytes cross only this test-owned listener; no external endpoint is contacted.
      return nativeFetch(loopbackOrigin + url.pathname, init);
    });
    // Windows identity/DACL primitives are simulated; JSON contracts, CLI, HTTP and SQLite are real.
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const argv = ['pair', '--cloud-url', origin, '--pairing-id', pairingId, '--pairing-code', pairingCode, '--data-dir', dataDirectory];
    await main(argv);
    assert.deepEqual(serverErrors, []); assert.equal(mappedRequests, 1); assert.equal(received.length, 1);
    const request = received[0]!;
    assert.equal(request.pairingId, pairingId); assert.equal(request.pairingCode, pairingCode); assert.equal(request.connectorVersion, '0.1.0');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    assert.match(request.connectorInstanceId, uuid); assert.match(request.deviceIdentity, uuid);
    assert.notEqual(request.connectorInstanceId, request.deviceIdentity);
    const { connectorInstanceId: _instanceId, ...missingInstance } = request;
    assert.throws(() => assertContract('ConnectorPairRequest', missingInstance), (error: unknown) => error instanceof Error && error.name === 'ContractValidationError' && 'issues' in error && Array.isArray(error.issues) && error.issues.some(issue => String(issue).includes('connectorInstanceId')));
    const pairingPath = join(dataDirectory, 'pairing.json');
    const saved = parseJson<{ cloudUrl: string; journalIdentity: string; owner: string; credentials: ConnectorCredentials }>(readFileSync(pairingPath, 'utf8'));
    assert.equal(saved.cloudUrl, origin); assert.equal(saved.owner, ownerSid);
    assert.deepEqual(assertResponse('ConnectorCredentials', saved.credentials), credentials);
    assert.ok(saved.journalIdentity.startsWith(credentials.deviceId + ':'));
    assert.equal(statSync(dataDirectory).mode & 0o777, 0o700); assert.equal(statSync(pairingPath).mode & 0o777, 0o600);
    const restored = new Journal(join(dataDirectory, 'journal.sqlite'), saved.journalIdentity);
    try { assert.deepEqual(restored.all(), []); } finally { restored.close(); }
    assert.ok(aclTargets.includes(pairingPath)); assert.ok(aclTargets.includes(ownerLock)); assert.equal(existsSync(ownerLock), false);
    const persisted = readFileSync(pairingPath);
    await assert.rejects(main(argv), { code: 'already_initialized' });
    assert.equal(mappedRequests, 1); assert.equal(received.length, 1); assert.equal(existsSync(ownerLock), false);
    assert.deepEqual(readFileSync(pairingPath), persisted);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    context.mock.restoreAll(); syncBuiltinESMExports();
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});

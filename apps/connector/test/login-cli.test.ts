// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { main } from '../src/main.js';
import { Journal } from '../src/journal.js';

for (const outcome of ['approve', 'deny'] as const) test(`production login CLI ${outcome}: owner lock, journal and credential boundary`, { skip: process.platform !== 'linux', timeout: 10_000 }, async t => {
  const root = mkdtempSync(join(os.tmpdir(), 'aimo-login-cli-')); const directory = join(root, 'data');
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!; const nativeFetch = globalThis.fetch;
  const sid = 'S-1-5-21-111111111-222222222-333333333-1001'; const origin = 'https://login.fixture';
  const requestId = randomUUID(); let start: any; let exchanges = 0; const callbacks: Promise<void>[] = [];
  const credential = { deviceId: randomUUID(), deviceCredential: 'test-only-private-credential', channelUrl: 'wss://login.fixture/connector/v1/channel', protocolVersion: 'aimo/v1' };
  try {
    await new Response('fixture').text();
    t.mock.method(os, 'homedir', () => join(root, 'home'));
    t.mock.method(childProcess, 'execFileSync', ((command: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      if (command.endsWith('\\System32\\whoami.exe')) return '"fixture-user","' + sid + '"\r\n';
      assert.ok(command.endsWith('\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')); const target = options.env?.AIMO_ACL_TARGET!;
      const rel = relative(root, target); assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel)); assert.equal(options.env?.AIMO_ACL_OWNER, sid); return Buffer.alloc(0);
    }) as typeof childProcess.execFileSync);
    t.mock.method(childProcess, 'spawn', ((command: string, args: string[]) => {
      assert.equal(command, 'rundll32.exe'); assert.equal(args[0], 'url.dll,FileProtocolHandler');
      assert.equal(args[1], origin + '/connect?request=' + requestId);
      const child = Object.assign(new EventEmitter(), { unref() {} });
      setImmediate(() => {
        child.emit('spawn');
        callbacks.push((async () => {
          const reply = await nativeFetch(start.redirectUri + '?' + new URLSearchParams({ state: start.state, ...(outcome === 'approve' ? { code: 'c'.repeat(43) } : { error: 'access_denied' }) }));
          assert.equal(reply.status, 200); await reply.text();
        })());
      });
      return child;
    }) as typeof childProcess.spawn);
    syncBuiltinESMExports();
    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input)); assert.equal(url.origin, origin); assert.equal(init?.redirect, 'error');
      if (url.pathname === '/connector/v1/login') {
        start = JSON.parse(String(init?.body)); return Response.json({ requestId, authorizationUrl: origin + '/connect?request=' + requestId, expiresAt: new Date(Date.now() + 60_000).toISOString() }, { status: 201 });
      }
      assert.equal(url.pathname, '/connector/v1/login/token'); exchanges++; const body = JSON.parse(String(init?.body));
      assert.equal(body.code, 'c'.repeat(43)); assert.equal(createHash('sha256').update(body.codeVerifier).digest('base64url'), start.codeChallenge);
      return Response.json(credential);
    });
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const argv = ['login', '--cloud-url', origin, '--display-name', 'CLI fixture', '--data-dir', directory];
    if (outcome === 'approve') {
      await main(argv); const saved = JSON.parse(readFileSync(join(directory, 'pairing.json'), 'utf8'));
      assert.equal(saved.owner, sid); assert.equal(saved.cloudUrl, origin); assert.deepEqual(saved.credentials, credential);
      assert.equal(statSync(join(directory, 'pairing.json')).mode & 0o777, 0o600);
      const journal = new Journal(join(directory, 'journal.sqlite'), saved.journalIdentity); assert.deepEqual(journal.all(), []); journal.close();
      await assert.rejects(main(argv), { code: 'already_initialized' }); assert.equal(exchanges, 1);
    } else {
      await assert.rejects(main(argv), { code: 'login_denied' }); assert.equal(exchanges, 0);
      assert.equal(existsSync(join(directory, 'pairing.json')), false); assert.equal(existsSync(join(directory, 'journal.sqlite')), false);
    }
    assert.equal(existsSync(join(root, 'home/.aimo/connector.lock')), false); await Promise.all(callbacks);
  } finally {
    Object.defineProperty(process, 'platform', platform); t.mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true });
  }
});

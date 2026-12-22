// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CloudHttp } from '../src/http.js';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import type { PiFactory } from '../src/pi.js';

test('static PDF module/WASM assets use browser-compatible MIME with strict script CSP', { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-static-mime-'));
  const webRoot = join(directory, 'web'); mkdirSync(webRoot);
  const module = 'export const workerReady = true;\n';
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Static fixture</title>');
  writeFileSync(join(webRoot, 'worker.mjs'), module); writeFileSync(join(webRoot, 'decoder.wasm'), wasm);
  const piFactory: PiFactory = { history: () => [], open: async () => { throw new Error('Static asset requests must not start Pi'); } };
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'data'), initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'static-test', accountName: 'static-test', displayName: 'Static test', credentialHash: credentialHash('test-only') }], piFactory });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', webRoot });
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    for (const [path, expectedMime, expectedBytes] of [['/worker.mjs', 'text/javascript; charset=utf-8', Buffer.from(module)], ['/decoder.wasm', 'application/wasm', wasm]] as const) {
      const response = await fetch(base + path, { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), expectedMime); assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      const csp = response.headers.get('content-security-policy')!;
      assert.match(csp, /(?:^|;)\s*script-src 'self';/); assert.match(csp, /(?:^|;)\s*worker-src 'self' blob:;/);
      assert.doesNotMatch(csp, /'unsafe-eval'|'wasm-unsafe-eval'/);
      assert.match(csp, /(?:^|;)\s*style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com;/); assert.match(csp, /(?:^|;)\s*font-src 'self' https:\/\/fonts\.gstatic\.com;/);
      assert.match(csp, /(?:^|;)\s*connect-src 'self';/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), expectedBytes);
    }
  } finally { await http.close(); rmSync(directory, { recursive: true, force: true }); }
});

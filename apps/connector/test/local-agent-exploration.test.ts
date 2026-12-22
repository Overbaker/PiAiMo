// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { configurePiToolEnvironment, makeTools } from '../src/local-agent/tool-executor.js';
import { dockerOperations } from '../src/local-agent/sandbox.js';

test('Docker capabilities reflect only binaries present inside the image', () => {
  for (const rg of [false, true]) for (const fd of [false, true]) {
    const kinds = dockerOperations([rg ? 'rg' : '', fd ? 'fd' : ''].join('\n'));
    assert.equal(kinds.includes('grep'), rg);
    assert.equal(kinds.includes('find'), fd);
    assert.equal(kinds.includes('ls'), true);
    assert.equal(kinds.includes('powershell'), false);
  }
});
test('Pi exploration validates native arguments, lists files, and fails offline without downloads', async () => {
  const env = { PI_OFFLINE: '0', PI_CODING_AGENT_DIR: '/untrusted', PATH: 'unchanged' };
  configurePiToolEnvironment(env);
  assert.equal(env.PI_OFFLINE, '1');
  assert.equal(env.PI_CODING_AGENT_DIR, fileURLToPath(new URL('../pi-tools/', import.meta.url)));
  assert.equal(env.PATH, 'unchanged');
  const scratch = fileURLToPath(new URL('../../../.aimo-build/', import.meta.url));
  mkdirSync(scratch, { recursive: true });
  const directory = mkdtempSync(join(scratch, 'exploration-'));
  const original = { offline: process.env.PI_OFFLINE, dir: process.env.PI_CODING_AGENT_DIR, path: process.env.PATH, fetch: globalThis.fetch };
  try {
    writeFileSync(join(directory, 'hello.txt'), 'needle\n');
    const tools = await makeTools(directory);
    const ajv = new Ajv({ strict: false });
    for (const [name, args] of [['grep', { pattern: 'needle' }], ['find', { pattern: '*.txt' }], ['ls', {}]] as const) {
      assert.equal(ajv.compile(tools[name].parameters)(args), true);
    }
    assert.equal(ajv.compile(tools.grep.parameters)({}), false);
    assert.equal(ajv.compile(tools.find.parameters)({}), false);
    assert.match(JSON.stringify(await tools.ls.execute('ls', {})), /hello.txt/);
    process.env.PATH = '';
    let downloads = 0;
    globalThis.fetch = (async () => { downloads++; throw new Error('unexpected download'); }) as typeof fetch;
    await assert.rejects(() => tools.grep.execute('grep', { pattern: 'needle' }), /offline|not available|not found|not installed/i);
    await assert.rejects(() => tools.find.execute('find', { pattern: '*.txt' }), /offline|not available|not found|not installed/i);
    assert.equal(downloads, 0);
  } finally {
    for (const [key, value] of [['PI_OFFLINE', original.offline], ['PI_CODING_AGENT_DIR', original.dir], ['PATH', original.path]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
    globalThis.fetch = original.fetch;
    rmSync(directory, { recursive: true, force: true });
  }
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { fakeHost, openCore, withDirectory } from './helpers.js';
import { CODEMODE_READ_MAX_BYTES } from '../src/codemode/read.js';

const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');

test('codemode JSON.parse receives complete catalogs across both native line and byte truncation limits', { timeout: 20_000 }, () => withDirectory(async directory => {
  class ScratchEnvironment extends NodeExecutionEnv {
    private scratchPath(path: string) { return path.startsWith('/scratch/') ? join(directory, path.slice(1)) : path; }
    override async createDir(...args: Parameters<NodeExecutionEnv['createDir']>) {
      args[0] = this.scratchPath(args[0]); return super.createDir(...args);
    }
    override async writeFile(...args: Parameters<NodeExecutionEnv['writeFile']>) {
      args[0] = this.scratchPath(args[0]); return super.writeFile(...args);
    }
  }
  const host = fakeHost();
  host.environment = async () => ({ ok: true, value: new ScratchEnvironment({ cwd: directory }) });
  const runtime = await openCore(host, () => new ScratchEnvironment({ cwd: directory }));
  try {
    const catalog = { catalog: { operations: Array.from({ length: 51 }, (_, index) => ({ name: `operation-${index}`, version: '1.0.0',
      parameters: Object.fromEntries(Array.from({ length: 24 }, (_, parameter) => [`parameter-${parameter}`, { type: 'string', description: 'Parameter description' }])) })) } };
    for (const [name, content] of [['catalog.json', JSON.stringify(catalog)], ['pretty-catalog.json', JSON.stringify(catalog, null, 2)]] as const) {
      assert.ok(Buffer.byteLength(content) > 50 * 1024);
      assert.ok(Buffer.byteLength(content) < CODEMODE_READ_MAX_BYTES);
      await writeFile(join(directory, name), content);
      const result = await runtime.call('codemode', { code: `const file = await tools.read({path:${JSON.stringify(name)}}); const catalog = JSON.parse(file.text); text({count:catalog.catalog.operations.length, last:catalog.catalog.operations.at(-1).name, complete:file.details.complete});` });
      assert.equal(result.isError, false, textOf(result));
      assert.match(textOf(result), /"count":51,"last":"operation-50","complete":true/);
      const parent = await runtime.call('read', { path: name });
      assert.ok(parent.details && 'truncation' in parent.details);
    }
    await writeFile(join(directory, 'too-large.json'), JSON.stringify({ text: 'x'.repeat(CODEMODE_READ_MAX_BYTES) }));
    const refused = await runtime.call('codemode', { code: "JSON.parse((await tools.read({path:'too-large.json'})).text);" });
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), /exceeds the codemode read limit/);
    assert.doesNotMatch(textOf(refused), /Unexpected end of JSON/);
    await writeFile(join(directory, 'lines.txt'), 'one\ntwo\nthree');
    const selected = await runtime.call('codemode', { code: "text((await tools.read({path:'lines.txt',offset:2,limit:1})).text);" });
    assert.equal(selected.isError, false); assert.equal(selected.content[0]!.text, 'two');
  } finally { await runtime.close(); }
}));

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { getOrThrow } from '@earendil-works/pi-durable/env';
import { createConversationEnvironment } from '../src/environment/environment.js';
import { dockerFixture } from './durable-docker-fixture.js';
import { withDirectory } from './helpers.js';

const ctx = BACKGROUND_CONTEXT;
test('Docker file transport uses Pi readers with stable open handles, Unicode, read-only mounts and scratch cleanup', async () => withDirectory(async directory => {
  const f = await dockerFixture(directory);
  await writeFile(join(directory, 'skills/SKILL.md'), 'read-only skill');
  const env = await createConversationEnvironment({ conversationId: f.container.id, projectDirectory: join(directory, 'project'), scratchDirectory: join(directory, 'scratch'),
    skills: { directory: join(directory, 'skills'), bundleHash: 'hash' }, host: { directory: join(directory, 'host'), snapshotId: 'snapshot' },
    conversationPages: { directory: join(directory, 'pages') } }, f.runner);
  try {
    getOrThrow(await env.writeFile('/project/file.txt', '界😀\nsecond\n', ctx));
    assert.equal(getOrThrow(await env.readTextFile('/project/file.txt', ctx)), '界😀\nsecond\n');
    const reader = getOrThrow(await env.openBinaryReader('/project/file.txt', undefined, ctx));
    getOrThrow(await env.renameFile('/project/file.txt', '/project/moved.txt', ctx));
    getOrThrow(await env.writeFile('/project/file.txt', 'replacement', ctx));
    assert.equal(Buffer.from(getOrThrow(await reader.read(0, 100, ctx))).toString(), '界😀\nsecond\n');
    assert.ok(getOrThrow(await reader.scanLines({ startLine: 1, endLine: 2 }, ctx)).selectedBytes > 0);
    await reader.close(ctx);
    assert.equal((await env.writeFile('/aimo/skills/hash/SKILL.md', 'overwrite', ctx)).ok, false);
    assert.equal((await env.readTextFile('/service/credentials', ctx)).ok, false);
    const temporary = getOrThrow(await env.createTempFile(undefined, ctx));
    getOrThrow(await env.writeFile(temporary, 'scratch', ctx));
    await env.cleanup(ctx);
    assert.equal(await readFile(join(directory, 'skills/SKILL.md'), 'utf8'), 'read-only skill');
    assert.equal((await import('node:fs')).existsSync(join(directory, 'scratch', temporary.split('/').at(-1)!)), false);
  } finally { await env.cleanup(ctx); await f.runner.close(); }
}));

test('Docker shell uses isolated environment and spills complete output into scratch', async () => withDirectory(async directory => {
  const f = await dockerFixture(directory);
  const session = await f.runner.open(f.container);
  let output = '';
  try {
    const result = getOrThrow(await session.shell.exec('printf "abcdefghij"; printf "error" >&2', {
      spill: { afterBytes: 2, afterLines: 2 }, onOutput: text => { output += text; },
    }, ctx));
    assert.equal(result.exitCode, 0, output); assert.ok(result.spillPath?.startsWith('/scratch/'));
    const captured = getOrThrow(await session.files.readTextFile(result.spillPath!, ctx));
    assert.match(captured, /abcdefghij/); assert.match(captured, /error/);
    assert.match(output, /abcdefghij/);
    const invocation = f.commands.find(command => command.argv.includes('aimo-shell') || command.argv.includes('/usr/bin/env'))!;
    assert.ok(invocation.argv.includes('-i')); assert.ok(invocation.argv.includes('HOME=/scratch'));
    assert.equal((await session.shell.exec('true', { timeout: -1 }, ctx)).ok, false);
    const abort = new AbortController();
    const command = session.shell.exec('sleep 20', undefined, { ...ctx, abortSignal: abort.signal } as typeof ctx);
    setTimeout(() => abort.abort(), 30);
    const aborted = await command;
    assert.equal(aborted.ok, false); if (!aborted.ok) assert.equal(aborted.error.code, 'aborted');
  } finally { await session.cleanup(ctx); await f.runner.close(); }
}));

test('environment calls share one container file service without retaining each facade', async () => withDirectory(async directory => {
  const f = await dockerFixture(directory);
  await writeFile(join(directory, 'project/shared.txt'), 'shared');
  try {
    for (let index = 0; index < 100; index++) {
      const session = await f.runner.open(f.container);
      assert.equal(getOrThrow(await session.files.readTextFile('/project/shared.txt', ctx)), 'shared');
      await session.cleanup(ctx);
    }
    assert.equal(f.commands.length, 1);
  } finally { await f.runner.close(); }
}));

test('an idle file service retires and the same environment facade can reconnect', async t => withDirectory(async directory => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await dockerFixture(directory);
  await writeFile(join(directory, 'project/shared.txt'), 'shared');
  const session = await f.runner.open(f.container);
  try {
    assert.equal(getOrThrow(await session.files.readTextFile('/project/shared.txt', ctx)), 'shared');
    t.mock.timers.tick(30_000);
    assert.equal(f.commands[0]!.options!.signal!.aborted, true);
    assert.equal(getOrThrow(await session.files.readTextFile('/project/shared.txt', ctx)), 'shared');
    assert.equal(f.commands.length, 2);
  } finally { await session.cleanup(ctx); await f.runner.close(); }
}));

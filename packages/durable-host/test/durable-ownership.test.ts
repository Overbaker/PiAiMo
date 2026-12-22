// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';
import { acquireOwnerLock } from '../src/index.js';
import { withDirectory } from './helpers.js';

function owner(path: string, storagePath?: string) {
  const child = fork(fileURLToPath(new URL('./fixtures/owner.ts', import.meta.url)), storagePath ? [path, storagePath] : [path], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const messages: { kind: string; message?: string }[] = [];
  let stderr = '';
  child.stderr?.on('data', data => { stderr += data; });
  child.on('message', message => { messages.push(message as { kind: string }); });
  const waitFor = async (kind: string, timeoutMs = 5000) => {
    const deadline = performance.now() + timeoutMs;
    while (!messages.some(message => message.kind === kind)) {
      assert.equal(child.exitCode, null, stderr);
      assert.equal(child.signalCode, null, stderr);
      assert.ok(performance.now() < deadline, `Child did not report ${kind}: ${stderr}`);
      await setTimeout(20);
    }
  };
  return { child, messages, waitFor };
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

for (const termination of ['exit', 'SIGKILL'] as const) {
  it(`P28: another process waits until its owner ends by ${termination}`, { timeout: 20_000 }, () => withDirectory(async directory => {
    const path = join(directory, 'owner.sqlite');
    const first = owner(path, join(directory, 'durable.sqlite'));
    let second: ReturnType<typeof owner> | undefined;
    try {
      await first.waitFor('acquired');
      second = owner(path, join(directory, 'durable.sqlite'));
      await second.waitFor('waiting');
      await setTimeout(500);
      assert.ok(!second.messages.some(message => message.kind === 'acquired'));
      const exited = once(first.child, 'exit');
      if (termination === 'exit') first.child.send('exit');
      else first.child.kill('SIGKILL');
      await exited;
      await second.waitFor('acquired');
    } finally {
      await stop(first.child);
      if (second) await stop(second.child);
    }
  }));
}

it('logs ownership waits after ten seconds and then acquires', { timeout: 20_000 }, () => withDirectory(async directory => {
  const path = join(directory, 'owner.sqlite');
  const first = owner(path);
  let second: ReturnType<typeof owner> | undefined;
  try {
    await first.waitFor('acquired');
    second = owner(path);
    const started = performance.now();
    await second.waitFor('waiting');
    await second.waitFor('log', 12_000);
    assert.ok(performance.now() - started >= 10_000);
    assert.ok(second.messages.find(message => message.kind === 'log')?.message?.includes(path));
    assert.ok(!second.messages.some(message => message.kind === 'acquired'));
    await stop(first.child);
    await second.waitFor('acquired');
  } finally {
    await stop(first.child);
    if (second) await stop(second.child);
  }
}));

it('rejects an in-memory owner lock', async () => {
  await assert.rejects(acquireOwnerLock(':memory:'), /file-backed/);
});

it('acquires ownership before touching storage and releases it when the host closes', { timeout: 15_000 }, () => withDirectory(async directory => {
  const path = join(directory, 'owner.sqlite');
  const storagePath = join(directory, 'durable.sqlite');
  const first = owner(path);
  let second: ReturnType<typeof owner> | undefined;
  let third: ReturnType<typeof owner> | undefined;
  try {
    await first.waitFor('acquired');
    second = owner(path, storagePath);
    await second.waitFor('waiting');
    await setTimeout(500);
    await assert.rejects(access(storagePath), { code: 'ENOENT' });
    await stop(first.child);
    await second.waitFor('acquired');
    await access(storagePath);
    second.child.send('close');
    await second.waitFor('closed');
    third = owner(path, storagePath);
    await third.waitFor('acquired');
  } finally {
    await stop(first.child);
    if (second) await stop(second.child);
    if (third) await stop(third.child);
  }
}));

it('refuses a second acquisition of the same lock within one process', () => withDirectory(async directory => {
  const lock = await acquireOwnerLock(join(directory, 'owner.sqlite'));
  try {
    await assert.rejects(acquireOwnerLock(join(directory, 'owner.sqlite')), /already held by this process/);
  } finally {
    lock.release();
  }
  const again = await acquireOwnerLock(join(directory, 'owner.sqlite'));
  again.release();
}));

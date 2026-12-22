// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holdExclusive } from '../src/exclusive-lock.js';
import { Store } from '../src/store.js';

const lockModule = fileURLToPath(new URL('../src/exclusive-lock.ts', import.meta.url));
/** Another process that takes the lock and keeps it until it is killed. */
async function holder(path: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `import { holdExclusive } from ${JSON.stringify(lockModule)}; if (!holdExclusive(${JSON.stringify(path)})) process.exit(3); process.stdout.write('held'); setInterval(() => {}, 60_000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => { child.stdout!.once('data', () => resolve()); child.once('exit', code => reject(new Error(`holder exited ${code}`))); });
  return child;
}
const exited = (child: ChildProcess) => new Promise(resolve => child.once('exit', resolve));
const owned = (error: { error?: { code?: string } }) => error.error?.code === 'storage_owned';

test('one holder at a time; this process may share a path only when asked to', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-lock-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'owner-lock.sqlite'), first = holdExclusive(path)!;
  assert.ok(first); assert.equal(holdExclusive(path), undefined, 'a second exclusive holder in this process');
  first.release(); first.release();
  const shared = holdExclusive(path, { shared: true })!, again = holdExclusive(path, { shared: true })!;
  assert.ok(shared && again); shared.release();
  assert.equal(holdExclusive(path), undefined, 'still held by the remaining shared holder');
  again.release(); holdExclusive(path)!.release();
});

test('a lock held by another process is refused, and is free as soon as that process is killed', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-lock-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'owner-lock.sqlite'), child = await holder(path);
  assert.equal(holdExclusive(path), undefined);
  child.kill('SIGKILL'); await exited(child);
  const lock = holdExclusive(path); assert.ok(lock); lock!.release();
});

test('Store: one owner per volume; a killed owner leaves nothing to clear; older releases\' PID files are respected only while they can be live', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-lock-store-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = new Store(directory, true);
  assert.throws(() => new Store(directory), owned, 'a second Store in this process');
  first.close();
  const child = await holder(join(directory, 'owner-lock.sqlite'));
  assert.throws(() => new Store(directory), owned, 'a live owner in another process');
  child.kill('SIGKILL'); await exited(child);
  // An older release that still runs (its PID file from this boot, its process alive) keeps the volume.
  const old = await holder(join(directory, 'unrelated.sqlite')), legacy = join(directory, 'owner.lock');
  writeFileSync(legacy, String(old.pid));
  assert.throws(() => new Store(directory), owned, 'an older release beside this one');
  // The same file from before the last boot (power loss, as on 2026-10-09) is stale, whoever has that PID now.
  const before = Date.now() / 1000 - 400 * 86_400; utimesSync(legacy, before, before);
  const store = new Store(directory);
  assert.equal(readFileSync(legacy, 'utf8'), String(process.pid), 'older releases see this process as the owner');
  store.close(); assert.equal(existsSync(legacy), false);
  // A PID file left by a newer release names the PID its lock recorded: stale, even if that PID is alive again.
  const newer = await holder(join(directory, 'owner-lock.sqlite')); const pid = newer.pid!;
  newer.kill('SIGKILL'); await exited(newer);
  writeFileSync(legacy, String(pid));
  const reopened = new Store(directory); reopened.close();
  old.kill('SIGKILL'); await exited(old);
});

test('the lock records its holder, and a failed open releases it', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-lock-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'owner-lock.sqlite'), first = holdExclusive(path)!;
  assert.equal(first.previousPid, undefined); first.release();
  const second = holdExclusive(path)!; assert.equal(second.previousPid, process.pid); second.release();
  writeFileSync(join(directory, 'initialized'), 'not a cloud volume marker');
  assert.throws(() => new Store(directory));
  const free = holdExclusive(join(directory, 'owner-lock.sqlite')); assert.ok(free, 'nothing still holds it'); free!.release();
});

test('the hybrid-modeling job store and experience backups carry the same lock module', () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8'), cloud = source('../src/exclusive-lock.ts');
  assert.equal(source('../../../packages/hybrid-modeling/src/runtime/exclusive-lock.ts'), cloud);
  assert.equal(source('../../../packages/experience-memory/src/adapters/exclusive-lock.ts'), cloud);
});

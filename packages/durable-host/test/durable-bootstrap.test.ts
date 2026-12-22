// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, defineExtension, defineTask, Harness } from '@earendil-works/pi-durable';
import { durableSettings, MissingTaskDefinitions, openDurableStorage, startDurableHost } from '../src/index.js';
import { withDirectory } from './helpers.js';

it('refuses to use the Durable database as its owner lock', () => withDirectory(async directory => {
  const path = join(directory, 'durable.sqlite');
  await assert.rejects(startDurableHost({
    storagePath: path, lockPath: path, models: createModels(), settings: durableSettings(), extensions: [],
  }), /require distinct files/);
}));

async function packageManifest(entry: string, name: string): Promise<{ name: string; version: string }> {
  let directory = dirname(fileURLToPath(entry));
  for (;;) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as { name: string; version: string };
      if (manifest.name === name) return manifest;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = dirname(directory);
    assert.notEqual(parent, directory, `Installed manifest not found: ${name}`);
    directory = parent;
  }
}

it('P27: installed Pi runtime package versions match the exact pins', async () => {
  for (const name of ['@earendil-works/pi-durable', '@earendil-works/pi-ai', '@earendil-works/pi-codemode']) {
    const installed = await packageManifest(import.meta.resolve(name), name);
    assert.equal(installed.version, '1.5.0', name);
  }
  const host = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(host.dependencies['@earendil-works/pi-durable'], '1.5.0');
  assert.equal(host.dependencies['@earendil-works/pi-ai'], '1.5.0');
  const core = JSON.parse(await readFile(new URL('../../ext-aimo-core/package.json', import.meta.url), 'utf8'));
  assert.equal(core.dependencies['@earendil-works/pi-codemode'], '1.5.0');
  const legacy = JSON.parse(await readFile(new URL('../../../apps/cloud/package.json', import.meta.url), 'utf8'));
  assert.equal(legacy.dependencies['@earendil-works/pi-ai'], '1.5.0');
  const legacyInstalled = JSON.parse(await readFile(new URL('../../../node_modules/@earendil-works/pi-ai/package.json', import.meta.url), 'utf8'));
  assert.equal(legacyInstalled.version, '1.5.0');
});

function task(name: string, executed: string[], version = 1) {
  return defineTask<null, { phase: 'run' }, null>({
    name,
    version,
    initial: () => ({ phase: 'run' }),
    phases: {
      run: async (_task, runtime, context) => {
        executed.push(name);
        await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), context);
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context);
    },
  });
}

it('P27: missing definitions refuse all scheduling and report every missing task', () => withDirectory(async directory => {
  const executed: string[] = [];
  const missing = [task('missing-first', executed), task('missing-second', executed)];
  const present = task('installed-task', executed);
  const storagePath = join(directory, 'durable.sqlite');
  const registry = createRegistry();
  registry.install(defineExtension({ name: 'removed', tasks: missing }));
  const installed = defineExtension({ name: 'installed', tasks: [present] });
  registry.install(installed);
  const seeded = await Harness.open(await openDurableStorage(storagePath), { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry }, BACKGROUND_CONTEXT);
  let ids;
  try {
    const root = await seeded.root(BACKGROUND_CONTEXT);
    ids = await root.commit(async tx => {
      const ids = [];
      for (const definition of [...missing, present]) ids.push(await tx.createTask(definition, null, { ownership: { kind: 'conversation' } }));
      return ids;
    }, BACKGROUND_CONTEXT);
  } finally {
    await seeded.close(BACKGROUND_CONTEXT);
  }
  await assert.rejects(startDurableHost({
    storagePath, lockPath: join(directory, 'owner.sqlite'), models: createModels(), settings: durableSettings(), extensions: [installed],
  }), error => {
    assert.ok(error instanceof MissingTaskDefinitions);
    assert.deepEqual(error.tasks.map(task => task.record.kind), ['missing-first', 'missing-second']);
    assert.match(error.message, /missing-first@1 \(task \d+\)/);
    assert.match(error.message, /missing-second@1 \(task \d+\)/);
    return true;
  });
  await setTimeout(50);
  assert.deepEqual(executed, []);
  const reopened = await openDurableStorage(storagePath);
  try {
    for (const id of ids) assert.equal((await reopened.task(id, BACKGROUND_CONTEXT))?.state.status, 'pending');
  } finally {
    await reopened.close(BACKGROUND_CONTEXT);
  }
}));

it('installs extensions in the supplied order and resumes previously pending work', () => withDirectory(async directory => {
  const executed: string[] = [];
  const definition = task('resume-task', executed);
  const extension = defineExtension({ name: 'z-first', tasks: [definition] });
  const second = defineExtension({ name: 'a-second' });
  const storagePath = join(directory, 'durable.sqlite');
  const registry = createRegistry();
  registry.install(extension);
  const seeded = await Harness.open(await openDurableStorage(storagePath), { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry }, BACKGROUND_CONTEXT);
  const root = await seeded.root(BACKGROUND_CONTEXT);
  const id = await root.commit(tx => tx.createTask(definition, null, { ownership: { kind: 'conversation' } }), BACKGROUND_CONTEXT);
  await seeded.close(BACKGROUND_CONTEXT);
  const host = await startDurableHost({
    storagePath, lockPath: join(directory, 'owner.sqlite'), models: createModels(), settings: durableSettings(), extensions: [extension, second],
  });
  try {
    assert.deepEqual(host.registry.snapshot().installed().map(extension => extension.name), ['z-first', 'a-second']);
    assert.equal((await host.harness.inspect(BACKGROUND_CONTEXT)).scheduling, 'running');
    assert.equal((await host.harness.waitForTask(id, BACKGROUND_CONTEXT)).state.outcome?.status, 'completed');
    assert.deepEqual(executed, ['resume-task']);
  } finally {
    await host.close();
  }
}));

it('P27: a pending task of a newer version than the installed definition blocks resume', () => withDirectory(async directory => {
  const executed: string[] = [];
  const storagePath = join(directory, 'durable.sqlite');
  const newer = defineExtension({ name: 'versioned', tasks: [task('versioned-task', executed, 2)] });
  const seededRegistry = createRegistry();
  seededRegistry.install(newer);
  const seeded = await Harness.open(await openDurableStorage(storagePath), { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry: seededRegistry }, BACKGROUND_CONTEXT);
  try {
    const root = await seeded.root(BACKGROUND_CONTEXT);
    await root.commit(tx => tx.createTask(newer.tasks![0]!, null, { ownership: { kind: 'conversation' } }), BACKGROUND_CONTEXT);
  } finally {
    await seeded.close(BACKGROUND_CONTEXT);
  }
  const older = defineExtension({ name: 'versioned', tasks: [task('versioned-task', executed, 1)] });
  await assert.rejects(startDurableHost({
    storagePath, lockPath: join(directory, 'owner.sqlite'), models: createModels(), settings: durableSettings(), extensions: [older],
  }), error => error instanceof MissingTaskDefinitions && /versioned-task@2/.test(error.message));
  assert.deepEqual(executed, []);
}));

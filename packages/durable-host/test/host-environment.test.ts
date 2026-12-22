// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import type { ToolResultMessage } from '@earendil-works/pi-ai';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { getOrThrow, type ExecutionEnv, type Result } from '@earendil-works/pi-durable/env';
import { MemoryStorage } from '@earendil-works/pi-durable/storage/memory';
import { registerEnvConformance } from '@earendil-works/pi-durable/testing';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { conversationContainer, createConversationEnvironment, LocalDirectoryRunner } from '../src/environment/index.js';
import type { ConversationEnvironmentOptions } from '../src/environment/index.js';
import { withDirectory } from './helpers.js';

const context = BACKGROUND_CONTEXT;
const skillsPath = '/aimo/skills/bundle-123';
// The current snapshot's pages are always mounted at this stable path, whatever the snapshot identifier.
const hostPath = '/aimo/host/current';

async function fixture(directory: string): Promise<ConversationEnvironmentOptions> {
  const options = {
    conversationId: 'conversation-123', projectDirectory: join(directory, 'project'), scratchDirectory: join(directory, 'scratch'),
    skills: { bundleHash: 'bundle-123', directory: join(directory, 'skills') },
    host: { snapshotId: 'snapshot-123', directory: join(directory, 'host') },
    conversationPages: { directory: join(directory, 'conversation-pages') },
  };
  for (const path of [options.projectDirectory, options.scratchDirectory, options.skills.directory, options.host.directory, options.conversationPages.directory]) {
    await mkdir(path, { recursive: true });
  }
  await writeFile(join(options.skills.directory, 'SKILL.md'), 'original skill');
  await writeFile(join(options.host.directory, 'page.json'), 'original snapshot');
  await writeFile(join(options.conversationPages.directory, 'aimo.unresolved.jsonl'), 'original unresolved execution');
  await writeFile(join(options.conversationPages.directory, 'created-targets.json'), '{"targets":[]}');
  await writeFile(join(options.conversationPages.directory, 'aimo.host_snapshot.jsonl'), '{"generation":null}');
  return options;
}

function withEnv<T>(use: (env: ExecutionEnv, options: ConversationEnvironmentOptions, runner: LocalDirectoryRunner) => Promise<T>) {
  return withDirectory(async directory => {
    const options = await fixture(directory);
    const runner = new LocalDirectoryRunner();
    const env = await createConversationEnvironment(options, runner);
    try { return await use(env, options, runner); }
    finally { await env.cleanup(context); }
  });
}

function matchObject(actual: unknown, expected: unknown): void {
  if (expected === null || typeof expected !== 'object') { assert.deepEqual(actual, expected); return; }
  assert.ok(actual !== null && typeof actual === 'object');
  for (const [key, value] of Object.entries(expected)) matchObject((actual as Record<string, unknown>)[key], value);
}

function expect(actual: unknown, message?: string) {
  return {
    toBeTruthy: () => assert.ok(actual, message),
    toBe: (expected: unknown) => assert.equal(actual, expected),
    toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
    toMatchObject: (expected: unknown) => matchObject(actual, expected),
    toBeGreaterThan: (expected: number) => assert.ok(typeof actual === 'number' && actual > expected),
    rejects: { toThrow: (includes: string) => assert.rejects(Promise.resolve(actual), error => error instanceof Error && error.message.includes(includes)) },
  };
}

registerEnvConformance({
  describe, expect,
  it: (name, run, timeout) => it(name, { timeout: timeout ?? 10_000 }, run),
}, 'D4 conversation environment conformance', use => withEnv(use));

function denied(result: Result<unknown, { code: string }>) {
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'permission_denied');
}

async function execute(env: ExecutionEnv, command: string | readonly string[], options?: Parameters<ExecutionEnv['exec']>[1]) {
  let stdout = ''; let stderr = '';
  const result = await env.exec(command, {
    ...options, onOutput: (text, _context, info) => { if (info.stream === 'stdout') stdout += text; else stderr += text; },
  }, context);
  return { result, stdout, stderr };
}

it('uses one conversation identity and exactly the D4 mounts through the injected runner', () => withDirectory(async directory => {
  const options = await fixture(directory);
  const local = new LocalDirectoryRunner();
  const opened: ReturnType<typeof conversationContainer>[] = [];
  const runner = { open: async (container: ReturnType<typeof conversationContainer>) => { opened.push(container); return local.open(container); } };
  const first = await createConversationEnvironment(options, runner);
  const second = await createConversationEnvironment({ ...options, cwd: '/scratch' }, runner);
  try {
    assert.equal(first.id, options.conversationId);
    assert.equal(second.id, first.id);
    assert.equal(first.cwd, '/project');
    assert.equal(second.cwd, '/scratch');
    assert.deepEqual(opened[0]!.mounts.map(({ target, readOnly }) => ({ target, readOnly })), [
      { target: '/project', readOnly: false }, { target: '/scratch', readOnly: false },
      { target: skillsPath, readOnly: true }, { target: hostPath, readOnly: true },
      { target: '/aimo/conversation', readOnly: true },
    ]);
    getOrThrow(await first.writeFile('/project/shared.txt', 'shared', context));
    assert.equal(getOrThrow(await second.readTextFile('/project/shared.txt', context)), 'shared');
    getOrThrow(await second.writeFile('conversation.txt', 'scratch', context));
    assert.equal(getOrThrow(await first.readTextFile('/scratch/conversation.txt', context)), 'scratch');
  } finally { await first.cleanup(context); await second.cleanup(context); }
}));

it('refuses every filesystem mutation of skills and host pages, including rename destinations', () => withEnv(async env => {
  getOrThrow(await env.writeFile('/project/source', 'source', context));
  for (const [root, filename] of [[skillsPath, 'SKILL.md'], [hostPath, 'page.json'], ['/aimo/conversation', 'aimo.unresolved.jsonl']]) {
    const path = root + '/' + filename;
    assert.match(getOrThrow(await env.readTextFile(path, context)), /^original/);
    denied(await env.writeFile(path, 'changed', context));
    denied(await env.appendFile(path, 'changed', context));
    denied(await env.truncateFile(path, 0, context));
    denied(await env.flushFile(path, context));
    denied(await env.createDir(root + '/new', undefined, context));
    denied(await env.remove(path, { force: true }, context));
    denied(await env.renameFile(path, '/project/moved', context));
    denied(await env.renameFile('/project/source', path, context));
    const bash = await execute(env, `printf changed > '${path}'`);
    assert.notEqual(getOrThrow(bash.result).exitCode, 0);
    assert.match(getOrThrow(await env.readTextFile(path, context)), /^original/);
  }
  denied(await env.remove('/project', { recursive: true }, context));
  denied(await env.renameFile('/scratch', '/project/moved', context));
}));

it('artifact paths have no filesystem or shell backing', () => withEnv(async env => {
  for (const path of ['/aimo/artifacts', '/aimo/artifacts/capture.png']) {
    denied(await env.readBinaryFile(path, context));
    denied(await env.writeFile(path, 'artifact', context));
    denied(await env.createDir(path, { recursive: true }, context));
  }
  assert.equal(getOrThrow((await execute(env, 'test ! -e /aimo/artifacts')).result).exitCode, 0);
  for (const command of ['cat /aimo/artifacts/capture.png', 'mkdir -p /aimo/artifacts', 'printf fake > /aimo/artifacts/capture.png']) {
    assert.notEqual(getOrThrow((await execute(env, command)).result).exitCode, 0);
  }
}));

it('refuses unmounted paths, traversal, invalid cwd and dangerous temporary prefixes', () => withEnv(async env => {
  for (const path of ['/etc/passwd', '/tmp/x', '/root/x', '/project-other/x', '/aimo/host/other/page', '../project/x', '/project/../scratch/x', '/scratch/../../etc/passwd', 'file:///etc/passwd', '~/x', 'x\0y', 'x\\..\\y']) {
    denied(await env.absolutePath(path, context));
    denied(await env.readTextFile(path, context));
    denied(await env.writeFile(path, 'escaped', context));
    denied(await env.openDirReader(path, context));
    denied(await env.watch([{ path, recursive: true }], () => {}, context));
  }
  denied(await env.joinPath(['/project', '..', 'scratch'], context));
  assert.equal((await env.exec('pwd', { cwd: '/etc' }, context)).ok, false);
  env.cwd = '/etc';
  denied(await env.writeFile('escaped', 'x', context));
  env.cwd = '/project';
  assert.equal((await env.createTempDir('../escape', context)).ok, false);
  assert.equal((await env.createTempFile({ suffix: '/escape' }, context)).ok, false);
  for (const command of ['cat /etc/passwd', 'cat /root/host-private', 'printf x > /tmp/escaped', 'printf x > ../escaped']) {
    assert.notEqual(getOrThrow((await execute(env, command)).result).exitCode, 0);
  }
}));

it('rejects escaping symlinks and enforces read-only policy through writable aliases', () => withEnv(async (env, options) => {
  const outside = join(options.projectDirectory, '..', 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'secret'), 'outside sentinel');
  await symlink(outside, join(options.projectDirectory, 'escape'));
  for (const path of ['/project/escape/secret', '/project/escape/new/child']) {
    denied(await env.readTextFile(path, context));
    denied(await env.writeFile(path, 'escaped', context));
    denied(await env.createDir(path, { recursive: true }, context));
    denied(await env.openBinaryReader(path, undefined, context));
    denied(await env.openDirReader(path, context));
  }
  for (const [root, file] of [[skillsPath, 'SKILL.md'], [hostPath, 'page.json'], ['/aimo/conversation', 'aimo.unresolved.jsonl']]) {
    assert.equal(getOrThrow((await execute(env, ['ln', '-s', root!, '/project/alias'])).result).exitCode, 0);
    const path = `/project/alias/${file}`;
    assert.match(getOrThrow(await env.readTextFile(path, context)), /^original/);
    denied(await env.writeFile(path, 'changed', context));
    denied(await env.appendFile(path, 'changed', context));
    denied(await env.renameFile('/project/escape', path, context));
    assert.notEqual(getOrThrow((await execute(env, `printf changed > '${path}'`)).result).exitCode, 0);
    getOrThrow(await env.remove('/project/alias', undefined, context));
  }
  assert.notEqual(getOrThrow((await execute(env, 'cat /project/escape/secret')).result).exitCode, 0);
  assert.equal(await readFile(join(outside, 'secret'), 'utf8'), 'outside sentinel');
}));

it('isolates conversation scratch, shares project files and permits a fresh snapshot mount', () => withEnv(async (env, options, runner) => {
  const otherOptions = { ...options, conversationId: 'other', scratchDirectory: options.scratchDirectory + '-other' };
  const other = await createConversationEnvironment(otherOptions, runner);
  const snapshot = { ...options, host: { ...options.host, snapshotId: 'snapshot-new' } };
  const refreshed = await createConversationEnvironment(snapshot, runner);
  try {
    getOrThrow(await env.writeFile('/scratch/private', 'private', context));
    assert.equal(getOrThrow(await other.exists('/scratch/private', context)), false);
    denied(await other.readTextFile(options.scratchDirectory + '/private', context));
    getOrThrow(await env.writeFile('shared', 'shared', context));
    assert.equal(getOrThrow(await other.readTextFile('shared', context)), 'shared');
    assert.equal(refreshed.id, env.id);
    assert.equal(getOrThrow(await refreshed.readTextFile(hostPath + '/page.json', context)), 'original snapshot');
    denied(await refreshed.readTextFile('/aimo/host/snapshot-new/page.json', context));
    await assert.rejects(createConversationEnvironment({ ...options, conversationId: 'bad-owner' }, runner), /belongs to another/);
    await assert.rejects(createConversationEnvironment({ ...options, conversationId: 'nested-owner', scratchDirectory: join(options.scratchDirectory, 'nested') }, runner), /belongs to another/);
    await assert.rejects(createConversationEnvironment({ ...options, projectDirectory: otherOptions.scratchDirectory }, runner), /cannot change/);
  } finally { await other.cleanup(context); await refreshed.cleanup(context); }
}));

it('directory readers and polling watches reject a path retargeted outside the mounts', () => withEnv(async (env, options) => {
  const outside = join(options.projectDirectory, '..', 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'item'), 'outside sentinel');
  getOrThrow(await env.writeFile('watched/item', 'inside', context));
  const reader = getOrThrow(await env.openDirReader('watched', context));
  const changes: unknown[] = [];
  const watcher = getOrThrow(await env.watch([{ path: 'watched/item' }], change => changes.push(change), context));
  try {
    const swapped = await execute(env, ['sh', '-c', 'mv watched original && ln -s "$1" watched', '_', outside]);
    assert.equal(getOrThrow(swapped.result).exitCode, 0);
    denied(await reader.next(10, context));
    const deadline = Date.now() + 2000;
    while (!changes.some(change => typeof change === 'object' && change !== null && 'error' in change)) {
      assert.ok(Date.now() < deadline, 'watch must fail closed after the target escapes');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(await readFile(join(outside, 'item'), 'utf8'), 'outside sentinel');
  } finally { await reader.close(context); await watcher.stop(context); }
}));

it('invalid mount specs and an unavailable isolation utility fail closed', () => withDirectory(async directory => {
  const options = await fixture(directory);
  assert.throws(() => conversationContainer({ ...options, conversationId: '../conversation' }), /Invalid/);
  assert.throws(() => conversationContainer({ ...options, skills: { ...options.skills, bundleHash: '../bundle' } }), /Invalid/);
  assert.throws(() => conversationContainer({ ...options, host: { ...options.host, snapshotId: '/other' } }), /Invalid/);
  assert.throws(() => conversationContainer({ ...options, cwd: '/aimo/artifacts' }), /outside/);
  assert.throws(() => conversationContainer({ ...options, projectDirectory: 'relative' }), /absolute/);
  await assert.rejects(createConversationEnvironment({ ...options, skills: { ...options.skills, directory: options.projectDirectory } }, new LocalDirectoryRunner()), /overlap/);
  const env = await createConversationEnvironment(options, new LocalDirectoryRunner('/unavailable-bwrap'));
  try {
    const result = await env.exec('printf unsafe > /project/unsafe', undefined, context);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'spawn_error');
    assert.equal(getOrThrow(await env.exists('/project/unsafe', context)), false);
  } finally { await env.cleanup(context); }
}));

it('temporary files and command spills stay in scratch and do not expose the host environment', () => withEnv(async env => {
  const temporary = getOrThrow(await env.createTempFile({ prefix: 'report-', suffix: '.log' }, context));
  assert.match(temporary, /^\/scratch\/report-.*\.log$/);
  const directory = getOrThrow(await env.createTempDir('data-', context));
  assert.match(directory, /^\/scratch\/data-/);
  const execution = await execute(env, 'printf 1234567890', { spill: { afterBytes: 1, afterLines: 1 } });
  const spill = getOrThrow(execution.result).spillPath;
  assert.ok(spill);
  assert.match(spill, /^\/scratch\//);
  assert.equal(getOrThrow(await env.readTextFile(spill, context)), '1234567890');
  const previous = process.env.AIMO_TEST_SECRET;
  process.env.AIMO_TEST_SECRET = 'faux-host-secret';
  try {
    const variables = await execute(env, 'printf "%s|%s|%s|%s" "$HOME" "$TMPDIR" "$AIMO_TEST_SECRET" "$EXPLICIT"', {
      inheritEnv: true, env: { EXPLICIT: 'supplied' },
    });
    assert.equal(variables.stdout, '/scratch|/scratch||supplied');
  } finally {
    if (previous === undefined) delete process.env.AIMO_TEST_SECRET;
    else process.env.AIMO_TEST_SECRET = previous;
  }
  await env.cleanup(context);
  assert.equal(getOrThrow(await env.exists(temporary, context)), false);
  assert.equal(getOrThrow(await env.exists(directory, context)), false);
}));

it('P03: Pi write/edit/bash refuse protected paths using only the faux provider', { timeout: 15_000 }, () => withDirectory(async directory => {
  const options = await fixture(directory);
  await writeFile(join(options.projectDirectory, 'editable.txt'), 'allowed');
  const runner = new LocalDirectoryRunner();
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const calls = [
    fauxToolCall('write', { path: skillsPath + '/SKILL.md', content: 'changed' }),
    fauxToolCall('edit', { path: hostPath + '/page.json', edits: [{ oldText: 'original snapshot', newText: 'changed' }] }),
    fauxToolCall('write', { path: '/aimo/artifacts/capture.png', content: 'fake' }),
    fauxToolCall('edit', { path: '/aimo/artifacts/capture.png', edits: [{ oldText: 'fake', newText: 'changed' }] }),
    fauxToolCall('bash', { command: 'cat /aimo/artifacts/capture.png' }),
    fauxToolCall('bash', { command: `printf changed > ${hostPath}/page.json` }),
    fauxToolCall('write', { path: '/etc/escaped', content: 'escaped' }),
    fauxToolCall('edit', { path: '/etc/passwd', edits: [{ oldText: 'root', newText: 'changed' }] }),
    fauxToolCall('write', { path: hostPath + '/page.json', content: 'changed' }),
    fauxToolCall('edit', { path: skillsPath + '/SKILL.md', edits: [{ oldText: 'original skill', newText: 'changed' }] }),
    fauxToolCall('write', { path: '/project/allowed.txt', content: 'allowed' }),
    fauxToolCall('edit', { path: '/project/editable.txt', edits: [{ oldText: 'allowed', newText: 'edited' }] }),
    fauxToolCall('read', { path: skillsPath + '/SKILL.md' }),
  ];
  let results: ToolResultMessage[] = [];
  faux.setResponses([
    fauxAssistantMessage(calls, { stopReason: 'toolUse' }),
    transcript => {
      results = transcript.messages.filter((message): message is ToolResultMessage => message.role === 'toolResult');
      return fauxAssistantMessage('done');
    },
  ]);
  const registry = createRegistry();
  registry.install(CodingTools);
  const environments: ExecutionEnv[] = [];
  const harness = await Harness.open(new MemoryStorage(), {
    settings: { progress: { persistWithinMs: 0 } },
    models, registry,
    env: async target => {
      const env = await createConversationEnvironment({ ...options, conversationId: String(target.conversationId), cwd: target.cwd }, runner);
      environments.push(env);
      return env;
    },
  }, context);
  try {
    const model = faux.getModel();
    const root = await harness.root(context, { agent: { model: { provider: model.provider, modelId: model.id }, extensions: [CodingTools] } });
    const submission = await root.submit({ type: 'input', content: 'exercise boundaries' }, context);
    assert.equal((await submission.wait(context)).status, 'done');
    assert.equal(results.length, calls.length);
    assert.deepEqual(results.map(result => result.isError), [true, true, true, true, true, true, true, true, true, true, false, false, false]);
    assert.equal(faux.state.callCount, 2);
    assert.equal(await readFile(join(options.projectDirectory, 'allowed.txt'), 'utf8'), 'allowed');
    assert.equal(await readFile(join(options.projectDirectory, 'editable.txt'), 'utf8'), 'edited');
    assert.equal(await readFile(join(options.skills.directory, 'SKILL.md'), 'utf8'), 'original skill');
    assert.equal(await readFile(join(options.host.directory, 'page.json'), 'utf8'), 'original snapshot');
  } finally {
    await harness.close(context);
    for (const env of environments) await env.cleanup(context);
  }
}));

it('bounded deterministic paths cannot cross the mount boundary', () => withEnv(async env => {
  let example = 0;
  await fc.assert(fc.asyncProperty(
    fc.constantFrom('/project', '/scratch', skillsPath, hostPath),
    fc.array(fc.constantFrom('a', 'b', 'file.txt'), { minLength: 1, maxLength: 5 }),
    async (root, parts) => {
      const path = root + `/case-${example++}/` + parts.join('/') + '/leaf';
      const result = await env.writeFile(path, 'sentinel', context);
      if (root === '/project' || root === '/scratch') {
        getOrThrow(result);
        assert.equal(getOrThrow(await env.readTextFile(path, context)), 'sentinel');
      } else denied(result);
      denied(await env.writeFile(root + '/../' + parts.join('/'), 'escaped', context));
      denied(await env.readTextFile('/outside/' + parts.join('/'), context));
    },
  ), { seed: 260706, numRuns: 100 });
}));

it('conversation pages are readable and protected through file and shell APIs', () => withEnv(async env => {
  for (const path of ['/aimo/conversation/aimo.unresolved.jsonl', '/aimo/conversation/created-targets.json', '/aimo/conversation/aimo.host_snapshot.jsonl']) {
    assert.ok(getOrThrow(await env.readTextFile(path, context)).length > 0);
    denied(await env.writeFile(path, 'overwritten', context));
    const shell = await execute(env, `cat ${path}`);
    assert.equal(getOrThrow(shell.result).exitCode, 0);
    const write = await execute(env, `printf overwritten > ${path}`);
    assert.notEqual(getOrThrow(write.result).exitCode, 0);
  }
}));

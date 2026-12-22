// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalDirectoryRunner } from '@aimo/durable-host';
import { startCloudDurable, cancelledExecutionsByConversation, type CloudDurableStartupOptions } from '../src/durable/startup.js';
import { cloudConversationEnvironment } from '../src/durable/environment.js';
import { DurableRuns } from '../src/durable/runs.js';
import { fixture } from './durable-conversations-fixture.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { durableCommandOptions } from '../src/durable/docker-runner.js';
import { DockerProjectSandbox } from '../src/sandbox/docker.js';
import { sandboxConfigFromEnv } from '../src/sandbox/config.js';

for (const runner of [undefined, new LocalDirectoryRunner()]) test('production Durable refuses missing or local-only sandbox runners', async () => {
  await assert.rejects(startCloudDurable({ runner, onError() {} } as CloudDurableStartupOptions), /configured Docker sandbox runner/);
});

test('Durable container specification keeps configured Docker restrictions and all conversation mounts', () => {
  const config = sandboxConfigFromEnv({ enabled: false, dataDirectory: import.meta.dirname, cpus: '1.5', memory: '512m', pidsLimit: 64 });
  const mounts = new Map([['conversation', [
    { source: join(import.meta.dirname, 'project'), target: '/project', readOnly: false },
    { source: join(import.meta.dirname, 'scratch'), target: '/scratch', readOnly: false },
    { source: join(import.meta.dirname, 'skills'), target: '/aimo/skills/hash', readOnly: true },
    { source: join(import.meta.dirname, 'snapshot'), target: '/aimo/host/snapshot', readOnly: true },
    { source: join(import.meta.dirname, 'pages'), target: '/aimo/conversation', readOnly: true },
  ]] ]);
  const sandbox = new DockerProjectSandbox(config, { namespace: 'durable', mounts });
  const internal = sandbox as unknown as { runArgs(state: { container: string; projectId: string }): string[] };
  const argv = internal.runArgs({ container: 'fixture', projectId: 'conversation' });
  for (const [flag, value] of [['--user', '10001:10001'], ['--cpus', '1.5'], ['--memory', '512m'], ['--memory-swap', '512m'], ['--pids-limit', '64'], ['--cap-drop', 'ALL'], ['--security-opt', 'no-new-privileges']]) {
    assert.equal(argv[argv.indexOf(flag!) + 1], value);
  }
  assert.ok(argv.includes('--read-only')); assert.ok(argv.includes('--init'));
  for (const mount of mounts.get('conversation')!) assert.ok(argv.some(value => value.includes(`target=${mount.target}${mount.readOnly ? ',readonly' : ''}`)));
});

test('startup cancellations deserialize executions once and index every conversation independently', () => {
  const records = Array.from({ length: 1_000 }, (_, index) => ({ submit: { conversationId: 'conversation-' + index % 50 }, cancelRequested: index % 3 === 0 }) as ExecutionRecord);
  let reads = 0;
  const indexed = cancelledExecutionsByConversation({ all(bucket: string) { assert.equal(bucket, 'execution'); reads++; return records; } } as never);
  for (let index = 0; index < 50; index++) assert.deepEqual(indexed.get('conversation-' + index), records.filter(record => record.cancelRequested && record.submit.conversationId === 'conversation-' + index));
  assert.equal(reads, 1);
});

test('question projections increment the run revision on open and answer, and duplicate documents do not change it', async () => {
  const f = await fixture();
  try {
    const id = 'question-run', conversationId = 'question-conversation';
    f.service.store.put('run', id, { run: { runId: id, conversationId, revision: 0, phase: 'running', outcome: null, acceptedAt: new Date(0).toISOString() } } as RunRecord);
    f.service.store.put('durable_active_run', conversationId, id);
    const runs = new DurableRuns(f.service, {} as never);
    const request = { requestId: 'question', revision: 0, state: 'open', blocking: true, questions: [{ id: 'info', kind: 'information', prompt: 'Which option?' }] };
    runs.questionEvents(conversationId, { requests: { question: request } }, () => '', new Date(0).toISOString());
    assert.equal(f.service.store.require<RunRecord>('run', id).run.revision, 1);
    assert.equal(runs.questionEvents(conversationId, { requests: { question: request } }, () => '', new Date(0).toISOString()).length, 0);
    const answered = runs.questionEvents(conversationId, { requests: { question: { ...request, state: 'answered', revision: 1 } } }, () => '', new Date(1).toISOString());
    assert.equal(f.service.store.require<RunRecord>('run', id).run.revision, 2);
    assert.equal(answered[0]!.type, 'run.stateChanged'); assert.equal((answered[0]!.payload as { revision: number }).revision, 2);
  } finally { await f.close(); }
});

test('skill files are installed once per bundle hash and profile, including concurrent calls and factory restart', async () => {
  const directory = await mkdtemp(join(import.meta.dirname, '.skills-once-'));
  const hash = 'a'.repeat(64);
  const sessions = { bundle: { manifest: { contentHash: 'sha256:' + hash }, contents: { 'skill/SKILL.md': 'skill', 'openspec/SKILL.md': 'formal' } } };
  const context = { tenant: 'tenant', principalId: 'principal', projectId: 'project', conversationId: 'conversation' };
  const snapshot = { pages: async () => ({ ok: true, value: [] }) };
  const authority = { authorize: () => ({ ok: true, value: undefined }) };
  const runner = { open: async () => ({}) };
  const create = (formal: boolean) => cloudConversationEnvironment(sessions as never, directory, authority as never, snapshot as never, runner as never, async () => ({ snapshotId: 'snapshot', formalSpecs: formal, pages: [] }));
  try {
    await mkdir(join(directory, 'projects/project'), { recursive: true });
    const factory = create(false);
    await Promise.all([factory(context), factory(context)]);
    const path = join(directory, 'durable-skills', hash, 'design/skill/SKILL.md');
    await utimes(path, new Date(0), new Date(0));
    await factory(context); await create(false)(context);
    assert.equal((await stat(path)).mtimeMs, 0);
    await create(true)(context);
    assert.ok((await stat(join(directory, 'durable-skills', hash, 'formal/openspec/SKILL.md'))).isFile());
    await assert.rejects(stat(join(directory, 'durable-skills', hash, 'design/openspec/SKILL.md')), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('model commands cannot extend the configured Docker execution deadline', () => {
  assert.equal(durableCommandOptions(600_000, { timeoutMs: 3_600_000 }).timeoutMs, 600_000);
  assert.equal(durableCommandOptions(600_000, { timeoutMs: 1000 }).timeoutMs, 1000);
  assert.equal(durableCommandOptions(600_000).timeoutMs, 600_000);
  assert.equal(durableCommandOptions(600_000, { fileService: true, timeoutMs: 86_400_000 }).timeoutMs, 86_400_000);
});

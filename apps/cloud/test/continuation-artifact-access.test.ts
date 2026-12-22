// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactRef } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { id, now } from '../src/store.js';
import { ManagedPiFactory, actor, eventually, newTask, serviceAt } from './support/round2.js';

/**
 * Replays conversation 70ae6b21: run 2 ("继续") could not read the worker candidate run 1 had
 * accepted (artifact_forbidden) until the user re-confirmed the working set.
 */
async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-continuation-access-'));
  const service = serviceAt(directory, new ManagedPiFactory(async () => {}), true);
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const task = newTask(service);
  const run = async (intent: string, conversationId = task.conversation.conversationId): Promise<RunRecord> => {
    const board = service.store.require<{ revision: number }>('board', task.intent.boardId);
    const { runId } = service.submit(actor, conversationId, { ...task.intent, clientRequestId: id(), intent, expectedBoardRevision: board.revision });
    await eventually(() => service.store.require<RunRecord>('run', runId).modelState === 'stopped', 'run did not stop');
    return service.store.require<RunRecord>('run', runId);
  };
  /** A result produced and recorded by an earlier run of the conversation. */
  const produced = (record: RunRecord): ArtifactRef => {
    const ref = service.artifacts.createManaged(task.project.projectId, record.run.runId, 'candidate.cs', '// accepted MiC generator', 'code', 'text/plain', []);
    const latest = service.store.require<RunRecord>('run', record.run.runId); latest.run.artifactRefs.push(ref); service.store.put('run', record.run.runId, latest);
    return ref;
  };
  const internal = service as unknown as { authorizedRunArtifactId(record: RunRecord, artifactId: string): boolean };
  return { service, task, run, produced, readable: (record: RunRecord, ref: ArtifactRef) => internal.authorizedRunArtifactId(record, ref.artifactId) };
}

test('a continuation reads a result of the run it continues without re-confirmation', async t => {
  const f = await fixture(t);
  const candidate = f.produced(await f.run('在本地wall.3dm文件的多个layout边界线，生成一个适合MIC的住宅平面图'));
  const continuation = await f.run('继续');
  assert.equal(f.readable(continuation, candidate), true);
});

test('a new request in the same conversation starts a new chain and gains nothing', async t => {
  const f = await fixture(t);
  const candidate = f.produced(await f.run('生成住宅平面图'));
  const unrelated = await f.run('为南向立面设计遮阳百叶');
  assert.equal(f.readable(unrelated, candidate), false);
});

test('another conversation stays forbidden', async t => {
  const f = await fixture(t);
  const other = f.service.createConversation(actor, f.task.project.projectId, { title: 'other' });
  const candidate = f.produced(await f.run('生成住宅平面图', other.conversationId));
  const continuation = await f.run('继续');
  assert.equal(f.readable(continuation, candidate), false);
});

test('a worker execution receipt is recorded when the execution settles, not when the package is next read', async t => {
  const f = await fixture(t);
  const record = await f.run('生成住宅平面图');
  const runId = record.run.runId, toolCallId = 'w:task-1:call-1', executionId = id();
  f.service.store.put('worker_execution_admission', runId + ':' + toolCallId, { runId, toolCallId, taskId: 'task-1', workPackageId: 'package-1', admittedAt: now() });
  f.service.store.put('tool_call', runId + ':' + toolCallId, executionId);
  const execution = { submit: { executionId, runId, operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: id(), version: 1 } } }, toolCallId, sent: true, readOnlySteps: [],
    snapshot: { executionId, revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [], targetObservation: { state: 'unknown', observedAt: null } } } as unknown as ExecutionRecord;
  f.service.store.put('execution', executionId, execution);
  (f.service as unknown as { executionChanged(execution: ExecutionRecord): void }).executionChanged(execution);
  const receipts = f.service.store.all<{ executionId?: string }>('work_package_receipt');
  assert.equal(receipts.length, 1);
});

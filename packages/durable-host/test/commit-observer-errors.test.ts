// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, defineDoc, defineTask, Harness, MemoryStorage, type ConversationDocToken, type JsonObject, type Report } from '@earendil-works/pi-durable';
import type { HostApi, WorkflowState } from '@aimo/host-api';
import { bindRuntimeTasks } from '../src/runtime/task-bindings.js';
import { WorkflowTaskRuntime } from '../src/design-workflows.js';
import { createDurableProjectionSource, guardCommitObserver, projectionDocumentKinds, type ProjectionDocumentKind } from '../src/runtime/projection.js';

async function fixture() {
  const reports: Report[] = [];
  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry(), onReport: report => { reports.push(report); }, settings: { progress: { persistWithinMs: 0 } } }, context);
  const root = await harness.root(context);
  return { harness, storage, root, reports };
}

test('task binding observer reports a failed save and processes later publications', async () => {
  const f = await fixture();
  const failure = new Error('SQLITE_BUSY');
  const saved = new Map<string, string>();
  let first = true;
  const task = defineTask<{ run: string }, { phase: 'run' }, null>({ name: 'aimo.worker', version: 1, initial: () => ({ phase: 'run' }), phases: { run: async () => {} }, abort: async () => {} });
  const detach = await bindRuntimeTasks(f.harness, f.storage, {
    requestRun: () => undefined, read: id => saved.get(id), save(id, run) {
      if (first) { first = false; throw failure; }
      saved.set(id, run);
    },
  });
  try {
    await f.root.commit(tx => tx.createTask(task, { run: 'first' }, { ownership: { kind: 'conversation' } }), context);
    const id = await f.root.commit(tx => tx.createTask(task, { run: 'second' }, { ownership: { kind: 'conversation' } }), context);
    assert.equal(saved.get(String(id)), 'second');
    assert.deepEqual(f.reports.map(report => [report.kind, report.error]), [['listener_error', failure]]);
  } finally { detach(); await f.harness.close(context); }
});

for (const mode of ['throw', 'reject'] as const) {
  test(`workflow projection survives a handler ${mode}`, async () => {
    const f = await fixture();
    const failure = new Error('SQLITE_BUSY');
    const seen: string[] = [];
    let first = true;
    const runtime = new WorkflowTaskRuntime(f.harness, {} as HostApi, () => f.root.id);
    const document = defineDoc<{ runs: Record<string, WorkflowState> }>({ checkpointWhen: () => false, kind: 'aimo.workflow_runs', scope: 'conversation', version: 1, history: 'latest', fork: 'initial', initial: () => ({ runs: {} }) });
    const detach = runtime.bindProjections(state => {
      if (first) { first = false; if (mode === 'throw') throw failure; return Promise.reject(failure); }
      seen.push(state.state);
    });
    const state: WorkflowState = { supervisorId: 1, nodes: {}, state: 'running', frozen: { runId: 'run', graphHash: 'hash', bindingRevision: 1, identity: { tenant: 't', principalId: 'p', projectId: 'project', conversationId: 'c' }, inputs: {}, nodes: [], domain: {} } };
    try {
      await f.root.commit(async tx => { (await tx.doc(document, f.root.id)).runs.run = state; }, context);
      await setImmediate();
      await f.root.commit(async tx => { (await tx.doc(document, f.root.id)).runs.run!.state = 'completed'; }, context);
      await setImmediate();
      assert.deepEqual(seen, ['completed']);
      assert.deepEqual(f.reports.map(report => [report.kind, report.error]), [['listener_error', failure]]);
    } finally { detach(); await f.harness.close(context); }
  });

  test(`document projection reports a wake ${mode} and remains subscribed`, async () => {
    const f = await fixture();
    const failure = new Error('projection unavailable');
    const documents = Object.fromEntries(projectionDocumentKinds.map(kind => [kind, defineDoc({ checkpointWhen: () => false, kind, scope: 'conversation', version: 1, history: 'latest', fork: 'initial', initial: () => ({ revision: 0 }) })])) as Record<ProjectionDocumentKind, ConversationDocToken<JsonObject>>;
    const source = createDurableProjectionSource({ harness: f.harness, storage: f.storage, conversationId: f.root.id, documents, context });
    let calls = 0;
    const detach = await source.watch(() => {
      if (++calls === 1) { if (mode === 'throw') throw failure; return Promise.reject(failure); }
      return Promise.resolve();
    });
    try {
      for (const revision of [1, 2]) {
        await f.root.commit(async tx => { (await tx.doc(documents['aimo.questions'], f.root.id)).revision = revision; }, context);
        await setImmediate();
      }
      assert.equal(calls, 2);
      assert.deepEqual(f.reports.map(report => [report.kind, report.error]), [['listener_error', failure]]);
    } finally { await detach(); await f.harness.close(context); }
  });
}

test('async observer failure reaches onError without detaching the observer', async () => {
  const f = await fixture();
  const errors: unknown[] = [];
  const failure = new Error('async failure');
  let calls = 0;
  const observation = f.harness.observeCommits({ advance: guardCommitObserver(f.harness, async () => { if (++calls === 1) throw failure; }, error => { errors.push(error); }), end() {} });
  try {
    for (let index = 0; index < 2; index++) {
      await f.harness.createConversation({ ownership: { kind: 'ownerless' } }, context);
      await setImmediate();
    }
    assert.equal(calls, 2);
    assert.deepEqual(errors, [failure]);
    assert.deepEqual(f.reports, []);
  } finally { observation.detach(); await f.harness.close(context); }
});

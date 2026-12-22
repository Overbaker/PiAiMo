// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { TaskRecord, TaskScope, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash } from '../src/auth.js';
import { EmbeddedPi, loadBundle } from '../src/pi.js';
import type { PiCallbacks, PiOpenOptions, PiSession } from '../src/pi.js';
import { CloudSubagents, projectWorkerTask } from '../src/subagents/bridge.js';
import { digest, id, Store } from '../src/store.js';

const model = { provider: 'worker-recovery', id: 'fast' };
const policy: WorkerModelPolicy = { allowed: [model], serviceFastModel: model, revision: 'worker-recovery-v1' };

function workerTask(scope: TaskScope, state: TaskRecord['state'], overrides: Partial<TaskRecord> = {}): TaskRecord {
  const taskId = id();
  return {
    id: taskId, batchId: overrides.batchId ?? id(), submissionKey: 'delegate-recovery', payloadHash: digest({ taskId }), scope,
    input: { instruction: state + ' recovery fixture', purpose: state + ' worker', inputRefs: [], dependency: 'required' },
    requestedModel: model, resolvedModel: model, modelPolicyRevision: policy.revision,
    modelVerification: state === 'succeeded' ? 'matched' : 'unverified', state, revision: 3, acceptance: 'pending', queuedAt: 10,
    ...(state !== 'queued' ? { startedAt: 20 } : {}), ...(state === 'succeeded' ? { modelRequestStartedAt: 25, finishedAt: 30, observedModel: model, result: { text: 'Persisted completed worker result.' } } : {}),
    usage: state === 'succeeded' ? { input: 31, output: 17, cacheRead: 5, cacheWrite: 2, cost: 0.25 } : { input: 7, output: 3, cacheRead: 1, cacheWrite: 0, cost: null },
    reservedTokens: 16000, priceIncomplete: state !== 'succeeded', steering: [], ...overrides,
  };
}

function callbacks(workers: CloudSubagents, runId: string, acknowledge: (ids: string[]) => void): PiCallbacks {
  return {
    workerInbox: () => workers.inbox(runId), workerAcknowledged: acknowledge,
    discover: async () => ({}), execute: async () => ({}), requestInput: async () => ([]),
    createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {},
    delta() {}, syncHistory() {}, modelTurn() {},
  };
}

function rawMessages(path: string): any[] {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

test('worker receipts, Pi inbox ACK loss and restart recover without duplicate model work', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-recovery-')); const store = new Store(directory, true);
  const scope: TaskScope = { principalId: 'worker-owner', projectId: 'worker-project', conversationId: id(), runId: id() };
  const batchId = id();
  const queued = workerTask(scope, 'queued', { batchId });
  const running = workerTask(scope, 'running', { batchId, modelRequestStartedAt: 25 });
  const completed = workerTask(scope, 'succeeded', { batchId });
  const acceptedResult = { tasks: [queued, running, completed].map(task => projectWorkerTask(task)), nextCursor: 0, pending: [queued.id, running.id] };
  // Deliberately unindexed: this is the store a pre-index binary leaves behind, and the bridge must rebuild
  // worker_task_run/worker_task_live itself in its restart-recovery scan (bridge.ts store.list, rebuildWorkerTaskIndexes).
  store.transaction(() => {
    for (const task of [queued, running, completed]) store.put('worker_task', task.id, task);
    store.put('worker_inbox', completed.id, { taskId: completed.id, revision: completed.revision });
    store.put('worker_tool_receipt', scope.runId + ':delegate-recovery', {
      runId: scope.runId, toolCallId: 'delegate-recovery', toolName: 'aimo_delegate', payloadHash: digest({ accepted: true }), result: acceptedResult, workerReceiptIds: [],
    });
  });

  const auth = new Auth(store, [{ principalId: scope.principalId, accountName: 'worker-owner', displayName: 'Worker owner', credentialHash: credentialHash('test-only') }]);
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  let publications = 0;
  const workers = new CloudSubagents({ store, artifacts, candidates: artifacts, configuration: { policy }, authorize: () => {}, publish: () => { publications++; } });
  let receiptSession: PiSession | undefined; let receiptReplay: PiSession | undefined; let firstDelivery: PiSession | undefined; let reopenedDelivery: PiSession | undefined;
  try {
    const restored = new Map(workers.snapshot(scope.runId).map(task => [task.taskId, task]));
    assert.equal(restored.get(queued.id)?.state, 'interrupted'); assert.equal(restored.get(queued.id)?.failureCode, 'worker_restarted');
    assert.equal(restored.get(running.id)?.state, 'interrupted'); assert.equal(restored.get(running.id)?.failureCode, 'worker_restarted');
    assert.equal(restored.get(completed.id)?.state, 'succeeded'); assert.equal(restored.get(completed.id)?.result?.text, 'Persisted completed worker result.');
    assert.deepEqual(restored.get(completed.id)?.usage, completed.usage); assert.equal(store.require<TaskRecord>('worker_task', completed.id).reservedTokens, completed.reservedTokens);
    assert.deepEqual(store.require<TaskRecord>('worker_task', running.id).usage, running.usage, 'restart preserves already charged partial usage');
    assert.equal(existsSync(join(directory, 'transcripts', 'workers')), false, 'restart did not create a worker session or launch an LLM');
    assert.equal(publications, 0, 'restart reconciliation does not publish callbacks that could wake a parent or child model');

    const receiptPath = join(directory, 'transcripts', 'delegate-receipt.jsonl');
    const pending = SessionManager.open(receiptPath, directory, directory);
    pending.appendCustomEntry('aimo.run', { runId: scope.runId });
    pending.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'delegate-recovery', name: 'aimo_delegate', arguments: { tasks: [] } }], timestamp: Date.now(), api: 'openai-responses', provider: 'fixture', model: 'fixture', stopReason: 'toolUse', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    const receiptOptions: PiOpenOptions = { transcriptPath: receiptPath, workingDirectory: directory, bundle: loadBundle(), callbacks: callbacks(workers, scope.runId, () => {}), recoveredToolResults: workers.recoveries(scope.runId) };
    receiptSession = await new EmbeddedPi({}).open(receiptOptions); receiptSession.dispose(); receiptSession = undefined;
    receiptReplay = await new EmbeddedPi({}).open(receiptOptions);
    const receiptResults = rawMessages(receiptPath).filter(entry => entry.type === 'message' && entry.message?.role === 'toolResult' && entry.message.toolCallId === 'delegate-recovery');
    assert.equal(receiptResults.length, 1, 'accepted delegate receipt replay appends one result and never resubmits children');
    assert.equal(workers.snapshot(scope.runId).length, 3); assert.equal(existsSync(join(directory, 'transcripts', 'workers')), false);

    const deliveryPath = join(directory, 'transcripts', 'worker-delivery.jsonl'); let dropFirstAck = true; let effectiveAckCount = 0;
    const acknowledge = (ids: string[]) => {
      if (dropFirstAck) { dropFirstAck = false; return; }
      if (ids.length && workers.inbox(scope.runId).length) { workers.acknowledge(ids); effectiveAckCount++; }
    };
    const deliveryOptions: PiOpenOptions = { transcriptPath: deliveryPath, workingDirectory: directory, bundle: loadBundle(), callbacks: callbacks(workers, scope.runId, acknowledge) };
    firstDelivery = await new EmbeddedPi({}).open(deliveryOptions);
    const originalInbox = workers.inbox(scope.runId); assert.equal(originalInbox.length, 3);
    assert.equal(await firstDelivery.deliverWorkers!(), 3); assert.equal(workers.inbox(scope.runId).length, 3, 'lost ACK leaves durable inbox entries');
    const afterLostAck = rawMessages(deliveryPath);
    assert.equal(afterLostAck.filter(entry => entry.type === 'custom_message' && entry.customType === 'aimo.worker-results').length, 1, 'worker results reached the Pi transcript before ACK');
    firstDelivery.dispose(); firstDelivery = undefined;

    reopenedDelivery = await new EmbeddedPi({}).open(deliveryOptions);
    assert.equal(await reopenedDelivery.deliverWorkers!(), 0, 'reopen recognizes the persisted worker-result receipt and does not append it again');
    assert.equal(workers.inbox(scope.runId).length, 0); assert.equal(effectiveAckCount, 1, 'the reopened session consumes the durable inbox exactly once');
    assert.equal(await reopenedDelivery.deliverWorkers!(), 0); assert.equal(effectiveAckCount, 1);
    assert.equal(rawMessages(deliveryPath).filter(entry => entry.type === 'custom_message' && entry.customType === 'aimo.worker-results').length, 1);
  } finally {
    receiptSession?.dispose(); receiptReplay?.dispose(); firstDelivery?.dispose(); reopenedDelivery?.dispose(); workers.manager.shutdown(); store.close(); rmSync(directory, { recursive: true, force: true });
  }
});

test('worker live output is shown in UI snapshots but never returned to the parent model', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-live-')); const store = new Store(directory, true);
  try {
    const scope: TaskScope = { principalId: 'worker-owner', projectId: 'worker-project', conversationId: id(), runId: id() };
    const task = workerTask(scope, 'succeeded');
    const live = { thinking: 'hidden reasoning', output: '[aimo_create_candidate]\nclass A {}', activity: 'waiting', updatedAt: 40 };
    // Unindexed on purpose, as above: the bridge rebuilds the run/live indexes in its restart-recovery scan.
    store.transaction(() => { store.put('worker_task', task.id, task); store.put('worker_inbox', task.id, { taskId: task.id, revision: task.revision }); store.put('worker_live', task.id, live); });
    const auth = new Auth(store, [{ principalId: scope.principalId, accountName: 'worker-owner', displayName: 'Worker owner', credentialHash: credentialHash('test-only') }]);
    const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
    const workers = new CloudSubagents({ store, artifacts, candidates: artifacts, configuration: { policy }, authorize: () => {}, publish: () => {} });
    assert.deepEqual(workers.snapshot(scope.runId)[0]?.live, live);
    assert.equal(workers.manager.usagePolicy().taskTimeoutMs, null, 'no default wall-clock deadline');
    const modelFacing = JSON.stringify([workers.list(scope, { taskIds: [task.id] }), workers.inbox(scope.runId)]);
    assert.ok(!modelFacing.includes('hidden reasoning') && !modelFacing.includes('"live"'));
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

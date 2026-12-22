// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import type { ExecutionRecord } from '../src/records.js';
for (const [intent, code] of [['新建一个rhino和gh，再试一次', 'creation_unverified'], ['用gh复刻建筑立面', 'gh_delivery_required']]) test(`completion requires actual evidence for ${intent}`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-intent-'));
  const factory = new ManagedPiFactory(async (_manager, callbacks) => { await callbacks.complete('Only a plan.', []); });
  const service = serviceAt(directory, factory, true);
  try {
    const task = newTask(service); const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, intent: intent! });
    await eventually(() => service.getRun(actor, receipt.runId).modelState === 'stopped', 'Model did not stop');
    assert.equal(service.getRun(actor, receipt.runId).completionFailure, code);
    assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'failed');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('creation evidence requires an execution-owned new document ID, never Scaffold or an existing document', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-creation-proof-')); const service = serviceAt(directory, new ManagedPiFactory(), true);
  try {
    const task = newTask(service); const documentId = '77777777-7777-4777-8777-777777777777';
    const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    const ref = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'creation.json', JSON.stringify({ DocumentId: documentId }), 'json', 'application/json');
    const artifact = service.artifacts.get(ref); service.store.put('artifact', ref.artifactId + ':1', { ...artifact, sourceExecutionId: 'execution' });
    const result = executionResult('execution'); result.report!.dataArtifactRef = ref;
    const execution = { submit: { executionId: 'execution', operationOrCode: { kind: 'operation', name: 'gh_create_document' } }, result, beforeDocumentIds: [] } as unknown as ExecutionRecord;
    const read = (service as unknown as { createdDocument(e: ExecutionRecord): unknown }).createdDocument.bind(service);
    assert.deepEqual(read(execution), { kind: 'Grasshopper', documentId });
    assert.equal(read({ ...execution, beforeDocumentIds: [documentId] }), undefined);
    assert.equal(read({ ...execution, submit: { ...execution.submit, operationOrCode: { kind: 'compose', action: 'ComponentScaffold', spec: {} } } }), undefined);
    service.store.put('artifact', ref.artifactId + ':1', { ...artifact, sourceExecutionId: 'other' });
    assert.equal(read(execution), undefined);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

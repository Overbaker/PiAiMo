// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Artifact, OperationCall, TargetAddress } from '@aimo/contracts';
import type { RunRecord, ExecutionRecord } from '../src/records.js';
import { detailTransferContext, expandDetailTransferBaseline } from '../src/detail-transfer-context.js';
import { Artifacts } from '../src/artifacts.js';
import { CloudError, id, now } from '../src/store.js';
import { serviceAt, ManagedPiFactory, executionResult } from './support/round2.js';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-detail-context-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  const artifacts = new Artifacts(service.store, service.auth, 'http://127.0.0.1:1', () => {});
  const record = { principalId: 'owner', projectId: id(), run: { runId: id(), conversationId: id(), acceptedAt: now(), frozenInput: { intent: 'Transfer facade detail.' } } } as RunRecord;
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  service.store.put('run', record.run.runId, record);
  const payload = { Kind: 'detail_transfer_quality', Version: '1.0.0', WholeDocumentBaseline: true, ProtectedObjects: [{ ObjectId: id(), Fingerprint: 'a'.repeat(64) }], ExpectedCoverage: ['upper', 'storefront'], AllowedVisibilityChanges: [] };
  const executionId = id();
  function publish(value: unknown) {
    const ref = artifacts.createManaged(record.projectId, record.run.runId, 'quality.json', JSON.stringify(value), 'json', 'application/json');
    const artifact = artifacts.get(ref); artifact.sourceExecutionId = executionId;
    service.store.put('artifact', ref.artifactId + ':' + ref.version, artifact);
    return ref;
  }
  const ref = publish({ Reports: [{ Success: true, Payload: payload }] });
  const result = executionResult(executionId); result.report!.dataArtifactRef = ref;
  const execution = { submit: { executionId, runId: record.run.runId, projectId: record.projectId, conversationId: record.run.conversationId, target, operationOrCode: { kind: 'operation', name: 'verify_detail_transfer', version: '1.0.0', parameters: {} } }, result, snapshot: result.snapshot } as ExecutionRecord;
  service.store.put('execution', executionId, execution);
  const call = (): OperationCall => ({ kind: 'operation', name: 'verify_detail_transfer', version: '1.0.0', parameters: { BaselineExecutionId: executionId } });
  return { service, artifacts, record, target, payload, execution, ref, call, publish, close: async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('baseline reference expands only exact trusted retained evidence in the current task target', async () => {
  const f = fixture(); try {
    const call = f.call(); expandDetailTransferBaseline(f.service.store, f.artifacts, f.record, call, f.target);
    assert.deepEqual(call.parameters.ProtectedObjects, f.payload.ProtectedObjects);
    assert.deepEqual(call.parameters.ExpectedCoverage, ['upper', 'storefront']);
    assert.deepEqual(call.parameters.AllowedVisibilityChanges, []);
    assert.equal(detailTransferContext(f.service.store, f.artifacts, f.record, f.target).required, true);
    const conflicting = f.call(); conflicting.parameters.ProtectedObjects = [];
    assert.throws(() => expandDetailTransferBaseline(f.service.store, f.artifacts, f.record, conflicting, f.target), /do not override frozen evidence/);
  } finally { await f.close(); }
});

for (const boundary of ['cross-project', 'other-conversation', 'other-target', 'other-run', 'code-fake', 'unknown', 'incomplete', 'wrong-source', 'artifact-project', 'artifact-origin', 'malformed', 'invalid-fingerprint', 'wrong-version', 'empty-coverage', 'many-reports', 'failed-report'] as const) {
  test('baseline expansion denies ' + boundary, async () => {
    const f = fixture(); try {
      if (boundary === 'cross-project') f.execution.submit.projectId = id();
      if (boundary === 'other-conversation') f.execution.submit.conversationId = id();
      if (boundary === 'other-target') f.execution.submit.target = { ...f.target, documentId: id() } as TargetAddress;
      if (boundary === 'other-run') f.execution.submit.runId = id();
      if (boundary === 'code-fake') f.execution.submit.operationOrCode = { kind: 'code', lane: 'CSharpCode', codeArtifactRef: f.ref };
      if (boundary === 'unknown') f.execution.result!.snapshot.outcome = 'unknown';
      if (boundary === 'incomplete') f.execution.result!.snapshot.resultCompleteness = 'incomplete';
      if (boundary === 'wrong-source') f.execution.result!.sourceEvidence = 'not_dispatched';
      if (boundary === 'artifact-project' || boundary === 'artifact-origin') {
        const artifact = f.service.store.require<Artifact>('artifact', f.ref.artifactId + ':1');
        if (boundary === 'artifact-project') artifact.projectId = id(); else artifact.sourceExecutionId = id();
        f.service.store.put('artifact', f.ref.artifactId + ':1', artifact);
      }
      if (boundary === 'malformed') f.execution.result!.report!.dataArtifactRef = f.publish({ Reports: [{ Success: true, Payload: { Kind: 'detail_transfer_quality', WholeDocumentBaseline: true, ProtectedObjects: [] } }] });
      if (boundary === 'invalid-fingerprint') f.execution.result!.report!.dataArtifactRef = f.publish({ Reports: [{ Success: true, Payload: { ...f.payload, ProtectedObjects: [{ ObjectId: id(), Fingerprint: 'invented' }] } }] });
      if (boundary === 'wrong-version') f.execution.result!.report!.dataArtifactRef = f.publish({ Reports: [{ Success: true, Payload: { ...f.payload, Version: 'future-unsupported' } }] });
      if (boundary === 'empty-coverage') f.execution.result!.report!.dataArtifactRef = f.publish({ Reports: [{ Success: true, Payload: { ...f.payload, ExpectedCoverage: [] } }] });
      if (boundary === 'many-reports') f.execution.result!.report!.dataArtifactRef = f.publish({ Reports: [{ Payload: f.payload }, { Payload: f.payload }] });
      if (boundary === 'failed-report') f.execution.result!.report!.dataArtifactRef = f.publish({ Reports: [{ Success: false, Payload: f.payload }] });
      f.service.store.put('execution', f.execution.submit.executionId, f.execution);
      assert.throws(() => expandDetailTransferBaseline(f.service.store, f.artifacts, f.record, f.call(), f.target), error => error instanceof CloudError && error.error.code === 'detail_transfer_baseline_invalid');
    } finally { await f.close(); }
  });
}

test('continuations may reuse same-principal evidence while a new task or principal cannot', async () => {
  const f = fixture(); try {
    const current = { ...f.record, run: { ...f.record.run, runId: id(), acceptedAt: new Date(Date.parse(f.record.run.acceptedAt) + 1000).toISOString(), frozenInput: { ...f.record.run.frozenInput, intent: '继续' } } };
    f.service.store.put('run', current.run.runId, current);
    const call = f.call(); expandDetailTransferBaseline(f.service.store, f.artifacts, current, call, f.target);
    assert.deepEqual(call.parameters.ExpectedCoverage, f.payload.ExpectedCoverage);
    const unrelated = { ...current, principalId: 'other-owner' };
    assert.throws(() => expandDetailTransferBaseline(f.service.store, f.artifacts, unrelated, f.call(), f.target), error => error instanceof CloudError && error.error.code === 'detail_transfer_baseline_invalid');
    current.run.frozenInput.intent = 'Build a different tower from scratch.';
    f.service.store.put('run', current.run.runId, current);
    assert.throws(() => expandDetailTransferBaseline(f.service.store, f.artifacts, current, f.call(), f.target), error => error instanceof CloudError && error.error.code === 'detail_transfer_baseline_invalid');
  } finally { await f.close(); }
});

test('a baseline captured after an earlier geometry write cannot replace pre-edit evidence', async () => {
  const f = fixture(); try {
    const baselineId = f.execution.submit.executionId;
    f.service.store.delete('execution', baselineId);
    const writeId = id();
    const write = { ...f.execution, mutatesRhino: true, submit: { ...f.execution.submit, executionId: writeId, operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: f.ref } }, result: executionResult(writeId) };
    f.service.store.put('execution', writeId, write);
    f.service.store.put('execution', baselineId, f.execution);
    assert.throws(() => expandDetailTransferBaseline(f.service.store, f.artifacts, f.record, f.call(), f.target), error => error instanceof CloudError && error.error.code === 'detail_transfer_baseline_invalid');
  } finally { await f.close(); }
});

test('historical baseline remains bound to document identity while current execution generation advances', async () => {
  const f = fixture(); try {
    f.execution.submit.target = { ...f.target, targetGeneration: 1 } as TargetAddress;
    f.service.store.put('execution', f.execution.submit.executionId, f.execution);
    const call = f.call(); expandDetailTransferBaseline(f.service.store, f.artifacts, f.record, call, { ...f.target, targetGeneration: 2 } as TargetAddress);
    assert.deepEqual(call.parameters.ProtectedObjects, f.payload.ProtectedObjects);
  } finally { await f.close(); }
});

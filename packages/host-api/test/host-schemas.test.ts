// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import { Type as PiType } from 'typebox';
import { validateToolArguments } from '@earendil-works/pi-ai';
import {
  Type, AimoExecuteInputSchema, AimoExecuteResultSchema, AimoExecutionInputSchema,
  AimoExecutionResultSchema, AimoReloadHostInputSchema, AimoReloadHostResultSchema,
  AimoScopeInputSchema, AimoScopeResultSchema, AimoAskInputSchema, AimoAskResultSchema,
  AimoCompleteInputSchema, AimoCompleteResultSchema, WriteExecuteInputSchema,
  HostErrorCodeSchema, type TSchema,
} from '../src/index.js';

const sha256 = 'sha256:' + 'a'.repeat(64);
const artifactRef = { artifactId: 'artifact-1', version: 1 };
const operation = { kind: 'operation', name: 'save', version: '1', parameters: { path: '/project/model.gh' } };
const code = { kind: 'code', lane: 'GhCode', source: 'return 1;', description: 'Build a model' };
const execute = (call: unknown) => ({ targetRef: 'target-1', call });
function accepts(schema: TSchema, value: unknown) {
  assert.equal(Value.Check(schema, value), true, JSON.stringify(value));
}
function rejects(schema: TSchema, value: unknown) {
  assert.equal(Value.Check(schema, value), false, JSON.stringify(value));
}

test('Type is re-exported from the pinned TypeBox', () => assert.equal(Type, PiType));

test('stable errors cover D3 and reject provider or legacy error codes', () => {
  for (const code of ['schema_invalid', 'generation_basis_missing', 'target_stale', 'operation_unknown',
    'execution_unknown', 'refresh_failed', 'scope_stale', 'execution_unresolved', 'artifact_unauthorized',
    'evidence_missing', 'visual_review_missing', 'script', 'aborted', 'sandbox', 'limit']) accepts(HostErrorCodeSchema, code);
  for (const code of ['timeout', 'provider_error', 'generation_conflict', '']) rejects(HostErrorCodeSchema, code);
});

test('execute accepts operation, code source/path and sequences', () => {
  for (const call of [operation, { ...operation, expectedGeneration: 0 }, { ...operation, afterReceipt: 'receipt-1' },
    { ...code, expectedGeneration: 0 }, { ...code, afterReceipt: 'receipt-1' },
    { kind: 'code', lane: 'CSharpCode', path: '/project/code.cs', description: 'Build', expectedGeneration: 2 },
    { kind: 'sequence', steps: [operation, operation], afterReceipt: 'receipt-1' },
    { kind: 'sequence', steps: [operation] },
  ]) accepts(AimoExecuteInputSchema, execute(call));
});

test('code lanes reject managedOutput in both source and path forms before admission', () => {
  for (const payload of [{ source: 'return 1;' }, { path: '/project/code.cs' }]) {
    const call = { kind: 'code', lane: 'CSharpCode', description: 'Build', ...payload, expectedGeneration: 1 };
    rejects(AimoExecuteInputSchema, execute({ ...call, managedOutput: { name: 'result.3dm' } }));
    rejects(WriteExecuteInputSchema, execute({ ...call, managedOutput: { name: 'result.3dm' } }));
  }
});

test('managedOutput is available only on standalone operation calls, including writes', () => {
  const call = { ...operation, managedOutput: { name: 'result.gh' } };
  accepts(AimoExecuteInputSchema, execute(call));
  accepts(WriteExecuteInputSchema, execute({ ...call, expectedGeneration: 1 }));
  rejects(AimoExecuteInputSchema, execute({ kind: 'sequence', steps: [call], expectedGeneration: 1 }));
  rejects(AimoExecuteInputSchema, execute({ ...call, managedOutput: { name: 'result.gh', path: 'device' } }));
});

test('every write kind requires exactly one generation basis', () => {
  const sequence = { kind: 'sequence', steps: [operation] };
  for (const call of [operation, code, sequence]) {
    rejects(WriteExecuteInputSchema, execute(call));
    rejects(WriteExecuteInputSchema, execute({ ...call, expectedGeneration: 1, afterReceipt: 'receipt-1' }));
    accepts(AimoExecuteInputSchema, execute({ ...call, expectedGeneration: 1, afterReceipt: 'receipt-1' }));
    accepts(WriteExecuteInputSchema, execute({ ...call, expectedGeneration: 1 }));
    accepts(WriteExecuteInputSchema, execute({ ...call, afterReceipt: 'receipt-1' }));
  }
  accepts(AimoExecuteInputSchema, execute(code));
});

test('execute rejects invalid source/path and sequence shapes before tool dispatch', () => {
  for (const call of [
    { ...code, path: '/project/code.cs', expectedGeneration: 0 },
    { kind: 'code', lane: 'GhCode', description: 'Build', expectedGeneration: 0 },
    { kind: 'sequence', steps: [] }, { kind: 'sequence', steps: [code], expectedGeneration: 0 },
    { kind: 'sequence', steps: [{ ...operation, expectedGeneration: 1 }], expectedGeneration: 0 },
    { kind: 'sequence', steps: [{ ...operation, afterReceipt: 'receipt-1' }], expectedGeneration: 0 },
    { kind: 'sequence', steps: [{ kind: 'sequence', steps: [operation] }], expectedGeneration: 0 },
    { ...operation, parameters: [] }, { ...operation, extra: true },
    { ...operation, expectedGeneration: -1 }, { ...operation, expectedGeneration: 1.5 },
  ]) rejects(AimoExecuteInputSchema, execute(call));
  const tool = { name: 'aimo_execute', description: '', parameters: AimoExecuteInputSchema };
  assert.doesNotThrow(() => validateToolArguments(tool, {
    type: 'toolCall', id: 'call-1', name: tool.name, arguments: execute({ ...code, expectedGeneration: 1, afterReceipt: 'receipt-1' }),
  }), 'the generation basis rule is answered by L0 as generation_basis_missing, not by the tool validator');
});

test('execution restricts ids and mode to wait, defaulting to all', () => {
  for (const action of ['status', 'wait', 'reconcile', 'cancel']) {
    accepts(AimoExecutionInputSchema, { action, executionIds: ['e'] });
    accepts(AimoExecutionInputSchema, { action, executionIds: Array(16).fill('e') });
    rejects(AimoExecutionInputSchema, { action, executionIds: [] });
    rejects(AimoExecutionInputSchema, { action, executionIds: Array(17).fill('e') });
    rejects(AimoExecutionInputSchema, { action, executionIds: [''] });
    rejects(AimoExecutionInputSchema, { action, executionIds: ['e'], mode: 'some' });
    for (const mode of ['any', 'all']) {
      const input = { action, executionIds: ['e'], mode };
      if (action === 'wait') accepts(AimoExecutionInputSchema, input);
      else rejects(AimoExecutionInputSchema, input);
    }
  }
  const wait = AimoExecutionInputSchema.anyOf.find(schema => schema.properties.action.const === 'wait')!;
  assert.equal(wait.properties.mode.default, 'all');
  rejects(AimoExecutionInputSchema, { action: 'stop', executionIds: ['e'] });
});

test('reload accepts a reason and rejects missing or additional arguments', () => {
  accepts(AimoReloadHostInputSchema, { reason: 'Device reconnected' });
  rejects(AimoReloadHostInputSchema, {});
  rejects(AimoReloadHostInputSchema, { reason: 1 });
  rejects(AimoReloadHostInputSchema, { reason: 'refresh', targetRef: 't' });
});

test('scope discriminates read/propose and validates revisions, roles and operations', () => {
  accepts(AimoScopeInputSchema, { action: 'read' });
  for (const role of ['reference', 'editable', 'output']) for (const op of ['add', 'remove']) {
    accepts(AimoScopeInputSchema, { action: 'propose', expectedRevision: 0, changes: [{ targetRef: 't', role, op }] });
  }
  for (const input of [
    { action: 'read', expectedRevision: 0 }, { action: 'apply' }, { action: 'propose', changes: [] },
    { action: 'propose', expectedRevision: -1, changes: [] },
    { action: 'propose', expectedRevision: 0, changes: [{ targetRef: 't', role: 'owner', op: 'add' }] },
    { action: 'propose', expectedRevision: 0, changes: [{ targetRef: 't', role: 'editable', op: 'set' }] },
  ]) rejects(AimoScopeInputSchema, input);
});

test('ask discriminates all five kinds and bounds questions', () => {
  for (const kind of ['authorization', 'scope', 'target', 'preference', 'information']) {
    accepts(AimoAskInputSchema, { questions: [{ id: 'q', kind, prompt: 'Which?', options: ['A', 'B'], default: 'A' }] });
  }
  const question = { id: 'q', kind: 'preference', prompt: 'Which?' };
  accepts(AimoAskInputSchema, { questions: Array(4).fill(question) });
  for (const questions of [[], Array(5).fill(question), [{ ...question, kind: 'unknown' }],
    [{ ...question, prompt: 1 }], [{ ...question, extra: true }]]) rejects(AimoAskInputSchema, { questions });
});

test('complete binds each deliverable kind to its evidence schema', () => {
  const cases = [
    { kind: 'gh_definition', evidence: { objectCount: 2, wireCount: 1, sha256 } },
    { kind: 'rhino_model', evidence: { documentId: 'doc', objectCount: 2, layers: ['Main'] } },
    { kind: 'file', evidence: { sha256, size: 42 } },
    { kind: 'image', evidence: {} }, { kind: 'view', evidence: {} },
  ];
  for (const deliverable of cases) {
    const value = { ...deliverable, artifactRef };
    accepts(AimoCompleteInputSchema, { summary: 'Done', deliverables: [value] });
    rejects(AimoCompleteInputSchema, { summary: 'Done', deliverables: [{ ...value, evidence: { claim: 'looks good' } }] });
    const { evidence, ...missing } = value;
    if (deliverable.kind === 'image' || deliverable.kind === 'view') accepts(AimoCompleteInputSchema, { summary: 'Done', deliverables: [missing] });
    else rejects(AimoCompleteInputSchema, { summary: 'Done', deliverables: [missing] });
  }
  for (const evidence of [{ sha256: 'bad', size: 1 }, { sha256, size: -1 }, { sha256, size: 1.5 }]) {
    rejects(AimoCompleteInputSchema, { summary: 'Done', deliverables: [{ kind: 'file', artifactRef, evidence }] });
  }
  rejects(AimoCompleteInputSchema, { summary: 'Done', deliverables: [{ kind: 'image', artifactRef: { ...artifactRef, version: 0 }, evidence: {} }] });
});

test('all tool results accept their D3 shapes and reject invalid values', () => {
  const receipt = { receiptId: 'r', outcome: 'succeeded', generation: 1, artifacts: [artifactRef], report: { summary: 'Saved' } };
  const results: [TSchema, unknown, unknown][] = [
    [AimoExecuteResultSchema, { executionId: 'e', status: 'admitted', targetRef: 't', identityKey: 'i' },
      { executionId: 'e', status: 'running', targetRef: 't', identityKey: 'i' }],
    [AimoExecutionResultSchema, { e: { stage: 'running', elapsedMs: 100, lastObservedAt: '2026-10-07T00:00:00Z', uiThread: 'busy' } },
      { e: { stage: 'running', elapsedMs: -1, lastObservedAt: '', uiThread: 'busy' } }],
    [AimoExecutionResultSchema, { e: receipt }, { e: { ...receipt, outcome: 'pending' } }],
    [AimoExecutionResultSchema, { receipts: { e: receipt }, pendingExecutionIds: ['e2'] }, { receipts: { e: receipt } }],
    [AimoExecutionResultSchema, { e: { cancelState: 'requested' } }, { e: { cancelState: 'cancelled' } }],
    [AimoReloadHostResultSchema, { snapshotId: 's', contentHash: sha256, changes: { added: [], removed: [], replaced: [] } },
      { snapshotId: 's', contentHash: sha256, changes: { added: [] } }],
    [AimoScopeResultSchema, { revision: 1, entries: [{ targetRef: 't', role: 'output' }], decision: 'pending_user' },
      { revision: 1, entries: [], decision: 'approved' }],
    [AimoAskResultSchema, { answers: [{ id: 'q', answer: 'A' }] }, { answers: [] }],
    [AimoAskResultSchema, { requestId: 'q', status: 'assumed', assumptions: [{ id: 'q', answer: 'A' }] },
      { requestId: 'q', status: 'answered', assumptions: [] }],
    [AimoCompleteResultSchema, { deliveryId: 'd', status: 'delivered' }, { deliveryId: 'd', status: 'idle' }],
  ];
  for (const [schema, valid, invalid] of results) {
    accepts(schema, valid);
    rejects(schema, invalid);
    rejects(schema, { ...(valid as object), unexpected: true });
  }
});

test('device_offline is a stable host error code', () => {
  accepts(HostErrorCodeSchema, 'device_offline');
  rejects(HostErrorCodeSchema, 'device_disconnected');
});

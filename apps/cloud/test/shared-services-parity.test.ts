// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './durable-conversations-fixture.js';
import { DurableRuns } from '../src/durable/runs.js';
import { CloudError } from '../src/store.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';

const denied = (error: unknown) => error instanceof CloudError && error.status === 403;
async function runFixture() {
  const f = await fixture();
  const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Shared service parity' });
  const runs = new DurableRuns(f.service.services, { harness: { snapshot: async () => ({}) }, host: { snapshot: {} }, receipts: { submit: async () => {} } } as never);
  const context = f.http.durable.authorize(f.actor, conversation.conversationId);
  const receipt = await runs.start(context, f.http.durable.durableId(conversation.conversationId), { clientRequestId: 'parity', intent: 'Read current facts', boardId: f.project.defaultBoardId,
    expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  return { ...f, conversation, receipt };
}

test('project and board extraction preserves settings, revisions, membership and artifact authorization', async () => {
  const f = await fixture();
  try {
    const services = f.service.services;
    assert.deepEqual(services.project(f.actor, f.project.projectId), f.service.project(f.actor, f.project.projectId));
    assert.deepEqual(services.board(f.actor, f.project.defaultBoardId), f.service.board(f.actor, f.project.defaultBoardId));
    assert.throws(() => services.project(f.foreign, f.project.projectId), denied);
    assert.throws(() => services.board(f.foreign, f.project.defaultBoardId), denied);
    const board = services.createBoard(f.actor, f.project.projectId, 'Extracted board');
    assert.equal(f.service.board(f.actor, board.boardId).name, 'Extracted board');
    assert.equal(f.service.patchBoard(f.actor, board.boardId, { expectedRevision: 0, operations: [{ kind: 'rename', name: 'Delegated edit' }] }).revision, 1);
    assert.throws(() => services.patchBoard(f.actor, board.boardId, { expectedRevision: 0, operations: [] }), /Board changed/);
    assert.equal(services.updateProjectSettings(f.actor, f.project.projectId, { expectedRevision: 0, approvalMode: 'yolo' }).settings?.revision, 1);
    assert.equal(f.service.project(f.actor, f.project.projectId).settings?.approvalMode, 'yolo');
  } finally { await f.close(); }
});

test('authenticated conversation and working-set services preserve revision and proposal behavior', async () => {
  const f = await fixture();
  try {
    const c = f.legacy({ title: 'Historical scope' });
    const services = f.service.services;
    assert.deepEqual(services.conversationRecord(f.actor, c.conversationId), f.service.conversationRecord(f.actor, c.conversationId));
    assert.throws(() => services.conversationRecord(f.foreign, c.conversationId), denied);
    const before = services.getWorkingSet(f.actor, c.conversationId);
    const after = services.updateWorkingSet(f.actor, c.conversationId, { expectedRevision: before.revision, routingMode: 'auto', entries: [] });
    assert.equal(after.revision, before.revision + 1);
    assert.deepEqual(after, f.service.getWorkingSet(f.actor, c.conversationId));
    assert.throws(() => services.updateWorkingSet(f.actor, c.conversationId, { expectedRevision: before.revision, routingMode: 'auto', entries: [] }), /changed/);
    const proposal = services.proposeWorkingSet(f.actor, c.conversationId, { expectedRevision: after.revision, routingMode: 'auto', entries: [], reason: 'Confirm shared scope' });
    assert.equal(services.decideWorkingSet(f.actor, c.conversationId, { expectedRevision: after.revision, proposalId: proposal.proposalId, accept: true }).revision, after.revision + 1);
  } finally { await f.close(); }
});

test('device and artifact authorization remain scoped to the authenticated owner and project', async () => {
  const f = await runFixture();
  try {
    const services = f.service.services;
    const record = services.getRun(f.actor, f.receipt.runId);
    const own = services.artifacts.createManaged(f.project.projectId, f.receipt.runId, 'own.txt', 'own', 'file', 'text/plain');
    record.run.artifactRefs.push(own); services.store.put('run', f.receipt.runId, record);
    services.authorizedRunArtifact(record, own);
    const other = services.createProject(f.actor, 'Other project');
    const foreign = services.artifacts.createManaged(other.projectId, f.receipt.runId, 'foreign.txt', 'foreign', 'file', 'text/plain');
    assert.throws(() => services.authorizedRunArtifact(record, foreign), denied);
    services.store.put('device', 'unowned-device', { device: { deviceId: 'unowned-device', ownerPrincipalId: 'foreign', displayName: 'Foreign device', connectionState: 'offline' } });
    assert.throws(() => services.validateTarget(f.actor, f.project.projectId, { kind: 'router_local', deviceId: 'unowned-device' }), denied);
    assert.equal(services.authorizedRunArtifactId(record, foreign.artifactId), false);
    assert.equal(services.authorizedRunArtifactId(record, own.artifactId), true);
  } finally { await f.close(); }
});

test('run views retain Durable projections and hide initiator-only recovery evidence', async () => {
  const f = await runFixture();
  try {
    const services = f.service.services;
    assert.equal(services.getRun(f.actor, f.receipt.runId).durable, true);
    assert.deepEqual(services.runView(f.actor, f.receipt.runId), f.service.runView(f.actor, f.receipt.runId));
    assert.throws(() => services.getRun(f.foreign, f.receipt.runId), denied);
    assert.equal(services.store.all<RunRecord>('run').length, 1);
    for (const name of ['getRun', 'runView'] as const) f.service[name] = (() => { throw new Error('Legacy facade must not be called'); }) as never;
    assert.equal(services.runView(f.actor, f.receipt.runId).runId, f.receipt.runId);
  } finally { await f.close(); }
});

test('execution reads and ledger projection reconciliation preserve facts, events and transaction ownership', async () => {
  const f = await runFixture();
  try {
    const services = f.service.services;
    const execution: ExecutionRecord = { submit: { executionId: 'execution', runId: f.receipt.runId, conversationId: f.conversation.conversationId,
      projectId: f.project.projectId, agentId: 'agent', deadlineUtc: new Date(Date.now() + 60000).toISOString(), operationOrCode: { kind: 'operation', name: 'read', version: '1', parameters: {} }, target: { kind: 'router_local', deviceId: 'device' } } as ExecutionRecord['submit'],
      snapshot: { executionId: 'execution', revision: 1, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete',
        targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [] }, toolCallId: 'tool', toolDigest: 'fixture', sent: true, cancelRequested: false };
    services.store.put('execution', 'execution', execution);
    const result = services.getExecutionResult(f.actor, 'execution');
    assert.deepEqual(result, f.service.getExecutionResult(f.actor, 'execution'));
    assert.equal(result.sourceEvidence, 'router_query'); assert.equal(result.snapshot.resultCompleteness, 'incomplete');
    assert.throws(() => services.getExecutionResult(f.foreign, 'execution'), denied);
    const before = services.store.cursor(f.conversation.conversationId);
    services.store.transaction(() => services.executionChanged(execution));
    assert.deepEqual(services.store.require<ExecutionRecord>('execution', 'execution'), execution);
    assert.ok(services.store.cursor(f.conversation.conversationId) > before);
    assert.equal(services.getRun(f.actor, f.receipt.runId).run.executionSummaries[0]?.outcome, 'succeeded');
  } finally { await f.close(); }
});

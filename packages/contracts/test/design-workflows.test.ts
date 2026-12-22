// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/index.js';

const valid = { expectedRevision: 0, title: 'Facade', nodes: [], relations: [], publicPorts: [] };
test('runtime observations are additive and preserve bounded exact host and assembly identity', () => {
  const catalog = { deviceId: 'device', catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: null, completeness: 'unknown', routerStatus: 'Unknown', hostStatus: 'Unknown', operations: [], codeLanes: [], supportsHostContinuation: false };
  assert.doesNotThrow(() => assertContract('CapabilityCatalog', catalog));
  const observation = { hostInstanceId: '11111111-1111-4111-8111-111111111111', observedAt: '2026-09-21T00:00:00Z', runtime: 'rhino', runtimeVersion: '8.25.1.2', complete: false, assemblies: [{ name: 'Plugin', version: '1.0.0.0' }] };
  assert.doesNotThrow(() => assertContract('CapabilityCatalog', { ...catalog, runtimeEnvironments: [observation] }));
  assert.throws(() => assertContract('HostRuntimeObservation', { ...observation, runtimeVersion: '' }));
  assert.throws(() => assertContract('HostRuntimeObservation', { ...observation, hostInstanceId: 'active-window' }));
  assert.throws(() => assertContract('HostRuntimeObservation', { ...observation, assemblies: Array.from({ length: 2049 }, () => observation.assemblies[0]) }));
});

test('run task-plan projection is additive and keeps old run fixtures valid', () => {
  const run = { runId: 'run', conversationId: 'conversation', phase: 'running', outcome: null, acceptedAt: '2026-09-21T00:00:00Z', revision: 0, eventCursor: 0, frozenInput: { clientRequestId: 'request', intent: 'Design', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, skillBundleHash: 'sha256:' + 'a'.repeat(64) };
  assert.doesNotThrow(() => assertContract('Run', run));
  const taskPlan = { schemaVersion: 'aimo/task-plan/v1', planId: 'plan', runId: 'run', revision: 0, goal: 'Design', steps: [], updatedAt: '2026-09-21T00:00:00Z' };
  assert.doesNotThrow(() => assertContract('Run', { ...run, taskPlan }));
  assert.throws(() => assertContract('Run', { ...run, taskPlan: { ...taskPlan, runId: '../other' } }));
});

test('task actions bind one revisioned decision to exact affected resources', () => {
  const action = { actionId: 'input', runId: 'run', revision: 2, kind: 'working_set', status: 'open', title: '确认任务文件范围', reason: 'Use exact reference', questions: [{ questionId: 'working_set', kind: 'choice', prompt: 'Confirm', required: true, options: [{ optionId: 'accept', label: 'Accept' }] }], artifactRefs: [{ artifactId: 'artifact', version: 3 }], targets: [] };
  assert.doesNotThrow(() => assertContract('TaskAction', action));
  assert.doesNotThrow(() => assertContract('TaskActionDecision', { expectedRevision: 2, clientRequestId: 'request', answers: [{ questionId: 'working_set', kind: 'choice', optionId: 'accept' }] }));
  assert.throws(() => assertContract('TaskActionDecision', { expectedRevision: -1, clientRequestId: 'request', answers: [] }));
});

test('user reconciliation names one existing execution and current run revision', () => {
  assert.doesNotThrow(() => assertContract('ReconcileRunRequest', { clientRequestId: 'request', expectedRunRevision: 3, executionId: 'execution' }));
  assert.throws(() => assertContract('ReconcileRunRequest', { clientRequestId: 'request', expectedRunRevision: -1, executionId: 'execution' }));
});

test('canvas task preference is optional for legacy areas and bounded to execution choices', () => {
  const draft = { intent: '', references: [] };
  assert.doesNotThrow(() => assertContract('CanvasAreaDraft', draft));
  for (const preference of ['auto', 'operation', 'csharp', 'python']) assert.doesNotThrow(() => assertContract('CanvasAreaDraft', { ...draft, preference }));
  assert.throws(() => assertContract('CanvasAreaDraft', { ...draft, preference: 'guess' }));
});

test('live document canvas references carry exact native identity without weakening legacy resources', () => {
  assert.doesNotThrow(() => assertContract('CanvasResourceRef', { kind: 'artifact', resourceId: 'artifact', version: 1, pageId: 'page-1' }));
  const target = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-222222222222' };
  assert.doesNotThrow(() => assertContract('CanvasResourceRef', { kind: 'document', resourceId: 'document.one', target, label: 'Massing' }));
  assert.throws(() => assertContract('CanvasResourceRef', { kind: 'document', resourceId: 'document.one', target, label: '' }));
});
test('document actions bind one exact target and bounded managed file identities', () => {
  const target = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222' };
  assert.doesNotThrow(() => assertContract('CanvasDocumentAction', { clientRequestId: 'action', action: 'open', target, artifactRef: { artifactId: 'definition', version: 1 } }));
  assert.doesNotThrow(() => assertContract('CanvasDocumentAction', { clientRequestId: 'save', action: 'save_as', target, name: 'facade-copy.gh' }));
  assert.throws(() => assertContract('CanvasDocumentAction', { clientRequestId: 'save', action: 'save_as', target, name: '../facade.gh' }));
  assert.throws(() => assertContract('CanvasDocumentAction', { clientRequestId: 'action', action: 'delete', target }));
});
test('resource metadata commands separate rename, trash, restore and project copy identities', () => {
  assert.doesNotThrow(() => assertContract('DesignResourceMutation', { clientRequestId: 'rename', expectedRevision: 2, action: 'rename', title: '方案 B' }));
  assert.doesNotThrow(() => assertContract('DesignResourceMutation', { clientRequestId: 'trash', expectedRevision: 3, action: 'trash' }));
  assert.doesNotThrow(() => assertContract('DesignResourceCopy', { clientRequestId: 'copy', expectedRevision: 3, title: '方案副本' }));
  assert.throws(() => assertContract('DesignResourceMutation', { clientRequestId: 'delete', expectedRevision: 3, action: 'delete' }));
  assert.throws(() => assertContract('DesignResourceCopy', { clientRequestId: 'copy', expectedRevision: -1, title: '副本' }));
});
test('design requests reject unrecognized identities and shapes before service dispatch', () => {
  assert.doesNotThrow(() => assertContract('DesignWorkflowDraftUpdate', valid));
  for (const value of [{ ...valid, expectedRevision: -1 }, { ...valid, privileged: true }, { ...valid, nodes: [{ instanceId: '../x', kind: 'action', title: 'x', ports: [] }] }]) assert.throws(() => assertContract('DesignWorkflowDraftUpdate', value));
  assert.throws(() => assertContract('DesignGraphRelationUpdate', { kind: 'derived_from', sourceResourceId: 'a', targetResourceId: 'b' }));
  assert.throws(() => assertContract('DesignWorkflowVersionRef', { workflowId: 'x', version: 0 }));
});

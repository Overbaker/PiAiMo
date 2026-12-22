// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { ArtifactRef, ExecutionSubmit, ExecutionSnapshot, ExecutionResult, TargetAddress } from '@aimo/contracts';
import type { Store } from '../src/store.js';
import type { Artifacts } from '../src/artifacts.js';
import type { ExecutionRecord } from '../src/records.js';
// Simulated trusted host records for HTTP boundary tests, not native GH acceptance.
const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222', targetGeneration: 3 };
export async function captureNativeSnapshot(store: Store, artifacts: Artifacts, options: { target?: TargetAddress; generation?: number; project?: string; owner?: string } = {}) {
    const executionId = randomUUID(), runId = randomUUID(), routerRunId = randomUUID(), projectId = options.project ?? 'project', sourceTarget = options.target ?? target;
    const base = { executionId, runId, conversationId: randomUUID(), agentId: 'agent', deadlineUtc: new Date(Date.now() + 60000).toISOString(), projectId, target: sourceTarget, operationOrCode: { kind: 'operation' as const, name: 'gh_export_snapshot', version: '1.0.0', expectedGeneration: options.generation ?? 3, parameters: { Path: 'aimo-managed-output' } }, inputBindings: [], managedOutput: { name: 'definition.gh' } };
    const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
    const bind = (ref: ArtifactRef) => { const a = artifacts.get(ref); store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...a, sourceExecutionId: executionId }); return ref; };
    const ref = bind(artifacts.createManaged(projectId, runId, 'definition.gh', `simulated-native-${executionId}`, 'model', 'application/octet-stream'));
    const a = artifacts.get(ref);
    const dataRef = bind(artifacts.createManaged(projectId, runId, 'receipt.json', JSON.stringify({ DocumentId: (sourceTarget as typeof target).kind === 'host_selector' && 'documentId' in sourceTarget ? sourceTarget.documentId : '', SourceModified: true, SourceEnabled: false, ObjectCount: 3, Format: 'gh', ByteLength: a.size, ContentHash: a.contentHash }), 'json', 'application/json'));
    const snapshot = assertContract<ExecutionSnapshot>('ExecutionSnapshot', { executionId, routerRunId, revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [ref, dataRef] });
    const result = assertContract<ExecutionResult>('ExecutionResult', { snapshot, sourceEvidence: 'router_response', report: { success: true, status: 'succeeded', code: '', summary: 'Simulated native snapshot', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], dataArtifactRef: dataRef } });
    store.put('run', runId, { projectId, principalId: options.owner ?? 'owner', run: { runId } });
    store.put('execution', executionId, { submit, snapshot, result, sent: true, cancelRequested: false, toolCallId: 'test', toolDigest: submit.requestDigest } satisfies ExecutionRecord);
    return { executionId, ref, dataRef, runId };
  }

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TaskRecord } from '@aimo/agent-orchestrator';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ArtifactRef } from '@aimo/contracts';
import type { MeshData } from '@aimo/hybrid-modeling';
import type { RunRecord } from '../records.js';
import { CloudError } from '../store.js';
import type { HybridModelingBridge, HybridScope, SubmitRequest } from './bridge.js';

export const HYBRID_WORKER_TOOL_NAMES = ['aimo_hybrid_submit', 'aimo_hybrid_status', 'aimo_hybrid_read', 'aimo_hybrid_save_candidate'] as const;
const ref = { type: 'object', properties: { artifactId: { type: 'string', minLength: 1, maxLength: 128 }, version: { type: 'integer', minimum: 1 } }, required: ['artifactId', 'version'], additionalProperties: false };
const text = (value: unknown, error = false) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: error ? { aimoWorkerError: true } : {} });
async function guarded(work: () => unknown) {
  try { return text(await work()); }
  catch (error) { return text(error instanceof CloudError ? { error: error.error.code, message: error.error.message } : { error: 'hybrid_tool_failed', message: error instanceof Error ? error.message.slice(0, 300) : 'failed' }, true); }
}

/**
 * Module tools injected into a worker for its task scope. They submit isolated computation, read bounded derived views
 * and save binary candidates; they grant no host execution, delegation or completion authority.
 */
export function hybridWorkerTools(bridge: HybridModelingBridge, task: TaskRecord, record: RunRecord, assertTargetAuthorized: (toolCallId: string) => void): ToolDefinition[] {
  if (!bridge.enabled) return [];
  const scope: HybridScope = { principalId: record.principalId, projectId: record.projectId, runId: task.scope.runId, taskId: task.id };
  return [
    { name: 'aimo_hybrid_submit', label: 'Submit geometry module job',
      description: 'Submit an isolated hybrid-modeling module job (fit, decompose or evaluate' + (bridge.generation ? `; or paid ${bridge.generation} text-to-mesh generation, one billed provider task per submissionKey` : '') + ') on authorized project geometry. Returns a jobId at once; the job runs without further model turns. Reuse the same submissionKey to retry safely; a different input under the same key is refused.',
      parameters: { type: 'object', properties: {
        capability: { enum: ['shape.fit.geometry', 'shape.decompose', 'shape.evaluate', ...(bridge.generation ? ['shape.generate'] : [])] }, submissionKey: { type: 'string', minLength: 1, maxLength: 128 }, schema: { type: 'string', minLength: 1, maxLength: 64 },
        inputRefs: { type: 'array', items: ref, maxItems: 8 }, payload: { type: 'object' }, representation: { type: 'string', maxLength: 64 }, unit: { enum: ['m', 'cm', 'mm'] },
        topology: { enum: ['open-shell', 'closed-solid', 'independent-parts'] }, derivative: { enum: ['analytic', 'autodiff', 'finite_difference', 'none'] },
        partIds: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 128 }, maxItems: 32 }, baselineRevision: { type: 'string', minLength: 1 }, intentRevision: { type: 'string', minLength: 1 },
        interfaceRevision: { type: 'string', minLength: 1 }, evaluationProfile: { type: 'string', minLength: 1 },
      }, required: ['capability', 'submissionKey', 'schema', 'inputRefs', 'payload', 'representation', 'unit', 'topology', 'derivative', 'partIds', 'baselineRevision', 'intentRevision', 'interfaceRevision', 'evaluationProfile'], additionalProperties: false } as never,
      execute: async (callId, raw) => guarded(() => {
        const request = raw as SubmitRequest;
        if (request.capability === 'shape.generate') assertTargetAuthorized(callId);
        return bridge.submit(scope, { ...request, submissionKey: `${task.id}:${request.submissionKey}` });
      }) },
    { name: 'aimo_hybrid_status', label: 'Module job status', description: 'Read the recorded state, provider identity and output references of one module job of this task.',
      parameters: { type: 'object', properties: { jobId: { type: 'string', minLength: 1, maxLength: 128 } }, required: ['jobId'], additionalProperties: false } as never,
      execute: async (_id, raw) => guarded(() => bridge.status(scope, (raw as { jobId: string }).jobId)) },
    { name: 'aimo_hybrid_read', label: 'Read geometry view', description: 'Read a bounded derived view of an authorized geometry asset: summary, up to 128 surface samples, or a plane section. Binary content is never returned.',
      parameters: { type: 'object', properties: { artifactRef: ref, view: { enum: ['summary', 'samples', 'section'] }, count: { type: 'integer', minimum: 1, maximum: 128 }, axis: { enum: ['x', 'y', 'z'] }, offset: { type: 'number' } }, required: ['artifactRef', 'view'], additionalProperties: false } as never,
      execute: async (_id, raw) => guarded(() => {
        const args = raw as { artifactRef: ArtifactRef; view: 'summary' | 'samples' | 'section'; count?: number; axis?: 'x' | 'y' | 'z'; offset?: number };
        return bridge.read(scope, args.artifactRef, args.view === 'section' ? { kind: 'section', axis: args.axis ?? 'z', offset: args.offset ?? 0 } : args.view === 'samples' ? { kind: 'samples', ...(args.count ? { count: args.count } : {}) } : { kind: 'summary' });
      }) },
    { name: 'aimo_hybrid_save_candidate', label: 'Save geometry candidate', description: 'Save a mesh candidate (with a GLB preview) as immutable managed artifacts for parent review. It does not change any host document.',
      parameters: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 96 }, positions: { type: 'array', items: { type: 'number' }, maxItems: 600000 }, indices: { type: 'array', items: { type: 'integer', minimum: 0 }, maxItems: 1200000 }, parentRefs: { type: 'array', items: ref, maxItems: 8 } }, required: ['name', 'positions', 'indices'], additionalProperties: false } as never,
      execute: async (_id, raw) => guarded(() => { const a = raw as { name: string; parentRefs?: ArtifactRef[] } & MeshData; return bridge.saveCandidate(scope, a.name, { positions: a.positions, indices: a.indices }, a.parentRefs ?? []); }) },
  ];
}

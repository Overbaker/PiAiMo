// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignWorkflowNodeProjection, DesignWorkflowRun, DesignWorkflowRunAvailability, DesignWorkflowRunProjection } from '@aimo/contracts/web';

/** Shared workflow-run fixtures (contract shapes, not service behaviour). */
export const wfRun = (runId: string, createdAt: string, patch: Partial<DesignWorkflowRun> = {}): DesignWorkflowRun => ({
  workflowRunId: runId, projectId: 'p', runId, inputRefs: [], bindings: [], nodeExecutions: [], createdAt, bindingSnapshotId: 'binding-1',
  snapshot: { snapshotId: 'snap-1', workflowId: 'wf', projectId: 'p', sourceRevision: 1, contentHash: 'sha256:x', title: '立面流程', nodes: ['a', 'b', 'c'].map(id => ({ instanceId: id, kind: 'action', title: `步骤 ${id.toUpperCase()}`, ports: [] })), relations: [], publicPorts: [], frozenAt: createdAt },
  ...patch,
} as unknown as DesignWorkflowRun);
export const evidence = (artifactId: string, sourceRunId: string) => ({ artifactRef: { artifactId, version: 1 }, contentHash: 'sha256:y', sourceRunId, sourceExecutionId: `exec-${artifactId}` });
export const node = (id: string, patch: Partial<DesignWorkflowNodeProjection> = {}): DesignWorkflowNodeProjection => ({ instancePath: [id], affected: false, stale: false, reasons: [], evidenceState: 'verified_history', sourceExecutionIds: [], artifacts: [], reuse: 'history_only', ...patch });
export const projection = (runId: string, nodes: DesignWorkflowNodeProjection[], patch: Partial<DesignWorkflowRunProjection> = {}): DesignWorkflowRunProjection => ({ workflowRunId: runId, snapshotId: 'snap-1', mode: 'accepted', affectedInstancePaths: nodes.filter(value => value.affected).map(value => value.instancePath), nodes, ...patch });
export const availability = (runId: string, reasons: Record<string, string[]> = {}, runReasons: string[] = []): DesignWorkflowRunAvailability => {
  const nodes = ['a', 'b', 'c'].map(id => { const all = [...(reasons[id] ?? []), ...runReasons]; return { instancePath: [id], archived: true, viewable: true, runnable: !all.some(reason => reason !== 'history_unverified'), reasons: all }; });
  return { workflowRunId: runId, archived: true, viewable: true, runnable: nodes.every(value => value.runnable), reasons: [...new Set(nodes.flatMap(value => value.reasons))], nodes };
};

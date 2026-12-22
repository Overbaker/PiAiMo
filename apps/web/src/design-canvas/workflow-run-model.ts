// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowRunModelText } from './workflow-run-model.text.js';
import type { ArtifactRef, CanvasTaskArea, DesignWorkflowNodeProjection, DesignWorkflowRun, DesignWorkflowRunAvailability, DesignWorkflowRunControls, DesignWorkflowRunProjection, Run } from '@aimo/contracts/web';
import { canonicalJson } from '@aimo/contracts/web';
import { interfaceReasonText } from './native-exact-open-model.js';
import { targetMetadata } from '../target-presentation.js';

/**
 * Read-only presentation of accepted workflow runs. Every fact comes from the service's run, availability,
 * projection and controls reads; nothing here decides what may run, what is stale or what is reusable.
 */
export interface WorkflowRunFacts {
  run: DesignWorkflowRun;
  availability?: DesignWorkflowRunAvailability;
  projection?: DesignWorkflowRunProjection;
  controls?: DesignWorkflowRunControls;
  /** The last read failed; the previous facts stay shown. */
  readError?: string;
  /** Source of a rerun this page submitted, known from its receipt before the projection is read. */
  sourceRunId?: string;
}

export const pathKey = (path: readonly string[]): string => canonicalJson(path);
const refKey = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;

/** Availability reason codes of runs and nodes (run-status.ts, modules.ts, executors.ts). */
const availabilityReasons: Record<string, string> = {
  binding_not_current: workflowRunModelText.bindingNotCurrent,
  source_host_offline: workflowRunModelText.hostOffline,
  source_read_deferred: workflowRunModelText.deferredSource,
  source_device_offline: workflowRunModelText.sourceDeviceOffline,
  source_unverified: workflowRunModelText.sourceUnverified,
  source_changed: workflowRunModelText.sourceChanged,
  source_unavailable: workflowRunModelText.sourceUnavailable,
  input_unavailable: workflowRunModelText.inputUnavailable,
  input_unauthorized: workflowRunModelText.inputUnauthorized,
  history_unverified: workflowRunModelText.historyUnverified,
  native_source_size_invalid: workflowRunModelText.nativeSizeInvalid,
  code_lane_unavailable: workflowRunModelText.codeLaneUnavailable,
  effects_not_verified: workflowRunModelText.effectsUnverified,
  operation_version_unavailable: workflowRunModelText.operationUnavailable,
  operation_parameters_incompatible: workflowRunModelText.parametersIncompatible,
};
export const availabilityReasonText = (code: string): string => availabilityReasons[code] ?? (interfaceReasonText(code) !== code ? interfaceReasonText(code) : workflowRunModelText.unknownLimit(code));

/** Why the service marks a node affected or stale. */
export const staleReasonText: Record<DesignWorkflowNodeProjection['reasons'][number], string> = {
  selected: workflowRunModelText.selected,
  definition_changed: workflowRunModelText.definitionChanged,
  upstream_changed: workflowRunModelText.upstreamChanged,
  accepted_rerun: workflowRunModelText.rerunAccepted,
  environment_changed: workflowRunModelText.environmentChanged,
  input_changed: workflowRunModelText.inputChanged,
  baseline_changed: workflowRunModelText.baselineChanged,
  module_changed: workflowRunModelText.moduleChanged,
  outputs_unverified: workflowRunModelText.outputsUnverified,
  adaptive_not_reusable: workflowRunModelText.adaptiveNotReusable,
  host_effect: workflowRunModelText.hostEffect,
};

export const evidenceText: Record<DesignWorkflowNodeProjection['evidenceState'], string> = {
  verified_history: workflowRunModelText.verified,
  unverified: workflowRunModelText.unverified,
  reconciliation_required: workflowRunModelText.reconciliationRequired,
  unavailable: workflowRunModelText.evidenceUnavailable,
};

const cancelText: Record<DesignWorkflowRunControls['cancel']['state'], string | undefined> = {
  none: undefined, requested: workflowRunModelText.cancelRequested, reconciliation_required: workflowRunModelText.cancelReconciliation, confirmed: workflowRunModelText.cancelConfirmed,
};

/** Refusals of the rerun, preview and adoption endpoints, in the words shown to the person. */
const refusals: Record<string, string> = {
  workflow_rerun_no_changes: workflowRunModelText.chooseSteps,
  workflow_rerun_reconciliation_required: workflowRunModelText.rerunReconciliation,
  workflow_rerun_dependency_unverified: workflowRunModelText.dependencyUnverified,
  workflow_rerun_host_effect_required: workflowRunModelText.hostEffectRequired,
  workflow_rerun_artifact_unavailable: workflowRunModelText.artifactUnavailable,
  workflow_rerun_source_active: workflowRunModelText.sourceActive,
  workflow_rerun_source_invalid: workflowRunModelText.sourceInvalid,
  workflow_rerun_path_missing: workflowRunModelText.pathMissing,
  workflow_rerun_invalid: workflowRunModelText.rerunInvalid,
  workflow_request_conflict: workflowRunModelText.requestConflict,
  workflow_binding_stale: workflowRunModelText.bindingStale,
  workflow_connection_changed: workflowRunModelText.connectionChanged,
  working_set_stale: workflowRunModelText.workingSetStale,
  board_revision_conflict: workflowRunModelText.boardConflict,
  workflow_input_required: workflowRunModelText.inputRequired,
  workflow_input_invalid: workflowRunModelText.inputInvalid,
  workflow_executor_unavailable: workflowRunModelText.executorUnavailable,
  workflow_role_required: workflowRunModelText.roleRequired,
  workflow_adoption_unverified: workflowRunModelText.adoptionUnverified,
  progress_disabled: workflowRunModelText.progressDisabled,
};
export function workflowRefusalText(code: string | undefined, message?: string): string {
  if (code && refusals[code]) return refusals[code]!;
  return code ? workflowRunModelText.refused(code, message ? workflowRunModelText.messageSuffix(message) : '') : message ?? workflowRunModelText.unconfirmed;
}

/** Runs of one workflow that this area knows, oldest first; the ordinal is the position in this list. */
export function workflowFamily(facts: Record<string, WorkflowRunFacts>, runId: string, areaRunIds?: readonly string[]): WorkflowRunFacts[] {
  const own = facts[runId]; if (!own) return [];
  const allowed = areaRunIds ? new Set(areaRunIds) : undefined;
  return Object.values(facts)
    .filter(value => value.run.snapshot.workflowId === own.run.snapshot.workflowId && value.run.projectId === own.run.projectId && (!allowed || allowed.has(value.run.workflowRunId) || value.run.workflowRunId === runId))
    .sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt) || a.run.workflowRunId.localeCompare(b.run.workflowRunId));
}

/** The source run a partial rerun started from, as the service projects it. */
export const sourceOf = (value: WorkflowRunFacts): string | undefined => value.projection?.sourceWorkflowRunId ?? value.sourceRunId;

export interface WorkflowVariant { artifactRef: ArtifactRef; runId: string; ordinal: number; adopted: boolean }
export interface WorkflowNodeRow {
  key: string; instancePath: string[]; title: string;
  stepStatus?: string; effects?: 'read_only' | 'writes_host'; active: boolean;
  /** Stale as the service reports it for this run. */
  stale: boolean; staleReasons: string[];
  evidence?: DesignWorkflowNodeProjection['evidenceState'];
  viewable: boolean; runnable: boolean; limits: string[];
  /** Verified outputs of this step across the workflow's runs in this area. */
  variants: WorkflowVariant[];
  /** A later run already recomputed this step. */
  supersededBy?: { runId: string; ordinal: number; pending: boolean };
}
export interface WorkflowRunView {
  runId: string; workflowId: string; title: string; ordinal: number; family: Array<{ runId: string; ordinal: number }>;
  sourceRunId?: string; sourceOrdinal?: number; successor?: { runId: string; ordinal: number };
  nodes: WorkflowNodeRow[]; staleCount: number;
  /** Execution constraints the service applies; each line is a fact from the controls read. */
  constraints: string[];
  rerun: { allowed: boolean; limits: string[] };
  historyViewable: boolean;
}

function nodeTitle(run: DesignWorkflowRun, path: string[]): string {
  const root = run.snapshot.nodes.find(node => node.instanceId === path[0]);
  if (path.length === 1) return root?.title ?? path[0]!;
  return `${root?.title ?? path[0]} / ${path.slice(1).join(' / ')}`;
}

const stepStatusText: Record<string, string> = { pending: workflowRunModelText.pending, running: workflowRunModelText.running, completed: workflowRunModelText.completed, failed: workflowRunModelText.failed, skipped: workflowRunModelText.skipped, blocked: workflowRunModelText.blocked, cancelled: workflowRunModelText.cancelled };

/** Combines the four service reads of one run with its family into what the canvas shows. */
export function deriveWorkflowRunView(facts: Record<string, WorkflowRunFacts>, runId: string, options: { runs?: readonly Run[]; area?: CanvasTaskArea } = {}): WorkflowRunView | undefined {
  const own = facts[runId]; if (!own) return undefined;
  const family = workflowFamily(facts, runId, options.area?.runRefs);
  const ordinal = (id: string): number => family.findIndex(value => value.run.workflowRunId === id) + 1;
  const adopted = new Set((options.area?.adoptedRefs ?? []).map(refKey));
  const sourceRunId = sourceOf(own);
  const successor = family.find(value => sourceOf(value) === runId);
  const paths = own.projection?.nodes.map(node => node.instancePath) ?? own.availability?.nodes.map(node => node.instancePath) ?? own.controls?.nodes.map(node => node.instancePath) ?? own.run.nodeExecutions.map(node => node.instancePath);
  const activePath = own.controls?.scheduling.activeInstancePath;

  const variantsOf = (key: string): WorkflowVariant[] => {
    const seen = new Map<string, WorkflowVariant>();
    for (const member of family) {
      const node = member.projection?.nodes.find(value => pathKey(value.instancePath) === key);
      if (!node || node.evidenceState !== 'verified_history') continue;
      for (const evidence of node.artifacts) {
        const k = refKey(evidence.artifactRef);
        // A reused step inherits its source's artifact; the variant belongs to the run that produced it.
        const producer = family.find(value => value.run.workflowRunId === evidence.sourceRunId) ?? member;
        if (!seen.has(k)) seen.set(k, { artifactRef: evidence.artifactRef, runId: producer.run.workflowRunId, ordinal: ordinal(producer.run.workflowRunId), adopted: adopted.has(k) });
      }
    }
    return [...seen.values()].sort((a, b) => a.ordinal - b.ordinal);
  };

  const nodes: WorkflowNodeRow[] = paths.map(path => {
    const key = pathKey(path);
    const projected = own.projection?.nodes.find(value => pathKey(value.instancePath) === key);
    const available = own.availability?.nodes.find(value => pathKey(value.instancePath) === key);
    const control = own.controls?.nodes.find(value => pathKey(value.instancePath) === key);
    const later = successor && successor.projection?.affectedInstancePaths.some(value => pathKey(value) === key) ? successor : undefined;
    const laterNode = later?.projection?.nodes.find(value => pathKey(value.instancePath) === key);
    return {
      key, instancePath: [...path], title: nodeTitle(own.run, path),
      ...(control?.stepStatus ? { stepStatus: stepStatusText[control.stepStatus] ?? control.stepStatus } : {}),
      ...(control ? { effects: control.effects } : {}),
      active: !!activePath && pathKey(activePath) === key,
      stale: projected?.stale ?? false,
      staleReasons: (projected?.stale ? projected.reasons : []).map(reason => staleReasonText[reason] ?? reason),
      ...(projected ? { evidence: projected.evidenceState } : {}),
      viewable: available?.viewable ?? projected?.evidenceState === 'verified_history',
      runnable: available?.runnable ?? false,
      limits: available ? available.reasons.map(availabilityReasonText) : [workflowRunModelText.conditionsUnread],
      variants: variantsOf(key),
      ...(later ? { supersededBy: { runId: later.run.workflowRunId, ordinal: ordinal(later.run.workflowRunId), pending: laterNode?.stale ?? true } } : {}),
    };
  });

  return {
    runId, workflowId: own.run.snapshot.workflowId, title: own.run.snapshot.title, ordinal: ordinal(runId),
    family: family.map(value => ({ runId: value.run.workflowRunId, ordinal: ordinal(value.run.workflowRunId) })),
    ...(sourceRunId ? { sourceRunId, ...(ordinal(sourceRunId) ? { sourceOrdinal: ordinal(sourceRunId) } : {}) } : {}),
    ...(successor ? { successor: { runId: successor.run.workflowRunId, ordinal: ordinal(successor.run.workflowRunId) } } : {}),
    nodes, staleCount: nodes.filter(node => node.stale).length,
    constraints: runConstraints(own),
    rerun: rerunGate(own, options.runs?.find(value => value.runId === runId), successor ? ordinal(successor.run.workflowRunId) : undefined),
    historyViewable: own.availability?.viewable ?? nodes.some(node => node.viewable),
  };
}

/** Sequential order, same-document writers and cancel state: the limits the service applies to this run now. */
export function runConstraints(facts: WorkflowRunFacts): string[] {
  const controls = facts.controls; if (!controls) return [];
  const title = (path: string[]): string => nodeTitle(facts.run, path);
  const lines = [controls.scheduling.order === 'durable_dag' ? workflowRunModelText.durableDag : workflowRunModelText.sequential];
  if (controls.scheduling.activeInstancePath) lines.push(workflowRunModelText.currentStep(title(controls.scheduling.activeInstancePath)));
  lines.push(controls.scheduling.delegation === 'none' ? workflowRunModelText.noWorkers : workflowRunModelText.adaptiveWorkers);
  for (const writer of controls.scheduling.writers) {
    const metadata = targetMetadata(writer.target), label = metadata ? workflowRunModelText.hostDocument(metadata.targetKind) : workflowRunModelText.targetDocument;
    lines.push(workflowRunModelText.writerSteps(label, writer.instancePaths.length));
    const others = writer.otherActiveRuns.length;
    if (others) lines.push(workflowRunModelText.otherWriters(label, others));
  }
  const cancel = cancelText[controls.cancel.state]; if (cancel) lines.push(cancel);
  const usage = controls.workerUsage;
  if (usage) lines.push(workflowRunModelText.workerUsage(usage.rawUsed, usage.cost !== null ? ` · $${usage.cost.toFixed(usage.cost < .01 ? 4 : 2)}${usage.priceIncomplete ? '+' : ''}` : ''));
  return lines;
}

/** Whether this run may be the source of a partial rerun, and why not. The service still decides at admission. */
export function rerunGate(facts: WorkflowRunFacts, run: Run | undefined, successorOrdinal?: number): { allowed: boolean; limits: string[] } {
  const limits: string[] = [];
  if (successorOrdinal !== undefined) limits.push(workflowRunModelText.successor(successorOrdinal));
  if (!facts.run.bindingSnapshotId) limits.push(workflowRunModelText.noBinding);
  if (run && run.phase !== 'terminal') limits.push(workflowRunModelText.runActive);
  if (!facts.availability) limits.push(workflowRunModelText.conditionsUnread);
  else if (!facts.availability.runnable) {
    // Run-level reasons (bindings, inputs, sources) are repeated on every node; node-only reasons limit single steps.
    const nodes = facts.availability.nodes;
    const shared = facts.availability.reasons.filter(reason => reason !== 'history_unverified' && nodes.every(node => node.reasons.includes(reason)));
    limits.push(...shared.map(availabilityReasonText));
    if (!shared.length && nodes.every(node => !node.runnable)) limits.push(workflowRunModelText.noRunnableSteps);
  }
  if (facts.controls?.cancel.state === 'reconciliation_required') limits.push(cancelText.reconciliation_required!);
  return { allowed: limits.length === 0, limits };
}

/** A partial rerun may only include steps the service reports runnable; every affected step must be runnable too. */
export function selectionBlockers(view: WorkflowRunView, selected: readonly string[], preview?: DesignWorkflowRunProjection): string[] {
  const affected = new Set([...selected, ...(preview?.affectedInstancePaths.map(pathKey) ?? [])]);
  return view.nodes.filter(node => affected.has(node.key) && !node.runnable).map(node => workflowRunModelText.stepLimit(node.title, node.limits.join(workflowRunModelText.separator) || workflowRunModelText.notRunnable));
}

/**
 * Output artifacts whose producing step a later run of the same workflow recomputes (or will recompute).
 * Keyed by artifact version; only the latest recomputation is reported.
 */
export function supersededOutputs(facts: Record<string, WorkflowRunFacts>, areaRunIds: readonly string[]): Map<string, { runId: string; sourceRunId: string; instancePath: string[]; pending: boolean; ordinal: number }> {
  const result = new Map<string, { runId: string; sourceRunId: string; instancePath: string[]; pending: boolean; ordinal: number }>();
  const known = new Set(areaRunIds);
  const members = Object.values(facts).filter(value => known.has(value.run.workflowRunId)).sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt));
  for (const later of members) {
    const sourceId = sourceOf(later), source = sourceId ? facts[sourceId] : undefined;
    if (!source?.projection || !later.projection) continue;
    const family = workflowFamily(facts, later.run.workflowRunId, areaRunIds);
    const ordinal = family.findIndex(value => value.run.workflowRunId === later.run.workflowRunId) + 1;
    const produced = new Set(later.projection.nodes.flatMap(node => node.artifacts.map(value => refKey(value.artifactRef))));
    for (const path of later.projection.affectedInstancePaths) {
      const key = pathKey(path), before = source.projection.nodes.find(node => pathKey(node.instancePath) === key);
      const after = later.projection.nodes.find(node => pathKey(node.instancePath) === key);
      for (const evidence of before?.artifacts ?? []) {
        const k = refKey(evidence.artifactRef);
        if (produced.has(k)) continue;
        result.set(k, { runId: later.run.workflowRunId, sourceRunId: source.run.workflowRunId, instancePath: [...path], pending: after?.stale ?? true, ordinal });
      }
    }
  }
  return result;
}

/** The newest run of a workflow in this area, which the layer view of that workflow reflects. */
export function latestRunOf(facts: Record<string, WorkflowRunFacts>, workflowId: string, areaRunIds: readonly string[]): WorkflowRunFacts | undefined {
  const known = new Set(areaRunIds);
  return Object.values(facts).filter(value => value.run.snapshot.workflowId === workflowId && known.has(value.run.workflowRunId))
    .sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt) || b.run.workflowRunId.localeCompare(a.run.workflowRunId))[0];
}

/** One step (or every step under a subworkflow instance) of the layer's latest run, summarised for its card. */
export function layerNodeState(view: WorkflowRunView | undefined, instancePath: readonly string[]): { stale: number; limited: number; total: number; status?: string; reasons: string[] } | undefined {
  if (!view) return undefined;
  const prefix = pathKey(instancePath).slice(0, -1);
  const rows = view.nodes.filter(node => node.key === pathKey(instancePath) || node.key.startsWith(prefix + ','));
  if (!rows.length) return undefined;
  const exact = rows.length === 1 && rows[0]!.key === pathKey(instancePath) ? rows[0] : undefined;
  return {
    stale: rows.filter(node => node.stale).length, limited: rows.filter(node => !node.runnable).length, total: rows.length,
    ...(exact?.stepStatus ? { status: exact.stepStatus } : {}),
    reasons: [...new Set(rows.flatMap(node => node.staleReasons))],
  };
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parseJson } from '@aimo/contracts';
import type { OperationOrCode, TargetAddress, JsonValue } from '@aimo/contracts';
import type { Artifacts } from './artifacts.js';
import type { ExecutionRecord, RunRecord } from './records.js';
import type { Store } from './store.js';
import { fail } from './store.js';
import { continuationChain, isNonvisualDiagnostic } from './continuation-evidence.js';
import { visualTargetKey } from './visual-workflow.js';
import { readFileSync } from 'node:fs';
import { hasDetailTransferBaseline, type DetailTransferReceipt } from './detail-transfer-validation.js';

/**
 * Whether the task asks to carry existing details onto other geometry, which arms the pre-write baseline gate and the
 * completion proof. Deliberately recall-first: a false positive costs one read-only baseline capture, and an empty
 * target document or an explicitly excluded region no longer blocks (the guard reports "not applicable" / "excluded"),
 * while a false negative lets a transfer overwrite protected source objects unchecked. Covered phrasings:
 * transfer/reuse/copy/adapt/replicate/duplicate/propagate + facade/detail/component/block, "apply … detail(s)", and
 * 复制/复用/迁移/应用/复刻/套用 with 细节/立面/构件/block. "Apply a material to the facade" stays out: `apply` alone
 * needs a detail. Non-visual diagnostics never arm the guard.
 */
export function requiresDetailTransferQuality(intent: string): boolean {
  return !isNonvisualDiagnostic(intent) && /(?:(?:复制|复用|迁移|应用|复刻|套用).{0,100}(?:细节|立面|构件|block)|(?:细节|立面|构件|block).{0,100}(?:复制|复用|迁移|应用|复刻|套用)|(?:transfer|reuse|copy|adapt|replicate|duplicate|propagate).{0,100}(?:facade|detail|component|block)|\bapply\b.{0,100}\bdetails?\b)/is.test(intent);
}
export function detailTransferContext(store: Store, artifacts: Artifacts, record: RunRecord, target: TargetAddress) {
  const chain = continuationChain(store.all<RunRecord>('run'), record);
  const ids = new Set(chain.map(r => r.run.runId));
  const executions = store.all<ExecutionRecord>('execution').filter(e => ids.has(e.submit.runId)
    && e.submit.projectId === record.projectId && e.submit.conversationId === record.run.conversationId
    // A GH write that can bake into this Rhino document belongs to its evidence as much as a direct Rhino write.
    && (visualTargetKey(e.submit.target) === visualTargetKey(target) || !!e.writesRhinoDocument && visualTargetKey(e.writesRhinoDocument) === visualTargetKey(target)));
  const readReport = (e: ExecutionRecord): DetailTransferReceipt | undefined => {
    const ref = e.result?.report?.dataArtifactRef;
    if (!ref) return;
    try {
      const artifact = artifacts.get(ref);
      if (artifact.sourceExecutionId !== e.submit.executionId || artifact.projectId !== record.projectId || artifact.size > 8 * 1024 * 1024 || artifact.availability !== 'available') return;
      const raw = parseJson<Record<string, unknown>>(readFileSync(artifacts.path(ref), 'utf8'), { maxBytes: 8 * 1024 * 1024, maxStringLength: 262144 });
      const reports = raw.Reports ?? raw.reports;
      const values = Array.isArray(reports) ? reports : [raw];
      if (values.length !== 1) return; // Only a direct trusted operation, never arbitrary/sequence output.
      const report = values[0] as Record<string, unknown>;
      if (report.Success === false || report.success === false || raw.Ok === false) return;
      const payload = report.Payload ?? report.payload;
      return { sourceExecutionId: artifact.sourceExecutionId, projectId: artifact.projectId, payload };
    } catch { return; }
  };
  return { required: requiresDetailTransferQuality(chain[0]?.run.frozenInput.intent ?? record.run.frozenInput.intent), executions, readReport };
}

/** Resolve immutable baseline evidence server-side: the model passes one execution ID,
 * not thousands of fingerprints back through its context and output budget. */
export function expandDetailTransferBaseline(store: Store, artifacts: Artifacts, record: RunRecord, call: OperationOrCode, target: TargetAddress): void {
  if (call.kind !== 'operation' || call.name !== 'verify_detail_transfer' || call.version !== '1.0.0') return;
  const baselineId = call.parameters.BaselineExecutionId;
  if (baselineId === undefined || baselineId === null || baselineId === '') return;
  if (typeof baselineId !== 'string') fail(400, 'detail_transfer_baseline_invalid', 'validation', 'BaselineExecutionId must name the earlier trusted baseline execution.');
  const context = detailTransferContext(store, artifacts, record, target);
  const execution = context.executions.find(e => e.submit.executionId === baselineId);
  const baselineCall = execution?.submit.operationOrCode;
  const baseline = execution && baselineCall?.kind === 'operation' && baselineCall.name === 'verify_detail_transfer' && baselineCall.version === '1.0.0'
    && execution.result?.snapshot.outcome === 'succeeded' && execution.result.snapshot.resultCompleteness === 'complete'
    && ['router_response', 'router_query'].includes(execution.result.sourceEvidence) ? context.readReport(execution)?.payload as Record<string, unknown> | undefined : undefined;
  if (!execution || !hasDetailTransferBaseline([execution], context.readReport) || context.executions.slice(0, context.executions.indexOf(execution)).some(e => e.mutatesRhino === true || !!e.writesRhinoDocument)) fail(409, 'detail_transfer_baseline_invalid', 'validation', 'Baseline must be complete trusted evidence captured before the first modeling write.');
  if (!baseline || baseline.Kind !== 'detail_transfer_quality' || baseline.WholeDocumentBaseline !== true || !Array.isArray(baseline.ProtectedObjects) || !baseline.ProtectedObjects.length) fail(409, 'detail_transfer_baseline_invalid', 'validation', 'Use a complete trusted baseline from this task and target.');
  for (const name of ['ProtectedObjects', 'ExpectedCoverage', 'AllowedVisibilityChanges'] as const) {
    if (call.parameters[name] !== undefined) fail(400, 'detail_transfer_baseline_conflict', 'validation', 'BaselineExecutionId replaces ProtectedObjects, ExpectedCoverage and AllowedVisibilityChanges; do not override frozen evidence.');
    call.parameters[name] = (baseline[name] ?? []) as JsonValue;
  }
}

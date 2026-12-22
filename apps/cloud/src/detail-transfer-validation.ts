// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionRecord } from './records.js';

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : undefined;
const field = (value: ObjectValue, name: string): unknown => value[name] ?? value[name[0]!.toLowerCase() + name.slice(1)];
export interface DetailTransferReceipt { sourceExecutionId: string; projectId: string; payload: unknown }
export interface DetailTransferValidationInput {
  required: boolean;
  /** Authoritative chronological executions for this task and document, including failed/unknown writes. */
  executions: ExecutionRecord[];
  /** Reads only the execution result's dataArtifactRef through the authorized artifact store. */
  readReport: (execution: ExecutionRecord) => DetailTransferReceipt | undefined;
}
/** A coverage key the final verification excluded with a stated reason (spec: "excluded with a reason"). */
export interface DetailTransferExclusion { coverageKey: string; reason: string }
/**
 * `notApplicable`: the pre-write whole-document baseline found nothing to protect (an empty target document), so the
 * guard records "not applicable" instead of blocking. `excluded`: accepted explicit skips, reported, never a failure.
 */
export interface DetailTransferValidation { passed: boolean; reason?: string; verificationExecutionId?: string; notApplicable?: boolean; excluded?: DetailTransferExclusion[] }
const harmless = new Set(['prepare_viewport', 'gh_prepare_preview', 'save_document', 'save_document_as', 'capture_viewport', 'verify_detail_transfer']);
function mutates(execution: ExecutionRecord): boolean {
  const call = execution.submit.operationOrCode;
  if ((execution as ExecutionRecord & { viewPreparation?: boolean }).viewPreparation === true) return false;
  if (call.kind === 'operation' && harmless.has(call.name)) return false;
  if (execution.readOnlySteps?.length === (call.kind === 'sequence' ? call.steps.length : 1)) return false;
  // A Grasshopper write that can bake into the bound Rhino document mutates that document just like a Rhino write.
  return execution.mutatesRhino !== false || !!execution.writesRhinoDocument;
}
/** A whole-document baseline that found no pre-existing objects: nothing to protect, so the guard does not apply. */
function emptyDocumentBaseline(value: ObjectValue): boolean {
  const objects = field(value, 'ProtectedObjects');
  return field(value, 'WholeDocumentBaseline') === true && Array.isArray(objects) && objects.length === 0;
}
/**
 * Explicit exclusions accepted on the Cloud side. The native verifier reports every `SkippedCoverage` key as
 * `coverage_skipped:<key>` (and, lacking a mapping, `coverage_unresolved:<key>`), so its `Passed` alone can never
 * reach the spec's "excluded with a reason" state. A key is accepted as excluded only when the call recorded a
 * non-empty reason for it, it is one of the frozen expected keys and nothing mapped it. Every other failure —
 * notably any protected-object change — still fails the proof, so an exclusion cannot cover protected objects.
 */
function acceptedExclusions(execution: ExecutionRecord, value: ObjectValue, expected: unknown[]): { excluded: DetailTransferExclusion[]; remaining: unknown[] } | undefined {
  const call = execution.submit.operationOrCode;
  const parameters = call.kind === 'operation' ? object(call.parameters) : undefined;
  const skipped = parameters ? field(parameters, 'SkippedCoverage') : undefined;
  const reasons = execution.skippedCoverageReasons ?? {};
  const failures = field(value, 'Failures'), completed = field(value, 'CompletedCoverage'), mappings = field(value, 'Mappings');
  if (!Array.isArray(failures)) return;
  const excluded: DetailTransferExclusion[] = [];
  for (const key of Array.isArray(skipped) ? skipped : []) {
    const reason = typeof key === 'string' ? reasons[key]?.trim() : undefined;
    if (typeof key !== 'string' || !reason || !expected.includes(key) || Array.isArray(completed) && completed.includes(key)
      || Array.isArray(mappings) && mappings.some(item => { const entry = object(item); return !!entry && field(entry, 'CoverageKey') === key; })) return;
    excluded.push({ coverageKey: key, reason: reason.slice(0, 512) });
  }
  const keys = new Set(excluded.map(item => item.coverageKey));
  const everyKeyExcluded = expected.length > 0 && expected.every(key => typeof key === 'string' && keys.has(key));
  const remaining = failures.filter(failure => {
    if (typeof failure !== 'string') return true;
    const match = /^coverage_(?:skipped|unresolved):(.*)$/s.exec(failure);
    if (match && keys.has(match[1]!)) return false;
    // With every region excluded there is nothing left to map; protection checks still ran on every baseline object.
    return !(failure === 'mappings_missing' && everyKeyExcluded);
  });
  return { excluded, remaining };
}
function report(execution: ExecutionRecord, read: DetailTransferValidationInput['readReport']): ObjectValue | undefined {
  const call = execution.submit.operationOrCode;
  if (call.kind !== 'operation' || call.name !== 'verify_detail_transfer' || call.version !== '1.0.0' || execution.result?.snapshot.outcome !== 'succeeded' || execution.result.snapshot.resultCompleteness !== 'complete' || !['router_response', 'router_query'].includes(execution.result.sourceEvidence)) return;
  const receipt = read(execution);
  if (!receipt || receipt.sourceExecutionId !== execution.submit.executionId || receipt.projectId !== execution.submit.projectId) return;
  const value = object(receipt.payload);
  if (value && field(value, 'Kind') === 'detail_transfer_quality' && field(value, 'Version') === '1.0.0') return value;
}
function fingerprints(value: unknown): Map<string, string> | undefined {
  if (!Array.isArray(value) || !value.length) return;
  const result = new Map<string, string>();
  for (const item of value) {
    const entry = object(item); if (!entry) return;
    const id = field(entry, 'ObjectId'), hash = field(entry, 'Fingerprint');
    if (typeof id !== 'string' || typeof hash !== 'string' || !/^[A-Fa-f0-9]{64}$/.test(hash) || result.has(id)) return;
    result.set(id, hash);
  }
  return result;
}
export function evaluateDetailTransferValidation(input: DetailTransferValidationInput): DetailTransferValidation {
  if (!input.required) return { passed: true };
  const writes = input.executions.map((e, i) => mutates(e) ? i : -1).filter(i => i >= 0);
  if (!writes.length) return { passed: false, reason: 'detail_transfer_mutation_missing' };
  const firstWrite = writes[0]!, lastWrite = writes[writes.length - 1]!;
  const baselines = input.executions.slice(0, firstWrite).map(e => report(e, input.readReport)).filter((r): r is ObjectValue => !!r && field(r, 'WholeDocumentBaseline') === true);
  const baselineReport = baselines[baselines.length - 1];
  if (baselineReport && emptyDocumentBaseline(baselineReport)) return { passed: true, notApplicable: true, reason: 'detail_transfer_not_applicable_empty_document' };
  const baselineCoverage = baselineReport && field(baselineReport, 'ExpectedCoverage');
  const baseline = baselines.length ? fingerprints(field(baselines[baselines.length - 1]!, 'ProtectedObjects')) : undefined;
  if (!baseline || !Array.isArray(baselineCoverage) || !baselineCoverage.length) return { passed: false, reason: 'detail_transfer_baseline_missing' };
  for (const execution of input.executions.slice(lastWrite + 1).reverse()) {
    const value = report(execution, input.readReport); if (!value) continue;
    if (field(value, 'Units') !== field(baselineReport!, 'Units') || field(value, 'Tolerance') !== field(baselineReport!, 'Tolerance')) return { passed: false, reason: 'detail_transfer_document_settings_changed' };
    const failures = field(value, 'Failures');
    const exclusions = Array.isArray(baselineCoverage) ? acceptedExclusions(execution, value, baselineCoverage) : undefined;
    const clean = field(value, 'Passed') === true && Array.isArray(failures) && !failures.length;
    if (!clean && (!exclusions?.excluded.length || exclusions.remaining.length)) return { passed: false, reason: 'detail_transfer_quality_failed' };
    const excluded = clean ? [] : exclusions!.excluded;
    const call = execution.submit.operationOrCode;
    if (call.kind !== 'operation') continue;
    const parameters = object(call.parameters); if (!parameters) continue;
    const allowedVisibility = field(parameters, 'AllowedVisibilityChanges') ?? [];
    const baselineVisibility = field(baselineReport!, 'AllowedVisibilityChanges') ?? [];
    if (!Array.isArray(allowedVisibility) || !Array.isArray(baselineVisibility) || allowedVisibility.length !== baselineVisibility.length || allowedVisibility.some(id => !baselineVisibility.includes(id))) return { passed: false, reason: 'detail_transfer_protection_policy_changed' };
    const protectedObjects = fingerprints(field(parameters, 'ProtectedObjects'));
    if (!protectedObjects || protectedObjects.size !== baseline.size || [...baseline].some(([id, hash]) => protectedObjects.get(id) !== hash)) return { passed: false, reason: 'detail_transfer_protection_incomplete' };
    const expected = field(parameters, 'ExpectedCoverage'), completed = field(value, 'CompletedCoverage'), mappings = field(value, 'Mappings');
    const skipped = new Set(excluded.map(item => item.coverageKey));
    if (!Array.isArray(expected) || expected.length !== baselineCoverage.length || baselineCoverage.some(key => !expected.includes(key)) || !expected.length || expected.some(x => typeof x !== 'string' || !x.trim()) || new Set(expected).size !== expected.length || !Array.isArray(completed) || expected.some(key => !completed.includes(key) && !skipped.has(key as string)) || !Array.isArray(mappings) || !mappings.length && skipped.size !== expected.length) return { passed: false, reason: 'detail_transfer_coverage_incomplete' };
    return { passed: true, verificationExecutionId: execution.submit.executionId, ...(excluded.length ? { excluded } : {}) };
  }
  return { passed: false, reason: 'detail_transfer_verification_missing_or_stale' };
}

/** Must run before the first geometry mutation, so missing pre-edit proof is recoverable. */
export function hasDetailTransferBaseline(executions: ExecutionRecord[], readReport: DetailTransferValidationInput['readReport']): boolean {
  const firstMutation = executions.findIndex(mutates);
  const before = firstMutation < 0 ? executions : executions.slice(0, firstMutation);
  return before.some(execution => {
    const value = report(execution, readReport);
    // An empty document has nothing to protect: its baseline is the proof that the guard does not apply.
    if (value && emptyDocumentBaseline(value)) return true;
    if (!value || field(value, 'WholeDocumentBaseline') !== true || !fingerprints(field(value, 'ProtectedObjects'))) return false;
    const coverage = field(value, 'ExpectedCoverage');
    return Array.isArray(coverage) && coverage.length > 0 && coverage.every(key => typeof key === 'string' && !!key.trim()) && new Set(coverage).size === coverage.length;
  });
}

/**
 * Model-facing `SkippedCoverage` accepts `{CoverageKey, Reason}` entries (or bare keys). The native verifier takes
 * keys only, so the call is normalized in place before dispatch and the reasons are returned for the execution
 * record; a bare key keeps no reason and therefore stays unresolved.
 */
export function normalizeSkippedCoverage(call: import('@aimo/contracts').OperationOrCode): Record<string, string> | undefined {
  if (call.kind !== 'operation' || call.name !== 'verify_detail_transfer') return undefined;
  const skipped = call.parameters.SkippedCoverage;
  if (!Array.isArray(skipped)) return undefined;
  const keys: string[] = [], reasons: Record<string, string> = {};
  for (const item of skipped) {
    const entry = object(item);
    const key = typeof item === 'string' ? item : entry ? field(entry, 'CoverageKey') : undefined;
    const reason = entry ? field(entry, 'Reason') : undefined;
    if (typeof key !== 'string') { keys.push(item as never); continue; }
    keys.push(key);
    if (typeof reason === 'string' && reason.trim()) reasons[key] = reason.trim().slice(0, 512);
  }
  call.parameters.SkippedCoverage = keys;
  return Object.keys(reasons).length ? reasons : undefined;
}

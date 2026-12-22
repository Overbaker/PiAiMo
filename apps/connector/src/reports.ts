// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts/executor';
import type { ReportSummary, TargetAddress, ExecutionSubmit, EffectSummary } from '@aimo/contracts/executor';
import type { ArtifactOutput } from './artifacts.js';
import { field } from './generated/router-client.js';
import { ConnectorFailure } from './errors.js';

export const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string => typeof value === 'string' ? value : '';
export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const localPath = /(?:[A-Za-z]:[\\/][^\s"'<>]*|\\\\[^\s"'<>]+|\/(?:home|root|tmp|var|Users|Windows|ProgramData|mnt|private|opt)\/[^\s"'<>]*)/g;

export function safeText(value: unknown, limit = 2048): string {
  return text(value).replace(localPath, '[local path]').replace(/(^|[\s("'=:])\/[A-Za-z0-9._~-]+(?:\/[^\s"'<>)]*)?/g, '$1[local path]').replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=]+/g, '[binary artifact]').replace(/[A-Za-z0-9+/]{512,}={0,2}/g, '[large encoded value]').slice(0, limit);
}
export function sanitizedJson(value: unknown, depth = 0): unknown {
  if (depth > 64) return '[depth limit]';
  if (Array.isArray(value)) return value.map(item => sanitizedJson(item, depth + 1));
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (/^(?:__proto__|prototype|constructor)$/i.test(key)) continue;
      if (/(?:path|base64)$/i.test(key)) { clean[key] = '[managed locally]'; continue; }
      clean[key] = sanitizedJson(item, depth + 1);
    }
    return clean;
  }
  if (typeof value === 'string') return safeText(value, 4 * 1024 * 1024);
  return value;
}
const outcomes: Record<string, ReportSummary['status']> = { Succeeded: 'succeeded', Failed: 'failed', Cancelled: 'cancelled', TimedOut: 'timed_out', InputRequired: 'input_required' };

export function observedTarget(submit: ExecutionSubmit, report: Record<string, unknown>): TargetAddress | null {
  const original = submit.target;
  if (original.kind === 'router_local') return null;
  const info = object(field(report, 'targetInfo') ?? field(report, 'target'));
  const metadata = structuredClone(original.kind === 'host_handle' ? original.metadata : original);
  if (metadata.targetKind === 'Grasshopper' && metadata.rhinoDocumentId && field(report, 'success') === true && field(info, 'rhinoDocumentId') !== metadata.rhinoDocumentId) throw new ConnectorFailure('reported_rhino_target_mismatch', 'Router did not verify the exact frozen Rhino output document.', 'execution');
  if (Object.keys(info).length === 0) return null;
  if ('kind' in metadata) { delete (metadata as Record<string, unknown>).kind; delete (metadata as Record<string, unknown>).deviceId; }
  const documentId = field(info, metadata.targetKind === 'Rhino' ? 'rhinoDocumentId' : 'documentId');
  const componentId = field(info, 'instanceId');
  if ('documentId' in metadata && documentId !== metadata.documentId) throw new ConnectorFailure('reported_target_mismatch', 'Router reported a document other than the frozen target.', 'execution');
  if ('componentId' in metadata && componentId !== metadata.componentId) throw new ConnectorFailure('reported_target_mismatch', 'Router reported a component other than the frozen target.', 'execution');
  const generation = field(info, 'targetGeneration');
  delete metadata.targetGeneration;
  if (Number.isSafeInteger(generation) && Number(generation) > 0) metadata.targetGeneration = Number(generation);
  const handle = text(field(report, 'targetHandle'));
  const result = handle
    ? { kind: 'host_handle', deviceId: original.deviceId, opaqueHandle: handle, metadata }
    : { kind: 'host_selector', deviceId: original.deviceId, ...metadata };
  return assertContract<TargetAddress>('TargetAddress', result);
}

/**
 * Host effect observation fields (AiMo.Common EffectSet, aimo-continuation-integrity D4). The host omits each one
 * when it did not observe it, so snapshot effects and older hosts keep the original six-field shape; a missing
 * field stays missing and is never filled with a default.
 */
const OBSERVED_EFFECT_KEYS = ['modifiedCount', 'modifiedIds', 'modifiedIdsTruncated', 'rolledBack', 'undoRecordComplete', 'observedKinds', 'unobservedKinds', 'countsReliable', 'attribution'] as const;

function effectsSummary(raw: unknown): EffectSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const normalized: Record<string, unknown> = {};
  for (const key of ['createdCount', 'deletedCount', 'createdIds', 'deletedIds', 'createdIdsTruncated', 'deletedIdsTruncated']) normalized[key] = field(raw, key);
  for (const key of OBSERVED_EFFECT_KEYS) {
    const value = field(raw, key);
    if (value !== undefined && value !== null) normalized[key] = value;
  }
  // Observed code runs keep a sample of IDs when truncated (EffectObservation.IdListCap);
  // the contract carries no IDs for a truncated list.
  for (const family of ['created', 'deleted'] as const) if (normalized[`${family}IdsTruncated`] === true) normalized[`${family}Ids`] = [];
  return assertContract<EffectSummary>('EffectSummary', normalized);
}

/** Object change kinds whose absence from observation makes the counts unreliable (AiMo.Common ObservedEffectKinds.Objects). */
const OBJECT_EFFECT_KINDS = new Set(['objects.add', 'objects.delete', 'objects.replace', 'objects.attributes']);

/**
 * Net accounting pairs events (an add and its rollback delete, a replace's delete and add), so one unobserved object
 * kind makes every count unreliable: not a fact, not a lower bound and never proof of zero.
 */
function effectWarnings(effects: EffectSummary | null): string[] {
  const unobserved = (effects?.unobservedKinds ?? []).filter(kind => OBJECT_EFFECT_KINDS.has(kind));
  if (effects?.countsReliable !== false && !unobserved.length) return [];
  return [`Document changes${unobserved.length ? ' of kind ' + unobserved.join(', ') : ''} could not be fully observed during this execution; the reported object counts are unreliable (not facts, not lower bounds, not proof that nothing changed).`];
}

type CaptureValidity = NonNullable<ReportSummary['captureValidity']>;
const CAPTURE_RANK: Record<CaptureValidity, number> = { valid: 0, unknown: 1, invalid_blank: 2 };

/**
 * Blank capture evidence (aimo-continuation-integrity 4.6). Every captured preview (an object carrying `pngBase64`)
 * is classified by its host as `captureValidity`; a capture without one (older host) is `unknown`. The report keeps
 * the worst classification so a blank image can never be presented as valid evidence.
 */
export function captureEvidence(raw: unknown): { validity: CaptureValidity; detectorVersion?: string; blank: number } | null {
  let validity: CaptureValidity | null = null;
  let detectorVersion: string | undefined;
  let blank = 0;
  const visit = (value: unknown, depth: number): void => {
    if (depth > 64 || !value || typeof value !== 'object') return;
    if (!Array.isArray(value)) {
      const png = field(value, 'pngBase64');
      if (typeof png === 'string' && png.length) {
        const reported = field(value, 'captureValidity');
        const current: CaptureValidity = reported === 'valid' || reported === 'invalid_blank' ? reported : 'unknown';
        if (current === 'invalid_blank') blank++;
        if (validity === null || CAPTURE_RANK[current] > CAPTURE_RANK[validity]) validity = current;
        const version = field(value, 'detectorVersion');
        if (!detectorVersion && typeof version === 'string' && /^[\x21-\x7e]{1,64}$/.test(version)) detectorVersion = version;
      }
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  };
  visit(raw, 0);
  if (validity === null) return null;
  return { validity, ...(detectorVersion ? { detectorVersion } : {}), blank };
}

function captureWarnings(capture: ReturnType<typeof captureEvidence>): string[] {
  if (!capture?.blank) return [];
  return [`${capture.blank === 1 ? 'A captured preview is' : `${capture.blank} captured previews are`} blank (background only${capture.detectorVersion ? ', detector ' + capture.detectorVersion : ''}). A blank image is acquisition evidence, not a design result: it cannot pass a visual review. Frame or prepare the view and capture again.`];
}

export function reportSummary(submit: ExecutionSubmit, raw: Record<string, unknown>, aggregate = false): ReportSummary {
  const nested = object(field(raw, 'report'));
  const failedStep = aggregate && submit.operationOrCode.kind === 'sequence'
    ? object(array(field(raw, 'reports')).find(report => field(report, 'success') === false)) : {};
  const source = aggregate && Object.keys(nested).length ? nested : Object.keys(failedStep).length ? failedStep : raw;
  const rawStatus = text(field(source, 'status'));
  let status = outcomes[rawStatus];
  if (aggregate) {
    const ok = field(raw, 'ok');
    if (typeof ok !== 'boolean') throw new ConnectorFailure('invalid_router_response', 'Router aggregate result has no authoritative outcome.', 'execution');
    const code = text(field(raw, 'errorCode'));
    status = ok ? 'succeeded' : code === 'ExecutionCancelled' ? 'cancelled' : code === 'ExecutionTimedOut' || code === 'RequestExpired' ? 'timed_out' : 'failed';
    if (!ok && !code && !text(field(raw, 'errorDetail')) && field(failedStep, 'status') === 'InputRequired') {
      // Sequence preserves the first failed step's empty-code InputRequired terminal.
      reportSummary(submit, failedStep);
      status = 'input_required';
    }
    if (ok && (code || text(field(raw, 'errorDetail')) || Object.keys(failedStep).length || (rawStatus && rawStatus !== 'Succeeded'))) throw new ConnectorFailure('invalid_router_response', 'Router aggregate success contradicts its step report or error.', 'execution');
  }
  if (!status) throw new ConnectorFailure('invalid_router_response', 'Router response does not contain a terminal report.', 'execution');
  if (!aggregate && field(source, 'success') !== (status === 'succeeded')) throw new ConnectorFailure('invalid_router_response', 'Router success flag disagrees with its terminal status.', 'execution');
  if (!aggregate && (status === 'succeeded' || status === 'input_required') && (text(field(source, 'errorCode')) || text(field(source, 'errorDetail')))) throw new ConnectorFailure('invalid_router_response', 'Router non-fault terminal contains contradictory error details.', 'execution');
  const code = status === 'succeeded' || status === 'input_required' ? '' : text(field(raw, 'errorCode') || field(source, 'errorCode'));
  if (code === '' && status !== 'succeeded' && status !== 'input_required') throw new ConnectorFailure('invalid_router_response', 'Router fault terminal has no stable source code.', 'execution');
  const phase = text(field(source, 'compilationPhase'));
  if (!aggregate && !['None', 'Parsing', 'Compiling', 'Succeeded', 'Failed'].includes(phase)) throw new ConnectorFailure('invalid_router_response', 'Router report has an unsupported compilation phase.', 'execution');
  const compileSucceeded = field(source, 'compileSucceeded');
  const effects = field(source, 'effects');
  // The v3 serializer emits both fields, including explicit false/null. Missing
  // or malformed values cannot prove that compilation stopped before a write.
  if (!aggregate && typeof compileSucceeded !== 'boolean') throw new ConnectorFailure('invalid_router_response', 'Router report has no authoritative compilation result.', 'execution');
  if (!aggregate && effects !== null && (typeof effects !== 'object' || Array.isArray(effects))) throw new ConnectorFailure('invalid_router_response', 'Router report has no authoritative document effects.', 'execution');
  const compilationPhase = ['None', 'Parsing', 'Compiling', 'Succeeded', 'Failed'].includes(phase) ? phase as ReportSummary['compilation']['phase'] : 'None';
  const effectSummary = aggregate ? null : effectsSummary(effects);
  const capture = captureEvidence(raw);
  return assertContract<ReportSummary>('ReportSummary', {
    success: status === 'succeeded', status, code,
    ...(aggregate && submit.operationOrCode.kind === 'sequence' && Number.isSafeInteger(field(raw, 'failedStepIndex')) && Number(field(raw, 'failedStepIndex')) >= 0 && Number(field(raw, 'failedStepIndex')) < submit.operationOrCode.steps.length ? { failedStepIndex: Number(field(raw, 'failedStepIndex')) } : {}),
    summary: safeText(field(source, 'summary') || field(raw, 'errorDetail') || field(source, 'errorDetail') || (status === 'succeeded' ? 'Router execution completed.' : 'Router execution ended.'), 8192),
    compilation: { phase: compilationPhase, succeeded: compileSucceeded === true, diagnostics: array(field(source, 'compileDiagnostics')).map(item => safeText(item)).filter(Boolean).slice(0, 128) },
    effects: effectSummary,
    target: observedTarget(submit, source),
    // Evidence warnings go first so the 128-entry bound never drops them.
    warnings: [...captureWarnings(capture), ...effectWarnings(effectSummary), ...array(field(source, 'warnings')).map(item => safeText(item)).filter(Boolean)].slice(0, 128),
    ...(capture ? { captureValidity: capture.validity, ...(capture.detectorVersion ? { captureDetectorVersion: capture.detectorVersion } : {}) } : {}),
  });
}

/** Knowing an outcome does not prove that all typed response data was received. */
export function resultBodyComplete(submit: ExecutionSubmit, raw: Record<string, unknown>): boolean {
  const call = submit.operationOrCode;
  const hasReport = (value: unknown): boolean => {
    try { reportSummary(submit, object(value)); return true; }
    catch { return false; }
  };
  if (call.kind === 'compose' && field(raw, 'ok') === true) {
    if (!text(field(raw, 'code')) && !text(field(raw, 'outputPath'))) return false;
    if (call.action === 'ComponentApply') {
      if (!hasReport(field(raw, 'report'))) return false;
      if (array(call.spec.wires).length && !hasReport(field(raw, 'wireApplyReport'))) return false;
    }
  }
  if (call.kind === 'sequence') {
    const reports = field(raw, 'reports');
    if (!Array.isArray(reports) || reports.length > call.steps.length || !reports.every(hasReport)) return false;
    const failedIndex = field(raw, 'failedStepIndex');
    if (field(raw, 'completedSteps') !== reports.filter(report => field(report, 'success') === true).length || !Number.isSafeInteger(failedIndex)) return false;
    const index = Number(failedIndex);
    if (index < -1 || index >= call.steps.length) return false;
    if (field(raw, 'ok') === true) return reports.length === call.steps.length && field(raw, 'completedSteps') === call.steps.length && index === -1;
    if (index === -1) return reports.length === 0; // Validation failed before the first step.
    // Every step before the first failure must have produced its successful report.
    if (reports.length < index || reports.slice(0, index).some(report => field(report, 'success') !== true)) return false;
    if (call.onFailure === 'Abort') {
      // SequenceFailure can omit the failing step's report, but never its earlier prefix.
      if (reports.length > index + 1 || (reports.length === index + 1 && field(reports[index], 'success') !== false)) return false;
    }
  }
  return true;
}

/** Full typed values stay local; deliver redacted structured data and extracted previews separately. */
export function outputArtifacts(raw: Record<string, unknown>, aggregate: boolean): ArtifactOutput[] {
  const outputs: ArtifactOutput[] = [];
  const seen = new Set<string>();
  const visit = (value: unknown, path: string, depth: number): void => {
    if (depth > 64 || !value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const keyPath = path + '/' + key;
      if (/^pngBase64$/i.test(key) && typeof child === 'string' && child.length) {
        if (child.length > 12 * 1024 * 1024 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(child)) throw new ConnectorFailure('invalid_preview', 'Router preview is not a bounded PNG encoding.', 'execution');
        const bytes = Buffer.from(child, 'base64');
        if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new ConnectorFailure('invalid_preview', 'Router preview does not have a PNG signature.', 'execution');
        if (!seen.has(child)) { outputs.push({ key: keyPath, name: 'preview-' + outputs.length + '.png', mediaType: 'image/png', kind: 'image', bytes, preview: true }); seen.add(child); }
      } else visit(child, keyPath, depth + 1);
    }
  };
  visit(raw, '', 0);
  const payload = aggregate ? raw : field(raw, 'payload');
  if (payload !== null && payload !== undefined) outputs.push({ key: 'structured-result', name: 'result.json', mediaType: 'application/json', kind: 'json', bytes: Buffer.from(JSON.stringify(sanitizedJson(payload)), 'utf8') });
  const resultText = text(field(raw, 'resultText'));
  const rawPrints = field(raw, 'prints');
  const lines = Array.isArray(rawPrints) ? rawPrints.filter((line): line is string => typeof line === 'string') : [];
  const prints = lines.slice(0, 128).map(line => safeText(line, 512));
  if (!aggregate && (resultText || prints.length)) outputs.push({ key: 'script-result', name: 'script-result.json', mediaType: 'application/json', kind: 'json', bytes: Buffer.from(JSON.stringify({ resultType: safeText(field(raw, 'resultType')), result: safeText(resultText, 4 * 1024 * 1024), ...(prints.length ? { prints, printsTruncated: lines.length > 128 || lines.some(line => line.length > 512) } : {}) })) });
  const code = text(field(raw, 'code'));
  if (aggregate && code) outputs.push({ key: 'composed-code', name: 'component.cs', mediaType: 'text/plain', kind: 'code', bytes: Buffer.from(safeText(code, 4 * 1024 * 1024), 'utf8') });
  return outputs;
}

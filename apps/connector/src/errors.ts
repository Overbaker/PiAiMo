// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { ContractValidationError, schemas } from '@aimo/contracts/executor';
import type { ApiError, ConnectorFailureCause, ConnectorFailureStage } from '@aimo/contracts/executor';

export class ConnectorFailure extends Error {
  /**
   * The cloud's own `traceId` when this failure was caused by a cloud response.
   *
   * The Connector's `traceId` identifies this layer's record; it says nothing about why the
   * service refused. Telling an operator to "inspect service diagnostics" without the service's
   * own trace is a dead end (2026-09-14 execution dd9cee85 failed with HTTP 500 twice and left
   * no way to cross the boundary).
   */
  serviceTraceId?: string;
  constructor(readonly code: string, message: string, readonly category: ApiError['category'] = 'validation', serviceTraceId?: string) {
    super(message);
    this.name = 'ConnectorFailure';
    if (serviceTraceId) this.serviceTraceId = serviceTraceId;
  }
}
/** Renders a cloud trace for a diagnostic message; empty when the service gave none. */
export const serviceTrace = (traceId: string | undefined): string => (traceId ? `, service trace ${traceId}` : '');

/**
 * Diagnostics are curated, never raw host exception messages or local file paths.
 *
 * Execution errors also carry the failing stage, a stable cause class, whether a send to the
 * Router was attempted, and a summary built only from allowlisted facts (never message text),
 * so the Cloud can explain a failure without reading this device (2026-09-24 execution
 * 8c8d19f0 only said "inspect its local diagnostic record"). Callers persist
 * `connectorDiagnostic` under the returned `traceId` before publishing it, and project these
 * fields away for a Cloud that did not advertise `connectorDiagnostics`.
 */
export function publicError(error: unknown, executionId?: string, context: FailureContext = {}): ApiError {
  const known = error instanceof ConnectorFailure;
  const stage = context.stage ?? failureStage(error);
  const cause = failureCause(error);
  return {
    code: known ? error.code : 'connector_failure',
    category: known ? error.category : 'execution',
    message: known ? error.message : 'Connector could not complete this request; inspect its local diagnostic record.',
    retryPolicy: known && error.category === 'validation' ? 'never' : 'reconcile_first',
    traceId: randomUUID(),
    ...(executionId ? { details: {
      executionId, sourceLayer: 'connector' as const,
      ...(stage ? { stage } : {}), cause, dispatched: context.dispatched ?? false, summary: failureSummary(error, stage, cause),
    } } : {}),
  };
}

/**
 * Where an execution failed. The prepare stages come first; `admission` precedes preparation,
 * `dispatch` is the single Router send, and the rest happen after the Router answered.
 */
export type FailureStage = ConnectorFailureStage;
/** Stable classes of the underlying failure; a `ConnectorFailure` code stays in `ApiError.code`. */
export type FailureCause = ConnectorFailureCause;
export const SUMMARY_LIMIT = 512;
/** The error-diagnostic version this Connector emits when the Cloud advertises it. */
export const DIAGNOSTICS_VERSION = 1;
const diagnosticDetailKeys = ['stage', 'cause', 'dispatched', 'summary'] as const;

// The thrown error keeps its identity (callers still see the same ConnectorFailure or
// Router error); the stage lives beside it. A tag, once set on an object, is never replaced.
const stages = new WeakMap<object, FailureStage>();
const safeString = (value: unknown): string => { try { return String(value); } catch { return '[unprintable]'; } };
const isObject = (value: unknown): value is object => value !== null && (typeof value === 'object' || typeof value === 'function');
/** Tags an escaping error with the stage it escaped from and returns it unchanged. */
export function atStage<T>(error: T, stage: FailureStage): T | Error {
  const target = isObject(error) ? error : new Error(safeString(error));
  if (!stages.has(target)) stages.set(target, stage);
  return target as T | Error;
}
const CHAIN_LIMIT = 8;
/** The error followed by its `cause`s: bounded and cycle-safe. */
function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = []; const seen = new Set<unknown>();
  for (let current = error; current !== undefined && current !== null && chain.length < CHAIN_LIMIT && !seen.has(current); current = isObject(current) ? (current as { cause?: unknown }).cause : undefined) {
    seen.add(current); chain.push(current);
  }
  return chain;
}
/** The innermost recorded stage along the cause chain. */
export function failureStage(error: unknown): FailureStage | undefined {
  let stage: FailureStage | undefined;
  for (const item of causeChain(error)) if (isObject(item)) stage = stages.get(item) ?? stage;
  return stage;
}

const networkCodes = new Set(['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED']);
const property = (value: unknown, key: string): unknown => isObject(value) ? (value as Record<string, unknown>)[key] : undefined;
const stringProperty = (value: unknown, key: string): string => { const found = property(value, key); return typeof found === 'string' ? found : ''; };
const nameOf = (value: unknown): string => value instanceof Error ? value.name : stringProperty(value, 'name');
const isRouterError = (value: unknown): boolean => nameOf(value) === 'RouterError';
function classify(item: unknown): FailureCause | undefined {
  const name = nameOf(item); const code = stringProperty(item, 'code');
  if (item instanceof ConnectorFailure) return undefined;
  if (name === 'ContractValidationError') return 'contract_violation';
  if (code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return 'invalid_encoding';
  if (networkCodes.has(code) || (name === 'TypeError' && /^fetch failed$/i.test(stringProperty(item, 'message')))) return 'network';
  if (name === 'SyntaxError') return 'malformed_data';
  if (/^E[A-Z]+$/.test(code)) return 'filesystem';
  return undefined;
}
/**
 * Classifies the underlying failure through wrappers: a Router refusal anywhere stays a Router
 * refusal, a timeout or abort anywhere wins, then the outermost classifiable cause. A
 * ConnectorFailure with nothing classifiable beneath it is the Connector's own refusal.
 */
export function failureCause(error: unknown): FailureCause {
  const chain = causeChain(error);
  if (chain.some(isRouterError)) return 'router_refusal';
  const names = chain.map(nameOf); const codes = chain.map(item => stringProperty(item, 'code'));
  if (names.includes('TimeoutError') || codes.some(code => code === 'ETIMEDOUT' || /^UND_ERR_[A-Z_]*TIMEOUT$/.test(code))) return 'timeout';
  if (names.includes('AbortError') || codes.includes('ABORT_ERR')) return 'aborted';
  for (const item of chain) { const cause = classify(item); if (cause) return cause; }
  return chain.some(item => item instanceof ConnectorFailure) ? 'connector_refusal' : 'unexpected';
}

const knownClasses = new Set(['ConnectorFailure', 'RouterError', 'ContractValidationError', 'DOMException']);
/** One allowlisted token per chain link: class name, refusal or errno code, HTTP status. */
function fact(item: unknown): string {
  const raw = nameOf(item);
  const name = knownClasses.has(raw) || /^[A-Za-z]{1,40}Error$/.test(raw) ? raw : isObject(item) ? 'Error' : 'NonError';
  const code = stringProperty(item, 'code');
  const codes: string[] = [];
  if ((item instanceof ConnectorFailure || isRouterError(item)) && /^[A-Za-z_]{1,64}$/.test(code)) codes.push(code);
  else if (/^E[A-Z0-9_]{2,20}$/.test(code)) codes.push(code);
  const status = property(item, 'status') ?? property(item, 'statusCode');
  if (Number.isInteger(status) && Number(status) >= 100 && Number(status) <= 599) codes.push('HTTP ' + String(status));
  return codes.length ? `${name}(${codes.join(', ')})` : name;
}
// Schema property names and validator rules are public facts; instance values,
// arbitrary property names, exception messages and stacks are not.
const validationFields = new Set(Object.values(schemas).flatMap(schema => 'properties' in schema ? Object.keys(schema.properties) : []));
const validationMessages = new Set([
  'Effect counts and truncation markers disagree.', 'Public reports must redact local paths and inline binary data.',
  'Execution snapshot outcome must match the authoritative report.', 'Router response evidence requires a sanitized report.',
  'JSON exceeds the message byte limit.', 'JSON structural limit exceeded.', 'JSON string exceeds its limit.',
  'Unpaired Unicode surrogate.', 'Value is not JSON data.', 'Cyclic JSON data.', 'Reserved JSON object key.',
  'JSON object must have a plain prototype.', 'JSON object has symbol keys.', 'JSON object has an accessor.',
  'Router response does not contain a terminal report.', 'Router success flag disagrees with its terminal status.',
  'Router report has no authoritative compilation result.', 'Router report has an unsupported compilation phase.',
  'Router response frame does not belong to the original request.', 'Router response does not belong to the original local run.',
  'Router fault terminal has no stable source code.', 'Router non-fault terminal contains contradictory error details.',
  'Router report has invalid authoritative error fields.',
]);
function validationFacts(error: unknown): string[] {
  const facts: string[] = [];
  for (const item of causeChain(error)) {
    const message = stringProperty(item, 'message');
    if (validationMessages.has(message)) facts.push(message);
    if (!(item instanceof ContractValidationError)) continue;
    if (/^Invalid [A-Za-z0-9]+\.$/.test(message) && Object.hasOwn(schemas, message.slice(8, -1))) facts.push(message);
    // The parser's offset is useful and contains no instance data.
    if (/^(?:JSON structural limit exceeded|JSON string exceeds its limit|Unpaired Unicode surrogate) At JSON offset \d+\.$/.test(message)) facts.push(message);
    for (const issue of item.issues.slice(0, 4)) {
      const match = /^(\/\S*) (must .+)$/.exec(issue);
      if (!match) continue;
      const path = match[1]!.split('/').map(segment => segment === '' || /^\d{1,6}$/.test(segment) || validationFields.has(segment) ? segment : '[field]').join('/');
      const rule = match[2]!;
      // Only fixed AJV templates; patterns, enum values and required property
      // text can embed arbitrary data and are deliberately generalized.
      const safeRule = /^(?:must (?:NOT have (?:more|fewer) than \d+ (?:items|characters)|be (?:string|number|integer|boolean|object|array|null)|match format "(?:uuid|date-time)"|NOT have duplicate items(?: \(items ## \d+ and \d+ are identical\))?))$/.test(rule)
        ? rule : rule.startsWith('must match pattern') ? 'must match the schema pattern'
        : rule.startsWith('must have required property') ? 'must have a required property'
        : rule === 'must NOT have additional properties' ? rule : 'must satisfy the schema rule';
      facts.push(`${path.slice(0, 96)} ${safeRule}`);
    }
  }
  return [...new Set(facts)].slice(0, 4);
}
/** Public summary from allowlisted facts, including bounded validation paths/rules. */
export function failureSummary(error: unknown, stage: FailureStage | undefined, cause: FailureCause): string {
  const validation = validationFacts(error);
  const summary = `stage=${stage ?? 'unknown'}; cause=${cause}; chain=${causeChain(error).map(fact).join(' > ')}` + (validation.length ? '; validation=' + validation.join('; ') : '');
  return summary.length > SUMMARY_LIMIT ? summary.slice(0, SUMMARY_LIMIT - 1) + '…' : summary;
}

/** Removes the negotiated diagnostic fields from an error for a Cloud that did not advertise them. */
export function withoutDiagnostics(error: ApiError): ApiError {
  if (!error.details || !diagnosticDetailKeys.some(key => key in error.details!)) return error;
  const details = { ...error.details };
  for (const key of diagnosticDetailKeys) delete details[key];
  return { ...error, details };
}
/** Applies `withoutDiagnostics` to every error position of a Connector-to-Cloud payload. */
export function projectDiagnostics<T>(payload: T, supported: boolean): T {
  if (supported || !isObject(payload)) return payload;
  const value = payload as Record<string, unknown>;
  let result: Record<string, unknown> = value;
  const replace = (key: string, next: unknown) => { if (next !== value[key]) result = { ...result, [key]: next }; };
  if (isObject(value.error)) replace('error', withoutDiagnostics(value.error as ApiError));
  if (isObject(value.snapshot)) replace('snapshot', projectDiagnostics(value.snapshot, false));
  if (Array.isArray(value.unsettledExecutions)) replace('unsettledExecutions', value.unsettledExecutions.map(item => projectDiagnostics(item, false)));
  return result as T;
}

export interface FailureContext { stage?: FailureStage; dispatched?: boolean }
/**
 * The unredacted local record behind a public error. It is persisted in the owner-only
 * journal under the same `traceId` before that `traceId` leaves the Connector.
 */
export interface ConnectorDiagnostic {
  traceId: string;
  executionId?: string;
  recordedAt: string;
  lastRecordedAt?: string;
  occurrences?: number;
  stage?: FailureStage;
  cause: FailureCause;
  dispatched: boolean;
  code: string;
  summary: string;
  chain: { name: string; code?: string; message: string; stack?: string }[];
}
const bounded = (value: string | undefined, limit: number): string | undefined => value === undefined ? undefined : value.length > limit ? value.slice(0, limit) + '…' : value;
export function connectorDiagnostic(error: unknown, published: ApiError, context: FailureContext = {}): ConnectorDiagnostic {
  const stage = context.stage ?? failureStage(error);
  const cause = failureCause(error);
  return {
    traceId: published.traceId,
    ...(published.details?.executionId ? { executionId: published.details.executionId } : {}),
    recordedAt: new Date().toISOString(),
    ...(stage ? { stage } : {}),
    cause,
    dispatched: context.dispatched ?? false,
    code: published.code,
    summary: failureSummary(error, stage, cause),
    chain: causeChain(error).map(item => {
      const code = stringProperty(item, 'code');
      const stack = item instanceof Error ? bounded(item.stack, 16_384) : undefined;
      return { name: nameOf(item) || typeof item, ...(code ? { code } : {}), message: bounded(item instanceof Error ? item.message : safeString(item), 8_192)!, ...(stack ? { stack } : {}) };
    }),
  };
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Shared H1–H7 handoff conformance (task 1.3). Providers and consumers run the same fixed cases
 * through `checkConformance`: schema validation first, then the acceptance/terminal meaning of the
 * message. The meaning is what "收件即成功"-style violations corrupt even when a shape is valid,
 * so it is checked by the same code on both sides instead of by per-component assertions.
 *
 * Pure and dependency-free apart from the generated validators: usable from Node and browsers.
 */
import { assertContract } from './validate.js';
import type { SchemaName } from './validate.js';

export type HandoffLayer = 'product_run' | 'receipt' | 'cancel_ack' | 'execution' | 'delivery' | 'artifact' | 'event' | 'target' | 'request' | 'other';
export type HostEvidence = 'none' | 'not_dispatched' | 'router_response' | 'router_query' | 'unresolved';

/** What a message means for acceptance and termination, independent of how it is encoded. */
export interface HandoffSemantics {
  layer: HandoffLayer;
  /** The receiving side durably accepted the thing named by the message. */
  accepted: boolean;
  /** The message states a final fact for its layer (run outcome, execution outcome). */
  terminal: boolean;
  /** Product or execution outcome; null while not terminal or when the layer has none. */
  outcome: string | null;
  /** Where an execution fact came from; `none` for layers without host evidence. */
  hostEvidence: HostEvidence;
  /** Execution result body completeness, or artifact availability. */
  complete: boolean | null;
}

export class ConformanceViolation extends Error {
  constructor(readonly sample: string, detail: string) { super(`${sample}: ${detail}`); this.name = 'ConformanceViolation'; }
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};

function execution(snapshot: Json, evidence: HostEvidence): HandoffSemantics {
  const state = snapshot.dispatchState;
  const terminal = state === 'terminal' || state === 'suppressed';
  const outcome = typeof snapshot.outcome === 'string' && snapshot.outcome !== 'unknown' ? snapshot.outcome : null;
  return { layer: 'execution', accepted: true, terminal: terminal && outcome !== null, outcome, hostEvidence: evidence, complete: snapshot.resultCompleteness === 'complete' ? true : snapshot.resultCompleteness === 'incomplete' ? false : null };
}

/** Classifies an already schema-valid value. Unknown schemas are `other` and never terminal. */
export function handoffSemantics(schema: string, value: unknown): HandoffSemantics {
  const v = object(value);
  const none = (layer: HandoffLayer, accepted = true): HandoffSemantics => ({ layer, accepted, terminal: false, outcome: null, hostEvidence: 'none', complete: null });
  switch (schema) {
    case 'RunReceipt': case 'Run':
      return { layer: 'product_run', accepted: true, terminal: v.phase === 'terminal', outcome: typeof v.outcome === 'string' ? v.outcome : null, hostEvidence: 'none', complete: null };
    case 'ExecutionReceived': return none('receipt');
    case 'ExecutionCancelAck': return none('cancel_ack');
    case 'ResultStored': return none('delivery');
    case 'ExecutionSnapshot': return execution(v, 'none');
    case 'ExecutionResult': {
      const semantics = execution(object(v.snapshot), (v.sourceEvidence as HostEvidence) ?? 'none');
      return semantics;
    }
    case 'Artifact': return { layer: 'artifact', accepted: v.availability === 'available', terminal: false, outcome: null, hostEvidence: 'none', complete: v.availability === 'available' };
    case 'TargetAddress': return none('target');
    case 'ExecutionSubmit': case 'RunIntent': case 'UploadRequest': return none('request', false);
    case 'ProductEvent': {
      if (v.type === 'run.finished') return { ...handoffSemantics('RunReceipt', v.payload), layer: 'event' };
      return { ...none('event'), accepted: true };
    }
    case 'DeviceEnvelope': {
      const payload = v.payload;
      switch (v.kind) {
        case 'execution.received': return handoffSemantics('ExecutionReceived', payload);
        case 'execution.cancelAck': return handoffSemantics('ExecutionCancelAck', payload);
        case 'execution.snapshot': return handoffSemantics('ExecutionSnapshot', payload);
        case 'execution.result': return handoffSemantics('ExecutionResult', payload);
        case 'result.stored': return handoffSemantics('ResultStored', payload);
        case 'execution.submit': return handoffSemantics('ExecutionSubmit', payload);
        default: return none('other');
      }
    }
    default: return none('other');
  }
}

/**
 * Meaning rules that hold for every message, whatever the case expects. A shape-valid message that
 * breaks one is a conformance failure on the side that produced (or accepted) it.
 */
export function semanticViolations(schema: string, value: unknown, semantics = handoffSemantics(schema, value)): string[] {
  const problems: string[] = [];
  const result = schema === 'ExecutionResult' ? object(value) : schema === 'DeviceEnvelope' && object(value).kind === 'execution.result' ? object(object(value).payload) : null;
  if (semantics.layer === 'execution' && semantics.outcome === 'succeeded') {
    if (semantics.hostEvidence !== 'router_response' && semantics.hostEvidence !== 'router_query') problems.push(`a succeeded execution needs Router evidence, not '${semantics.hostEvidence}' (a receipt or refusal is never host success)`);
    if (result && (!result.report || object(result.report).status !== 'succeeded')) problems.push('a succeeded execution needs a succeeded report');
  }
  if (semantics.layer === 'execution' && semantics.hostEvidence === 'not_dispatched' && semantics.outcome !== null && !['failed', 'timed_out', 'cancelled'].includes(semantics.outcome)) problems.push(`an undispatched execution cannot end '${semantics.outcome}'`);
  if ((semantics.layer === 'receipt' || semantics.layer === 'cancel_ack' || semantics.layer === 'delivery') && (semantics.terminal || semantics.outcome !== null)) problems.push(`a ${semantics.layer} is never a terminal fact`);
  return problems;
}

/** A fixed conformance case: a named sample value and the meaning both sides must agree on. */
export interface ConformanceCase { name: string; sample: string; schema: string; value?: unknown; fixture?: string; expect: Partial<HandoffSemantics> }

/**
 * Validates `value` as `schema`, then checks the fixed expectation and the universal meaning rules.
 * Throws ConformanceViolation naming the sample; returns the observed semantics otherwise.
 */
export function checkConformance(sample: string, schema: string, value: unknown, expect: Partial<HandoffSemantics> = {}): HandoffSemantics {
  try { assertContract(schema as SchemaName, value); }
  catch (error) { throw new ConformanceViolation(sample, `does not parse as ${schema}: ${(error as Error).message}`); }
  const semantics = handoffSemantics(schema, value);
  for (const [key, expected] of Object.entries(expect)) {
    const actual = semantics[key as keyof HandoffSemantics];
    if (actual !== expected) throw new ConformanceViolation(sample, `${key} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
  const problems = semanticViolations(schema, value, semantics);
  if (problems.length) throw new ConformanceViolation(sample, problems.join('; '));
  return semantics;
}

/**
 * Checks the ordered messages one provider sent for one execution: each message individually, and
 * that no terminal host outcome precedes the first sign that the Router was actually asked.
 */
export function checkExecutionStream(sample: string, envelopes: readonly unknown[]): HandoffSemantics[] {
  let dispatched = false;
  return envelopes.map(envelope => {
    const semantics = checkConformance(sample, 'DeviceEnvelope', envelope);
    const kind = object(envelope).kind;
    const payload = object(object(envelope).payload);
    const snapshot = kind === 'execution.result' ? object(payload.snapshot) : kind === 'execution.snapshot' ? payload : {};
    if (['dispatch_intent', 'observed_running'].includes(String(snapshot.dispatchState))) dispatched = true;
    if (semantics.terminal && (semantics.hostEvidence === 'router_response' || semantics.hostEvidence === 'router_query') && !dispatched) throw new ConformanceViolation(sample, 'a Router-evidenced terminal arrived before any dispatch was observed');
    return semantics;
  });
}

/** RFC 7386 JSON merge patch, used by the fixed violation cases. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return structuredClone(patch);
  const base: Json = target && typeof target === 'object' && !Array.isArray(target) ? structuredClone(target as Json) : {};
  for (const [key, value] of Object.entries(patch as Json)) {
    if (value === null) delete base[key]; else base[key] = mergePatch(base[key], value);
  }
  return base;
}

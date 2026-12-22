// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { digest, Store } from '../store.js';

/**
 * Seam for the `aimo-typed-decision-gates` change.
 *
 * That change owns `decisions/jev.ts` with `decide(gate, state, options) → {option, confidence, latencyMs, fallback}`.
 * When no port is injected every gate returns its declared fallback. The guard below applies the
 * same rules again regardless of what the port claims, so a port that answers late, out of the list or with a
 * malformed confidence can never authorize a non-fallback result.
 */
/** `budget` was removed on 2026-09-24 together with token limits; `worker_stop` decides recovery of an unexpectedly stopped worker. */
export type DecisionGateName = 'worker_stop' | 'routing' | 'link_purpose' | 'scope_review';
export interface DecisionAnswer { option: unknown; confidence?: unknown; latencyMs?: number; fallback?: boolean; reason?: string; model?: string; }
export type DecisionPort = (gate: DecisionGateName, state: Record<string, unknown>, options: readonly string[]) => Promise<DecisionAnswer>;
export interface GateSettings { threshold: number; timeoutMs: number; }
/** The fast-tier parent gate needed a 4 s bound in production; choice gates share that bound. */
export const DEFAULT_GATE_SETTINGS: GateSettings = { threshold: 0.85, timeoutMs: 4_000 };
/** A port may carry its configured per-gate settings; `consultGate` then uses them instead of the defaults. */
export type ConfiguredDecisionPort = DecisionPort & { settings?: (gate: DecisionGateName) => GateSettings };
export const gateSettings = (port: DecisionPort | undefined, gate: DecisionGateName): GateSettings => (port as ConfiguredDecisionPort | undefined)?.settings?.(gate) ?? DEFAULT_GATE_SETTINGS;
export interface GateOutcome<O extends string = string> {
  gate: DecisionGateName; option: O; confidence: number | null; latencyMs: number; fallback: boolean;
  model?: string;
  /** Why the fallback was used; absent when the model's answer was applied. */
  reason?: GateFallbackReason;
  inputDigest: string; at: string;
}
export type GateFallbackReason = 'gate_unavailable' | 'gate_failed' | 'timeout' | 'invalid_option' | 'low_confidence' | 'port_fallback';
const fallbackReasons: ReadonlySet<string> = new Set<GateFallbackReason>(['gate_unavailable', 'gate_failed', 'timeout', 'invalid_option', 'low_confidence', 'port_fallback']);

/**
 * The acceptance rule shared by `consultGate` and any port: only a listed option with a finite confidence in [0, 1]
 * at or above the threshold is applied. Anything else names the reason the fallback is used.
 */
export function judgeAnswer(answer: Pick<DecisionAnswer, 'option' | 'confidence' | 'fallback' | 'reason'>, options: readonly string[], threshold: number): { option: string | null; confidence: number | null; reason?: GateFallbackReason } {
  const confidence = typeof answer.confidence === 'number' && Number.isFinite(answer.confidence) && answer.confidence >= 0 && answer.confidence <= 1 ? answer.confidence : null;
  if (answer.fallback) return { option: null, confidence, reason: typeof answer.reason === 'string' && fallbackReasons.has(answer.reason) ? answer.reason as GateFallbackReason : 'port_fallback' };
  if (typeof answer.option !== 'string' || !options.includes(answer.option)) return { option: null, confidence, reason: 'invalid_option' };
  if (confidence === null || confidence < threshold) return { option: null, confidence, reason: 'low_confidence' };
  return { option: answer.option, confidence };
}

export async function consultGate<O extends string>(port: DecisionPort | undefined, gate: DecisionGateName, state: Record<string, unknown>, options: readonly O[], fallback: O, settings: GateSettings = gateSettings(port, gate)): Promise<GateOutcome<O>> {
  const started = Date.now(), inputDigest = digest({ gate, state, options });
  const result = (option: O, confidence: number | null, reason?: GateOutcome['reason']): GateOutcome<O> =>
    ({ gate, option, confidence, latencyMs: Date.now() - started, fallback: !!reason, ...(reason ? { reason } : {}), inputDigest, at: new Date().toISOString() });
  if (!port) return result(fallback, null, 'gate_unavailable');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A response arriving after the timeout is discarded: the race settles once and the late value is never read.
    const answer = await Promise.race([
      port(gate, state, options),
      new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), settings.timeoutMs); timer.unref?.(); }),
    ]);
    if (answer === 'timeout') return result(fallback, null, 'timeout');
    const judged = judgeAnswer(answer, options, settings.threshold);
    const outcome = judged.reason ? result(fallback, judged.confidence, judged.reason) : result(judged.option as O, judged.confidence);
    return { ...outcome, ...(typeof answer.model === 'string' && answer.model ? { model: answer.model } : {}) };
  } catch { return result(fallback, null, 'gate_failed'); }
  finally { if (timer) clearTimeout(timer); }
}

/**
 * Apply a gate at most once per `key`. The persisted outcome, not the call, is the idempotency record: a replay,
 * a restart or a duplicate event returns what was recorded and never consults the gate again.
 */
export async function onceGate<O extends string>(store: Store, runId: string, gate: DecisionGateName, key: string, consult: () => Promise<GateOutcome<O>>): Promise<GateOutcome<O>> {
  const id = runId + ':' + gate + ':' + key;
  const prior = store.get<GateOutcome<O> & { runId: string; key: string }>('decision_gate_call', id);
  if (prior) return prior;
  const outcome = await consult();
  return store.transaction(() => {
    const raced = store.get<GateOutcome<O> & { runId: string; key: string }>('decision_gate_call', id);
    if (raced) return raced;
    store.put('decision_gate_call', id, { ...outcome, runId, key });
    return outcome;
  });
}

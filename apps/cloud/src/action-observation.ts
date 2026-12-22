// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { DiscoveryResult, TargetAddress } from '@aimo/contracts';
import { digest } from './store.js';
import { targetIdentity } from './working-set.js';

/**
 * One task action shares one routing observation (harness-orchestration 6.5; task-alignment 7.1/7.2).
 *
 * The latest observation of a run's focused target made for an action — a tool-surface refresh, an explicit
 * `aimo_discover` of that target, or an execution's own pre-dispatch discovery — is kept together with the basis it
 * was made under. A later tool-surface refresh may stand on it instead of a new device query only while every part
 * of that basis still holds:
 *
 * - identity: the same focused target (exact address);
 * - epoch: the same authenticated device connection;
 * - working set: the same confirmed working-set revision (a revoked or changed grant never rides on an old view);
 * - catalog: the device's latest recorded catalog hash is still the one observed;
 * - content: the device's latest recorded view of the focused target (availability and generation) is unchanged;
 * - freshness: within the reuse window, unless the refresh follows a call with no host effect at all.
 *
 * Reuse only feeds the model tool surface. Authorization and the final target-generation check never depend on it:
 * every execution re-observes its own target before dispatch.
 */
export const ACTION_OBSERVATION_MS = 30_000;

/** Why the tool surface is refreshed, and whether the last action observation may stand in for a new query. */
export interface SurfaceRefresh {
  reason: string;
  reusable: boolean;
  /**
   * The call could not change anything on the device (plan, skill, artifact, knowledge or worker bookkeeping):
   * the reuse window does not apply, the remaining basis still does.
   */
  hostIndependent?: boolean;
}

export interface ActionObservationBasis { target: string; epoch: string | null; workingSetRevision: number; catalogHash: string | null; content: string }
export interface ActionObservation extends ActionObservationBasis { observedAt: number; source: 'surface' | 'discover' | 'execution'; observation: DiscoveryResult }
export type ObservationInvalidation = 'not_reusable' | 'none' | 'target_changed' | 'epoch_changed' | 'working_set_changed' | 'catalog_changed' | 'content_changed' | 'expired';
export type ReuseDecision = { reusable: true; action: ActionObservation; ageMs: number; reason: string } | { reusable: false; invalidation: ObservationInvalidation };

/** The observed state of the focused target that a surface depends on: availability and generation, never names. */
export function targetContent(observation: DiscoveryResult, target: TargetAddress): string {
  if (target.kind === 'router_local') return digest(['router_local', observation.capabilities.routerStatus]);
  const identity = targetIdentity(target);
  const entries = observation.targets.targets.filter(entry => targetIdentity(entry.target) === identity).map(entry => {
    const metadata = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : undefined;
    return [entry.availability, metadata?.targetGeneration ?? null];
  });
  return digest(entries.map(entry => canonicalJson(entry)).sort());
}

const catalogHash = (observation: DiscoveryResult): string | null =>
  observation.capabilities.completeness === 'unknown' || !observation.capabilities.observedAt ? null : observation.capabilities.catalogHash;

export function actionObservation(target: TargetAddress, epoch: string | undefined, workingSetRevision: number, observation: DiscoveryResult, source: ActionObservation['source'], observedAt = Date.now()): ActionObservation {
  return { target: canonicalJson(target), epoch: epoch ?? null, workingSetRevision, catalogHash: catalogHash(observation), content: targetContent(observation, target), observedAt, source, observation: structuredClone(observation) };
}

/**
 * Decide whether `action` may stand in for a new device query. `latest` is the device's most recent recorded
 * observation (any caller's); a catalog or target view that moved since the action observation invalidates it.
 */
export function reuseActionObservation(action: ActionObservation | undefined, refresh: SurfaceRefresh | undefined,
  current: { target: TargetAddress; epoch: string | undefined; workingSetRevision: number; latest?: DiscoveryResult }, nowMs = Date.now()): ReuseDecision {
  if (!refresh?.reason.trim() || !refresh.reusable || !action) return { reusable: false, invalidation: refresh?.reusable ? 'none' : 'not_reusable' };
  if (action.target !== canonicalJson(current.target)) return { reusable: false, invalidation: 'target_changed' };
  if (action.epoch !== (current.epoch ?? null)) return { reusable: false, invalidation: 'epoch_changed' };
  if (action.workingSetRevision !== current.workingSetRevision) return { reusable: false, invalidation: 'working_set_changed' };
  if (current.latest) {
    const latestCatalog = catalogHash(current.latest);
    if (latestCatalog !== null && latestCatalog !== action.catalogHash) return { reusable: false, invalidation: 'catalog_changed' };
    if (current.latest.targets.completeness === 'complete' && targetContent(current.latest, current.target) !== action.content) return { reusable: false, invalidation: 'content_changed' };
  }
  const ageMs = Math.max(0, nowMs - action.observedAt);
  if (!refresh.hostIndependent && ageMs >= ACTION_OBSERVATION_MS) return { reusable: false, invalidation: 'expired' };
  return { reusable: true, action, ageMs, reason: refresh.reason + ':' + action.source + '-observation' };
}

/** Tools that never reach a device: refreshing after them needs no fresh host view. */
const HOST_INDEPENDENT = new Set(['todo', 'aimo_read_skill', 'aimo_read_artifact', 'aimo_create_code', 'aimo_create_program', 'aimo_create_visual', 'aimo_knowledge', 'aimo_memory',
  'aimo_delegate', 'aimo_subagent_results', 'aimo_subagent_control', 'aimo_package_review', 'aimo_complete']);
/** Calls that open, close, create, save or associate documents change the target set. */
const LIFECYCLE = /(^|_)(new|open|close|save|create)_?(document|definition|exact)|document_as|associate/;

/**
 * The refresh after one model tool call, with a concrete reason (7.2). The post-execution refresh reuses the
 * execution's own pre-dispatch observation when the result is terminal and complete (the effect is known); a failed
 * tool, a scope change, a document lifecycle call or an execution whose effect is unknown observes the device again.
 */
export function surfaceRefreshAfter(name: string, args: Record<string, unknown>, failed: boolean, output?: unknown): SurfaceRefresh {
  if (failed) return { reason: 'after:' + name + ':error', reusable: false };
  if (name === 'aimo_working_set') return { reason: 'after:aimo_working_set:scope', reusable: false };
  if (name === 'aimo_request_input') return { reason: 'after:aimo_request_input:user-turn', reusable: false };
  if (name === 'aimo_execute' || name === 'aimo_run_code') {
    const call = args.operationOrCode as { kind?: string; name?: string; steps?: Array<{ kind?: string; name?: string }> } | undefined;
    const names = call?.kind === 'sequence' ? (call.steps ?? []).map(step => step.name ?? '') : [call?.name ?? ''];
    if (args.managedOutput !== undefined || names.some(value => LIFECYCLE.test(value))) return { reason: 'after:' + name + ':document-lifecycle', reusable: false };
    const snapshot = (output as { snapshot?: { dispatchState?: string; outcome?: string; resultCompleteness?: string } } | undefined)?.snapshot;
    if (!snapshot || snapshot.dispatchState !== 'terminal' || !['succeeded', 'failed'].includes(snapshot.outcome ?? '') || snapshot.resultCompleteness !== 'complete')
      return { reason: 'after:' + name + ':unknown-effect', reusable: false };
    return { reason: 'after:' + name, reusable: true };
  }
  return { reason: 'after:' + name, reusable: true, ...(HOST_INDEPENDENT.has(name) ? { hostIndependent: true } : {}) };
}

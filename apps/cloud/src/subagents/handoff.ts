// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TaskRecord } from '@aimo/agent-orchestrator';
import { TRANSPORT_RESUME_LIMIT, transportResumeDelay } from '@aimo/agent-orchestrator';
import type { TransportFailure } from '@aimo/agent-orchestrator';
import { steerBody, steerDeliveries } from '@aimo/agent-orchestrator/pi';
import type { TransportObservation } from '@aimo/agent-orchestrator/pi';
import { Store, now } from '../store.js';
import { prefixValues } from './policy-projection.js';

/**
 * Delivery facts of parent steering, recorded next to the task's own steering list.
 *
 * The orchestrator persists each steer on the task and Pi delivers it at the worker's next tool boundary. What is
 * recorded here is the order (`seq`, 1-based position in `TaskRecord.steering`) and the three moments that make a
 * delivery delay measurable: queued, the boundary it was delivered at, and consumed (the first model request that
 * carried it). Delivery is matched by the marker token chosen at enqueue (`markedSteer`), never by text.
 * Consumption is recorded once; a steer the stopped worker never consumed is carried to its recovery task once,
 * under a new token, and marked with where it went.
 */
export interface SteerDeliveryRecord {
  runId: string; taskId: string; steerId: string; seq: number;
  source: 'control' | 'delegate' | 'review' | 'carried';
  /** Marker token of the enqueued message; absent on steers sent without a marker, which are never matched. */
  token?: string;
  queuedAt: string; boundaryAt?: string | null; consumedAt?: string;
  carriedFrom?: { taskId: string; steerId: string }; carriedTo?: string;
}
const STEER = 'worker_steer';
const steerKey = (taskId: string, seq: number) => taskId + ':' + String(seq).padStart(6, '0');

/** Record the steer the orchestrator just appended to `task` (the last entry of its steering list). */
export function recordSteer(store: Store, task: TaskRecord, source: SteerDeliveryRecord['source'], token: string, carriedFrom?: SteerDeliveryRecord['carriedFrom']): SteerDeliveryRecord | undefined {
  const seq = task.steering.length, item = task.steering[seq - 1];
  if (!item) return undefined;
  const key = steerKey(task.id, seq), prior = store.get<SteerDeliveryRecord>(STEER, key);
  if (prior) return prior;
  const value: SteerDeliveryRecord = { runId: task.scope.runId, taskId: task.id, steerId: item.id, seq, source, token, queuedAt: new Date(item.at).toISOString(), ...(carriedFrom ? { carriedFrom } : {}) };
  store.put(STEER, key, value);
  return value;
}
export function taskSteers(store: Store, taskId: string): SteerDeliveryRecord[] {
  return prefixValues<SteerDeliveryRecord>(store, STEER, taskId + ':').filter(value => value.taskId === taskId).sort((a, b) => a.seq - b.seq);
}
/** Mark the steers an outgoing request carries as consumed, matched by their enqueue tokens. */
export function markSteersConsumed(store: Store, task: TaskRecord, messages: readonly { role: string; content: unknown; timestamp?: number }[]): void {
  const pending = taskSteers(store, task.id).filter((value): value is SteerDeliveryRecord & { token: string } => !value.consumedAt && !!value.token);
  if (!pending.length) return;
  const deliveries = steerDeliveries(messages, pending.map(value => ({ steerId: value.steerId, seq: value.seq, token: value.token })));
  if (!deliveries.length) return;
  store.transaction(() => {
    for (const delivery of deliveries) {
      const key = steerKey(task.id, delivery.seq), prior = store.get<SteerDeliveryRecord>(STEER, key);
      if (!prior || prior.consumedAt || prior.steerId !== delivery.steerId) continue;
      store.put(STEER, key, { ...prior, boundaryAt: delivery.boundaryAt === null ? null : new Date(delivery.boundaryAt).toISOString(), consumedAt: now() } satisfies SteerDeliveryRecord);
    }
  });
}

/**
 * Transport resumes of one work package: at most two, shared by every worker of the package, persisted so a
 * restart never resets the count. A reservation is committed before its delay starts.
 */
export interface PackageTransport { runId: string; workPackageId: string; resumes: { at: string; taskId: string; attempt: number; code: string; delayMs: number; retryAt: string; key?: string }[] }
const TRANSPORT = 'work_package_transport';
export function packageTransport(store: Store, runId: string, workPackageId: string): PackageTransport {
  return store.get<PackageTransport>(TRANSPORT, runId + ':' + workPackageId) ?? { runId, workPackageId, resumes: [] };
}
/**
 * Reserve one resume. With a `key` the reservation is idempotent: the same key returns the same reservation (and
 * the same `retryAt`) across repeated or concurrent calls and restarts, and never takes a second unit.
 */
export function reserveTransportResume(store: Store, runId: string, workPackageId: string, taskId: string, failure: TransportFailure, key?: string): { attempt: number; delayMs: number; retryAt: string } | undefined {
  if (failure.class !== 'transient') return undefined;
  return store.transaction(() => {
    const value = packageTransport(store, runId, workPackageId);
    const prior = key ? value.resumes.find(entry => entry.key === key) : undefined;
    if (prior) return { attempt: prior.attempt, delayMs: prior.delayMs, retryAt: prior.retryAt };
    const attempt = value.resumes.length + 1, delayMs = transportResumeDelay(attempt, failure.retryAfterMs);
    if (delayMs === undefined) return undefined;
    const at = Date.now(), retryAt = new Date(at + delayMs).toISOString();
    value.resumes.push({ at: new Date(at).toISOString(), taskId, attempt, code: failure.code, delayMs, retryAt, ...(key ? { key } : {}) });
    store.put(TRANSPORT, runId + ':' + workPackageId, value);
    return { attempt, delayMs, retryAt };
  });
}
/** Whether a keyed reservation exists or one could still be taken; reads only. */
export function transportResumeAvailable(store: Store, runId: string, workPackageId: string, key: string): boolean {
  const value = packageTransport(store, runId, workPackageId);
  return value.resumes.some(entry => entry.key === key) || value.resumes.length < TRANSPORT_RESUME_LIMIT;
}
/** Return a keyed reservation that was never used (its recovery was not submitted). */
export function releaseTransportResume(store: Store, runId: string, workPackageId: string, key: string): void {
  store.transaction(() => {
    const value = packageTransport(store, runId, workPackageId), kept = value.resumes.filter(entry => entry.key !== key);
    if (kept.length === value.resumes.length) return;
    // Attempts stay numbered by position so later delays follow the schedule.
    store.put(TRANSPORT, runId + ':' + workPackageId, { ...value, resumes: kept.map((entry, index) => ({ ...entry, attempt: index + 1 })) });
  });
}
/** The last failed model request of a task; the stop path reads it to keep transport recovery within the bound. */
export interface TaskTransportFailure extends TransportObservation { taskId: string; at: string }
export function recordTransportFailure(store: Store, taskId: string, observation: TransportObservation): void {
  store.put('worker_transport_failure', taskId, { ...observation, taskId, at: now() } satisfies TaskTransportFailure);
}
export function transportFailure(store: Store, taskId: string): TaskTransportFailure | undefined {
  return store.get<TaskTransportFailure>('worker_transport_failure', taskId);
}
/**
 * Steers a stopped task still owes its recovery, in order. A resumed session already holds every steer it consumed;
 * a fresh session holds none, so it receives them all. Steers already carried elsewhere are never sent twice.
 */
export function steersToCarry(store: Store, task: TaskRecord, option: 'resume' | 'retry_fresh'): { steerId: string; seq: number; message: string }[] {
  const records = new Map(taskSteers(store, task.id).map(value => [value.seq, value]));
  return task.steering.map((item, index) => ({ steerId: item.id, seq: index + 1, message: steerBody(item.message) }))
    .filter(item => { const record = records.get(item.seq); return !record?.carriedTo && (option === 'retry_fresh' || !record?.consumedAt); });
}
export function markSteerCarried(store: Store, task: TaskRecord, seq: number, recoveryTaskId: string): void {
  const item = task.steering[seq - 1]; if (!item) return;
  const key = steerKey(task.id, seq);
  const prior: SteerDeliveryRecord = store.get<SteerDeliveryRecord>(STEER, key) ?? { runId: task.scope.runId, taskId: task.id, steerId: item.id, seq, source: 'control', queuedAt: new Date(item.at).toISOString() };
  store.put(STEER, key, { ...prior, carriedTo: recoveryTaskId } satisfies SteerDeliveryRecord);
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Reservation } from './documents.js';

export type WorkerLimits = { concurrent: number; perRun: number; perPrincipal: number; perProvider: number; queued: number; perRunQueued: number; queueTimeoutMs?: number; taskTimeoutMs?: number };
export const defaultLimits: WorkerLimits = { concurrent: 16, perRun: 4, perPrincipal: 8, perProvider: 8, queued: 256, perRunQueued: 32 };
export function workerLimits(value: Partial<WorkerLimits> = {}, handoffIntegrityAccepted = false): WorkerLimits {
  for (const [key, count] of Object.entries(value)) if (!(key in defaultLimits || ['queueTimeoutMs', 'taskTimeoutMs'].includes(key)) || !Number.isSafeInteger(count) || count < 1) throw new Error('worker_limits_invalid');
  return { ...defaultLimits, ...(handoffIntegrityAccepted ? { perRun: 6 } : {}), ...value };
}
export function runningSlot(entries: readonly Reservation[], entry: Reservation, limits: WorkerLimits): boolean {
  const running = entries.filter(value => value.state === 'running');
  return running.length < limits.concurrent && running.filter(value => value.run === entry.run).length < limits.perRun
    && running.filter(value => value.principal === entry.principal).length < limits.perPrincipal
    && running.filter(value => value.provider === entry.provider).length < limits.perProvider;
}
export function queuedSlot(entries: readonly Reservation[], entry: Reservation, limits: WorkerLimits): boolean {
  const queued = entries.filter(value => value.state === 'queued');
  return queued.length < limits.queued && queued.filter(value => value.run === entry.run).length < limits.perRunQueued;
}

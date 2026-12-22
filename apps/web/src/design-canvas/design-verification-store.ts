// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignVerificationProjection } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';

export interface VerificationView { projection?: DesignVerificationProjection; refreshing: boolean; error?: string; reconciled: boolean }
/** One read per workspace, shared by cards, basis and presentation. No host/model operations. */
export class DesignVerificationStore {
  state: VerificationView = { refreshing: false, reconciled: false };
  private listeners = new Set<() => void>();
  private pending?: Promise<void>;
  private again = false;
  private disposed = false;
  private active = true;
  private abort?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private api: ApiClient, readonly projectId: string, readonly directionId?: string) {}
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): VerificationView => this.state;
  private publish(patch: Partial<VerificationView>): void { if (!this.disposed) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); } }
  setActive(active: boolean): void { this.active = active; }
  invalidate(): void { this.publish({ reconciled: false }); void this.refresh(); }
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.pending) { this.again = true; return this.pending; }
    this.abort = new AbortController();
    this.publish({ refreshing: true });
    this.pending = this.api.request<DesignVerificationProjection>('getDesignVerification', { params: { id: this.projectId }, ...(this.directionId ? { query: { directionId: this.directionId } } : {}), signal: this.abort.signal }).then(projection => {
      if (projection.scope.projectId !== this.projectId || projection.scope.directionId !== this.directionId) throw new Error('设计依据范围不一致');
      this.publish({ projection: expireLiveObservations(projection), error: undefined, reconciled: !this.again });
    }).catch(error => { this.publish({ error: error instanceof Error ? error.message : '设计依据读取失败', reconciled: false }); }).finally(() => {
      this.pending = undefined; this.publish({ refreshing: false });
      if (this.again && !this.disposed) { this.again = false; void this.refresh(); }
      else this.scheduleExpiry();
    });
    return this.pending;
  }
  private scheduleExpiry(): void {
    clearTimeout(this.timer);
    const expiries = this.state.projection?.evaluations.flatMap(value => value.freshUntil ? [Date.parse(value.freshUntil)] : []).filter(value => Number.isFinite(value) && value > Date.now()) ?? [];
    if (expiries.length) this.timer = setTimeout(() => { this.publish({ projection: this.state.projection && expireLiveObservations(this.state.projection), reconciled: false }); if (this.active) void this.refresh(); else this.scheduleExpiry(); }, Math.min(...expiries) - Date.now() + 1);
  }
  dispose(): void { this.disposed = true; this.abort?.abort(); clearTimeout(this.timer); this.listeners.clear(); }
}

/** Expired live observations cannot keep a screen labelled current while reconciliation is pending. */
export function currentVerificationReady(view: VerificationView, now = Date.now()): boolean {
  const projection = view.projection;
  return view.reconciled && !view.error && !!projection && projection.readiness === 'ready'
    && (projection.coverage === 'complete' || projection.coverage === 'known-none')
    && projection.evaluations.every(value => !value.freshUntil || Date.parse(value.freshUntil) > now);
}

/** Apply only the expiry explicitly supplied with a live observation; static artifacts have no TTL. */
export function expireLiveObservations(projection: DesignVerificationProjection, now = Date.now()): DesignVerificationProjection {
  const counts = { required: { ...projection.counts.required }, advisory: { ...projection.counts.advisory } };
  const counted = new Set<string>();
  let changed = false;
  const evaluations = projection.evaluations.map(evaluation => {
    if (!evaluation.freshUntil || Date.parse(evaluation.freshUntil) > now || !['satisfied', 'violated'].includes(evaluation.verdict)) return evaluation;
    changed = true;
    const criterion = projection.criteria.find(value => value.criterionId === evaluation.criterionId && value.definitionDigest === evaluation.definitionDigest);
    if (criterion && !counted.has(criterion.criterionId)) {
      counted.add(criterion.criterionId);
      counts[criterion.importance][evaluation.verdict] = Math.max(0, counts[criterion.importance][evaluation.verdict] - 1);
      counts[criterion.importance].stale++;
    }
    return { ...evaluation, verdict: 'stale' as const, reasonCode: 'observation_expired', nextAction: 'check_condition' };
  });
  return changed ? { ...projection, evaluations, counts, readiness: 'unresolved' } : projection;
}

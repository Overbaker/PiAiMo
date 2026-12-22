// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** A single bounded refresh job; callers retain authority over response identity. */
export class StatusRefresh {
  private pending = false;
  private lastAttempt = -Infinity;
  constructor(private readonly refresh: () => Promise<void>, private readonly visible: () => boolean, private readonly now: () => number = Date.now) {}
  async tick(force = false): Promise<void> {
    if (this.pending || !this.visible() || !force && this.now() - this.lastAttempt < 10_000) return;
    this.pending = true; this.lastAttempt = this.now();
    try { await this.refresh(); } finally { this.pending = false; }
  }
}

/** Cancels superseded reads; the origin predicate fences navigation as well. */
export class StatusRequest {
  private controller?: AbortController;
  begin(origin: () => boolean): { signal: AbortSignal; current: () => boolean } {
    this.controller?.abort();
    const controller = new AbortController(); this.controller = controller;
    return { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), current: () => !controller.signal.aborted && this.controller === controller && origin() };
  }
}

export function observationFresh(observedAt: string | null | undefined, now = Date.now()): boolean {
  if (!observedAt) return false;
  const age = now - Date.parse(observedAt);
  return Number.isFinite(age) && age >= 0 && age <= 30_000;
}

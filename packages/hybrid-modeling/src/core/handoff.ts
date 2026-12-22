// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Capability, type ModuleProfile } from './contracts.js';
import type { ShapeAssembly } from './assembly.js';
import { fingerprint } from './hash.js';
import { nonempty, snapshot } from './validation.js';

/**
 * A bounded module task frozen for handoff to an independent worker. Everything the worker may rely on is pinned:
 * baseline, the revisions of the parts it reads, interface and intent revisions, module and evaluation profiles.
 */
export interface ModuleTaskSpec {
  id: string; capability: Capability; purpose: string; partIds: string[]; inputRefs: string[];
  moduleProfile: ModuleProfile; evaluationProfile: string; budgetKey: string;
  /** Other task ids whose accepted results are required first. */
  dependsOn: string[];
  /** Parts that must already exist in the accepted assembly (for example the output of a decomposition). */
  requiresParts: string[];
}
export interface FrozenModuleTask extends ModuleTaskSpec {
  baselineRevision: string; intentRevision: string; interfaceRevision: string; readSet: Record<string, string>; hash: string;
}
export type TaskState = 'pending' | 'claimed' | 'returned' | 'accepted' | 'rejected' | 'stale' | 'cancelled';
export interface TaskRow { task: FrozenModuleTask; state: TaskState; owner: string | null; result: string | null; note: string | null; }
export interface HandoffPort { get(id: string): TaskRow | undefined; list(): TaskRow[]; put(row: TaskRow, expected: TaskState | null): boolean; }
export class MemoryHandoff implements HandoffPort {
  private rows = new Map<string, TaskRow>();
  get(id: string) { const r = this.rows.get(id); return r ? snapshot(r) : undefined; }
  list() { return [...this.rows.values()].map(r => snapshot(r)); }
  put(row: TaskRow, expected: TaskState | null) {
    if ((this.rows.get(row.task.id)?.state ?? null) !== expected) return false; this.rows.set(row.task.id, snapshot(row)); return true;
  }
}

/** Handoff board over an existing delegation runtime. It is not a scheduler: it only decides readiness and staleness. */
export class ModuleHandoff {
  constructor(private readonly store: HandoffPort) {}
  freeze(assembly: ShapeAssembly, spec: ModuleTaskSpec): FrozenModuleTask {
    requireThat(nonempty(spec.id) && nonempty(spec.purpose) && spec.partIds.length > 0 && spec.partIds.every(nonempty) && nonempty(spec.budgetKey), 'invalid_module_task');
    requireThat(!spec.dependsOn.includes(spec.id), 'task_depends_on_itself');
    const readSet: Record<string, string> = {};
    for (const id of spec.partIds) { const part = assembly.parts.find(p => p.id === id); if (part) readSet[id] = part.revision; }
    const body = { ...snapshot(spec), baselineRevision: assembly.revision, intentRevision: assembly.intentRevision, interfaceRevision: assembly.interfaceRevision, readSet };
    const task = snapshot({ ...body, hash: fingerprint(body) });
    const existing = this.store.get(spec.id);
    if (existing) { requireThat(existing.task.hash === task.hash, 'task_identity_conflict'); return existing.task; }
    requireThat(this.store.put({ task, state: 'pending', owner: null, result: null, note: null }, null), 'task_identity_conflict');
    return task;
  }
  /**
   * Tasks whose dependencies are accepted, whose required parts exist, and whose frozen baseline is still current.
   * Tasks waiting on an unaccepted decomposition stay pending; nothing is guessed to manufacture parallelism.
   */
  ready(assembly: ShapeAssembly): FrozenModuleTask[] {
    const rows = this.store.list(), state = new Map(rows.map(r => [r.task.id, r.state]));
    return rows.filter(r => r.state === 'pending'
      && r.task.dependsOn.every(d => state.get(d) === 'accepted')
      && r.task.requiresParts.every(p => assembly.parts.some(x => x.id === p))
      // A task frozen before its parts existed only records the dependency; it must be re-frozen on the accepted parts.
      && r.task.partIds.every(p => p in r.task.readSet)
      && this.current(r.task, assembly)).map(r => r.task);
  }
  /** One owner per task. A parent claim on a task a worker already holds is refused, so work is never duplicated. */
  claim(id: string, owner: string, assembly: ShapeAssembly): FrozenModuleTask {
    const row = this.store.get(id); requireThat(row, 'task_not_found'); requireThat(nonempty(owner), 'missing_owner');
    requireThat(row.state === 'pending', row.state === 'claimed' ? 'task_already_claimed' : 'task_not_pending', row.owner ?? undefined);
    requireThat(this.ready(assembly).some(t => t.id === id), 'task_not_ready');
    requireThat(this.store.put({ ...row, state: 'claimed', owner }, 'pending'), 'task_already_claimed');
    return row.task;
  }
  /** A returned result from an outdated baseline is recorded as stale and never overwrites the newer accepted model. */
  complete(id: string, owner: string, result: string, assembly: ShapeAssembly): TaskState {
    const row = this.store.get(id); requireThat(row, 'task_not_found');
    if (row.state === 'cancelled') { this.store.put({ ...row, note: 'late_result_after_cancel:' + result }, 'cancelled'); return 'cancelled'; }
    requireThat(row.state === 'claimed' && row.owner === owner, 'task_not_owned');
    const state: TaskState = this.current(row.task, assembly) ? 'returned' : 'stale';
    requireThat(this.store.put({ ...row, state, result, note: state === 'stale' ? `baseline ${row.task.baselineRevision} superseded by ${assembly.revision}` : null }, 'claimed'), 'task_state_changed');
    return state;
  }
  decide(id: string, accepted: boolean, note: string): void {
    const row = this.store.get(id); requireThat(row && row.state === 'returned', 'task_not_returned');
    requireThat(this.store.put({ ...row, state: accepted ? 'accepted' : 'rejected', note }, 'returned'), 'task_state_changed');
  }
  cancel(id: string): void {
    const row = this.store.get(id); requireThat(row, 'task_not_found');
    if (['pending', 'claimed'].includes(row.state)) requireThat(this.store.put({ ...row, state: 'cancelled' }, row.state), 'task_state_changed');
  }
  get(id: string): TaskRow { const row = this.store.get(id); requireThat(row, 'task_not_found'); return row; }
  private current(task: FrozenModuleTask, assembly: ShapeAssembly): boolean {
    if (task.interfaceRevision !== assembly.interfaceRevision || task.intentRevision !== assembly.intentRevision) return false;
    // Only the parts a task reads matter; an unrelated accepted edit elsewhere does not make it stale.
    return Object.entries(task.readSet).every(([part, revision]) => assembly.parts.find(p => p.id === part)?.revision === revision);
  }
}

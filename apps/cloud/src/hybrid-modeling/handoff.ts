// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { ArtifactRef, WorkerTaskInput } from '@aimo/contracts';
import type { FrozenModuleTask, HandoffPort, TaskRow, TaskState } from '@aimo/hybrid-modeling';
import type { Store } from '../store.js';

/** Durable handoff rows for one run, compare-and-set inside a store transaction. */
export class StoreHandoff implements HandoffPort {
  constructor(private readonly store: Store, private readonly runId: string) {}
  private key(id: string) { return this.runId + ':' + id; }
  get(id: string): TaskRow | undefined { const r = this.store.get<StoredRow>('hybrid_handoff', this.key(id)); return r ? strip(r) : undefined; }
  list(): TaskRow[] { return this.store.all<StoredRow>('hybrid_handoff').filter(r => r.runId === this.runId).map(strip); }
  put(row: TaskRow, expected: TaskState | null): boolean {
    return this.store.transaction(() => {
      if ((this.get(row.task.id)?.state ?? null) !== expected) return false;
      this.store.put('hybrid_handoff', this.key(row.task.id), { ...row, runId: this.runId } satisfies StoredRow); return true;
    });
  }
}
type StoredRow = TaskRow & { runId: string };
const strip = ({ runId: _runId, ...row }: StoredRow): TaskRow => row;

/**
 * The existing `aimo_delegate` task input for a frozen module task. The worker receives only the frozen identities and
 * input references; skill hints are suggestions and grant nothing. Tool authority comes from the Cloud worker tools.
 */
export function delegateInput(task: FrozenModuleTask, inputRefs: ArtifactRef[], stepId?: string): WorkerTaskInput {
  const method = task.capability === 'shape.fit.geometry' ? 'geometric-fitting' : task.capability === 'shape.decompose' ? 'decomposition' : task.capability === 'shape.evaluate' ? 'evaluation' : task.capability === 'shape.fit.program' ? 'program-fitting' : 'parameterization';
  const instruction = [
    `Hybrid-modeling module task ${task.id} (${task.capability}): ${task.purpose}.`,
    `Frozen identities — baseline ${task.baselineRevision}, intent ${task.intentRevision}, interface ${task.interfaceRevision}, parts ${task.partIds.join(', ')} (read set ${JSON.stringify(task.readSet)}), module ${task.moduleProfile.moduleId}@${task.moduleProfile.version}, evaluation profile ${task.evaluationProfile}, budget ${task.budgetKey}, task hash ${task.hash}.`,
    `Read the method with aimo_read_skill name=aimo-design resource=hybrid-modeling/${method} when needed. Submit computation with aimo_hybrid_submit, read bounded views with aimo_hybrid_read and save binary candidates with aimo_hybrid_save_candidate.`,
    'Return candidate artifact refs with the read set and boundary signature above. A module success is not host completion or visual acceptance; do not invent inputs for parts that are not in the read set.',
  ].join('\n');
  return assertContract<WorkerTaskInput>('WorkerTaskInput', { instruction, purpose: `${task.capability} ${task.partIds.join('+')}`.slice(0, 120), inputRefs, skillHints: ['aimo-design'], dependency: 'required', ...(stepId ? { stepId } : {}) });
}

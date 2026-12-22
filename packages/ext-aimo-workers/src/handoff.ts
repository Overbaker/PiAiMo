// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { WorkerModel } from './documents.js';

export const HANDOFF_TEXT_BYTES = 16_384;
export const HANDOFF_TOTAL_BYTES = 65_536;
export interface DependencyResult { supervisorId: number; packageId: string; runId: string; state: string; text: string; model: WorkerModel }
export interface DependencyHandoff { taskId: number; packageId: string; supervisorId: number; runId: string; text: string; model: { role: WorkerModel['role']; provider: string; id: string; configRevision: string } }

/** Reports are data, not authority: this grants no new scope, artifact access or tool permissions. */
export function dependencyHandoff(input: { supervisorId: number; run: string; taskIds: readonly number[]; packageIds: readonly string[] }, results: Readonly<Record<string, DependencyResult>>): DependencyHandoff[] {
  if (input.taskIds.length !== input.packageIds.length || input.taskIds.length > 64 || new Set(input.taskIds).size !== input.taskIds.length || new Set(input.packageIds).size !== input.packageIds.length) throw new Error('worker_dependency_handoff_identity');
  const handoff = input.taskIds.map((taskId, index): DependencyHandoff => {
    const result = results[String(taskId)];
    if (!Number.isSafeInteger(taskId) || taskId < 1 || !result || result.supervisorId !== input.supervisorId || result.runId !== input.run || result.packageId !== input.packageIds[index]) throw new Error('worker_dependency_handoff_identity');
    if (result.state !== 'completed') throw new Error('worker_dependency_handoff_incomplete');
    if (!result.text.trim()) throw new Error('worker_dependency_handoff_empty');
    if (Buffer.byteLength(result.text, 'utf8') > HANDOFF_TEXT_BYTES) throw new Error('worker_dependency_handoff_too_large');
    return { taskId, packageId: result.packageId, supervisorId: result.supervisorId, runId: result.runId, text: result.text,
      model: { role: result.model.role, provider: result.model.provider, id: result.model.id, configRevision: result.model.configRevision } };
  });
  if (Buffer.byteLength(JSON.stringify(handoff), 'utf8') > HANDOFF_TOTAL_BYTES) throw new Error('worker_dependency_handoff_too_large');
  return handoff;
}

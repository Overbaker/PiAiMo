// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CreatedTarget } from './schemas.js';

export type ObservedTarget = Omit<CreatedTarget, 'generation'> & { generation: number | null };

/** References bind an incarnation; known generations dominate unknown ones within that incarnation. */
export function mergeObservedTargets<T extends ObservedTarget>(snapshot: readonly T[], created: readonly T[]): T[] {
  const merged = new Map<string, T>();
  for (const target of [...snapshot, ...created]) {
    const previous = merged.get(target.targetRef);
    if (previous && previous.incarnation !== target.incarnation) throw new Error('Target reference has conflicting incarnations');
    if (!previous || (target.generation !== null && (previous.generation === null || target.generation > previous.generation))) {
      merged.set(target.targetRef, target);
    }
  }
  return [...merged.values()];
}

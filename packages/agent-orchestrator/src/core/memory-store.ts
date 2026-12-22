// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TaskRecord, TaskScope, TaskStore } from './types.js';
import { sameScope, terminal } from './types.js';

/** Reference adapter for standalone runners and tests. Cloud supplies its durable Store adapter. */
export class MemoryTaskStore implements TaskStore {
  private records = new Map<string, TaskRecord>();
  transaction<T>(work: () => T): T {
    const before = structuredClone(this.records);
    try { return work(); } catch (error) { this.records = before; throw error; }
  }
  get(id: string): TaskRecord | undefined { const task = this.records.get(id); return task ? structuredClone(task) : undefined; }
  list(): TaskRecord[] { return structuredClone([...this.records.values()]); }
  // In memory a filtered walk is what the durable adapter's index approximates; the answers are
  // identical by construction, which is what makes this the reference the index is tested against.
  listScope(scope: TaskScope): TaskRecord[] { return structuredClone([...this.records.values()].filter(task => sameScope(task.scope, scope))); }
  listLive(): TaskRecord[] { return structuredClone([...this.records.values()].filter(task => !terminal(task.state))); }
  put(task: TaskRecord): void { this.records.set(task.id, structuredClone(task)); }
}

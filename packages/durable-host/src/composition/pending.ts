// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { LiveDoc, ToolTask } from '@earendil-works/pi-durable';
import type { EntryRecord, TaskInspection, Tx } from '@earendil-works/pi-durable';

export async function liveTasks(tx: Tx): Promise<TaskInspection['record'][]> {
  const tasks: TaskInspection['record'][] = [];
  for (const status of ['pending', 'running', 'waiting', 'sleeping', 'completing'] as const) {
    let cursor;
    do {
      const page = await tx.scanTasks({ status }, 100, cursor);
      tasks.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return tasks;
}

export async function hasPendingTools(tx: Tx, tasks: readonly TaskInspection['record'][], tools: ReadonlySet<string>): Promise<boolean> {
  for (const record of tasks) {
    const name = await pendingToolName(record, id => tx.entry(id));
    if (name && tools.has(name)) return true;
  }
  for (const id of new Set(tasks.map(record => record.conversationId))) {
    const live = await tx.doc(LiveDoc, id);
    if (live.tools?.some(slot => slot.status !== 'done' && tools.has(slot.name))) return true;
  }
  return false;
}

/** Unresolved or terminal calls return undefined; callers skip them and check LiveDoc slots separately. */
export async function pendingToolName(
  task: TaskInspection['record'], readEntry: (id: EntryRecord['id']) => Promise<EntryRecord | undefined>,
): Promise<string | undefined> {
  if (task.kind !== ToolTask.definition.name || task.state.status === 'terminal') return undefined;
  const input = task.input as { assistant?: EntryRecord['id']; callId?: string } | null;
  if (!input?.assistant || typeof input.callId !== 'string') return undefined;
  const entry = await readEntry(input.assistant);
  const message = entry?.model?.find(message => message.role === 'assistant'
    && message.content.some(content => content.type === 'toolCall' && content.id === input.callId));
  const call = message?.role === 'assistant'
    ? message.content.find(content => content.type === 'toolCall' && content.id === input.callId) : undefined;
  if (!call || call.type !== 'toolCall') return undefined;
  return call.name;
}

export async function refusePendingTools(tx: Tx, conversationId: TaskInspection['record']['conversationId'], tools: ReadonlySet<string>): Promise<void> {
  let cursor;
  do {
    const page = await tx.scanTasks({ conversationId, kind: ToolTask.definition.name }, 100, cursor);
    for (const task of page.items) {
      const name = await pendingToolName(task, id => tx.entry(id));
      if (name && tools.has(name)) throw new Error(`Cannot remove extension with pending tool call: ${name} (task ${task.id})`);
    }
    cursor = page.next;
  } while (cursor !== undefined);
}

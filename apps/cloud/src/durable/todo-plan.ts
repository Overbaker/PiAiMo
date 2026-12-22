// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskPlan, TaskStep } from '@aimo/contracts';

/**
 * The model keeps its working checklist in `/scratch/todo.md` with its ordinary file tools; the run view shows that
 * file as the task plan. There is no tool, revision protocol or verification state behind it: the file is the plan.
 *
 * Recognized lines: an optional `# Goal` heading and Markdown task items `- [ ] pending`, `- [~] in progress`,
 * `- [x] done`. Anything else is ignored.
 */
export const TODO_FILE = 'todo.md';
const MAX_BYTES = 64 * 1024;
const MAX_STEPS = 64;
const ITEM = /^\s*[-*]\s+\[( |x|X|~)\]\s+(.+?)\s*$/;
const HEADING = /^\s*#{1,6}\s+(.+?)\s*$/;

export function todoPath(dataDirectory: string, conversationId: string): string {
  return join(dataDirectory, 'durable-context', conversationId, 'scratch', TODO_FILE);
}

export function parseTodo(markdown: string, runId: string, updatedAt: string): TaskPlan | undefined {
  let goal: string | undefined;
  const steps: TaskStep[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const item = ITEM.exec(line);
    if (item) {
      if (steps.length === MAX_STEPS) break;
      const mark = item[1]!;
      const done = mark === 'x' || mark === 'X';
      steps.push({ stepId: `todo-${steps.length + 1}`, title: item[2]!.slice(0, 160), activity: '',
        proposedStatus: done ? 'completed' : mark === '~' ? 'in_progress' : 'pending',
        status: done ? 'completed' : mark === '~' ? 'running' : 'pending',
        dependencies: [], artifactRefs: [], messageIds: [], toolCallIds: [] });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading && goal === undefined) goal = heading[1]!.slice(0, 160);
  }
  if (!steps.length) return undefined;
  return { schemaVersion: 'aimo/task-plan/v1', planId: `todo:${runId}`.slice(0, 128), runId, revision: 0,
    goal: goal ?? steps[0]!.title, steps, updatedAt };
}

/**
 * The checklist of a Durable conversation, or undefined when the model has not written one. The file is model-writable,
 * so it is opened without following a link (O_NOFOLLOW) or blocking on a FIFO, and only the opened descriptor is
 * checked and read, with a bound.
 */
export function readTodoPlan(dataDirectory: string, conversationId: string, runId: string): TaskPlan | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(todoPath(dataDirectory, conversationId), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    if (length > MAX_BYTES) return undefined;
    return parseTodo(buffer.subarray(0, length).toString('utf8'), runId, new Date(stat.mtimeMs).toISOString());
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

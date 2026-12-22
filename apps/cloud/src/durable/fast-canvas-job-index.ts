// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export interface FastCanvasJobIndex {
  requests: Record<string, { taskId: number; terminal?: boolean; delivered?: boolean }>;
  active?: Record<string, number>;
}
/** The active index is rebuildable; immutable request receipts are never removed. */
export async function inspectFastCanvasJobs(jobs: FastCanvasJobIndex, terminalCache: ReadonlySet<number>, read: (taskId: number) => Promise<'live' | 'terminal' | 'missing'>) {
  const active: Record<string, number> = {}, terminal: string[] = [];
  let busy = false;
  const candidates = jobs.active ?? Object.fromEntries(Object.entries(jobs.requests).map(([key, job]) => [key, job.taskId]));
  for (const [requestId, taskId] of Object.entries(candidates)) {
    const job = jobs.requests[requestId];
    if (!job || job.taskId !== taskId) { active[requestId] = taskId; busy = true; continue; }
    if (job.terminal || job.delivered || terminalCache.has(taskId)) { terminal.push(requestId); continue; }
    const state = await read(taskId);
    if (state === 'terminal') terminal.push(requestId);
    else { active[requestId] = taskId; busy = true; } // Missing task evidence is unresolved, never free capacity.
  }
  return { busy, active, terminal, rebuild: jobs.active === undefined || terminal.length > 0 };
}

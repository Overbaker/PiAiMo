// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { taskProjectionText } from './task-projection.text.js';
import type { Run, TaskStep } from '@aimo/contracts/web';
import { cancelledByUser, userCancelledLabel } from './run-status.js';

export type TaskGroup = 'attention' | 'running' | 'pending' | 'completed';
export interface ProjectedTask { key: string; run: Run; step?: TaskStep; group: TaskGroup; title: string; status: string; detail?: string }

const labels: Record<TaskStep['status'], string> = { pending: taskProjectionText.pending, running: taskProjectionText.running, verifying: taskProjectionText.verifying, completed: taskProjectionText.completed, blocked: taskProjectionText.blocked, waiting_input: taskProjectionText.waitingInput, cancelled: taskProjectionText.cancelled, unknown: taskProjectionText.unknown, skipped: taskProjectionText.skipped };
const outcome = (run: Run): string => cancelledByUser(run) ? userCancelledLabel : run.phase === 'terminal' ? ({ succeeded: taskProjectionText.completed, failed: taskProjectionText.failed, blocked: taskProjectionText.blockedOutcome, cancelled: taskProjectionText.cancelled, abandoned: taskProjectionText.abandoned }[run.outcome ?? 'failed']) : ({ accepted: taskProjectionText.pending, running: taskProjectionText.running, waiting_input: taskProjectionText.waitingInput, cancelling: taskProjectionText.cancelling, interrupted: taskProjectionText.interrupted, recovery_required: taskProjectionText.unknown }[run.phase]);
/**
 * A user-cancelled run keeps the cancellation as its cause. The service writes no run error for the
 * turn a cancel aborts, but model_response_incomplete cannot say whether it predates the cancel
 * (run 6fe772a3), so it is never shown there; any other recorded error predates the cancel and stays
 * as a secondary detail.
 */
const runDetail = (run: Run): { detail?: string } => !run.error?.message ? {}
  : !cancelledByUser(run) ? { detail: run.error.message }
  : run.error.code === 'model_response_incomplete' ? {} : { detail: taskProjectionText.beforeCancel(run.error.message) };
const stepGroup = (status: TaskStep['status']): TaskGroup => status === 'completed' ? 'completed' : status === 'pending' ? 'pending' : status === 'running' ? 'running' : 'attention';

/** Projects only ledger-backed Run and TaskPlan state. Message prose is intentionally absent. */
export function projectTasks(runs: Run[]): ProjectedTask[] {
  return runs.flatMap(run => {
    const steps = run.taskPlan?.steps.filter(step => step.kind !== 'group' && step.status !== 'skipped') ?? [];
    if (steps.length) {
      const projected: ProjectedTask[] = steps.map(step => ({ key: `${run.runId}:${step.stepId}`, run, step, group: stepGroup(step.status), title: step.activity || step.title, status: labels[step.status], ...(step.verificationNote ? { detail: step.verificationNote } : {}) }));
      const allCompleted = steps.every(step => step.status === 'completed');
      if (run.phase === 'terminal' && run.outcome !== 'succeeded') projected.push({ key: `${run.runId}:outcome`, run, group: 'attention', title: run.taskPlan?.goal ?? run.frozenInput.intent.slice(0, 80), status: outcome(run), ...runDetail(run) });
      else if (allCompleted && run.phase !== 'terminal') projected.push({ key: `${run.runId}:final-verification`, run, group: 'attention', title: run.taskPlan?.goal ?? run.frozenInput.intent.slice(0, 80), status: run.phase === 'running' ? taskProjectionText.finalVerification : outcome(run) });
      return projected;
    }
    const group: TaskGroup = run.phase === 'terminal' && run.outcome === 'succeeded' ? 'completed' : run.phase === 'accepted' ? 'pending' : run.phase === 'running' ? 'running' : 'attention';
    return [{ key: run.runId, run, group, title: run.frozenInput.intent.slice(0, 80), status: outcome(run), ...runDetail(run) }];
  });
}

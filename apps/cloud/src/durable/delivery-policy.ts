// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { messageText } from '@aimo/durable-host';
import type { Run, RunIntent } from '@aimo/contracts';
import { fail } from '../store.js';

/** Service objectives are observations; expiry never fabricates a successful outcome. */
export function deliveryPolicy(profile: RunIntent['deliveryProfile'], admittedAt: string): NonNullable<Run['deliveryPolicy']> {
  const start = Date.parse(admittedAt);
  if (!Number.isFinite(start)) fail(409, 'run_admission_time_missing', 'conflict', 'The original task admission time is unavailable.');
  const selected = profile ?? 'long';
  const objectiveMs = selected === 'short' ? 600_000 : 1_800_000;
  return { profile: selected, admittedAt, deadlineAt: new Date(start + objectiveMs).toISOString(), objectiveMs };
}

export function remainingLocalDeadline(run: Run, at = Date.now()): string {
  const policy = run.deliveryPolicy ?? deliveryPolicy(run.frozenInput.deliveryProfile, run.acceptedAt);
  if (Date.parse(policy.deadlineAt) <= at) fail(409, 'task_deadline_expired', 'conflict', 'Task delivery objective has expired. Existing results, status and cancellation remain available; new local work requires a new task.');
  return policy.deadlineAt;
}

/** The frozen deadline is also supplied to the model; it is guidance, never proof of completion. */
export function withDeliveryPolicy(submission: import('./run-inputs.js').PreparedRunInput, policy: NonNullable<Run['deliveryPolicy']>): import('./run-inputs.js').PreparedRunInput {
  const prefix = `Task delivery objective: ${policy.profile}; original admission ${policy.admittedAt}; deadline ${policy.deadlineAt}. Publish verified partial artifacts with aimo_checkpoint within 120 seconds and at intervals no longer than 300 seconds. Do not lower acceptance criteria or claim success because time expired.\n\n`;
  const content: typeof submission.content = typeof submission.content === 'string' ? prefix + submission.content
    : [{ type: 'text', text: prefix }, ...submission.content];
  // Projection keys must use precisely the same block joining as the native transcript projector.
  // Recall and policy can add separate text blocks around images; their display strings are not authoritative.
  return { ...submission, text: messageText(content), content };
}

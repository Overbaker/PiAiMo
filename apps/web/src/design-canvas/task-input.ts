// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { taskInputText } from './task-input.text.js';
import type { CanvasTaskArea, Run } from '@aimo/contracts/web';
import { runStatus } from './run-status.js';

export interface TaskInputView { runId: string; label: string; state: string; status: string; hint: string }

/**
 * What the dock shows for the chosen task. The hint is advisory: the service classifies continue or
 * branch when it accepts the submission.
 */
export function taskInputView(area: CanvasTaskArea, runs: readonly Run[]): TaskInputView | undefined {
  const input = area.draft.taskInput, run = input && runs.find(value => value.runId === input.runId);
  if (!input) return;
  // A selection whose run is not loaded yet stays visible and removable; sending loads it.
  if (!run) return { runId: input.runId, label: taskInputText.selected, state: 'idle', status: taskInputText.notLoaded, hint: taskInputText.sendHint };
  const status = runStatus(run), continues = continuesInPlace(area, runs, run);
  return {
    runId: run.runId,
    label: (run.taskPlan?.goal ?? run.frozenInput.intent).slice(0, 40),
    state: status.state, status: status.label,
    hint: taskInputText.hint(continues),
  };
}

/** The service's rule: a finished run that is the latest of its own conversation continues there; anything else branches. */
export function continuesInPlace(area: CanvasTaskArea, runs: readonly Run[], run: Run): boolean {
  const conversation = new Map(runs.map(value => [value.runId, value.conversationId]));
  return run.phase === 'terminal' && area.runRefs.filter(runId => conversation.get(runId) === run.conversationId).at(-1) === run.runId;
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ProjectedTask } from './task-projection.js';
import { rowsText } from './rows.text.js';
import { runStatusText } from './run-status.text.js';
import type { CanvasTaskArea, Device, Run, TaskAction, WorkerTaskSummary, WorkerUsage } from '@aimo/contracts/web';
import { blockingOpen } from './approval-mode.js';

export type RunState = 'idle' | 'running' | 'waiting' | 'completed' | 'blocked' | 'failed' | 'cancelled' | 'attention';
export interface RunStatus { state: RunState; label: string; step?: { index: number; count: number; title: string; stepId: string }; startedAt?: number; runningPackages: number }
export interface OpenDecision { run: Run; action: TaskAction; placementId?: string }
export type ZoomLevel = 'overview' | 'preview' | 'detail';

const live = (run: Run): boolean => run.phase === 'running' || run.phase === 'accepted' || run.phase === 'cancelling';
/**
 * Every non-terminal run holds its conversation: accepted, running, waiting_input, cancelling, interrupted and
 * recovery_required. The service refuses a second task there (409 conversation_busy) until the run ends.
 */
export const occupiesArea = (run: Run | undefined): boolean => !!run && run.phase !== 'terminal';

/** The run that occupies the area now (any non-terminal phase); otherwise its latest run. */
export function activeRunOf(area: CanvasTaskArea | undefined, runs: Run[]): Run | undefined {
  if (!area?.runRefs.length) return undefined;
  const byId = new Map(runs.map(run => [run.runId, run]));
  let latest: Run | undefined;
  for (let index = area.runRefs.length - 1; index >= 0; index--) {
    const run = byId.get(area.runRefs[index]!);
    latest ??= run;
    if (run && occupiesArea(run)) return run;
  }
  return latest;
}

/**
 * A run the user cancelled ends because of that request. Aborting the in-flight model turn is part of
 * the cancellation, never a model failure (run 6fe772a3 surfaced model_response_incomplete here).
 */
export const cancelledByUser = (run: Pick<Run, 'phase' | 'outcome' | 'cancelSummary'>): boolean => run.phase === 'terminal' && run.outcome === 'cancelled' && !!run.cancelSummary?.requested;
export const userCancelledLabel = runStatusText.userCancelled;
/** The run that holds one discussion thread of the area: its latest non-terminal run, else its latest run. */
export function threadRunOf(area: CanvasTaskArea | undefined, runs: Run[], conversationId: string | undefined): Run | undefined {
  if (!conversationId) return activeRunOf(area, runs);
  return activeRunOf(area, runs.filter(run => run.conversationId === conversationId));
}

export function turnStatusLabel(state: RunState): string {
  return ({ idle: rowsText.queued, running: rowsText.running, waiting: rowsText.waiting, completed: rowsText.ended, blocked: rowsText.verification, failed: rowsText.ended, cancelled: rowsText.ended, attention: rowsText.verification })[state];
}
export function turnSendKind(run: Run | undefined): 'new' | 'interjection' | 'continuation' {
  return !run ? 'new' : occupiesArea(run) ? 'interjection' : 'continuation';
}

export function runState(run: Run | undefined): RunState {
  if (!run) return 'idle';
  if (run.phase === 'terminal') return run.outcome === 'blocked' ? 'blocked' : run.outcome === 'succeeded' ? 'completed' : run.outcome === 'cancelled' || run.outcome === 'abandoned' ? 'cancelled' : 'failed';
  // A non-blocking design question leaves the task running (aimo-run-latency-economy D16).
  if (run.taskActions?.some(blockingOpen) || run.phase === 'waiting_input') return 'waiting';
  if (live(run)) return 'running';
  return 'attention';
}

/** Step n of m counts executable steps only; the current step is the first one not yet completed. */
export function runStatus(run: Run | undefined): RunStatus {
  const state = runState(run);
  if (!run) return { state, label: turnStatusLabel(state), runningPackages: 0 };
  const steps = run.taskPlan?.steps.filter(step => step.kind !== 'group' && step.status !== 'skipped') ?? [];
  // A running step is the one being worked on even when an earlier parallel step is still pending.
  const running = steps.findIndex(step => step.status === 'running'), index = running >= 0 ? running : steps.findIndex(step => step.status !== 'completed');
  const current = index >= 0 ? steps[index]! : steps.at(-1);
  const startedAt = Date.parse(run.acceptedAt);
  return {
    state, label: run.phase === 'accepted' ? rowsText.queued : turnStatusLabel(state),
    ...(current ? { step: { index: index >= 0 ? index + 1 : steps.length, count: steps.length, title: current.activity || current.title, stepId: current.stepId } } : {}),
    ...(state !== 'idle' && Number.isFinite(startedAt) ? { startedAt } : {}),
    runningPackages: run.workerTasks?.filter(task => task.state === 'running').length ?? 0,
  };
}

/** Each open decision is listed once, on the placed result card it changes, else on its task card. Decision ids are unique per run only. */
export function openDecisions(area: CanvasTaskArea | undefined, runs: Run[]): OpenDecision[] {
  if (!area) return [];
  const seen = new Set<string>(), result: OpenDecision[] = [];
  for (const run of runs) {
    if (!area.runRefs.includes(run.runId)) continue;
    for (const action of run.taskActions ?? []) {
      const key = `${run.runId}:${action.actionId}`;
      if (action.status !== 'open' || seen.has(key)) continue;
      seen.add(key);
      const placementId = decisionPlacement(area, run.runId, action);
      result.push({ run, action, ...(placementId ? { placementId } : {}) });
    }
  }
  return result;
}

export function decisionPlacement(area: CanvasTaskArea, runId: string, action: TaskAction): string | undefined {
  const artifact = area.placements.find(placement => placement.resourceRef.kind === 'artifact' && action.artifactRefs.some(ref => ref.artifactId === placement.resourceRef.resourceId && ref.version === placement.resourceRef.version));
  return (artifact ?? area.placements.find(placement => placement.resourceRef.kind === 'task' && placement.resourceRef.resourceId === runId))?.placementId;
}

/** The run's own target device first; otherwise every device the user has. */
export function runDevices(run: Run | undefined, devices: Device[]): Device[] {
  const deviceId = run?.selectedTarget?.deviceId ?? run?.frozenInput.selectedTarget?.deviceId;
  const own = deviceId ? devices.filter(device => device.deviceId === deviceId) : [];
  return own.length ? own : devices;
}

export const deviceStateLabel: Record<Device['connectionState'], string> = { online: runStatusText.online, offline: runStatusText.offline, revoked: runStatusText.revoked, incompatible: runStatusText.incompatible };

/** Cached share of all input read by the worker; undefined until it has read any input. The service's own figure wins when present. */
export function cacheHitRatio(usage: WorkerUsage, reported?: number | null): number | undefined {
  if (reported !== undefined) return reported ?? undefined;
  const total = usage.input + usage.cacheRead + usage.cacheWrite;
  return total > 0 ? usage.cacheRead / total : undefined;
}

export const routedByLabel: Record<NonNullable<WorkerTaskSummary['routedBy']>, string> = {
  operator_lock: runStatusText.operatorLock, user_single: runStatusText.userSingle, gate: runStatusText.gate, gate_fallback: runStatusText.gateFallback,
  parent: runStatusText.parent, inherited: runStatusText.inherited, merge: runStatusText.merge,
};

/** The notice shown when an operator lock replaced the models the user narrowed to. */
export const lockNotice = (run: Run | undefined): string | undefined => run?.workerAcceptance?.narrowingOverridden
  ? runStatusText.lockNotice(run.workerAcceptance.models.map(model => model.id)) : undefined;

export const packageModel = (task: WorkerTaskSummary): string => (task.observedModel ?? task.resolvedModel).id;

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return hours ? `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` : `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

const bounds = [0.35, 0.8], hysteresis = 0.01, order: ZoomLevel[] = ['overview', 'preview', 'detail'];

/** Each boundary shifts by the hysteresis away from the current level, so a zoom resting on a boundary does not flicker. */
export function zoomLevel(zoom: number, previous?: ZoomLevel): ZoomLevel {
  const current = previous ? order.indexOf(previous) : -1;
  return order[bounds.filter((bound, index) => zoom >= (current < 0 ? bound : current > index ? bound - hysteresis : bound + hysteresis)).length]!;
}

export type StageViewMode = 'auto' | 'working' | 'present';
export const STAGE_VIEW_KEY = 'aimo.canvas.stageViewMode';
export const stageViewModes: Array<{ value: StageViewMode; label: string }> = [{ value: 'auto', label: runStatusText.auto }, { value: 'working', label: runStatusText.working }, { value: 'present', label: runStatusText.present }];

/** Auto requires the current server scope to be ready; task termination alone proves no design condition. */
export function effectiveViewMode(mode: StageViewMode, runs: readonly Run[], readiness: 'ready' | 'unresolved' = 'unresolved'): 'working' | 'present' {
  if (mode !== 'auto') return mode;
  if (readiness !== 'ready' || runs.some(run => run.phase !== 'terminal' || run.taskActions?.some(action => action.status === 'open'))) return 'working';
  const byId = new Map(runs.map(run => [run.runId, run])), corrected = new Set<string>();
  for (const run of runs) if (run.outcome === 'succeeded') {
    let predecessor = run.continuationOfRunId;
    const visited = new Set<string>([run.runId]);
    while (predecessor && !visited.has(predecessor)) { visited.add(predecessor); corrected.add(predecessor); predecessor = byId.get(predecessor)?.continuationOfRunId; }
  }
  return runs.some(run => run.outcome !== 'succeeded' && !corrected.has(run.runId)) ? 'working' : 'present';
}

export function storedViewMode(): StageViewMode {
  try { const value = localStorage.getItem(STAGE_VIEW_KEY); return value === 'working' || value === 'present' ? value : 'auto'; } catch { return 'auto'; }
}

export const MINIMAP_KEY = 'aimo.canvas.minimap';
/** The minimap follows the person's stored choice; without one it is shown on canvases of up to 100 cards. */
/** The minimap starts collapsed (D16 4); only an explicit choice shows it. The card count no longer decides. */
export function minimapShown(choice: boolean | undefined, _cardCount: number): boolean { return choice ?? false; }
export function storedMinimap(): boolean | undefined {
  try { const value = localStorage.getItem(MINIMAP_KEY); return value === 'shown' ? true : value === 'hidden' ? false : undefined; } catch { return undefined; }
}
export function storeMinimap(shown: boolean): void { try { localStorage.setItem(MINIMAP_KEY, shown ? 'shown' : 'hidden'); } catch { /* view preferences are optional */ } }

/** The panel projects ledger groups into the same five states as the row. */
export function taskPanelState(task: ProjectedTask): 'queued' | 'running' | 'waiting' | 'verification' | 'ended' {
  if (!task.step && task.run.phase === 'terminal') return task.run.outcome === 'blocked' ? 'verification' : 'ended';
  if (task.step?.status === 'cancelled' || task.group === 'completed') return 'ended';
  if (!task.step && runStatus(task.run).state === 'waiting') return 'waiting';
  if (task.group === 'pending') return 'queued';
  if (task.group === 'running') return 'running';
  return task.step?.status === 'waiting_input' || !task.step && runStatus(task.run).state === 'waiting' ? 'waiting' : 'verification';
}

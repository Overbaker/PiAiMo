// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, CanvasPlacement, Run } from '@aimo/contracts/web';
import { absoluteBoxes } from './container-nodes.js';

type Box = { x: number; y: number; width: number; height: number };
/** `members` are every card the stage stands for (its turns' owned cards); `runIds` are its turns in area order. */
export interface StageStrip { id: string; runIds: string[]; members: string[]; box: Box; goal: string; runCount: number; deliverables: ArtifactRef[] }

/** Finished work that needs nothing more from the user; anything running, waiting, failed or undecided stays visible. */
const settled = (run: Run | undefined): boolean => !!run && run.phase === 'terminal' && run.outcome === 'succeeded' && !(run.taskActions ?? []).some(action => action.status === 'open');

/**
 * Maximal runs of two or more consecutive settled root-level tasks, in area order. Stages are transient:
 * they are never stored and never move a card. `members` gives the cards a set of turns owns together
 * (card-ownership `wrapMembers`); without it a stage stands for its intent cards only. `extra` boxes cover
 * members that are not placements (row slots).
 */
export function projectStageStrips(runRefs: readonly string[], runs: readonly Run[], placements: readonly CanvasPlacement[], members?: (runIds: readonly string[]) => string[], extra: ReadonlyMap<string, Box> = new Map()): StageStrip[] {
  const byRun = new Map(runs.map(run => [run.runId, run]));
  const cards = new Map<string, CanvasPlacement>();
  for (const placement of placements) if (placement.resourceRef.kind === 'task' && !placement.parentPlacementId && !cards.has(placement.resourceRef.resourceId)) cards.set(placement.resourceRef.resourceId, placement);
  const stages: StageStrip[] = [];
  let group: Array<{ run: Run; card: CanvasPlacement }> = [];
  let boxes: Map<string, Box> | undefined;
  const close = () => {
    if (group.length >= 2) {
      const runIds = group.map(({ run }) => run.runId), cards = group.map(({ card }) => card.placementId);
      const ids = members ? [...new Set([...cards, ...members(runIds)])] : cards;
      boxes ??= absoluteBoxes(placements);
      const shown = ids.flatMap(id => boxes!.get(id) ?? extra.get(id) ?? []);
      const left = Math.min(...shown.map(box => box.x)), top = Math.min(...shown.map(box => box.y));
      const right = Math.max(...shown.map(box => box.x + box.width)), bottom = Math.max(...shown.map(box => box.y + box.height));
      const first = group[0]!.run;
      stages.push({ id: `stage:${group[0]!.card.placementId}`, runIds, members: ids, box: { x: left, y: top, width: right - left, height: bottom - top }, goal: (first.taskPlan?.goal ?? first.frozenInput.intent).slice(0, 40), runCount: group.length, deliverables: group.flatMap(({ run }) => run.deliverableRefs ?? []) });
    }
    group = [];
  };
  for (const runId of runRefs) {
    const run = byRun.get(runId), card = cards.get(runId);
    if (!card) continue;
    if (settled(run)) group.push({ run: run!, card }); else close();
  }
  close();
  return stages;
}

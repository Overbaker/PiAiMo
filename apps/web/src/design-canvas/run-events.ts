// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ProductEvent } from '@aimo/contracts/events';
import type { ArtifactRef } from '@aimo/contracts/web';

/**
 * What one or more conversation events changed. `full` re-reads every run and the project graph (a
 * snapshot, a dropped stream or an event the canvas cannot attribute); otherwise only the named runs are
 * read, plus the task areas (`areas`), the project graph (`graph`) or single artifacts when the event says so.
 */
export interface RunChange {
  full: boolean;
  /** Run id → the newest revision an event reported for it (0 when the event carries none). */
  runs: Map<string, number>;
  areas: boolean;
  graph: boolean;
  artifacts: ArtifactRef[];
}

export const fullChange = (): RunChange => ({ full: true, runs: new Map(), areas: false, graph: false, artifacts: [] });

/** Message text streams into the conversation, not into runs, so a delta changes nothing on the canvas. */
export function eventChange(event: ProductEvent): RunChange | undefined {
  if (event.type === 'message.delta') return undefined;
  if (event.type === 'canvas.capture_received') return { full: false, runs: new Map(), areas: true, graph: false, artifacts: [...(event.payload.imageRef ? [event.payload.imageRef] : []), event.payload.recordRef] };
  if (event.type === 'canvas.ifc_suggestions_changed') return { full: false, runs: new Map(), areas: false, graph: false, artifacts: event.payload.suggestionRefs };
  const runs = new Map<string, number>();
  // Only run receipts carry the run's own revision; other payloads have their own versions.
  const receipt = event.type === 'run.accepted' || event.type === 'run.stateChanged' || event.type === 'run.finished';
  if (event.runId) runs.set(event.runId, receipt ? event.payload.revision : 0);
  if (!runs.size) return undefined;
  switch (event.type) {
    // A new run is added to its task area's run list.
    case 'run.accepted': return { full: false, runs, areas: true, graph: false, artifacts: [] };
    // A result is projected into the run's task area as a card.
    case 'artifact.available': return { full: false, runs, areas: true, graph: false, artifacts: [event.payload] };
    // Finishing can adopt outputs into the project graph and board.
    case 'run.finished': return { full: false, runs, areas: true, graph: true, artifacts: [] };
    default: return { full: false, runs, areas: false, graph: false, artifacts: [] };
  }
}

export function mergeChange(into: RunChange | undefined, change: RunChange): RunChange {
  if (!into) return { ...change, runs: new Map(change.runs), artifacts: [...change.artifacts] };
  for (const [runId, revision] of change.runs) into.runs.set(runId, Math.max(into.runs.get(runId) ?? 0, revision));
  into.full ||= change.full; into.areas ||= change.areas; into.graph ||= change.graph; into.artifacts.push(...change.artifacts);
  return into;
}

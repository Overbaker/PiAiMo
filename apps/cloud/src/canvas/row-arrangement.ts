// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, type ArtifactRef, type CanvasPlacement, type CanvasTaskArea } from '@aimo/contracts';
import type { AnchorAuthor } from '../anchor-entities.js';
import type { RunRecord } from '../records.js';
import type { Store } from '../store.js';
import { recordKey } from '../design-workflows/inputs.js';

export interface ArrangementArea {
  areaId: string;
  rows: Array<{ runId: string; terminal: boolean; humanEdited: boolean }>;
  groupable: ArtifactRef[];
  adopted: ArtifactRef[];
  humanExpanded: boolean;
}

const refKey = (ref: ArtifactRef): string => canonicalJson(ref);
export function placementArtifact(store: Store, placement: CanvasPlacement): ArtifactRef | undefined {
  const ref = placement.resourceRef;
  if (ref.kind === 'artifact' && ref.version !== undefined) return { artifactId: ref.resourceId, version: ref.version };
  if (ref.kind === 'resource') return store.get<{ artifactRef?: ArtifactRef }>('design_resource', ref.resourceId)?.artifactRef;
}

/** Persisted interaction history, not a comparison with today's coordinates: undo does not erase human intent. */
export function recordAreaEdit(store: Store, before: CanvasTaskArea, after: CanvasTaskArea, author: AnchorAuthor): void {
  const changed = new Set([...before.placements, ...after.placements].filter(p => {
    const old = before.placements.find(v => v.placementId === p.placementId), next = after.placements.find(v => v.placementId === p.placementId);
    return canonicalJson(old ?? null) !== canonicalJson(next ?? null);
  }).map(p => p.placementId));
  // Removal is an area decision, regardless of author. Polling/recomposition must not resurrect it.
  for (const placement of before.placements) {
    if (after.placements.some(p => p.placementId === placement.placementId)) continue;
    const artifactRef = placementArtifact(store, placement);
    if (artifactRef) store.put('canvas_row_removed', recordKey(after.areaId, artifactRef.artifactId, artifactRef.version, placement.resourceRef.pageId ?? 'page-1'), { areaId: after.areaId, artifactRef, pageId: placement.resourceRef.pageId ?? 'page-1', author });
  }
  const record = () => store.put('canvas_area_edit', recordKey(after.areaId, after.revision), { areaId: after.areaId, revision: after.revision, author, placementIds: [...changed], before: { title: before.title, collapsed: before.collapsed }, after: { title: after.title, collapsed: after.collapsed } });
  if (author.kind !== 'human') { record(); return; }
  if (before.collapsed && !after.collapsed || before.placements.some(p => p.collapsed && after.placements.some(next => next.placementId === p.placementId && !next.collapsed))) {
    store.put('canvas_area_interaction', after.areaId, { humanExpanded: true, author });
  }
  // Moving/expanding/removing a container also protects its descendants, including from automatic reflow.
  for (const placements of [before.placements, after.placements]) {
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const p of placements) if (p.parentPlacementId && changed.has(p.parentPlacementId) && !changed.has(p.placementId)) { changed.add(p.placementId); expanded = true; }
      for (const p of placements) if (p.parentPlacementId && changed.has(p.placementId) && !changed.has(p.parentPlacementId)) { changed.add(p.parentPlacementId); expanded = true; }
    }
  }
  for (const placementId of changed) store.delete('canvas_row_placement', recordKey(after.areaId, placementId));
  record();
  const touched = [...before.placements, ...after.placements].filter(p => changed.has(p.placementId));
  const artifacts = new Set(touched.flatMap(p => { const ref = placementArtifact(store, p); return ref ? [refKey(ref)] : []; }));
  for (const runId of new Set([...before.runRefs, ...after.runRefs])) {
    const run = store.get<RunRecord>('run', runId)?.run;
    if (touched.some(p => p.resourceRef.kind === 'task' && p.resourceRef.resourceId === runId) || run?.deliverableRefs?.some(ref => artifacts.has(refKey(ref)))) {
      store.put('canvas_row_interaction', recordKey(after.areaId, runId), { areaId: after.areaId, runId, author });
      if (touched.some(p => p.resourceRef.kind === 'task' && p.resourceRef.resourceId === runId)) {
        for (const placement of after.placements) {
          const key = recordKey(after.areaId, placement.placementId);
          if (store.get<{ runId: string }>('canvas_row_placement', key)?.runId === runId) store.delete('canvas_row_placement', key);
        }
      }
    }
  }
}

/** The artifacts a run's frozen input names: input artifacts, selections and input resources backed by an artifact. */
function inputRefs(store: Store, run: RunRecord['run']): ArtifactRef[] {
  const input = run.frozenInput;
  return [...input.inputArtifactRefs ?? [], ...(input.selectionRefs ?? []).map(selection => selection.artifactRef),
    ...(input.inputResourceIds ?? []).flatMap(id => store.get<{ artifactRef?: ArtifactRef }>('design_resource', id)?.artifactRef ?? [])];
}

/**
 * What the run's own composition may group (card-ownership D7), the same cards the canvas says the row owns:
 * its deliverables, its other artifacts already placed, and inputs no other turn of the area read or produced.
 * An input several turns share is never grouped by one of them.
 */
function rowGroupable(store: Store, area: CanvasTaskArea, run: RunRecord['run']): ArtifactRef[] {
  const placed = new Set(area.placements.flatMap(p => { const ref = placementArtifact(store, p); return ref ? [refKey(ref)] : []; }));
  const own = new Set(inputRefs(store, run).map(refKey)), others = area.runRefs.filter(id => id !== run.runId).flatMap(id => store.get<RunRecord>('run', id)?.run ?? []);
  const elsewhere = new Set(others.flatMap(other => [...inputRefs(store, other), ...other.deliverableRefs ?? [], ...other.artifactRefs ?? []].map(refKey)));
  const result = new Map<string, ArtifactRef>();
  for (const ref of run.deliverableRefs ?? []) result.set(refKey(ref), ref);
  for (const ref of run.artifactRefs ?? []) if (placed.has(refKey(ref)) && !own.has(refKey(ref))) result.set(refKey(ref), ref);
  for (const ref of inputRefs(store, run)) if (placed.has(refKey(ref)) && !elsewhere.has(refKey(ref)) && !result.has(refKey(ref))) result.set(refKey(ref), ref);
  return [...result.values()];
}

/** Only one unambiguous area can be affected by a run's message (the wire format deliberately has no areaId). */
export function arrangementArea(store: Store, record: RunRecord): ArrangementArea | undefined {
  const areas = store.all<CanvasTaskArea>('canvas_task_area').filter(a => a.projectId === record.projectId && a.runRefs.includes(record.run.runId));
  if (areas.length !== 1) return;
  const area = areas[0]!;
  const rows = area.runRefs.map(runId => ({ runId, terminal: store.get<RunRecord>('run', runId)?.run.phase === 'terminal', humanEdited: !!store.get('canvas_row_interaction', recordKey(area.areaId, runId)) }));
  const groupable = rows.find(r => r.runId === record.run.runId)?.humanEdited ? [] : rowGroupable(store, area, record.run).filter(ref => {
    const placements = area.placements.filter(p => { const placed = placementArtifact(store, p); return placed && refKey(placed) === refKey(ref); });
    return placements.every(p => !p.locked && (!p.parentPlacementId || !!store.get('canvas_row_placement', recordKey(area.areaId, p.parentPlacementId))));
  });
  return { areaId: area.areaId, rows, groupable, adopted: area.adoptedRefs, humanExpanded: !!store.get('canvas_area_interaction', area.areaId) };
}

/** Same group-placement representation and padding as the canvas group editor; absolute member positions stay fixed. */
export function groupRowPlacements(placements: CanvasPlacement[], members: CanvasPlacement[], title: string, groupId: string, collapsed = false): CanvasPlacement {
  const x = Math.round(Math.min(...members.map(p => p.position.x)) - 24), y = Math.round(Math.min(...members.map(p => p.position.y)) - 48);
  const width = Math.min(10_000, Math.max(80, Math.round(Math.max(...members.map(p => p.position.x + p.width)) + 24 - x)));
  const height = Math.min(10_000, Math.max(60, Math.round(Math.max(...members.map(p => p.position.y + p.height)) + 24 - y)));
  const group: CanvasPlacement = { placementId: groupId, resourceRef: { kind: 'group', resourceId: groupId, label: title }, position: { x, y }, width, height, collapsed, locked: false };
  for (const member of members) { member.parentPlacementId = groupId; member.position = { x: member.position.x - x, y: member.position.y - y }; }
  placements.push(group); return group;
}

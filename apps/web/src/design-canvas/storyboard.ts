// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react';
import type { Artifact, CanvasTaskArea, DesignResource, Run } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { projectTasks } from './task-projection.js';
import { taskPanelState } from './run-status.js';
import { StageStripCard } from './stage-strip-card.js';
import { rowsText } from './rows.text.js';
import { storyboardText } from './storyboard.text.js';
import { areaAnchorCounts } from './attention.js';
import { attentionText } from './attention.text.js';
import type { AnchorV1 } from './anchor-model.js';

/** Exact adopted versions only, in adoption order. Unknown references get no invented name. */
export function storyboardAdopted(area: CanvasTaskArea, artifacts: readonly Artifact[]): Artifact[] {
  const seen = new Set<string>();
  return area.adoptedRefs.flatMap(ref => {
    const key = `${ref.artifactId}@${ref.version}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const artifact = artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version);
    return artifact ? [artifact] : [];
  }).slice(0, 4);
}

/**
 * Anchor contents are read asynchronously; counts cover what is already read, so they only grow while reading.
 * Without contents (or resources) no anchor line is shown.
 */
export function projectStoryboard(areas: readonly CanvasTaskArea[], runs: readonly Run[], artifacts: readonly Artifact[], anchors: ReadonlyMap<string, AnchorV1> = new Map(), resources: readonly DesignResource[] = []) {
  const groups = ['queued', 'running', 'waiting', 'verification', 'ended'] as const;
  return [...areas].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).map(area => {
    const ids = new Set(area.runRefs), areaRuns = runs.filter(run => ids.has(run.runId));
    // The controller holds only the project's latest runs; an area with unloaded turns has no definitive counts.
    const loaded = new Set(areaRuns.map(run => run.runId)).size;
    const tasks = projectTasks(areaRuns);
    const counts = loaded < ids.size ? undefined : groups.map(group => tasks.filter(task => taskPanelState(task) === group).length) as [number, number, number, number, number];
    const anchorCounts = anchors.size ? areaAnchorCounts(area, areas, runs, artifacts, resources, anchors) : { confirmed: 0, stale: 0, tension: 0 };
    return { area, counts, anchorCounts, loaded, total: ids.size, adopted: storyboardAdopted(area, artifacts), decisions: [
      ...(area.adoptedRefs.length ? [storyboardText.adopted(new Set(area.adoptedRefs.map(ref => `${ref.artifactId}@${ref.version}`)).size)] : []),
      ...areaRuns.flatMap(run => (run.taskActions ?? []).map(action => storyboardText.decision(action.title))),
    ] };
  });
}

/** At most this many older runs are read while the storyboard is open; the rest stay "loading". */
export const STORYBOARD_RUN_LIMIT = 100;
/** Runs some area names but the controller has not loaded, oldest areas last so the bound favours recent ones. */
export function missingStoryboardRuns(areas: readonly CanvasTaskArea[], runs: readonly Run[], limit = STORYBOARD_RUN_LIMIT): string[] {
  const known = new Set(runs.map(run => run.runId));
  return [...new Set(areas.flatMap(area => area.runRefs).reverse())].filter(id => !known.has(id)).slice(0, limit);
}

/** Lens-local reads through the existing getRun route; never written to controller state or storage. */
function useMissingRuns(controller: DesignCanvasController): Run[] {
  const [extra, setExtra] = useState<Run[]>([]);
  // Keyed on controller state only, so each lens-local read does not restart the loop.
  const missing = missingStoryboardRuns(controller.state.areas, controller.state.runs), key = missing.join(' ');
  useEffect(() => {
    if (!missing.length) return;
    let live = true;
    void (async () => {
      for (let index = 0; index < missing.length && live; index += 4) {
        const values = await Promise.allSettled(missing.slice(index, index + 4).map(id => controller.api.request<Run>('getRun', { params: { id } })));
        const read = values.flatMap(value => value.status === 'fulfilled' ? [value.value] : []);
        if (live && read.length) setExtra(previous => [...previous.filter(run => !read.some(value => value.runId === run.runId)), ...read]);
      }
    })();
    return () => { live = false; };
  }, [controller, key]);
  return extra;
}

/** Show actionable states first and omit zero counters without changing the projection. */
export function storyboardStatusSummary(counts: readonly [number, number, number, number, number]): string {
  const labels = [rowsText.queued, rowsText.running, rowsText.waiting, rowsText.verification, rowsText.ended];
  return [2, 3, 1, 0, 4].filter(index => counts[index]! > 0).map(index => `${labels[index]} ${counts[index]}`).join(' · ') || storyboardText.notStarted;
}

/** The project-wide presentation lens. Only selecting an area leaves this read-only projection. */
export function Storyboard({ controller, onSelect, onClose, anchors }: { controller: DesignCanvasController; onSelect(areaId: string): void; onClose(): void; /** Anchor contents already read by the canvas. */ anchors?: ReadonlyMap<string, AnchorV1> }) {
  const element = useRef<HTMLElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const previewUrl = useCallback((ref: Parameters<DesignCanvasController['previewUrl']>[0]) => controller.previewUrl(ref), [controller]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    element.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const extra = useMissingRuns(controller);
  const items = projectStoryboard(controller.state.areas, extra.length ? [...controller.state.runs, ...extra] : controller.state.runs, controller.state.artifacts, anchors, controller.state.resources ?? []);
  return h('section', { ref: element, id: 'project-storyboard', className: 'project-storyboard', role: 'dialog', 'aria-modal': true, 'aria-label': storyboardText.title,
    onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close.current(); }
      if (event.key === 'Tab') {
        const buttons = [...(element.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const first = buttons[0], last = buttons.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    } },
    h('header', { className: 'storyboard-heading' }, h('div', {}, h('h2', {}, storyboardText.title), h('p', { className: 'storyboard-purpose' }, storyboardText.purpose)), h('button', { type: 'button', onClick: onClose }, storyboardText.close)),
    items.length ? h('ul', { className: 'storyboard-areas', 'aria-label': storyboardText.areas }, ...items.map(({ area, counts, anchorCounts, loaded, total, adopted, decisions }) => h('li', { key: area.areaId, 'data-area-id': area.areaId, 'aria-current': area.areaId === controller.active?.areaId ? 'location' : undefined },
      area.areaId === controller.active?.areaId && h('span', { className: 'storyboard-current' }, storyboardText.current),
      h(StageStripCard, { data: { title: area.title, kindText: rowsText.overviewCount(area.runRefs.length), details: [counts ? storyboardStatusSummary(counts) : storyboardText.countsLoading(loaded, total), ...(anchorCounts.confirmed + anchorCounts.stale + anchorCounts.tension ? [attentionText.anchorCounts(anchorCounts.confirmed, anchorCounts.stale, anchorCounts.tension)] : [])], adopted, previewUrl, decisions, openLabel: storyboardText.openArea(area.title), open: () => onSelect(area.areaId) } }))))
      : h('p', { className: 'storyboard-empty' }, storyboardText.empty));
}

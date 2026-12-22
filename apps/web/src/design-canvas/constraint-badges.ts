// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { Artifact, ArtifactRef, CanvasPlacement, CanvasTaskArea, DesignResource } from '@aimo/contracts/web';
import { anchorRefKey, anchorTension, storedPlacementArtifact, tensionLabel, type AnchorCollection, type AnchorEntry, type AnchorSourceRef, type AnchorV1 } from './anchor-model.js';
import { anchorRequirement, anchorStateClass, useAnchorZoom } from './anchor-card.js';
import { staleAnchors, staleReasonText, type AttentionLevel, type StaleInput, type StaleReason } from './attention.js';
import { attentionText } from './attention.text.js';
import { constraintText } from './constraint-authoring.text.js';
import { documentResource } from './constraint-authoring.js';
import { prefillDock } from './dialogue-dock.js';
import type { DesignCanvasController } from './controller.js';

/**
 * Constraints shown where they act (constraint-authoring D5/D6/D8): a badge on the target card, the dock's
 * "constraints n" chip and the "still holds" confirmation. Everything here is derived from canvas data; nothing is stored
 * except two one-time hint flags in localStorage.
 */

const resourceIds = (anchor: AnchorV1): Set<string> => new Set([...anchor.assetRefs.map(value => value.ref), ...anchor.state.evidenceRefs, ...anchor.constraint?.sourceRefs ?? []]
  .flatMap(ref => ref.kind === 'resource' ? [ref.resourceRef.resourceId] : []));

/**
 * Which placed cards each constraint sits on: a scalar target on the exact artifact card; a host target on the live
 * document card whose resource it cites. Anchor cards themselves carry no badge.
 */
export function constraintsByTarget(heads: Iterable<Pick<AnchorEntry, 'ref' | 'anchor'>>, placements: readonly CanvasPlacement[], artifacts: readonly Artifact[], resources: readonly DesignResource[]): Map<string, Array<Pick<AnchorEntry, 'ref' | 'anchor'>>> {
  const byArtifact = new Map<string, Array<Pick<AnchorEntry, 'ref' | 'anchor'>>>(), byResource = new Map<string, Array<Pick<AnchorEntry, 'ref' | 'anchor'>>>();
  const push = (map: typeof byArtifact, key: string, entry: Pick<AnchorEntry, 'ref' | 'anchor'>) => map.set(key, [...map.get(key) ?? [], entry]);
  for (const entry of heads) {
    const target = entry.anchor.target as { type?: string; artifactRef?: ArtifactRef };
    if (['artifact.scalar', 'artifact.region', 'artifact.text', 'artifact.whole'].includes(target?.type ?? '') && target.artifactRef) push(byArtifact, anchorRefKey(target.artifactRef), entry);
    else for (const id of resourceIds(entry.anchor)) push(byResource, id, entry);
  }
  const result = new Map<string, Array<Pick<AnchorEntry, 'ref' | 'anchor'>>>();
  for (const placement of placements) {
    const ref = placement.resourceRef;
    let found: Array<Pick<AnchorEntry, 'ref' | 'anchor'>> | undefined;
    if (ref.kind === 'document') { const live = ref.target && documentResource(ref.target, resources); found = live && byResource.get(live.resourceId); }
    else if (ref.kind === 'resource' && resources.find(value => value.resourceId === ref.resourceId)?.kind === 'live_document') found = byResource.get(ref.resourceId);
    else { const artifact = storedPlacementArtifact(placement, artifacts, resources); found = artifact && byArtifact.get(anchorRefKey(artifact)); }
    if (found?.length) result.set(placement.placementId, found);
  }
  return result;
}

/**
 * D8: "still holds" rests the observation on the results that replaced its basis (or on the document's current
 * version), so the derived rule stops flagging it. Target and condition are unchanged; a cited resource only moves
 * to its current contentVersion, which the server compares as evidence (canonicalizeRequirement), so it keeps the state.
 */
export function stillHoldsContent(anchor: AnchorV1, input: Omit<StaleInput, 'anchors'>): AnchorV1 {
  const next = structuredClone(anchor);
  for (let step = 0; step < 16; step++) {
    const reason = staleAnchors({ ...input, anchors: new Map([[next.anchorId, next]]) }).get(next.anchorId);
    if (!reason) break;
    if (reason.reason === 'artifact') {
      if (next.state.evidenceRefs.length >= 16) break;
      next.state.evidenceRefs = [...next.state.evidenceRefs, { kind: 'artifact', artifactRef: reason.descendant }];
    } else {
      const current = input.resources.find(value => value.resourceId === reason.resourceId)?.contentVersion;
      if (!current) break;
      const bump = (ref: AnchorSourceRef): AnchorSourceRef => ref.kind === 'resource' && ref.resourceRef.resourceId === reason.resourceId ? { ...ref, resourceRef: { ...ref.resourceRef, contentVersion: current } } : ref;
      next.state.evidenceRefs = next.state.evidenceRefs.map(bump);
      next.assetRefs = next.assetRefs.map(value => ({ ...value, ref: bump(value.ref) }));
      if (next.constraint) next.constraint = { ...next.constraint, sourceRefs: next.constraint.sourceRefs.map(bump) };
    }
  }
  return next;
}

/** Publishes the person's "still holds" version on the head. */
export async function confirmStillHolds(controller: DesignCanvasController, area: CanvasTaskArea, head: Pick<AnchorEntry, 'ref' | 'anchor'>): Promise<void> {
  controller.assertMutable(area.areaId);
  const content = stillHoldsContent(head.anchor, { runRefs: area.runRefs, runs: controller.state.runs, artifacts: controller.state.artifacts, resources: controller.state.resources });
  await controller.api.request('publishAnchor', { params: { id: controller.state.projectId }, body: { parentAnchorRef: head.ref, content: JSON.stringify({ ...content, parentAnchorRef: head.ref }) } });
  await controller.refreshCanvas();
}

export function constraintStatus(anchor: AnchorV1, stale: boolean): string { return stale ? attentionText.stale : tensionLabel(anchorTension(anchor)); }
export function constraintLine(anchor: AnchorV1, stale: boolean): string { return constraintText.badge(anchor.title, anchor.constraint ? anchorRequirement(anchor) : '', constraintStatus(anchor, stale)).replace(/\s{2,}/g, ' '); }

interface BadgeEntry { head: Pick<AnchorEntry, 'ref' | 'anchor'>; stale?: { reason: StaleReason; text: string } }
function ConstraintBadge({ controller, area, entry }: { controller: DesignCanvasController; area: CanvasTaskArea; entry: BadgeEntry }) {
  const { element, zoom } = useAnchorZoom(), anchor = entry.head.anchor, stale = !!entry.stale;
  const [busy, setBusy] = useState(false);
  const line = constraintLine(anchor, stale);
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  const act = (work: () => Promise<void>) => (event: React.MouseEvent) => {
    event.stopPropagation(); if (busy) return; setBusy(true);
    void work().catch(error => controller.report(error instanceof Error ? error : new Error(String(error)))).finally(() => setBusy(false));
  };
  return h('span', { ref: element as unknown as React.Ref<HTMLSpanElement>, className: `constraint-badge nodrag nopan ${anchorStateClass[anchorTension(anchor)]}${stale ? ' is-stale' : ''}${anchor.kind === 'intent' ? ' is-intent' : ''}`, 'data-anchor-id': anchor.anchorId, 'data-zoom': zoom,
    tabIndex: 0, title: entry.stale ? `${line}\n${entry.stale.text}` : line, 'aria-label': line, onDoubleClick: stop, onPointerDown: stop },
    h('span', { className: anchor.kind === 'intent' ? 'constraint-badge-intent' : 'constraint-badge-dot', 'aria-hidden': true }, anchor.kind === 'intent' ? '◇' : undefined),
    zoom !== 'overview' && h('span', { className: 'constraint-badge-text' }, line),
    entry.stale && h('span', { className: 'constraint-badge-detail', role: 'group', 'aria-label': entry.stale.text },
      h('strong', {}, entry.stale.text), h('small', {}, constraintText.staleHelp),
      h('span', { className: 'constraint-badge-actions' },
        h('button', { type: 'button', disabled: busy, onClick: act(() => prefillDock(controller, area.areaId, constraintText.recheckIntent(anchor.title))) }, constraintText.recheck),
        h('button', { type: 'button', className: 'is-primary', disabled: busy, onClick: act(() => confirmStillHolds(controller, area, entry.head)) }, constraintText.stillHolds))));
}

/** Badges for one card: the root passes the returned node beside the card's source chip. */
export function useConstraintBadges(controller: DesignCanvasController, area: CanvasTaskArea | undefined, collection: AnchorCollection, staleById: ReadonlyMap<string, StaleReason>, enabled: boolean): (placementId: string) => React.ReactNode {
  const { artifacts, resources, runs } = controller.state;
  const byPlacement = useMemo(() => area && enabled ? constraintsByTarget([...collection.latest.values()].map(group => group.head), area.placements, artifacts, resources) : new Map<string, Array<Pick<AnchorEntry, 'ref' | 'anchor'>>>(), [area?.placements, enabled, collection, artifacts, resources]);
  return useCallback((placementId: string) => {
    const heads = byPlacement.get(placementId);
    if (!area || !heads?.length) return undefined;
    return h('span', { className: 'constraint-badges' }, ...heads.map(head => {
      const reason = staleById.get(head.anchor.anchorId);
      return h(ConstraintBadge, { key: head.anchor.anchorId, controller, area, entry: { head, ...(reason ? { stale: { reason, text: staleReasonText(reason, area.runRefs, runs) } } : {}) } });
    }));
  }, [byPlacement, staleById, area, runs, controller]);
}

/** The dock's list: constraints in the impact circle of what is addressed (D5), "needs review" first, at most five. */
export interface DockConstraint { id: string; anchorId: string; title: string; line: string; stale?: string }
export interface DockConstraintView { areaId?: string; items: DockConstraint[]; total: number }
const dockViews = new WeakMap<DesignCanvasController, { value: DockConstraintView; listeners: Set<() => void> }>();
const dockView = (controller: DesignCanvasController) => {
  let view = dockViews.get(controller);
  if (!view) { view = { value: { items: [], total: 0 }, listeners: new Set() }; dockViews.set(controller, view); }
  return view;
};
export function dockConstraintItems(attention: ReadonlyMap<string, AttentionLevel>, shown: ReadonlyMap<string, AnchorV1>, stale: ReadonlyMap<string, StaleReason>, reasonText: (reason: StaleReason) => string): DockConstraint[] {
  const near = [...shown].filter(([id]) => attention.get(id) === 'near' || attention.get(id) === 'focus');
  const pool = near.length ? near : [...shown];
  const seen = new Set<string>();
  const rank = (anchor: AnchorV1) => stale.has(anchor.anchorId) ? 0 : anchorTension(anchor) === 'has_tension' ? 1 : 2;
  return pool.filter(([, anchor]) => !seen.has(anchor.anchorId) && !!seen.add(anchor.anchorId))
    .sort(([, a], [, b]) => rank(a) - rank(b) || a.title.localeCompare(b.title)).slice(0, 5)
    .map(([id, anchor]) => { const reason = stale.get(anchor.anchorId); return { id, anchorId: anchor.anchorId, title: anchor.title, line: constraintLine(anchor, !!reason), ...(reason ? { stale: reasonText(reason) } : {}) }; });
}
/** Root publishes the derived list once per change; the dock (outside React Flow) subscribes. */
export function useDockConstraints(controller: DesignCanvasController, area: CanvasTaskArea | undefined, attention: ReadonlyMap<string, AttentionLevel>, shown: ReadonlyMap<string, AnchorV1>, stale: ReadonlyMap<string, StaleReason>, total: number): void {
  const runs = controller.state.runs;
  const items = useMemo(() => area ? dockConstraintItems(attention, shown, stale, reason => staleReasonText(reason, area.runRefs, runs)) : [], [area?.areaId, area?.runRefs, attention, shown, stale, runs]);
  const key = JSON.stringify([area?.areaId, items, total]);
  useEffect(() => {
    const view = dockView(controller);
    view.value = { ...(area ? { areaId: area.areaId } : {}), items, total };
    for (const listener of view.listeners) listener();
  }, [controller, key]);
}

const hintKey = (name: 'empty' | 'first') => `aimo.hint.constraints.${name}`;
const hintSeen = (name: 'empty' | 'first'): boolean => { try { return localStorage.getItem(hintKey(name)) === '1'; } catch { return true; } };
const markHint = (name: 'empty' | 'first'): void => { try { localStorage.setItem(hintKey(name), '1'); } catch { /* optional */ } };

/** The address-row chip "constraints n" and its list below the address, as the reference chip does (no third dock row). */
export function DockConstraints({ controller, areaId }: { controller: DesignCanvasController; areaId: string }) {
  const view = dockView(controller);
  const value = useSyncExternalStore(useCallback((listener: () => void) => { view.listeners.add(listener); return () => { view.listeners.delete(listener); }; }, [view]), () => view.value, () => view.value);
  const items = value.areaId === areaId ? value.items : [], total = value.areaId === areaId ? value.total : 0;
  const [open, setOpen] = useState(false), [firstHint, setFirstHint] = useState(false);
  // The first constraint of a project explains itself once; the empty state explains how to make one.
  useEffect(() => { if (total > 0 && !hintSeen('first')) { setFirstHint(true); setOpen(true); } }, [total > 0]);
  const close = () => { if (firstHint) { markHint('first'); setFirstHint(false); } setOpen(false); };
  const title = items.length ? constraintText.maybeAffects(items.map(item => item.title).join(constraintText.listSeparator)) : total ? constraintText.dockList : constraintText.hintEmpty;
  const fresh = !total && !hintSeen('empty');
  return h('span', { className: 'aimo-dock-constraint-wrap' },
    h('button', { type: 'button', className: `aimo-dock-constraint-count${items.some(item => item.stale) ? ' is-stale' : ''}${fresh ? ' is-new' : ''}`, 'aria-expanded': open, title,
      onClick: () => { if (fresh) markHint('empty'); if (open) close(); else setOpen(true); } }, constraintText.dockChip(items.length)),
    open && h('div', { className: 'aimo-dock-constraints', role: 'list', 'aria-label': constraintText.dockList },
      firstHint && h('p', { className: 'aimo-dock-constraint-hint', role: 'note' }, constraintText.hintFirst, h('button', { type: 'button', onClick: close }, constraintText.dismiss)),
      !total && h('p', { className: 'aimo-dock-constraint-hint', role: 'note' }, constraintText.hintEmpty),
      total > 0 && !items.length && h('p', { className: 'aimo-dock-constraint-hint' }, constraintText.dockEmpty),
      ...items.map(item => h('span', { key: item.id, className: `aimo-dock-constraint${item.stale ? ' is-stale' : ''}`, role: 'listitem', title: item.stale ?? item.line, 'data-anchor-id': item.anchorId },
        h('span', {}, item.line), item.stale && h('small', {}, item.stale)))));
}

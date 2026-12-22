// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Artifact, ArtifactRef, CanvasPlacement, CanvasTaskArea, DesignResource, Run } from '@aimo/contracts/web';
import { anchorRefKey, anchorTension, isAnchorArtifact, isUnverifiedAnchorUpload, latestByAnchorId, storedPlacementArtifact, type AnchorEntry, type AnchorSourceRef, type AnchorTension, type AnchorV1 } from './anchor-model.js';
import { attentionText } from './attention.text.js';

/**
 * Attention decays by impact distance, never by time (attention-model.md, D17). Everything here is derived from the
 * data already on the canvas; nothing is stored, and no timestamp is compared.
 */

/** Why an observed anchor needs review: a descendant result in this area, or a resource whose content moved on. */
export type StaleReason =
  | { reason: 'artifact'; byRunId: string; ref: ArtifactRef; descendant: ArtifactRef }
  | { reason: 'resource'; resourceId: string };

const DEPENDENCY_PURPOSES: ReadonlySet<string> = new Set(['input', 'requirement', 'recipe']);
const sourceIdentity = (ref: AnchorSourceRef): string => ref.kind === 'artifact' ? `a:${anchorRefKey(ref.artifactRef)}` : `r:${JSON.stringify([ref.resourceRef.resourceId, ref.resourceRef.contentVersion])}`;

/**
 * What an observation rests on: the scalar target, the requirement's sources, the evidence and the input /
 * requirement / recipe asset refs. A projection and output / context refs are presentation, not basis.
 */
export function anchorDependencies(anchor: AnchorV1): AnchorSourceRef[] {
  const target = anchor.target as { type?: unknown; artifactRef?: ArtifactRef } | null;
  const scalar: AnchorSourceRef[] = target && typeof target === 'object' && ['artifact.scalar', 'artifact.region', 'artifact.text', 'artifact.whole'].includes(target.type as string) && target.artifactRef ? [{ kind: 'artifact', artifactRef: target.artifactRef }] : [];
  const projection = anchor.projection ? anchorRefKey(anchor.projection) : undefined;
  const refs = [...scalar, ...(anchor.constraint?.sourceRefs ?? []), ...anchor.state.evidenceRefs, ...anchor.assetRefs.filter(value => DEPENDENCY_PURPOSES.has(value.purpose)).map(value => value.ref)]
    .filter(ref => ref.kind !== 'artifact' || anchorRefKey(ref.artifactRef) !== projection);
  return [...new Map(refs.map(ref => [sourceIdentity(ref), ref])).values()];
}

export interface StaleInput {
  /** Head version per key (anchorId or placementId). */
  anchors: ReadonlyMap<string, AnchorV1>;
  /** The turns whose outputs count, in area order. Other areas' turns are alternatives, not replacements. */
  runRefs: readonly string[];
  runs: readonly Pick<Run, 'runId' | 'artifactRefs' | 'deliverableRefs'>[];
  artifacts: readonly Pick<Artifact, 'artifactId' | 'version' | 'availability' | 'parentRefs' | 'sourceRunId' | 'mediaType' | 'name'>[];
  resources: readonly Pick<DesignResource, 'resourceId' | 'contentVersion'>[];
}

/** Observed anchors whose basis was replaced. Several causes resolve to the earliest turn in area order. */
export function staleAnchors({ anchors, runRefs, runs, artifacts, resources }: StaleInput): Map<string, StaleReason> {
  const runById = new Map(runs.map(run => [run.runId, run])), artifactByKey = new Map(artifacts.map(value => [anchorRefKey(value), value]));
  const currentVersion = new Map(resources.map(value => [value.resourceId, value.contentVersion]));
  // Parent ref → its available descendants produced by this area's turns, earliest turn first.
  const descendants = new Map<string, Array<{ byRunId: string; descendant: ArtifactRef }>>();
  for (const runId of runRefs) {
    const run = runById.get(runId); if (!run) continue;
    const seen = new Set<string>();
    for (const ref of [...run.artifactRefs ?? [], ...run.deliverableRefs ?? []]) {
      const key = anchorRefKey(ref), child = artifactByKey.get(key);
      if (seen.has(key) || !child || child.availability !== 'available' || isAnchorArtifact(child)) continue;
      seen.add(key);
      for (const parent of child.parentRefs ?? []) {
        const list = descendants.get(anchorRefKey(parent)) ?? [];
        list.push({ byRunId: child.sourceRunId ?? runId, descendant: { artifactId: child.artifactId, version: child.version } });
        descendants.set(anchorRefKey(parent), list);
      }
    }
  }
  const order = new Map(runRefs.map((id, index) => [id, index]));
  const result = new Map<string, StaleReason>();
  for (const [id, anchor] of anchors) {
    if (anchor.state.status !== 'observed') continue;
    const dependencies = anchorDependencies(anchor);
    const basis = new Set(dependencies.flatMap(ref => ref.kind === 'artifact' ? [anchorRefKey(ref.artifactRef)] : []));
    let replaced: Extract<StaleReason, { reason: 'artifact' }> | undefined, moved: StaleReason | undefined;
    for (const ref of dependencies) {
      if (ref.kind === 'artifact') {
        // What the observing turn read or produced is the observation's own basis, not a later change.
        const found = (descendants.get(anchorRefKey(ref.artifactRef)) ?? []).find(entry => !basis.has(anchorRefKey(entry.descendant)) && entry.byRunId !== anchor.state.sourceRunId);
        if (found && (!replaced || (order.get(found.byRunId) ?? Infinity) < (order.get(replaced.byRunId) ?? Infinity))) replaced = { reason: 'artifact', byRunId: found.byRunId, ref: ref.artifactRef, descendant: found.descendant };
      } else if (!moved) {
        // The same rule as asset-linkage: a known different version is a different input; an unknown one stays quiet.
        const current = currentVersion.get(ref.resourceRef.resourceId);
        if (current && current !== ref.resourceRef.contentVersion) moved = { reason: 'resource', resourceId: ref.resourceRef.resourceId };
      }
    }
    const reason = replaced ?? moved;
    if (reason) result.set(id, reason);
  }
  return result;
}

export type AttentionLevel = 'focus' | 'near' | 'far' | 'archive';
export type AttentionLens = 'working' | 'present';
export interface AttentionRow { runId: string; /** Task card first, then its results and slots. */ members: readonly string[]; terminal: boolean; waiting: boolean; /** The turn this one continues or branches from. */ sourceRunId?: string }
export interface AttentionAnchor { id: string; anchorId: string; tension: AnchorTension }
export interface AttentionInput {
  lens: AttentionLens;
  /** Selected / hovered cards, or the turn the dock addresses. */
  focus: readonly string[];
  rows: readonly AttentionRow[];
  anchors: readonly AttentionAnchor[];
  stale: ReadonlyMap<string, StaleReason>;
  neighbors(id: string): Iterable<string>;
  /** What a person placed, opened, locked or addresses: never folded away. */
  pinned: ReadonlySet<string>;
}

/**
 * Focus, its impact circle, the far ring and the archive. Rows take one level for all their members. Without a
 * focus the working lens has no centre and assigns nothing.
 */
export function attentionLevels({ lens, focus, rows, anchors, stale, neighbors, pinned }: AttentionInput): Map<string, AttentionLevel> {
  const levels = new Map<string, AttentionLevel>();
  const rowOf = new Map<string, AttentionRow>(), rowById = new Map(rows.map(row => [row.runId, row]));
  for (const row of rows) for (const id of row.members) rowOf.set(id, row);
  const rank: Record<AttentionLevel, number> = { focus: 3, near: 2, far: 1, archive: 0 };
  const raise = (id: string, level: AttentionLevel) => {
    const row = rowOf.get(id), ids = row ? row.members : [id];
    for (const member of ids) { const current = levels.get(member); if (!current || rank[level] > rank[current]) levels.set(member, level); }
  };
  if (lens === 'working') {
    const centre = [...new Set(focus)];
    if (!centre.length) return levels;
    const focusRows = new Set(centre.flatMap(id => rowOf.get(id) ?? []));
    for (const id of centre) raise(id, 'focus');
    const sources = new Set([...centre, ...[...focusRows].flatMap(row => row.members)]);
    for (const id of sources) for (const neighbor of neighbors(id)) raise(neighbor, 'near');
    for (const row of focusRows) { const source = row.sourceRunId && rowById.get(row.sourceRunId); if (source) raise(source.members[0]!, 'near'); }
    const focusRuns = new Set([...focusRows].map(row => row.runId));
    for (const anchor of anchors) { const reason = stale.get(anchor.anchorId); if (reason?.reason === 'artifact' && focusRuns.has(reason.byRunId)) raise(anchor.id, 'near'); }
  }
  for (const row of rows) if (row.waiting) raise(row.members[0]!, 'near');
  for (const anchor of anchors) {
    if (levels.has(anchor.id)) continue;
    const marked = stale.has(anchor.anchorId) || anchor.tension === 'has_tension';
    levels.set(anchor.id, lens === 'present' ? marked ? 'near' : 'far' : marked || anchor.tension !== 'satisfied' ? 'far' : 'archive');
  }
  // Only finished turns go to the archive; one still running or waiting stays in view.
  for (const row of rows) if (!levels.has(row.members[0]!)) for (const id of row.members) levels.set(id, row.terminal ? 'archive' : 'far');
  for (const [id, level] of levels) if (level === 'archive' && (pinned.has(id) || rowOf.get(id)?.members.some(member => pinned.has(member)))) {
    const row = rowOf.get(id);
    for (const member of row ? row.members : [id]) levels.set(member, 'far');
  }
  return levels;
}

/**
 * Consecutive archived turns of one column merge into one strip, the way projectStageStrips merges consecutive
 * settled turns. Turns without a card do not break a run of folded ones.
 */
export function archiveGroups(runRefs: readonly string[], archived: ReadonlySet<string>, column: ReadonlyMap<string, number>): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  for (const runId of runRefs) {
    if (!column.has(runId)) continue;
    if (!archived.has(runId)) { if (current.length) groups.push(current); current = []; continue; }
    if (current.length && column.get(current[0]!) !== column.get(runId)) { groups.push(current); current = []; }
    current.push(runId);
  }
  if (current.length) groups.push(current);
  return groups;
}

/** First sentence of an intent, short enough for one reason line. */
export function intentLead(intent: string, max = 24): string {
  const first = intent.split(/[\u3002.!?\uff01\uff1f\n]/, 1)[0]!.trim();
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

/** One line under the anchor's status: the turn that replaced its basis, or the host document. */
export function staleReasonText(reason: StaleReason, runRefs: readonly string[], runs: readonly Pick<Run, 'runId' | 'frozenInput'>[]): string {
  if (reason.reason === 'resource') return attentionText.reasonHost;
  const index = runRefs.indexOf(reason.byRunId), run = runs.find(value => value.runId === reason.byRunId);
  return index < 0 ? attentionText.reasonOtherRun : attentionText.reasonRun(index + 1, run ? intentLead(run.frozenInput.intent) : '');
}

export interface AnchorCounts { confirmed: number; stale: number; tension: number }
/**
 * Storyboard counts for one area: the anchors placed there whose contents are already read. Staleness counts
 * descendants from any area of the project, so shared anchors show up wherever they are placed.
 */
export function areaAnchorCounts(area: CanvasTaskArea, areas: readonly CanvasTaskArea[], runs: StaleInput['runs'], artifacts: readonly Artifact[], resources: readonly DesignResource[], contents: ReadonlyMap<string, AnchorV1>): AnchorCounts {
  const counts: AnchorCounts = { confirmed: 0, stale: 0, tension: 0 };
  const placedIds = new Set(area.placements.flatMap((placement: CanvasPlacement) => {
    const artifact = storedPlacementArtifact(placement, artifacts, resources), anchor = artifact && contents.get(anchorRefKey(artifact));
    return anchor ? [anchor.anchorId] : [];
  }));
  if (!placedIds.size) return counts;
  const entries: AnchorEntry[] = artifacts.flatMap(artifact => {
    const anchor = isAnchorArtifact(artifact) && artifact.availability === 'available' ? contents.get(anchorRefKey(artifact)) : undefined;
    return anchor && placedIds.has(anchor.anchorId) ? [{ ref: { artifactId: artifact.artifactId, version: artifact.version }, anchor, createdAt: artifact.createdAt, trustedAuthors: !isUnverifiedAnchorUpload(artifact) }] : [];
  });
  const heads = new Map([...latestByAnchorId(entries)].map(([id, group]) => [id, group.head.anchor]));
  const stale = staleAnchors({ anchors: heads, runRefs: areas.flatMap(value => value.runRefs), runs, artifacts, resources });
  for (const [id, anchor] of heads) {
    if (stale.has(id)) counts.stale++;
    else { const tension = anchorTension(anchor); if (tension === 'has_tension') counts.tension++; else if (tension === 'satisfied') counts.confirmed++; }
  }
  return counts;
}

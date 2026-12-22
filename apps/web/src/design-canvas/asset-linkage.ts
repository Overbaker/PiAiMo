// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Artifact, ArtifactRef, BoardCard, CanvasPlacement, DesignIntentPurpose, DesignResource, Run } from '@aimo/contracts/web';
import { purposeLabel } from './intent-links.js';
import type { LocalDraftRecord } from '../local-drafts/store.js';
import { anchorAssetRefs, isAnchorArtifact, type AnchorV1 } from './anchor-model.js';
import { pick } from '../i18n.js';

// The lane explicitly owns this file and requests a header dictionary; extract this bilingual table on i18n merge.
export const assetLinkageTextByLocale = { zh: {
    listSeparator: '、', // han-allow: inline copy table entry (list separator), migrated with the table to asset-linkage.text.ts on i18n merge
  tension: '张力', address: (title: string) => `对着：${title}`, attached: (title: string) => `挂在：${title}`, // han-allow: Bilingual pick table kept inline under the user's lane file scope.
  more: (first: string, count: number) => `${first}${count > 1 ? ` +${count - 1}` : ''}`,
  projection: '换投影', reference: '作为输入引用', link: '关联到…', // han-allow: Bilingual pick table kept inline under the user's lane file scope.
  projections: ['表格', '平面', '剖切', '立面着色'], // han-allow: Bilingual pick table kept inline under the user's lane file scope.
  projectionIntent: (title: string, type: string) => `把 ${title} 换成 ${type} 投影`, // han-allow: Bilingual pick table kept inline under the user's lane file scope.
}, en: {
    listSeparator: ', ',
  tension: 'Tension', address: (title: string) => `Addressing: ${title}`, attached: (title: string) => `Attached to: ${title}`,
  more: (first: string, count: number) => `${first}${count > 1 ? ` +${count - 1}` : ''}`,
  projection: 'Change projection', reference: 'Reference as input', link: 'Link to…',
  projections: ['Table', 'Plan', 'Section', 'Colored elevation'],
  projectionIntent: (title: string, type: string) => `Change ${title} to a ${type} projection`,
} };
export const assetLinkageText = pick(assetLinkageTextByLocale);

export const anchorArtifactKey = (ref: ArtifactRef): string => JSON.stringify([ref.artifactId, ref.version]);

/** Exact frozen inputs, never the current draft or the run's outputs. */
export function attachedAnchorArtifacts(run: Pick<Run, 'frozenInput'>, artifacts: readonly Artifact[]): Artifact[] {
  const inputs = new Set((run.frozenInput.inputArtifactRefs ?? []).map(anchorArtifactKey));
  const seen = new Set<string>();
  return artifacts.filter(artifact => {
    const key = anchorArtifactKey(artifact);
    if (!inputs.has(key) || seen.has(key) || !isAnchorArtifact(artifact)) return false;
    seen.add(key); return true;
  }).sort((a, b) => (run.frozenInput.inputArtifactRefs ?? []).findIndex(ref => anchorArtifactKey(ref) === anchorArtifactKey(a)) - (run.frozenInput.inputArtifactRefs ?? []).findIndex(ref => anchorArtifactKey(ref) === anchorArtifactKey(b)));
}

export interface AssetLinkageInput {
  anchors: ReadonlyMap<string, AnchorV1>;
  runs: readonly Pick<Run, 'runId' | 'frozenInput'>[];
  references: readonly BoardCard[];
  placements: readonly CanvasPlacement[];
  /** Resource cards resolve their artifact and exact content version through the existing catalog. */
  resources?: readonly DesignResource[];
  /** The same displayed-version resolver used when freezing new inputs. */
  resolveReference?: (placement: CanvasPlacement) => ArtifactRef | undefined;
  localDrafts?: readonly Pick<LocalDraftRecord, 'draftId' | 'artifact' | 'promoted'>[];
  /** The composition gate's purpose for one exact frozen input of a run (`inputPurposeOf`); absent keeps the fixed label. */
  inputPurpose?: (runId: string, input: ArtifactRef) => DesignIntentPurpose | undefined;
  /** A person's drawn intent link between the two cards; its own purpose wins, so the derived edge carries no AI label. */
  humanLinked?: (source: string, target: string) => boolean;
}
export interface TensionEdge { id: string; source: string; target: string; label: string }
export interface AssetLinkage {
  neighbors(id: string): Set<string>;
  highlightSets(focusIds: Iterable<string>): { highlight: Set<string>; dim: Set<string> };
  tensionEdges(focusIds: Iterable<string>): TensionEdge[];
  /** Derived "this turn referenced that card" edges (referenced card → intent card) touching a focused card; never stored. */
  referenceEdges(focusIds: Iterable<string>): ReferenceEdge[];
}
/** `label` is the gate's input purpose (focus-only, like the edge itself); absent means the fixed "reference" label. */
export interface ReferenceEdge { id: string; source: string; target: string; label?: string }

/** A fresh, direct adjacency projection. No graph ledger, placements, references or assets are mutated. */
export function assetLinkage({ anchors, runs, references, placements, resources = [], localDrafts = [], resolveReference, inputPurpose, humanLinked }: AssetLinkageInput): AssetLinkage {
  const ids = new Set(placements.map(value => value.placementId));
  const adjacency = new Map<string, Set<string>>(), artifacts = new Map<string, Set<string>>(), resourceCards = new Map<string, Set<string>>();
  const resourceById = new Map(resources.map(value => [value.resourceId, value]));
  const index = (map: Map<string, Set<string>>, key: string, id: string) => { const values = map.get(key) ?? new Set<string>(); values.add(id); map.set(key, values); };
  for (const placement of placements) {
    const ref = placement.resourceRef;
    if (!resolveReference && ref.kind === 'artifact' && ref.version) index(artifacts, anchorArtifactKey({ artifactId: ref.resourceId, version: ref.version }), placement.placementId);
    if (ref.kind === 'resource') {
      index(resourceCards, ref.resourceId, placement.placementId);
      const resource = resourceById.get(ref.resourceId), artifact = resource?.artifactRef ?? (resource?.location && 'upload' in resource.location ? resource.location.upload : undefined);
      if (!resolveReference && artifact) index(artifacts, anchorArtifactKey(artifact), placement.placementId);
    }
    const displayed = resolveReference?.(placement);
    if (displayed) index(artifacts, anchorArtifactKey(displayed), placement.placementId);
  }
  // A document's draft reference is its exact native snapshot; this also resolves aliases of artifact cards.
  for (const reference of references) if (ids.has(reference.cardId) && !anchors.has(reference.cardId)) index(artifacts, anchorArtifactKey(reference.artifactRef), reference.cardId);
  for (const draft of localDrafts) {
    if (draft.promoted) continue;
    const id = `local-${draft.draftId}`; ids.add(id);
    if (draft.artifact) index(artifacts, anchorArtifactKey(draft.artifact), id);
  }
  const connect = (left: string, right: string) => {
    if (left === right || !ids.has(left) || !ids.has(right)) return;
    index(adjacency, left, right); index(adjacency, right, left);
  };
  for (const [id, anchor] of anchors) {
    if (!ids.has(id)) continue;
    for (const ref of anchorAssetRefs(anchor)) {
      if (ref.kind === 'artifact') for (const asset of artifacts.get(anchorArtifactKey(ref.artifactRef)) ?? []) connect(id, asset);
      else {
        const resource = resourceById.get(ref.resourceRef.resourceId);
        // A known different version is a different input. Unknown catalog versions still name the resource card.
        if (resource?.contentVersion && resource.contentVersion !== ref.resourceRef.contentVersion) continue;
        for (const asset of resourceCards.get(ref.resourceRef.resourceId) ?? []) connect(id, asset);
      }
    }
  }
  const runById = new Map(runs.map(run => [run.runId, run])), tensions: TensionEdge[] = [], referenced: Array<ReferenceEdge & { runId: string; inputRefs: ArtifactRef[] }> = [];
  for (const placement of placements) {
    if (placement.resourceRef.kind !== 'task') continue;
    const run = runById.get(placement.resourceRef.resourceId); if (!run) continue;
    const seen = new Set<string>();
    for (const ref of run.frozenInput.inputArtifactRefs ?? []) for (const input of artifacts.get(anchorArtifactKey(ref)) ?? []) {
      connect(placement.placementId, input);
      if (!anchors.has(input) || seen.has(input)) continue;
      seen.add(input);
      tensions.push({ id: `anchor-tension:${JSON.stringify([placement.placementId, input])}`, source: placement.placementId, target: input, label: assetLinkageText.tension });
    }
    for (const resourceId of run.frozenInput.inputResourceIds ?? []) for (const input of resourceCards.get(resourceId) ?? []) connect(placement.placementId, input);
    // Every referenced card once (anchors already draw a tension edge to this card).
    const inputs = new Set([...(run.frozenInput.inputArtifactRefs ?? []).flatMap(ref => [...artifacts.get(anchorArtifactKey(ref)) ?? []]), ...(run.frozenInput.inputResourceIds ?? []).flatMap(id => [...resourceCards.get(id) ?? []])]);
    for (const input of inputs) if (input !== placement.placementId && ids.has(input) && !anchors.has(input)) {
      const inputRefs = (run.frozenInput.inputArtifactRefs ?? []).filter(ref => artifacts.get(anchorArtifactKey(ref))?.has(input));
      referenced.push({ id: `reference:${JSON.stringify([input, placement.placementId])}`, source: input, target: placement.placementId, runId: run.runId, inputRefs });
    }
  }
  return {
    neighbors: id => new Set(adjacency.get(id)),
    highlightSets(focusIds) {
      const focus = [...focusIds].filter(id => ids.has(id));
      const highlight = new Set<string>(), dim = new Set<string>();
      if (!focus.length) return { highlight, dim };
      for (const id of focus) { highlight.add(id); for (const neighbor of adjacency.get(id) ?? []) highlight.add(neighbor); }
      for (const id of ids) if (!highlight.has(id)) dim.add(id);
      return { highlight, dim };
    },
    tensionEdges(focusIds) {
      const focus = new Set(focusIds);
      return tensions.filter(edge => focus.has(edge.source) || focus.has(edge.target)).map(edge => ({ ...edge }));
    },
    referenceEdges(focusIds) {
      const focus = new Set(focusIds);
      // Purposes resolve at read time, so a composition that arrives later labels the edge without rebuilding the linkage.
      return referenced.filter(edge => focus.has(edge.source) || focus.has(edge.target)).map(({ runId, inputRefs, ...edge }) => {
        const purpose = humanLinked?.(edge.source, edge.target) ? undefined : inputRefs.map(ref => inputPurpose?.(runId, ref)).find(Boolean);
        return { ...edge, ...(purpose ? { label: purposeLabel(purpose) } : {}) };
      });
    },
  };
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { Artifact, DesignIntentPurpose, DesignRelationContext, DesignRelationContextEndpoint, DesignRelationContextLink, DesignRelationPurposeGateResult, RunIntent, ViewCaptureRecord } from '@aimo/contracts';
import { canonicalJson } from '@aimo/contracts';
import type { RunRecord } from '../records.js';
import type { ProjectGraphRelation, ProjectResource } from './model.js';

/** Relation context carries at most this many links; truncation is recorded. */
export const RELATION_CONTEXT_LIMIT = 50;
/** Purposes whose staleness marks the target side as affected; the others only inform. */
const PROPAGATING: ReadonlySet<DesignIntentPurpose> = new Set(['iterated_from', 'input_data', 'constraint']);

/** Options of the `link_purpose` decision gate, in contract order; `unspecified` is its fallback. */
export const LINK_PURPOSES: readonly DesignIntentPurpose[] = ['reference', 'constraint', 'input_data', 'iterated_from', 'compare', 'unspecified'];
/** Stored per suggested link; the evaluation record of a user override is derived from it. */
export interface LinkPurposeSuggestionRecord { relationId: string; projectId: string; sourceResourceId: string; targetResourceId: string; suggestion: DesignRelationPurposeGateResult; inputDigest: string; }
/** Written when the user confirms a gate suggestion with a different purpose. */
export interface DecisionOverrideRecord { gate: 'link_purpose'; projectId: string; relationId: string; suggested: DesignIntentPurpose; chosen: DesignIntentPurpose; principalId: string; at: string; }
const GATE_TITLE_LIMIT = 120, GATE_LINK_LIMIT = 20;

/**
 * Minimal `link_purpose` gate state (typed-decision-gates spec): both cards' kinds, titles cut to 120 characters and
 * media types, plus the existing links between the two cards. No file content, sketches, notes or prompts.
 */
export function linkPurposeState(source: { resource: ProjectResource; mediaType?: string }, target: { resource: ProjectResource; mediaType?: string }, relations: ProjectGraphRelation[]): Record<string, unknown> {
  const card = (value: { resource: ProjectResource; mediaType?: string }) => ({ kind: value.resource.kind, title: value.resource.title.slice(0, GATE_TITLE_LIMIT), mediaType: value.mediaType ?? null });
  const a = source.resource.resourceId, b = target.resource.resourceId;
  const existingLinks = relations.filter(relation => relation.sourceResourceId === a && relation.targetResourceId === b || relation.sourceResourceId === b && relation.targetResourceId === a)
    .sort((x, y) => x.relationId < y.relationId ? -1 : x.relationId > y.relationId ? 1 : 0).slice(0, GATE_LINK_LIMIT)
    .map(relation => ({ direction: relation.sourceResourceId === a ? 'source_to_target' : 'target_to_source', kind: relation.kind, ...(relation.purpose ? { purpose: relation.purpose, confirmed: relation.provenance === 'user' } : {}) }));
  return { source: card(source), target: card(target), existingLinks };
}

export const digestId = (prefix: string, ...parts: (string | number)[]): string => prefix + createHash('sha256').update(canonicalJson(parts)).digest('hex').slice(0, 40);
export const isIntentLink = (relation: ProjectGraphRelation): boolean => relation.kind === 'references' && relation.purpose !== undefined;
export const isConfirmedIntentLink = (relation: ProjectGraphRelation): boolean => isIntentLink(relation) && relation.provenance === 'user';

export interface VersionSources {
  /** Latest available artifact version per artifactId in the project. */
  latestArtifact(artifactId: string): Artifact | undefined;
  run(runId: string): RunRecord | undefined;
}

/**
 * Content version token of a resource's version series. It depends only on content
 * facts (artifact version, observed file hash, document generation, task outputs),
 * never on title or metadata revision, so renames do not make links stale.
 */
export function resourceContentVersion(resource: ProjectResource, sources: VersionSources): string | undefined {
  const artifactRef = resource.location && 'upload' in resource.location ? resource.location.upload : resource.artifactRef;
  if (artifactRef) {
    const latest = sources.latestArtifact(artifactRef.artifactId);
    return `artifact:${artifactRef.artifactId}@${Math.max(latest?.version ?? 0, artifactRef.version)}`;
  }
  if (resource.kind === 'file') return resource.observedVersion?.sha256;
  if (resource.kind === 'live_document') return resource.documentGeneration === undefined ? undefined : `generation:${resource.documentGeneration}`;
  if (resource.kind === 'task' && resource.runId) {
    const run = sources.run(resource.runId)?.run;
    if (!run) return undefined;
    const refs = [...run.artifactRefs, ...(run.deliverableRefs ?? [])].map(ref => `${ref.artifactId}@${ref.version}`).sort();
    return `run:${createHash('sha256').update(canonicalJson({ outcome: run.outcome, refs })).digest('hex').slice(0, 32)}`;
  }
  return undefined;
}

const differs = (bound: string | undefined, current: string | undefined): boolean => bound !== undefined && bound !== current;

/**
 * Staleness projection for intent links. Only content versions matter. Affected
 * resources follow propagating purposes from the target side; the visited set keeps
 * evaluation finite on cyclic link graphs. Nothing here schedules execution.
 */
export function projectIntentStaleness(relations: ProjectGraphRelation[], version: (resourceId: string) => string | undefined): ProjectGraphRelation[] {
  const downstream = new Map<string, string[]>();
  for (const relation of relations) if (isConfirmedIntentLink(relation) && PROPAGATING.has(relation.purpose!)) downstream.set(relation.sourceResourceId, [...(downstream.get(relation.sourceResourceId) ?? []), relation.targetResourceId]);
  return relations.map(relation => {
    if (!isIntentLink(relation)) return relation;
    const stale = differs(relation.sourceVersion, version(relation.sourceResourceId)) || differs(relation.targetVersion, version(relation.targetResourceId));
    if (!stale) return { ...relation, stale: false };
    if (!PROPAGATING.has(relation.purpose!)) return { ...relation, stale: true, affectedResourceIds: [] };
    const affected = new Set<string>(), pending = [relation.targetResourceId];
    while (pending.length && affected.size < 2000) {
      const current = pending.pop()!;
      if (affected.has(current)) continue;
      affected.add(current); pending.push(...(downstream.get(current) ?? []));
    }
    return { ...relation, stale: true, affectedResourceIds: [...affected].sort() };
  });
}

export interface RelationContextSnapshot {
  /** Input cards already checked for access. */
  inputResourceIds: string[];
  /** Only resources the actor may access in this project, excluding trashed ones. */
  accessible: Map<string, ProjectResource>;
  relations: ProjectGraphRelation[];
  version(resourceId: string): string | undefined;
  /** Whether the link's sketch may be disclosed; sketches never appear for links outside the first hop. */
  sketchVisible(relation: ProjectGraphRelation): boolean;
}

/**
 * Pure relation-context builder. Links are undirected: confirmed links incident to an
 * input card or to a one-hop neighbour of the input set are included. Inaccessible
 * endpoints drop the link. Output is deduplicated, ordered by (source, target, relation)
 * with code-unit comparison, and truncated to the first 50 links.
 */
export function buildRelationContext(snapshot: RelationContextSnapshot): DesignRelationContext {
  const inputs = new Set(snapshot.inputResourceIds.filter(resourceId => snapshot.accessible.has(resourceId)));
  const links = new Map<string, ProjectGraphRelation>();
  for (const relation of snapshot.relations) if (isConfirmedIntentLink(relation) && snapshot.accessible.has(relation.sourceResourceId) && snapshot.accessible.has(relation.targetResourceId)) links.set(relation.relationId, relation);
  const neighbours = new Set<string>();
  for (const relation of links.values()) {
    if (inputs.has(relation.sourceResourceId) && !inputs.has(relation.targetResourceId)) neighbours.add(relation.targetResourceId);
    if (inputs.has(relation.targetResourceId) && !inputs.has(relation.sourceResourceId)) neighbours.add(relation.sourceResourceId);
  }
  const near = (resourceId: string) => inputs.has(resourceId) || neighbours.has(resourceId);
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const selected = [...links.values()].filter(relation => near(relation.sourceResourceId) || near(relation.targetResourceId))
    .sort((a, b) => compare(a.sourceResourceId, b.sourceResourceId) || compare(a.targetResourceId, b.targetResourceId) || compare(a.relationId, b.relationId));
  const endpoint = (resourceId: string): DesignRelationContextEndpoint => {
    const resource = snapshot.accessible.get(resourceId)!, version = snapshot.version(resourceId);
    return { resourceId, kind: resource.kind, title: resource.title, ...(version ? { version } : {}), inInputSet: inputs.has(resourceId) };
  };
  const output = selected.slice(0, RELATION_CONTEXT_LIMIT).map((relation): DesignRelationContextLink => {
    const firstHop = inputs.has(relation.sourceResourceId) || inputs.has(relation.targetResourceId);
    const current = { source: snapshot.version(relation.sourceResourceId), target: snapshot.version(relation.targetResourceId) };
    return {
      relationId: relation.relationId, purpose: relation.purpose!,
      ...(relation.note ? { note: relation.note } : {}),
      ...(relation.sketchAnnotationRef && firstHop && snapshot.sketchVisible(relation) ? { sketchAnnotationRef: relation.sketchAnnotationRef } : {}),
      ...(relation.sourceVersion ? { sourceVersion: relation.sourceVersion } : {}),
      ...(relation.targetVersion ? { targetVersion: relation.targetVersion } : {}),
      stale: differs(relation.sourceVersion, current.source) || differs(relation.targetVersion, current.target),
      source: endpoint(relation.sourceResourceId), target: endpoint(relation.targetResourceId),
    };
  });
  return { schemaVersion: 'aimo/relation-context/v1', inputResourceIds: [...inputs].sort(compare), links: output, totalLinks: selected.length, truncated: selected.length > output.length };
}

/**
 * Prompt projection for the model. The frozen context is appended verbatim as
 * canonical JSON so retries and restarts deliver the same bytes.
 */
export function relationContextPrompt(context: DesignRelationContext | undefined): string {
  if (!context?.links.length) return '';
  return '\n\nRelation context (user-confirmed intent links between canvas cards; metadata only, it grants no access to file content, sketches of other cards or host writes):\n' + canonicalJson(context);
}

/** Text given to the model for an accepted run: the user's intent plus its frozen relation context. */
export function frozenIntentPrompt(intent: RunIntent, captures: readonly ViewCaptureRecord[] = []): string {
  const counts = new Map<string, number>();
  const marks = intent.annotations.map(mark => {
    const key = canonicalJson([mark.artifactRef, mark.pageId]), number = (counts.get(key) ?? 0) + 1; counts.set(key, number);
    const region = mark.kind === 'text' ? `point ${mark.position.x},${mark.position.y}`
      : `region ${Math.min(...mark.points.map(p => p.x))},${Math.min(...mark.points.map(p => p.y))}–${Math.max(...mark.points.map(p => p.x))},${Math.max(...mark.points.map(p => p.y))}`;
    const objects = mark.objectRefs === undefined ? '' : '; objects: ' + mark.objectRefs.slice(0, 20).map(object => `${object.id} ${JSON.stringify(object.name ?? '')} (${object.layer ?? ''})`).join(', ') + (mark.objectRefs.length > 20 ? ` +${mark.objectRefs.length - 20}` : '');
    return `#${number} [${region}] (${mark.artifactRef.artifactId} v${mark.artifactRef.version} ${mark.pageId}): ${JSON.stringify(mark.text ?? '')}${objects}`;
  });
  const views = captures.map(record => `${record.host?.product ?? 'Rhino'} view capture${record.units ? ` (${record.units.model})` : ''}: document ${canonicalJson(record.document)}; viewport ${JSON.stringify(record.viewportName)} (${record.viewportId}); display mode ${JSON.stringify(record.displayMode.name)}; projection ${record.projection}; camera ${canonicalJson(record.camera)}; selection ${record.selection.total}${record.selection.truncated ? ' (truncated)' : ''}: ${record.selection.objects.slice(0, 20).map(object => `${object.id} ${JSON.stringify(object.name)}${object.tags?.['IFC.Class'] ? ` [${object.tags['IFC.Class']}${object.tags['IFC.PredefinedType'] ? '.' + object.tags['IFC.PredefinedType'] : ''}${object.tags['AiMo.Function'] ? ' ' + object.tags['AiMo.Function'] : ''}]` : ''}`).join(', ')}`);
  return intent.intent + relationContextPrompt(intent.relationContext) + (marks.length ? '\n\nAnnotations:\n' + marks.join('\n') : '') + (views.length ? '\n\n' + views.join('\n') : '');
}

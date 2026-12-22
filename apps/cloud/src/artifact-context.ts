// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import { fail } from './store.js';
import { type ArtifactSliceRequest } from './artifact-slice.js';
import { readBoundedArtifactText } from './artifact-read-projection.js';

export interface SceneEvidenceRequest {
  groups: { name: string; layers?: string[]; objectIds?: string[] }[];
  sourceRefs?: ArtifactRef[];
  maxObjects?: number;
}
export interface ArtifactContextPort {
  authorize(ref: ArtifactRef): void;
  artifact(ref: ArtifactRef): Artifact;
  bytes(ref: ArtifactRef): Buffer;
  execution(id: string): { submit: { target: unknown; operationOrCode: unknown }; snapshot?: { outcome?: string; resultCompleteness?: string } } | undefined;
}
export interface ArtifactContextResult { mediaType: string; text?: string; image?: { data: string; mimeType: string }; notice?: string; }
const reference = { type: 'object', properties: { artifactId: { type: 'string' }, version: { type: 'integer', minimum: 1 } }, required: ['artifactId', 'version'], additionalProperties: false };
const strings = { type: 'array', items: { type: 'string', minLength: 1, maxLength: 256 }, minItems: 1, maxItems: 64 };
export const sceneEvidenceSchema = {
  type: 'object', additionalProperties: false, required: ['groups'], properties: {
    groups: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 128 }, layers: strings, objectIds: strings } } },
    sourceRefs: { type: 'array', maxItems: 7, items: reference }, maxObjects: { type: 'integer', minimum: 1, maximum: 64 },
  },
};
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_PACKET_BYTES = 32 * 1024;
const images = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const key = (ref: ArtifactRef) => `${ref.artifactId}:${ref.version}`;
const refOf = (a: Artifact): ArtifactRef => ({ artifactId: a.artifactId, version: a.version });
const record = (v: unknown): Record<string, unknown> | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const field = (v: Record<string, unknown>, name: string): unknown => v[name] ?? v[name[0]!.toLowerCase() + name.slice(1)];
const text = (v: unknown): string | null => typeof v === 'string' && v.length <= 256 ? v : null;
const native = (a: Artifact): boolean => /\.(3dm|gh|ghx|glb|gltf|dwg|dxf|step|stp|iges|igs|obj|fbx|stl|zip)$/i.test(a.name);
const textual = (a: Artifact): boolean => !native(a) && (a.mediaType.startsWith('text/') || ['json', 'code'].includes(a.kind) || a.mediaType === 'application/json');
function metadata(port: ArtifactContextPort, a: Artifact, reason: string): ArtifactContextResult {
  const execution = a.sourceExecutionId ? port.execution(a.sourceExecutionId) : undefined;
  return { mediaType: a.mediaType, text: JSON.stringify({ projection: 'artifact_metadata', artifactRef: refOf(a), name: a.name, kind: a.kind, mediaType: a.mediaType, size: a.size, contentHash: a.contentHash, availability: a.availability,
    sourceExecutionId: a.sourceExecutionId ?? null, previewRefs: a.previewRefs,
    verification: { storedContentHash: a.contentHash, executionOutcome: execution?.snapshot?.outcome ?? 'unknown', resultCompleteness: execution?.snapshot?.resultCompleteness ?? 'unknown', contentsInspected: false },
    retrieval: { method: 'POST', path: `/api/v1/artifacts/${encodeURIComponent(a.artifactId)}/download-ticket`, body: { version: a.version }, requiresAuthorization: true },
    notice: reason + ' This metadata confirms recorded availability, not geometry validity or visual inspection. Use authorized previews or host evidence for those claims.' }) };
}
function validateScene(scene: SceneEvidenceRequest): void {
  if (!scene || !Array.isArray(scene.groups) || scene.groups.length < 1 || scene.groups.length > 8 || (scene.sourceRefs !== undefined && (!Array.isArray(scene.sourceRefs) || scene.sourceRefs.length > 7)) || (scene.maxObjects !== undefined && (!Number.isInteger(scene.maxObjects) || scene.maxObjects < 1 || scene.maxObjects > 64))) fail(400, 'scene_projection_invalid', 'validation', 'Provide 1–8 scene groups, at most 7 additional sources, and a maxObjects budget of 1–64.');
  const names = new Set<string>();
  for (const group of scene.groups) {
    if (!group || typeof group.name !== 'string' || !group.name.trim() || group.name.length > 128 || names.has(group.name)) fail(400, 'scene_projection_invalid', 'validation', 'Scene group names must be distinct and bounded.');
    names.add(group.name);
    for (const list of [group.layers, group.objectIds]) if (list !== undefined && (!Array.isArray(list) || !list.length || list.length > 64 || list.some(v => typeof v !== 'string' || !v.length || v.length > 256))) fail(400, 'scene_projection_invalid', 'validation', 'Use bounded exact layer paths or object IDs; omitted selectors remain missing, never inferred from group names.');
  }
}
interface Payload { value: Record<string, unknown>; pointer: string; step?: number; }
function payloads(value: unknown): Payload[] {
  const root = record(value); if (!root) return [];
  const reports = field(root, 'Reports');
  if (Array.isArray(reports)) return reports.slice(0, 64).flatMap((v, i) => {
    const r = record(v); const p = r && field(r, 'Success') !== false && record(field(r, 'Payload'));
    return p ? [{ value: p, pointer: `/Reports/${i}/Payload`, step: i }] : [];
  });
  if (field(root, 'Success') === false || field(root, 'Ok') === false) return [];
  const p = record(field(root, 'Payload')); return [{ value: p ?? root, pointer: p ? '/Payload' : '' }];
}
function point(value: unknown): unknown {
  const p = record(value); if (!p) return null;
  const values = ['X', 'Y', 'Z'].map(name => field(p, name));
  return values.every(v => typeof v === 'number' && Number.isFinite(v)) ? values : null;
}
function projectObject(v: unknown, source: string, pointer: string) {
  const o = record(v); if (!o || !text(field(o, 'Id'))) return undefined;
  return { id: text(field(o, 'Id')), layer: text(field(o, 'Layer')), name: text(field(o, 'Name')), objectType: text(field(o, 'ObjectType')), bounds: { min: point(field(o, 'BoundingBoxMin')), max: point(field(o, 'BoundingBoxMax')) }, source, pointer };
}
function queryAt(operation: unknown, step?: number): Record<string, unknown> | undefined {
  let op = record(operation); if (op?.kind === 'sequence') op = record(Array.isArray(op.steps) ? op.steps[step ?? -1] : undefined);
  return op?.kind === 'operation' && ['query_objects', 'get_objects', 'get_objects_info'].includes(String(op.name)) ? op : undefined;
}
/** Only projects immutable, already authorized evidence. It grants no target or execution authority. */
export function readArtifactContext(port: ArtifactContextPort, ref: ArtifactRef, scene?: SceneEvidenceRequest, slice?: ArtifactSliceRequest, slices?: ArtifactSliceRequest[]): ArtifactContextResult {
  port.authorize(ref); const artifact = port.artifact(ref);
  if (scene && (slice !== undefined || slices !== undefined)) fail(400, 'artifact_projection_conflict', 'validation', 'Choose scene aggregation or a retained-content slice.');
  if (slice !== undefined || slices !== undefined) {
    if (native(artifact)) return metadata(port, artifact, 'Native content cannot be read through a text slice.');
    return readBoundedArtifactText(port, artifact, { slice, slices });
  }
  if (scene) return projectScene(port, artifact, scene);
  if (native(artifact) || !images.has(artifact.mediaType) && !textual(artifact)) return metadata(port, artifact, 'Native or unsupported format; binary content was not loaded into model context.');
  if (artifact.size > MAX_SOURCE_BYTES) return metadata(port, artifact, 'Artifact exceeds the model content budget; request a bounded scene projection for JSON or a smaller preview.');
  if (images.has(artifact.mediaType)) return { mediaType: artifact.mediaType, image: { data: port.bytes(ref).toString('base64'), mimeType: artifact.mediaType } };
  return readBoundedArtifactText(port, artifact);
}
function projectScene(port: ArtifactContextPort, primary: Artifact, scene: SceneEvidenceRequest): ArtifactContextResult {
  validateScene(scene);
  const refs = [refOf(primary), ...(scene.sourceRefs ?? [])].filter((ref, i, all) => all.findIndex(other => key(ref) === key(other)) === i);
  // Authorize every source before reading any source content; no projection widens artifact scope.
  for (const ref of refs) port.authorize(ref);
  const sources: Record<string, unknown>[] = [], allObjects: NonNullable<ReturnType<typeof projectObject>>[] = [], layers: Record<string, unknown>[] = [], missing: Record<string, unknown>[] = [];
  let remaining = MAX_SOURCE_BYTES;
  for (const ref of refs) {
    const a = port.artifact(ref), source = key(ref), execution = a.sourceExecutionId ? port.execution(a.sourceExecutionId) : undefined;
    const entry: Record<string, unknown> = { source, artifactRef: ref, contentHash: a.contentHash, target: execution?.submit.target ?? null, targetBasis: execution ? 'source_execution_historical' : 'unknown', size: a.size, queries: [], units: null };
    sources.push(entry);
    if (!textual(a) || a.size > remaining) { missing.push({ source, reason: 'source_not_readable_within_budget', next: 'Provide a bounded JSON scene query result.' }); continue; }
    remaining -= a.size;
    let parsed: unknown; try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(port.bytes(ref))); } catch { missing.push({ source, reason: 'source_not_json', next: 'Provide a structured scene query result.' }); continue; }
    let recognized = false;
    for (const payload of payloads(parsed)) {
      const p = payload.value, objects = field(p, 'Objects'), info = field(p, 'LayerInfos');
      const units = text(field(p, 'ModelUnits')); if (units) { entry.units = units; recognized = true; }
      if (Array.isArray(info)) { recognized = true; for (const item of info) { const layer = record(item); if (layer) layers.push({ source, fullPath: text(field(layer, 'FullPath')), objectCount: field(layer, 'ObjectCount'), visible: field(layer, 'Visible'), locked: field(layer, 'Locked') }); } }
      if (!Array.isArray(objects)) continue;
      recognized = true;
      const query = queryAt(execution?.submit.operationOrCode, payload.step), parameters = record(query?.parameters), page = parameters && record(field(parameters, 'Page'));
      const total = field(p, 'TotalCount'), truncated = field(p, 'Truncated'), continuation = field(p, 'NextContinuation');
      const complete = typeof total === 'number' && total === objects.length && truncated !== true && !(typeof continuation === 'string' && continuation) && !(page && Number(field(page, 'Offset')) > 0);
      (entry.queries as unknown[]).push({ pointer: payload.pointer, operation: query?.name ?? null, parameters: parameters ?? null, returned: objects.length, total: typeof total === 'number' ? total : null, completeWithinQuery: complete, nextContinuation: typeof continuation === 'string' ? continuation : null });
      if (!complete) missing.push({ source, reason: 'query_coverage_incomplete', pointer: payload.pointer, next: 'Query missing exact layers or IDs; preserve these query predicates and pagination. Do not assume absent objects do not exist.' });
      for (let i = 0; i < objects.length; i++) { const o = projectObject(objects[i], source, `${payload.pointer}/Objects/${i}`); if (o) allObjects.push(o); }
    }
    if (!recognized) missing.push({ source, reason: 'scene_fields_unavailable', next: 'Obtain a document summary or bounded object query with IDs, layers and bounds.' });
    if (!execution) missing.push({ source, reason: 'target_identity_unknown', next: 'Obtain host evidence bound to the intended document; uploaded content cannot establish its live identity.' });
  }
  const targets = [...new Set(sources.map(s => canonicalJson(s.target)))];
  const incompatible = targets.length > 1 || sources.some(s => !record(s.target) || !Number.isInteger(record(s.target)?.targetGeneration));
  if (sources.some(s => !Number.isInteger(record(s.target)?.targetGeneration))) missing.push({ reason: 'source_generation_unknown', next: 'Obtain source evidence bound to a known document generation before combining or delegating it.' });
  if (targets.length > 1) missing.push({ reason: 'source_targets_differ', next: 'Do not combine these sources as one current scene; inspect target and generation provenance.' });
  if (!sources.some(source => source.units)) missing.push({ reason: 'units_unknown', next: 'Include get_document_summary evidence from the same target and generation.' });
  let objectBudget = scene.maxObjects ?? 32;
  const groups = scene.groups.map(group => {
    const selected = !!(group.layers?.length || group.objectIds?.length);
    const matched = selected ? allObjects.filter(o => group.layers?.includes(o.layer ?? '') || group.objectIds?.includes(o.id ?? '')) : [];
    const objects = incompatible ? [] : matched.slice(0, objectBudget); objectBudget -= objects.length;
    const omitted = matched.length - objects.length;
    const missingIds = group.objectIds?.filter(id => !matched.some(o => o.id === id)) ?? [];
    const missingLayers = group.layers?.filter(layer => !matched.some(o => o.layer === layer)) ?? [];
    const status = incompatible || !matched.length ? 'missing' : omitted || missingIds.length || missingLayers.length ? 'partial' : 'observed';
    return { name: group.name, selectors: { layers: group.layers ?? [], objectIds: group.objectIds ?? [] }, status, matchedInSources: matched.length, omittedByBudget: omitted, missingIds, missingLayers, objects,
      coverage: 'Observed source objects only; group labels do not establish semantic or whole-scene completeness.',
      next: incompatible ? 'Source targets/generations are mixed or unknown; obtain compatible evidence before merging or delegation.' : !selected ? 'Supply exact observed layer paths or object IDs for this area.' : status !== 'observed' ? 'Query these missing selectors or increase the bounded object budget.' : 'Check source query coverage and target/units before delegation; visual or face-detail coverage is not established by object bounds.' };
  });
  const relevantLayers = layers.filter(layer => scene.groups.some(group => group.layers?.includes(String(layer.fullPath))));
  const packet = { projection: 'scene_evidence', version: 1, sources, groups, layers: relevantLayers.slice(0, 64), missing, budget: { maxBytes: MAX_PACKET_BYTES, maxObjects: scene.maxObjects ?? 32, omittedLayers: Math.max(0, relevantLayers.length - 64) }, notice: 'Historical evidence projection, not authorization or a fresh document observation. Reference images require separate image reads; bounding boxes do not prove facade/base face coverage.' };
  // Never silently truncate JSON or source provenance. Remove object detail first, marking each loss.
  while (Buffer.byteLength(JSON.stringify(packet)) > MAX_PACKET_BYTES) {
    const group = [...groups].reverse().find(g => g.objects.length);
    if (!group) fail(413, 'scene_projection_budget', 'capability', 'Scene selectors/provenance exceed the packet budget; narrow the source set or selectors.');
    group.objects.pop(); group.omittedByBudget++; group.status = group.objects.length ? 'partial' : 'missing'; group.next = 'Request a narrower selector group to retrieve omitted object detail.';
  }
  return { mediaType: 'application/json', text: JSON.stringify(packet) };
}

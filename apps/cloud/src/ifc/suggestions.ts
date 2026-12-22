// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, canonicalJson, type ArtifactRef, type CanvasTaskArea, type IfcSuggestionV1, type ViewCaptureRecord } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { AiMoSessionService } from '../sessions.js';
import { digest, fail, now } from '../store.js';
import { readViewCapture, VIEW_CAPTURE_MEDIA_TYPE } from '../canvas/view-capture.js';
import { objectFingerprint, type ObjectMetrics } from './fingerprint.js';
import { suggestInput, type SuggestInput, type SuggestionRecord } from './suggest-input.js';
import { consultSuggestions, type IfcObjectSuggestion, type SuggestPort } from './suggest-gate.js';

export const IFC_SUGGESTION_MEDIA_TYPE = 'application/vnd.aimo.ifc-suggestion+json';
export interface SuggestTrigger { actor: Extract<Actor, { kind: 'user' }>; projectId: string; areaId: string; record: SuggestionRecord; parentRefs: ArtifactRef[]; trigger: 'capture' | 'objectRefs' | 'added'; metrics?: Record<string, ObjectMetrics>; force?: boolean }
export interface SemanticJob { key: string; projectId: string; principalId: string; areaId: string; record: SuggestionRecord; parentRefs: ArtifactRef[]; input: SuggestInput; groups: Record<string, string[]>; state: 'queued' | 'running' | 'ready' | 'failed' | 'dismissed'; suggestionRef?: ArtifactRef; error?: string }
interface CacheEntry { projectId: string; fingerprint: string; suggestion: IfcObjectSuggestion; human: boolean; at: string }
interface PublishedSuggestion { key: string; projectId: string; areaId: string; artifactRef: ArtifactRef; at: string; state: 'suggested' | 'written' | 'failed' | 'dismissed'; receipt?: import('@aimo/contracts').CanvasDocumentActionReceipt; undoUntil?: string; author?: 'agent' | 'human'; skipped?: string[]; objects?: IfcSuggestionV1['objects']; error?: string }
export interface SuggestionPorts { fast?: SuggestPort; semantic?: (job: SemanticJob) => Promise<void>; apply?: (job: SemanticJob, ref: ArtifactRef, suggestions: IfcObjectSuggestion[]) => Promise<{ receipt: import('@aimo/contracts').CanvasDocumentActionReceipt; undoUntil: string; skipped?: string[] }> }
const services = new WeakMap<AiMoSessionService, IfcSuggestions>();
export function ifcSuggestions(service: AiMoSessionService): IfcSuggestions {
  let value = services.get(service); if (!value) { value = new IfcSuggestions(service); services.set(service, value); } return value;
}

/** Persisted requests, cache and immutable suggestions; model work never blocks capture admission. */
export class IfcSuggestions {
  private ports: SuggestionPorts = {};
  private readonly pending = new Map<string, Promise<void>>();
  constructor(private readonly service: AiMoSessionService) {}
  configure(ports: SuggestionPorts): void { this.ports = { ...this.ports, ...ports }; }
  list(actor: Actor, projectId: string, areaId?: string): PublishedSuggestion[] {
    this.service.project(actor, projectId);
    if (areaId) this.area(actor, projectId, areaId);
    return this.service.store.byProject<PublishedSuggestion>('ifc_suggestion', projectId).filter(value => !areaId || value.areaId === areaId);
  }
  published(actor: Actor, projectId: string, ref: ArtifactRef): PublishedSuggestion {
    const value = this.list(actor, projectId).find(value => value.artifactRef.artifactId === ref.artifactId && value.artifactRef.version === ref.version);
    if (!value) fail(404, 'ifc_suggestion_missing', 'validation', 'This suggestion is not in the project.');
    return value;
  }
  update(actor: Actor, projectId: string, ref: ArtifactRef, patch: Partial<Pick<PublishedSuggestion, 'state' | 'receipt' | 'undoUntil' | 'author' | 'objects'>>): void {
    const value = this.published(actor, projectId, ref);
    this.service.store.put('ifc_suggestion', value.key, { ...value, ...patch });
    this.notify(projectId, value.areaId);
  }
  jobs(actor: Actor, projectId: string, areaId?: string): Array<Pick<SemanticJob, 'key' | 'areaId' | 'state' | 'error' | 'parentRefs'> & { document: SuggestionRecord['document'] }> {
    this.service.project(actor, projectId); if (areaId) this.area(actor, projectId, areaId);
    return this.service.store.byProject<SemanticJob>('ifc_semantic_job', projectId).filter(job => (!areaId || job.areaId === areaId) && job.state !== 'ready' && job.state !== 'dismissed').map(({ key, areaId, state, error, parentRefs, record }) => ({ key, areaId, state, parentRefs, document: record.document, ...(error ? { error } : {}) }));
  }
  async retry(actor: Actor, projectId: string, ref?: ArtifactRef, jobKey?: string): Promise<void> {
    this.service.project(actor, projectId);
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Sign in to request suggestions.');
    if (ref) this.published(actor, projectId, ref);
    const job = ref ? this.service.store.require<SemanticJob>('ifc_suggestion_origin', ref.artifactId + ':' + ref.version)
      : this.service.store.require<SemanticJob>('ifc_semantic_job', jobKey!);
    if (job.projectId !== projectId) fail(403, 'ifc_area_forbidden', 'auth', 'Choose a suggestion in this project.');
    await this.trigger({ actor, projectId, areaId: job.areaId, record: job.record, parentRefs: job.parentRefs, trigger: 'capture', force: true });
    if (jobKey) { this.service.store.put('ifc_semantic_job', jobKey, { ...job, state: 'dismissed' }); this.notify(projectId, job.areaId); }
  }
  dismissJob(actor: Actor, projectId: string, jobKey: string): void {
    this.service.project(actor, projectId);
    const job = this.service.store.require<SemanticJob>('ifc_semantic_job', jobKey);
    if (job.projectId !== projectId) fail(403, 'ifc_area_forbidden', 'auth', 'Choose a suggestion in this project.');
    this.service.store.put('ifc_semantic_job', jobKey, { ...job, state: 'dismissed' }); this.notify(projectId, job.areaId);
  }
  private area(actor: Actor, projectId: string, areaId: string): CanvasTaskArea {
    this.service.project(actor, projectId);
    const area = this.service.store.require<CanvasTaskArea>('canvas_task_area', areaId);
    if (area.projectId !== projectId) fail(403, 'ifc_area_forbidden', 'auth', 'Choose an area in this project.');
    return area;
  }
  enqueue(input: SuggestTrigger): void {
    void this.trigger(input).catch(error => {
      this.service.store.put('ifc_suggestion_error', digest({ projectId: input.projectId, areaId: input.areaId, parents: input.parentRefs }), { projectId: input.projectId, areaId: input.areaId, at: now(), code: error instanceof Error ? error.message : 'suggestion_failed' });
    });
  }
  trigger(input: SuggestTrigger): Promise<void> {
    const key = digest({ projectId: input.projectId, areaId: input.areaId, record: input.record, parents: input.parentRefs, force: !!input.force });
    const existing = this.pending.get(key); if (existing) return existing;
    const work = this.request(input).finally(() => this.pending.delete(key)); this.pending.set(key, work); return work;
  }
  private async request(input: SuggestTrigger): Promise<void> {
    this.area(input.actor, input.projectId, input.areaId);
    this.service.auth.useDevice(input.actor.principalId, input.record.document.deviceId, input.projectId);
    for (const ref of input.parentRefs) if (this.service.artifacts.authorize(input.actor, ref).projectId !== input.projectId) fail(403, 'ifc_parent_forbidden', 'auth', 'Suggestion evidence belongs to another project.');
    const objects = input.record.selection.objects.filter(object => input.force || !object.tags?.['IFC.Class']);
    const groups: Record<string, string[]> = {}, fresh: typeof objects = [], cached: IfcObjectSuggestion[] = [];
    for (const object of objects) {
      const fingerprint = objectFingerprint(object, input.record.units, input.metrics?.[object.id]);
      const requestKey = digest({ projectId: input.projectId, document: input.record.document, objectId: object.id, fingerprint });
      const prior = this.service.store.get<{ at: string; areas?: string[] }>('ifc_request', requestKey);
      const recent = prior && Date.now() - Date.parse(prior.at) < 86400_000;
      if (!input.force && recent && prior.areas?.includes(input.areaId)) continue;
      const cache = this.service.store.get<CacheEntry>('ifc_suggestion_cache', digest([input.projectId, fingerprint]));
      if (cache && (!input.force || cache.human)) {
        cached.push({ ...cache.suggestion, objectId: object.id, name: cache.human ? cache.suggestion.name : object.name || cache.suggestion.name });
        this.service.store.put('ifc_request', requestKey, { projectId: input.projectId, at: prior?.at ?? now(), areas: [...new Set([...(prior?.areas ?? []), input.areaId])], trigger: input.trigger }); continue;
      }
      if (!input.force && recent) continue;
      this.service.store.put('ifc_request', requestKey, { projectId: input.projectId, at: now(), areas: [input.areaId], trigger: input.trigger });
      if (!groups[fingerprint]) { groups[fingerprint] = []; fresh.push(object); }
      groups[fingerprint]!.push(object.id);
    }
    const base = { projectId: input.projectId, principalId: input.actor.principalId, areaId: input.areaId, record: input.record, parentRefs: input.parentRefs };
    if (cached.length) for (let offset = 0; offset < cached.length; offset += 200) {
      const values = cached.slice(offset, offset + 200), key = digest({ ...base, cached: values });
      await this.publish({ ...base, key, input: suggestInput(input.record), groups: {}, state: 'queued' }, values);
    }
    while (fresh.length) {
      const observed = this.service.devices.observed(input.record.document.deviceId).targets.targets.find(entry => entry.target.kind === 'host_selector' && 'documentId' in entry.target && entry.target.documentId === input.record.document.documentId);
      const batch = suggestInput({ ...input.record, selection: { ...input.record.selection, objects: fresh } }, input.metrics, observed?.displayName);
      if (!batch.objects.length) break;
      fresh.splice(0, batch.objects.length);
      const job: SemanticJob = { ...base, key: digest({ ...base, input: batch, at: now() }), input: batch,
        groups: Object.fromEntries(batch.objects.map(object => [object.fingerprint, groups[object.fingerprint]!])), state: 'queued' };
      this.service.store.put('ifc_semantic_job', job.key, job);
      const fast = objects.length <= 20 && batch.objects.every(object => object.layer || object.name);
      if (fast) {
        const result = await consultSuggestions(this.ports.fast, batch, objects.length);
        this.service.store.put('decision_gate_call', job.key, { ...result.outcome, projectId: input.projectId });
        if (result.escalate) { await this.schedule(job); continue; }
        await this.complete(job.key, result.objects);
      } else await this.schedule(job);
    }
  }
  private async schedule(job: SemanticJob): Promise<void> {
    if (!this.ports.semantic) { this.failed(job.key, 'semantic_unavailable'); return; }
    try { await this.ports.semantic(job); } catch { this.failed(job.key, 'semantic_failed'); }
  }
  failed(key: string, error: string): void {
    const job = this.service.store.require<SemanticJob>('ifc_semantic_job', key);
    if (job.state === 'ready') return;
    this.service.store.put('ifc_semantic_job', key, { ...job, state: 'failed', error }); this.notify(job.projectId, job.areaId);
  }
  async complete(key: string, objects: IfcObjectSuggestion[]): Promise<void> {
    const job = this.service.store.require<SemanticJob>('ifc_semantic_job', key);
    if (job.state === 'ready') return;
    const expanded = objects.flatMap(object => (job.groups[object.fingerprint] ?? []).map(objectId => ({ ...object, objectId, name: job.record.selection.objects.find(source => source.id === objectId)?.name || object.name })));
    for (let offset = 0; offset < expanded.length; offset += 200) await this.publish({ ...job, key: key + ':' + offset }, expanded.slice(offset, offset + 200));
    this.service.store.put('ifc_semantic_job', key, { ...job, state: 'ready' });
  }
  private async publish(job: SemanticJob, objects: IfcObjectSuggestion[]): Promise<void> {
    const actor: Actor = { kind: 'user', principalId: job.principalId, sessionId: '', csrfToken: '' };
    const area = this.area(actor, job.projectId, job.areaId);
    this.service.auth.useDevice(job.principalId, job.record.document.deviceId, job.projectId);
    const prior = this.service.store.get<PublishedSuggestion>('ifc_suggestion', job.key);
    if (prior && prior.state !== 'suggested' && prior.state !== 'failed') return;
    // A human edit that arrived during model inference always wins.
    const values = prior ? assertContract<IfcSuggestionV1>('IfcSuggestionV1', JSON.parse(readFileSync(this.service.artifacts.path(prior.artifactRef), 'utf8'))).objects : objects.map(object => {
      const cache = this.service.store.get<CacheEntry>('ifc_suggestion_cache', digest([job.projectId, object.fingerprint]));
      return cache?.human ? { ...cache.suggestion, objectId: object.objectId } : object;
    });
    const suggestion = assertContract<IfcSuggestionV1>('IfcSuggestionV1', { schemaVersion: 'aimo/ifc-suggestion/v1', document: job.record.document, objects: values });
    const ref = prior?.artifactRef ?? this.service.store.transaction(() => {
      for (const object of values) {
        const key = digest([job.projectId, object.fingerprint]), old = this.service.store.get<CacheEntry>('ifc_suggestion_cache', key);
        if (!old?.human) this.service.store.put('ifc_suggestion_cache', key, { projectId: job.projectId, fingerprint: object.fingerprint, suggestion: object, human: false, at: now() } satisfies CacheEntry);
      }
      const ref = this.service.artifacts.createManaged(job.projectId, undefined, 'ifc-suggestion.json', canonicalJson(suggestion), 'json', IFC_SUGGESTION_MEDIA_TYPE, job.parentRefs, job.principalId);
      this.service.store.put('ifc_suggestion_origin', ref.artifactId + ':' + ref.version, job);
      this.service.store.put('ifc_suggestion', job.key, { key: job.key, projectId: job.projectId, areaId: job.areaId, artifactRef: ref, state: 'suggested', at: now() } satisfies PublishedSuggestion);
      this.notify(job.projectId, job.areaId); return ref;
    });
    if ((area.draft.approvalMode === 'yolo' || this.service.store.get('ifc_pending_write', ref.artifactId + ':' + ref.version)) && this.ports.apply) {
      try {
        const result = await this.ports.apply(job, ref, values);
        this.service.store.put('ifc_suggestion', job.key, { ...this.service.store.require<PublishedSuggestion>('ifc_suggestion', job.key), ...result, state: 'written', author: 'agent', error: undefined });
      } catch (error) {
        this.service.store.put('ifc_suggestion', job.key, { ...this.service.store.require<PublishedSuggestion>('ifc_suggestion', job.key), state: 'failed', error: error instanceof Error ? error.message : 'tag_write_failed' });
        this.notify(job.projectId, job.areaId); throw error;
      }
      this.notify(job.projectId, job.areaId);
    }
  }
  /** Accepted human edits update matching cached suggestions; model writes never outrank them. */
  acceptedTags(actor: Actor, projectId: string, target: import('@aimo/contracts').TargetAddress, tags: NonNullable<import('@aimo/contracts').CanvasDocumentAction['tags']>): void {
    if (target.kind !== 'host_selector' || target.scope !== 'RhinoDocument') return;
    for (const published of this.list(actor, projectId)) {
      const suggestion = assertContract<IfcSuggestionV1>('IfcSuggestionV1', JSON.parse(readFileSync(this.service.artifacts.path(published.artifactRef), 'utf8')));
      if (suggestion.document.deviceId !== target.deviceId || suggestion.document.hostInstanceId !== target.hostInstanceId || suggestion.document.documentId !== target.documentId) continue;
      const objects = suggestion.objects.flatMap(object => {
        const patch = tags.find(patch => patch.objectId === object.objectId);
        if (!patch || ['luna', 'sol'].includes(patch.set['AiMo.Tag.Source'] ?? '') || patch.delete?.includes('IFC.Class')) return [];
        const updated = { ...object, ifcClass: patch.set['IFC.Class'] ?? object.ifcClass, name: patch.set['IFC.Name'] ?? object.name, function: patch.set['AiMo.Function'] ?? object.function,
          ...(patch.set['IFC.PredefinedType'] ? { predefinedType: patch.set['IFC.PredefinedType'] } : {}) };
        if (patch.delete?.includes('IFC.PredefinedType') || patch.set['IFC.Class'] && patch.set['IFC.Class'] !== object.ifcClass && !patch.set['IFC.PredefinedType']) delete updated.predefinedType;
        const psets = new Map(object.psets.map(property => [property.pset + '.' + property.property, property]));
        for (const key of patch.delete ?? []) psets.delete(key);
        for (const [key, value] of Object.entries(patch.set)) if (key.startsWith('Pset_')) {
          const [pset, property] = key.split('.'); psets.set(key, { pset: pset!, property: property!, value });
        }
        updated.psets = [...psets.values()].slice(0, 6);
        try { return assertContract<IfcSuggestionV1>('IfcSuggestionV1', { ...suggestion, objects: [updated] }).objects; } catch { return []; }
      });
      if (objects.length) this.rememberHuman(actor, projectId, { ...suggestion, objects });
    }
  }
  rememberHuman(actor: Actor, projectId: string, suggestion: IfcSuggestionV1): void {
    this.service.project(actor, projectId); assertContract('IfcSuggestionV1', suggestion);
    for (const object of suggestion.objects) this.service.store.put('ifc_suggestion_cache', digest([projectId, object.fingerprint]), { projectId, fingerprint: object.fingerprint, suggestion: object, human: true, at: now() } satisfies CacheEntry);
  }
  notify(projectId: string, areaId: string): void {
    const area = this.service.store.require<CanvasTaskArea>('canvas_task_area', areaId);
    const suggestionRefs = this.service.store.byProject<PublishedSuggestion>('ifc_suggestion', projectId).filter(value => value.areaId === areaId).slice(-200).map(value => value.artifactRef);
    for (const conversationId of area.discussionRefs) this.service.store.append(conversationId, 'canvas.ifc_suggestions_changed', { projectId, areaId, suggestionRefs });
  }
  /** Saved objectRefs refer to an immutable capture image; only its recorded objects are eligible. */
  annotations(actor: Actor, projectId: string, areaId: string, annotations: import('@aimo/contracts').Annotation[], parentRefs: ArtifactRef[] = []): void {
    if (actor.kind !== 'user') return;
    for (const artifact of this.service.artifacts.list(projectId).filter(artifact => artifact.mediaType === VIEW_CAPTURE_MEDIA_TYPE && artifact.availability === 'available')) {
      const record = readViewCapture(this.service.artifacts, actor, projectId, artifact);
      const marks = annotations.filter(mark => record.imageRef && canonicalJson(mark.artifactRef) === canonicalJson(record.imageRef));
      const ids = new Set(marks.flatMap(mark => mark.objectRefs?.map(object => object.id) ?? []));
      if (!ids.size) continue;
      const objects = record.selection.objects.filter(object => ids.has(object.id));
      if (objects.length) this.enqueue({ actor, projectId, areaId, trigger: 'objectRefs', record: { ...record, selection: { objects, total: objects.length, truncated: false } }, parentRefs: parentRefs.length ? parentRefs : [{ artifactId: artifact.artifactId, version: artifact.version }] });
    }
  }
}

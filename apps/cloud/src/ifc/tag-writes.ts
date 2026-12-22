// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, type IfcSuggestionV1 } from '@aimo/contracts';
import { ifcSuggestions } from './suggestions.js';
import type { Actor } from '../auth.js';
import type { ArtifactRef, CanvasTaskArea, CanvasDocumentAction, CanvasDocumentActionReceipt, TargetAddress } from '@aimo/contracts';
import type { AiMoSessionService } from '../sessions.js';
import type { CanvasDocumentActions } from '../canvas/document-actions.js';
import { fail, now } from '../store.js';
import { requireTagEdit, reverseTags, type TagWriteGuard } from './tag-objects.js';
import type { IfcObjectSuggestion } from './suggest-gate.js';
import type { SemanticJob } from './suggestions.js';

type TagValues = NonNullable<CanvasDocumentActionReceipt['previous']>;
interface PendingWrite { request: CanvasDocumentAction; guard: TagWriteGuard; undoUntil: string }
const resultingGeneration = (receipt: CanvasDocumentActionReceipt): number | undefined => {
  const target = receipt.observation.targets.find(entry => entry.target.kind === 'host_selector' && receipt.sourceTarget.kind === 'host_selector' && 'documentId' in entry.target && 'documentId' in receipt.sourceTarget && entry.target.documentId === receipt.sourceTarget.documentId)?.target;
  return target?.kind === 'host_selector' ? target.targetGeneration : undefined;
};
const writtenValues = (tags: NonNullable<CanvasDocumentAction['tags']>, receipt: CanvasDocumentActionReceipt): TagValues => tags.filter(patch => receipt.previous?.some(item => item.objectId.toLowerCase() === patch.objectId.toLowerCase())).map(patch => ({ objectId: patch.objectId, values: { ...patch.set, ...Object.fromEntries((patch.delete ?? []).map(key => [key, null])) } }));
interface AgentWrite { projectId: string; principalId: string; areaId: string; target: TargetAddress; receipt: CanvasDocumentActionReceipt; written: TagValues; resultingGeneration?: number; skipped?: string[]; undoUntil: string; author: { kind: 'agent' | 'human'; source: 'ifc'; at: string }; undone?: CanvasDocumentActionReceipt }
export class IfcTagWrites {
  constructor(private readonly service: AiMoSessionService, private readonly actions: CanvasDocumentActions) {}
  // The suggestion identity owns admission across tabs; undo opens a new acceptance cycle.
  async accept(actor: Actor, projectId: string, ref: ArtifactRef, objects: IfcSuggestionV1['objects'], clientRequestId: string): Promise<CanvasDocumentActionReceipt> {
    const published = ifcSuggestions(this.service).published(actor, projectId, ref);
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Sign in to accept suggestions.');
    const original = assertContract<IfcSuggestionV1>('IfcSuggestionV1', JSON.parse(readFileSync(this.service.artifacts.path(ref), 'utf8')));
    const suggestion = assertContract<IfcSuggestionV1>('IfcSuggestionV1', { ...original, objects });
    if (objects.length !== original.objects.length || new Set(objects.map(object => object.objectId)).size !== objects.length || objects.some(object => !original.objects.some(old => old.objectId === object.objectId && old.fingerprint === object.fingerprint)))
      fail(400, 'ifc_objects_invalid', 'validation', 'Accept only the objects in this suggestion.');
    const key = ref.artifactId + ':' + ref.version, old = this.service.store.get<AgentWrite>('ifc_agent_write', key);
    if (old && !old.undone) { requireTagEdit(this.service, actor, projectId, old.target); return old.receipt; }
    if (original.document.targetKind !== 'Rhino') fail(409, 'ifc_host_unavailable', 'capability', 'This host does not support IFC tag writes.');
    const target: TargetAddress = { kind: 'host_selector', ...original.document, targetKind: 'Rhino', scope: 'RhinoDocument' };
    const tags = objects.map(object => ({ objectId: object.objectId, set: Object.fromEntries(Object.entries({
      'IFC.Class': object.ifcClass, 'IFC.PredefinedType': object.predefinedType, 'IFC.Name': object.name, 'AiMo.Function': object.function,
      'AiMo.Tag.Source': 'human', 'AiMo.Tag.Fingerprint': object.fingerprint,
      ...Object.fromEntries(object.psets.map(property => [property.pset + '.' + property.property, property.value])),
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim())) }));
    const receipt = await this.actions.execute(actor, projectId, { action: 'tag_objects', target, clientRequestId: 'ifc-accept:' + ref.artifactId + ':' + (old?.undone?.actionId ?? 'first'), tags: [tags[0]!, ...tags.slice(1)] });
    const undoUntil = new Date(Date.now() + 600_000).toISOString();
    this.service.store.transaction(() => {
      this.service.store.put('ifc_agent_write', key, { projectId, principalId: actor.principalId, areaId: published.areaId, target, receipt, resultingGeneration: resultingGeneration(receipt), written: writtenValues(tags as NonNullable<CanvasDocumentAction['tags']>, receipt), undoUntil, author: { kind: 'human', source: 'ifc', at: now() } } satisfies AgentWrite);
      ifcSuggestions(this.service).rememberHuman(actor, projectId, suggestion);
      ifcSuggestions(this.service).update(actor, projectId, ref, { state: 'written', author: 'human', receipt, undoUntil, objects: suggestion.objects });
    });
    return receipt;
  }
  async apply(job: SemanticJob, ref: ArtifactRef, objects: IfcObjectSuggestion[]): Promise<{ receipt: CanvasDocumentActionReceipt; skipped?: string[]; undoUntil: string }> {
    const actor: Actor = { kind: 'user', principalId: job.principalId, sessionId: '', csrfToken: '' }, area = this.service.store.require<CanvasTaskArea>('canvas_task_area', job.areaId);
    const key = ref.artifactId + ':' + ref.version, old = this.service.store.get<AgentWrite>('ifc_agent_write', key);
    const pending = this.service.store.get<PendingWrite>('ifc_pending_write', key);
    if (area.projectId !== job.projectId || !pending && !old && area.draft.approvalMode !== 'yolo') fail(409, 'ifc_approval_required', 'conflict', 'Accept these suggestions to write them.');
    const document = job.record.document;
    if (document.targetKind !== 'Rhino') fail(409, 'ifc_host_unavailable', 'capability', 'This host does not support IFC tag writes.');
    const target: TargetAddress = { kind: 'host_selector', ...document, targetKind: 'Rhino', scope: 'RhinoDocument' };
    requireTagEdit(this.service, actor, job.projectId, target, area.discussionRefs);

    if (old) return old;
    if (!objects.length) fail(400, 'tag_objects_invalid', 'validation', 'Select at least one suggestion.');
    const tags = objects.map(object => ({ objectId: object.objectId, set: {
      'IFC.Class': object.ifcClass, ...(object.predefinedType ? { 'IFC.PredefinedType': object.predefinedType } : {}), 'IFC.Name': object.name, 'AiMo.Function': object.function, 'AiMo.Tag.Source': object.by, 'AiMo.Tag.Fingerprint': object.fingerprint,
      ...Object.fromEntries(object.psets.map(property => [property.pset + '.' + property.property, property.value])),
    } }));

    const intent: PendingWrite = pending ?? { undoUntil: new Date(Date.now() + 600_000).toISOString(), request: { clientRequestId: 'ifc:' + ref.artifactId, action: 'tag_objects', target, tags: [tags[0]!, ...tags.slice(1)] },
      guard: { snapshot: Object.fromEntries(job.record.selection.objects.map(object => [object.id.toLowerCase(), object.tags ?? {}])) } };
    if (!pending) this.service.store.put('ifc_pending_write', key, intent);
    const receipt = await this.actions.execute(actor, job.projectId, intent.request, () => {
      const current = this.service.store.require<CanvasTaskArea>('canvas_task_area', job.areaId);
      if (current.draft.approvalMode !== 'yolo') fail(409, 'ifc_approval_required', 'conflict', 'Accept these suggestions to write them.');
      requireTagEdit(this.service, actor, job.projectId, target, current.discussionRefs);
    }, intent.guard);
    const written = writtenValues(intent.request.tags!, receipt), skipped = receipt.missing ?? [];
    // The document-action journal owns the original dispatch identity. On replay it
    // reconciles that execution, then a fresh read checks the intended values.
    if (pending) await this.actions.reconcileTags(actor, job.projectId, intent.request, written);
    const undoUntil = intent.undoUntil;
    this.service.store.put('ifc_agent_write', key, { projectId: job.projectId, principalId: job.principalId, areaId: job.areaId, target, receipt, resultingGeneration: resultingGeneration(receipt), written, skipped, undoUntil, author: { kind: 'agent', source: 'ifc', at: now() } } satisfies AgentWrite);
    return { receipt, undoUntil, skipped };
  }
  async undo(actor: Actor, projectId: string, ref: ArtifactRef, clientRequestId: string): Promise<CanvasDocumentActionReceipt> {
    this.service.project(actor, projectId);
    const key = ref.artifactId + ':' + ref.version, write = this.service.store.require<AgentWrite>('ifc_agent_write', key);
    if (actor.kind !== 'user' || write.projectId !== projectId || write.principalId !== actor.principalId) fail(403, 'ifc_undo_forbidden', 'auth', 'This write belongs to another project principal.');
    if (write.undone) return write.undone;
    if (Date.now() > Date.parse(write.undoUntil)) fail(409, 'ifc_undo_expired', 'conflict', 'The ten-minute undo window has expired. Edit the object tags in the host.');
    if (!write.written) fail(409, 'ifc_undo_unverified', 'conflict', '无法验证旧写入，请在宿主中编辑 / This older write cannot be verified; edit tags in the host.');
    const receipt = await this.actions.execute(actor, projectId, { action: 'tag_objects', clientRequestId, target: write.target, tags: reverseTags(write.receipt.previous!) }, undefined, { expected: write.written });
    this.service.store.put('ifc_agent_write', key, { ...write, undone: receipt });
    if (ifcSuggestions(this.service).list(actor, projectId).some(value => value.artifactRef.artifactId === ref.artifactId && value.artifactRef.version === ref.version))
      ifcSuggestions(this.service).update(actor, projectId, ref, { state: 'suggested', receipt: undefined, undoUntil: undefined, author: undefined });
    return receipt;
  }
}

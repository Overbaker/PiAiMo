// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, type CanvasDocumentAction, type CanvasDocumentActionReceipt, type ConversationWorkingSet, type OperationCall, type SequenceCall, type TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ConversationRecord } from '../records.js';
import type { AiMoSessionService } from '../sessions.js';
import { fail } from '../store.js';
import { targetIdentity } from '../working-set.js';
import { hostArray, hostField, hostObject } from '../canvas/view-capture.js';

export interface TagWriteGuard {
  expected?: NonNullable<CanvasDocumentActionReceipt['previous']>;
  snapshot?: Record<string, Record<string, string>>;
}
export const isIfcTag = (key: string): boolean => /^(IFC\.(Class|PredefinedType|Name)|AiMo\.(Function|Tag\.Source|Tag\.Fingerprint)|Pset_[A-Za-z0-9]+\.[A-Za-z0-9]+)$/.test(key);
export function currentTags(body: Record<string, unknown>): Record<string, Record<string, string>> {
  return Object.fromEntries(hostArray(body, 'Objects').map(hostObject).map(object => {
    const raw = hostField(object, 'UserStrings');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.values(raw).some(value => typeof value !== 'string'))
      fail(409, 'tag_objects_read_incomplete', 'execution', 'The host did not return current tag values.');
    return [String(hostField(object, 'Id')).toLowerCase(), Object.fromEntries(Object.entries(raw).filter(([key, value]) => isIfcTag(key) && value !== ''))];
  }));
}
export function tagConflicts(expected: NonNullable<CanvasDocumentActionReceipt['previous']>, current: Record<string, Record<string, string>>): string[] {
  return expected.filter(item => !current[item.objectId.toLowerCase()] || Object.entries(item.values).some(([key, value]) => (current[item.objectId.toLowerCase()]![key] ?? null) !== value)).map(item => item.objectId);
}
export function refuseTagConflicts(changed: string[]): void {
  if (changed.length) fail(409, 'tag_objects_conflict', 'conflict', '对象标签已更改，未覆盖后续编辑 / Object tags changed; later edits were preserved: ' + changed.join(', '));
}
type Patch = NonNullable<CanvasDocumentAction['tags']>[number];
export function requireTagEdit(service: AiMoSessionService, actor: Actor, projectId: string, target: TargetAddress, conversationIds?: readonly string[]): void {
  if (actor.kind !== 'user') fail(403, 'tag_objects_edit_required', 'auth', 'Add this document to your working set as editable.');
  service.project(actor, projectId);
  service.auth.useDevice(actor.principalId, target.deviceId, projectId);
  const allowed = service.store.all<ConversationRecord>('conversation').filter(conversation => conversation.summary.projectId === projectId && conversation.principalId === actor.principalId
    && (!conversationIds || conversationIds.includes(conversation.summary.conversationId)));
  const editable = allowed.some(conversation => service.store.get<ConversationWorkingSet>('working_set', conversation.summary.conversationId)?.entries.some(entry =>
    ['edit', 'output'].includes(entry.role) && entry.target && targetIdentity(entry.target) === targetIdentity(target)));
  if (!editable) fail(409, 'tag_objects_edit_required', 'conflict', 'Add this document to your working set as editable before writing tags.');
}
export function tagRead(ids: string[]): OperationCall {
  return { kind: 'operation', name: 'get_objects_info', version: '1.1.0', parameters: { Ids: ids, Limit: 200, IncludeUserStrings: true } };
}
export function previousTags(body: Record<string, unknown>, patches: Patch[]): NonNullable<CanvasDocumentActionReceipt['previous']> {
  const objects = hostArray(body, 'Objects').map(hostObject);
  return patches.map(patch => {
    const object = objects.find(object => String(hostField(object, 'Id')).toLowerCase() === patch.objectId.toLowerCase());
    if (!object) fail(409, 'tag_objects_read_incomplete', 'execution', 'Object metadata changed; read the document again.');
    const raw = hostField(object, 'UserStrings');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(409, 'tag_objects_read_incomplete', 'execution', 'The host did not return old tag values.');
    const strings = raw as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(patch.set), ...(patch.delete ?? [])])];
    return { objectId: patch.objectId, values: Object.fromEntries(keys.map(key => {
      const value = strings[key];
      if (value !== undefined && typeof value !== 'string') fail(409, 'tag_objects_read_incomplete', 'execution', 'The host returned an invalid tag value.');
      return [key, value === undefined || value === '' ? null : value];
    })) };
  });
}
export function tagWrite(patches: Patch[], atomic: boolean, expected?: NonNullable<CanvasDocumentActionReceipt['previous']>, matchAllTags = false): OperationCall | SequenceCall {
  if (expected && !atomic) fail(409, 'tag_objects_atomic_unavailable', 'capability', '需要更新 AiMo 插件后才能安全写入 / Update the AiMo plug-in for guarded tag writes.');
  if (atomic) return { kind: 'operation', name: 'set_object_user_strings', version: '1.0.0', parameters: { Items: patches.map(patch => {
    const prior = expected?.find(item => item.objectId.toLowerCase() === patch.objectId.toLowerCase());
    if (expected && !prior) fail(400, 'tag_objects_invalid', 'validation', 'Every guarded object needs expected tag values.');
    return { Id: patch.objectId, Set: patch.set, Delete: patch.delete ?? [], ...(prior ? {
      ExpectedPrevious: Object.fromEntries(Object.entries(prior.values).filter(([, value]) => value !== null)),
      ExpectedAbsent: Object.entries(prior.values).filter(([, value]) => value === null).map(([key]) => key),
      ...(matchAllTags ? { MatchAllTags: true } : {}),
    } : {}) };
  }) } };
  const steps = patches.map(patch => {
    const set = Object.fromEntries(Object.entries(patch.set).filter(([, value]) => value.trim()));
    return { kind: 'operation' as const, name: 'update_object_attributes', version: '1.0.0', parameters: { Id: patch.objectId, Patch: {
      ...(Object.keys(set).length ? { SetUserStrings: set } : {}), ...(patch.delete?.length ? { DeleteUserStrings: patch.delete } : {}) } } };
  });
  if (!steps.length) fail(400, 'tag_objects_invalid', 'validation', 'Select at least one object.');
  return { kind: 'sequence', onFailure: 'Abort', steps: [steps[0]!, ...steps.slice(1)] };
}
/** Missing prior keys are deleted, never sent as empty SetUserStrings values. */
export function reverseTags(previous: NonNullable<CanvasDocumentActionReceipt['previous']>): NonNullable<CanvasDocumentAction['tags']> {
  if (!previous.length) fail(409, 'tag_objects_undo_empty', 'conflict', 'No tags were written to undo.');
  return previous.map(({ objectId, values }) => ({ objectId,
    set: Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim())),
    delete: Object.entries(values).filter(([, value]) => value === null || !value.trim()).map(([key]) => key),
  })) as NonNullable<CanvasDocumentAction['tags']>;
}
export function validateTagPatches(request: CanvasDocumentAction): void {
  assertContract('CanvasDocumentAction', request);
  if (request.artifactRef || request.name || !request.tags?.length || new Set(request.tags.map(patch => patch.objectId.toLowerCase())).size !== request.tags.length
    || request.tags.some(patch => patch.delete?.some(key => key in patch.set))) fail(400, 'tag_objects_invalid', 'validation', 'Use distinct objects and non-overlapping tag edits.');
}

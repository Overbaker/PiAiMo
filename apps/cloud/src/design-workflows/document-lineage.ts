// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationWorkingSet, DesignDocumentVersion, DesignDocumentVersionPage, DesignLiveDocumentIdentity, DiscoveredTarget, DiscoveryResult, TargetAddress } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { Store, fail, now } from '../store.js';
import type { DocumentLineageRecord, DocumentWorkingCopy, ProjectResource } from './model.js';
import { digestId } from './intent-links.js';
import { documentStatus } from './document-status.js';

interface DocumentWatch {
  deviceId: string;
  projectId: string;
  target: DesignLiveDocumentIdentity;
  path?: string;
  resourceId?: string;
  pathless: boolean;
}
/** `observedAt` is the latest metadata observation, changed or not: the AiMo attribution window starts there. */
interface VersionMeta { seq: number; omitted: number; latest: DesignDocumentVersion; observedAt?: string }
const versionKey = (resourceId: string, seq: number) => resourceId + ':' + String(seq).padStart(16, '0');
export function documentIdentity(target: TargetAddress): DesignLiveDocumentIdentity | undefined {
  const value = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
  if (!value || !('documentId' in value) || !value.documentId || !['RhinoDocument', 'GhDocument', 'GhComponent'].includes(value.scope)) return undefined;
  return { deviceId: target.deviceId, hostInstanceId: value.hostInstanceId, targetKind: value.targetKind, documentId: value.documentId };
}
export function sameDocument(a: DesignLiveDocumentIdentity | undefined, b: DesignLiveDocumentIdentity | undefined): boolean {
  return !!a && !!b && a.deviceId === b.deviceId && a.hostInstanceId === b.hostInstanceId && a.targetKind === b.targetKind && a.documentId === b.documentId;
}
function entryIdentity(entry: DiscoveredTarget): DesignLiveDocumentIdentity | undefined {
  const target = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : undefined;
  return target && ['RhinoDocument', 'GhDocument'].includes(target.scope) ? documentIdentity(entry.target) : undefined;
}
const entries = (store: Store, deviceId: string) => store.get<DiscoveryResult>('discovery', deviceId)?.targets.targets ?? [];
const ready = (entry: DiscoveredTarget) => entry.availability === 'Ready';
export function observedDocument(store: Store, target: DesignLiveDocumentIdentity): DiscoveredTarget | undefined {
  return entries(store, target.deviceId).find(entry => sameDocument(entryIdentity(entry), target));
}
function saved(entry: DiscoveredTarget): boolean {
  const identity = entryIdentity(entry), path = entry.filePath;
  return !!identity && !!path && /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]|\/)/.test(path) && !path.includes('\0') && (identity.targetKind === 'Rhino' ? /\.3dm$/i : /\.(?:gh|ghx)$/i).test(path);
}
function watchKey(projectId: string, target: DesignLiveDocumentIdentity): string {
  return digestId('watch:', projectId, target.deviceId, target.hostInstanceId, target.targetKind, target.documentId);
}
function watch(store: Store, projectId: string, target: DesignLiveDocumentIdentity, path?: string, resourceId?: string): DocumentWatch {
  const key = watchKey(projectId, target), prior = store.get<DocumentWatch>('document_watch', key);
  if (prior) return prior;
  const value: DocumentWatch = { deviceId: target.deviceId, projectId, target, pathless: !path, ...(path ? { path } : {}), ...(resourceId ? { resourceId } : {}) };
  store.put('document_watch', key, value); return value;
}
export function lineageRecord(store: Store, resource: ProjectResource): DocumentLineageRecord {
  return store.get<DocumentLineageRecord>('document_lineage', resource.resourceId) ?? {
    resourceId: resource.resourceId, legacyFirst: true,
    ...(resource.liveDocument ? { liveDocument: { target: resource.liveDocument, attachedAt: resource.createdAt, lastObservedAt: resource.updatedAt } } : {}),
  };
}
function copy(target: DesignLiveDocumentIdentity, at: string, entry?: DiscoveredTarget): DocumentWorkingCopy {
  return { target, attachedAt: at, lastObservedAt: at, ...(entry?.modified !== undefined ? { lastModified: entry.modified, lastModifiedObservedAt: at } : {}) };
}
export function initializeDocumentLineage(store: Store, resource: ProjectResource): void {
  if (resource.kind === 'live_document' && resource.liveDocument) {
    watch(store, resource.projectId, resource.liveDocument, observedDocument(store, resource.liveDocument)?.filePath);
    return;
  }
  if (resource.kind !== 'file' || !resource.location || !('deviceId' in resource.location)) return;
  const state: DocumentLineageRecord = { resourceId: resource.resourceId, initialSource: 'external' };
  if (resource.liveDocument) {
    state.liveDocument = copy(resource.liveDocument, now(), observedDocument(store, resource.liveDocument));
    watch(store, resource.projectId, resource.liveDocument, resource.location.path, resource.resourceId);
  }
  store.put('document_lineage', resource.resourceId, state);
}
function retire(store: Store, resource: ProjectResource, state: DocumentLineageRecord): void {
  if (state.liveDocument) state.previousLiveDocument = state.liveDocument;
  delete state.liveDocument; delete resource.liveDocument;
  store.put('document_lineage', resource.resourceId, state); store.put('design_resource', resource.resourceId, resource);
}
/** Called only after the caller has authorized and explicitly selected this observed document. */
export function associateWorkingCopy(store: Store, resource: ProjectResource, target: DesignLiveDocumentIdentity): ProjectResource {
  return store.transaction(() => {
    const state = lineageRecord(store, resource);
    if (sameDocument(state.liveDocument?.target, target)) return resource;
    if (state.liveDocument) state.previousLiveDocument = state.liveDocument;
    state.liveDocument = copy(target, now(), observedDocument(store, target));
    resource.liveDocument = structuredClone(target);
    store.admit(); store.put('document_lineage', resource.resourceId, state); store.put('design_resource', resource.resourceId, resource);
    if (resource.location && 'deviceId' in resource.location) watch(store, resource.projectId, target, resource.location.path, resource.resourceId);
    return resource;
  });
}
function runTargets(store: Store, record: RunRecord): TargetAddress[] {
  const set = store.get<ConversationWorkingSet>('working_set', record.run.conversationId);
  return [
    ...(record.run.selectedTarget ? [record.run.selectedTarget] : []),
    ...(set?.entries ?? []).filter(entry => entry.role === 'edit' || entry.role === 'output').flatMap(entry => [entry.target, entry.outputTarget].filter((target): target is TargetAddress => !!target)),
  ];
}
export function unfinishedDocumentRun(store: Store, resource: ProjectResource): boolean {
  const state = lineageRecord(store, resource), target = state.liveDocument?.target ?? state.previousLiveDocument?.target;
  return store.byProject<RunRecord>('run', resource.projectId).some(record => record.run.phase !== 'terminal' && (
    record.run.frozenInput?.inputResourceIds?.includes(resource.resourceId)
    || runTargets(store, record).some(value => {
      const identity = documentIdentity(value);
      if (sameDocument(identity, target)) return true;
      if (identity && store.get<DocumentWatch>('document_watch', watchKey(record.projectId, identity))?.resourceId === resource.resourceId) return true;
      const entry = identity ? observedDocument(store, identity) : undefined;
      return !!entry?.filePath && !!resource.location && 'deviceId' in resource.location && identity?.deviceId === resource.location.deviceId && entry.filePath === resource.location.path;
    })
  ));
}
function ensureSaved(store: Store, item: DocumentWatch, entry: DiscoveredTarget, at: string): void {
  if (!saved(entry)) return;
  const path = entry.filePath!, resourceId = digestId('file:', item.projectId, 'device', item.deviceId, path);
  const oldId = item.resourceId;
  let savedManually = item.pathless;
  if (oldId && item.path !== path) {
    const old = store.get<ProjectResource>('design_resource', oldId);
    if (old) {
      const state = lineageRecord(store, old);
      if (sameDocument(state.liveDocument?.target, item.target)) { savedManually ||= state.liveDocument?.lastModified === true && entry.modified === false; retire(store, old, state); }
    }
  }
  let resource = store.get<ProjectResource>('design_resource', resourceId);
  if (!resource) {
    resource = { resourceId, projectId: item.projectId, kind: 'file', title: entry.displayName.slice(0, 160), revision: 0, location: { deviceId: item.deviceId, path }, liveDocument: item.target, createdAt: at, updatedAt: at };
    store.put('design_resource', resourceId, resource);
    store.put('document_lineage', resourceId, { resourceId, liveDocument: copy(item.target, at, entry), initialSource: savedManually ? 'manual' : 'external', ...(oldId && oldId !== resourceId ? { derivedFrom: oldId } : {}) } satisfies DocumentLineageRecord);
  }
  else {
    const state = lineageRecord(store, resource);
    // A path-only card has never had a working copy; attaching its first target is not reattachment.
    if (!state.liveDocument && !state.previousLiveDocument) {
      associateWorkingCopy(store, resource, item.target);
      if (savedManually) {
        const attached = lineageRecord(store, resource); attached.initialSource = 'manual'; delete attached.legacyFirst;
        store.put('document_lineage', resourceId, attached);
      }
    }
  }
  // Existing associations are never replaced by observations or run tracking.
  item.path = path; item.resourceId = resourceId; item.pathless = false;
  store.put('document_watch', watchKey(item.projectId, item.target), item);
}
/** One tracking hook for selected targets and editable/output working-set documents. */
export function trackRunDocuments(store: Store, record: RunRecord): void {
  if (record.run.phase === 'terminal') return;
  store.transaction(() => {
    store.admit();
    for (const target of runTargets(store, record)) {
      const identity = documentIdentity(target); if (!identity) continue;
      const entry = observedDocument(store, identity); if (!entry || !ready(entry)) continue;
      const item = watch(store, record.projectId, identity, entry.filePath);
      const at = now(); ensureSaved(store, item, entry, at);
      if (item.resourceId) {
        const resource = store.require<ProjectResource>('design_resource', item.resourceId), state = lineageRecord(store, resource);
        appendVersion(store, resource, state, entry, at, false);
        store.put('document_lineage', resource.resourceId, state);
      }
    }
  });
}
function mutates(execution: ExecutionRecord, target: DesignLiveDocumentIdentity): boolean {
  const effect = execution.result?.report?.effects;
  if (effect?.rolledBack) return false;
  if (sameDocument(documentIdentity(execution.writesRhinoDocument ?? execution.submit.target), target) && execution.writesRhinoDocument) return true;
  if (!sameDocument(documentIdentity(execution.submit.target), target)) return false;
  const code = execution.submit.operationOrCode, calls = code.kind === 'sequence' ? code.steps : [code];
  return !!(execution.mutatesRhino || execution.mutatesGh || effect && effect.createdCount + effect.deletedCount + (effect.modifiedCount ?? 0) > 0
    || calls.some(call => call.kind === 'operation' && ['save_document', 'save_document_as', 'gh_save_document'].includes(call.name)));
}
function appendVersion(store: Store, resource: ProjectResource, state: DocumentLineageRecord, entry: DiscoveredTarget, at: string, manual: boolean): void {
  const info = entry.fileInfo;
  if (!info || 'unavailable' in info) return;
  const meta = store.get<VersionMeta>('document_version_meta', resource.resourceId), latest = meta?.latest;
  if (meta && latest && latest.size === info.size && latest.mtime === info.mtime) { store.put('document_version_meta', resource.resourceId, { ...meta, observedAt: at } satisfies VersionMeta); return; }
  const target = entryIdentity(entry);
  const execution = latest && target ? (store.db.prepare("SELECT data FROM records WHERE bucket='execution' AND json_extract(data,'$.submit.projectId')=? AND json_extract(data,'$.finishedAt')>? AND json_extract(data,'$.finishedAt')<=? ORDER BY json_extract(data,'$.finishedAt') DESC, id DESC").all(resource.projectId, meta?.observedAt ?? latest.observedAt, at)
    .map(row => JSON.parse(row.data as string) as ExecutionRecord).find(value => value.snapshot.outcome === 'succeeded' && value.snapshot.dispatchState === 'terminal' && mutates(value, target))) : undefined;
  const source = !latest ? state.initialSource ?? 'external' : execution ? 'aimo' : manual ? 'manual' : 'external';
  const version: DesignDocumentVersion = { seq: (meta?.seq ?? 0) + 1, observedAt: at, size: info.size, mtime: info.mtime, source,
    ...(execution ? { runId: execution.submit.runId, executionId: execution.submit.executionId } : {}), ...(!latest && state.legacyFirst ? { first: true } : {}) };
  store.put('document_version', versionKey(resource.resourceId, version.seq), { ...version, resourceId: resource.resourceId });
  if (version.seq > 200) store.delete('document_version', versionKey(resource.resourceId, version.seq - 200));
  store.put('document_version_meta', resource.resourceId, { seq: version.seq, omitted: Math.max(0, version.seq - 200), latest: version, observedAt: at } satisfies VersionMeta);
  delete state.initialSource; delete state.legacyFirst;
}
function deviceResources(store: Store, deviceId: string): ProjectResource[] {
  return store.db.prepare("SELECT data FROM records WHERE bucket='design_resource' AND json_extract(data,'$.location.deviceId')=? UNION SELECT data FROM records WHERE bucket='design_resource' AND json_extract(data,'$.liveDocument.deviceId')=?").all(deviceId, deviceId).map(row => JSON.parse(row.data as string) as ProjectResource);
}
/** Store and process authenticated discovery atomically. No file access, bytes or content fingerprints. */
export function observeDocumentDiscovery(store: Store, deviceId: string, discovery: DiscoveryResult, at = now()): void {
  store.transaction(() => {
    store.admit();
    store.put('discovery', deviceId, discovery);
    for (const resource of deviceResources(store, deviceId)) if (resource.liveDocument) {
      const path = resource.location && 'deviceId' in resource.location ? resource.location.path : undefined;
      watch(store, resource.projectId, resource.liveDocument, path, resource.kind === 'file' ? resource.resourceId : undefined);
    }
    const observed = discovery.targets.targets.filter(entry => entryIdentity(entry)?.deviceId === deviceId);
    const byTarget = new Map(observed.map(entry => [watchKey('', entryIdentity(entry)!), entry]));
    const byPath = new Map<string, DiscoveredTarget[]>();
    for (const entry of observed) if (entry.filePath) byPath.set(entry.filePath, [...(byPath.get(entry.filePath) ?? []), entry]);
    const watches = store.db.prepare("SELECT data FROM records WHERE bucket='document_watch' AND json_extract(data,'$.deviceId')=?").all(deviceId);
    for (const row of watches) {
      const item = JSON.parse(row.data as string) as DocumentWatch, entry = byTarget.get(watchKey('', item.target));
      if (entry) ensureSaved(store, item, entry, at);
    }
    for (const resource of deviceResources(store, deviceId)) {
      if (resource.kind !== 'file' || !resource.location || !('deviceId' in resource.location)) continue;
      const state = lineageRecord(store, resource), current = state.liveDocument;
      const found = current ? byTarget.get(watchKey('', current.target)) : undefined;
      const live = found && (!found.filePath || found.filePath === resource.location.path) ? found : undefined;
      const manual = !!live && current?.lastModified === true && live.modified === false;
      if (current && live) {
        current.lastObservedAt = at;
        if (live.modified !== undefined) { current.lastModified = live.modified; current.lastModifiedObservedAt = at; }
      } else if (current && (discovery.targets.completeness === 'complete' || found?.filePath)) retire(store, resource, state);
      const candidate = live ?? byPath.get(resource.location.path)?.[0];
      if (candidate) appendVersion(store, resource, state, candidate, at, manual);
      store.put('document_lineage', resource.resourceId, state);
    }
  });
}
export function projectDocumentStatus(store: Store, resource: ProjectResource, online: boolean) {
  const identity = resource.liveDocument, entry = identity ? observedDocument(store, identity) : undefined;
  const path = resource.location && 'deviceId' in resource.location ? resource.location.path : undefined;
  const deviceId = resource.location && 'deviceId' in resource.location ? resource.location.deviceId : identity?.deviceId;
  const state = lineageRecord(store, resource), previous = state.previousLiveDocument ?? (!entry ? state.liveDocument : undefined);
  const status = documentStatus({ online, currentObserved: !!entry && (!path || !entry.filePath || entry.filePath === path),
    samePathOpen: !!path && !!deviceId && entries(store, deviceId).some(item => !!entryIdentity(item) && item.filePath === path),
    modified: entry?.modified, untracked: !path && !!entry && !entry.filePath, lastSessionModified: previous?.lastModified });
  return !identity && previous ? { ...status, lastLiveDocument: structuredClone(previous.target) } : status;
}
export function documentVersions(store: Store, resourceId: string, cursor?: string): DesignDocumentVersionPage {
  if (cursor !== undefined && (!/^[0-9]{1,16}$/.test(cursor) || !Number.isSafeInteger(Number(cursor)) || Number(cursor) < 1)) fail(400, 'document_cursor_invalid', 'validation', 'Invalid document version cursor.');
  const upper = cursor === undefined ? resourceId + ':~' : versionKey(resourceId, Number(cursor));
  const rows = store.db.prepare("SELECT data FROM records WHERE bucket='document_version' AND id>=? AND id<? AND json_extract(data,'$.resourceId')=? ORDER BY id DESC LIMIT 51").all(resourceId + ':', upper, resourceId);
  const versions = rows.slice(0, 50).map(row => { const { resourceId: _resourceId, ...version } = JSON.parse(row.data as string) as DesignDocumentVersion & { resourceId: string }; return version; });
  return { resourceId, versions, omitted: store.get<VersionMeta>('document_version_meta', resourceId)?.omitted ?? 0, ...(rows.length > 50 ? { nextCursor: String(versions[49]!.seq) } : {}) };
}
export interface TrackedDocument { resource: ProjectResource; path: string; lastRecorded?: { mtime: string; size: number; source: DesignDocumentVersion['source']; runId?: string }; lastSessionModified?: boolean }
/** The path-tracked object a (possibly closed) run target belonged to; recovery offers its path first and shows these facts. */
/** `pinnedResourceId` is the object recorded when recovery began; a later watch update (a GH copy sharing the DocumentID) cannot move it. */
export function trackedDocument(store: Store, projectId: string, target: TargetAddress, pinnedResourceId?: string): TrackedDocument | undefined {
  const identity = documentIdentity(target); if (!identity) return undefined;
  const resourceId = pinnedResourceId ?? store.get<DocumentWatch>('document_watch', watchKey(projectId, identity))?.resourceId;
  const resource = resourceId ? store.get<ProjectResource>('design_resource', resourceId) : undefined;
  if (!resource || resource.projectId !== projectId || resource.trashedAt || !resource.location || !('deviceId' in resource.location)) return undefined;
  const state = lineageRecord(store, resource), latest = store.get<VersionMeta>('document_version_meta', resource.resourceId)?.latest;
  // Only evidence about this very working copy may warn about its unsaved changes.
  const copy = sameDocument(state.liveDocument?.target, identity) ? state.liveDocument : sameDocument(state.previousLiveDocument?.target, identity) ? state.previousLiveDocument : undefined;
  return { resource, path: resource.location.path,
    ...(latest ? { lastRecorded: { mtime: latest.mtime, size: latest.size, source: latest.source, ...(latest.runId ? { runId: latest.runId } : {}) } } : {}),
    ...(copy?.lastModified !== undefined ? { lastSessionModified: copy.lastModified } : {}) };
}

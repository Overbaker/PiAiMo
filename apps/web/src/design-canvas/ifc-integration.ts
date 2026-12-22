// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { assertContract, type Artifact, type ArtifactRef, type CanvasDocumentActionReceipt, type IfcSuggestionV1 } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { captureHttp } from './host-capture.js';
import { restoreTarget } from './view-capture.js';
import { type IfcTagActions, type IfcTagEntry, type IfcObject } from './ifc-tags.js';
import { ifcTagsText as text } from './ifc-tags.text.js';

export interface PublishedIfcSuggestion {
  artifactRef: ArtifactRef; areaId: string; at: string; state: IfcTagEntry['status'];
  receipt?: CanvasDocumentActionReceipt; undoUntil?: string; author?: 'agent' | 'human'; objects?: IfcSuggestionV1['objects'];
}
export interface IfcCardEntry extends IfcTagEntry { artifactRef: ArtifactRef; parentRefs: ArtifactRef[]; jobKey?: string }
export function publishedIfcEntry(published: PublishedIfcSuggestion, artifact: Artifact, suggestion: IfcSuggestionV1): IfcCardEntry {
  return { id: `${published.artifactRef.artifactId}@${published.artifactRef.version}`, artifactRef: published.artifactRef, parentRefs: artifact.parentRefs,
    suggestion: published.objects ? { ...suggestion, objects: published.objects } : suggestion, status: published.state, author: published.author, written: published.receipt?.written, missing: published.receipt?.missing,
    previous: published.receipt?.previous, ...(published.undoUntil ? { writtenAt: new Date(Date.parse(published.undoUntil) - 600_000).toISOString() } : {}) };
}
export function useIfcSuggestions(controller: DesignCanvasController, areaId?: string) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const [entries, setEntries] = useState<IfcCardEntry[]>([]), [revision, setRevision] = useState(0);
  const refresh = useCallback(async () => { setRevision(value => value + 1); }, []);
  const area = controller.currentProjectArea(areaId);
  const scope = area?.areaId;
  const evidence = state.artifacts.filter(artifact => artifact.mediaType === 'application/vnd.aimo.ifc-suggestion+json'
    || artifact.mediaType === 'application/vnd.aimo.view-capture+json').map(artifact => `${artifact.artifactId}@${artifact.version}`).sort().join('|');
  useEffect(() => {
    const abort = new AbortController(), signal = abort.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!scope) { setEntries([]); return; }
    void (async () => {
      const list = await captureHttp<{ suggestions: PublishedIfcSuggestion[]; jobs?: Array<{ key: string; state: string; parentRefs: ArtifactRef[]; document: IfcSuggestionV1['document'] }> }>(controller.api, `/api/v1/projects/${encodeURIComponent(state.projectId)}/ifc-suggestions?areaId=${encodeURIComponent(scope)}`, 'GET', undefined, false, fetch, signal);
      const next: IfcCardEntry[] = [];
      for (const published of list.suggestions) {
        signal.throwIfAborted();
        const artifact = await controller.api.request<Artifact>('getArtifact', { params: { id: published.artifactRef.artifactId }, query: { version: published.artifactRef.version }, signal });
        signal.throwIfAborted();
        const url = await controller.previewUrl(published.artifactRef);
        signal.throwIfAborted();
        const response = await fetch(url, { credentials: 'same-origin', signal });
        if (!response.ok) throw new Error(text.jobFailedRetry);
        const suggestion = assertContract<IfcSuggestionV1>('IfcSuggestionV1' as Parameters<typeof assertContract>[0], await response.json());
        next.push(publishedIfcEntry(published, artifact, suggestion));
      }
      for (const job of list.jobs ?? []) if (job.state === 'failed') next.push({ id: job.key, jobKey: job.key, artifactRef: { artifactId: job.key, version: 1 }, parentRefs: job.parentRefs,
        status: 'failed', suggestion: { schemaVersion: 'aimo/ifc-suggestion/v1', document: job.document, objects: [] } });
      if (!signal.aborted && controller.currentProjectArea(scope)) {
        setEntries(next);
        // A first capture need not have a discussion/event stream. Follow its pending semantic job.
        if (list.jobs?.some(job => job.state === 'queued' || job.state === 'running')) timer = setTimeout(() => { void refresh(); }, 4000);
      }
    })().catch(error => { if (!signal.aborted && controller.currentProjectArea(scope)) controller.report(error); });
    return () => { clearTimeout(timer); abort.abort(); };
  }, [controller, state.projectId, scope, evidence, state.ifcEpoch, revision]);
  return { entries, refresh };
}
export function ifcCardActions(controller: DesignCanvasController, areaId: string, entry: IfcCardEntry, refresh: () => Promise<void>): IfcTagActions {
  const path = `/api/v1/projects/${encodeURIComponent(controller.state.projectId)}/ifc-suggestions`;
  const post = async (suffix: string, body: unknown) => { const result = await captureHttp(controller.api, path + suffix, 'POST', body); await refresh(); await controller.refreshDocuments(); return result; };
  const request = () => ({ artifactRef: entry.artifactRef, clientRequestId: crypto.randomUUID() });
  return {
    accept: (_entry, objects: IfcObject[]) => post('/accept', { ...request(), objects }),
    dismiss: () => post('/dismiss', entry.jobKey ? { jobKey: entry.jobKey } : { artifactRef: entry.artifactRef }),
    resuggest: () => post('/retry', entry.jobKey ? { jobKey: entry.jobKey } : { artifactRef: entry.artifactRef }),
    undo: () => post('/undo', request()),
    addEditable: async () => { const target = restoreTarget(controller.state, entry.suggestion); if (!target) throw new Error(text.documentClosed); await controller.setDocumentRole(areaId, target, entry.suggestion.document.documentId, 'edit'); await refresh(); },
    refresh: async () => { await controller.refreshDocuments(); await refresh(); },
  };
}

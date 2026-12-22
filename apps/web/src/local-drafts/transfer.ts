// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { transferText as text } from './transfer.text.js';
import type { Artifact, ArtifactRef, RouteOperation, UploadCompleteResponse, UploadTicket } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../api.js';
import { workerHashDraft } from './hash.js';
import type { LocalDraftRecord } from './store.js';

type UploadStatus = { state: 'pending' | 'received' | 'completed'; ticket: UploadTicket; received?: { size: number; contentHash: string }; completed?: UploadCompleteResponse };

export async function reconcileDraftUpload(api: ApiClient, record: Pick<LocalDraftRecord, 'projectId' | 'name' | 'size' | 'mediaType' | 'kind' | 'contentHash' | 'uploadIntentId'>, bytes: Blob, parents: ArtifactRef[], signal: AbortSignal, assertCurrent: () => void): Promise<Artifact> {
  const contentHash = record.contentHash ?? await workerHashDraft(bytes, signal);
  if (bytes.size !== record.size) throw new Error(text.sizeChanged);
  const verify = (artifact: Artifact): Artifact => {
    if (artifact.projectId !== record.projectId || artifact.size !== record.size || artifact.contentHash !== contentHash || artifact.availability !== 'available') throw new Error(text.cloudMismatch);
    return artifact;
  };
  const lookup = async (): Promise<UploadStatus | undefined> => {
    assertCurrent(); signal.throwIfAborted();
    try { return await api.request<UploadStatus>('getUploadIntent' as RouteOperation, { params: { id: record.projectId, intentId: record.uploadIntentId }, signal }); }
    catch (error) { if (error instanceof ApiFailure && error.status === 404) return undefined; throw error; }
  };
  let status = await lookup();
  if (status?.completed) return verify(status.completed.artifact);
  if (!status || Date.parse(status.ticket.expiresAt) <= Date.now()) {
    assertCurrent(); signal.throwIfAborted();
    const ticket = await api.request<UploadTicket>('createUpload', { params: { id: record.projectId }, body: { name: record.name, size: record.size, mediaType: record.mediaType, kind: record.kind, purpose: 'reference', parentRefs: parents, clientRequestId: record.uploadIntentId, expectedContentHash: contentHash }, signal });
    // Create may have reconciled a completed intent; never blindly retransmit completed bytes.
    status = await lookup() ?? { state: 'pending', ticket };
    if (status.completed) return verify(status.completed.artifact);
  }
  if (record.size > status.ticket.maxBytes) throw new Error(text.sizeLimit);
  if (!status.received) {
    assertCurrent(); signal.throwIfAborted();
    await api.uploadContent(status.ticket.uploadUrl, status.ticket.uploadToken, new File([bytes], record.name, { type: record.mediaType }), signal);
  } else if (status.received.size !== record.size || status.received.contentHash !== contentHash) throw new Error(text.previousMismatch);
  assertCurrent(); signal.throwIfAborted();
  const complete = await api.request<UploadCompleteResponse>('completeUpload', { params: { id: status.ticket.uploadId }, body: { size: record.size, contentHash }, signal });
  return verify(complete.artifact);
}

/** At most two originals in flight; a failure stops pending jobs and never triggers admission. */
export async function boundedDraftQueue<T>(items: readonly T[], operation: (item: T) => Promise<void>, signal: AbortSignal, concurrency = 2): Promise<void> {
  let cursor = 0, failure: unknown;
  const results = await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length && !failure && !signal.aborted) { const item = items[cursor++]!; try { await operation(item); } catch (error) { failure = error; throw error; } }
  }));
  const rejected = results.find(value => value.status === 'rejected');
  if (rejected?.status === 'rejected') throw rejected.reason;
  signal.throwIfAborted();
}

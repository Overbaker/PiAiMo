// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { uploadReferenceText } from './upload-reference.text.js';
import { assertContract, parseJson, validateHybridResult, validateProgram, HYBRID_RESULT_MEDIA_TYPE, PROGRAM_MEDIA_TYPE, METRICS_MEDIA_TYPE } from '@aimo/contracts/web';
import type { Artifact, ArtifactRef, ModelMetricsDocument, UploadTicket, UploadCompleteResponse } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';

export async function uploadCanvasReference(api: ApiClient, projectId: string, file: File): Promise<Artifact> {
  return uploadArtifact(api, projectId, file, await canvasReferenceMetadata(file));
}

export async function canvasReferenceMetadata(file: File): Promise<{ kind: Artifact['kind']; mediaType: string; parentRefs: ArtifactRef[] }> {
  const kind: Artifact['kind'] = file.type.startsWith('image/') ? 'image' : file.type === 'application/pdf' || /\.pdf$/i.test(file.name) ? 'pdf' : /\.(ghx?|3dm|obj|glb)$/i.test(file.name) ? 'model' : /\.cs$/i.test(file.name) ? 'code' : /\.json$/i.test(file.name) ? 'json' : 'file';
  let mediaType = kind === 'pdf' ? 'application/pdf' : /\.glb$/i.test(file.name) ? 'model/gltf-binary' : file.type || (kind === 'code' ? 'text/plain' : 'application/octet-stream');
  let parentRefs: ArtifactRef[] = [];
  if (kind === 'json' && file.size <= 524288) {
    const value = parseJson<{ schemaVersion?: string }>(await file.text(), { maxBytes: 524288 });
    if (value?.schemaVersion === 'aimo/model-metrics/v1') { const metrics = assertContract<ModelMetricsDocument>('ModelMetricsDocument', value); mediaType = METRICS_MEDIA_TYPE; parentRefs = [metrics.modelRef]; }
    else if (value?.schemaVersion === 'aimo/parameter-program/v1') { const program = validateProgram(value); mediaType = PROGRAM_MEDIA_TYPE; parentRefs = program.execution.kind === 'code' ? [program.execution.templateRef] : []; }
    else if (value?.schemaVersion === 'aimo/hybrid-result/v1') { const result = validateHybridResult(value); mediaType = HYBRID_RESULT_MEDIA_TYPE; parentRefs = [result.previews.reference, result.previews.current].filter((ref): ref is ArtifactRef => ref !== null); }
  }
  return { kind, mediaType, parentRefs };
}

/** Uploads bytes as a new immutable artifact version and returns the completed artifact. */
export async function uploadArtifact(api: ApiClient, projectId: string, file: File, meta: { kind: Artifact['kind']; mediaType: string; parentRefs: ArtifactRef[]; sourceRunId?: string }): Promise<Artifact> {
  const { kind, mediaType, parentRefs } = meta;
  const ticket = await api.request<UploadTicket>('createUpload', { params: { id: projectId }, body: { name: file.name, mediaType, size: file.size, purpose: 'reference', kind, parentRefs, ...(meta.sourceRunId ? { sourceRunId: meta.sourceRunId } : {}) } });
  if (file.size > ticket.maxBytes) throw new Error(uploadReferenceText.tooLarge);
  await api.uploadContent(ticket.uploadUrl, ticket.uploadToken, file);
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const contentHash = 'sha256:' + [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  return (await api.request<UploadCompleteResponse>('completeUpload', { params: { id: ticket.uploadId }, body: { size: file.size, contentHash } })).artifact;
}

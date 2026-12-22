// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import type { ArtifactContextPort, ArtifactContextResult } from './artifact-context.js';
import { artifactSliceSchema, decodeRetained, readArtifactSlice, unreadableReason, type ArtifactSliceRequest } from './artifact-slice.js';
import { fail } from './store.js';

export const ARTIFACT_READ_MAX_BYTES = 32768;
export interface ArtifactReadSelection { slice?: ArtifactSliceRequest; slices?: ArtifactSliceRequest[]; }
export interface ArtifactBatchRead extends ArtifactReadSelection { artifactRef: ArtifactRef; }
export const artifactReadSelectionSchema = { slice: artifactSliceSchema, slices: { type: 'array', minItems: 1, maxItems: 8, items: artifactSliceSchema } };
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Same retained-evidence projection for parents and workers, with explicit omissions and cursors. */
export function readBoundedArtifactText(port: ArtifactContextPort, artifact: Artifact, selection: ArtifactReadSelection = {}, maxBytes = ARTIFACT_READ_MAX_BYTES): ArtifactContextResult {
  const ref = { artifactId: artifact.artifactId, version: artifact.version };
  port.authorize(ref);
  if (selection.slice === null || selection.slices === null || Array.isArray(selection.slices) && selection.slices.some(slice => !slice || typeof slice !== 'object')) fail(400, 'artifact_slice_invalid', 'validation', 'Use a slice object with a JSON pointer.');
  if (selection.slice !== undefined && selection.slices !== undefined) fail(400, 'artifact_slice_invalid', 'validation', 'Choose slice or slices.');
  if (selection.slices !== undefined) {
    if (!Array.isArray(selection.slices) || selection.slices.length < 1 || selection.slices.length > 8) fail(400, 'artifact_slice_invalid', 'validation', 'Provide 1–8 slices.');
    const budget = Math.floor((maxBytes - 512) / selection.slices.length);
    const projections = selection.slices.map(slice => JSON.parse(readArtifactSlice(port, artifact, slice, budget, Math.min(2048, budget / 4)).text!));
    const result = { projection: 'artifact_slices', artifactRef: ref, complete: false, notice: 'Only requested fields are represented; other fields are omitted. Follow each slice pointer and nextOffset for omitted detail.', slices: projections };
    if (bytes(result) > maxBytes) fail(413, 'artifact_slice_budget', 'capability', 'Narrow the selection to fit the aggregate result budget.');
    return { mediaType: 'application/json', text: JSON.stringify(result) };
  }
  if (selection.slice) return readArtifactSlice(port, artifact, selection.slice, maxBytes);
  if (!(artifact.mediaType.startsWith('text/') || artifact.mediaType === 'application/json' || ['json', 'code'].includes(artifact.kind))) fail(413, 'worker_content_unsupported', 'capability', 'Use a single image read or a bounded text/JSON representation.');
  if (artifact.size > maxBytes) return readArtifactSlice(port, artifact, { pointer: '' }, maxBytes);
  const data = port.bytes(ref);
  if (data.length > maxBytes) return readArtifactSlice(port, artifact, { pointer: '' }, maxBytes);
  return { mediaType: artifact.mediaType, text: decodeRetained(data) };
}

/** Authorize the whole batch before loading any bytes. Batch results never inline binary content. */
export function readArtifactBatch(port: ArtifactContextPort, reads: ArtifactBatchRead[], maxBytes = ARTIFACT_READ_MAX_BYTES): ArtifactContextResult {
  if (!Array.isArray(reads) || reads.length < 1 || reads.length > 8) fail(400, 'artifact_batch_invalid', 'validation', 'Provide 1–8 independent artifact reads.');
  const refs = reads.map(read => assertContract<ArtifactRef>('ArtifactRef', read?.artifactRef));
  refs.forEach(ref => port.authorize(ref));
  const budget = Math.floor((maxBytes - 512) / reads.length);
  const results = reads.map((read, index) => {
    const ref = refs[index]!;
    // Always project batches so escaped raw text cannot expand beyond the aggregate envelope.
    try {
      const result = readBoundedArtifactText(port, port.artifact(ref), read.slice || read.slices ? read : { slice: { pointer: '' } }, budget);
      return { artifactRef: ref, projection: JSON.parse(result.text!) };
    } catch (error) {
      // One member whose content cannot be projected (an image, bytes that are not UTF-8, broken
      // JSON) is reported on its own; the other members are still read. Authorization, storage
      // and request errors are not about the member's content and still fail the batch.
      const reason = unreadableReason(error);
      if (!reason) throw error;
      return { artifactRef: ref, unreadable: { reason, message: (error as Error).message.slice(0, 256) } };
    }
  });
  const result = { projection: 'artifact_batch', results, notice: 'Independent retained reads; coverage and continuation are reported per selection.' };
  if (bytes(result) > maxBytes) fail(413, 'artifact_slice_budget', 'capability', 'Narrow the batch to fit the aggregate result budget.');
  return { mediaType: 'application/json', text: JSON.stringify(result) };
}

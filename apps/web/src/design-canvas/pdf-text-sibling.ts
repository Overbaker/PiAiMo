// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Artifact } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';
import { extractPdfText, type PdfTextResult } from '../pdf-text.js';
import { reconcileDraftUpload } from '../local-drafts/transfer.js';

/** Stable upload identity lets a resumed local sync reconcile the sibling after a lost response. */
export async function uploadPdfTextSibling(api: ApiClient, pdf: Artifact, source: Blob, signal: AbortSignal, assertCurrent: () => void, extract = extractPdfText): Promise<{ artifact: Artifact } | Exclude<PdfTextResult, { status: 'text' }>> {
  const result = await extract(source); assertCurrent(); signal.throwIfAborted();
  if (result.status !== 'text') return result;
  const file = new Blob([result.text], { type: 'text/plain' });
  const contentHash = 'sha256:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map(value => value.toString(16).padStart(2, '0')).join('');
  const artifact = await reconcileDraftUpload(api, {
    projectId: pdf.projectId, name: `${pdf.name}.txt`, size: file.size, kind: 'file', mediaType: 'text/plain', contentHash,
    uploadIntentId: `pdf-text:${pdf.artifactId}:${pdf.version}`,
  }, file, [{ artifactId: pdf.artifactId, version: pdf.version }], signal, assertCurrent);
  return { artifact };
}

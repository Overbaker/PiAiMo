// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { releasePdfPreviews, renderPdfPage } from '../pdf-preview.js';
import type { LocalDraftRecord } from './store.js';

/** Object URLs and PDF workers belong to one authenticated canvas lifetime. */
export class LocalDraftPreviews {
  private readonly images = new Map<string, string>();
  private readonly documents = new Set<string>();
  private disposed = false;
  async preview(record: LocalDraftRecord, blob: Blob): Promise<{ url: string; pageCount: number } | undefined> {
    if (this.disposed) return;
    const key = `local:${record.principalId}:${record.projectId}:${record.draftId}:${record.revision}`;
    if (record.kind === 'pdf') {
      this.documents.add(key);
      const result = await renderPdfPage(key, blob, record.page);
      if (this.disposed || !this.documents.has(key)) { releasePdfPreviews(key); return; }
      return result;
    }
    if (!record.mediaType.startsWith('image/')) return;
    let url = this.images.get(key); if (!url) { url = URL.createObjectURL(blob); this.images.set(key, url); }
    return { url, pageCount: 1 };
  }
  remove(draftId: string): void {
    for (const [key, url] of this.images) if (key.includes(`:${draftId}:`)) { URL.revokeObjectURL(url); this.images.delete(key); }
    for (const key of this.documents) if (key.includes(`:${draftId}:`)) { releasePdfPreviews(key); this.documents.delete(key); }
  }
  dispose(): void { this.disposed = true; for (const url of this.images.values()) URL.revokeObjectURL(url); this.images.clear(); for (const key of this.documents) releasePdfPreviews(key); this.documents.clear(); }
}

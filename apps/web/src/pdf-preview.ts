// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pdfPreviewText as text } from './pdf-preview.text.js';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from 'pdfjs-dist';

GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';
const documents = new Map<string, Promise<PDFDocumentProxy>>();
const loadingTasks = new Map<string, PDFDocumentLoadingTask>();
const previews = new Map<string, { url: string; pageCount: number }>();

/** Rasterizes a specific PDF page so annotation coordinates match that page, without viewer chrome. */
export async function renderPdfPage(artifactKey: string, source: string | Uint8Array | Blob, pageNumber: number): Promise<{ url: string; pageCount: number }> {
  const key = `${artifactKey}#${pageNumber}`;
  const cached = previews.get(key); if (cached) return cached;
  let document = documents.get(artifactKey);
  if (!document) {
    document = (async () => {
      const data = typeof source === 'string' ? { url: source, withCredentials: true } : { data: source instanceof Blob ? new Uint8Array(await source.arrayBuffer()) : source };
      const task = getDocument({ ...data, cMapUrl: '/pdf/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdf/standard_fonts/', wasmUrl: '/pdf/wasm/', useWasm: false });
      loadingTasks.set(artifactKey, task); return task.promise;
    })();
    documents.set(artifactKey, document);
    document.catch(() => documents.delete(artifactKey));
  }
  const pdf = await document;
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > pdf.numPages) throw new Error(text.pageLimit(pdf.numPages));
  const page = await pdf.getPage(pageNumber); const original = page.getViewport({ scale: 1 });
  const scale = Math.min(2, 1600 / Math.max(original.width, original.height)); const viewport = page.getViewport({ scale });
  const canvas = window.document.createElement('canvas'); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext('2d'); if (!context) throw new Error(text.cannotDraw);
  await page.render({ canvasContext: context, canvas, viewport }).promise;
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error(text.previewFailed)), 'image/png'));
  const result = { url: URL.createObjectURL(blob), pageCount: pdf.numPages };
  previews.set(key, result); page.cleanup();
  // Bounded raster cache; re-rendering a page never changes its artifact identity.
  if (previews.size > 40) { const oldest = previews.keys().next().value!; const value = previews.get(oldest); if (value) URL.revokeObjectURL(value.url); previews.delete(oldest); }
  return result;
}

export function clearPdfPreviews(): void {
  for (const preview of previews.values()) URL.revokeObjectURL(preview.url);
  previews.clear();
  for (const task of loadingTasks.values()) void task.destroy().catch(() => undefined);
  documents.clear(); loadingTasks.clear();
}

/** Revokes the local document's rasters and worker tasks when its owner leaves the canvas. */
export function releasePdfPreviews(documentKey: string): void {
  for (const [key, preview] of previews) if (key.startsWith(documentKey + '#')) { URL.revokeObjectURL(preview.url); previews.delete(key); }
  const task = loadingTasks.get(documentKey); if (task) void task.destroy().catch(() => undefined);
  loadingTasks.delete(documentKey); documents.delete(documentKey);
}

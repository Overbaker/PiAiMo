// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Limits apply to the entire document; never publish a truncated brief as authoritative text. */
export const PDF_TEXT_LIMITS = { sourceBytes: 20 * 1024 * 1024, pages: 200, textBytes: 256 * 1024 } as const;
export type PdfTextResult = { status: 'text'; text: string } | { status: 'no-text' | 'source-limit' | 'page-limit' | 'text-limit' };
export interface TextPdf {
  numPages: number;
  getPage(page: number): Promise<{ getTextContent(): Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>; cleanup(): void }>;
}
export type PdfTextLoader = (bytes: Uint8Array) => Promise<{ document: TextPdf; destroy(): Promise<void> }>;

const loadPdf: PdfTextLoader = async data => {
  // Lazy import keeps canvas startup and non-PDF uploads free of PDF worker initialization.
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
  GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';
  const task = getDocument({ data, cMapUrl: '/pdf/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdf/standard_fonts/', wasmUrl: '/pdf/wasm/', useWasm: false });
  try { return { document: await task.promise as TextPdf, destroy: () => task.destroy() }; }
  catch (error) { await task.destroy(); throw error; }
};

/** Reads only the existing text layer, sequentially, and releases the worker on every outcome. */
export async function extractPdfText(source: Blob, loader: PdfTextLoader = loadPdf): Promise<PdfTextResult> {
  if (source.size > PDF_TEXT_LIMITS.sourceBytes) return { status: 'source-limit' };
  const loaded = await loader(new Uint8Array(await source.arrayBuffer()));
  try {
    if (loaded.document.numPages > PDF_TEXT_LIMITS.pages) return { status: 'page-limit' };
    const pages: string[] = [], encoder = new TextEncoder(); let bytes = 0;
    for (let n = 1; n <= loaded.document.numPages; n++) {
      if (n > 1) bytes += 2;
      if (bytes > PDF_TEXT_LIMITS.textBytes) return { status: 'text-limit' };
      const page = await loaded.document.getPage(n);
      try {
        const parts: string[] = [];
        for (const item of (await page.getTextContent()).items) {
          if (typeof item.str !== 'string') continue;
          // pdfjs emits layout spaces itself. An extra space here would split CJK words across text runs.
          const part = item.str + (item.hasEOL ? '\n' : '');
          bytes += encoder.encode(part).byteLength;
          if (bytes > PDF_TEXT_LIMITS.textBytes) return { status: 'text-limit' };
          parts.push(part);
        }
        pages.push(parts.join('').trim());
      } finally { page.cleanup(); }
    }
    const text = pages.join('\n\n').trim();
    return text ? { status: 'text', text } : { status: 'no-text' };
  } finally { await loaded.destroy(); }
}

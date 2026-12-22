// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Artifact, AuthSession } from '@aimo/contracts/web';
import { extractPdfText, PDF_TEXT_LIMITS, type PdfTextLoader } from '../src/pdf-text.js';
import { uploadPdfTextSibling } from '../src/design-canvas/pdf-text-sibling.js';
import { ApiClient, ApiFailure } from '../src/api.js';
import { canvasReferenceMetadata } from '../src/design-canvas/upload-reference.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';

test('PDF names are recognized even when the browser provides no MIME type', async () => {
  assert.deepEqual(await canvasReferenceMetadata(new File(['pdf'], '任务书.PDF')), { kind: 'pdf', mediaType: 'application/pdf', parentRefs: [] });
});

function fixture(pages: Array<Array<{ str?: string; hasEOL?: boolean }>>, numPages = pages.length) {
  let cleaned = 0, destroyed = 0, read = 0;
  const loader: PdfTextLoader = async () => ({ document: { numPages, async getPage(n) { read++; return { async getTextContent() { return { items: pages[n - 1]! }; }, cleanup() { cleaned++; } }; } }, async destroy() { destroyed++; } });
  return { loader, counts: () => ({ cleaned, destroyed, read }) };
}

test('PDF extraction reads every page in order, preserves Chinese and line endings, and frees pages and worker', async () => {
  const f = fixture([[{ str: '容积率不大于 3.5', hasEOL: true }, { str: '建筑高度 24 m' }], [{ str: '第二页' }, {}]]);
  assert.deepEqual(await extractPdfText(new Blob(['pdf']), f.loader), { status: 'text', text: '容积率不大于 3.5\n建筑高度 24 m\n\n第二页' });
  assert.deepEqual(f.counts(), { read: 2, cleaned: 2, destroyed: 1 });
});

test('PDF text runs preserve contiguous Chinese terms and pdfjs-provided word spaces', async () => {
  const f = fixture([[{ str: '容' }, { str: '积' }, { str: '率不大于' }, { str: ' ' }, { str: '3.5', hasEOL: true }, { str: 'floor' }, { str: ' ' }, { str: 'area' }]]);
  assert.deepEqual(await extractPdfText(new Blob(['pdf']), f.loader), { status: 'text', text: '容积率不大于 3.5\nfloor area' });
});

test('scanned or whitespace-only PDFs have no text sibling', async () => {
  const api = new ApiClient(); api.request = async () => { throw Error('must not upload'); };
  for (const pages of [[[]], [[{ str: '  ', hasEOL: true }], []]]) {
    const f = fixture(pages);
    assert.deepEqual(await uploadPdfTextSibling(api, pdf, new Blob(['pdf']), new AbortController().signal, () => {}, source => extractPdfText(source, f.loader)), { status: 'no-text' });
    assert.equal(f.counts().destroyed, 1);
  }
});

test('whole-document limits reject source bytes before loading, pages before reading, and UTF-8 text without truncation', async () => {
  const f = fixture([], PDF_TEXT_LIMITS.pages + 1);
  assert.deepEqual(await extractPdfText(new Blob(['x'.repeat(PDF_TEXT_LIMITS.sourceBytes + 1)]), async () => { throw Error('must not load'); }), { status: 'source-limit' });
  assert.deepEqual(await extractPdfText(new Blob(['pdf']), f.loader), { status: 'page-limit' });
  assert.deepEqual(f.counts(), { read: 0, cleaned: 0, destroyed: 1 });
  const many = fixture([[{ str: '中'.repeat(44000) }], [{ str: '文'.repeat(44000) }], [{ str: 'must not read' }]]);
  assert.deepEqual(await extractPdfText(new Blob(['pdf']), many.loader), { status: 'text-limit' });
  assert.deepEqual(many.counts(), { read: 2, cleaned: 2, destroyed: 1 });
  const boundary = fixture(Array.from({ length: PDF_TEXT_LIMITS.pages }, () => []));
  assert.deepEqual(await extractPdfText(new Blob(['pdf']), boundary.loader), { status: 'no-text' });
  assert.equal(boundary.counts().read, PDF_TEXT_LIMITS.pages);
  const exact = fixture([[{ str: 'x'.repeat(PDF_TEXT_LIMITS.textBytes) }]]);
  const accepted = await extractPdfText(new Blob(['pdf']), exact.loader);
  assert.equal(accepted.status, 'text');
  if (accepted.status === 'text') assert.equal(Buffer.byteLength(accepted.text), PDF_TEXT_LIMITS.textBytes);
});

test('a page extraction failure still cleans up and destroys the worker', async () => {
  let cleaned = 0, destroyed = 0;
  await assert.rejects(extractPdfText(new Blob(['pdf']), async () => ({ document: { numPages: 1, async getPage() { return { async getTextContent() { throw Error('bad PDF'); }, cleanup() { cleaned++; } }; } }, async destroy() { destroyed++; } })), /bad PDF/);
  assert.equal(cleaned, 1); assert.equal(destroyed, 1);
});

test('account changes or cancellation after extraction prevent any sibling upload', async () => {
  const api = new ApiClient(); api.request = async () => { throw Error('must not upload'); };
  const abort = new AbortController();
  await assert.rejects(uploadPdfTextSibling(api, pdf, new Blob(['pdf']), abort.signal, () => { throw Error('account changed'); }, async () => ({ status: 'text', text: 'far 3.5' })), /account changed/);
  abort.abort();
  await assert.rejects(uploadPdfTextSibling(api, pdf, new Blob(['pdf']), abort.signal, () => {}, async () => ({ status: 'text', text: 'far 3.5' })), { name: 'AbortError' });
});

test('cancelling PDF preparation releases its job so the same local version can be synced again', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  const controller = new DesignCanvasController(api, 'p', 'board');
  const preparation = controller as unknown as { preparePdfText(pdf: Artifact, bytes: Blob, areaId: string, signal: AbortSignal): Promise<void>; pdfTextJobs: Map<string, Promise<void>> };
  const bytes = new Blob([new Uint8Array(PDF_TEXT_LIMITS.sourceBytes + 1)]), abort = new AbortController(); abort.abort();
  await assert.rejects(preparation.preparePdfText(pdf, bytes, 'area', abort.signal), { name: 'AbortError' });
  assert.equal(preparation.pdfTextJobs.size, 0);
  await preparation.preparePdfText(pdf, bytes, 'area', new AbortController().signal);
  assert.equal(Object.keys(controller.state.pdfTextNotices ?? {}).length, 1);
});

const pdf = { artifactId: 'pdf-original', version: 2, projectId: 'p', name: '任务书.pdf', kind: 'pdf' } as Artifact;
test('text sibling is text/plain, named after the PDF, cites its exact version, and reconciles a lost completion response', async () => {
  const api = new ApiClient(); let state: 'absent' | 'received' | 'completed' = 'absent', puts = 0, creates = 0;
  const text = '容积率不大于 3.5', size = Buffer.byteLength(text), contentHash = 'sha256:' + createHash('sha256').update(text).digest('hex');
  const artifact = { artifactId: 'text', version: 1, projectId: 'p', size, contentHash, availability: 'available' } as Artifact;
  const ticket = { uploadId: 'u', uploadUrl: '/content', uploadToken: 'test', maxBytes: 262144, expiresAt: '2099-01-01T00:00:00Z' };
  api.request = async <T>(operation: string, options?: any): Promise<T> => {
    if (operation === 'getUploadIntent') {
      assert.equal(options.params.intentId, 'pdf-text:pdf-original:2');
      if (state === 'absent') throw new ApiFailure(404, { code: 'not_found', category: 'validation', message: 'missing', retryPolicy: 'never', traceId: 'test' });
      return { state, ticket, ...(state === 'completed' ? { completed: { artifact } } : { received: { size, contentHash } }) } as T;
    }
    if (operation === 'createUpload') {
      creates++; assert.deepEqual(options.body.parentRefs, [{ artifactId: pdf.artifactId, version: 2 }]);
      assert.equal(options.body.name, '任务书.pdf.txt'); assert.equal(options.body.mediaType, 'text/plain'); assert.equal(options.body.kind, 'file');
      return ticket as T;
    }
    if (operation === 'completeUpload') { state = 'completed'; throw Error('lost completion'); }
    throw Error(operation);
  };
  api.uploadContent = async (_url, _token, file) => { puts++; assert.equal(await file.text(), text); state = 'received'; };
  const upload = () => uploadPdfTextSibling(api, pdf, new Blob(['pdf']), new AbortController().signal, () => {}, async () => ({ status: 'text', text }));
  await assert.rejects(upload(), /lost completion/);
  assert.deepEqual(await upload(), { artifact }); assert.equal(puts, 1); assert.equal(creates, 1);
});

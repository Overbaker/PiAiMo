// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipProvider } from '../src/ui/tooltip.js';
import type { DesignCanvasController } from '../src/design-canvas/controller.js';
import { LocalDraftBody, localDraftBody, localModelResource } from '../src/design-canvas/local-draft-body.js';

const render = (element: ReactElement): string => renderToStaticMarkup(h(TooltipProvider, { children: element }));
const record = (name: string, mediaType = 'application/octet-stream', size = 64) => ({ draftId: 'd1', revision: 2, name, mediaType, size, kind: 'file' });
const controller = {} as DesignCanvasController;

test('local drafts that are not images or PDFs show their content by format; the rest keep their page preview or none', () => {
  assert.deepEqual(localDraftBody(record('page.html', 'text/html')), { kind: 'visual', name: 'HTML' });
  assert.deepEqual(localDraftBody(record('plan.svg', 'image/svg+xml')), { kind: 'visual', name: 'SVG' });
  assert.deepEqual(localDraftBody(record('flow.mmd')), { kind: 'visual', name: 'Mermaid 流程图' });
  assert.deepEqual(localDraftBody(record('notes.md')), { kind: 'text', name: 'Markdown' });
  assert.deepEqual(localDraftBody(record('brief', 'text/markdown; charset=utf-8')), { kind: 'text', name: 'Markdown' });
  assert.deepEqual(localDraftBody(record('readme.txt')), { kind: 'text', name: '文本' });
  assert.deepEqual(localDraftBody(record('massing.glb')), { kind: 'model', name: '3D 模型' });
  assert.deepEqual(localDraftBody(record('m', 'model/gltf-binary')), { kind: 'model', name: '3D 模型' });
  assert.equal(localDraftBody(record('plan.png', 'image/png')), undefined);
  assert.equal(localDraftBody({ ...record('a.pdf', 'application/pdf'), kind: 'pdf' }), undefined);
  assert.equal(localDraftBody(record('model.3dm')), undefined);
});

test('a local text draft reads this browser once it mounts and shows the 1 MiB limit without reading', () => {
  let reads = 0; const read = async () => { reads++; return new Blob(['# 标题']); };
  assert.match(render(h(LocalDraftBody, { controller, record: record('notes.md'), read, alt: 'notes.md' })), /class="visual-preview is-loading"/);
  assert.match(render(h(LocalDraftBody, { controller, record: record('notes.md', 'text/markdown', 2 * 1024 * 1024), read, alt: 'notes.md' })), /1 MiB/);
  assert.equal(render(h(LocalDraftBody, { controller, record: record('model.3dm'), read, alt: 'model.3dm' })), '');
  assert.equal(reads, 0);
});

test('a local GLB draft opens the shared 3D card preview, whose scene reads the local bytes per revision', async () => {
  const bytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
  const html = render(h(LocalDraftBody, { controller, record: record('massing.glb'), read: async () => new Blob([bytes]), alt: 'massing.glb' }));
  assert.match(html, /class="card-model-preview is-idle"/);
  assert.match(html, /massing\.glb/);
  const resource = localModelResource({ draftId: 'd1', revision: 2 }, async draftId => { assert.equal(draftId, 'd1'); return new Blob([bytes]); });
  assert.equal(resource.id, 'local:d1'); assert.equal(resource.version, 2);
  assert.deepEqual(new Uint8Array(await resource.read(new AbortController().signal)), bytes);
});

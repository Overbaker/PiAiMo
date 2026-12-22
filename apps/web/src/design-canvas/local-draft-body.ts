// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { localDraftBodyText } from './local-draft-body.text.js';
import { visualPreviewText } from './visual-preview.text.js';
import { createElement as h, useEffect, useMemo, useState } from 'react';
import type { DesignCanvasController } from './controller.js';
import { CardModelPreview } from './card-model-preview.js';
import type { SceneResource } from './scene-renderer.js';
import { TextResult } from './task-outputs.js';
import { LocalVisualPreview, VISUAL_READ_LIMIT, visualFormat, visualFormatName } from './visual-preview.js';

/** The fields of a local draft its preview needs; its bytes stay in this browser (local-visual-preview). */
export interface LocalDraftShown { draftId: string; revision: number; mediaType: string; name: string; size: number; kind?: string }
/** How a local draft that is not an image or PDF shows its content on the card, if it can. */
export type LocalDraftBodyKind = { kind: 'visual'; name: string } | { kind: 'text'; name: string } | { kind: 'model'; name: string };

const media = (record: Pick<LocalDraftShown, 'mediaType'>) => record.mediaType.split(';')[0]!.trim().toLowerCase();
/** SVG/HTML/Mermaid by `visualFormat`; plain text and Markdown as text results; GLB as a 3D model. PDFs and raster images keep their page preview. */
export function localDraftBody(record: Pick<LocalDraftShown, 'mediaType' | 'name' | 'kind'>): LocalDraftBodyKind | undefined {
  if (record.kind === 'pdf') return undefined;
  const visual = visualFormat(record);
  if (visual) return { kind: 'visual', name: visualFormatName(visual) };
  if (media(record) === 'text/markdown' || /\.(md|markdown)$/i.test(record.name)) return { kind: 'text', name: localDraftBodyText.markdown };
  if (media(record) === 'text/plain' || /\.txt$/i.test(record.name)) return { kind: 'text', name: localDraftBodyText.text };
  if (media(record) === 'model/gltf-binary' || /\.glb$/i.test(record.name)) return { kind: 'model', name: localDraftBodyText.model };
  return undefined;
}

/** A local text or Markdown draft, rendered as the text result a synced text artifact shows. */
export function LocalTextPreview({ record, read }: { record: LocalDraftShown; read: (draftId: string) => Promise<Blob> }) {
  const tooLarge = record.size > VISUAL_READ_LIMIT;
  const [text, setText] = useState<{ value?: string; error?: string }>({});
  useEffect(() => {
    if (tooLarge) return;
    let live = true;
    setText({});
    read(record.draftId).then(blob => blob.text()).then(value => { if (live) setText({ value }); }, error => { if (live) setText({ error: error instanceof Error ? error.message : visualPreviewText.unavailable }); });
    return () => { live = false; };
  }, [record.draftId, record.revision, tooLarge]);
  if (tooLarge) return h('div', { className: 'visual-preview is-message', role: 'note' }, visualPreviewText.tooLarge);
  if (text.error) return h('div', { className: 'visual-preview is-error', role: 'alert' }, h('strong', {}, text.error));
  if (text.value === undefined) return h('div', { className: 'visual-preview is-loading', role: 'status' }, visualPreviewText.loading);
  return h(TextResult, { text: text.value });
}

/** The 3D scene source of a local GLB draft: this browser's copy, one load per revision. */
export function localModelResource(record: Pick<LocalDraftShown, 'draftId' | 'revision'>, read: (draftId: string) => Promise<Blob>): SceneResource {
  return { id: `local:${record.draftId}`, version: record.revision, read: () => read(record.draftId).then(blob => blob.arrayBuffer()) };
}

/** A local GLB draft in the same 3D card preview as a synced model; the scene reads this browser's copy. */
export function LocalModelPreview({ controller, record, read }: { controller: DesignCanvasController; record: LocalDraftShown; read: (draftId: string) => Promise<Blob> }) {
  const resource = useMemo(() => localModelResource(record, read), [record.draftId, record.revision]);
  return h(CardModelPreview, { controller, artifact: { artifactId: `local:${record.draftId}`, version: record.revision, name: record.name, size: record.size }, resource });
}

/** The card body of a local draft, or undefined when it shows a page preview or no preview. */
export function LocalDraftBody({ controller, record, read, alt }: { controller: DesignCanvasController; record: LocalDraftShown; read: (draftId: string) => Promise<Blob>; alt: string }) {
  const shown = localDraftBody(record);
  if (shown?.kind === 'visual') return h(LocalVisualPreview, { record, read, alt });
  if (shown?.kind === 'text') return h(LocalTextPreview, { record, read });
  if (shown?.kind === 'model') return h(LocalModelPreview, { controller, record, read });
  return null;
}

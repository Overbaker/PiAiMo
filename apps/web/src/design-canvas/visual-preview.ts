// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { visualPreviewText } from './visual-preview.text.js';
import type { Artifact, ArtifactRef } from '@aimo/contracts/web';
import { createElement as h, useEffect, useState } from 'react';

/** SVG drawings, static HTML pages and Mermaid diagrams shown directly on cards (canvas-visual-artifacts). */
export type VisualFormat = 'svg' | 'html' | 'mermaid';
/** Larger files show a download hint instead of being read into the page. */
export const VISUAL_READ_LIMIT = 1024 * 1024;
/** Prepended to every HTML artifact: no network loads; the empty sandbox already disables scripts, forms and navigation. */
export const HTML_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`;

const mediaFormats: Record<string, VisualFormat> = { 'image/svg+xml': 'svg', 'text/html': 'html', 'text/vnd.mermaid': 'mermaid' };
const extensionFormats: Array<[RegExp, VisualFormat]> = [[/\.svg$/i, 'svg'], [/\.html?$/i, 'html'], [/\.(mmd|mermaid)$/i, 'mermaid']];

/** The visual format of an artifact, by media type first and then by file name (uploads often arrive as octet-stream). */
export function visualFormat(artifact: Pick<Artifact, 'mediaType' | 'name'>): VisualFormat | undefined {
  const media = artifact.mediaType.split(';')[0]!.trim().toLowerCase();
  return mediaFormats[media] ?? extensionFormats.find(([pattern]) => pattern.test(artifact.name))?.[1];
}

/** The iframe document of an HTML artifact: its text behind a policy that blocks every load. */
export function htmlSrcDoc(text: string): string {
  // Navigation is outside the policy: links stay inert and refresh redirects are dropped, so the frame never leaves the artifact.
  return `<!doctype html>${HTML_POLICY}<style>a,area{pointer-events:none}</style>${text.replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')}`;
}

/**
 * An SVG with an intrinsic size, so it scales inside an `<img>`: a missing or relative width/height is taken
 * from the viewBox. Returns undefined when the text has no SVG root.
 */
export function sizedSvg(text: string, parser: Pick<DOMParser, 'parseFromString'> = new DOMParser()): string | undefined {
  const doc = parser.parseFromString(text, 'image/svg+xml'), root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length) return undefined;
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const absolute = (value: string | null) => !!value && /^\d+(\.\d+)?(px)?$/.test(value.trim());
  if (box.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0) {
    // A missing dimension follows the viewBox's aspect ratio from the one that is given.
    const width = absolute(root.getAttribute('width')) ? parseFloat(root.getAttribute('width')!) : undefined, height = absolute(root.getAttribute('height')) ? parseFloat(root.getAttribute('height')!) : undefined;
    const shown = width !== undefined && height !== undefined ? [width, height] : width !== undefined ? [width, width * box[3]! / box[2]!] : height !== undefined ? [height * box[2]! / box[3]!, height] : [box[2]!, box[3]!];
    root.setAttribute('width', String(shown[0])); root.setAttribute('height', String(shown[1]));
    root.removeAttribute('style');
  }
  if (!root.getAttribute('xmlns')) root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return new XMLSerializer().serializeToString(root);
}

let mermaidReady: Promise<typeof import('mermaid').default> | undefined, mermaidCount = 0;
/** The Mermaid renderer, loaded on first use into its own chunk. Strict security; plain SVG text labels (no foreignObject). */
const loadMermaid = () => mermaidReady ??= import('mermaid').then(({ default: mermaid }) => {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', htmlLabels: false, flowchart: { htmlLabels: false }, suppressErrorRendering: true });
  return mermaid;
});

type Shown = { state: 'loading' } | { state: 'image'; url: string } | { state: 'html'; doc: string } | { state: 'error'; message: string; source?: string } | { state: 'too_large' };

/** One visual message box: loading, too large, or an error with the source text when there is one. */
function VisualMessage({ shown }: { shown: Extract<Shown, { state: 'loading' | 'too_large' | 'error' }> }) {
  if (shown.state === 'loading') return h('div', { className: 'visual-preview is-loading', role: 'status' }, visualPreviewText.loading);
  if (shown.state === 'too_large') return h('div', { className: 'visual-preview is-message', role: 'note' }, visualPreviewText.tooLarge);
  return h('div', { className: 'visual-preview is-error', role: 'alert' }, h('strong', {}, shown.message), shown.source && h('pre', { className: 'visual-preview-source' }, shown.source));
}

/**
 * Renders visual text already read: SVG and Mermaid become an image from a blob, HTML a script-less sandboxed frame.
 * The one render path for cloud artifacts and local drafts (local-visual-preview D2).
 */
export function VisualContent({ format, text, alt }: { format: VisualFormat; text: string; alt: string }) {
  const [shown, setShown] = useState<Shown>(() => format === 'html' ? { state: 'html', doc: htmlSrcDoc(text) } : { state: 'loading' });
  useEffect(() => {
    if (format === 'html') { setShown({ state: 'html', doc: htmlSrcDoc(text) }); return; }
    let live = true, url: string | undefined;
    const image = (svg: string | undefined, source: string) => {
      if (!svg) { setShown({ state: 'error', message: visualPreviewText.invalidImage, source }); return; }
      url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })); setShown({ state: 'image', url });
    };
    if (format === 'svg') image(sizedSvg(text), text);
    else {
      setShown({ state: 'loading' });
      void loadMermaid().then(async mermaid => {
        try { const { svg } = await mermaid.render(`aimo-mermaid-${++mermaidCount}`, text); if (live) image(sizedSvg(svg), text); }
        catch (error) { if (live) setShown({ state: 'error', message: visualPreviewText.syntaxError(error instanceof Error ? error.message : String(error)), source: text }); }
      }, () => { if (live) setShown({ state: 'error', message: visualPreviewText.unavailable }); });
    }
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [format, text]);

  if (shown.state === 'html') return h('iframe', { className: 'visual-preview is-html', sandbox: '', srcDoc: shown.doc, title: alt, referrerPolicy: 'no-referrer' });
  if (shown.state === 'image') return h('div', { className: 'visual-preview is-image' }, h('img', { src: shown.url, alt, draggable: false }));
  return h(VisualMessage, { shown });
}

type Read = { state: 'loading' } | { state: 'text'; text: string } | { state: 'error'; message: string } | { state: 'too_large' };

/** Reads a visual file's text once per `readKey` (size checked first), then hands it to `VisualContent`. */
function VisualLoader({ format, size, readKey, read, alt }: { format: VisualFormat; size: number; readKey: string; read: () => Promise<string>; alt: string }) {
  const [text, setText] = useState<Read>(() => size > VISUAL_READ_LIMIT ? { state: 'too_large' } : { state: 'loading' });
  useEffect(() => {
    if (size > VISUAL_READ_LIMIT) { setText({ state: 'too_large' }); return; }
    let live = true;
    setText({ state: 'loading' });
    read().then(value => { if (live) setText({ state: 'text', text: value }); }, error => { if (live) setText({ state: 'error', message: error instanceof Error ? error.message : visualPreviewText.unavailable }); });
    return () => { live = false; };
  }, [readKey, size]);
  return text.state === 'text' ? h(VisualContent, { format, text: text.text, alt }) : h(VisualMessage, { shown: text });
}

/** A cloud artifact's visual preview: its bytes come from a preview ticket. */
export function VisualPreview({ artifact, previewUrl, alt }: { artifact: Artifact; previewUrl: (ref: ArtifactRef) => Promise<string>; alt: string }) {
  const format = visualFormat(artifact);
  if (!format) return null;
  return h(VisualLoader, { format, size: artifact.size, alt, readKey: `${artifact.artifactId}@${artifact.version}`, read: async () => {
    const response = await fetch(await previewUrl({ artifactId: artifact.artifactId, version: artifact.version }), { credentials: 'same-origin' });
    if (!response.ok) throw new Error(visualPreviewText.readFailed);
    return response.text();
  } });
}

/** A local draft's visual preview: its bytes are read from this browser and never uploaded (local-visual-preview D2). */
export function LocalVisualPreview({ record, read, alt }: { record: { draftId: string; revision: number; mediaType: string; name: string; size: number }; read: (draftId: string) => Promise<Blob>; alt: string }) {
  const format = visualFormat(record);
  if (!format) return null;
  return h(VisualLoader, { format, size: record.size, alt, readKey: `${record.draftId}:${record.revision}`, read: () => read(record.draftId).then(blob => blob.text()) });
}

/** The short name of a visual format, shown as a card's kind. */
export const visualFormatName = (format: VisualFormat): string => format === 'svg' ? visualPreviewText.formatSvg : format === 'html' ? visualPreviewText.formatHtml : visualPreviewText.formatMermaid;

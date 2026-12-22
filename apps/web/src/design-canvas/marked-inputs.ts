// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { interfaceError } from './interface-error.js';
import { markedInputsText } from './marked-inputs.text.js';
import type { Annotation, Artifact, ArtifactRef, RunIntent } from '@aimo/contracts/web';
import { strokePixels } from './drawing.js';
import { canonicalJson } from '@aimo/contracts/web';
import { inCreationOrder, toDisplay, type Size2D } from './annotation-layer.js';
import { captureRecordRefs } from './view-capture.js';

/** What submitting needs from the controller to add the marked page images and capture records. */
export interface MarkedInputHost {
  readonly state: { artifacts: Artifact[] };
  previewUrl(ref: ArtifactRef): Promise<string>;
  uploadSketch(image: Blob, name: string, basedOn?: ArtifactRef): Promise<ArtifactRef>;
}

/** The long edge of a flattened page, in pixels. */
export const MARKED_PAGE_MAX_EDGE = 4096;
const key = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;

/** The drawing calls a flattened page uses; a 2D canvas context provides them. */
export interface MarkCanvas {
  strokeStyle: string | CanvasGradient | CanvasPattern; fillStyle: string | CanvasGradient | CanvasPattern; lineWidth: number; lineJoin: CanvasLineJoin; font: string; textAlign: CanvasTextAlign; textBaseline: CanvasTextBaseline;
  beginPath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; stroke(): void; arc(x: number, y: number, radius: number, start: number, end: number): void; fill(): void; fillText(text: string, x: number, y: number): void;
}

/**
 * Draws numbered marks over a page drawn at `size`, through the same display transform as the cards
 * (rotation 0): a region as its outline numbered at its top-left, a point as a numbered pin.
 */
export function drawNumberedMarks(context: MarkCanvas, size: Size2D, marks: readonly Annotation[]): void {
  const unit = Math.max(2, Math.round(Math.max(size.width, size.height) / 400)), radius = unit * 6;
  const at = (point: { x: number; y: number }) => toDisplay(size, size, point, 0)!;
  marks.forEach((mark, index) => {
    let label: { x: number; y: number };
    if (mark.kind === 'stroke') {
      const points = mark.points.map(at);
      // Each stroke keeps its own colour and thickness (brush presets), scaled with the page like the pins.
      context.strokeStyle = mark.color; context.lineWidth = unit * strokePixels(mark.width) / 2; context.lineJoin = 'round';
      context.beginPath(); points.forEach((point, step) => step ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y)); context.stroke();
      label = { x: Math.min(...points.map(point => point.x)), y: Math.min(...points.map(point => point.y)) };
    } else label = at(mark.position);
    const x = Math.min(Math.max(label.x, radius), size.width - radius), y = Math.min(Math.max(label.y, radius), size.height - radius);
    context.fillStyle = mark.color; context.beginPath(); context.arc(x, y, radius, 0, Math.PI * 2); context.fill();
    context.fillStyle = '#ffffff'; // color-literal-ok: drawn into the flattened image
    context.font = `600 ${Math.round(radius * 1.2)}px sans-serif`; context.textAlign = 'center'; context.textBaseline = 'middle';
    context.fillText(String(index + 1), x, y);
  });
}

async function pageUrl(host: MarkedInputHost, ref: ArtifactRef, artifact: Artifact | undefined, page: number): Promise<string> {
  const url = await host.previewUrl(ref);
  if (artifact?.kind !== 'pdf') return url;
  const { renderPdfPage } = await import('../pdf-preview.js');
  return (await renderPdfPage(key(ref), url, page)).url;
}
async function renderMarkedPage(page: { url: string; marks: readonly Annotation[] }): Promise<Blob> {
  const image = new Image(); image.src = page.url; await image.decode();
  const scale = Math.min(1, MARKED_PAGE_MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight, 1));
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d'); if (!context) throw new Error(markedInputsText.drawFailed);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  drawNumberedMarks(context, { width: canvas.width, height: canvas.height }, page.marks);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(markedInputsText.encodeFailed)), 'image/png'));
}
/** The page raster and the flattening step; replaced in tests, which have no DOM canvas. */
export const markedPageRenderer = { pageUrl, render: renderMarkedPage };

/** A short content digest of a page's marks: what they say and where, in creation order. */
export async function markDigest(marks: readonly Annotation[]): Promise<string> {
  const content = canonicalJson(marks.map(mark => mark.kind === 'text' ? { id: mark.annotationId, position: mark.position, text: mark.text } : { id: mark.annotationId, points: mark.points, text: mark.text ?? null }));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)));
  return [...bytes.slice(0, 8)].map(value => value.toString(16).padStart(2, '0')).join('');
}
export const markedPageName = (pageId: string, digest: string): string => `标注-${pageId}-${digest}.png`; // han-allow: Stable derived-artifact filename used for cache lookup across reloads and locales.

const caches = new WeakMap<object, Map<string, ArtifactRef>>();
/**
 * One marked image per annotated page of the intent, derived from the exact version. A page whose
 * marks are unchanged reuses its earlier image (found by name and lineage after a reload).
 */
export async function markedPageRefs(host: MarkedInputHost, intent: Pick<RunIntent, 'annotations'>): Promise<ArtifactRef[]> {
  const pages = new Map<string, { ref: ArtifactRef; pageId: string; marks: Annotation[] }>();
  for (const mark of intent.annotations) {
    const id = `${key(mark.artifactRef)}#${mark.pageId}`;
    const entry = pages.get(id) ?? { ref: { artifactId: mark.artifactRef.artifactId, version: mark.artifactRef.version }, pageId: mark.pageId, marks: [] };
    entry.marks.push(mark); pages.set(id, entry);
  }
  let cache = caches.get(host); if (!cache) { cache = new Map(); caches.set(host, cache); }
  const refs: ArtifactRef[] = [];
  for (const { ref, pageId, marks } of pages.values()) {
    const ordered = inCreationOrder(marks), digest = await markDigest(ordered), name = markedPageName(pageId, digest), cacheKey = `${key(ref)}#${pageId}#${digest}`;
    let derived = cache.get(cacheKey);
    if (!derived) {
      const earlier = host.state.artifacts.find(value => value.name === name && value.availability === 'available' && value.parentRefs.some(parent => key(parent) === key(ref)));
      if (earlier) derived = { artifactId: earlier.artifactId, version: earlier.version };
    }
    if (!derived) {
      const artifact = host.state.artifacts.find(value => key(value) === key(ref)), page = Number(/^page-(\d+)$/.exec(pageId)?.[1]) || 1;
      try {
        const url = await markedPageRenderer.pageUrl(host, ref, artifact, page);
        derived = await host.uploadSketch(await markedPageRenderer.render({ url, marks: ordered }), name, ref);
      } catch (error) { throw new Error(markedInputsText.generationFailed(interfaceError(error, markedInputsText.unknownReason))); }
    }
    cache.set(cacheKey, derived); refs.push(derived);
  }
  return refs;
}

/** Adds the marked page images and the records of referenced Rhino captures to a frozen intent's inputs; unmarked plain inputs stay as they were. */
export async function addAnnotatedInputs(host: MarkedInputHost, intent: RunIntent): Promise<void> {
  const extra = [...await markedPageRefs(host, intent), ...captureRecordRefs(host.state.artifacts, intent.inputArtifactRefs)];
  if (!extra.length) return;
  intent.inputArtifactRefs = [...new Map([...intent.inputArtifactRefs, ...extra].map(ref => [key(ref), { artifactId: ref.artifactId, version: ref.version }])).values()];
}

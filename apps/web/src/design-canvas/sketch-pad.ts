// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from './error-copy.js';
import { sketchPadText, sketchPadTextByLocale } from './sketch-pad.text.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { Button } from '../ui/button.js';
import { ANNOTATION_COLOR } from '../annotation-color.js';
import { displayBox } from './annotation-layer.js';

type Stroke = Array<{ x: number; y: number }>;
const WIDTH = 1200, HEIGHT = 800;

/** Fits an image inside the sketch area, centred, without distortion (the cards' `displayBox` at rotation 0). */
export function containRect(image: { width: number; height: number }, box = { width: WIDTH, height: HEIGHT }): { x: number; y: number; width: number; height: number } {
  return sketchImageBox(image, 0, box);
}

export interface SketchRegion { x: number; y: number; width: number; height: number }
export type SketchRotation = 0 | 90 | 180 | 270;

/** Where the background sits on the sheet when shown as the card shows it: turned by the placement rotation, then contained. */
export function sketchImageBox(image: { width: number; height: number }, rotation: SketchRotation = 0, box = { width: WIDTH, height: HEIGHT }): { x: number; y: number; width: number; height: number } {
  const shown = displayBox(box, image, rotation);
  return shown ? { x: shown.left, y: shown.top, width: shown.width, height: shown.height } : { x: 0, y: 0, width: 0, height: 0 };
}

/** What a sketch is drawn over: an image card's own file, or the page raster a PDF card currently shows; nothing for other cards. */
export function sketchBackdrop(artifact: { availability: string; mediaType: string; kind: string } | undefined, shownPage: string | undefined): 'file' | { page: string } | undefined {
  if (artifact?.availability !== 'available') return undefined;
  if (artifact.mediaType.startsWith('image/')) return 'file';
  return artifact.kind === 'pdf' && shownPage ? { page: shownPage } : undefined;
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;
/** The marked region in words, relative to the picture as the card shows it. */
export function sketchRegionText(region: SketchRegion): string {
  return sketchPadText.region(percent(region.x), percent(region.y), percent(region.width), percent(region.height));
}
/**
 * A link note carrying the sketch's region on its own last line, replacing an earlier one. The relation has no
 * region field, so the note is where the region reaches the person and the agent.
 */
export function withSketchRegion(note: string, region: SketchRegion | undefined, max = 2000): string {
  const kept = note.split('\n').filter(line => !line.startsWith(sketchPadTextByLocale.zh.regionPrefix) && !line.startsWith(sketchPadTextByLocale.en.regionPrefix)).join('\n').trim();
  if (!region) return kept;
  const line = sketchRegionText(region);
  return `${kept.slice(0, Math.max(0, max - line.length - 1))}${kept ? '\n' : ''}${line}`;
}
/**
 * Normalized bounds (0..1, origin top-left) of the strokes within `box` (the drawn image, or the whole sheet),
 * clipped to it; undefined when no stroke touches the box.
 */
export function strokeRegion(strokes: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>, box = { x: 0, y: 0, width: WIDTH, height: HEIGHT }): SketchRegion | undefined {
  const points = strokes.flat(); if (!points.length || box.width <= 0 || box.height <= 0) return undefined;
  const clamp = (value: number): number => Math.min(1, Math.max(0, value));
  const xs = points.map(point => (point.x - box.x) / box.width), ys = points.map(point => (point.y - box.y) / box.height);
  const left = clamp(Math.min(...xs)), right = clamp(Math.max(...xs)), top = clamp(Math.min(...ys)), bottom = clamp(Math.max(...ys));
  if (Math.max(...xs) < 0 || Math.min(...xs) > 1 || Math.max(...ys) < 0 || Math.min(...ys) > 1) return undefined;
  const round = (value: number): number => Math.round(value * 1e4) / 1e4;
  return { x: round(left), y: round(top), width: round(Math.min(right - left, 1 - left)), height: round(Math.min(bottom - top, 1 - top)) };
}

/**
 * Freehand sketching over a card's image (or a blank sheet). Saving flattens the image and the
 * strokes into one PNG, so the sketch reads on its own wherever it is shown later; the region of the
 * marks within the image is reported alongside it.
 */
/** `rotation`: the source card's placement rotation, so the background matches what the card shows. */
export function SketchPad({ title, background, rotation = 0, save, close }: { title: string; background?: () => Promise<string | undefined>; rotation?: SketchRotation; save(image: Blob, marks: { region?: SketchRegion }): Promise<void>; close(): void }) {
  const canvas = useRef<HTMLCanvasElement>(null), image = useRef<HTMLImageElement | undefined>(undefined);
  const [strokes, setStrokes] = useState<Stroke[]>([]), drawing = useRef<Stroke | undefined>(undefined);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [ready, setReady] = useState(!background);

  const paint = (pending?: Stroke) => {
    const context = canvas.current?.getContext('2d'); if (!context) return;
    const surface = getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-surface-container-lowest').trim();
    context.fillStyle = surface || context.fillStyle; context.fillRect(0, 0, WIDTH, HEIGHT);
    if (image.current) {
      const box = sketchImageBox({ width: image.current.naturalWidth, height: image.current.naturalHeight }, rotation), turned = rotation % 180 !== 0;
      const width = turned ? box.height : box.width, height = turned ? box.width : box.height;
      context.save(); context.translate(box.x + box.width / 2, box.y + box.height / 2); context.rotate(rotation * Math.PI / 180);
      context.drawImage(image.current, -width / 2, -height / 2, width, height); context.restore();
    }
    context.strokeStyle = ANNOTATION_COLOR; context.lineWidth = 6; context.lineCap = 'round'; context.lineJoin = 'round';
    for (const stroke of pending ? [...strokes, pending] : strokes) {
      context.beginPath(); stroke.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y)); context.stroke();
    }
  };
  useEffect(() => {
    let live = true;
    void (async () => {
      const url = await background?.();
      if (!url || !live) return;
      const loaded = new Image(); loaded.src = url;
      await loaded.decode();
      if (live) image.current = loaded;
    })().catch(() => { if (live) setError(sketchPadText.imageFailed); }).finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, []);
  useEffect(() => { paint(); }, [strokes, ready]);

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width * WIDTH, y: (event.clientY - box.top) / box.height * HEIGHT };
  };
  const finish = () => { const stroke = drawing.current; drawing.current = undefined; if (stroke && stroke.length > 1) setStrokes(previous => [...previous, stroke]); };
  const store = () => {
    const target = canvas.current; if (!target || !strokes.length || busy) return;
    setBusy(true); setError('');
    target.toBlob(blob => {
      if (!blob) { setBusy(false); setError(sketchPadText.exportFailed); return; }
      const box = image.current ? sketchImageBox({ width: image.current.naturalWidth, height: image.current.naturalHeight }, rotation) : undefined;
      const region = strokeRegion(strokes, box);
      void save(blob, region ? { region } : {}).then(close, value => { setBusy(false); setError(value instanceof Error ? errorMessage(value) : sketchPadText.saveFailed); });
    }, 'image/png');
  };
  return h(Dialog, { open: true, onOpenChange: (open: boolean) => { if (!open && !busy) close(); } },
    h(DialogContent, { title, size: 'lg', closeLabel: sketchPadText.close },
      h('div', { className: 'sketch-pad' },
        h('canvas', {
          ref: canvas, width: WIDTH, height: HEIGHT, className: 'sketch-pad-canvas', role: 'img', 'aria-label': sketchPadText.drawLabel(title),
          onPointerDown: (event: React.PointerEvent<HTMLCanvasElement>) => { if (!ready || busy) return; event.currentTarget.setPointerCapture(event.pointerId); drawing.current = [point(event)]; },
          onPointerMove: (event: React.PointerEvent<HTMLCanvasElement>) => { if (!drawing.current) return; drawing.current.push(point(event)); paint(drawing.current); },
          onPointerUp: finish, onPointerCancel: finish,
        }),
        error && h('p', { className: 'sketch-pad-error', role: 'alert' }, error),
        h('div', { className: 'sketch-pad-actions' },
          h(Button, { disabled: !strokes.length || busy, onClick: () => setStrokes(previous => previous.slice(0, -1)) }, sketchPadText.undoStroke),
          h(Button, { disabled: !strokes.length || busy, onClick: () => setStrokes([]) }, sketchPadText.clear),
          h('span', { className: 'sketch-pad-spacer' }),
          h(Button, { variant: 'default', size: 'default', disabled: !strokes.length || busy, onClick: store }, busy ? sketchPadText.saving : sketchPadText.save)))));
}

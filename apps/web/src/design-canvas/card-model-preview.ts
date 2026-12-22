// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { cardModelPreviewText } from './card-model-preview.text.js';
import { Button } from '../ui/button.js';
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import type { RegionCoordinateTransform, ScreenRegion, WorldRegion } from '../model-region.js';
import type { ModelCameraState } from '../model-camera.js';
import type { Artifact } from '@aimo/contracts/web';
import { safeTicketUrl } from '../api.js';
import type { ModelViewAccess } from '../glb-viewer.js';
import type { DesignCanvasController } from './controller.js';
import { useSuggestedCamera } from './model-representations.js';
import type { ProjectionView } from './task-outputs.js';
import { observeSceneViewport, sceneHostMetrics, SceneSession, type SceneResource, type SceneState, type ThreeSceneOptions } from './scene-renderer.js';

/**
 * One download per model version, shared by every card and view and NOT tied to one viewer's life: leaving the viewport,
 * losing the 3D slot or stopping a preview used to abort a large GLB mid-body (the service logged "Premature close"),
 * and the next activation started over. A consumer that stops waiting only stops waiting; the bytes keep coming and
 * the next activation reuses them. Finished downloads are kept up to a byte budget, oldest first out.
 */
const downloads = new Map<string, { promise: Promise<ArrayBuffer>; bytes: number }>();
export const MODEL_DOWNLOAD_CACHE_BYTES = 160 * 1024 * 1024;
export function sharedModelDownload(key: string, fetchBytes: () => Promise<ArrayBuffer>, budget = MODEL_DOWNLOAD_CACHE_BYTES): Promise<ArrayBuffer> {
  const found = downloads.get(key);
  if (found) { downloads.delete(key); downloads.set(key, found); return found.promise; }
  const entry = { promise: fetchBytes(), bytes: 0 };
  downloads.set(key, entry);
  entry.promise.then(buffer => {
    entry.bytes = buffer.byteLength;
    let total = [...downloads.values()].reduce((sum, value) => sum + value.bytes, 0);
    for (const [other, value] of downloads) { if (total <= budget || other === key) continue; downloads.delete(other); total -= value.bytes; }
  }, () => { if (downloads.get(key) === entry) downloads.delete(key); });
  return entry.promise;
}
/** Waits for a shared promise until the caller's signal aborts; the shared work itself continues. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

/** Reads a model artifact version through a short-lived preview ticket (shared download, see above). */
export function modelSceneResource(controller: DesignCanvasController, artifact: Pick<Artifact, 'artifactId' | 'version'>): SceneResource {
  return {
    id: artifact.artifactId, version: artifact.version,
    read: async signal => {
      const bytes = await untilAborted(sharedModelDownload(`${artifact.artifactId}@${artifact.version}`, async () => {
        const ticket = await controller.api.request<{ downloadUrl: string }>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'preview' } });
        const response = await fetch(safeTicketUrl(ticket.downloadUrl), { credentials: 'same-origin' });
        if (!response.ok) throw new Error(cardModelPreviewText.downloadFailed);
        return response.arrayBuffer();
      }), signal);
      // Each viewer gets its own copy: a parser may transfer or detach the buffer it is given.
      return bytes.slice(0);
    },
  };
}
const formatSize = (bytes: number): string => bytes < 1048576 ? cardModelPreviewText.kilobytes(Math.max(1, Math.round(bytes / 1024))) : cardModelPreviewText.megabytes((bytes / 1048576).toFixed(1));
/** Above this a preview says how large it is before loading. */
const LARGE_MODEL_BYTES = 8 * 1024 * 1024;

const releasedNote = (state: SceneState): string => state.phase === 'released' && state.reason === 'evicted' ? cardModelPreviewText.released : '';

/**
 * Orbiting starts only after activation, so dragging an inactive card still pans the canvas.
 * The live context comes from the shared scene budget; leaving the viewport releases it and
 * coming back resumes it, while eviction or stop leaves the last frame as a still image.
 */
/** `resource` replaces the preview-ticket download, e.g. a local draft's bytes read from this browser (local-visual-preview). */
export function CardModelPreview({ controller, artifact, resource, regionSelection, suggested }: { controller: DesignCanvasController; artifact: Pick<Artifact, 'artifactId' | 'version' | 'name' | 'size'>; resource?: SceneResource; suggested?: ProjectionView; regionSelection?: { transform: RegionCoordinateTransform; camera?: ModelCameraState; onSelect(region: WorldRegion): void } }) {
  const [live, setLive] = useState(!!regionSelection), [scene, setScene] = useState<SceneState>({ phase: 'idle' });
  const initialCamera = useSuggestedCamera(controller, artifact, suggested);
  const access = useRef<ModelViewAccess | undefined>(undefined), start = useRef<{ x: number; y: number } | undefined>(undefined);
  const [selecting, setSelecting] = useState(false), [rectangle, setRectangle] = useState<ScreenRegion>(), [selectionNote, setSelectionNote] = useState('');
  const [selectionBox, setSelectionBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const cancelSelection = () => { start.current = undefined; setRectangle(undefined); setSelecting(false); };
  useEffect(() => {
    if (!selecting) return;
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelSelection(); } };
    document.addEventListener('keydown', cancel, true);
    const canvas = container.current?.querySelector('canvas');
    const measure = () => {
      const parent = frame.current?.getBoundingClientRect(), box = canvas?.getBoundingClientRect();
      if (parent && box) setSelectionBox({ left: box.left - parent.left, top: box.top - parent.top, width: box.width, height: box.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (canvas) observer.observe(canvas);
    return () => { document.removeEventListener('keydown', cancel, true); observer.disconnect(); };
  }, [selecting]);
  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) };
  };
  const region = (last: { x: number; y: number }): ScreenRegion | undefined => {
    const first = start.current;
    return first && { x: Math.min(first.x, last.x), y: Math.min(first.y, last.y), width: Math.abs(first.x - last.x), height: Math.abs(first.y - last.y) };
  };
  const frame = useRef<HTMLDivElement>(null), container = useRef<HTMLDivElement>(null), resume = useRef(false);
  const session = useMemo(() => new SceneSession<ModelViewAccess, ThreeSceneOptions>({ kind: 'three-3d', onState: next => {
    setScene(next);
    if (next.phase === 'released' || next.phase === 'failed' || next.phase === 'unavailable') { access.current = undefined; setLive(false); cancelSelection(); }
  }, onReady: value => { access.current = value; } }), []);
  useEffect(() => () => session.dispose(), [session]);
  useEffect(() => {
    const host = container.current;
    if (!live || !host) return;
    resume.current = false;
    session.activate(host, { resource: resource ?? modelSceneResource(controller, artifact), ...sceneHostMetrics(host), options: { initialCamera: regionSelection?.camera ?? initialCamera, coordinateTransform: regionSelection?.transform } });
    return () => { access.current = undefined; session.release('stopped'); };
  }, [live, artifact.artifactId, artifact.version]);
  useEffect(() => frame.current ? observeSceneViewport(frame.current, visible => {
    if (!visible && session.active) { resume.current = true; session.release('viewport'); }
    else if (visible && resume.current) { resume.current = false; setLive(true); }
  }) : undefined, [session]);
  const snapshot = scene.phase === 'released' || scene.phase === 'failed' ? scene.snapshot : undefined;
  const failure = scene.phase === 'failed' || scene.phase === 'unavailable' ? scene.message : '';
  if (!live) return h('div', { ref: frame, className: 'card-model-preview is-idle' },
    snapshot && h('img', { className: 'card-model-snapshot', src: snapshot, alt: cardModelPreviewText.lastFrame(artifact.name) }),
    h(Button, { className: 'nodrag', 'aria-label': cardModelPreviewText.orbitNamed(artifact.name, failure ? cardModelPreviewText.retryOrbit : cardModelPreviewText.orbit), onClick: () => setLive(true) }, failure ? cardModelPreviewText.retryOrbit : cardModelPreviewText.orbit),
    failure ? h('small', { role: 'alert' }, failure) : releasedNote(scene) && h('small', { className: 'card-model-note' }, releasedNote(scene)),
    artifact.size > LARGE_MODEL_BYTES && h('small', { className: 'card-model-size' }, cardModelPreviewText.largeModel(formatSize(artifact.size))));
  // Right-drag pans and double-click resets the model, so neither may reach the card behind it.
  const own = (event: React.MouseEvent) => { event.stopPropagation(); event.preventDefault(); };
  return h('div', { ref: frame, className: `card-model-preview nodrag nopan nowheel${regionSelection ? ' has-region-selection' : ''}`, onContextMenu: own, onDoubleClick: own },
    h('div', { ref: container, className: 'card-model-surface' }),
    regionSelection && h(Button, { className: 'card-region-select nodrag nopan', disabled: scene.phase !== 'ready', onClick: () => { setSelectionNote(''); setRectangle(undefined); start.current = undefined; setSelecting(!selecting); } }, selecting ? cardModelPreviewText.cancelRegion : cardModelPreviewText.selectRegion),
    regionSelection && h('small', { className: 'card-region-status', role: 'status' }, selecting ? cardModelPreviewText.selecting : selectionNote),
    selecting && h('div', { className: 'nodrag nopan nowheel', 'aria-label': cardModelPreviewText.selectSurface,
      style: { position: 'absolute', zIndex: 2, ...selectionBox, cursor: 'crosshair', touchAction: 'none' },
      onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => { event.stopPropagation(); event.preventDefault(); if (event.button !== 0 || start.current) return; event.currentTarget.setPointerCapture(event.pointerId); start.current = point(event); setRectangle(undefined); },
      onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => { event.stopPropagation(); if (event.currentTarget.hasPointerCapture(event.pointerId)) setRectangle(region(point(event))); },
      onPointerCancel: cancelSelection, onLostPointerCapture: () => { start.current = undefined; setRectangle(undefined); },
      onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
        event.stopPropagation(); event.preventDefault();
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const selected = region(point(event)); start.current = undefined; setRectangle(undefined);
        event.currentTarget.releasePointerCapture(event.pointerId);
        if (!selected || selected.width * selectionBox.width < 4 || selected.height * selectionBox.height < 4) return;
        const world = access.current?.regionBounds?.(selected);
        if (!world) { setSelectionNote(cardModelPreviewText.emptyRegion); setSelecting(false); return; }
        setSelecting(false); regionSelection?.onSelect(world);
      } }, rectangle && h('div', { style: { position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box', border: '2px solid var(--md-sys-color-primary)', background: 'color-mix(in srgb, var(--md-sys-color-primary) 12%, transparent)', left: `${rectangle.x * 100}%`, top: `${rectangle.y * 100}%`, width: `${rectangle.width * 100}%`, height: `${rectangle.height * 100}%` } })),
    h(Button, { className: 'card-model-close', 'aria-label': cardModelPreviewText.stopNamed(artifact.name), onClick: () => setLive(false) }, cardModelPreviewText.stop));
}

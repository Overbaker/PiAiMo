// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { modelViewText } from './model-view.text.js';
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import type { Artifact, CanvasPlacement } from '@aimo/contracts/web';
import { ANNOTATION_COLOR } from '../annotation-color.js';
import type { ModelViewAccess } from '../glb-viewer.js';
import type { ModelCameraState } from '../model-camera.js';
import type { DesignCanvasController } from './controller.js';
import { modelSceneResource } from './card-model-preview.js';
import { ModelRepresentations, useSuggestedCamera } from './model-representations.js';
import type { ProjectionView } from './task-outputs.js';
import { sceneHostMetrics, SceneSession, type ThreeSceneOptions } from './scene-renderer.js';

export function CanvasModelView({ controller, artifact, placement, areaId, suggested }: { controller: DesignCanvasController; artifact: Artifact; placement: CanvasPlacement; areaId: string; /** The gate's suggestion; root passes none once a model view was saved. */ suggested?: ProjectionView }) {
  const suggestedView = useSuggestedCamera(controller, artifact, placement.modelView ? undefined : suggested);
  const [open, setOpen] = useState(false), [ready, setReady] = useState(false), [note, setNote] = useState(placement.modelView?.note ?? ''), [status, setStatus] = useState('');
  const container = useRef<HTMLDivElement>(null), access = useRef<ModelViewAccess | undefined>(undefined);
  const [marking, setMarking] = useState(false);
  const [showRegion, setShowRegion] = useState(false);
  const [markBounds, setMarkBounds] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [marked, setMarked] = useState<{ camera: ModelCameraState; region: { x: number; y: number; width: number; height: number } } | undefined>(() => placement.modelView?.region ? { camera: placement.modelView.camera as ModelCameraState, region: placement.modelView.region } : undefined);
  const start = useRef<{ x: number; y: number } | undefined>(undefined);
  const measure = () => {
    const canvas = container.current?.querySelector('canvas'), parent = container.current?.getBoundingClientRect();
    if (!canvas || !parent) return;
    const box = canvas.getBoundingClientRect(); setMarkBounds({ left: box.left - parent.left, top: box.top - parent.top, width: box.width, height: box.height });
  };
  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) };
  };
  // The inspector view shares the card budget but is pinned: cards are evicted before it is. It
  // stays live while the panel scrolls, because releasing it would drop the unsaved camera.
  const session = useMemo(() => new SceneSession<ModelViewAccess, ThreeSceneOptions>({
    kind: 'three-3d', pinned: true,
    onState: next => {
      if (next.phase === 'loading' || next.phase === 'ready') return;
      access.current = undefined; setReady(false);
      if (next.phase === 'failed' || next.phase === 'unavailable') { setStatus(next.message); setOpen(false); }
      else if (next.phase === 'released' && next.reason === 'evicted') { setStatus(modelViewText.released); setOpen(false); }
    },
    onReady: value => { access.current = value; setReady(true); },
    onChange: () => setShowRegion(false),
  }), []);
  useEffect(() => () => session.dispose(), [session]);
  useEffect(() => {
    const host = container.current;
    if (!open || !host) return;
    setReady(false);
    session.activate(host, { resource: modelSceneResource(controller, artifact), ...sceneHostMetrics(host), options: { initialCamera: (placement.modelView?.camera as ModelCameraState | undefined) ?? suggestedView } });
    return () => { access.current = undefined; session.release('stopped'); };
  }, [open, artifact.artifactId, artifact.version, areaId, placement.placementId]);
  const save = async () => {
    if (!access.current) return;
    const modelView = { artifactRef: { artifactId: artifact.artifactId, version: artifact.version }, camera: marked?.camera ?? access.current.capture(), ...(marked ? { region: marked.region } : {}), meaning: 'visual_reference' as const, note };
    try {
      await controller.edit(areaId, area => ({ ...area, placements: area.placements.map(value => value.placementId === placement.placementId ? { ...value, modelView } : value) }));
      setStatus(modelViewText.saved);
    } catch (error) { setStatus(error instanceof Error ? error.message : modelViewText.saveFailed); }
  };
  const referenceView = async () => {
    if (!access.current) return;
    const captured = { artifactRef: { artifactId: artifact.artifactId, version: artifact.version }, camera: marked?.camera ?? access.current.capture(), ...(marked ? { region: marked.region } : {}), meaning: 'visual_reference' as const, note };
    try {
      await controller.reference(placement.placementId, areaId);
      await controller.edit(areaId, area => ({ ...area, draft: { ...area.draft, modelViews: [...(area.draft.modelViews ?? []).filter(view => view.artifactRef.artifactId !== artifact.artifactId || view.artifactRef.version !== artifact.version), captured] } }));
      setStatus(modelViewText.referenced);
    } catch (error) { setStatus(error instanceof Error ? error.message : modelViewText.referenceFailed); }
  };
  return h('section', { className: 'design-model-view', 'aria-label': modelViewText.modelView },
    h('button', { onClick: () => setOpen(!open) }, open ? modelViewText.collapse : modelViewText.expand),
    open && h('div', { style: { position: 'relative' } },
      h('div', { ref: container, style: { minHeight: 300, width: '100%' } }),
      showRegion && marked && h('div', { 'aria-label': modelViewText.regionReplay, style: { position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box', border: `2px solid ${ANNOTATION_COLOR}`, background: `color-mix(in srgb, ${ANNOTATION_COLOR} 12%, transparent)`, left: markBounds.left + marked.region.x * markBounds.width, top: markBounds.top + marked.region.y * markBounds.height, width: marked.region.width * markBounds.width, height: marked.region.height * markBounds.height } }),
      marking && h('div', { 'aria-label': modelViewText.regionMark, style: { position: 'absolute', ...markBounds, cursor: 'crosshair', background: 'color-mix(in srgb, var(--md-sys-color-surface-container-lowest) 10%, transparent)', touchAction: 'none' }, onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => { event.currentTarget.setPointerCapture(event.pointerId); start.current = point(event); }, onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
        const first = start.current, last = point(event); start.current = undefined;
        if (!first || !access.current) return;
        const region = { x: Math.min(first.x, last.x), y: Math.min(first.y, last.y), width: Math.abs(first.x - last.x), height: Math.abs(first.y - last.y) };
        if (region.width < .005 || region.height < .005) return;
        setMarked({ camera: access.current.capture(), region }); setMarking(false); setStatus(modelViewText.marked);
      } })),
    open && h('button', { disabled: !ready, onClick: () => {
      const canvas = container.current?.querySelector('canvas'), parent = container.current?.getBoundingClientRect();
      if (!canvas || !parent) return;
      const box = canvas.getBoundingClientRect(); setMarkBounds({ left: box.left - parent.left, top: box.top - parent.top, width: box.width, height: box.height }); setMarking(!marking);
    } }, marking ? modelViewText.cancelMark : modelViewText.mark),
    marked && h('button', { onClick: () => setMarked(undefined) }, modelViewText.clearMark),
    marked && open && h('button', { disabled: !ready, onClick: () => { access.current?.restore(marked.camera); measure(); setShowRegion(true); } }, modelViewText.replay),
    marked && h('p', { 'aria-label': modelViewText.savedRegion }, modelViewText.region(Math.round(marked.region.x * 100), Math.round(marked.region.y * 100), Math.round(marked.region.width * 100), Math.round(marked.region.height * 100))),
    open && h('p', {}, modelViewText.referenceNote),
    open && h('textarea', { 'aria-label': modelViewText.note, maxLength: 2000, value: note, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setNote(event.target.value) }),
    open && h('button', { disabled: !ready, onClick: () => void save() }, modelViewText.save),
    open && h('button', { disabled: !ready, onClick: () => void referenceView() }, modelViewText.reference),
    open && h('button', { disabled: !ready || !placement.modelView, onClick: () => { if (placement.modelView) access.current?.restore(placement.modelView.camera as ModelCameraState); } }, modelViewText.restore),
    status && h('p', { role: 'status' }, status),
    // Saved plan/section/model-view representations of this exact model version; their views restore into this viewer.
    h(ModelRepresentations, { controller, artifact, constraintPlacement: { areaId, placement }, ...(suggested && !placement.modelView ? { suggested } : {}), ...(open && ready ? { restore: (camera: ModelCameraState) => { access.current?.restore(camera); setShowRegion(false); } } : {}) }));
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { compareResultsText } from './compare-results.text.js';
import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Artifact } from '@aimo/contracts/web';
import { safeTicketUrl } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import { CAMERA_PRESETS, cameraPreset, type CameraPreset } from '../model-camera.js';
import { CompareCameraSession, type CompareSide } from './compare-camera.js';

type ImageView = { scale: number; x: number; y: number };
const defaultImageView = (): ImageView => ({ scale: 1, x: 0, y: 0 });
const isModel = (artifact?: Artifact): boolean => !!artifact && (artifact.mediaType === 'model/gltf-binary' || /\.glb$/i.test(artifact.name));

export function ResultPreview({ controller, artifact, side, cameras, imageView, changeImageView }: {
  controller: DesignCanvasController; artifact: Artifact; side: CompareSide; cameras: CompareCameraSession;
  imageView?: ImageView; changeImageView: React.Dispatch<React.SetStateAction<ImageView>>;
}) {
  const [url, setUrl] = useState<string>();
  const [page, setPage] = useState(1), [pageCount, setPageCount] = useState(1), [error, setError] = useState('');
  const modelHost = useRef<HTMLDivElement>(null);
  const model = isModel(artifact);
  const imageHost = useRef<HTMLDivElement>(null);
  const pan = useRef<{ x: number; y: number; pointer: number } | undefined>(undefined);

  useEffect(() => {
    const host = imageHost.current;
    if (!host || !imageView) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault(); event.stopPropagation();
      changeImageView(view => ({ ...view, scale: Math.max(.25, Math.min(8, view.scale * Math.exp(-event.deltaY * .002))) }));
    };
    host.addEventListener('wheel', wheel, { passive: false });
    return () => host.removeEventListener('wheel', wheel);
  }, [!!imageView, url, changeImageView]);

  useEffect(() => {
    let active = true, cleanup: (() => void) | undefined; setUrl(undefined); setError('');
    if (artifact.availability === 'available') void (async () => {
      const ticket = await controller.api.request<{ downloadUrl: string }>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'preview' } });
      const source = safeTicketUrl(ticket.downloadUrl);
      if (model) {
        const { mountGlbViewer } = await import('../glb-viewer.js');
        if (!active || !modelHost.current) return;
        cleanup = mountGlbViewer(modelHost.current, async signal => { const response = await fetch(source, { signal, credentials: 'same-origin' }); if (!response.ok) throw new Error(compareResultsText.readFailed); return response.arrayBuffer(); }, undefined, undefined, {
          ready: access => { if (active) cameras.connect(side, access); },
          changed: () => { if (active) cameras.changed(side); },
        });
      } else if (artifact.kind === 'pdf') {
        const { renderPdfPage } = await import('../pdf-preview.js');
        const rendered = await renderPdfPage(`${artifact.artifactId}@${artifact.version}`, source, page);
        if (active) { setUrl(rendered.url); setPageCount(rendered.pageCount); }
      } else if (active && artifact.mediaType.startsWith('image/')) setUrl(source);
    })().catch(failure => { if (active) setError(failure instanceof Error ? failure.message : compareResultsText.previewUnavailable); });
    return () => { active = false; cameras.disconnect(side); cleanup?.(); };
  }, [controller, artifact.artifactId, artifact.version, artifact.availability, model, page, side, cameras]);

  return h('div', { className: 'stitch-result-preview' },
    model
      ? h('div', { ref: modelHost, className: 'stitch-compare-3d-host' })
      : url
        ? h('div', {
          ref: imageHost, className: `stitch-compare-image-viewport${imageView ? ' is-shared' : ''}`,
          onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
            if (!imageView || event.button !== 0) return;
            event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
            pan.current = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
          },
          onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
            const previous = pan.current;
            if (!imageView || !previous || previous.pointer !== event.pointerId) return;
            const x = (event.clientX - previous.x) / Math.max(1, event.currentTarget.clientWidth);
            const y = (event.clientY - previous.y) / Math.max(1, event.currentTarget.clientHeight);
            pan.current = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
            changeImageView(view => ({ ...view, x: view.x + x, y: view.y + y }));
          },
          onPointerUp: () => { pan.current = undefined; },
          onPointerCancel: () => { pan.current = undefined; },
          onLostPointerCapture: () => { pan.current = undefined; },
        }, h('img', { src: url, alt: artifact.name, className: 'stitch-compare-img', draggable: false,
          style: imageView ? { transform: `translate(${imageView.x * 100}%, ${imageView.y * 100}%) scale(${imageView.scale})` } : undefined }))
        : h('div', { className: 'stitch-compare-empty' }, artifact.availability === 'available' ? compareResultsText.loading : compareResultsText.versionUnavailable),
    error && h('p', { className: 'stitch-compare-error', role: 'alert' }, error),
    artifact.kind === 'pdf' && h('nav', { className: 'stitch-compare-pdf-nav' },
      h('button', { disabled: page <= 1, onClick: () => setPage(page - 1) }, compareResultsText.previousPage),
      h('span', {}, compareResultsText.page(page, pageCount)),
      h('button', { disabled: page >= pageCount, onClick: () => setPage(page + 1) }, compareResultsText.nextPage)
    ),
    h('div', { className: 'stitch-compare-meta' },
      h('span', { className: 'stitch-compare-meta-pill' }, compareResultsText.immutableVersion(artifact.version)),
      h('span', { className: 'stitch-compare-meta-type' }, artifact.mediaType),
    ),
    artifact.sourceRunId && h('p', { className: 'stitch-compare-source' }, compareResultsText.sourceTask(artifact.sourceRunId.slice(0, 10))),
    h('button', {
      className: 'stitch-compare-inspect-btn',
      disabled: artifact.availability !== 'available',
      onClick: () => controller.integration.inspectArtifact?.(artifact)
    }, compareResultsText.inspect)
  );
}

export function CompareDrawer({
  controller,
  areaId,
  isOpen,
  onClose,
  initialLeft,
  initialRight,
  initialView,
  openRequest,
}: {
  controller: DesignCanvasController;
  areaId: string;
  isOpen: boolean;
  onClose: () => void;
  initialLeft?: string;
  initialRight?: string;
  initialView?: string;
  openRequest?: number;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const adopted = state.areas.find(area => area.areaId === areaId)?.adoptedRefs ?? [];
  const [left, setLeft] = useState(initialLeft ?? '');
  const [right, setRight] = useState(initialRight ?? '');
  const [message, setMessage] = useState('');
  const [preset, setPreset] = useState<CameraPreset>(() => cameraPreset(initialView));
  const [imageView, setImageView] = useState<ImageView>(defaultImageView);
  const session = useRef<CompareCameraSession | undefined>(undefined);
  const cameras = session.current ??= new CompareCameraSession();
  const key = (value: Artifact) => `${value.artifactId}@${value.version}`;

  useEffect(() => {
    if (!isOpen) return;
    setLeft(initialLeft ?? (state.artifacts[0] ? key(state.artifacts[0]) : ''));
    if (initialRight !== undefined) setRight(initialRight);
    setPreset(cameraPreset(initialView));
    setImageView(defaultImageView()); setMessage('');
  }, [isOpen, initialLeft, initialRight, initialView, openRequest]);
  useEffect(() => { cameras.selectPreset(preset); }, [cameras, preset]);
  useEffect(() => () => cameras.dispose(), [cameras]);

  const selectedLeft = state.artifacts.find(item => key(item) === left), selectedRight = state.artifacts.find(item => key(item) === right);
  const imagePair = !!selectedLeft?.mediaType.startsWith('image/') && !!selectedRight?.mediaType.startsWith('image/') && !isModel(selectedLeft) && !isModel(selectedRight);

  useEffect(() => {
    if (!left && state.artifacts.length > 0) {
      setLeft(key(state.artifacts[0]!));
    }
    if (!right && state.artifacts.length > 1) {
      setRight(key(state.artifacts[1]!));
    }
  }, [state.artifacts, left, right]);

  const adopt = async (artifact: Artifact) => {
    try {
      await controller.edit(areaId, area => ({ ...area, adoptedRefs: [{ artifactId: artifact.artifactId, version: artifact.version }] }));
      setMessage(compareResultsText.adopted(artifact.name, artifact.version));
    } catch (error) { setMessage(error instanceof Error ? error.message : compareResultsText.adoptFailed); }
  };

  const renderColumn = (value: string, change: (next: string) => void, label: string, side: CompareSide) => {
    const artifact = state.artifacts.find(item => key(item) === value);
    const isCurrentAdopted = artifact && adopted.some(a => a.artifactId === artifact.artifactId && a.version === artifact.version);

    return h('article', { className: 'stitch-compare-card' },
      h('div', { className: 'stitch-compare-card-top' },
        h('span', { className: 'stitch-compare-variant-tag' }, label),
        isCurrentAdopted && h('span', { className: 'stitch-compare-current-badge' }, compareResultsText.baseline),
      ),
      h('select', {
        className: 'stitch-compare-select',
        'aria-label': label,
        value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) => change(event.target.value)
      },
        h('option', { value: '' }, compareResultsText.chooseVersion),
        ...state.artifacts.map(item => h('option', { key: key(item), value: key(item) }, compareResultsText.versionName(item.name, item.version)))
      ),
      artifact ? isOpen && h(ResultPreview, { key: key(artifact), controller, artifact, side, cameras, imageView: imagePair ? imageView : undefined, changeImageView: setImageView }) : h('div', { className: 'stitch-compare-placeholder' }, compareResultsText.chooseComparison),
      artifact && h('button', {
        className: `stitch-compare-adopt-btn ${isCurrentAdopted ? 'is-adopted' : ''}`,
        disabled: artifact.availability !== 'available' || isCurrentAdopted,
        // Adopting replaces every earlier baseline of the area, so the label says it is the only one.
        ...(isCurrentAdopted ? {} : { 'aria-label': compareResultsText.setNamedBaseline(label) }),
        onClick: () => void adopt(artifact)
      }, isCurrentAdopted ? compareResultsText.currentBaseline : compareResultsText.setBaseline)
    );
  };

  return h('aside', {
    className: `design-task-drawer stitch-compare-drawer ${isOpen ? 'is-open' : 'is-closed'}`,
    'aria-hidden': !isOpen,
    inert: !isOpen,
    'aria-label': compareResultsText.comparison
  },
    h('div', { className: 'design-task-drawer-header' },
      h('span', { className: 'drawer-title' }, compareResultsText.title),
      h('button', { type: 'button', className: 'drawer-close-btn', onClick: onClose, 'aria-label': compareResultsText.close }, compareResultsText.closeIcon)
    ),
    h('div', { className: 'stitch-compare-body' },
      h('p', { className: 'stitch-compare-desc' }, compareResultsText.description),
      h('nav', { className: 'stitch-compare-presets', 'aria-label': compareResultsText.presets },
        ...CAMERA_PRESETS.map(view => h('button', { key: view, type: 'button', 'data-preset': view, 'aria-pressed': preset === view,
          onClick: () => { setPreset(view); cameras.selectPreset(view); } }, compareResultsText[view]))),
      imagePair && h('nav', { className: 'stitch-compare-image-controls', 'aria-label': compareResultsText.imageView },
        h('button', { type: 'button', onClick: () => setImageView(view => ({ ...view, scale: Math.min(8, view.scale * 1.25) })) }, compareResultsText.zoomIn),
        h('button', { type: 'button', onClick: () => setImageView(view => ({ ...view, scale: Math.max(.25, view.scale / 1.25) })) }, compareResultsText.zoomOut),
        h('button', { type: 'button', onClick: () => setImageView(defaultImageView()) }, compareResultsText.resetImage)),
      message && h('div', { className: 'stitch-compare-toast' }, message),
      h('div', { className: 'stitch-compare-columns' },
        renderColumn(left, setLeft, compareResultsText.optionA, 'left'),
        renderColumn(right, setRight, compareResultsText.optionB, 'right')
      )
    )
  );
}

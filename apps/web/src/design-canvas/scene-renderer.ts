// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { RegionCoordinateTransform } from '../model-region.js';
import { sceneRendererText } from './scene-renderer.text.js';
import type { ModelViewAccess } from '../glb-viewer.js';
import type { ModelCameraState } from '../model-camera.js';
import type { ZoomLevel } from './run-status.js';

/**
 * Large-scene card renderers (UI10, UI14).
 *
 * A card hosts a large scene through a `SceneSession`: activate → load (AbortSignal + request
 * token) → ready → release. Every session draws its GPU context from one shared
 * `SceneContextBudget`, so at most four contexts are live across all card and panel viewers;
 * claiming a fifth releases the oldest unpinned one first. Results reported under a superseded
 * token (released, evicted, re-activated or rebound to another resource version) are dropped.
 *
 * `three-3d` is the existing three.js GLB viewer. `pixi-2d` is reserved for massive 2D scenes:
 * no PixiJS renderer ships in this change, so resolving it reports that it is unavailable.
 */
export const MAX_ACTIVE_SCENES = 4;

export type SceneRendererKind = 'three-3d' | 'pixi-2d';
export type SceneDetailLevel = ZoomLevel;
export type SceneReleaseReason = 'stopped' | 'viewport' | 'evicted' | 'superseded' | 'failed';

export interface SceneResource {
  /** Stable resource identity; a different version is a different load. */
  readonly id: string;
  readonly version: number;
  read(signal: AbortSignal): Promise<ArrayBuffer>;
}
export interface SceneSize { readonly width: number; readonly height: number }
export interface SceneRequest<O = unknown> {
  readonly resource: SceneResource;
  readonly size: SceneSize;
  readonly detailLevel: SceneDetailLevel;
  /** Aborted as soon as this request is superseded; renderers must stop loading and not mount. */
  readonly signal: AbortSignal;
  readonly token: number;
  readonly options?: O;
}
/** How a renderer reports back to its card. Calls under a stale token are ignored by the session. */
export interface SceneSink<A> {
  ready(access: A): void;
  failed(message: string): void;
  changed(): void;
}
export interface SceneMount {
  /** Last rendered frame as an image URL, shown by the card once the context is released. */
  snapshot(): string | undefined;
  /** Frees every GPU resource and the context itself; must be idempotent. */
  unmount(): void;
}
export interface SceneRenderer<A = unknown, O = unknown> {
  readonly kind: SceneRendererKind;
  mount(host: HTMLElement, request: SceneRequest<O>, sink: SceneSink<A>): SceneMount;
}

export type SceneState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading'; readonly token: number; readonly version: number }
  | { readonly phase: 'ready'; readonly token: number; readonly version: number }
  | { readonly phase: 'failed'; readonly message: string; readonly snapshot?: string }
  | { readonly phase: 'released'; readonly reason: SceneReleaseReason; readonly snapshot?: string }
  | { readonly phase: 'unavailable'; readonly message: string };

// ---------------------------------------------------------------------------------------------
// Renderer registry

const PIXI_UNAVAILABLE = sceneRendererText.pixiUnavailable;
const renderers = new Map<SceneRendererKind, SceneRenderer<any, any>>();

export type SceneRendererLookup<A, O> = { available: true; renderer: SceneRenderer<A, O> } | { available: false; message: string };

export function sceneRenderer<A = unknown, O = unknown>(kind: SceneRendererKind): SceneRendererLookup<A, O> {
  const renderer = renderers.get(kind);
  if (renderer) return { available: true, renderer };
  return { available: false, message: kind === 'pixi-2d' ? PIXI_UNAVAILABLE : sceneRendererText.noRenderer };
}

/** Installs a renderer for a kind; returns a function that restores the previous one. */
export function registerSceneRenderer(renderer: SceneRenderer<any, any>): () => void {
  const previous = renderers.get(renderer.kind);
  renderers.set(renderer.kind, renderer);
  return () => { if (renderers.get(renderer.kind) !== renderer) return; if (previous) renderers.set(renderer.kind, previous); else renderers.delete(renderer.kind); };
}

export interface ThreeSceneOptions { readonly initialCamera?: ModelCameraState; readonly coordinateTransform?: RegionCoordinateTransform }

/**
 * three.js GLB scenes through the existing viewer. Its cleanup disposes geometry, materials,
 * textures and decoders, then `renderer.dispose()` + `forceContextLoss()` return the context.
 */
export const threeSceneRenderer: SceneRenderer<ModelViewAccess, ThreeSceneOptions> = {
  kind: 'three-3d',
  mount(host, request, sink) {
    let cleanup: (() => void) | undefined, released = false;
    void import('../glb-viewer.js').then(({ mountGlbViewer }) => {
      if (released || request.signal.aborted) return;
      cleanup = mountGlbViewer(host, request.resource.read, undefined, undefined, { initialCamera: request.options?.initialCamera, coordinateTransform: request.options?.coordinateTransform, ready: sink.ready, changed: sink.changed, failed: sink.failed });
    }, () => { if (!released) sink.failed(sceneRendererText.previewFailed); });
    return {
      snapshot: () => {
        const canvas = host.querySelector('canvas');
        if (!canvas || !canvas.width || !canvas.height) return undefined;
        try { return canvas.toDataURL('image/webp', .85); } catch { return undefined; }
      },
      unmount: () => { released = true; cleanup?.(); cleanup = undefined; },
    };
  },
};
registerSceneRenderer(threeSceneRenderer);

// ---------------------------------------------------------------------------------------------
// Shared WebGL context budget

interface Lease { readonly evict: () => void; readonly pinned: boolean }

export class SceneContextBudget {
  private readonly leases: Lease[] = [];
  constructor(readonly limit = MAX_ACTIVE_SCENES) {}
  get active(): number { return this.leases.length; }

  /**
   * Reserves one context. Over the limit, the oldest unpinned lease (else the oldest) is removed
   * and its `evict` runs before this returns, so the caller mounts only after the slot is free.
   */
  claim(evict: () => void, options: { pinned?: boolean } = {}): () => void {
    const lease: Lease = { evict, pinned: options.pinned === true };
    this.leases.push(lease);
    while (this.leases.length > this.limit) {
      const index = Math.max(0, this.leases.findIndex(value => !value.pinned && value !== lease));
      const [victim] = this.leases.splice(index, 1);
      victim!.evict();
    }
    return () => { const index = this.leases.indexOf(lease); if (index >= 0) this.leases.splice(index, 1); };
  }
}

/** The one budget every card and panel viewer shares. */
export const sceneContexts = new SceneContextBudget();

// ---------------------------------------------------------------------------------------------
// Per-card session

export interface SceneSessionOptions<A> {
  readonly kind: SceneRendererKind;
  readonly budget?: SceneContextBudget;
  /** Pinned sessions (an explicitly opened inspector view) are evicted only after every card. */
  readonly pinned?: boolean;
  onState(state: SceneState): void;
  onReady?(access: A): void;
  onChange?(): void;
}
export interface SceneActivation<O> {
  readonly resource: SceneResource;
  readonly size: SceneSize;
  readonly detailLevel: SceneDetailLevel;
  readonly options?: O;
}

interface Live { readonly token: number; readonly version: number; readonly abort: AbortController; readonly lease: () => void; mount?: SceneMount }

let nextToken = 0;

export class SceneSession<A = unknown, O = unknown> {
  private live: Live | undefined;
  private disposed = false;
  private current: SceneState = { phase: 'idle' };
  constructor(private readonly options: SceneSessionOptions<A>) {}

  get state(): SceneState { return this.current; }
  get active(): boolean { return this.live !== undefined; }
  get token(): number | undefined { return this.live?.token; }

  /** Starts a load; any earlier activation is superseded first. Returns the request token, or 0. */
  activate(host: HTMLElement, activation: SceneActivation<O>): number {
    if (this.disposed) return 0;
    this.drop(this.live);
    const lookup = sceneRenderer<A, O>(this.options.kind);
    if (!lookup.available) { this.emit({ phase: 'unavailable', message: lookup.message }); return 0; }
    const token = ++nextToken, version = activation.resource.version;
    const lease = (this.options.budget ?? sceneContexts).claim(() => this.end(token, 'evicted'), { pinned: this.options.pinned });
    const live: Live = { token, version, abort: new AbortController(), lease };
    this.live = live;
    this.emit({ phase: 'loading', token, version });
    const current = () => !this.disposed && this.live === live;
    const sink: SceneSink<A> = {
      ready: access => { if (!current()) return; this.emit({ phase: 'ready', token, version }); this.options.onReady?.(access); },
      failed: message => { if (!current()) return; this.end(token, 'failed', message); },
      changed: () => { if (current()) this.options.onChange?.(); },
    };
    try {
      const mount = lookup.renderer.mount(host, { resource: activation.resource, size: activation.size, detailLevel: activation.detailLevel, signal: live.abort.signal, token, options: activation.options }, sink);
      if (current()) live.mount = mount; else mount.unmount();
    } catch (error) {
      if (current()) this.end(token, 'failed', error instanceof Error ? error.message : sceneRendererText.startFailed);
    }
    return this.live === live ? token : 0;
  }

  /** Releases the live context (if any) and keeps its last frame as the card's preview image. */
  release(reason: Exclude<SceneReleaseReason, 'failed' | 'evicted'> = 'stopped'): void {
    if (this.live) this.end(this.live.token, reason);
  }

  /** Card unmounted: free everything and never report again. */
  dispose(): void {
    this.disposed = true;
    this.drop(this.live);
  }

  private end(token: number, reason: SceneReleaseReason, message?: string): void {
    const live = this.live;
    if (!live || live.token !== token) return;
    const snapshot = this.drop(live, reason !== 'superseded') ?? this.lastSnapshot();
    if (this.disposed) return;
    if (reason === 'failed') this.emit({ phase: 'failed', message: message ?? sceneRendererText.displayFailed, ...(snapshot ? { snapshot } : {}) });
    else this.emit({ phase: 'released', reason, ...(snapshot ? { snapshot } : {}) });
  }

  private drop(live: Live | undefined, capture = false): string | undefined {
    if (!live) return undefined;
    if (this.live === live) this.live = undefined;
    let snapshot: string | undefined;
    if (capture) { try { snapshot = live.mount?.snapshot(); } catch { snapshot = undefined; } }
    live.abort.abort();
    live.lease();
    try { live.mount?.unmount(); } finally { live.mount = undefined; }
    return snapshot;
  }

  private lastSnapshot(): string | undefined {
    const state = this.current;
    return state.phase === 'released' || state.phase === 'failed' ? state.snapshot : undefined;
  }

  private emit(state: SceneState): void {
    this.current = state;
    if (!this.disposed) this.options.onState(state);
  }
}

// ---------------------------------------------------------------------------------------------
// Viewport tracking

export interface VisibilityGate { update(visible: boolean): void; cancel(): void }

/**
 * Reports a visibility change only after it has held for `delayMs`, so panning a card briefly out
 * of and back into view neither frees nor rebuilds its context. Starts as visible.
 */
export function visibilityGate(delayMs: number, onChange: (visible: boolean) => void, timers: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void } = { set: (run, ms) => setTimeout(run, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) }): VisibilityGate {
  let reported = true, pending: unknown, target = true;
  const cancel = () => { if (pending !== undefined) timers.clear(pending); pending = undefined; };
  return {
    update(visible) {
      target = visible;
      cancel();
      if (visible === reported) return;
      pending = timers.set(() => { pending = undefined; if (target !== reported) { reported = target; onChange(target); } }, delayMs);
    },
    cancel,
  };
}

export const VIEWPORT_RELEASE_DELAY_MS = 400;

/** Observes whether `element` intersects the browser viewport, debounced; returns a disconnect. */
export function observeSceneViewport(element: Element, onChange: (visible: boolean) => void, delayMs = VIEWPORT_RELEASE_DELAY_MS): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => undefined;
  const gate = visibilityGate(delayMs, onChange);
  const observer = new IntersectionObserver(entries => { const entry = entries[entries.length - 1]; if (entry) gate.update(entry.isIntersecting); });
  observer.observe(element);
  return () => { observer.disconnect(); gate.cancel(); };
}

/** Card size in layout pixels and the canvas detail level the card is currently shown at. */
export function sceneHostMetrics(host: HTMLElement): { size: SceneSize; detailLevel: SceneDetailLevel } {
  const detailLevel: SceneDetailLevel = host.closest('.zoom-overview') ? 'overview' : host.closest('.zoom-preview') ? 'preview' : 'detail';
  return { size: { width: host.clientWidth, height: host.clientHeight }, detailLevel };
}

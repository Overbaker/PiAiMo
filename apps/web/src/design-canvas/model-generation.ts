// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { modelGenerationText } from './model-generation.text.js';
import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { Artifact, ArtifactRef, CanvasModelGenerationAdvice, CanvasModelGenerationDecision, CanvasModelGenerationJob, CanvasModelGenerationList, CanvasModelGenerationOptions, CanvasPlacement, CanvasTaskArea, DesignResource } from '@aimo/contracts/web';
import { ApiFailure, safeTicketUrl } from '../api.js';
import { renderPdfPage } from '../pdf-preview.js';
import { Button } from '../ui/button.js';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover.js';
import type { DesignCanvasController } from './controller.js';
import type { ContextMenuItem } from './context-menu.js';
import { cardSides, sideHandle } from './intent-links.js';

/** Canvas 11.8: direct 3D generation (Tripo) from an image, sketch or PDF-page card. */
export const MODEL_GENERATION_LABEL = modelGenerationText.generateModel;
export const MODEL_REGENERATE_LABEL = modelGenerationText.regenerate;
const RASTER = ['image/png', 'image/jpeg', 'image/webp'];

/**
 * Face tiers offered before paying (2026-09-28 decision). The gate picks one from the image and the task context; the
 * person may pick another. Faces beyond the model's native detail add noise and cost, and the rebuild reads bounded
 * views of the mesh, not its faces, so three tiers are enough.
 */
export const FACE_TIERS: readonly { faceLimit: 40000 | 150000 | 300000; subject: CanvasModelGenerationDecision['subject']; label: string; short: string }[] = [
  { faceLimit: 40000, subject: 'massing', label: modelGenerationText.massingTier, short: modelGenerationText.massing },
  { faceLimit: 150000, subject: 'component', label: modelGenerationText.componentTier, short: modelGenerationText.component },
  { faceLimit: 300000, subject: 'fine_detail', label: modelGenerationText.detailedTier, short: modelGenerationText.detailed },
];
const SUBJECT_TEXT: Record<CanvasModelGenerationDecision['subject'], string> = { massing: modelGenerationText.massing, component: modelGenerationText.component, fine_detail: modelGenerationText.detailed, other: modelGenerationText.undetermined };
const faces = (faceLimit: number): string => faceLimit % 10000 === 0 ? modelGenerationText.tenThousandFaces(faceLimit / 10000) : modelGenerationText.faces(faceLimit.toLocaleString());
export const tierLabel = (faceLimit: number | undefined): string => faceLimit === undefined ? modelGenerationText.defaultFaces : FACE_TIERS.find(tier => tier.faceLimit === faceLimit)?.label ?? faces(faceLimit);
/** "Component · 150,000 faces · Real-world scale · 20 credits": what one paid call sends, on the placeholder and in the confirm popover. */
export function optionsSummary(options: CanvasModelGenerationOptions, credits: number | undefined, decision?: CanvasModelGenerationDecision): string {
  const tier = FACE_TIERS.find(value => value.faceLimit === options.faceLimit);
  const subject = tier ? tier.short : decision && !decision.fallback ? SUBJECT_TEXT[decision.subject] : modelGenerationText.custom;
  const parts = [subject, faces(options.faceLimit ?? 150000), options.autoSize === false ? modelGenerationText.normalizedScale : modelGenerationText.realScale, ...(options.texture ? [modelGenerationText.texture] : []), ...(options.seed !== undefined ? [modelGenerationText.newSeed] : []), ...(credits !== undefined ? [modelGenerationText.credits(credits)] : [])];
  return parts.join(modelGenerationText.separator);
}
/** Shown while the generation_options gate is still thinking (up to its bound, 8 s by default); the tiers stay usable meanwhile. */
export const GENERATION_JUDGING_TEXT = modelGenerationText.judging;
/** The gate's judgement in one line: what it saw, the tier it chose and why, or why it did not answer. */
export function decisionText(decision: CanvasModelGenerationDecision | undefined): string {
  if (!decision) return GENERATION_JUDGING_TEXT;
  if (decision.fallback) return modelGenerationText.fallback(decision.reason.replace(/^fallback:/, ''), tierLabel(decision.faceTier));
  const confidence = decision.confidence !== undefined ? modelGenerationText.confidence(Math.round(decision.confidence * 100)) : '';
  return modelGenerationText.decision(SUBJECT_TEXT[decision.subject], tierLabel(decision.faceTier), confidence, decision.reason);
}
const metres = (value: number): string => String(Number(value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)));
export const dimensionsText = (size: { width: number; depth: number; height: number }): string => modelGenerationText.dimensionUnits(metres(size.width), metres(size.depth), metres(size.height));
/** Detail lines of a placed result card: the imported bounding box (an estimate under auto size) and the gate's size hint for comparison. */
export function generationResultDetails(job: CanvasModelGenerationJob | undefined): string[] {
  if (!job) return [];
  const out: string[] = [];
  if (job.dimensions) out.push(modelGenerationText.dimensions(dimensionsText(job.dimensions), job.dimensions.estimated ? modelGenerationText.estimatedScale : ''));
  const hint = job.decision?.sizeHint;
  if (hint) out.push(modelGenerationText.judgedDimensions(dimensionsText(hint), Math.round(hint.confidence * 100)));
  out.push(modelGenerationText.parameters(optionsSummary(job.options, job.creditsConsumed ?? job.estimatedCredits, job.decision)));
  return out;
}
const ERROR_TEXT: Record<string, string> = {
  tripo_auth_failed: modelGenerationText.authFailed,
  tripo_credentials_missing: modelGenerationText.credentialsMissing,
  tripo_insufficient_credits: modelGenerationText.insufficientCredits,
  tripo_rate_limited: modelGenerationText.rateLimited,
  tripo_concurrency_limited: modelGenerationText.concurrencyLimited,
  tripo_content_refused: modelGenerationText.contentRefused,
  generation_pending: modelGenerationText.pending,
  process_restarted: modelGenerationText.restarted,
  tripo_task_failed: modelGenerationText.taskFailed,
  tripo_output_expired: modelGenerationText.outputExpired,
  tripo_download_failed: modelGenerationText.downloadFailed,
  tripo_submission_outcome_unknown: modelGenerationText.outcomeUnknown,
  hybrid_generation_unavailable: modelGenerationText.unavailable,
  model_generation_area_missing: modelGenerationText.sourceMissing,
  canvas_placement_limit: modelGenerationText.placementLimit,
  resource_trashed: modelGenerationText.sourceTrashed,
};
export const generationErrorText = (code: string | undefined, fallback?: string): string => (code && ERROR_TEXT[code]) || (fallback ?? (code ? modelGenerationText.failedCode(code) : modelGenerationText.failed));

export interface GenerationStatus { tone: 'working' | 'done' | 'failed'; text: string }
/** The chip shown on the source card for its latest generation job. */
export function generationStatus(job: CanvasModelGenerationJob | undefined, local?: { error?: string; preparing?: boolean }): GenerationStatus | undefined {
  if (local?.preparing && !job) return { tone: 'working', text: modelGenerationText.preparingStatus };
  if (local?.error) return { tone: 'failed', text: modelGenerationText.errorStatus(local.error) };
  if (!job) return undefined;
  const credits = job.creditsConsumed !== undefined ? modelGenerationText.creditSuffix(job.creditsConsumed) : '';
  // Before the provider reports what it charged, the chip shows what one call costs.
  const estimated = job.estimatedCredits !== undefined ? modelGenerationText.creditSuffix(job.estimatedCredits) : '';
  if (job.state === 'queued') return { tone: 'working', text: modelGenerationText.queuedStatus(estimated) };
  if (job.state === 'running') return { tone: 'working', text: modelGenerationText.runningStatus(estimated) };
  if (job.state === 'succeeded') return { tone: 'done', text: modelGenerationText.completeStatus(credits) };
  if (job.state === 'cancelled') return { tone: 'failed', text: modelGenerationText.cancelledStatus };
  return { tone: 'failed', text: modelGenerationText.failedStatus(generationErrorText(job.errorCode), credits) };
}
const sameRef = (a: ArtifactRef | undefined, b: ArtifactRef): boolean => !!a && a.artifactId === b.artifactId && a.version === b.version;
const active = (job: CanvasModelGenerationJob): boolean => job.state === 'queued' || job.state === 'running';
/** Cards that can be sent: raster images/sketches directly, PDFs as the shown page rendered to PNG. */
export function generatableSource(artifact: Artifact | undefined): boolean {
  return !!artifact && artifact.availability === 'available' && (artifact.kind === 'pdf' || ((artifact.kind === 'image' || artifact.kind === 'drawing2d') && RASTER.includes(artifact.mediaType)));
}

/** Same geometry as the service placement (apps/cloud canvas/model-generation-placement.ts), so the card lands where its placeholder was. */
export const RESULT_CARD = { width: 340, height: 250, gap: 40 } as const;
export const placeholderId = (jobId: string): string => `generation-${jobId}`;
/** Does this placement show exactly this artifact version (directly or through its project resource)? */
function shows(placement: CanvasPlacement, ref: ArtifactRef, resources: readonly DesignResource[]): boolean {
  const r = placement.resourceRef;
  if (r.kind === 'artifact') return r.resourceId === ref.artifactId && r.version === ref.version;
  return r.kind === 'resource' && sameRef(resources.find(value => value.resourceId === r.resourceId)?.artifactRef, ref);
}

/** A local request that has no job yet (a PDF page being rendered, the POST in flight) or was refused before one existed. */
export interface LocalGeneration { key: string; areaId: string; placementId: string; sourceRef: ArtifactRef; page?: number; preparing?: boolean; error?: string; startedAt: string }
export type PlaceholderPhase = 'preparing' | 'queued' | 'running' | 'placing' | 'failed' | 'unplaced';
/** One placeholder card beside its source card, derived from the service job list (so reloads and other devices see it). */
export interface GenerationPlaceholder {
  id: string; areaId: string; anchorId: string; parentId?: string; position: { x: number; y: number }; width: number; height: number;
  phase: PlaceholderPhase; text: string; since: string; job?: CanvasModelGenerationJob; local?: LocalGeneration;
}

/**
 * Placeholders for one area: the latest job of each source card version and page that has no result card on the canvas
 * yet — waiting, running, placing, failed, or finished but not placed — beside the card it was started from. A finished
 * and placed job keeps its placeholder only while the canvas is being refreshed to show the placed card (`refreshing`).
 */
export function generationPlaceholders(jobs: readonly CanvasModelGenerationJob[], area: CanvasTaskArea | undefined, resources: readonly DesignResource[] = [], locals: readonly LocalGeneration[] = [], refreshing: ReadonlySet<string> = new Set()): GenerationPlaceholder[] {
  if (!area) return [];
  const out: GenerationPlaceholder[] = [], seen = new Set<string>();
  const place = (anchor: CanvasPlacement) => ({ anchorId: anchor.placementId, ...(anchor.parentPlacementId ? { parentId: anchor.parentPlacementId } : {}), position: { x: anchor.position.x + anchor.width + RESULT_CARD.gap, y: anchor.position.y }, width: RESULT_CARD.width, height: RESULT_CARD.height });
  for (const local of locals) {
    if (local.areaId !== area.areaId) continue;
    const anchor = area.placements.find(value => value.placementId === local.placementId); if (!anchor) continue;
    seen.add(`${local.sourceRef.artifactId}@${local.sourceRef.version}#${local.page ?? ''}`);
    out.push({ id: `generation-local-${local.key.replace(/[^A-Za-z0-9._-]/g, '_')}`, areaId: area.areaId, ...place(anchor), phase: local.error ? 'failed' : 'preparing', text: local.error ?? modelGenerationText.preparing, since: local.startedAt, local });
  }
  // Jobs arrive newest first: only the latest attempt of a card version and page is shown.
  for (const job of jobs) {
    const key = `${job.sourceRef.artifactId}@${job.sourceRef.version}#${job.page ?? ''}`;
    if (seen.has(key)) continue; seen.add(key);
    if (job.dismissed) continue;
    const anchor = job.origin
      ? job.origin.areaId === area.areaId ? area.placements.find(value => value.placementId === job.origin!.placementId) ?? area.placements.find(value => shows(value, job.sourceRef, resources)) : undefined
      : area.placements.find(value => shows(value, job.sourceRef, resources));
    if (!anchor) continue;
    let phase: PlaceholderPhase, text: string;
    if (job.state === 'queued') { phase = 'queued'; text = modelGenerationText.queued; }
    else if (job.state === 'running') { phase = 'running'; text = modelGenerationText.running; }
    else if (job.state === 'succeeded') {
      const shown = !!job.resultRef && area.placements.some(value => shows(value, job.resultRef!, resources));
      if (shown) continue;
      if (job.placement?.state === 'placed') { if (!refreshing.has(job.jobId)) continue; phase = 'placing'; text = modelGenerationText.placing; }
      else if (job.placement?.state === 'failed') { phase = 'unplaced'; text = modelGenerationText.unplaced(generationErrorText(job.placement.errorCode)); }
      else { phase = 'placing'; text = modelGenerationText.placing; }
    } else { phase = 'failed'; text = job.state === 'cancelled' ? modelGenerationText.cancelled : generationErrorText(job.errorCode); }
    out.push({ id: placeholderId(job.jobId), areaId: area.areaId, ...place(anchor), phase, text, since: job.createdAt, job });
  }
  return out;
}

const elapsedText = (since: string, now: number): string => {
  const seconds = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/** One store per canvas controller: availability, the project's jobs, polling while work is pending, placeholders. */
export class ModelGenerationStore {
  available = false;
  jobs: CanvasModelGenerationJob[] = [];
  /** Jobs just placed by the service whose placed card the canvas is still being refreshed to show. */
  readonly refreshing = new Set<string>();
  private epoch = 0;
  private readonly listeners = new Set<() => void>();
  private readonly local = new Map<string, LocalGeneration>();
  private timer?: ReturnType<typeof setTimeout>;
  private loading?: Promise<void>;
  private failures = 0;
  private loaded = false;
  private disposed = false;
  constructor(private readonly controller: DesignCanvasController, private readonly pollMs = 3000) {}
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  version = (): number => this.epoch;
  private changed(): void { this.epoch++; for (const listener of this.listeners) listener(); }
  private key(ref: ArtifactRef, page: number | undefined): string { return `${ref.artifactId}@${ref.version}#${page ?? ''}`; }
  locals(): LocalGeneration[] { return [...this.local.values()]; }
  /** Latest job for a card version and page. */
  jobFor(ref: ArtifactRef, page: number | undefined): CanvasModelGenerationJob | undefined {
    return this.jobs.find(job => sameRef(job.sourceRef, ref) && (job.page ?? undefined) === page);
  }
  /** The job that produced a placed result (GLB) card, if it was a canvas generation. */
  jobForResult(ref: ArtifactRef): CanvasModelGenerationJob | undefined {
    return this.jobs.find(job => sameRef(job.resultRef, ref));
  }
  statusFor(ref: ArtifactRef, page: number | undefined): GenerationStatus | undefined { return generationStatus(this.jobFor(ref, page), this.local.get(this.key(ref, page))); }
  placeholders(area: CanvasTaskArea | undefined): GenerationPlaceholder[] { return generationPlaceholders(this.jobs, area, this.controller.state.resources, this.locals(), this.refreshing); }
  /** Work the service has not finished (or finished but not yet placed): keep asking. */
  private pending(): boolean {
    // A finished job waits for its placement only briefly; the service records one within the same completion.
    return this.jobs.some(job => active(job) || (job.state === 'succeeded' && !job.placement && Date.now() - Date.parse(job.createdAt) < 30 * 60_000));
  }
  load(): Promise<void> {
    this.loading ??= this.controller.api.request<CanvasModelGenerationList>('listCanvasModelGenerations', { params: { id: this.controller.state.projectId } })
      .then(list => { const first = !this.loaded; this.failures = 0; this.loaded = true; this.accept(list.jobs, first); this.available = list.available; this.changed(); },
        () => { this.failures++; if (!this.loaded) { this.available = false; this.changed(); } })
      .finally(() => { this.loading = undefined; this.schedule(); });
    return this.loading;
  }
  /** Takes a newer job list; a job the service just finished and placed makes the canvas show its card now, no reload. */
  private accept(jobs: CanvasModelGenerationJob[], first = false): void {
    const before = new Map(this.jobs.map(job => [job.jobId, job]));
    this.jobs = jobs;
    // The first list after opening the canvas only describes history: the areas read with it already show placed cards.
    const landed = first ? [] : jobs.filter(job => job.placement?.state === 'placed' && before.get(job.jobId)?.placement?.state !== 'placed');
    if (!landed.length || this.disposed) return;
    for (const job of landed) this.refreshing.add(job.jobId);
    void this.controller.refreshCanvas().catch(() => undefined).finally(() => { for (const job of landed) this.refreshing.delete(job.jobId); this.changed(); });
  }
  /** Polls every few seconds while work is pending; after a failed read it keeps trying with a growing delay. */
  private schedule(): void {
    clearTimeout(this.timer);
    if (this.disposed || !this.pending()) return;
    this.timer = setTimeout(() => void this.load(), Math.min(this.pollMs * 2 ** Math.min(this.failures, 4), 30_000));
  }
  /** Coming back to the tab refreshes at once (a background tab's timers are throttled). Returns the detach function. */
  attach(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window, doc: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'> = document): () => void {
    const refresh = () => { if (doc.visibilityState !== 'hidden') void this.load(); };
    target.addEventListener('focus', refresh); doc.addEventListener('visibilitychange', refresh);
    return () => { target.removeEventListener('focus', refresh); doc.removeEventListener('visibilitychange', refresh); };
  }
  dispose(): void { this.disposed = true; clearTimeout(this.timer); this.listeners.clear(); }
  private readonly rasters = new Map<string, Promise<ArtifactRef>>();
  /** The raster the service needs for a PDF card: the shown page rendered to PNG once per card version and page (advice and start share it). */
  private raster(artifact: Artifact, page: number | undefined): Promise<ArtifactRef | undefined> {
    if (artifact.kind !== 'pdf') return Promise.resolve(undefined);
    const ref = { artifactId: artifact.artifactId, version: artifact.version }, key = this.key(ref, page);
    let pending = this.rasters.get(key);
    if (!pending) {
      pending = (async () => {
        const ticket = await this.controller.api.request<{ downloadUrl: string }>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'preview' } });
        const rendered = await renderPdfPage(`${artifact.artifactId}@${artifact.version}`, safeTicketUrl(ticket.downloadUrl), page ?? 1);
        const blob = await (await fetch(rendered.url)).blob();
        return this.controller.uploadSketch(blob, `${artifact.name}-p${page ?? 1}.png`, ref);
      })();
      this.rasters.set(key, pending); pending.catch(() => this.rasters.delete(key));
    }
    return pending;
  }
  /** Asks the service (its generation_options gate) what it would send for this card before anything is paid. */
  async advise(area: CanvasTaskArea, placement: CanvasPlacement, artifact: Artifact, page: number | undefined): Promise<CanvasModelGenerationAdvice> {
    const ref = { artifactId: artifact.artifactId, version: artifact.version }, imageRef = await this.raster(artifact, page);
    return this.controller.api.request<CanvasModelGenerationAdvice>('adviseCanvasModelGeneration', { params: { id: this.controller.state.projectId },
      body: { sourceRef: ref, ...(page !== undefined ? { page } : {}), ...(imageRef ? { imageRef } : {}), origin: { areaId: area.areaId, placementId: placement.placementId } } });
  }
  /** Starts (or rejoins) the one job for this card version, page and option set; the service places the result. */
  async start(area: CanvasTaskArea, placement: CanvasPlacement, artifact: Artifact, page: number | undefined, options: CanvasModelGenerationOptions = {}): Promise<void> {
    const ref = { artifactId: artifact.artifactId, version: artifact.version }, key = this.key(ref, page);
    this.local.set(key, { key, areaId: area.areaId, placementId: placement.placementId, sourceRef: ref, ...(page !== undefined ? { page } : {}), preparing: true, startedAt: new Date().toISOString() }); this.changed();
    try {
      const imageRef = await this.raster(artifact, page);
      const job = await this.controller.api.request<CanvasModelGenerationJob>('startCanvasModelGeneration', { params: { id: this.controller.state.projectId },
        body: { sourceRef: ref, ...(page !== undefined ? { page } : {}), ...(imageRef ? { imageRef } : {}), options, origin: { areaId: area.areaId, placementId: placement.placementId } } });
      this.local.delete(key);
      this.accept([job, ...this.jobs.filter(value => value.jobId !== job.jobId)]);
      this.changed(); this.schedule();
    } catch (error) {
      const current = this.local.get(key);
      if (current) this.local.set(key, { ...current, preparing: false, error: error instanceof ApiFailure ? generationErrorText(error.detail.code, error.detail.message) : error instanceof Error ? error.message : modelGenerationText.failed });
      this.changed();
    }
  }
  /** Retry on a placeholder: asks again for the same card (a failed job opens a new attempt; a pending one is queried; an unplaced one is placed). */
  async retry(placeholder: GenerationPlaceholder): Promise<void> {
    const controller = this.controller, area = controller.state.areas.find(value => value.areaId === placeholder.areaId);
    const anchor = area?.placements.find(value => value.placementId === placeholder.anchorId);
    const sourceRef = placeholder.job?.sourceRef ?? placeholder.local?.sourceRef; if (!area || !anchor || !sourceRef) return;
    let artifact = controller.state.artifacts.find(value => sameRef(value, sourceRef));
    if (!artifact) { artifact = await controller.api.request<Artifact>('getArtifact', { params: { id: sourceRef.artifactId }, query: { version: sourceRef.version } }); controller.acceptArtifact(artifact); }
    await this.start(area, anchor, artifact, placeholder.job ? placeholder.job.page : placeholder.local?.page, placeholder.job?.options ?? {});
  }
  /** Regenerate with a new seed on a finished result: a new paid job for the same card and options with a fresh random seed. */
  async regenerate(job: CanvasModelGenerationJob): Promise<void> {
    const controller = this.controller;
    const area = controller.state.areas.find(value => job.origin ? value.areaId === job.origin.areaId : value.placements.some(p => shows(p, job.sourceRef, controller.state.resources)));
    const anchor = area?.placements.find(value => (job.origin && value.placementId === job.origin.placementId) || shows(value, job.sourceRef, controller.state.resources));
    if (!area || !anchor) throw new Error(modelGenerationText.cannotRegenerate);
    let artifact = controller.state.artifacts.find(value => sameRef(value, job.sourceRef));
    if (!artifact) { artifact = await controller.api.request<Artifact>('getArtifact', { params: { id: job.sourceRef.artifactId }, query: { version: job.sourceRef.version } }); controller.acceptArtifact(artifact); }
    const { seed: _previous, ...options } = job.options;
    await this.start(area, anchor, artifact, job.page, { ...options, seed: newSeed() });
  }
  /** Remove on a placeholder: a local refusal is forgotten; a job is marked removed for every device (history is kept). */
  async remove(placeholder: GenerationPlaceholder): Promise<void> {
    if (placeholder.local) { this.local.delete(placeholder.local.key); this.changed(); return; }
    if (!placeholder.job) return;
    const job = await this.controller.api.request<CanvasModelGenerationJob>('dismissCanvasModelGeneration', { params: { id: this.controller.state.projectId, jobId: placeholder.job.jobId } });
    this.jobs = this.jobs.map(value => value.jobId === job.jobId ? job : value); this.changed();
  }
}

const stores = new WeakMap<DesignCanvasController, ModelGenerationStore>();
export function modelGenerationStore(controller: DesignCanvasController): ModelGenerationStore {
  let store = stores.get(controller);
  if (!store) { store = new ModelGenerationStore(controller); stores.set(controller, store); }
  return store;
}

/** A fresh provider seed for regeneration (part of the job identity, so it is a new paid job). */
export const newSeed = (): number => Math.floor(Math.random() * 2147483647);
/** What the confirm popover is opened for: a new generation from a source card, or a reseed of a finished job. */
export type GenerationOptionsRequest =
  | { mode: 'new'; area: CanvasTaskArea; placement: CanvasPlacement; artifact: Artifact; page: number | undefined }
  | { mode: 'reseed'; job: CanvasModelGenerationJob; title: string };
/** Card-menu entry; absent unless the service reports generation available and the card is an image/sketch/PDF page. The entry opens the confirm popover; nothing is paid until confirmation. */
export function modelGenerationMenuItems(store: Pick<ModelGenerationStore, 'available' | 'jobFor'>, area: CanvasTaskArea | undefined, placement: CanvasPlacement | undefined, artifact: Artifact | undefined, page: number | undefined, open: (request: GenerationOptionsRequest) => void): ContextMenuItem[] {
  if (!store.available || !area || !placement || !artifact || !generatableSource(artifact)) return [];
  const pageOf = artifact.kind === 'pdf' ? page ?? 1 : undefined, job = store.jobFor({ artifactId: artifact.artifactId, version: artifact.version }, pageOf);
  const working = job?.state === 'queued' || job?.state === 'running';
  return [{ id: 'model-generation', label: working ? modelGenerationText.workingLabel(MODEL_GENERATION_LABEL) : modelGenerationText.menuLabel(MODEL_GENERATION_LABEL), disabled: working, action: () => open({ mode: 'new', area, placement, artifact, page: pageOf }) }];
}
/** On a placed result card of a finished canvas generation: regenerate with a new seed (confirmed in the popover with its credit cost). */
export function modelGenerationResultMenuItems(store: Pick<ModelGenerationStore, 'available' | 'jobForResult'>, artifact: Artifact | undefined, open: (request: GenerationOptionsRequest) => void): ContextMenuItem[] {
  if (!store.available || !artifact) return [];
  const job = store.jobForResult({ artifactId: artifact.artifactId, version: artifact.version });
  if (!job || job.state !== 'succeeded') return [];
  return [{ id: 'model-regenerate', label: modelGenerationText.menuLabel(MODEL_REGENERATE_LABEL), action: () => open({ mode: 'reseed', job, title: artifact.name }) }];
}

export interface GenerationOptionsPopoverProps {
  x: number; y: number; request: GenerationOptionsRequest;
  store: Pick<ModelGenerationStore, 'advise' | 'start' | 'regenerate'>;
  close(): void; report(error: unknown): void;
}
/**
 * The confirm step before the paid call (canvas 11.8, 2026-09-28): shows what the gate chose (subject, face tier,
 * size hint, reason), lets the person pick another tier, and states the fixed parameters and the credits. Confirmation
 * submits; a reseed says that it is a new paid job. Closing without confirming pays nothing.
 */
export function GenerationOptionsPopover({ x, y, request, store, close, report }: GenerationOptionsPopoverProps) {
  const opener = useRef(typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined);
  const reseed = request.mode === 'reseed' ? request.job : undefined;
  const [advice, setAdvice] = useState<CanvasModelGenerationAdvice | undefined>(reseed ? { decision: reseed.decision ?? { gate: 'generation_options', subject: 'other', faceTier: 150000, fallback: true, reason: 'fallback:gate_unavailable', at: reseed.createdAt }, options: reseed.options, estimatedCredits: reseed.estimatedCredits ?? reseed.creditsConsumed ?? 20, faceTiers: [40000, 150000, 300000] } : undefined);
  const [tier, setTier] = useState<number | undefined>(reseed?.options.faceLimit), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    if (request.mode !== 'new') return;
    let live = true;
    store.advise(request.area, request.placement, request.artifact, request.page).then(value => { if (!live) return; setAdvice(value); setTier(current => tierAfterAdvice(current, value)); },
      failure => { if (live) setError(failure instanceof ApiFailure ? generationErrorText(failure.detail.code, failure.detail.message) : failure instanceof Error ? failure.message : modelGenerationText.adviceFailed); });
    return () => { live = false; };
  }, [request]);
  const view = generationPopoverView(request, advice, tier);
  const confirm = () => {
    setBusy(true); setError('');
    const work = request.mode === 'new' ? store.start(request.area, request.placement, request.artifact, request.page, view.options) : store.regenerate({ ...request.job, options: { ...request.job.options, faceLimit: view.chosen } });
    void work.then(close, failure => { report(failure); setError(failure instanceof ApiFailure ? generationErrorText(failure.detail.code, failure.detail.message) : failure instanceof Error ? failure.message : modelGenerationText.failed); setBusy(false); });
  };
  const controls = generationPopoverControls(advice, tier, error, busy);
  return h(Popover, { open: true, onOpenChange: (open: boolean) => { if (!open) close(); } },
    h(PopoverAnchor, { asChild: true }, h('span', { 'aria-hidden': true, style: { position: 'fixed', left: x, top: y, width: 0, height: 0 } })),
    h(PopoverContent, { 'aria-label': view.title, className: 'intent-link-editor generation-options', side: 'bottom', align: 'center', onCloseAutoFocus: (event: Event) => { event.preventDefault(); if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); } },
      h('strong', { className: 'intent-link-editor-title' }, view.title),
      h('p', { className: 'intent-link-editor-suggestion generation-decision', role: 'note', 'aria-busy': controls.judging }, view.decisionLine),
      view.sizeHint && h('p', { className: 'generation-size-hint', role: 'note' }, view.sizeHint),
      h('div', { className: 'intent-link-purposes', role: 'group', 'aria-label': modelGenerationText.faceTiers },
        ...FACE_TIERS.map(option => h(Button, { key: option.faceLimit, 'aria-pressed': view.chosen === option.faceLimit, variant: view.chosen === option.faceLimit ? 'default' : 'outline', disabled: controls.tiersDisabled, onClick: () => setTier(option.faceLimit) }, option.label))),
      h('p', { className: 'generation-summary', role: 'status' }, view.summary),
      h('small', { className: 'generation-note' }, view.note),
      error && h('p', { className: 'intent-link-editor-error', role: 'alert' }, error),
      h('div', { className: 'intent-link-editor-actions' },
        h(Button, { disabled: busy, onClick: close }, modelGenerationText.cancel),
        h(Button, { variant: 'default', disabled: controls.confirmDisabled, onClick: confirm }, view.confirmLabel))));
}
/**
 * The tier once the gate's advice arrives: the person's own pick wins. The gate can answer seconds after the popover
 * opened; a tier chosen meanwhile is never replaced by that late answer.
 */
export const tierAfterAdvice = (current: number | undefined, advice: CanvasModelGenerationAdvice): number | undefined => current ?? advice.options.faceLimit;
/**
 * Which controls are usable: while the gate is still judging (assessing) the tier buttons stay usable, and confirmation
 * becomes usable as soon as there is advice, an error, or a tier the person picked themselves.
 */
export function generationPopoverControls(advice: CanvasModelGenerationAdvice | undefined, tier: number | undefined, error: string, busy: boolean) {
  const judging = !advice && !error;
  return { judging, tiersDisabled: busy, confirmDisabled: busy || (judging && tier === undefined) };
}
/** What the confirm popover shows for a request, the advice so far and the tier the person picked (the pure part of GenerationOptionsPopover). */
export function generationPopoverView(request: GenerationOptionsRequest, advice: CanvasModelGenerationAdvice | undefined, tier: number | undefined) {
  const reseed = request.mode === 'reseed' ? request.job : undefined;
  const decision = advice?.decision, credits = advice?.estimatedCredits, chosen = tier ?? decision?.faceTier ?? 150000;
  const options: CanvasModelGenerationOptions = { ...(advice?.options ?? { autoSize: true, texture: false }), faceLimit: chosen, ...(reseed ? { seed: newSeed() } : {}) };
  const overridden = !!decision && !decision.fallback && chosen !== decision.faceTier;
  return {
    title: reseed ? modelGenerationText.title(MODEL_REGENERATE_LABEL, request.mode === 'reseed' ? request.title : '') : modelGenerationText.title(MODEL_GENERATION_LABEL, request.mode === 'new' ? request.artifact.name : ''),
    decisionLine: reseed ? modelGenerationText.previousParameters(optionsSummary(reseed.options, reseed.creditsConsumed ?? reseed.estimatedCredits, reseed.decision)) : decisionText(decision),
    sizeHint: decision?.sizeHint && !reseed ? modelGenerationText.sizeEstimate(dimensionsText(decision.sizeHint), Math.round(decision.sizeHint.confidence * 100)) : undefined,
    chosen, options, overridden,
    summary: modelGenerationText.sending(optionsSummary(options, credits, decision), overridden ? modelGenerationText.overridden : ''),
    note: reseed ? modelGenerationText.reseedNote(credits ?? 20) : advice?.existingJobId ? modelGenerationText.reuseNote : modelGenerationText.fixedNote,
    confirmLabel: reseed ? modelGenerationText.generateCredits(credits ?? 20) : modelGenerationText.generate,
  };
}

/** Progress / result / failure chip on the source card. */
export function ModelGenerationChip({ controller, sourceRef, page }: { controller: DesignCanvasController; sourceRef: ArtifactRef; page: number | undefined }) {
  const store = modelGenerationStore(controller);
  useSyncExternalStore(store.subscribe, store.version, store.version);
  const status = store.statusFor(sourceRef, page); if (!status) return null;
  return h('small', { className: `card-generation-status is-${status.tone}`, role: status.tone === 'failed' ? 'alert' : 'status' }, status.text);
}

export type GenerationNode = Node<{ placeholder: GenerationPlaceholder; retry(): void; remove(): void }, 'generation'>;
const hiddenHandle = { opacity: 0, pointerEvents: 'none' as const };
const sidePosition = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left } as const;

/**
 * The stand-in for a model being generated. It sits where the result card will be placed and is replaced by it in
 * place; failures offer retry / remove. Submitted work cannot be cancelled (Tripo has no cancel), which the card says.
 */
export function GenerationCard({ data }: NodeProps<GenerationNode>) {
  const { placeholder } = data, working = placeholder.phase === 'preparing' || placeholder.phase === 'queued' || placeholder.phase === 'running' || placeholder.phase === 'placing';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!working) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [working]);
  const title = working ? modelGenerationText.generatingTitle : placeholder.phase === 'unplaced' ? modelGenerationText.unplacedTitle : modelGenerationText.failedTitle;
  return h('article', { className: `design-upload-card design-generation-card is-${placeholder.phase} ${working ? '' : 'is-failed'}`, 'aria-label': title, 'aria-busy': working, 'data-generation-phase': placeholder.phase },
    // Invisible anchors for the pending link to the source card; nothing can be connected to a placeholder.
    ...cardSides.map(side => h(Handle, { key: side, id: sideHandle(side), type: 'source', position: sidePosition[side], isConnectable: false, style: hiddenHandle })),
    h('header', {},
      h('span', { className: 'design-kind' }, modelGenerationText.tripoGeneration),
      h('strong', { className: 'card-title' }, title)),
    h('div', { className: 'design-resource-placeholder' },
      h('span', { className: 'placeholder-kind' }, working ? placeholder.text : modelGenerationText.incomplete),
      // What this paid call sends (the gate's or the person's tier, real-world scale, credits), from the job the service recorded.
      placeholder.job && h('small', { className: 'generation-params' }, optionsSummary(placeholder.job.options, placeholder.job.creditsConsumed ?? placeholder.job.estimatedCredits, placeholder.job.decision)),
      working && h('small', {}, modelGenerationText.elapsed(elapsedText(placeholder.since, now))),
      working && placeholder.phase !== 'placing' && h('small', { className: 'generation-note' }, modelGenerationText.cannotCancel)),
    working
      ? h('footer', { className: 'design-upload-status', role: 'status' }, h('progress', { 'aria-label': modelGenerationText.progress }), h('small', {}, placeholder.text))
      : h('footer', { className: 'design-upload-status nodrag', role: 'alert' },
        h('span', { title: placeholder.text }, placeholder.text),
        h('button', { type: 'button', className: 'design-upload-action', onClick: data.retry }, modelGenerationText.retry),
        h('button', { type: 'button', className: 'design-upload-action', onClick: data.remove }, modelGenerationText.remove)));
}

/** View-only React Flow nodes: never selectable, draggable, connectable or saved to the task area. */
export function generationNodes(placeholders: readonly GenerationPlaceholder[], store: Pick<ModelGenerationStore, 'retry' | 'remove'>, report: (error: unknown) => void): GenerationNode[] {
  return placeholders.map(placeholder => ({ id: placeholder.id, type: 'generation', position: placeholder.position, ...(placeholder.parentId ? { parentId: placeholder.parentId } : {}), width: placeholder.width, height: placeholder.height,
    measured: { width: placeholder.width, height: placeholder.height }, style: { width: placeholder.width, height: placeholder.height }, selectable: false, draggable: false, connectable: false, deletable: false, focusable: false,
    data: { placeholder, retry: () => void store.retry(placeholder).catch(report), remove: () => void store.remove(placeholder).catch(report) } }));
}

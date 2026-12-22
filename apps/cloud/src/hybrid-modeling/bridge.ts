// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertContract, HYBRID_RESULT_MEDIA_TYPE, PROGRAM_MEDIA_TYPE, validateHybridResult, validateProgram } from '@aimo/contracts';
import type { Artifact, ArtifactRef, CanvasModelGenerationAdvice, CanvasModelGenerationAdviceRequest, CanvasModelGenerationDecision, CanvasModelGenerationDimensions, CanvasModelGenerationJob, CanvasModelGenerationList, CanvasModelGenerationOptions, CanvasModelGenerationOrigin, CanvasModelGenerationPlacement, CanvasModelGenerationRequest, CanvasTaskArea, DesignGraphRelation, HybridResult, ParameterProgram } from '@aimo/contracts';
import { HybridModuleRegistry, ModuleJobs, MESH_MEDIA_TYPE, bounds, decodeMesh, diagonal, encodeGlb, encodeMesh, meshPoints, sampleSurface, sectionPoints, triangleCount, validateMesh, object,
  type AssetPort, type AssetRef, type Capability, type CoordinateFrame, type JobPort, type JobRecord, type Json, type MeshData, type ModelingInput } from '@aimo/hybrid-modeling';
import { MUTABLE_JOB_FIELDS, SHAPE_GENERATION_SCHEMA, TRIPO_IMAGE_MEDIA_TYPES, TRIPO_MODULE_ID, TRIPO_MODULE_VERSION, TRIPO_RECORD, TripoClient, connectedComponentSegmenter, createComputeModule, createFetchTransport, createGeometryEvaluationModule, createPatchFitter, createSegmentationModule, createTripoGenerationModule, realizeRoof,
  type TripoExchange, type TripoTransport } from '@aimo/hybrid-modeling/adapters';
import { ManagedComputeRunner } from '@aimo/hybrid-modeling/runtime';
import type { Artifacts } from '../artifacts.js';
import type { FinishedCanvasGeneration } from '../canvas/model-generation-placement.js';
import { FACE_TIERS, FALLBACK_FACE_TIER, TRANSIENT_GATE_FALLBACKS, consultGenerationGate, gateInputDigest, type GenerationGateContext, type GenerationGateInput, type GenerationGatePort, type GenerationGateSettings } from '../decisions/generation-options.js';
import type { ProjectResource } from '../design-workflows/model.js';
import type { Actor } from '../auth.js';
import { loadAuthorizedProgram } from '../parameter-programs.js';
import { noteArtifactPreview } from '../project-preview.js';
import type { RunRecord } from '../records.js';
import { Store, bytesHash, digest, durableWrite, fail, id, now } from '../store.js';

/** Business identity of a module call. Cloud maps it to an opaque core scope; the core never sees AiMo identities. */
/**
 * Business identity of a module call. Cloud maps it to an opaque core scope; the core never sees AiMo identities.
 * `canvas: true` is a direct user request on a project canvas: no agent run is involved and `runId` is ignored.
 */
export interface HybridScope { principalId: string; projectId: string; runId: string; taskId?: string; canvas?: boolean }
/**
 * Paid Tripo generation (task 2.1). Credentials are read from the service environment at call time
 * (`EnvironmentFile=/etc/aimo/tripo.env`); they are never stored in jobs, artifacts or errors.
 */
export interface TripoGenerationOptions {
  apiKey: () => string | undefined; transport?: TripoTransport; baseUrl?: string; downloadHosts?: string[]; sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Frozen into each job's module profile; defaults to the pinned record (`autoSize` true since 2026-09-28: real-world metres). */
  config?: { model?: string; faceLimit?: number; autoSize?: boolean; maxPolls?: number; pollIntervalMs?: number; maxPollIntervalMs?: number };
  recorder?: (exchange: TripoExchange) => void;
}
/**
 * `canvasFaceLimit` is the Tripo face limit sent for canvas generations that do not ask for one (see CANVAS_FACE_LIMIT).
 * `generationGate` is the `generation_options` decision port (fast-tier model with the image); absent, every canvas
 * generation records the fallback decision (150k faces) without a model call.
 */
export interface HybridOptions { enabled: boolean; maxConcurrent?: number; maxQueue?: number; timeoutMs?: number; maxMemoryMb?: number; maxAssetBytes?: number; tripo?: TripoGenerationOptions; canvasFaceLimit?: number; generationGate?: GenerationGatePort; generationGateSettings?: GenerationGateSettings }
export const HYBRID_DEFAULTS = { maxConcurrent: 1, maxQueue: 4, timeoutMs: 10 * 60_000, maxMemoryMb: 512, maxAssetBytes: 64 * 1024 * 1024 } as const;
/**
 * Canvas 11.8: without a face limit Tripo returned ~1.45M triangles (a 34.7 MB GLB and a 73.9 MB neutral mesh) for one
 * photo. The default is the middle face tier (component, 150 000; 2026-09-28 decision): the gate picks 40k for a
 * massing study and 300k only for fine detail, and the person may override before paying.
 */
export const CANVAS_FACE_LIMIT: number = FALLBACK_FACE_TIER;
/** Credits one canvas call costs (image-to-model without texture, per the pinned Tripo record); shown before and after paying. */
export const CANVAS_GENERATION_CREDITS: number = TRIPO_RECORD.pricing.imageToModelNoTexture;
/** Canvas 11.8 fixed parameters (2026-09-28): real-world scale on, texture and PBR off, model pinned by TRIPO_RECORD. */
export const CANVAS_FIXED_OPTIONS = { autoSize: true, texture: false } as const;
/** Credits of one untextured generation (TRIPO_RECORD pricing), shown to the model before and after a paid call. */
export const AGENT_GENERATION_CREDITS = { text: TRIPO_RECORD.pricing.textToModelNoTexture, image: TRIPO_RECORD.pricing.imageToModelNoTexture } as const;
/** The imported bounding box the Tripo module reports (metres, Z-up); an estimate whenever the provider auto-sized the model. */
export function importedDimensions(payload: Record<string, Json>): CanvasModelGenerationDimensions | undefined {
  const box = payload.bounds && typeof payload.bounds === 'object' && !Array.isArray(payload.bounds) ? payload.bounds as Record<string, Json> : undefined;
  const size = Array.isArray(box?.size) ? box!.size : undefined;
  if (!size || size.length !== 3 || !size.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0) || box!.unit !== 'm') return undefined;
  const [width, depth, height] = size as [number, number, number];
  return { width, depth, height, unit: 'm', estimated: payload.autoSize === true };
}
const METRE_FRAME: CoordinateFrame = { unit: 'm', origin: [0, 0, 0], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], scale: 1 };
const scopeKey = (s: HybridScope) => s.canvas ? `${s.projectId}/canvas` : `${s.projectId}/${s.runId}`;
const userActor = (s: HybridScope): Actor => ({ kind: 'user', principalId: s.principalId, sessionId: '', csrfToken: '' });
export const readHybridModelingFlag = (env: NodeJS.ProcessEnv = process.env): boolean => env.AIMO_HYBRID_MODELING === '1';
/** Paid generation is a second, explicit opt-in (`AIMO_HYBRID_GENERATION=tripo`) on top of the hybrid flag and needs TRIPO_API_KEY. */
export function readTripoGeneration(env: NodeJS.ProcessEnv = process.env): TripoGenerationOptions | undefined {
  if (env.AIMO_HYBRID_GENERATION !== 'tripo' || !env.TRIPO_API_KEY?.trim()) return undefined;
  return { apiKey: () => env.TRIPO_API_KEY };
}
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener('abort', abort, { once: true });
});

/** Durable module jobs in the Cloud store; every mutation is a compare-and-set inside one transaction. */
class StoreJobs implements JobPort {
  constructor(private readonly store: Store) {}
  private indexKey(scope: string, key: string) { return digest({ scope, key }); }
  find(scope: string, submissionKey: string): JobRecord | undefined {
    const jobId = this.store.get<string>('hybrid_job_key', this.indexKey(scope, submissionKey)); return jobId ? this.get(scope, jobId) : undefined;
  }
  admit(record: JobRecord): JobRecord {
    return this.store.transaction(() => {
      const found = this.find(record.scope, record.submissionKey);
      if (found) { if (found.requestHash !== record.requestHash) fail(409, 'submission_conflict', 'conflict', 'Same submission key with different module input.'); return found; }
      this.store.put('hybrid_job', record.id, record); this.store.put('hybrid_job_key', this.indexKey(record.scope, record.submissionKey), record.id); return record;
    });
  }
  get(scope: string, jobId: string): JobRecord | undefined { const r = this.store.get<JobRecord>('hybrid_job', jobId); return r?.scope === scope ? r : undefined; }
  list(scope: string): JobRecord[] { return this.store.all<JobRecord>('hybrid_job').filter(r => r.scope === scope); }
  update(scope: string, jobId: string, expected: JobRecord['state'], patch: Partial<JobRecord>): boolean {
    if (!Object.keys(patch).every(k => MUTABLE_JOB_FIELDS.includes(k))) fail(500, 'immutable_job_identity', 'validation', 'Job identity cannot change.');
    return this.store.transaction(() => {
      const r = this.get(scope, jobId); if (!r || r.state !== expected) return false;
      this.store.put('hybrid_job', jobId, { ...r, ...patch }); return true;
    });
  }
}

/** Managed binary artifact write (the text-only Artifacts.createManaged cannot hold GLB bytes). */
/**
 * `source` is the producing run, or — for a direct user request on the canvas, where no run exists — the requesting
 * principal (recorded as an `uploaded` artifact brought in on that user's request; provenance stays in parentRefs).
 */
export function createManagedBytes(artifacts: Artifacts, projectId: string, source: string | { principalId: string }, name: string, bytes: Uint8Array, kind: Artifact['kind'], mediaType: string, parentRefs: ArtifactRef[]): ArtifactRef {
  artifacts.capacity(bytes.length);
  const artifact = assertContract<Artifact>('Artifact', { artifactId: id(), version: 1, projectId, name, mediaType, kind, size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', ...(typeof source === 'string' ? { origin: 'generated', sourceRunId: source } : { origin: 'uploaded', uploadedBy: source.principalId }), previewRefs: [], parentRefs, createdAt: now() });
  const ref = { artifactId: artifact.artifactId, version: 1 };
  durableWrite(artifacts.path(ref), bytes, true); artifacts.store.noteArtifactBytes(bytes.length);
  artifacts.store.transaction(() => { artifacts.store.put('artifact', artifact.artifactId + ':1', artifact); noteArtifactPreview(artifacts.store, artifact); artifacts.available(artifact); });
  return ref;
}

export interface SubmitRequest {
  capability: Capability; submissionKey: string; schema: string; inputRefs: ArtifactRef[]; payload: Json; representation: string; unit: 'm' | 'cm' | 'mm';
  topology: ModelingInput['topology']; derivative: ModelingInput['derivative']; partIds: string[]; baselineRevision: string; intentRevision: string; interfaceRevision: string; evaluationProfile: string;
}
/**
 * Durable canvas request facts next to the module job (source card version/page, raster sent, options). `options` are
 * the effective ones sent (the service face limit included); `identity` is derived from the requested ones.
 * `origin` is the source card placement; `placement` the service-side result placement (canvas 11.8).
 */
export interface CanvasGenerationRecord { jobId: string; projectId: string; principalId: string; identity: string; attempt: number; sourceRef: ArtifactRef; page?: number; imageRef?: ArtifactRef; options: CanvasModelGenerationOptions; decision?: CanvasModelGenerationDecision; origin?: CanvasModelGenerationOrigin; placement?: CanvasModelGenerationPlacement; dismissedAt?: string; createdAt: string }
/**
 * The `generation_options` gate outcome for one card version and page (stored like `design_relation_suggestion`):
 * the same input digest (image bytes + bounded task context) never consults the model again; a changed context does.
 */
export interface CanvasGenerationAdviceRecord { key: string; projectId: string; sourceRef: ArtifactRef; page?: number; imageRef: ArtifactRef; inputDigest: string; decision: CanvasModelGenerationDecision; /** Consultations for this input digest (absent on older records: 1). */ attempts?: number; createdAt: string }
/** A transient `generation_options` fallback (late, unreachable) is consulted once more for the same card input. */
export const MAX_ADVICE_ATTEMPTS = 2;
export interface JobView { jobId: string; state: JobRecord['state']; module: string; provider?: JobRecord['provider']; error?: string; outputRefs: ArtifactRef[]; payload?: Json; diagnostics: string[]; lateResult?: JobRecord['lateResult'] }

/**
 * Cloud thin bridge for hybrid modeling (behind AIMO_HYBRID_MODELING, default off): scoped geometry assets over managed
 * artifacts, durable module jobs, isolated compute with bounded admission, derived views for language models, managed
 * binary candidates, hybrid result cards and parameter-program realization. It never writes a host document.
 */
export class HybridModelingBridge {
  readonly registry = new HybridModuleRegistry();
  readonly jobs: ModuleJobs;
  private runner?: ManagedComputeRunner;
  private readonly running = new Map<string, AbortController>();
  private readonly settled = new Map<string, Promise<void>>();
  private readonly options: Required<Omit<HybridOptions, 'tripo' | 'canvasFaceLimit' | 'generationGate' | 'generationGateSettings'>>;
  private readonly generationGate?: GenerationGatePort;
  private readonly generationGateSettings?: GenerationGateSettings;
  /** In-flight gate consultations per card version and page, so two parallel advice requests ask the model once. */
  private readonly advising = new Map<string, Promise<CanvasGenerationAdviceRecord>>();
  /** Configured paid generation provider, if any (off unless explicitly configured with credentials). */
  readonly generation?: 'tripo';
  /**
   * Service-side placement of finished canvas generations (canvas 11.8), wired by the session service. Without it
   * results are listed but not placed; `replayCanvasPlacements` places what finished while it was absent.
   */
  canvasPlacer?: (job: FinishedCanvasGeneration) => CanvasModelGenerationPlacement;
  private readonly canvasFaceLimit: number;
  constructor(private readonly store: Store, private readonly artifacts: Artifacts, options: HybridOptions) {
    const { canvasFaceLimit, generationGate, generationGateSettings, ...rest } = options;
    this.options = { ...HYBRID_DEFAULTS, ...rest };
    this.canvasFaceLimit = canvasFaceLimit ?? CANVAS_FACE_LIMIT;
    if (generationGate) this.generationGate = generationGate;
    if (generationGateSettings) this.generationGateSettings = generationGateSettings;
    const fitManifest = { ...createPatchFitter('analytic-gradient').manifest, id: 'isolated-bezier-fit', implementation: 'managed-compute/fit-bezier-patch/1', resources: { kind: 'cpu' as const, maxConcurrent: this.options.maxConcurrent } };
    this.registry.register(createComputeModule(fitManifest, 'fit-bezier-patch', () => {}, output => { if (typeof object(output).finalLoss !== 'number') fail(502, 'hybrid_compute_invalid', 'validation', 'Fit result is invalid.'); }));
    this.registry.register(createSegmentationModule(connectedComponentSegmenter));
    this.registry.select('shape.fit.geometry', { moduleId: 'isolated-bezier-fit', version: '1', config: {} });
    this.registry.select('shape.decompose', { moduleId: 'segment-connected-components', version: '1', config: {} });
    this.registry.register(createGeometryEvaluationModule(this.options.maxConcurrent));
    this.registry.select('shape.evaluate', { moduleId: 'isolated-geometry-evaluation', version: '1', config: {} });
    if (options.tripo) {
      const t = options.tripo;
      const client = new TripoClient({ apiKey: t.apiKey, transport: t.transport ?? createFetchTransport(fetch), sleep: t.sleep ?? sleep,
        ...(t.baseUrl ? { baseUrl: t.baseUrl } : {}), ...(t.downloadHosts ? { downloadHosts: t.downloadHosts } : {}), ...(t.recorder ? { recorder: t.recorder } : {}) });
      this.registry.register(createTripoGenerationModule(client));
      const c = t.config ?? {};
      this.registry.select('shape.generate', { moduleId: TRIPO_MODULE_ID, version: TRIPO_MODULE_VERSION, config: { model: c.model ?? TRIPO_RECORD.model.pinned,
        maxPolls: c.maxPolls ?? 120, pollIntervalMs: c.pollIntervalMs ?? 2000, maxPollIntervalMs: c.maxPollIntervalMs ?? 15_000, ...(c.faceLimit !== undefined ? { faceLimit: c.faceLimit } : {}), autoSize: c.autoSize ?? CANVAS_FIXED_OPTIONS.autoSize } });
      this.generation = 'tripo';
    }
    this.jobs = new ModuleJobs(this.registry, new StoreJobs(store), () => id(), text => 'sha256:' + digest(text));
    // Restart recovery: nothing from a previous process is running; facts are kept, nothing is re-executed.
    for (const scope of new Set(this.store.all<JobRecord>('hybrid_job').filter(r => r.state === 'running').map(r => r.scope))) this.jobs.recoverAfterRestart(scope);
  }
  get enabled(): boolean { return this.options.enabled; }
  /** Actual isolated-process start/end records (evidence of real overlap or serialization). */
  computeEvents() { return [...(this.runner?.events ?? [])]; }
  private compute(): ManagedComputeRunner {
    this.runner ??= new ManagedComputeRunner({ workRoot: join(this.store.directory, 'hybrid-compute'), maxConcurrent: this.options.maxConcurrent, maxQueue: this.options.maxQueue, timeoutMs: this.options.timeoutMs, maxMemoryMb: this.options.maxMemoryMb });
    return this.runner;
  }
  private admit(scope: HybridScope): void {
    if (!this.options.enabled) fail(503, 'hybrid_modeling_disabled', 'capability', 'Hybrid modeling is disabled on this service; ordinary modeling remains available.');
    if (scope.canvas) { this.artifacts.auth.authorize(userActor(scope), scope.projectId); return; }
    const record = this.store.get<RunRecord>('run', scope.runId);
    if (!record || record.projectId !== scope.projectId || record.principalId !== scope.principalId) fail(403, 'hybrid_scope_forbidden', 'auth', 'Run does not belong to this project scope.');
    if (record.run.phase === 'terminal') fail(409, 'hybrid_run_not_active', 'conflict', 'The run has ended; module work is no longer accepted.');
  }
  private active(scope: HybridScope): boolean {
    if (scope.canvas) { try { this.artifacts.auth.authorize(userActor(scope), scope.projectId); return this.options.enabled; } catch { return false; } }
    const r = this.store.get<RunRecord>('run', scope.runId); return !!r && r.run.phase !== 'terminal'; }
  /** Authorization is re-checked on every access, so revoked project access or an unavailable artifact takes effect at once. */
  resolve(scope: HybridScope, ref: ArtifactRef): Artifact {
    const artifact = this.artifacts.authorize(userActor(scope), ref);
    if (artifact.projectId !== scope.projectId) fail(403, 'hybrid_asset_forbidden', 'auth', 'Geometry assets must belong to the current project.');
    if (artifact.availability !== 'available') fail(409, 'hybrid_asset_revoked', 'conflict', 'The geometry asset is no longer available.');
    return artifact;
  }
  assetRef(scope: HybridScope, ref: ArtifactRef): AssetRef {
    const a = this.resolve(scope, ref);
    return { id: a.artifactId, version: String(a.version), hash: a.contentHash, mediaType: a.mediaType, bytes: a.size,
      representation: a.mediaType === MESH_MEDIA_TYPE || a.mediaType === 'model/gltf-binary' ? 'mesh' : a.kind, frame: METRE_FRAME, sourceRefs: a.parentRefs.map(p => `${p.artifactId}@${p.version}`) };
  }
  private assets(scope: HybridScope, canPublish: () => boolean): AssetPort {
    return {
      read: async (asset, signal) => {
        signal.throwIfAborted(); const artifact = this.resolve(scope, { artifactId: asset.id, version: Number(asset.version) });
        if (artifact.contentHash !== asset.hash) fail(409, 'hybrid_asset_changed', 'conflict', 'Asset content does not match its reference.');
        if (artifact.size > this.options.maxAssetBytes) fail(413, 'hybrid_asset_too_large', 'validation', 'Geometry asset exceeds the managed compute read limit.');
        return new Uint8Array(readFileSync(this.artifacts.path({ artifactId: asset.id, version: Number(asset.version) })));
      },
      write: async (data, metadata, signal) => {
        signal.throwIfAborted();
        if (!canPublish()) fail(409, 'hybrid_publish_after_cancel', 'conflict', 'Cancelled or ended module work cannot publish assets.');
        const parents = metadata.sourceRefs.flatMap(s => { const m = /^([^@]+)@(\d+)/.exec(s); return m ? [{ artifactId: m[1]!, version: Number(m[2]) }] : []; });
        const suffix = metadata.mediaType === MESH_MEDIA_TYPE ? '.mesh.json' : metadata.mediaType === 'model/gltf-binary' ? '.glb' : '';
        const ref = createManagedBytes(this.artifacts, scope.projectId, scope.canvas ? { principalId: scope.principalId } : scope.runId, (scope.canvas ? this.canvasResultName(parents, suffix) : undefined) ?? 'hybrid-' + metadata.representation + suffix, data, metadata.mediaType === MESH_MEDIA_TYPE ? 'json' : 'model', metadata.mediaType, parents);
        return { ...this.assetRef(scope, ref), frame: metadata.frame, sourceRefs: metadata.sourceRefs };
      },
    };
  }
  /** A canvas result is named after the card it came from (`<source name> · 三维模型.glb`), so the library stays readable. */
  private canvasResultName(parents: ArtifactRef[], suffix: string): string | undefined {
    const at = (ref: ArtifactRef | undefined) => ref ? this.artifacts.store.get<Artifact>('artifact', `${ref.artifactId}:${ref.version}`) : undefined;
    let source = at(parents[0]);
    // The neutral mesh descends from the GLB, which descends from the source image.
    if (source?.mediaType === 'model/gltf-binary') source = at(source.parentRefs[0]);
    return source ? `${source.name.replace(/\.[^.]{1,8}$/, '').slice(0, 96)} · 三维模型${suffix}` : undefined;
  }
  /** Admits a module job and returns immediately; computation continues without model polling. */
  submit(scope: HybridScope, request: SubmitRequest): JobView {
    this.admit(scope);
    const input: ModelingInput = { schema: request.schema, assets: request.inputRefs.map(ref => this.assetRef(scope, ref)), representation: request.representation, unit: request.unit, topology: request.topology,
      derivative: request.derivative, baselineRevision: request.baselineRevision, intentRevision: request.intentRevision, partIds: request.partIds, interfaceRevision: request.interfaceRevision, evaluationProfile: request.evaluationProfile, payload: request.payload };
    let prepared: ReturnType<ModuleJobs['prepare']>;
    try { prepared = this.jobs.prepare(scopeKey(scope), request.submissionKey, request.capability, input); }
    catch (error) { if (error instanceof Error && 'code' in error) fail(400, String((error as { code: string }).code), 'validation', error.message); throw error; }
    const jobId = prepared.record.id;
    if (prepared.record.state === 'queued' && !this.running.has(jobId)) {
      const controller = new AbortController(); this.running.set(jobId, controller);
      const canPublish = () => !controller.signal.aborted && this.active(scope) && this.jobs.status(scopeKey(scope), jobId).state === 'running';
      this.settled.set(jobId, prepared.run({ signal: controller.signal, assets: this.assets(scope, canPublish), compute: this.compute() })
        .then(() => {}, () => {}).finally(() => { this.running.delete(jobId); if (scope.canvas) this.settleCanvas(jobId); }));
    }
    return this.view(scope, jobId);
  }
  /**
   * Query-only reconciliation of an unknown/interrupted job (e.g. a generation whose poll budget ran out): the
   * implementation asks the provider about the recorded task and downloads its result; it never submits new paid work.
   */
  /**
   * A parent-run generation (the `aimo_generate_model` tool): one paid Tripo task per submissionKey, from a text prompt
   * or one raster image, with the canvas's fixed options (metre frame, no texture) and a chosen face tier. The caller
   * has already established the person's authorization for the cost.
   */
  generateForRun(scope: HybridScope, submissionKey: string, request: { prompt?: string; imageRef?: ArtifactRef; faceLimit: number }): JobView {
    if (this.generation !== 'tripo') fail(503, 'model_generation_unavailable', 'capability', 'Model generation is not enabled on this service.');
    if (!request.prompt === !request.imageRef) fail(400, 'model_generation_input', 'validation', 'Give either a text prompt or one image, not both.');
    if (request.imageRef && !(TRIPO_IMAGE_MEDIA_TYPES as readonly string[]).includes(this.resolve(scope, request.imageRef).mediaType))
      fail(415, 'model_generation_image_type', 'validation', 'The image must be PNG, JPEG or WebP.');
    return this.submit(scope, { capability: 'shape.generate', submissionKey, schema: SHAPE_GENERATION_SCHEMA, inputRefs: request.imageRef ? [request.imageRef] : [],
      representation: 'mesh', unit: 'm', topology: 'independent-parts', derivative: 'none', partIds: ['generated'],
      baselineRevision: request.imageRef ? `${request.imageRef.artifactId}@${request.imageRef.version}` : 'text', intentRevision: 'agent-generation', interfaceRevision: 'none', evaluationProfile: 'none',
      payload: { frame: METRE_FRAME, ...(request.prompt ? { prompt: request.prompt } : {}), faceLimit: request.faceLimit } as unknown as Json });
  }
  /** Resolves when the job has settled or the signal aborts (the job itself keeps running and stays reconcilable). */
  async waitSettled(jobId: string, signal?: AbortSignal): Promise<void> {
    const settled = this.settled.get(jobId); if (!settled) return;
    await Promise.race([settled, new Promise<void>(resolve => { if (signal?.aborted) resolve(); signal?.addEventListener('abort', () => resolve(), { once: true }); })]);
  }
  async reconcile(scope: HybridScope, jobId: string): Promise<JobView & { action: string }> {
    this.admitRead(scope); this.view(scope, jobId);
    const controller = new AbortController(), result = await this.jobs.reconcile(scopeKey(scope), jobId,
      { signal: controller.signal, assets: this.assets(scope, () => this.active(scope)), compute: this.compute() });
    if (scope.canvas) this.settleCanvas(jobId);
    return { ...this.view(scope, jobId), action: result.action };
  }
  /** Test and shutdown helper: resolves when the job's current attempt has settled. */
  async settle(jobId: string): Promise<void> { await this.settled.get(jobId); }
  status(scope: HybridScope, jobId: string): JobView { this.admitRead(scope); return this.view(scope, jobId); }
  cancel(scope: HybridScope, jobId: string): JobView {
    this.admitRead(scope); this.running.get(jobId)?.abort(); this.jobs.cancel(scopeKey(scope), jobId); return this.view(scope, jobId);
  }
  /** Cancels every in-flight job of a run (run cancellation / feature disable). Recorded facts are retained. */
  cancelRun(scope: HybridScope): void {
    for (const r of this.store.all<JobRecord>('hybrid_job').filter(j => j.scope === scopeKey(scope))) { this.running.get(r.id)?.abort(); this.jobs.cancel(r.scope, r.id); }
  }
  private admitRead(scope: HybridScope): void {
    if (scope.canvas) { this.artifacts.auth.authorize(userActor(scope), scope.projectId); return; }
    const record = this.store.get<RunRecord>('run', scope.runId);
    if (!record || record.projectId !== scope.projectId || record.principalId !== scope.principalId) fail(403, 'hybrid_scope_forbidden', 'auth', 'Run does not belong to this project scope.');
  }
  private view(scope: HybridScope, jobId: string): JobView {
    let r: JobRecord; try { r = this.jobs.status(scopeKey(scope), jobId); } catch { return fail(404, 'hybrid_job_not_found', 'validation', 'Module job not found in this scope.'); }
    const payload = r.output ? JSON.stringify(r.output.payload) : undefined;
    return { jobId: r.id, state: r.state, module: `${r.profile.moduleId}@${r.profile.version}`, ...(r.provider ? { provider: r.provider } : {}), ...(r.error ? { error: r.error } : {}),
      outputRefs: (r.output?.assets ?? []).map(a => ({ artifactId: a.id, version: Number(a.version) })),
      ...(payload !== undefined ? { payload: payload.length <= 16_384 ? r.output!.payload : { truncated: true, bytes: payload.length } } : {}),
      diagnostics: r.output?.diagnostics ?? [], ...(r.lateResult ? { lateResult: r.lateResult } : {}) };
  }
  /** Bounded derived view for a language model: never the binary content. */
  read(scope: HybridScope, ref: ArtifactRef, view: { kind: 'summary' } | { kind: 'samples'; count?: number } | { kind: 'section'; axis: 'x' | 'y' | 'z'; offset: number }): Json {
    this.admitRead(scope); const artifact = this.resolve(scope, ref);
    if (artifact.mediaType !== MESH_MEDIA_TYPE) return { artifactRef: ref, mediaType: artifact.mediaType, bytes: artifact.size, contentHash: artifact.contentHash, view: 'metadata_only' } as unknown as Json;
    if (artifact.size > this.options.maxAssetBytes) fail(413, 'hybrid_asset_too_large', 'validation', 'Geometry asset exceeds the derived-view read limit.');
    const mesh = decodeMesh(new Uint8Array(readFileSync(this.artifacts.path(ref)))), b = bounds(meshPoints(mesh)), round = (v: number) => Number(v.toFixed(4));
    const base = { artifactRef: ref, contentHash: artifact.contentHash, vertices: mesh.positions.length / 3, triangles: triangleCount(mesh), bounds: { min: b.min.map(round), max: b.max.map(round) }, diagonal: round(diagonal(b)) };
    if (view.kind === 'summary') return base as unknown as Json;
    if (view.kind === 'samples') return { ...base, samples: sampleSurface(mesh, Math.min(128, Math.max(1, view.count ?? 32)), 1).map(p => p.map(round)) } as unknown as Json;
    return { ...base, section: { axis: view.axis, offset: view.offset, points: sectionPoints(mesh, view.axis, view.offset, 1).slice(0, 256).map(p => p.map(round)) } } as unknown as Json;
  }
  /** Saves a worker's binary geometry candidate (neutral mesh + GLB preview); no host document is touched. */
  saveCandidate(scope: HybridScope, name: string, mesh: MeshData, parentRefs: ArtifactRef[]): { meshRef: ArtifactRef; previewRef: ArtifactRef } {
    this.admit(scope); validateMesh(mesh);
    if (mesh.positions.length > 3 * 200_000) fail(413, 'hybrid_candidate_too_large', 'validation', 'Candidate mesh exceeds the inline save limit; produce it through a module job.');
    for (const ref of parentRefs) this.resolve(scope, ref);
    const safe = name.replace(/[^\w.\- ]+/g, '_').slice(0, 96) || 'candidate';
    const meshRef = createManagedBytes(this.artifacts, scope.projectId, scope.runId, safe + '.mesh.json', encodeMesh(mesh), 'json', MESH_MEDIA_TYPE, parentRefs);
    const previewRef = createManagedBytes(this.artifacts, scope.projectId, scope.runId, safe + '.glb', encodeGlb(mesh, safe), 'model', 'model/gltf-binary', [meshRef]);
    return { meshRef, previewRef };
  }
  /** Publishes a validated hybrid result card artifact; completeness is recomputed, never trusted. */
  publishResult(scope: HybridScope, report: Omit<HybridResult, 'previews'> & { previews: HybridResult['previews'] }): ArtifactRef {
    this.admitRead(scope);
    const result = validateHybridResult(report);
    for (const ref of [result.previews.reference, result.previews.current]) if (ref) this.resolve(scope, ref);
    const parents = [result.previews.reference, result.previews.current].filter((ref): ref is ArtifactRef => ref !== null);
    return this.artifacts.createManaged(scope.projectId, scope.runId, result.title + '.hybrid.json', JSON.stringify(result), 'json', HYBRID_RESULT_MEDIA_TYPE, parents);
  }
  /**
   * Realizes an accepted roof as an ordinary parameter program (code lane) whose dependency assets are bound as code
   * inputs. The existing prepare/execute path runs it; this bridge never dispatches it.
   */
  realizeRoof(scope: HybridScope, request: { title: string; values: { span: number; depth: number; rise: number }; domains: Record<'span' | 'depth' | 'rise', { min: number; max: number }>; topologyRevision: string; dependencyRefs: ArtifactRef[] }): { programRef: ArtifactRef; templateRef: ArtifactRef; candidate: Json } {
    this.admit(scope); for (const ref of request.dependencyRefs) this.resolve(scope, ref);
    let realization: ReturnType<typeof realizeRoof>;
    try { realization = realizeRoof(request.values, request.domains, { topologyRevision: request.topologyRevision, objectiveRevision: 'realize', correspondenceRevision: 'uv' }, request.title); }
    catch (error) { return fail(400, 'hybrid_realization_invalid', 'validation', error instanceof Error ? error.message : 'invalid'); }
    const templateRef = this.artifacts.createManaged(scope.projectId, scope.runId, request.title + '.template.cs', realization.template, 'code', 'text/plain', request.dependencyRefs);
    const program: ParameterProgram = validateProgram({ schemaVersion: 'aimo/parameter-program/v1', title: request.title, execution: { kind: 'code', lane: realization.lane, templateRef },
      parameters: realization.parameters, values: Object.fromEntries(realization.parameters.map(p => [p.name, p.default])),
      inputBindings: request.dependencyRefs.map(artifactRef => ({ artifactRef, slot: { kind: 'code' as const } })) });
    const programRef = this.artifacts.createManaged(scope.projectId, scope.runId, request.title, JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE, [templateRef, ...request.dependencyRefs]);
    loadAuthorizedProgram(this.artifacts, userActor(scope), scope.projectId, programRef);
    return { programRef, templateRef, candidate: realization.candidate as unknown as Json };
  }
  /** Direct canvas generation is offered only with hybrid modeling enabled and a configured provider credential. */
  get canvasGenerationAvailable(): boolean { return this.options.enabled && this.generation === 'tripo'; }
  private canvasScope(principalId: string, projectId: string): HybridScope { return { principalId, projectId, runId: '', canvas: true }; }
  private canvasView(record: CanvasGenerationRecord): CanvasModelGenerationJob {
    const r = this.jobs.status(`${record.projectId}/canvas`, record.jobId), payload = r.output?.payload && typeof r.output.payload === 'object' && !Array.isArray(r.output.payload) ? r.output.payload as Record<string, Json> : {};
    const [mesh, glb] = r.output?.assets ?? [];
    return assertContract<CanvasModelGenerationJob>('CanvasModelGenerationJob', { jobId: r.id, provider: 'tripo', state: r.state, sourceRef: record.sourceRef, ...(record.page !== undefined ? { page: record.page } : {}),
      ...(record.imageRef ? { imageRef: record.imageRef } : {}), options: record.options, ...(record.decision ? { decision: record.decision } : {}),
      ...(glb ? { resultRef: { artifactId: glb.id, version: Number(glb.version) } } : {}), ...(mesh ? { meshRef: { artifactId: mesh.id, version: Number(mesh.version) } } : {}),
      ...(importedDimensions(payload) ? { dimensions: importedDimensions(payload) } : {}),
      ...(typeof payload.creditsConsumed === 'number' ? { creditsConsumed: payload.creditsConsumed } : {}), estimatedCredits: CANVAS_GENERATION_CREDITS, ...(r.error ? { errorCode: r.error.slice(0, 128) } : {}),
      reconcilable: (r.state === 'unknown' || r.state === 'interrupted') && !!r.provider,
      ...(record.origin ? { origin: record.origin } : {}), ...(record.placement ? { placement: record.placement } : {}), ...(record.dismissedAt ? { dismissed: true } : {}), createdAt: record.createdAt });
  }
  /**
   * Canvas 11.8 completion: a succeeded canvas job is placed beside its source card and linked back to it by the
   * service, once. A recorded placement is final unless `retry` (a person's explicit retry after a failed placement).
   * Never throws: placement problems are recorded on the job for the placeholder card to show.
   */
  private settleCanvas(jobId: string, retry = false): void {
    try {
      const record = this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', jobId);
      if (!record || !this.canvasPlacer || record.placement?.state === 'placed' || (record.placement && !retry)) return;
      const view = this.canvasView(record);
      if (view.state !== 'succeeded' || !view.resultRef) return;
      const placement = this.canvasPlacer({ jobId, projectId: record.projectId, principalId: record.principalId, sourceRef: record.sourceRef, resultRef: view.resultRef,
        ...(record.page !== undefined ? { page: record.page } : {}), ...(view.creditsConsumed !== undefined ? { creditsConsumed: view.creditsConsumed } : {}), ...(record.origin ? { origin: record.origin } : {}) });
      this.store.transaction(() => {
        const current = this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', jobId);
        if (!current || current.placement?.state === 'placed') return;
        this.store.put('hybrid_canvas_generation', jobId, { ...current, placement });
      });
    } catch { /* The job outcome is authoritative; an unrecorded placement is retried by the next replay or listing. */ }
  }
  /** Places every succeeded canvas job that has no placement yet (process restart, placer wired late). Idempotent. */
  replayCanvasPlacements(): number {
    let placed = 0;
    for (const record of this.store.all<CanvasGenerationRecord>('hybrid_canvas_generation')) {
      if (record.placement) continue;
      this.settleCanvas(record.jobId);
      if (this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', record.jobId)?.placement?.state === 'placed') placed++;
    }
    return placed;
  }
  /** Canvas generation jobs of a project, newest first; availability lets the web hide the entry. */
  listCanvasGenerations(principalId: string, projectId: string): CanvasModelGenerationList {
    this.artifacts.auth.authorize(userActor(this.canvasScope(principalId, projectId)), projectId);
    const records = this.store.byProject<CanvasGenerationRecord>('hybrid_canvas_generation', projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 256);
    // A job that finished without a recorded placement (e.g. the placer was not wired yet) is placed on first sight.
    const unplaced = records.filter(record => !record.placement && this.jobs.status(`${projectId}/canvas`, record.jobId).state === 'succeeded');
    for (const record of unplaced) this.settleCanvas(record.jobId);
    const current = unplaced.length ? records.map(record => this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', record.jobId) ?? record) : records;
    return { available: this.canvasGenerationAvailable, jobs: current.map(record => this.canvasView(record)) };
  }
  /** Removes a placeholder: the job stays in history, the canvas no longer shows it. Queued/running work cannot be removed. */
  dismissCanvasGeneration(principalId: string, projectId: string, jobId: string): CanvasModelGenerationJob {
    this.artifacts.auth.authorize(userActor(this.canvasScope(principalId, projectId)), projectId);
    return this.store.transaction(() => {
      const record = this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', jobId);
      if (!record || record.projectId !== projectId) return fail(404, 'model_generation_not_found', 'validation', 'This 3D generation does not exist in the project.');
      const state = this.canvasView(record).state;
      if (state === 'queued' || state === 'running') fail(409, 'model_generation_active', 'conflict', 'A generation in progress cannot be removed; submitted work cannot be cancelled.');
      const next: CanvasGenerationRecord = record.dismissedAt ? record : { ...record, dismissedAt: now() };
      this.store.put('hybrid_canvas_generation', jobId, next); return this.canvasView(next);
    });
  }
  /** The raster the provider (and the gate) sees: the source itself when it is a PNG/JPEG/WebP, else the rendered page the request names. */
  private canvasRaster(scope: HybridScope, source: Artifact, request: { sourceRef: ArtifactRef; imageRef?: ArtifactRef }): ArtifactRef {
    const raster = (artifact: Artifact) => TRIPO_IMAGE_MEDIA_TYPES.includes(artifact.mediaType);
    if (raster(source)) return request.sourceRef;
    if (!request.imageRef) fail(400, 'model_generation_image_required', 'validation', 'This card needs a rendered PNG/JPEG/WebP image of the selected page.');
    if (!raster(this.resolve(scope, request.imageRef))) fail(400, 'model_generation_image_unsupported', 'validation', 'Only PNG, JPEG or WebP images can be sent for 3D generation.');
    return request.imageRef;
  }
  /** What the gate is told next to the image: the card, the task area it was asked from (title, current intent) and confirmed intent links touching the card. */
  private canvasGateContext(projectId: string, source: Artifact, sourceRef: ArtifactRef, page: number | undefined, origin: CanvasModelGenerationOrigin | undefined): GenerationGateContext {
    const area = origin ? this.store.get<CanvasTaskArea>('canvas_task_area', origin.areaId) : undefined;
    const resources = this.store.byProject<ProjectResource>('design_resource', projectId).filter(r => !r.sourceResourceId && r.artifactRef?.artifactId === sourceRef.artifactId && r.artifactRef.version === sourceRef.version);
    const ids = new Set(resources.map(r => r.resourceId)), names = new Map(this.store.byProject<ProjectResource>('design_resource', projectId).map(r => [r.resourceId, r.title]));
    const purposes = ids.size ? this.store.byProject<DesignGraphRelation & { projectId: string }>('design_graph_relation', projectId)
      // Links the generations themselves saved (result -> source, `model-generation-<jobId>`) say nothing about the task and would re-ask the gate after every completion.
      .filter(r => r.provenance === 'user' && r.purpose && r.purpose !== 'unspecified' && !r.relationId.startsWith('model-generation-') && (ids.has(r.sourceResourceId) || ids.has(r.targetResourceId)))
      .map(r => ids.has(r.sourceResourceId) ? `${r.purpose} -> ${names.get(r.targetResourceId) ?? 'card'}` : `${names.get(r.sourceResourceId) ?? 'card'} -> ${r.purpose}`) : [];
    return { cardTitle: source.name, mediaType: source.mediaType, ...(page !== undefined ? { page } : {}), ...(area && area.projectId === projectId ? { areaTitle: area.title, intent: area.draft.intent } : {}), linkPurposes: purposes };
  }
  /**
   * The `generation_options` gate for one card version and page, consulted at most once per input digest (image bytes
   * and bounded task context). Two parallel requests share one consultation; a later request with the same digest reads
   * the stored decision. The fallback is stored too; one that says nothing about the card (the gate was late or
   * unreachable, `TRANSIENT_GATE_FALLBACKS`) is asked once more for the same input, a model's own answer never is.
   * `ready` is the stored decision when no consultation is needed; `work` settles with the decision either way.
   */
  private canvasAdvice(scope: HybridScope, source: Artifact, request: { sourceRef: ArtifactRef; page?: number; imageRef?: ArtifactRef; origin?: CanvasModelGenerationOrigin }): { ready?: CanvasGenerationAdviceRecord; work: Promise<CanvasGenerationAdviceRecord> } {
    const imageRef = this.canvasRaster(scope, source, request), image = this.resolve(scope, imageRef);
    const key = `${scope.projectId}:${request.sourceRef.artifactId}@${request.sourceRef.version}#${request.page ?? ''}`;
    const context = this.canvasGateContext(scope.projectId, source, request.sourceRef, request.page, request.origin);
    const input: GenerationGateInput = { image: { data: readFileSync(this.artifacts.path(imageRef)).toString('base64'), mimeType: image.mediaType }, context };
    const inputDigest = gateInputDigest(input);
    const stored = this.store.get<CanvasGenerationAdviceRecord>('hybrid_generation_advice', key);
    const sameInput = !!stored && stored.inputDigest === inputDigest;
    if (stored && sameInput && !(stored.decision.fallback && TRANSIENT_GATE_FALLBACKS.has(stored.decision.reason) && (stored.attempts ?? 1) < MAX_ADVICE_ATTEMPTS)) return { ready: stored, work: Promise.resolve(stored) };
    const pending = this.advising.get(key);
    if (pending) return { work: pending };
    const attempts = stored && sameInput ? (stored.attempts ?? 1) + 1 : 1;
    const work = consultGenerationGate(this.generationGate, input, this.generationGateSettings).then(outcome => {
      const decision: CanvasModelGenerationDecision = { gate: 'generation_options', subject: outcome.subject, faceTier: outcome.faceTier, ...(outcome.sizeHint ? { sizeHint: outcome.sizeHint } : {}), fallback: outcome.fallback, reason: outcome.reason,
        ...(outcome.model ? { model: outcome.model } : {}), ...(outcome.confidence !== undefined ? { confidence: outcome.confidence } : {}), latencyMs: outcome.latencyMs, at: outcome.at };
      const record: CanvasGenerationAdviceRecord = { key, projectId: scope.projectId, sourceRef: request.sourceRef, ...(request.page !== undefined ? { page: request.page } : {}), imageRef, inputDigest, decision, attempts, createdAt: now() };
      this.store.put('hybrid_generation_advice', key, record);
      return record;
    }).finally(() => { this.advising.delete(key); });
    this.advising.set(key, work);
    return { work };
  }
  private canvasDecision(scope: HybridScope, source: Artifact, request: { sourceRef: ArtifactRef; page?: number; imageRef?: ArtifactRef; origin?: CanvasModelGenerationOrigin }): Promise<CanvasGenerationAdviceRecord> {
    return this.canvasAdvice(scope, source, request).work;
  }
  /** The effective option set the service sends: the requested face tier or the default, real-world scale on, texture off, the seed only when asked for. */
  private canvasOptions(requested: CanvasModelGenerationOptions): CanvasModelGenerationOptions {
    if (requested.texture) fail(400, 'model_generation_texture_unsupported', 'validation', 'Canvas generations are untextured; texture cannot be requested.');
    return { faceLimit: requested.faceLimit ?? this.canvasFaceLimit, autoSize: requested.autoSize ?? CANVAS_FIXED_OPTIONS.autoSize, texture: CANVAS_FIXED_OPTIONS.texture, ...(requested.seed !== undefined ? { seed: requested.seed } : {}) };
  }
  /**
   * Canvas 11.8 (2026-09-28): what the service would send for a card version and page, before anything is paid — the
   * gate decision, the options it implies, the price of one call and the tiers the person may pick instead.
   */
  async adviseCanvasGeneration(principalId: string, projectId: string, request: CanvasModelGenerationAdviceRequest): Promise<CanvasModelGenerationAdvice> {
    if (!this.canvasGenerationAvailable) fail(503, 'hybrid_generation_unavailable', 'capability', '3D generation is not configured on this service.');
    const scope = this.canvasScope(principalId, projectId); this.admit(scope);
    const source = this.resolve(scope, request.sourceRef);
    const record = await this.canvasDecision(scope, source, request);
    const existing = this.store.byProject<CanvasGenerationRecord>('hybrid_canvas_generation', projectId)
      .filter(r => r.sourceRef.artifactId === request.sourceRef.artifactId && r.sourceRef.version === request.sourceRef.version && (r.page ?? undefined) === request.page && !r.dismissedAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).find(r => { const state = this.canvasView(r).state; return state !== 'failed' && state !== 'cancelled'; });
    return assertContract<CanvasModelGenerationAdvice>('CanvasModelGenerationAdvice', { decision: record.decision, options: this.canvasOptions({ faceLimit: record.decision.faceTier }), estimatedCredits: CANVAS_GENERATION_CREDITS, faceTiers: [...FACE_TIERS],
      ...(existing ? { existingJobId: existing.jobId } : {}) });
  }
  /**
   * Starts (or returns) the one generation job for a card version, page and option set, as the signed-in user. A repeat
   * returns the existing job; an unknown/timed-out one is reconciled by query only; a succeeded one whose placement
   * failed is placed again. Never a second paid submission. The `generation_options` gate has judged the card before
   * the paid call goes out: the stored advice is attached to the job, or the gate is consulted now (bounded, fallback).
   * Exception: a request that names its face tier (the person chose) does not wait for a gate still thinking; the late
   * judgement is recorded on the job when it arrives and never changes the options sent.
   */
  async startCanvasGeneration(principalId: string, projectId: string, request: CanvasModelGenerationRequest): Promise<CanvasModelGenerationJob> {
    if (!this.canvasGenerationAvailable) fail(503, 'hybrid_generation_unavailable', 'capability', '3D generation is not configured on this service.');
    const scope = this.canvasScope(principalId, projectId); this.admit(scope);
    const source = this.resolve(scope, request.sourceRef), options = this.canvasOptions(request.options ?? {});
    // One paid job per card version, page and effective option set (identity v2: face limit, real-world scale, texture and
    // seed are all part of it, so a job paid with other options — e.g. the pre-2026-09-28 50k/normalized ones — is never reused).
    // Only a definite failure/cancellation (nothing paid pending) opens a new attempt.
    const identity = digest({ v: 2, source: request.sourceRef, page: request.page ?? null, options });
    const previous = this.store.byProject<CanvasGenerationRecord>('hybrid_canvas_generation', projectId).filter(r => r.identity === identity).sort((a, b) => b.attempt - a.attempt)[0];
    const previousView = previous && this.canvasView(previous);
    if (previous && previousView && previousView.state !== 'failed' && previousView.state !== 'cancelled') {
      const existingId = previous.jobId, view = previousView;
      // Asking again undoes an earlier removal and records the card asked from when none was recorded.
      if (previous.dismissedAt || (!previous.origin && request.origin)) {
        const { dismissedAt: _dismissed, ...kept } = previous;
        this.store.put('hybrid_canvas_generation', existingId, { ...kept, ...(!previous.origin && request.origin ? { origin: request.origin } : {}) });
      }
      if (view.reconcilable && !this.running.has(existingId)) {
        const controller = new AbortController(); this.running.set(existingId, controller);
        this.settled.set(existingId, this.reconcile(scope, existingId).then(() => {}, () => {}).finally(() => { this.running.delete(existingId); }));
      }
      if (view.state === 'succeeded' && previous.placement?.state !== 'placed') this.settleCanvas(existingId, true);
      return this.canvasView(this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', existingId) ?? previous);
    }
    const imageRef = this.canvasRaster(scope, source, request);
    // The gate has judged this card (stored advice) or judges it now, bounded; its outcome is recorded on the job. When
    // the person already picked a face tier (the popover lets them while the gate is still thinking) the paid call does
    // not wait for the gate: the tier is theirs, and the late judgement is only recorded on the job afterwards.
    const advice = this.canvasAdvice(scope, source, request);
    advice.work.catch(() => undefined);
    const chosen = request.options?.faceLimit !== undefined;
    const decision = advice.ready?.decision ?? (chosen ? undefined : (await advice.work).decision);
    // The judgement may have taken a moment: a parallel request for the same identity wins and is reused.
    const raced = this.store.byProject<CanvasGenerationRecord>('hybrid_canvas_generation', projectId).filter(r => r.identity === identity).sort((a, b) => b.attempt - a.attempt)[0];
    if (raced && raced !== previous && raced.jobId !== previous?.jobId) { const state = this.canvasView(raced).state; if (state !== 'failed' && state !== 'cancelled') return this.canvasView(raced); }
    const attempt = previous ? previous.attempt + 1 : 1;
    const job = this.submit(scope, { capability: 'shape.generate', submissionKey: `canvas:${identity}:${attempt}`, schema: SHAPE_GENERATION_SCHEMA, inputRefs: [imageRef], representation: 'mesh', unit: 'm', topology: 'independent-parts', derivative: 'none',
      partIds: ['generated'], baselineRevision: `${request.sourceRef.artifactId}@${request.sourceRef.version}`, intentRevision: 'canvas-generation', interfaceRevision: 'none', evaluationProfile: 'none',
      payload: { frame: METRE_FRAME, ...(options.faceLimit !== undefined ? { faceLimit: options.faceLimit } : {}), ...(options.seed !== undefined ? { modelSeed: options.seed } : {}) } as unknown as Json });
    const record: CanvasGenerationRecord = { jobId: job.jobId, projectId, principalId, identity, attempt, sourceRef: request.sourceRef, ...(request.page !== undefined ? { page: request.page } : {}),
      ...(imageRef !== request.sourceRef ? { imageRef } : {}), options, ...(decision ? { decision } : {}), ...(request.origin ? { origin: request.origin } : {}), createdAt: now() };
    this.store.put('hybrid_canvas_generation', job.jobId, record);
    if (!decision) void advice.work.then(late => {
      const current = this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', job.jobId);
      if (current && !current.decision) this.store.put('hybrid_canvas_generation', job.jobId, { ...current, decision: late.decision });
    }).catch(() => undefined);
    // A job that already finished (a replayed submission) is placed now; normally its run settles later and places it.
    this.settleCanvas(job.jobId);
    return this.canvasView(this.store.get<CanvasGenerationRecord>('hybrid_canvas_generation', job.jobId) ?? record);
  }
  async close(): Promise<void> {
    for (const controller of this.running.values()) controller.abort();
    this.runner?.close(); await Promise.all(this.settled.values());
  }
}

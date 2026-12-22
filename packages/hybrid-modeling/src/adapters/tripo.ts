// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DefiniteFailure, HybridError, requireThat, type CoordinateFrame, type Json, type ModelingInput, type ModelingModule, type ModuleContext, type ModuleManifest, type ModuleOutput } from '../core/contracts.js';
import { readGltfMesh } from '../core/glb.js';
import { MESH_MEDIA_TYPE, bounds, encodeMesh, meshPoints, weldVertices, type MeshData } from '../core/mesh.js';
import { nonempty, object, validateAsset } from '../core/validation.js';
import { validateFrame } from '../core/coordinates.js';

/**
 * Pinned Tripo integration record (task 2.1). Every fact carries its source; facts that could not be verified from the
 * official documentation or a real call are listed under `unverified` instead of being assumed.
 * Verified on 2026-09-28 against https://developers.tripo3d.ai/en/docs/*.md and one real text-to-model task.
 */
export const TRIPO_RECORD = Object.freeze({
  provider: 'tripo',
  operator: 'Holymolly Ltd (per the Tripo developer Terms of Service)',
  verifiedAt: '2026-09-28',
  api: {
    version: 'v3', baseUrl: 'https://openapi.tripo3d.ai/v3', auth: 'Authorization: Bearer <api key>',
    submitTextToModel: 'POST /generation/text-to-model', queryTask: 'GET /tasks/{task_id}', balance: 'GET /account/balance', usage: 'GET /account/usage',
    cancel: null, cancelNote: 'No cancel endpoint is documented in v3; cancellation is local only and the provider task may still run and be billed.',
    sources: ['https://developers.tripo3d.ai/en/docs/introduction.md', 'https://developers.tripo3d.ai/en/docs/generation-text-to-model/standard.md',
      'https://developers.tripo3d.ai/en/docs/task-query.md', 'https://developers.tripo3d.ai/en/docs/changelog.md', 'https://developers.tripo3d.ai/en/docs/migration-v2-to-v3.md'],
  },
  model: {
    pinned: 'v3.1-20260211', series: 'H', allowed: ['v3.1-20260211', 'v3.0-20250812', 'v2.5-20250123'],
    note: 'GET /tasks/{id} echoes data.input.model_version (observed in real responses, not in the docs); it is recorded as the observed model and a mismatch is flagged.',
  },
  request: {
    texture: false, pbr: false, export_uv: false, compress: 'unset', export_orientation: 'unset (+x default)',
    /** Canvas generations send auto_size=true since 2026-09-28 (user decision): the provider scales the GLB to its estimate of real-world metres. Frozen profiles of earlier jobs carry no autoSize and are sent (and read back) as before. */
    auto_size: true, autoSizeNote: 'auto_size=true is sent when the frozen profile sets autoSize (the Cloud bridge does, 2026-09-28); the imported bounding box is an estimate the person checks, never a measurement.',
    maxPromptChars: 1024, maxNegativePromptChars: 255, faceLimit: { min: 500, max: 1_500_000 },
    /**
     * Face tiers offered on the canvas (2026-09-28 decision). More faces than the model's native detail only add noise
     * and cost, and the downstream rebuild reads bounded views of the mesh, not its faces: 40k is enough for a massing
     * study, 150k for a component (facade element, furniture, product part), 300k only for sculptural fine detail.
     */
    faceTiers: { massing: 40_000, component: 150_000, fine_detail: 300_000 },
  },
  output: {
    format: 'GLB', field: 'output.model_url', preview: 'output.rendered_image_url (PNG/WebP preview, not imported)', up: 'glTF Y-up (converted to Z-up on import)',
    scale: 'auto_size=true: provider estimate of real-world metres (reported as the imported bounding box, to be checked); auto_size=false: provider-normalized units and a physical scale is a caller assumption',
    compression: 'none unless compress=geometry (meshopt), which the importer refuses', convertibleTo: ['GLTF', 'FBX', 'USDZ', 'OBJ', 'STL', '3MF'],
  },
  capabilities: { inputs: ['text', 'image (PNG/JPEG/WebP <= 20 MB, uploaded via POST /files; no prompt)'], capability: 'shape.generate', derivatives: 'none', seeds: ['model_seed', 'image_seed'], statuses: ['queued', 'running', 'success', 'failed', 'banned', 'expired', 'cancelled'] },
  pricing: {
    source: 'https://developers.tripo3d.ai/en/pricing', creditUsd: 0.01, textToModelNoTexture: 10, textToModelStandardTexture: 20, imageToModelNoTexture: 20, fileUpload: 'not listed as a billed operation',
    billing: 'credits frozen at task creation, deducted on success, released on failure or cancellation (docs/billing.md, docs/task-lifecycle.md)',
  },
  limits: { hSeriesConcurrency: 10, rateLimited: 'HTTP 429 code 1007', concurrencyLimited: 'HTTP 429 code 2000 with Retry-After', pollAdvice: '1-2 s', source: 'https://developers.tripo3d.ai/en/docs/rate-limits.md' },
  terms: {
    source: 'https://developers.tripo3d.ai/en/terms', lastUpdated: '2025-07-11', retrievedAt: '2026-09-28',
    facts: [
      'Paid users generally hold all rights in their Inputs and Outputs (use, modify, distribute, license, derive revenue), subject to law and the Agreement (§5.2).',
      'Free users: Tripo retains all rights in Inputs and Outputs (§5.2); commercial reliance requires a paid (credit) account.',
      'The Company will not use Inputs and Outputs as training data (§5.2).',
      'Outputs may not be used to create models or services that directly compete with Holymolly (§3.2).',
      'API keys must not be shared, sold or transferred (§2, §3.2).',
      'Outputs carry no warranty, may be inaccurate and are not guaranteed unique (§3.3).',
      'Tripo has no obligation to store Inputs or Outputs; outputs can expire (task status `expired`) - AiMo keeps its own managed copy.',
      'API credits are prepaid and non-refundable (§ fees).',
      'Disputes: HKIAC arbitration seated in Hong Kong.',
    ],
    unverified: [
      'Exact lifetime of output download URLs (not documented).',
      'Whether data.input.model_version is a contractual field (observed in real responses; absent from the documented response schema).',
      'Data residency / processing region of API requests.',
    ],
  },
});

export const TRIPO_ALLOWED_MODELS: readonly string[] = TRIPO_RECORD.model.allowed;
export interface TripoHttpRequest { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; body?: string | Uint8Array; signal: AbortSignal }
export interface TripoHttpResponse { status: number; headers: Record<string, string>; body: Uint8Array }
/** One HTTP exchange. It must not retry by itself: POST retries are decided here, after the provider refused. */
export type TripoTransport = (request: TripoHttpRequest) => Promise<TripoHttpResponse>;
/** Redacted record of one exchange (Authorization removed, signed URL query strings dropped). */
export interface TripoExchange { method: string; url: string; requestHeaders: Record<string, string>; requestBody?: Json; status: number; responseHeaders: Record<string, string>; responseBody: Json | string }
export interface TripoClientOptions {
  /** Read at call time from the service environment; never stored, logged or placed in errors. */
  apiKey: () => string | undefined;
  transport: TripoTransport;
  sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  baseUrl?: string;
  /** Hosts (exact or dot-suffix) allowed to serve model downloads. */
  downloadHosts?: string[];
  maxDownloadBytes?: number;
  /** Bounded retries of a POST the provider refused with 429 (the task was not created). */
  maxRateLimitRetries?: number;
  recorder?: (exchange: TripoExchange) => void;
}
export const TRIPO_DEFAULT_DOWNLOAD_HOSTS = ['tripo3d.ai', 'tripo3d.com'];

export class TripoApiError extends HybridError {
  constructor(code: string, readonly status: number, readonly providerCode: number | null, readonly retryAfterMs: number | null, detail?: string) { super(code, detail); this.name = 'TripoApiError'; }
}
const AUTH_CODES = [2, 1000, 1001];
/** Maps a Tripo HTTP/JSON error to a stable AiMo code. Provider messages are truncated; credentials never appear. */
export function mapTripoError(status: number, body: Json | string, headers: Record<string, string>): TripoApiError {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, Json> : {};
  const providerCode = typeof b.code === 'number' ? b.code : null, message = typeof b.message === 'string' ? redactCredentials(b.message.slice(0, 200)) : '';
  const retryAfter = Number(headers['retry-after']), reset = Number(headers['x-ratelimit-reset']);
  const retryAfterMs = Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter * 1000 : Number.isFinite(reset) && reset > 0 ? Math.max(1000, reset * 1000 - Date.now()) : null;
  const code = status === 401 || (providerCode !== null && AUTH_CODES.includes(providerCode)) ? 'tripo_auth_failed'
    : providerCode === 2010 || (status === 403 && /credit/i.test(message)) ? 'tripo_insufficient_credits'
    : status === 429 && providerCode === 2000 ? 'tripo_concurrency_limited'
    : status === 429 || providerCode === 1007 ? 'tripo_rate_limited'
    : providerCode === 2008 ? 'tripo_content_refused'
    : status === 404 || providerCode === 2001 ? 'tripo_task_not_found'
    : providerCode === 2015 ? 'tripo_version_deprecated'
    : providerCode === 2018 ? 'tripo_model_too_complex'
    : status === 403 ? 'tripo_forbidden'
    : status >= 500 ? 'tripo_server_error'
    : status >= 400 ? 'tripo_invalid_request' : 'tripo_unexpected_response';
  return new TripoApiError(code, status, providerCode, retryAfterMs, `http ${status}${providerCode !== null ? ' code ' + providerCode : ''}${message ? ': ' + message : ''}`);
}
/** Removes credential-shaped tokens (Tripo client ids appear in output URL paths; API keys start with tsk_). */
export const redactCredentials = (text: string) => text.replace(/tcli_[A-Za-z0-9]+/g, 'tcli_[redacted]').replace(/tsk_[A-Za-z0-9_\-]+/g, 'tsk_[redacted]');
const stripQuery = (url: string) => { try { const u = new URL(url); return redactCredentials(u.origin + u.pathname); } catch { return 'invalid-url'; } };
function redactBody(value: Json): Json {
  if (Array.isArray(value)) return value.map(redactBody);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === 'string' && /^https?:\/\//.test(v) ? stripQuery(v) : redactBody(v)]));
  return typeof value === 'string' ? redactCredentials(value) : value;
}
const RECORDED_HEADERS = /^(content-type|retry-after|x-ratelimit-.*|x-request-id)$/i;

export interface TripoTask {
  task_id: string; type?: string; status: string; progress?: number; error_code?: number; error_message?: string;
  output?: { model_url?: string; rendered_image_url?: string; generated_image_url?: string }; credits_consumed?: number; created_at?: string; completed_at?: string;
  /** Echo of the accepted request, including the served `model_version` (observed in real v3 responses). */
  input?: { model_version?: string; texture?: boolean; pbr?: boolean; face_limit?: number; auto_size?: boolean };
}

/** Minimal Tripo v3 client: submit, query, balance and scoped download. */
export class TripoClient {
  readonly baseUrl: string;
  private readonly hosts: string[];
  constructor(private readonly options: TripoClientOptions) {
    this.baseUrl = (options.baseUrl ?? TRIPO_RECORD.api.baseUrl).replace(/\/+$/, '');
    const base = new URL(this.baseUrl);
    requireThat(base.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(base.hostname), 'tripo_base_url_insecure');
    this.hosts = options.downloadHosts ?? TRIPO_DEFAULT_DOWNLOAD_HOSTS;
  }
  private key(): string {
    const key = this.options.apiKey();
    if (!nonempty(key)) throw new DefiniteFailure('tripo_credentials_missing', 'TRIPO_API_KEY is not configured for this service');
    return key.trim();
  }
  private async call(method: 'GET' | 'POST', path: string, body: Json | undefined, signal: AbortSignal, raw?: { body: Uint8Array; contentType: string; note: string }): Promise<Json> {
    const contentType = raw ? raw.contentType : body !== undefined ? 'application/json' : undefined;
    const url = this.baseUrl + path, headers: Record<string, string> = { authorization: 'Bearer ' + this.key(), accept: 'application/json', ...(contentType ? { 'content-type': contentType } : {}) };
    const response = await this.options.transport({ method, url, headers, ...(raw ? { body: raw.body } : body !== undefined ? { body: JSON.stringify(body) } : {}), signal });
    const text = new TextDecoder().decode(response.body);
    let parsed: Json | string; try { parsed = JSON.parse(text) as Json; } catch { parsed = text.slice(0, 200); }
    const kept = Object.fromEntries(Object.entries(response.headers).filter(([k]) => RECORDED_HEADERS.test(k)));
    this.options.recorder?.({ method, url: stripQuery(url), requestHeaders: { authorization: '[redacted]', ...(contentType ? { 'content-type': contentType.replace(/boundary=.*/, 'boundary=[generated]') } : {}) },
      ...(raw ? { requestBody: raw.note } : body !== undefined ? { requestBody: body } : {}), status: response.status, responseHeaders: kept, responseBody: typeof parsed === 'string' ? parsed : redactBody(parsed) });
    const lower = Object.fromEntries(Object.entries(response.headers).map(([k, v]) => [k.toLowerCase(), v]));
    if (response.status < 200 || response.status >= 300 || typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || parsed.code !== 0) throw mapTripoError(response.status, parsed, lower);
    return parsed.data ?? null;
  }
  /**
   * Creates one paid task. Only a 429 refusal (documented as "task not created") is retried, with bounded backoff.
   * Any other failure after the request left this process is an unknown outcome: never retried here.
   */
  async submit(path: '/generation/text-to-model' | '/generation/image-to-model', body: Json, signal: AbortSignal): Promise<string> {
    const retries = this.options.maxRateLimitRetries ?? 3;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      let data: Json;
      try { data = await this.call('POST', path, body, signal); }
      catch (error) {
        if (error instanceof TripoApiError && error.status === 429 && attempt < retries) { await this.options.sleep(Math.min(32_000, error.retryAfterMs ?? 1000 * 2 ** attempt), signal); continue; }
        // A definite refusal (4xx with a provider error body) created no task and charged nothing.
        if (error instanceof TripoApiError && error.status >= 400 && error.status < 500) throw new DefiniteFailure(error.code, error.message);
        if (error instanceof DefiniteFailure) throw error;
        signal.throwIfAborted();
        throw new HybridError('tripo_submission_outcome_unknown', error instanceof TripoApiError ? error.message : 'transport failure after the request was sent');
      }
      const taskId = object(data).task_id; requireThat(nonempty(taskId), 'generation_receipt_missing');
      return taskId;
    }
  }
  /**
   * Uploads an image (POST /files, multipart) and returns its file token. Not a billed task: any failure here happens
   * before the paid submission and is therefore a definite, charge-free failure.
   */
  async upload(bytes: Uint8Array, mediaType: string, signal: AbortSignal): Promise<string> {
    const boundary = 'aimo-' + Math.random().toString(36).slice(2) + Date.now().toString(36), ext = mediaType === 'image/png' ? 'png' : mediaType === 'image/webp' ? 'webp' : 'jpg';
    const head = new TextEncoder().encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="input.${ext}"\r\nContent-Type: ${mediaType}\r\n\r\n`), foot = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(head.length + bytes.length + foot.length); body.set(head); body.set(bytes, head.length); body.set(foot, head.length + bytes.length);
    let data: Json;
    try { data = await this.call('POST', '/files', undefined, signal, { body, contentType: 'multipart/form-data; boundary=' + boundary, note: `[multipart ${bytes.length} bytes ${mediaType}]` }); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof DefiniteFailure) throw error;
      throw new DefiniteFailure(error instanceof TripoApiError ? error.code : 'tripo_upload_failed', error instanceof HybridError ? error.message : 'transport failure');
    }
    const token = object(data).file_token; requireThat(nonempty(token), 'tripo_upload_failed'); return token;
  }
  sleep(milliseconds: number, signal: AbortSignal): Promise<void> { return this.options.sleep(milliseconds, signal); }
  async task(taskId: string, signal: AbortSignal): Promise<TripoTask> {
    const data = object(await this.call('GET', '/tasks/' + encodeURIComponent(taskId), undefined, signal)) as unknown as TripoTask;
    requireThat(data.task_id === taskId, 'generation_task_mismatch'); return data;
  }
  async balance(signal: AbortSignal): Promise<{ balance: number; frozen: number }> {
    const data = object(await this.call('GET', '/account/balance', undefined, signal));
    requireThat(typeof data.balance === 'number' && typeof data.frozen === 'number', 'tripo_unexpected_response');
    return { balance: data.balance, frozen: data.frozen };
  }
  /** Downloads a provider output without credentials, only from allowed hosts and within the size limit. */
  async download(url: string, signal: AbortSignal): Promise<Uint8Array> {
    let parsed: URL; try { parsed = new URL(url); } catch { throw new HybridError('generation_output_missing'); }
    const local = ['127.0.0.1', 'localhost'].includes(parsed.hostname) && new URL(this.baseUrl).hostname === parsed.hostname;
    requireThat(parsed.protocol === 'https:' || local, 'tripo_download_insecure');
    requireThat(local || this.hosts.some(h => parsed.hostname === h || parsed.hostname.endsWith('.' + h)), 'tripo_download_host_not_allowed', parsed.hostname);
    let response: TripoHttpResponse;
    try { response = await this.options.transport({ method: 'GET', url, headers: {}, signal }); }
    catch { signal.throwIfAborted(); throw new HybridError('tripo_download_failed', 'transport failure'); }
    this.options.recorder?.({ method: 'GET', url: stripQuery(url), requestHeaders: {}, status: response.status, responseHeaders: Object.fromEntries(Object.entries(response.headers).filter(([k]) => RECORDED_HEADERS.test(k))), responseBody: `[${response.body.byteLength} bytes]` });
    requireThat(response.status === 200, 'tripo_download_failed', 'http ' + response.status);
    requireThat(response.body.byteLength <= (this.options.maxDownloadBytes ?? 150 * 1024 * 1024), 'tripo_download_too_large');
    return response.body;
  }
}

/** A `fetch`-based transport with a per-request timeout; the caller injects `fetch` (no ambient dependency here). */
export function createFetchTransport(fetchImpl: typeof fetch, timeoutMs = 60_000): TripoTransport {
  return async request => {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);
    const response = await fetchImpl(request.url, { method: request.method, headers: request.headers, ...(request.body !== undefined ? { body: request.body as BodyInit } : {}), signal, redirect: 'follow' });
    const headers: Record<string, string> = {}; response.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    return { status: response.status, headers, body: new Uint8Array(await response.arrayBuffer()) };
  };
}

/** `autoSize` (real-world metres) is sent only when the frozen profile sets it; profiles of earlier jobs keep provider-normalized output. */
export interface TripoGenerationConfig {
  model: string; maxPolls: number; pollIntervalMs: number; maxPollIntervalMs: number; faceLimit?: number; autoSize?: boolean;
}
export interface TripoReceipt { provider: 'tripo'; taskId: string; model: string; apiVersion: 'v3'; mode?: 'text_to_model' | 'image_to_model' }
function tripoConfig(config: Json): TripoGenerationConfig {
  const c = object(config);
  requireThat(Object.keys(c).every(k => ['model', 'maxPolls', 'pollIntervalMs', 'maxPollIntervalMs', 'faceLimit', 'autoSize'].includes(k)), 'config_unsupported');
  requireThat(c.autoSize === undefined || typeof c.autoSize === 'boolean', 'config_unsupported');
  requireThat(typeof c.model === 'string' && TRIPO_ALLOWED_MODELS.includes(c.model), 'generation_model_must_be_pinned');
  requireThat(Number.isInteger(c.maxPolls) && Number(c.maxPolls) >= 1 && Number(c.maxPolls) <= 600, 'invalid_poll_budget');
  requireThat(Number.isInteger(c.pollIntervalMs) && Number(c.pollIntervalMs) >= 0 && Number.isInteger(c.maxPollIntervalMs) && Number(c.maxPollIntervalMs) >= Number(c.pollIntervalMs) && Number(c.maxPollIntervalMs) <= 60_000, 'invalid_poll_interval');
  const f = TRIPO_RECORD.request.faceLimit;
  requireThat(c.faceLimit === undefined || (Number.isInteger(c.faceLimit) && Number(c.faceLimit) >= f.min && Number(c.faceLimit) <= f.max), 'invalid_face_limit');
  return c as unknown as TripoGenerationConfig;
}
/** `faceLimit` in the input overrides the profile's for this job (it is part of the job identity). */
interface TripoInput { prompt?: string; negativePrompt?: string; modelSeed?: number; faceLimit?: number; frame: CoordinateFrame }
function tripoInput(payload: Json): TripoInput {
  const p = object(payload);
  requireThat(Object.keys(p).every(k => ['prompt', 'negativePrompt', 'modelSeed', 'faceLimit', 'frame'].includes(k)), 'generation_input_unsupported');
  const f = TRIPO_RECORD.request.faceLimit;
  requireThat(p.faceLimit === undefined || (Number.isInteger(p.faceLimit) && Number(p.faceLimit) >= f.min && Number(p.faceLimit) <= f.max), 'invalid_face_limit');
  requireThat(p.prompt === undefined || (typeof p.prompt === 'string' && p.prompt.trim().length > 0 && p.prompt.length <= TRIPO_RECORD.request.maxPromptChars), 'generation_prompt_invalid');
  requireThat(p.negativePrompt === undefined || (typeof p.negativePrompt === 'string' && p.negativePrompt.length <= TRIPO_RECORD.request.maxNegativePromptChars), 'generation_prompt_invalid');
  requireThat(p.modelSeed === undefined || (Number.isInteger(p.modelSeed) && Number(p.modelSeed) >= 0), 'generation_seed_invalid');
  validateFrame(p.frame as unknown as CoordinateFrame);
  return p as unknown as TripoInput;
}
export const TRIPO_MODULE_ID = 'tripo-generation';
export const TRIPO_MODULE_VERSION = '2';
/** Provider-neutral generation request: exactly one of a text prompt (no assets) or one image asset (no prompt). */
export const SHAPE_GENERATION_SCHEMA = 'shape-generation/v1';
export const TRIPO_IMAGE_MEDIA_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
function sniffImage(data: Uint8Array): string | null {
  if (data.length > 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length > 12 && String.fromCharCode(...data.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...data.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** Query/download/import only, bound to the original receipt: recovery never creates another paid task. */
export async function collectTripoResult(client: TripoClient, receipt: TripoReceipt, input: TripoInput, config: TripoGenerationConfig, context: Omit<ModuleContext, 'checkpoint'>, sourceRefs: string[] = []): Promise<ModuleOutput> {
  requireThat(receipt.provider === 'tripo' && nonempty(receipt.taskId) && receipt.model === config.model, 'generation_profile_mismatch');
  let interval = config.pollIntervalMs, lastError: HybridError | undefined;
  for (let poll = 0; poll < config.maxPolls; poll++) {
    context.signal.throwIfAborted();
    let task: TripoTask | undefined, wait = interval;
    try { task = await client.task(receipt.taskId, context.signal); lastError = undefined; }
    catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof TripoApiError && (error.code === 'tripo_auth_failed' || error.code === 'tripo_task_not_found')) throw new HybridError(error.code, error.message);
      lastError = error instanceof HybridError ? error : new HybridError('tripo_query_failed', 'transport failure');
      if (error instanceof TripoApiError && error.retryAfterMs !== null) wait = Math.max(interval, Math.min(60_000, error.retryAfterMs));
    }
    if (task) {
      requireThat(!task.type || !receipt.mode || task.type === receipt.mode, 'generation_task_mismatch', 'task type ' + String(task.type).slice(0, 40));
      if (task.status === 'success') return importTripoOutput(client, receipt, input, task, config, context, sourceRefs);
      if (task.status === 'failed') throw new DefiniteFailure('tripo_task_failed', `code ${task.error_code ?? 'none'}${task.error_message ? ': ' + redactCredentials(String(task.error_message).slice(0, 200)) : ''}`);
      if (task.status === 'banned') throw new DefiniteFailure('tripo_content_refused', 'task status banned');
      if (task.status === 'expired') throw new DefiniteFailure('tripo_output_expired', 'task output files are no longer available');
      if (task.status === 'cancelled') throw new DefiniteFailure('tripo_task_cancelled');
      requireThat(task.status === 'queued' || task.status === 'running', 'generation_status_unknown', String(task.status).slice(0, 40));
    }
    if (poll + 1 < config.maxPolls) { await client.sleep(wait, context.signal); interval = Math.min(config.maxPollIntervalMs, Math.max(1, Math.round(interval * 1.5))); }
  }
  throw new HybridError('generation_pending', lastError ? 'last query error ' + lastError.code : 'poll budget exhausted; the task keeps its receipt for reconciliation');
}

/** Bounding box of the imported (Z-up) mesh in the frame's unit: width along x, depth along y, height along z. */
export function importedBounds(mesh: MeshData): { min: number[]; max: number[]; size: [number, number, number] } {
  const round = (v: number) => Number(v.toFixed(4));
  if (!mesh.positions.length) return { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] };
  const b = bounds(meshPoints(mesh));
  return { min: b.min.map(round), max: b.max.map(round), size: [round(b.max[0] - b.min[0]), round(b.max[1] - b.min[1]), round(b.max[2] - b.min[2])] };
}

async function importTripoOutput(client: TripoClient, receipt: TripoReceipt, input: TripoInput, task: TripoTask, config: TripoGenerationConfig, context: Omit<ModuleContext, 'checkpoint'>, sourceRefs: string[]): Promise<ModuleOutput> {
  const url = task.output?.model_url; requireThat(typeof url === 'string', 'generation_output_missing');
  const glb = await client.download(url, context.signal); context.signal.throwIfAborted();
  const imported = readGltfMesh(glb), report = imported.report, mesh = weldVertices(imported.mesh);
  // The importer applies node transforms and the Y-up to Z-up swap only, never a normalization: with auto_size the
  // provider's metre estimate lands in the metre frame as-is, and its bounding box is reported for the person to check.
  const autoSize = config.autoSize === true, box = importedBounds(mesh);
  const source = 'tripo:' + receipt.taskId;
  const original = await context.assets.write(glb, { mediaType: 'model/gltf-binary', representation: 'mesh', frame: input.frame, sourceRefs: [...sourceRefs, source] }, context.signal);
  validateAsset(original);
  const neutral = await context.assets.write(encodeMesh(mesh), { mediaType: MESH_MEDIA_TYPE, representation: 'mesh', frame: input.frame, sourceRefs: [`${original.id}@${original.version}#${original.hash}`, source] }, context.signal);
  validateAsset(neutral);
  const served = typeof task.input?.model_version === 'string' ? task.input.model_version : null;
  return {
    schema: 'generated-mesh/v1', assets: [neutral, original], ...(served ? { observedModel: { provider: 'tripo', id: served } } : {}),
    payload: { provider: 'tripo', apiVersion: 'v3', taskId: receipt.taskId, taskType: task.type ?? null, mode: receipt.mode ?? 'text_to_model', requestedModel: receipt.model, servedModel: served,
      modelIdentity: served === null ? 'provider_not_reported' : served === receipt.model ? 'provider_reported_match' : 'provider_reported_mismatch',
      creditsConsumed: typeof task.credits_consumed === 'number' ? task.credits_consumed : null, createdAt: task.created_at ?? null, completedAt: task.completed_at ?? null,
      outputFormat: 'GLB', glbBytes: glb.byteLength, import: { ...report, weldedVertices: mesh.positions.length / 3 } as unknown as Json,
      autoSize, scale: autoSize ? 'provider_auto_size_estimate' : 'provider_normalized_caller_assumption', bounds: { unit: input.frame.unit, ...box } as unknown as Json, texture: false } as Json,
    diagnostics: ['geometry_not_parametric', 'scale_requires_verification', ...(autoSize ? ['scale_provider_estimate'] : []), 'provider_derivative_none', ...(served !== null && served !== receipt.model ? ['provider_model_mismatch'] : []), ...(report.skippedPrimitives.length ? ['non_triangle_primitives_skipped'] : [])],
  };
}
const assetKey = (a: { id: string; version: string; hash: string }) => `${a.id}@${a.version}#${a.hash}`;

/**
 * Real Tripo v3 generation (text-to-model or image-to-model) behind the `shape.generate` contract. Durable idempotency
 * comes from the job owner (`ModuleJobs`): the receipt is checkpointed right after the one paid POST and recovery
 * only queries. An image is uploaded (unbilled file token) immediately before the single paid submission.
 */
export function createTripoGenerationModule(client: TripoClient): ModelingModule {
  const manifest: ModuleManifest = { id: TRIPO_MODULE_ID, version: TRIPO_MODULE_VERSION, protocol: 'hybrid-module/v1', implementation: `tripo-api-v3/${TRIPO_RECORD.verifiedAt}`,
    capability: 'shape.generate', inputSchema: SHAPE_GENERATION_SCHEMA, outputSchema: 'generated-mesh/v1', representations: ['mesh'], units: ['m', 'cm', 'mm'],
    topologies: ['independent-parts'], derivatives: ['none'], resources: { kind: 'remote', maxConcurrent: 1 } };
  const imageOf = (assets: ModelingInput['assets']) => {
    requireThat(assets.length <= 1, 'generation_accepts_one_image');
    const image = assets[0]; if (!image) return undefined;
    requireThat(TRIPO_IMAGE_MEDIA_TYPES.includes(image.mediaType), 'generation_image_type_unsupported', image.mediaType);
    requireThat(image.bytes > 0 && image.bytes <= MAX_IMAGE_BYTES, 'generation_image_too_large');
    return image;
  };
  return { manifest,
    validateConfig: config => { tripoConfig(config); },
    validateInput: payload => { tripoInput(payload); },
    validateOutput: output => requireThat(output.assets.length === 2 && output.assets[0].mediaType === MESH_MEDIA_TYPE && output.assets[1].mediaType === 'model/gltf-binary', 'generation_output_invalid'),
    execute: async (input, config, context) => {
      const c = tripoConfig(config), p = tripoInput(input.payload), image = imageOf(input.assets); context.signal.throwIfAborted();
      requireThat(p.frame.unit === input.unit, 'generation_frame_unit_mismatch');
      const common = { model: c.model, texture: false, pbr: false, export_uv: false, ...(p.modelSeed !== undefined ? { model_seed: p.modelSeed } : {}), ...((p.faceLimit ?? c.faceLimit) !== undefined ? { face_limit: p.faceLimit ?? c.faceLimit } : {}),
        ...(c.autoSize !== undefined ? { auto_size: c.autoSize } : {}) };
      let mode: TripoReceipt['mode'], taskId: string;
      if (image) {
        // Tripo image-to-model takes no prompt: a prompt next to an image would silently be ignored, so it is refused.
        if (p.prompt !== undefined || p.negativePrompt !== undefined) throw new DefiniteFailure('generation_image_prompt_unsupported');
        const bytes = await context.assets.read(image, context.signal), sniffed = sniffImage(bytes);
        if (sniffed !== image.mediaType) throw new DefiniteFailure('generation_image_type_unsupported', 'content does not match ' + image.mediaType);
        const token = await client.upload(bytes, image.mediaType, context.signal);
        mode = 'image_to_model'; taskId = await client.submit('/generation/image-to-model', { input: token, ...common }, context.signal);
      } else {
        if (p.prompt === undefined) throw new DefiniteFailure('generation_prompt_invalid', 'a prompt or one image is required');
        mode = 'text_to_model'; taskId = await client.submit('/generation/text-to-model', { prompt: p.prompt, ...(p.negativePrompt ? { negative_prompt: p.negativePrompt } : {}), ...common }, context.signal);
      }
      const receipt: TripoReceipt = { provider: 'tripo', taskId, model: c.model, apiVersion: 'v3', mode };
      await context.checkpoint(receipt as unknown as Json);
      return collectTripoResult(client, receipt, p, c, context, image ? [assetKey(image)] : []);
    },
    recover: async (input, config, receipt, context) => {
      const r = object(receipt); requireThat(r.provider === 'tripo' && r.apiVersion === 'v3', 'generation_receipt_provider_mismatch');
      return collectTripoResult(client, r as unknown as TripoReceipt, tripoInput(input.payload), tripoConfig(config), context, input.assets.map(assetKey));
    },
  };
}

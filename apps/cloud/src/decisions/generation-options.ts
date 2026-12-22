// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { OrchestrationError, resolveWorkerModel, type ModelRef, type WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { workerTierPreset } from '../subagents/config.js';
import { digest } from '../store.js';

/**
 * `generation_options` decision gate (canvas 11.8 / hybrid 2.6, 2026-09-28 user decision).
 *
 * Before a canvas card is sent to the paid Tripo image-to-model call, the service fast-tier model looks at the source
 * image and the task context and returns one structured JSON decision: what the image shows (`subject`), which face
 * tier to ask for (`faceTier`), an optional real-world size hint in metres and a short reason. It follows the other
 * gates' rules: a bounded timeout (8 s by default, see `DEFAULT_GENERATION_GATE_SETTINGS`), an explicit fallback
 * (150 000 faces) with a reason code whenever the answer is late, missing, malformed or low-confidence, and never a
 * throw towards the caller. Unlike the Jev choice gates it needs an image-capable model, so it has its own port
 * (`createPiGenerationGatePort`) instead of widening `DecisionGateName` (whose consumers are shared and critical).
 *
 * Face tiers (recorded in TRIPO_RECORD.request.faceTiers): face count beyond the model's native detail only adds noise
 * and cost, and the downstream rebuild reads bounded views of the mesh, not its faces — 40k massing, 150k component,
 * 300k fine detail.
 */
export const GENERATION_OPTIONS_GATE = 'generation_options';
export const FACE_TIERS = [40_000, 150_000, 300_000] as const;
export type FaceTier = typeof FACE_TIERS[number];
export const FALLBACK_FACE_TIER: FaceTier = 150_000;
export const GENERATION_SUBJECTS = ['massing', 'component', 'fine_detail', 'other'] as const;
export type GenerationSubject = typeof GENERATION_SUBJECTS[number];
/** The tier each subject implies when the model names a subject but no usable tier. */
export const SUBJECT_TIER: Record<GenerationSubject, FaceTier> = { massing: 40_000, component: 150_000, fine_detail: 300_000, other: 150_000 };
export const GENERATION_REASON_LIMIT = 200;

export interface GenerationSizeHint { width: number; depth: number; height: number; confidence: number }
/** Task context the gate sees next to the image; every string is bounded before it leaves the service. */
export interface GenerationGateContext { cardTitle: string; mediaType: string; page?: number; areaTitle?: string; intent?: string; linkPurposes: string[] }
export interface GenerationGateImage { data: string; mimeType: string }
export interface GenerationGateInput { image: GenerationGateImage; context: GenerationGateContext }
export type GenerationGateFallbackReason = 'gate_unavailable' | 'gate_failed' | 'timeout' | 'invalid_answer' | 'low_confidence' | 'model_no_vision';
/** The model's raw text answer, or why the port could not ask (no configured fast model, no vision, …). */
export type GenerationGateAnswer = { text: string; model?: string } | { unavailable: GenerationGateFallbackReason };
export type GenerationGatePort = (input: GenerationGateInput, signal: AbortSignal) => Promise<GenerationGateAnswer | undefined>;
export interface GenerationGateSettings { timeoutMs: number; threshold: number }
/**
 * Reasoning the fast-tier gate calls ask for. Without it the call inherits the provider default (the preset's thinking
 * level is a session setting and never reaches `completeSimple`); a gate answers one small JSON object and needs none.
 * `minimal` is the lowest `ThinkingLevel`; Pi clamps it up to the lowest level the model accepts.
 */
export const GATE_REASONING = 'minimal' as const;
/**
 * The canvas popover waits for this gate, so its bound follows measured latency instead of the 1500 ms of the choice
 * gates: on 2026-09-29 the production fast tier (openai-codex/gpt-6-luna, minimal reasoning) answered a card image in
 * 3.5–3.9 s (3 calls) and every 1500 ms consultation had fallen back with `timeout`. 8 s is about twice the slowest
 * measured answer; the popover stays usable meanwhile (the person may pick a tier). A lower confidence bar than a
 * choice gate because the fallback tier is itself a safe middle. `AIMO_GENERATION_GATE_TIMEOUT_MS` overrides the bound.
 */
export const DEFAULT_GENERATION_GATE_SETTINGS: GenerationGateSettings = { timeoutMs: 8_000, threshold: 0.5 };
/**
 * Fallback reasons that say nothing about the input (the call was late, failed or was aborted): worth one more
 * consultation. `gate_unavailable` (no fast model or credentials configured) and the model's own answers are not.
 */
export const TRANSIENT_GATE_FALLBACKS: ReadonlySet<string> = new Set(['fallback:timeout', 'fallback:gate_failed', 'fallback:aborted']);
/** A positive whole number of milliseconds from the environment, bounded; anything else keeps the default. */
export function timeoutFromEnv(value: string | undefined, fallback: number, min = 500, max = 600_000): number {
  const parsed = value === undefined || !value.trim() ? NaN : Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(max, Math.max(min, parsed)) : fallback;
}
export const generationGateSettingsFromEnv = (env: NodeJS.ProcessEnv = process.env): GenerationGateSettings =>
  ({ ...DEFAULT_GENERATION_GATE_SETTINGS, timeoutMs: timeoutFromEnv(env.AIMO_GENERATION_GATE_TIMEOUT_MS, DEFAULT_GENERATION_GATE_SETTINGS.timeoutMs, 500, 60_000) });
export interface GenerationGateDecision {
  gate: typeof GENERATION_OPTIONS_GATE; subject: GenerationSubject; faceTier: FaceTier; sizeHint?: GenerationSizeHint;
  fallback: boolean; reason: string; model?: string; confidence?: number; latencyMs: number; at: string; inputDigest: string;
}

const CONTEXT_STRING_LIMIT = 2000;
const cut = (value: string | undefined, limit = CONTEXT_STRING_LIMIT): string | undefined => value === undefined ? undefined : value.length > limit ? value.slice(0, limit) : value;
/** Bounded copy of the context (titles 160, intent 2000 characters, at most 16 link purposes). */
export function boundGateContext(context: GenerationGateContext): GenerationGateContext {
  return { cardTitle: cut(context.cardTitle, 160)!, mediaType: context.mediaType, ...(context.page !== undefined ? { page: context.page } : {}),
    ...(context.areaTitle ? { areaTitle: cut(context.areaTitle, 160) } : {}), ...(context.intent?.trim() ? { intent: cut(context.intent.trim()) } : {}), linkPurposes: context.linkPurposes.slice(0, 16) };
}
/** Identity of one consultation: the image bytes and the bounded context. The same digest never asks the model twice. */
export function gateInputDigest(input: GenerationGateInput): string {
  return digest({ gate: GENERATION_OPTIONS_GATE, image: 'sha256:' + createHash('sha256').update(input.image.data).digest('hex'), mimeType: input.image.mimeType, context: boundGateContext(input.context) });
}

/** The prompt shape sent by the Pi port: a system instruction with the JSON contract and a user turn (context text + image). */
export function generationGatePrompt(context: GenerationGateContext): { system: string; user: string } {
  const c = boundGateContext(context);
  const system = [
    'You choose the options for a paid Tripo image-to-model call on an architectural design canvas. The image is the source card; the text is the task context.',
    'Answer with one JSON object only, no markdown, of the form:',
    '{"subject":"massing"|"component"|"fine_detail"|"other","faceTier":40000|150000|300000,"sizeHint":{"width":<m>,"depth":<m>,"height":<m>,"confidence":0..1}|null,"confidence":0..1,"reason":"<=200 characters"}',
    'subject: massing = a whole building, block or site volume; component = one element such as a facade piece, furniture, a product or a fitting; fine_detail = ornament or sculptural detail whose surface matters; other = unclear or none of these.',
    'faceTier: 40000 for massing, 150000 for a component, 300000 only for fine detail. More faces than the image shows in detail add noise and cost, so prefer the lower tier when unsure.',
    'sizeHint: your best estimate of the real-world bounding dimensions in metres (width, depth, height) with your confidence, or null when the scale cannot be judged.',
    'confidence: how sure you are of subject and faceTier together. reason: one short sentence.',
  ].join('\n');
  const lines = [`Card: ${c.cardTitle} (${c.mediaType}${c.page !== undefined ? `, page ${c.page}` : ''})`];
  if (c.areaTitle) lines.push(`Task area: ${c.areaTitle}`);
  if (c.intent) lines.push(`Current task intent: ${c.intent}`);
  if (c.linkPurposes.length) lines.push(`Confirmed links touching this card: ${c.linkPurposes.join(', ')}`);
  lines.push('Decide the generation options for this image.');
  return { system, user: lines.join('\n') };
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const tierOf = (value: unknown): FaceTier | undefined => FACE_TIERS.find(tier => tier === value || tier === Number(value));
export interface ParsedGenerationAnswer { subject: GenerationSubject; faceTier: FaceTier; sizeHint?: GenerationSizeHint; confidence: number | null; reason: string }
/**
 * Reads the model's answer. The JSON may be wrapped in prose or a code fence; the first balanced object is used. A
 * missing tier is derived from a valid subject; anything else that is required and invalid makes the answer unusable.
 */
export function parseGenerationAnswer(text: string): ParsedGenerationAnswer | undefined {
  const start = text.indexOf('{'); if (start < 0) return undefined;
  let parsed: unknown;
  for (let end = text.lastIndexOf('}'); end > start; end = text.lastIndexOf('}', end - 1)) {
    try { parsed = JSON.parse(text.slice(start, end + 1)); break; } catch { /* try a shorter candidate */ }
  }
  if (!isRecord(parsed)) return undefined;
  const subject = GENERATION_SUBJECTS.find(value => value === parsed.subject);
  if (!subject) return undefined;
  const faceTier = tierOf(parsed.faceTier) ?? (parsed.faceTier === undefined ? SUBJECT_TIER[subject] : undefined);
  if (!faceTier) return undefined;
  const confidence = finite(parsed.confidence) && parsed.confidence >= 0 && parsed.confidence <= 1 ? parsed.confidence : null;
  const hint = parsed.sizeHint;
  let sizeHint: GenerationSizeHint | undefined;
  if (isRecord(hint) && finite(hint.width) && finite(hint.depth) && finite(hint.height) && hint.width > 0 && hint.depth > 0 && hint.height > 0 && hint.width <= 100_000 && hint.depth <= 100_000 && hint.height <= 100_000) {
    const hintConfidence = finite(hint.confidence) && hint.confidence >= 0 && hint.confidence <= 1 ? hint.confidence : 0;
    sizeHint = { width: round(hint.width), depth: round(hint.depth), height: round(hint.height), confidence: hintConfidence };
  }
  const reason = typeof parsed.reason === 'string' && parsed.reason.trim() ? parsed.reason.trim().slice(0, GENERATION_REASON_LIMIT) : `model chose ${subject}`;
  return { subject, faceTier, ...(sizeHint ? { sizeHint } : {}), confidence, reason };
}
const round = (value: number): number => Math.round(value * 100) / 100;

/**
 * Consults the gate once with a bounded wait. Never throws: every failure is the fallback tier with a reason code
 * (`fallback:<reason>`), so the person is never blocked by the model. A late answer is discarded.
 */
export async function consultGenerationGate(port: GenerationGatePort | undefined, input: GenerationGateInput, settings: GenerationGateSettings = DEFAULT_GENERATION_GATE_SETTINGS): Promise<GenerationGateDecision> {
  const started = Date.now(), inputDigest = gateInputDigest(input);
  const done = (partial: Omit<GenerationGateDecision, 'gate' | 'latencyMs' | 'at' | 'inputDigest'>): GenerationGateDecision =>
    ({ gate: GENERATION_OPTIONS_GATE, ...partial, latencyMs: Date.now() - started, at: new Date().toISOString(), inputDigest });
  const fallback = (reason: GenerationGateFallbackReason, model?: string, confidence?: number | null): GenerationGateDecision =>
    done({ subject: 'other', faceTier: FALLBACK_FACE_TIER, fallback: true, reason: 'fallback:' + reason, ...(model ? { model } : {}), ...(confidence !== null && confidence !== undefined ? { confidence } : {}) });
  if (!port) return fallback('gate_unavailable');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      port(input, controller.signal),
      new Promise<'timeout'>(resolve => { timer = setTimeout(() => { resolve('timeout'); controller.abort(); }, settings.timeoutMs); timer.unref?.(); }),
    ]);
    if (answer === 'timeout') return fallback('timeout');
    if (!answer) return fallback('gate_unavailable');
    if ('unavailable' in answer) return fallback(answer.unavailable);
    const parsed = parseGenerationAnswer(answer.text);
    if (!parsed) return fallback('invalid_answer', answer.model);
    if (parsed.confidence === null || parsed.confidence < settings.threshold) return fallback('low_confidence', answer.model, parsed.confidence);
    return done({ subject: parsed.subject, faceTier: parsed.faceTier, ...(parsed.sizeHint ? { sizeHint: parsed.sizeHint } : {}), fallback: false, reason: parsed.reason, ...(answer.model ? { model: answer.model } : {}), confidence: parsed.confidence });
  } catch { return fallback('gate_failed'); }
  finally { if (timer) clearTimeout(timer); }
}

/** The fast-tier model of the worker policy: the `fast` tier preset (e.g. the "luna" preset in production), else the service fast model. */
export function resolveGateModel(policy: WorkerModelPolicy): ModelRef | undefined {
  const choice = workerTierPreset(policy, 'fast')?.model ?? policy.fastModel ?? policy.serviceFastModel;
  if (choice === undefined) return undefined;
  try { return resolveWorkerModel({ ...policy, lockedModel: undefined }, choice).model; }
  catch (error) { if (error instanceof OrchestrationError) return undefined; throw error; }
}
export interface PiGenerationGateOptions {
  /** The service's model runtime (Pi credentials); loaded lazily and shared, its first load may exceed the gate timeout (then: fallback, warm next time). */
  runtime: () => Promise<ModelRuntime>;
  policy: WorkerModelPolicy;
  maxOutputTokens?: number;
}
const IMAGE_APIS = ['openai-completions', 'openai-responses', 'azure-openai-responses', 'openai-codex-responses', 'anthropic-messages', 'google-generative-ai', 'google-vertex', 'bedrock-converse-stream'];
/**
 * Production port: one `completeSimple` call on the fast-tier model with the bounded image (the worker runner's
 * 1024 px / 2 MB rule) and the prompt above, at `GATE_REASONING`. A model without image input answers
 * `model_no_vision` without a call.
 */
export function createPiGenerationGatePort(options: PiGenerationGateOptions): GenerationGatePort {
  return async (input, signal) => {
    const ref = resolveGateModel(options.policy);
    if (!ref) return { unavailable: 'gate_unavailable' };
    const runtime = await options.runtime();
    signal.throwIfAborted();
    const model = runtime.getModel(ref.provider, ref.id);
    if (!model || !runtime.hasConfiguredAuth(ref.provider)) return { unavailable: 'gate_unavailable' };
    if (!model.input.includes('image') || !IMAGE_APIS.includes(model.api)) return { unavailable: 'model_no_vision' };
    const { resizeImage } = await import('@earendil-works/pi-coding-agent');
    const normalized = await resizeImage(Buffer.from(input.image.data, 'base64'), input.image.mimeType, { maxWidth: 1024, maxHeight: 1024, maxBytes: 2 * 1024 * 1024 });
    if (!normalized) return { unavailable: 'gate_failed' };
    signal.throwIfAborted();
    const prompt = generationGatePrompt(input.context);
    const message = await runtime.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }, { type: 'image', data: normalized.data, mimeType: normalized.mimeType }], timestamp: Date.now() }] },
      { signal, maxTokens: options.maxOutputTokens ?? 400, reasoning: GATE_REASONING });
    const text = message.content.filter((part): part is { type: 'text'; text: string } => part.type === 'text').map(part => part.text).join('\n');
    return { text, model: `${model.provider}/${model.id}` };
  };
}

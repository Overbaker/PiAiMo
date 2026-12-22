// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { OrchestrationError, resolveWorkerModel, type ModelRef, type WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { workerTierPreset } from '../subagents/config.js';
import { GATE_REASONING, timeoutFromEnv } from '../decisions/generation-options.js';
import { digest } from '../store.js';

/**
 * `experience_capture` gate (aimo-automatic-experience-libraries D1, 2026-09-28 user decision).
 *
 * When a run reaches its terminal phase the service fast-tier model reads bounded run facts (never transcripts, tool
 * output or images) and answers one JSON object listing what is worth remembering: what was asked, what worked, what
 * failed, reusable parameters or methods and host facts. Same rules as the other gates: a bounded wait, an explicit
 * fallback with a reason code whenever the answer is late, missing, malformed or low-confidence, and never a throw
 * towards the caller. The fallback here is "capture nothing". Unlike the other gates nobody waits for it: capture runs
 * after the run is terminal and committed, so its bound (`DEFAULT_EXPERIENCE_GATE_SETTINGS`) is generous. It has its own port type (`ExperienceGatePort`)
 * instead of widening `DecisionGateName`, whose consumers are shared and critical.
 */
export const EXPERIENCE_CAPTURE_GATE = 'experience_capture';
export const ENTRY_KINDS = ['asked', 'worked', 'failed', 'parameter', 'method', 'host_fact'] as const;
export type EntryKind = typeof ENTRY_KINDS[number];
export const MAX_ENTRIES = 6;
export const ENTRY_LIMITS = { key: 64, title: 160, summary: 600, detail: 4000, facts: 12, fact: 400 } as const;
/** Entries the model is less sure about than this are dropped; an answer with no remaining entry is a fallback. */
export const ENTRY_CONFIDENCE_THRESHOLD = 0.6;
/** Entries marked general at this confidence or above go to the account's shared library (D6). */
export const GENERAL_CONFIDENCE_THRESHOLD = 0.8;
const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{2,63}$/;

export interface CaptureExecutionFact { executionId: string; outcome: string; artifacts: number }
export interface CaptureHostFact { targetKind: string; scope?: string }
/** Bounded run facts the gate sees; every string is cut before it leaves the service. */
export interface CaptureContext {
  runId: string; projectId: string; intent: string; summary?: string; outcome: string;
  executions: CaptureExecutionFact[]; artifacts: string[]; host?: CaptureHostFact; workers: string[];
}
export interface CapturedEntry { key: string; kind: EntryKind; title: string; summary: string; detail?: string; facts: string[]; general: boolean; confidence: number }
export type CaptureFallbackReason = 'gate_unavailable' | 'gate_failed' | 'timeout' | 'invalid_answer' | 'low_confidence' | 'aborted';
export type ExperienceGateAnswer = { text: string; model?: string } | { unavailable: CaptureFallbackReason };
export type ExperienceGatePort = (input: CaptureContext, signal: AbortSignal) => Promise<ExperienceGateAnswer | undefined>;
export interface ExperienceGateSettings { timeoutMs: number; threshold: number }
/**
 * Capture is off the critical path (the run is already terminal and nothing waits for it), so its bound only guards
 * against a hung call. The 1500 ms it shared with the choice gates made every production capture fall back with
 * `timeout` (2026-09-28/29): the fast tier (openai-codex/gpt-6-luna, minimal reasoning) needs 5.9–7.8 s for a
 * capture-sized answer (3 calls, 2026-09-29). 45 s leaves a wide margin for slow provider moments.
 * `AIMO_EXPERIENCE_CAPTURE_TIMEOUT_MS` overrides it.
 */
export const DEFAULT_EXPERIENCE_GATE_SETTINGS: ExperienceGateSettings = { timeoutMs: 45_000, threshold: ENTRY_CONFIDENCE_THRESHOLD };
export const experienceGateSettingsFromEnv = (env: NodeJS.ProcessEnv = process.env): ExperienceGateSettings =>
  ({ ...DEFAULT_EXPERIENCE_GATE_SETTINGS, timeoutMs: timeoutFromEnv(env.AIMO_EXPERIENCE_CAPTURE_TIMEOUT_MS, DEFAULT_EXPERIENCE_GATE_SETTINGS.timeoutMs, 1_000, 600_000) });
export interface CaptureGateDecision {
  gate: typeof EXPERIENCE_CAPTURE_GATE; entries: CapturedEntry[]; fallback: boolean; reason: string; model?: string;
  /** Entries the model returned that were dropped: credential patterns, and shape or confidence failures. */
  rejectedSecrets: number; rejectedInvalid: number; latencyMs: number; at: string; inputDigest: string;
}

/** Credential shapes that must never reach the gate or a stored entry. */
const SECRET = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:api[_-]?key|passwd|password|secret|token)\s*[:=]\s*["']?[^\s,"']{4,}|\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{12,}))/i;
export const containsSecret = (text: string): boolean => SECRET.test(text);
export const redactSecrets = (text: string): string => text.replace(new RegExp(SECRET.source, 'gi'), '[redacted]');

const cut = (value: string, limit: number): string => value.length > limit ? value.slice(0, limit) : value;
const clean = (value: string | undefined, limit: number): string | undefined => { const text = value?.trim(); return text ? cut(redactSecrets(text), limit) : undefined; };
/** Bounded, redacted copy of the run facts (intent and summary 2000 characters, 16 executions and artifacts, 8 workers). */
export function boundCaptureContext(context: CaptureContext): CaptureContext {
  const summary = clean(context.summary, 2000);
  return {
    runId: context.runId, projectId: context.projectId, intent: clean(context.intent, 2000) ?? '', ...(summary ? { summary } : {}), outcome: cut(context.outcome, 32),
    executions: context.executions.slice(0, 16).map(e => ({ executionId: cut(e.executionId, 64), outcome: cut(e.outcome, 32), artifacts: Math.max(0, Math.min(999, Math.floor(e.artifacts))) })),
    artifacts: context.artifacts.slice(0, 16).map(name => clean(name, 160) ?? ''), ...(context.host ? { host: { targetKind: cut(context.host.targetKind, 64), ...(context.host.scope ? { scope: cut(context.host.scope, 64) } : {}) } } : {}),
    workers: context.workers.slice(0, 8).map(purpose => clean(purpose, 200) ?? ''),
  };
}
/** Identity of one consultation: the bounded facts. The same run facts never ask the model twice. */
export const captureInputDigest = (context: CaptureContext): string => digest({ gate: EXPERIENCE_CAPTURE_GATE, context: boundCaptureContext(context) });

/** The prompt the Pi port sends: a system instruction with the JSON contract and a user turn with the facts. */
export function captureGatePrompt(context: CaptureContext): { system: string; user: string } {
  const c = boundCaptureContext(context);
  const system = [
    'You distill reusable experience from one finished AiMo design task (architecture, Rhino/Grasshopper). You only see bounded facts of the run, never the transcript. Answer with one JSON object only, no markdown, of the form:',
    `{"entries":[{"key":"<stable-slug>","kind":"asked"|"worked"|"failed"|"parameter"|"method"|"host_fact","title":"<=${ENTRY_LIMITS.title} chars","summary":"<=${ENTRY_LIMITS.summary} chars","detail":"<=${ENTRY_LIMITS.detail} chars or omit","facts":["<=${ENTRY_LIMITS.fact} chars", ...],"general":true|false,"confidence":0..1}],"reason":"<=200 chars"}`,
    `At most ${MAX_ENTRIES} entries; an empty entries array is a valid answer when nothing is worth keeping. key: a stable lower-case slug (letters, digits, hyphens; 3-64 chars) naming the topic so a later run on the same topic replaces this entry.`,
    'kind: asked = what the person wanted and the constraints they gave; worked = an approach or result that succeeded; failed = an approach that failed and why; parameter = a reusable numeric or option value; method = a reusable procedure or tool sequence; host_fact = a fact about the Rhino/Grasshopper document, device or target.',
    'general: true only when the entry holds across projects (a method or parameter rule), false when it is about this project. confidence: how sure you are the entry is true and reusable.',
    'Never invent verification: if the facts show no execution, do not claim a result was verified. Never include credentials, tokens, keys or personal data.',
  ].join('\n');
  const lines = [`Intent: ${c.intent}`, `Outcome: ${c.outcome}`];
  if (c.summary) lines.push(`Completion summary: ${c.summary}`);
  if (c.executions.length) lines.push(`Host executions: ${c.executions.map(e => `${e.executionId.slice(0, 8)} ${e.outcome} (${e.artifacts} artifacts)`).join('; ')}`);
  if (c.artifacts.length) lines.push(`Artifacts: ${c.artifacts.join(', ')}`);
  if (c.host) lines.push(`Host target: ${c.host.targetKind}${c.host.scope ? ` / ${c.host.scope}` : ''}`);
  if (c.workers.length) lines.push(`Worker packages: ${c.workers.join('; ')}`);
  lines.push('List the experience worth keeping from this run.');
  return { system, user: lines.join('\n') };
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const text = (value: unknown, limit: number): string | undefined => typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined;
export interface ParsedCaptureAnswer { entries: CapturedEntry[]; rejectedSecrets: number; rejectedInvalid: number; reason: string }
/**
 * Reads the model's answer: the first balanced JSON object, wrapped in prose or a fence or not. Each entry is checked
 * against the contract; an entry that fails shape, key or confidence is dropped (counted as invalid), an entry that
 * carries a credential pattern is dropped (counted as a secret). A missing or non-array `entries` makes the answer unusable.
 */
export function parseCaptureAnswer(raw: string, threshold = ENTRY_CONFIDENCE_THRESHOLD): ParsedCaptureAnswer | undefined {
  const start = raw.indexOf('{'); if (start < 0) return undefined;
  let parsed: unknown;
  for (let end = raw.lastIndexOf('}'); end > start; end = raw.lastIndexOf('}', end - 1)) {
    try { parsed = JSON.parse(raw.slice(start, end + 1)); break; } catch { /* try a shorter candidate */ }
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return undefined;
  const entries: CapturedEntry[] = []; const keys = new Set<string>();
  let rejectedSecrets = 0, rejectedInvalid = 0;
  for (const item of parsed.entries.slice(0, MAX_ENTRIES * 2)) {
    if (!isRecord(item)) { rejectedInvalid++; continue; }
    const key = typeof item.key === 'string' ? item.key.trim().toLowerCase() : '';
    const kind = ENTRY_KINDS.find(value => value === item.kind);
    const title = text(item.title, ENTRY_LIMITS.title), summary = text(item.summary, ENTRY_LIMITS.summary), detail = text(item.detail, ENTRY_LIMITS.detail);
    const facts = Array.isArray(item.facts) ? item.facts.flatMap(fact => { const value = text(fact, ENTRY_LIMITS.fact); return value ? [value] : []; }).slice(0, ENTRY_LIMITS.facts) : [];
    const confidence = finite(item.confidence) && item.confidence >= 0 && item.confidence <= 1 ? item.confidence : null;
    if (!KEY_PATTERN.test(key) || !kind || !title || !summary || confidence === null || keys.has(key)) { rejectedInvalid++; continue; }
    if (confidence < threshold) { rejectedInvalid++; continue; }
    if ([title, summary, detail ?? '', ...facts].some(containsSecret)) { rejectedSecrets++; continue; }
    if (entries.length >= MAX_ENTRIES) { rejectedInvalid++; continue; }
    keys.add(key);
    entries.push({ key, kind, title, summary, ...(detail ? { detail } : {}), facts, general: item.general === true, confidence });
  }
  const reason = text(parsed.reason, 200) ?? (entries.length ? `${entries.length} entries` : 'nothing to keep');
  return { entries, rejectedSecrets, rejectedInvalid, reason };
}

/**
 * Consults the gate once with a bounded wait. Never throws: every failure is "capture nothing" with a reason code
 * (`fallback:<reason>`), so a run is never delayed or changed by the model. A late answer is discarded, and so is one
 * that arrives after `signal` (the service closing) aborted the consultation (`fallback:aborted`).
 */
export async function consultExperienceGate(port: ExperienceGatePort | undefined, input: CaptureContext, settings: ExperienceGateSettings = DEFAULT_EXPERIENCE_GATE_SETTINGS, signal?: AbortSignal): Promise<CaptureGateDecision> {
  const started = Date.now(), inputDigest = captureInputDigest(input);
  const done = (partial: Omit<CaptureGateDecision, 'gate' | 'latencyMs' | 'at' | 'inputDigest'>): CaptureGateDecision =>
    ({ gate: EXPERIENCE_CAPTURE_GATE, ...partial, latencyMs: Date.now() - started, at: new Date().toISOString(), inputDigest });
  const fallback = (reason: CaptureFallbackReason, model?: string, counts: { rejectedSecrets?: number; rejectedInvalid?: number } = {}): CaptureGateDecision =>
    done({ entries: [], fallback: true, reason: 'fallback:' + reason, ...(model ? { model } : {}), rejectedSecrets: counts.rejectedSecrets ?? 0, rejectedInvalid: counts.rejectedInvalid ?? 0 });
  if (!port) return fallback('gate_unavailable');
  if (signal?.aborted) return fallback('aborted');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined, onAbort: (() => void) | undefined;
  try {
    const answer = await Promise.race([
      port(boundCaptureContext(input), controller.signal),
      new Promise<'timeout'>(resolve => { timer = setTimeout(() => { resolve('timeout'); controller.abort(); }, settings.timeoutMs); timer.unref?.(); }),
      new Promise<'aborted'>(resolve => { if (!signal) return; onAbort = () => { resolve('aborted'); controller.abort(); }; signal.addEventListener('abort', onAbort, { once: true }); }),
    ]);
    if (answer === 'aborted' || signal?.aborted) return fallback('aborted');
    if (answer === 'timeout' || controller.signal.aborted) return fallback('timeout');
    if (!answer) return fallback('gate_unavailable');
    if ('unavailable' in answer) return fallback(answer.unavailable);
    const parsed = parseCaptureAnswer(answer.text, settings.threshold);
    if (!parsed) return fallback('invalid_answer', answer.model);
    if (!parsed.entries.length && (parsed.rejectedInvalid || parsed.rejectedSecrets)) return fallback('low_confidence', answer.model, parsed);
    return done({ entries: parsed.entries, fallback: false, reason: parsed.reason, ...(answer.model ? { model: answer.model } : {}), rejectedSecrets: parsed.rejectedSecrets, rejectedInvalid: parsed.rejectedInvalid });
  } catch { return fallback(signal?.aborted ? 'aborted' : 'gate_failed'); }
  finally { if (timer) clearTimeout(timer); if (onAbort) signal?.removeEventListener('abort', onAbort); }
}

/** The fast-tier model of the worker policy: the `fast` tier preset, else the service fast model (same rule as generation_options). */
export function resolveExperienceGateModel(policy: WorkerModelPolicy): ModelRef | undefined {
  const choice = workerTierPreset(policy, 'fast')?.model ?? policy.fastModel ?? policy.serviceFastModel;
  if (choice === undefined) return undefined;
  try { return resolveWorkerModel({ ...policy, lockedModel: undefined }, choice).model; }
  catch (error) { if (error instanceof OrchestrationError) return undefined; throw error; }
}
export interface PiExperienceGateOptions {
  /** The service's model runtime (Pi credentials); loaded lazily and shared. */
  runtime: () => Promise<ModelRuntime>;
  policy: WorkerModelPolicy;
  maxOutputTokens?: number;
}
/** Production port: one text-only `completeSimple` call on the fast-tier model with the bounded facts, at `GATE_REASONING` (not the preset's thinking level). */
export function createPiExperienceGatePort(options: PiExperienceGateOptions): ExperienceGatePort {
  return async (input, signal) => {
    const ref = resolveExperienceGateModel(options.policy);
    if (!ref) return { unavailable: 'gate_unavailable' };
    const runtime = await options.runtime();
    signal.throwIfAborted();
    const model = runtime.getModel(ref.provider, ref.id);
    if (!model || !runtime.hasConfiguredAuth(ref.provider)) return { unavailable: 'gate_unavailable' };
    const prompt = captureGatePrompt(input);
    const message = await runtime.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }], timestamp: Date.now() }] }, { signal, maxTokens: options.maxOutputTokens ?? 1200, reasoning: GATE_REASONING });
    const answer = message.content.filter((part): part is { type: 'text'; text: string } => part.type === 'text').map(part => part.text).join('\n');
    return { text: answer, model: `${model.provider}/${model.id}` };
  };
}

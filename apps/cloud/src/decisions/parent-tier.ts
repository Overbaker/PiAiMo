// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { WorkerModelPolicy } from '@aimo/agent-orchestrator';
import { resolveGateModel } from './generation-options.js';
import { digest } from '../store.js';

/**
 * `parent_tier` decision gate (harness-orchestration 9.x, 2026-09-28 user decision "简单任务统一用 luna medium").
 *
 * Before a run's parent session opens, the service fast-tier model reads the bounded request and answers whether the
 * whole run is simple (a status check, a question about existing state or results, a short explanation) or needs the
 * strong parent. Simple runs open on the fast model at `medium` thinking; any generation-scale call escalates the same
 * session to the strong model before it runs. Like the other gates: bounded timeout, explicit fallback to the strong
 * parent with a reason code, never a throw. It has its own port instead of widening `DecisionGateName`.
 */
export const PARENT_TIER_GATE = 'parent_tier';
export const FAST_PARENT_THINKING = 'medium';
export type ParentTier = 'fast' | 'strong';
export type ParentTierFallbackReason = 'gate_unavailable' | 'gate_failed' | 'timeout' | 'invalid_answer' | 'low_confidence';
export interface ParentTierInput { intent: string; attachments: number; continuation: boolean }
export type ParentTierAnswer = { text: string; model?: string } | { unavailable: ParentTierFallbackReason };
export type ParentTierPort = (input: ParentTierInput, signal: AbortSignal) => Promise<ParentTierAnswer | undefined>;
export interface ParentTierDecision { gate: typeof PARENT_TIER_GATE; tier: ParentTier; fallback: boolean; reason: string; model?: string; confidence?: number; latencyMs: number; at: string; inputDigest: string }
/**
 * A wrong "simple" costs quality, a wrong "strong" only time: the bar is higher than the other gates'. The timeout is
 * longer than the choice gates' 1500 ms: in production (run 0fb9f55b, 2026-09-28) a real fast-tier answer arrived after
 * the deadline, so the gate fell back every time and the fast tier never opened. Against a parent turn of 5–17 s,
 * waiting up to 4 s once per run is still a clear saving when the answer is `fast`.
 */
export const DEFAULT_PARENT_TIER_SETTINGS = { timeoutMs: 4_000, threshold: 0.8 };
const INTENT_LIMIT = 1000;

/**
 * Runs decided without asking: a continuation carries its chain's work, attachments are material to work on, and a
 * long request is not a quick check. These always keep the strong parent.
 */
export function strongWithoutGate(input: ParentTierInput): string | undefined {
  if (input.continuation) return 'continuation';
  if (input.attachments > 0) return 'attachments';
  if (input.intent.trim().length > 200) return 'long_request';
  return undefined;
}

export function parentTierPrompt(input: ParentTierInput): { system: string; user: string } {
  const system = [
    'You route one request on an architectural design assistant (Rhino/Grasshopper through AiMo) to a parent model tier.',
    'Answer with one JSON object only, no markdown: {"tier":"fast"|"strong","confidence":0..1,"reason":"<=120 characters"}',
    'fast: the whole request is a status check (is Rhino connected, which documents are open), a question about the current state, earlier messages or existing results, or a short explanation, and needs no modeling, geometry edit, code, parameter program, file export or multi-step work.',
    'strong: anything that creates or edits geometry or documents, writes code, reconstructs from references, plans or reviews design, or is unclear. When unsure answer strong.',
  ].join('\n');
  return { system, user: `Request: ${input.intent.trim().slice(0, INTENT_LIMIT)}` };
}

export function parseParentTierAnswer(text: string): { tier: ParentTier; confidence: number | null; reason: string } | undefined {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text.slice(start, end + 1)); } catch { return undefined; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const value = parsed as Record<string, unknown>;
  if (value.tier !== 'fast' && value.tier !== 'strong') return undefined;
  const confidence = typeof value.confidence === 'number' && value.confidence >= 0 && value.confidence <= 1 ? value.confidence : null;
  const reason = typeof value.reason === 'string' && value.reason.trim() ? value.reason.trim().slice(0, 120) : `model chose ${value.tier}`;
  return { tier: value.tier, confidence, reason };
}

/** One bounded consultation. Every failure keeps the strong parent (`fallback:<reason>`); a late answer is discarded. */
/** How a late answer finally ended, observed after the decision was already taken (diagnostics only; never used). */
export interface ParentTierLate { latencyMs: number; outcome: 'answered' | 'unavailable' | 'failed'; detail?: string }
export async function consultParentTier(port: ParentTierPort | undefined, input: ParentTierInput, settings = DEFAULT_PARENT_TIER_SETTINGS, onLate?: (late: ParentTierLate) => void): Promise<ParentTierDecision> {
  const started = Date.now(), inputDigest = digest({ gate: PARENT_TIER_GATE, ...input, intent: input.intent.trim().slice(0, INTENT_LIMIT) });
  const done = (partial: Omit<ParentTierDecision, 'gate' | 'latencyMs' | 'at' | 'inputDigest'>): ParentTierDecision => ({ gate: PARENT_TIER_GATE, ...partial, latencyMs: Date.now() - started, at: new Date().toISOString(), inputDigest });
  const strong = (reason: string, model?: string, confidence?: number | null) => done({ tier: 'strong', fallback: true, reason, ...(model ? { model } : {}), ...(confidence !== null && confidence !== undefined ? { confidence } : {}) });
  const fixed = strongWithoutGate(input);
  if (fixed) return done({ tier: 'strong', fallback: false, reason: 'rule:' + fixed });
  if (!port) return strong('fallback:gate_unavailable');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const asked = port(input, controller.signal);
    // With a late-answer observer the call is left to finish so its real latency is known; without one it is aborted.
    const answer = await Promise.race([asked, new Promise<'timeout'>(resolve => { timer = setTimeout(() => { resolve('timeout'); if (!onLate) controller.abort(); }, settings.timeoutMs); timer.unref?.(); })]);
    if (answer === 'timeout') {
      if (onLate) asked.then(value => onLate({ latencyMs: Date.now() - started, outcome: value && !('unavailable' in value) ? 'answered' : 'unavailable', ...(value && 'unavailable' in value ? { detail: value.unavailable } : value ? { detail: value.text.slice(0, 200) } : {}) }),
        error => onLate({ latencyMs: Date.now() - started, outcome: 'failed', detail: String(error instanceof Error ? error.message : error).slice(0, 200) })).catch(() => undefined);
      return strong('fallback:timeout');
    }
    if (!answer) return strong('fallback:gate_unavailable');
    if ('unavailable' in answer) return strong('fallback:' + answer.unavailable);
    const parsed = parseParentTierAnswer(answer.text);
    if (!parsed) return strong('fallback:invalid_answer', answer.model);
    if (parsed.tier === 'fast' && (parsed.confidence === null || parsed.confidence < settings.threshold)) return strong('fallback:low_confidence', answer.model, parsed.confidence);
    return done({ tier: parsed.tier, fallback: false, reason: parsed.reason, ...(answer.model ? { model: answer.model } : {}), ...(parsed.confidence !== null ? { confidence: parsed.confidence } : {}) });
  } catch { return strong('fallback:gate_failed'); }
  finally { if (timer) clearTimeout(timer); }
}

/** Production port: one short `completeSimple` call on the fast-tier model, text only. */
export function createPiParentTierPort(options: { runtime: () => Promise<ModelRuntime>; policy: WorkerModelPolicy }): ParentTierPort {
  return async (input, signal) => {
    const ref = resolveGateModel(options.policy);
    if (!ref) return { unavailable: 'gate_unavailable' };
    const runtime = await options.runtime();
    signal.throwIfAborted();
    const model = runtime.getModel(ref.provider, ref.id);
    if (!model || !runtime.hasConfiguredAuth(ref.provider)) return { unavailable: 'gate_unavailable' };
    const prompt = parentTierPrompt(input);
    const message = await runtime.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }], timestamp: Date.now() }] }, { signal, maxTokens: 400, reasoning: 'low' });
    const text = message.content.filter((part): part is { type: 'text'; text: string } => part.type === 'text').map(part => part.text).join('\n');
    return { text, model: `${model.provider}/${model.id}` };
  };
}

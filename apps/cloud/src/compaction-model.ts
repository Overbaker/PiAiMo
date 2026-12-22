// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Parent compaction on a configured fast model (aimo-run-latency-economy D1–D5).
 *
 * Pi summarizes a compaction with the parent's own model and thinking level, which made two parent compactions
 * cost nine minutes in run 052c6fdf. The parent session's `session_before_compact` hook instead calls Pi's exported
 * `compact()` with `AIMO_COMPACTION_MODEL` at `AIMO_COMPACTION_THINKING`. Any recoverable failure returns `undefined`
 * so Pi's default compaction (parent model) runs exactly once; a cancelled parent returns `{ cancel: true }` and no
 * further request is started. The parent session's model and thinking level are never touched.
 */
import { streamSimple } from '@earendil-works/pi-ai/compat';
import type { CompactionResult, ModelRuntime, SessionBeforeCompactEvent, SessionEntry, compact as piCompact, estimateTokens as piEstimateTokens } from '@earendil-works/pi-coding-agent';

export const COMPACTION_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type CompactionThinkingLevel = typeof COMPACTION_THINKING_LEVELS[number];
export interface CompactionModelConfig { provider: string; model: string; thinkingLevel: CompactionThinkingLevel }
/** `disabled`: `AIMO_COMPACTION_MODEL=parent`, Pi's default compaction on the parent model. */
export type CompactionSetting = CompactionModelConfig | 'parent';
export const DEFAULT_COMPACTION_MODEL = 'openai-codex/gpt-6-luna';
export const DEFAULT_COMPACTION_THINKING: CompactionThinkingLevel = 'medium';
/** The summary request itself needs room: Pi caps its output at 0.8 × reserveTokens (16384). */
export const COMPACTION_HEADROOM_TOKENS = 16_384;
export const COMPACTION_TIMEOUT_MS = 180_000;

/**
 * D4. Pure: the model is split at the first `/` into provider and model id; `parent` disables the override; an
 * invalid value yields the default together with one warning per variable.
 */
export function parseCompactionConfig(env: Record<string, string | undefined>): { setting: CompactionSetting; warnings: string[] } {
  const warnings: string[] = [];
  const split = (value: string) => { const at = value.indexOf('/'); return { provider: value.slice(0, at).trim(), model: value.slice(at + 1).trim() }; };
  const rawModel = env.AIMO_COMPACTION_MODEL?.trim();
  const rawThinking = env.AIMO_COMPACTION_THINKING?.trim();
  let thinkingLevel = DEFAULT_COMPACTION_THINKING;
  if (rawThinking) {
    if ((COMPACTION_THINKING_LEVELS as readonly string[]).includes(rawThinking)) thinkingLevel = rawThinking as CompactionThinkingLevel;
    else warnings.push(`AIMO_COMPACTION_THINKING must be one of ${COMPACTION_THINKING_LEVELS.join(', ')}; using ${DEFAULT_COMPACTION_THINKING}.`);
  }
  if (rawModel === 'parent') return { setting: 'parent', warnings };
  let target = split(DEFAULT_COMPACTION_MODEL);
  if (rawModel) {
    const parsed = split(rawModel);
    if (rawModel.includes('/') && parsed.provider && parsed.model) target = parsed;
    else warnings.push(`AIMO_COMPACTION_MODEL must be <provider>/<model> or parent; using ${DEFAULT_COMPACTION_MODEL}.`);
  }
  return { setting: { ...target, thinkingLevel }, warnings };
}

type Preparation = SessionBeforeCompactEvent['preparation'];
export type CompactionHookResult = { cancel?: boolean; compaction?: CompactionResult } | undefined;
export type CompactionFallbackReason = 'model_unavailable' | 'no_credentials' | 'over_capacity' | 'error' | 'timeout';
/** One summarization model call (or the default compaction that replaced a fast one), separate from parent turns. */
export interface CompactionObservation {
  kind: 'compaction'; reason: SessionBeforeCompactEvent['reason']; provider?: string; model?: string; effort?: string; startedAt: string; durationMs: number;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number };
  /** True when the configured fast model was not used for this compaction. */
  fallback: boolean; fallbackReason?: CompactionFallbackReason;
  outcome: 'succeeded' | 'failed' | 'cancelled';
}

const isAimoDetails = (details: unknown): details is { aimo: 1; readFiles?: unknown; modifiedFiles?: unknown } => !!details && typeof details === 'object' && (details as { aimo?: unknown }).aimo === 1;
/**
 * D5. Pi collects file history only from the immediately preceding compaction and only when it was not produced by a
 * hook. The history of every AiMo compaction on the branch is carried into this preparation, which both the fast
 * summary and Pi's default fallback read.
 */
export function mergeAimoFileHistory(preparation: Preparation, branchEntries: readonly SessionEntry[]): void {
  for (const entry of branchEntries) {
    if (entry.type !== 'compaction' || !isAimoDetails(entry.details)) continue;
    const { readFiles, modifiedFiles } = entry.details;
    if (Array.isArray(readFiles)) for (const file of readFiles) if (typeof file === 'string') preparation.fileOps.read.add(file);
    if (Array.isArray(modifiedFiles)) for (const file of modifiedFiles) if (typeof file === 'string') preparation.fileOps.edited.add(file);
  }
}

/** Conservative size of what the summary request carries (Pi's own chars/4 estimate). */
export function estimatePreparationTokens(preparation: Preparation, estimateTokens: typeof piEstimateTokens): number {
  let tokens = Math.ceil((preparation.previousSummary?.length ?? 0) / 4);
  for (const message of [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages]) tokens += estimateTokens(message);
  return tokens;
}

type StreamFn = NonNullable<Parameters<typeof piCompact>[7]>;
export interface CompactionHookDependencies {
  setting: CompactionSetting;
  runtime: Pick<ModelRuntime, 'getModel' | 'getAuth'>;
  compact: typeof piCompact;
  estimateTokens: typeof piEstimateTokens;
  /** The session's provider stream, resolved when the hook runs (the session is created after the extension). */
  streamFn?: () => StreamFn | undefined;
  /** The parent's model and thinking level at compaction time, for the default compaction's observation. */
  parent: () => { provider?: string; model?: string; effort?: string };
  observe(observation: CompactionObservation): void;
  timeoutMs?: number;
  now?: () => number;
}

/**
 * The `session_before_compact`, `session_compact` and `session_compact_failed` handlers of the parent session.
 * Dedicated streams observe each summary request, including a split summary whose later request fails.
 * Completion events close the fallback state; aggregate usage is used only when no stream was observed.
 */
export function createCompactionHooks(deps: CompactionHookDependencies) {
  const clock = deps.now ?? (() => performance.now());
  const timeoutMs = deps.timeoutMs ?? COMPACTION_TIMEOUT_MS;
  let pendingDefault: { startedAt: number; startedIso: string; reason: SessionBeforeCompactEvent['reason']; fallbackReason?: CompactionFallbackReason; calls: number } | undefined;
  const observe = (observation: CompactionObservation) => { try { deps.observe(observation); } catch { /* Observations are not authoritative. */ } };
  const handoff = (reason: SessionBeforeCompactEvent['reason'], fallbackReason?: CompactionFallbackReason): undefined => {
    pendingDefault = { calls: 0, startedAt: clock(), startedIso: new Date().toISOString(), reason, ...(fallbackReason ? { fallbackReason } : {}) };
    return undefined;
  };
  const observedStream = (source: StreamFn, record: (value: Pick<CompactionObservation, 'startedAt' | 'durationMs' | 'usage' | 'outcome'>) => void): StreamFn => async (model, context, options) => {
    const started = clock(), startedAt = new Date().toISOString();
    try {
      const stream = await source(model, context, options);
      const result = stream.result.bind(stream);
      let observed: ReturnType<typeof result> | undefined;
      stream.result = () => observed ??= result().then(message => {
        record({ startedAt, durationMs: message.durationMs ?? clock() - started, usage: usage(message.usage), outcome: message.stopReason === 'aborted' ? 'cancelled' : message.stopReason === 'error' ? 'failed' : 'succeeded' });
        return message;
      }, error => { record({ startedAt, durationMs: clock() - started, outcome: 'failed' }); throw error; });
      return stream;
    } catch (error) { record({ startedAt, durationMs: clock() - started, outcome: 'failed' }); throw error; }
  };
  const beforeCompact = async (event: SessionBeforeCompactEvent): Promise<CompactionHookResult> => {
    pendingDefault = undefined;
    mergeAimoFileHistory(event.preparation, event.branchEntries);
    if (event.signal.aborted) return { cancel: true };
    const setting = deps.setting;
    if (setting === 'parent') return handoff(event.reason);
    const model = deps.runtime.getModel(setting.provider, setting.model);
    if (!model) return handoff(event.reason, 'model_unavailable');
    const controller = new AbortController();
    const forward = () => controller.abort(event.signal.reason);
    event.signal.addEventListener('abort', forward, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const started = clock(), startedAt = new Date().toISOString();
    let callsObserved = 0, attemptOpen = true;
    const attempt = { reason: event.reason, provider: setting.provider, model: setting.model, effort: setting.thinkingLevel, startedAt };
    try {
      // A provider that ignores the signal still cannot hold the compaction past the timeout or a cancellation.
      const stopped = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { timedOut = true; controller.abort(new Error('compaction_timeout')); reject(new Error('compaction_timeout')); }, timeoutMs);
        (timer as { unref?(): void }).unref?.();
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? new Error('aborted')), { once: true });
      });
      let auth: Awaited<ReturnType<ModelRuntime['getAuth']>>;
      try { auth = await Promise.race([deps.runtime.getAuth(model), stopped]); }
      catch (error) { if (controller.signal.aborted) throw error; return handoff(event.reason, 'no_credentials'); }
      if (event.signal.aborted) return { cancel: true };
      if (!auth || !auth.auth.apiKey && !auth.auth.headers) return handoff(event.reason, 'no_credentials');
      if (estimatePreparationTokens(event.preparation, deps.estimateTokens) > model.contextWindow - COMPACTION_HEADROOM_TOKENS) return handoff(event.reason, 'over_capacity');
      const requestModel = auth.auth.baseUrl ? { ...model, baseUrl: auth.auth.baseUrl } : model;
      const headers = auth.auth.headers ? Object.fromEntries(Object.entries(auth.auth.headers).filter((entry): entry is [string, string] => entry[1] !== null && entry[1] !== undefined)) : undefined;
      const stream = observedStream(deps.streamFn?.() ?? streamSimple, observation => {
        if (!attemptOpen) return;
        callsObserved++;
        observe({ kind: 'compaction', ...attempt, ...observation, fallback: observation.outcome === 'failed',
          ...(observation.outcome === 'failed' ? { fallbackReason: timedOut ? 'timeout' as const : 'error' as const } : {}) });
      });
      const result = await Promise.race([deps.compact(event.preparation, requestModel, auth.auth.apiKey, headers, event.customInstructions, controller.signal, setting.thinkingLevel, stream, auth.env), stopped]);
      if (event.signal.aborted) return { cancel: true };

      return { compaction: { ...result, details: { ...(result.details && typeof result.details === 'object' ? result.details : {}), aimo: 1 } } };
    } catch {
      if (event.signal.aborted) {
        if (!callsObserved) observe({ kind: 'compaction', ...attempt, durationMs: clock() - started, fallback: false, outcome: 'cancelled' });
        return { cancel: true };
      }
      const fallbackReason = timedOut ? 'timeout' : 'error';
      if (!callsObserved) observe({ kind: 'compaction', ...attempt, durationMs: clock() - started, fallback: true, fallbackReason, outcome: 'failed' });
      return handoff(event.reason, fallbackReason);
    } finally {
      attemptOpen = false;
      clearTimeout(timer);
      event.signal.removeEventListener('abort', forward);
    }
  };
  const defaultObservation = (outcome: CompactionObservation['outcome'], entryUsage?: unknown): void => {
    const pending = pendingDefault; pendingDefault = undefined;
    if (!pending || pending.calls) return;
    const parent = deps.parent();
    observe({ kind: 'compaction', reason: pending.reason, ...parent, startedAt: pending.startedIso, durationMs: clock() - pending.startedAt, ...(entryUsage ? { usage: usage(entryUsage) } : {}),
      fallback: deps.setting !== 'parent', ...(pending.fallbackReason ? { fallbackReason: pending.fallbackReason } : {}), outcome });
  };
  return {
    beforeCompact,
    isDefaultCompacting: () => pendingDefault !== undefined,
    defaultStream: (source: StreamFn): StreamFn => observedStream(source, observation => {
      const pending = pendingDefault;
      if (!pending) return;
      pending.calls++;
      observe({ kind: 'compaction', reason: pending.reason, ...deps.parent(), ...observation, fallback: deps.setting !== 'parent',
        ...(pending.fallbackReason ? { fallbackReason: pending.fallbackReason } : {}) });
    }),
    compacted: (event: { compactionEntry: { usage?: unknown }; fromExtension: boolean }) => { if (event.fromExtension) pendingDefault = undefined; else defaultObservation('succeeded', event.compactionEntry.usage); },
    compactionFailed: (event: { aborted: boolean; fromExtension: boolean }) => { if (event.fromExtension) pendingDefault = undefined; else defaultObservation(event.aborted ? 'cancelled' : 'failed'); },
  };
}

function usage(value: unknown): CompactionObservation['usage'] {
  const u = value as Partial<Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'totalTokens', unknown>> | undefined;
  if (!u || typeof u !== 'object') return undefined;
  const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0;
  return { input: n(u.input), output: n(u.output), cacheRead: n(u.cacheRead), cacheWrite: n(u.cacheWrite), totalTokens: n(u.totalTokens) };
}

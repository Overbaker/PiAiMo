// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { validateToolArguments, type JsonObject as PiJsonObject } from '@earendil-works/pi-ai';
/** Internal observations only: no prompts, arguments, account data or reasoning text. */
export type TimingPhase = 'model' | 'firstText' | 'discovery' | 'executionWait' | 'inputWait' | 'reconciliation';
/**
 * Output shape of a parent turn. A decision selects, orders, accepts or transitions existing work;
 * a generation emits new content that becomes an artifact, a program or a worker instruction.
 * Derived from the tool name alone so the same call sequence classifies identically across releases,
 * whatever the tool guidance said at the time.
 */
export type TurnRole = 'decision' | 'generation';
const GENERATION_TOOLS = new Set(['aimo_create_code', 'aimo_create_program', 'aimo_create_visual', 'aimo_run_code']);
export function toolRole(name: string): TurnRole { return GENERATION_TOOLS.has(name) ? 'generation' : 'decision'; }
export function isGenerationTool(name: string): boolean { return GENERATION_TOOLS.has(name); }
export interface RouteSpan { kind:'route'; id:string; parentId?:string; requestId?:string; phase:'surface'|'discovery'|'executionWait'|'reconciliation'; trigger:string; startedAt:string; durationMs:number; targetKey?:string; deviceId?:string; epoch?:string; catalogHash?:string; reuse?:'remote'|'catalog'|'coalesced'|'surface'; reason?:string; ageMs?:number; executionId?:string; status?:string; }
export type PiDiagnostic = (
  | RouteSpan
  | import('./task-trace.js').TaskStageSpan
  | {kind:'request_start';requestId:string;startedAt:string}
  | {kind:'request_missing';requestId:string;reason:'unsupported'|'observation_failed'}
  | import('./request-fingerprint.js').RequestFingerprint
  | { kind: 'model'; requestId?:string; startedAt?:string; durationMs: number; firstTextMs?: number; inputTokens: number; cacheReadTokens?: number; outputTokens: number; reasoningTokens?: number; provider?: string; model?: string; stopReason?: string; failureKind?: import('./workflow-recovery.js').ModelFailureKind }
  | import('./compaction-model.js').CompactionObservation
  | { kind: 'tool'; toolCallId?:string; requestId?:string; startedAt?:string; name: string; durationMs: number; isError: boolean; source: 'sdk' | 'cloud'; code?: string; category?: string; role?: TurnRole; outputTokens?: number }) & { task?: import('@aimo/contracts').TaskTraceContext };
export interface RunMetrics {
  requests?: import('./request-fingerprint.js').RequestFingerprint[];
  requestCoverage?: { expected:number; observed:number; dropped:number; unsupported:number; failed:number };
  trace?: { events: PiDiagnostic[]; dropped:number };
  /** Durable only: the parent assistant entry whose tool results follow, used as their request identity. */
  durableRequestId?: string;
  modelTurns: number;
  invalidToolCalls: number;
  schemaRejections?: number;
  /** Persisted logical receipts survive projection restarts; metrics are scoped to one run. */
  rejectedCalls?: Record<string, { invalid: boolean; schema: boolean }>;
  firstEffectiveToolMs?: number;
  timings?: Partial<Record<TimingPhase, { count: number; totalMs: number; maxMs: number }>>;
  tools?: Record<string, { calls: number; errors: number; sdkRejections: number; totalMs: number }>;
  tokens?: { input: number; output: number; reasoning: number; cacheRead: number };
  /**
   * Cache effectiveness, observed only.
   *
   * On 2026-09-14 `cacheRead` stayed at exactly 11,392 tokens for ~60 consecutive turns while
   * billed input climbed from 13k to 153k: 4.44M billed input against 0.67M cached, $45.52, and
   * no delivered result. Nothing in the service could see that happening, so it is measured here
   * before anything is changed about how the prompt is built.
   */
  cache?: { turns: number; flatTurns: number; lastCacheRead: number; lastInput: number };
  errors?: Record<string, number>;
}
const measured = (value: number): number => Number.isFinite(value) && value >= 0 ? value : 0;
export function recordTiming(metrics: RunMetrics, phase: TimingPhase, elapsedMs: number): void {
  const milliseconds = Math.round(measured(elapsedMs));
  const timing = (metrics.timings ??= {})[phase] ??= { count: 0, totalMs: 0, maxMs: 0 };
  timing.count++; timing.totalMs += milliseconds; timing.maxMs = Math.max(timing.maxMs, milliseconds);
}
export function recordDiagnostic(metrics: RunMetrics, event: PiDiagnostic): void {
  const trace = metrics.trace ??= {events:[],dropped:0};
  trace.events.push(event); if(trace.events.length>512){trace.events.shift();trace.dropped++;}
  const coverage = () => metrics.requestCoverage ??= {expected:Math.max(0,metrics.modelTurns-(event.kind==='request_start'?1:0)),observed:metrics.requests?.length??0,dropped:0,unsupported:0,failed:0};
  // Compaction summaries are kept in the trace only, apart from parent turns and tool counts.
  if(event.kind==='route' || event.kind==='task_stage' || event.kind==='compaction') return;
  if(event.kind==='request_start'){coverage().expected++;return;}
  if(event.kind==='request_missing'){if(event.reason==='unsupported')coverage().unsupported++;else coverage().failed++;return;}
  if (event.kind === 'request') {
    coverage().observed++;
    const requests = metrics.requests ??= []; requests.push(event); if(requests.length>64){requests.shift();coverage().dropped++;} return;
  }
  if (event.kind === 'model') {
    recordTiming(metrics, 'model', event.durationMs);
    if (event.firstTextMs !== undefined) recordTiming(metrics, 'firstText', event.firstTextMs);
    const tokens = metrics.tokens ??= { input: 0, output: 0, reasoning: 0, cacheRead: 0 };
    const cacheRead = measured(event.cacheReadTokens ?? 0);
    tokens.input += measured(event.inputTokens); tokens.output += measured(event.outputTokens); tokens.reasoning += measured(event.reasoningTokens ?? 0);
    tokens.cacheRead = (tokens.cacheRead ?? 0) + cacheRead;
    // A cache that never grows while the conversation does is the signature of a prefix that is
    // not actually being reused; a cache that simply stays small is not.
    const cache = metrics.cache ??= { turns: 0, flatTurns: 0, lastCacheRead: -1, lastInput: -1 };
    const flat = cache.turns > 0 && cacheRead === cache.lastCacheRead && measured(event.inputTokens) > cache.lastInput;
    cache.flatTurns = flat ? cache.flatTurns + 1 : 0;
    cache.turns++; cache.lastCacheRead = cacheRead; cache.lastInput = measured(event.inputTokens);
    return;
  }
  // Bound label cardinality even when the model invents arbitrary tool names.
  const name = ['todo', 'aimo_working_set', 'aimo_inspect_target', 'aimo_discover', 'aimo_read_skill', 'aimo_read_artifact', 'aimo_create_code', 'aimo_create_program', 'aimo_create_visual', 'aimo_run_code', 'aimo_delegate', 'aimo_subagent_results', 'aimo_subagent_control', 'aimo_knowledge', 'aimo_memory', 'aimo_request_input', 'aimo_execute', 'aimo_complete', 'aimo_reconcile', 'aimo_visual_review',
    // Durable parent tools (observed on pi 2026-10-27); unknown names still collapse to 'unregistered'.
    'read', 'write', 'edit', 'bash', 'codemode', 'aimo_local_agent', 'aimo_execution', 'aimo_scope', 'aimo_declare_delivery', 'aimo_checkpoint', 'aimo_reload_host', 'aimo_ask', 'aimo_review', 'aimo_mcp', 'aimo_annotate', 'aimo_set_constraint'].includes(event.name) ? event.name : 'unregistered';
  const tool = (metrics.tools ??= {})[name] ??= { calls: 0, errors: 0, sdkRejections: 0, totalMs: 0 };
  tool.calls++; tool.totalMs += Math.round(measured(event.durationMs));
  if (event.isError) {
    tool.errors++;
    if (event.source === 'sdk') tool.sdkRejections++;
    const invalid = isInvalidToolCall(event);
    const schema = invalid && (event.source === 'sdk' || event.code === 'execution_schema_mismatch' || event.code === 'invalid_contract');
    const key = event.toolCallId ? JSON.stringify([event.requestId ?? '', event.toolCallId]) : undefined;
    const prior = key ? metrics.rejectedCalls?.[key] : undefined;
    if (invalid && !prior?.invalid) metrics.invalidToolCalls++;
    if (schema && !prior?.schema) metrics.schemaRejections = (metrics.schemaRejections ?? 0) + 1;
    if (key) (metrics.rejectedCalls ??= {})[key] = { invalid: invalid || !!prior?.invalid, schema: schema || !!prior?.schema };
    const errorKey = event.source === 'sdk' ? 'sdk_rejected' : event.code === 'completion_unverified' ? 'completion_unverified' : 'cloud_rejected';
    const errors = metrics.errors ??= {}; errors[errorKey] = (errors[errorKey] ?? 0) + 1;
  }
}

/** Consecutive flat-cache turns before the run is flagged. Observation only; nothing is blocked. */
export const LOW_CACHE_TURNS = 10;
export function contextEconomy(metrics: RunMetrics): { modelTurns: number; inputTokens: number; cacheReadTokens: number; outputTokens: number; cacheReadRatio: number; lowCacheTurns: number; lowCacheWarning: boolean } {
  const tokens = metrics.tokens ?? { input: 0, output: 0, reasoning: 0, cacheRead: 0 };
  const cacheReadTokens = tokens.cacheRead ?? 0;
  const billed = tokens.input + cacheReadTokens;
  return {
    modelTurns: metrics.cache?.turns ?? 0,
    inputTokens: tokens.input,
    cacheReadTokens,
    outputTokens: tokens.output,
    // Share of what the provider charged for that came from cache. Zero total is zero, not NaN.
    cacheReadRatio: billed > 0 ? Math.min(1, cacheReadTokens / billed) : 0,
    lowCacheTurns: metrics.cache?.flatTurns ?? 0,
    lowCacheWarning: (metrics.cache?.flatTurns ?? 0) >= LOW_CACHE_TURNS,
  };
}

/**
 * Host writes are ordered by design: an unreconciled execution fences the next one. Their
 * consecutive single-call turns are reported separately and never counted as missed batching.
 */
const SEQUENTIAL_TOOLS = new Set(['aimo_execute', 'aimo_run_code']);
const UNBATCHABLE_TOOLS = new Set(['aimo_execute', 'aimo_run_code', 'aimo_complete', 'aimo_request_input']);
const DELEGATION_TOOLS = new Set(['aimo_delegate', 'aimo_subagent_results', 'aimo_subagent_control']);
const RESULT_QUERY_TOOLS = new Set(['aimo_subagent_results']);
/**
 * The orchestrator caps a result wait at 30s. A wait that consumed its whole budget provably
 * observed no terminal transition, so that turn learned nothing — which is what makes it a poll.
 * A non-waiting query that happens to return nothing new is not distinguishable here and is not
 * counted; this measure is a floor, never an overcount.
 */
export const WORKER_WAIT_CAP_MS = 30_000;
export interface CooperationEconomy {
  toolBearingRequests: number; singleCallRequests: number; singleCallShare: number;
  batchableChains: { name: string; turns: number }[]; longestBatchableChain: number; batchableChainTurns: number;
  sequentialChains: { name: string; turns: number }[];
  decisionModelMs: number; generationModelMs: number; finalTextModelMs: number;
  delegationModelMs: number; delegationOutputTokens: number;
  pollingTurns: number; directGenerationsWithoutReason: number;
  /** The trace is a bounded window; a truncated run reports what its retained events support. */
  partial: boolean;
}
/**
 * How the parent spent its turns, derived from the request-correlated trace alone. Pure: the same
 * persisted record yields the same values offline as it did live. Carries no prompt or payload text.
 */
export function cooperationEconomy(metrics: RunMetrics, inputs: { directGenerationsWithoutReason?: number } = {}): CooperationEconomy {
  type ToolEvent = Extract<PiDiagnostic, { kind: 'tool' }>;
  interface Turn { tools: ToolEvent[]; modelMs: number; outputTokens: number }
  const turns = new Map<string, Turn>(); const order: string[] = []; let synthetic = 0;
  const bucket = (key: string): Turn => {
    let turn = turns.get(key);
    if (!turn) { turn = { tools: [], modelMs: 0, outputTokens: 0 }; turns.set(key, turn); order.push(key); }
    return turn;
  };
  // Events are appended chronologically, so first appearance orders the turns without parsing dates.
  for (const event of metrics.trace?.events ?? []) {
    if (event.kind === 'tool') bucket(event.requestId ?? 'tool#' + synthetic++).tools.push(event);
    else if (event.kind === 'model') {
      const turn = bucket(event.requestId ?? 'model#' + synthetic++);
      turn.modelMs += measured(event.durationMs); turn.outputTokens += measured(event.outputTokens);
    }
  }
  const sequence = order.map(key => turns.get(key)!);
  const toolBearing = sequence.filter(turn => turn.tools.length > 0);
  const chains: { name: string; turns: number }[] = [];
  let run: { name: string; turns: number } | undefined;
  for (const turn of toolBearing) {
    const name = turn.tools.length === 1 ? turn.tools[0]!.name : undefined;
    if (name && run && run.name === name) run.turns++;
    else { if (run && run.turns > 1) chains.push(run); run = name ? { name, turns: 1 } : undefined; }
  }
  if (run && run.turns > 1) chains.push(run);
  const batchableChains = chains.filter(chain => !UNBATCHABLE_TOOLS.has(chain.name));
  let decisionModelMs = 0, generationModelMs = 0, finalTextModelMs = 0, delegationModelMs = 0, delegationOutputTokens = 0, pollingTurns = 0;
  for (const turn of sequence) {
    if (!turn.tools.length) { finalTextModelMs += turn.modelMs; continue; }
    if (turn.tools.some(tool => (tool.role ?? toolRole(tool.name)) === 'generation')) generationModelMs += turn.modelMs;
    else decisionModelMs += turn.modelMs;
    if (turn.tools.some(tool => DELEGATION_TOOLS.has(tool.name))) delegationModelMs += turn.modelMs;
    if (turn.tools.some(tool => tool.name === 'aimo_delegate')) delegationOutputTokens += turn.outputTokens;
    if (turn.tools.every(tool => RESULT_QUERY_TOOLS.has(tool.name) && measured(tool.durationMs) >= WORKER_WAIT_CAP_MS * 0.99)) pollingTurns++;
  }
  return {
    toolBearingRequests: toolBearing.length,
    singleCallRequests: toolBearing.filter(turn => turn.tools.length === 1).length,
    singleCallShare: toolBearing.length ? toolBearing.filter(turn => turn.tools.length === 1).length / toolBearing.length : 0,
    batchableChains, longestBatchableChain: Math.max(0, ...batchableChains.map(chain => chain.turns)),
    batchableChainTurns: batchableChains.reduce((total, chain) => total + chain.turns, 0),
    sequentialChains: chains.filter(chain => SEQUENTIAL_TOOLS.has(chain.name)),
    decisionModelMs: Math.round(decisionModelMs), generationModelMs: Math.round(generationModelMs), finalTextModelMs: Math.round(finalTextModelMs),
    delegationModelMs: Math.round(delegationModelMs), delegationOutputTokens,
    pollingTurns, directGenerationsWithoutReason: measured(inputs.directGenerationsWithoutReason ?? 0),
    partial: !metrics.trace || metrics.trace.dropped > 0,
  };
}

/** Historical partial samples never prove whole-run surface stability. */
export function requestCoverage(metrics: RunMetrics) {
  const retained=metrics.requests?.length??0;
  const expected=metrics.requestCoverage?.expected??metrics.modelTurns;
  const observed=metrics.requestCoverage?.observed??retained;
  const dropped=metrics.requestCoverage?.dropped??0;
  const unsupported=metrics.requestCoverage?.unsupported??0;
  const failed=metrics.requestCoverage?.failed??0;
  const complete=expected>0 && observed>=expected && retained>=expected && dropped===0 && unsupported===0 && failed===0;
  // A retained prefix break is evidence even in a partial sample; its absence proves nothing about unretained requests.
  const breaks=(metrics.requests??[]).filter(x=>x.firstChangedIndex!==undefined);
  const prefixStability=breaks.length?'broken':complete?'stable':'unknown';
  return {expected,observed,retained,dropped,unsupported,failed,status:complete?'complete':'partial',headerStability:complete ? metrics.requests!.some(x=>x.headerChanged)?'changed':'unchanged':'unknown',prefixStability,
    ...(breaks.length?{prefixBreaks:breaks.length,firstPrefixBreak:{requestId:breaks[0]!.requestId??null,index:breaks[0]!.firstChangedIndex!,type:breaks[0]!.firstChangedType??'unknown'}}:{})};
}

/** Windowed parent-turn feedback. Calls are keyed by request and id, never by arrival order. */
export class InvalidCallExamples {
  #turns: string[] = [];
  #calls = new Map<string, Set<string>>();
  #sent = new Set<string>();
  record(event: PiDiagnostic): void {
    if (event.kind !== 'tool' || !event.requestId || !event.toolCallId || !isInvalidToolCall(event)) return;
    const calls = this.#calls.get(event.requestId) ?? new Set<string>();
    calls.add(event.toolCallId); this.#calls.set(event.requestId, calls);
  }
  completeTurn(requestId: string): void {
    if (this.#turns.includes(requestId)) return;
    this.#turns.push(requestId);
    if (this.#turns.length > 79) this.#calls.delete(this.#turns.shift()!);
  }
  example(schema: Record<string, unknown>, fingerprint: string, epoch: number): { tool: string; arguments: Record<string, unknown> } | undefined {
    const key = JSON.stringify([epoch, fingerprint]);
    if (this.#sent.has(key) || this.#turns.reduce((n, turn) => n + (this.#calls.get(turn)?.size ?? 0), 0) < 8) return;
    const sample = (s: any, depth = 0): unknown => {
      if (!s || depth > 32) throw new Error('unsupported example');
      if ('const' in s) return s.const;
      if (s.enum?.length) return s.enum[0];
      if (s.oneOf || s.anyOf) {
        for (const choice of s.oneOf ?? s.anyOf) { try { return sample(choice, depth + 1); } catch { /* Try the next exact alternative. */ } }
        throw new Error('no example');
      }
      if (s.type === 'object' || s.properties) return Object.fromEntries((s.required ?? []).map((name: string) => [name, sample(s.properties?.[name], depth + 1)]));
      if (s.type === 'array') { if (s.minItems > 128) throw new Error('example too large'); return Array.from({ length: s.minItems ?? 0 }, () => sample(s.items, depth + 1)); }
      if (s.type === 'boolean') return false;
      if (s.type === 'number' || s.type === 'integer') {
        let value = s.minimum ?? (s.maximum !== undefined ? Math.min(0, s.maximum) : 0);
        if (typeof s.exclusiveMinimum === 'number') value = Math.max(value, s.exclusiveMinimum + 1);
        if (typeof s.exclusiveMaximum === 'number') value = Math.min(value, s.exclusiveMaximum - 1);
        if (s.type === 'integer') value = Math.ceil(value);
        if (s.multipleOf) value = Math.ceil(value / s.multipleOf) * s.multipleOf;
        return value;
      }
      if (s.type === 'null') return null;
      if (s.type === 'string') {
        if (s.minLength > 1024) throw new Error('example too large');
        const candidates = [s.default, ...(s.examples ?? []), 'x'.repeat(Math.max(1, s.minLength ?? 0)), '', '00000000-0000-4000-8000-000000000000', 'sha256:' + '0'.repeat(64), 'example.cs', 'example.gh', 'example.3dm', '2026-01-01T00:00:00.000Z', 'x'.repeat(Math.max(1, s.minLength ?? 0)), ''];
        const pattern = s.pattern ? new RegExp(s.pattern) : undefined;
        const value = candidates.find(value => typeof value === 'string' && value.length >= (s.minLength ?? 0) && value.length <= (s.maxLength ?? 1024) && (!pattern || pattern.test(value)));
        if (value !== undefined) return value;
      }
      throw new Error('no safe example');
    };
    try {
      const args = sample(schema) as Record<string, unknown>;
      // Never teach a call which the current exact schema itself refuses.
      validateToolArguments({ name: 'aimo_execute', description: '', parameters: schema as never }, { type: 'toolCall', id: 'example', name: 'aimo_execute', arguments: args as PiJsonObject });
      const example = { tool: 'aimo_execute', arguments: args };
      if (Buffer.byteLength(JSON.stringify(example)) > 1024) return;
      this.#sent.add(key);
      return example;
    } catch { return; }
  }
}

/** Completion gate refusals are expected workflow feedback, unlike malformed arguments. */
function isInvalidToolCall(event: Extract<PiDiagnostic, { kind: 'tool' }>): boolean {
  return event.isError && (event.source === 'sdk' || event.code === 'invalid_contract' || event.code === 'execution_schema_mismatch'
    || event.name !== 'aimo_complete' && (event.category === 'validation' || event.category === 'capability'));
}

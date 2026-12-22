// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export interface ModelRef { provider: string; id: string; }
export type ModelChoice = ModelRef | string;
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface WorkerModelPolicy {
  /** Exact configured model references, never a fuzzy provider search. */
  allowed: ModelRef[];
  aliases?: Record<string, ModelRef>;
  lockedModel?: ModelChoice;
  fastModel?: ModelChoice;
  serviceFastModel?: ModelChoice;
  presets?: Record<string, { model: ModelChoice; thinkingLevel?: ThinkingLevel }>;
  thinkingByModel?: Record<string, ThinkingLevel>;
  /** Routing tier -> preset name; a tier without an entry uses the preset of the same name when present. */
  tiers?: { fast?: string; strong?: string };
  revision: string;
}
export interface TaskScope { principalId: string; projectId: string; conversationId: string; runId: string; }
export interface TaskInput {
  instruction: string;
  purpose?: string;
  preset?: string;
  model?: ModelChoice;
  thinkingLevel?: ThinkingLevel;
  inputRefs: unknown[];
  skillHints?: string[];
  toolHints?: string[];
  stepId?: string;
  planGeneration?: string;
  dependency?: 'required' | 'advisory';
  resultSchema?: Record<string, unknown>;
  /**
   * Continue the stopped session of `taskId` (a `worker_stop` gate `resume`): the runner reopens that task's
   * transcript and sends `prompt` instead of the full task prompt. Set only by the service, never by a parent.
   */
  resume?: { taskId: string; prompt: string };
}
export interface TaskUsage { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number | null; }
export interface WorkerOutput { text: string; artifactRefs?: unknown[]; structured?: unknown; failureCode?: string; partial?: boolean; stop?: WorkerStopFacts; }
/**
 * Why a worker session ended without delivering its result. Enumerated from the runner's own termination paths;
 * `timeout` comes from the orchestrator's deadline. Cancellation, restart and model-identity mismatch are not stops
 * of this kind: they are decisions or configuration faults and go to the parent unchanged.
 */
export type WorkerStopReason = 'provider_error' | 'timeout' | 'context_overflow' | 'turn_limit' | 'no_result' | 'execution_error';
export const WORKER_STOP_REASONS: readonly WorkerStopReason[] = ['provider_error', 'timeout', 'context_overflow', 'turn_limit', 'no_result', 'execution_error'];
/** Enumerated facts about how a worker session ended; never free text, transcript excerpts or model output. */
export interface WorkerStopFacts {
  /** Present only when the session ended without delivering (see `WorkerStopReason`). */
  reason?: WorkerStopReason;
  /** Completed model turns of this session. */
  turns: number;
  /** Error code of the last failed tool call (identifier characters only), or null. */
  lastToolError: string | null;
  /** Pi's context usage of the session at the end, as an integer percentage of the context window, or null when unknown. */
  contextPercent: number | null;
}
export type TaskState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out' | 'interrupted';
export interface TaskRecord {
  id: string; batchId: string; submissionKey: string; payloadHash: string;
  scope: TaskScope; input: TaskInput; requestedModel: ModelChoice; resolvedModel: ModelRef; modelPolicyRevision: string;
  observedModel?: ModelRef; modelVerification: 'unverified' | 'matched' | 'mismatch';
  thinkingLevel?: ThinkingLevel;
  state: TaskState; revision: number; acceptance: 'pending' | 'accepted' | 'rejected' | 'superseded';
  queuedAt: number; startedAt?: number; modelRequestStartedAt?: number; finishedAt?: number;
  usage: TaskUsage; result?: WorkerOutput; failureCode?: string;
  /** How the physical session ended; written when the runner returns, including after a deadline or cancellation. */
  stop?: WorkerStopFacts;
  priceIncomplete: boolean;
  /** Input-equivalent usage (price-weighted, normalized to the input price) for display; legacy records fall back to raw usage. */
  budgetTokens?: number;
  budgetWeights?: { input: number; output: number; cacheRead: number; cacheWrite: number; source: 'model-price' | 'unknown-conservative' };
  /** @deprecated Legacy admission reservation (before 2026-09-24); read-only, never written. */
  reservedTokens?: number;
  /** @deprecated Legacy unresolved request reservation; read-only, never written. */
  pendingRequestTokens?: number;
  /** @deprecated Legacy soft-threshold crossing record; read-only, never written. */
  budgetSoftCrossing?: BudgetSoftCrossing;
  eventSequence?: number;
  steering: { id: string; message: string; at: number }[];
}
/** Mutations, terminal records and delivery receipts commit in one synchronous transaction. */
export interface TaskStore {
  transaction<T>(work: () => T): T;
  get(id: string): TaskRecord | undefined;
  /**
   * Every record this owner ever persisted, including terminal ones from other runs.
   *
   * Restart recovery is the only caller: it has to see every leftover non-terminal record exactly
   * once per process. Derived statistics must not use it — a read on the save path that grows with
   * service history is the cost this interface exists to avoid.
   */
  list(): TaskRecord[];
  /** Exactly the records matching all four scope axes. Cost grows with the run, not with history. */
  listScope(scope: TaskScope): TaskRecord[];
  /**
   * Every non-terminal record across all runs.
   *
   * The global queue limit is a cross-run invariant, so it cannot be answered from one scope. What it
   * can be answered from is the in-flight set, which the queue and per-run limits themselves bound.
   * Under-reporting here silently widens that limit, so an implementation backed by an index must
   * rebuild it rather than trust what it finds.
   */
  listLive(): TaskRecord[];
  put(task: TaskRecord): void;
}
/** Bounded tail of a running worker's streamed reasoning, text and tool arguments. */
export interface WorkerLive { thinking: string; output: string; activity: string; }
export type RunnerEvent =
  /** A model request is about to be sent. `projectedTokens` is accepted for compatibility and ignored: no token limit applies. */
  | { type: 'model-start'; projectedTokens?: number }
  | { type: 'progress'; live: WorkerLive }
  | { type: 'model-end'; observedModel?: ModelRef; usage: TaskUsage; usageKnown?: boolean; budgetTokens?: number; budgetWeights?: TaskRecord['budgetWeights'] }
  | { type: 'diagnostic'; code: string };
export interface RunningWorker { steer(message: string): void | Promise<void>; }
export interface WorkerRunner {
  run(task: TaskRecord, signal: AbortSignal, emit: (event: RunnerEvent) => void,
      ready: (worker: RunningWorker) => void): Promise<WorkerOutput>;
}
export interface OrchestratorLimits {
  concurrent: number; perRun: number; perPrincipal: number; perProvider: number;
  queued: number; perRunQueued: number;
  /** Unset means no wall-clock deadline; the runner's turn guard still bounds a worker. There is no token limit. */
  queueTimeoutMs?: number; taskTimeoutMs?: number;
}
/** A read-only answer to "could this run delegate one more task right now?". See `AgentOrchestrator.capacity`. */
export interface WorkerCapacity {
  observedAt: string;
  /** True only when admission is open and the queue leaves room for one task. No token limit takes part. */
  admits: boolean;
  admissionOpen: boolean;
  queuedTotal: number; queuedInRun: number; liveInRun: number;
  limits: { queued: number; perRunQueued: number; perRun: number };
}
/** @deprecated Legacy soft-threshold crossing (before 2026-09-24); kept only so old records stay readable. */
export interface BudgetSoftCrossing {
  type: 'budget_soft_exceeded';
  runId: string; taskId: string; at: number;
  softLimit: number; hardLimit: number;
  settled: number; unresolved: number; reserved: number;
}
export interface OrchestratorOptions {
  store: TaskStore; runner: WorkerRunner;
  id(): string; hash(value: unknown): string; now?(): number;
  limits?: Partial<OrchestratorLimits>;
  /** Handoff-integrity acceptance passed: the per-run default is 6 instead of 4. Defaults to false; explicit `limits` win. */
  handoffIntegrityAccepted?: boolean;
  validate?(scope: TaskScope, task: TaskInput, model: ModelRef): void;
  /** Called after commit; failures here never rewrite a committed task. */
  changed?(task: TaskRecord): void;
  /** Uncommitted live stream of a running task; never changes its revision. */
  progress?(task: TaskRecord, live: WorkerLive): void;
  /**
   * Called once per started task after its physical session ended and its final record (including `stop`)
   * committed. Failures here never rewrite the committed task.
   */
  sessionEnded?(task: TaskRecord): void;
}
export class OrchestrationError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'OrchestrationError'; }
}
export const terminal = (state: TaskState): boolean => state !== 'queued' && state !== 'running';
/**
 * The unexpected stop of a finished task, or undefined when it delivered, was cancelled, restarted, or failed for
 * a reason recovery cannot address (model identity mismatch, setup/configuration faults before the session ran).
 */
export function workerStopReason(task: Pick<TaskRecord, 'state' | 'failureCode' | 'stop'>): WorkerStopReason | undefined {
  if (task.failureCode === 'model_mismatch') return undefined;
  if (task.state === 'timed_out') return 'timeout';
  if (task.state === 'failed' || task.state === 'succeeded') return task.stop?.reason && WORKER_STOP_REASONS.includes(task.stop.reason) ? task.stop.reason : undefined;
  return undefined;
}
export const modelKey = (model: ModelRef): string => model.provider + '/' + model.id;
export const sameScope = (a: TaskScope, b: TaskScope): boolean =>
  a.principalId === b.principalId && a.projectId === b.projectId && a.conversationId === b.conversationId && a.runId === b.runId;

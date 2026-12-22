// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { publishedSkills } from '../workspace/skills.js';
import { copyFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AgentOrchestrator, OrchestrationError, modelKey, resolveWorkerModel, sameScope, terminal, workerStopReason } from '@aimo/agent-orchestrator';
import type { ModelRef, OrchestratorLimits, TaskInput, TaskRecord, TaskScope, WorkerCapacity, WorkerLive, WorkerModelPolicy, WorkerStopReason } from '@aimo/agent-orchestrator';
import { PiWorkerRunner, SseJsonResponseModelObserver, markedSteer, withTransportResume } from '@aimo/agent-orchestrator/pi';
import type { SseJsonModelRule } from '@aimo/agent-orchestrator/pi';
import type { ModelRuntime, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { ArtifactRef, WorkerControlRequest, WorkerDelegateRequest, WorkerResultRequest, WorkerRunConfig, WorkerTaskList, WorkerTaskSummary } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { Artifacts } from '../artifacts.js';
import { CloudError, Store, bytesHash, digest, fail, id, now } from '../store.js';
import { modelToolSchema } from '../tool-schema.js';
import { workerModelCatalog, recordWorkerPolicySnapshot, recordOrchestrationDecision, WORKER_TASK_LIVE, indexWorkerTask, prefixValues, rebuildWorkerTaskIndexes, runWorkerTasks } from './policy-projection.js';
import { artifactReadSelectionSchema, readArtifactBatch, readBoundedArtifactText, type ArtifactBatchRead, type ArtifactReadSelection } from '../artifact-read-projection.js';
import { CompileSidecar, type CandidateValidation } from './compile-sidecar.js';
import { consultGate, onceGate, type DecisionPort, type GateOutcome } from './decision-gates.js';
import { allowedPresets, cacheHitRatio, fixedModel, getPackage, linkTask, mergedTier, resolvePresetModel, resolveTierModel, runPackages, taskPackage, type ModelResolution, type Tier, type WorkPackage } from './work-packages.js';
import { isWorkerCall, workerConflictReports } from './worker-host-tools.js';
import { requireAuthorizedReferences } from './reference-authorization.js';
import { markReceiptsDelivered, receiptCheckpoint, receiptsView, syncPackageReceipts, type WorkerExecutionReceipt } from './execution-receipts.js';
import { correctionInstruction } from './correction.js';
import { markSteerCarried, markSteersConsumed, recordSteer, recordTransportFailure, releaseTransportResume, reserveTransportResume, steersToCarry, transportFailure, transportResumeAvailable, type SteerDeliveryRecord } from './handoff.js';
import type { TaskProgress } from '../task-progress.js';

export const delegationGuidance = 'Worker token usage (input, output and cached input on every model request) is recorded and shown with worker calls; there is no token limit, and each worker manages its own context window. Pass each worker only the inputs needed for its module; independent known-required reads can be batched in one round. Cancellation or retry does not erase prior usage. When a worker stops unexpectedly before delivering (provider error, timeout, context overflow, loop guard, no result), AiMo may resume it or start one fresh worker for the same package once; its notice then names the recovery task, so do not re-delegate that work yourself. Delegate only while you have other independent work to do meanwhile (several ready independent packages, or your own independent part); when one piece of code is the whole critical path, write it yourself, because a worker then adds handoff, review and correction time and saves none. Prefer concurrent delegation for ready independent nontrivial work when its handoff and integration cost is worthwhile. Do not implement the same candidate while its worker is active. When handling otherwise delegable work directly, include a concise task-specific orchestration reason on the existing code creation call. AiMo routes each new independent work package once to a fast or strong model within the allowed set; a task that continues one package (its inputRefs contain that package\'s candidate, or it names the same stepId) keeps that package\'s model and goes to its worker while that worker is still running, and a task merging several packages runs strong when any of them ran strong. Name a model or preset only when the work clearly needs one; small read-only lookups are cheaper done directly than delegated. Pass stepId (listed on each plan task) to hand a plan leaf to the worker: its calls, executions, candidates and messages are attributed to that step and package, and that leaf can be in progress alongside yours. Several ready independent tasks can share one aimo_delegate batch and overlap; dependent work can follow after its inputs arrive. Give each task a short purpose and enough instruction to hand back a reviewable result; a code worker saves its candidate with aimo_create_candidate. Workers run their own tool loop, including host reads and writes on documents the working set lets them edit; they cannot delegate, change the working set, change plan completion or finish the run. After dispatching, continue with independent work or end the turn: children report back on their own, so calling aimo_subagent_results again just to watch a task finish spends a model turn and buys nothing. Review each package after it reports complete: when it falls short, keep its writes and send the concrete difference with aimo_package_review verdict=revise (the same model continues it); undo its host writes only by an explicit aimo_package_review verdict=undo with a reason.';
/** Worker-side loop contract, delivered in every worker's context. */
const workerLoopGuidance = 'Run your own tool loop until this package is complete, blocked on missing input, or failed; the parent reviews afterwards and does not steer each turn. You may read working-set targets and execute on documents it lets you edit (aimo_host_targets, aimo_host_execute); a write elsewhere is refused before dispatch. You cannot delegate, change the working set, change plan completion or finish the run. Report what you executed, what changed and what you verified; never claim a check you did not run.';
const terminalSteerGuidance = [
  'worker_not_running',
  'Steer is available only while a worker task is queued or running; a terminal task stays terminal and is not revived.',
  'If its candidate needs repair, use aimo_delegate to create a new repair task. Put the old candidate ArtifactRef from aimo_subagent_results in inputRefs and include the execution or visual diagnostic in instruction.',
  'After the repair finishes, explicitly accept or reject both the original task result and the repair task result.',
].join('\n');
export interface WorkerServiceOptions {
  policy: WorkerModelPolicy; limits?: Partial<OrchestratorLimits>; responseModelRules?: SseJsonModelRule[];
  /** Handoff-integrity acceptance passed: the default per-run worker limit is 6 instead of 4. Default false. */
  handoffIntegrityAccepted?: boolean;
}
interface Inbox { taskId: string; revision: number; }
/** Recorded worker usage of the run plus the cache hit ratio; observation only, no limit. */
type WorkerUsage = ReturnType<AgentOrchestrator['usage']> & { cacheHitRatio: number | null };
type DelegatedInput = WorkerDelegateRequest['tasks'][number];
/**
 * Routing state for one new package. These are coarse, declared signals only (no file contents, images or the
 * full prompt); the gate chooses among two tiers and never sees more than this.
 */
function routingState(input: DelegatedInput): Record<string, unknown> {
  const hints = [...(input.skillHints ?? []), ...(input.toolHints ?? [])].join(' ');
  const kind = /visual|review|preview|image/i.test((input.purpose ?? '') + ' ' + hints) ? 'visual_review' : /code|candidate|program|aimo-rhino|aimo-gh/i.test(hints) ? 'code' : 'analysis';
  return { kind, estimatedTokens: Math.ceil(input.instruction.length / 4) + input.inputRefs.length * 2000,
    largeContext: input.inputRefs.length > 8 || input.instruction.length > 32000, hostWrites: /host_execute|aimo-rhino|aimo-gh/i.test(hints) };
}
/** `budget` appears only on receipts recorded before 2026-09-24 and is replayed unchanged. */
type WorkerToolResult = WorkerTaskList & { usage?: WorkerUsage; budget?: unknown; packages?: ReturnType<CloudSubagents['packageView']> };
interface WorkerToolReceipt { runId: string; toolCallId: string; toolName: 'aimo_delegate' | 'aimo_subagent_results' | 'aimo_subagent_control'; payloadHash: string; result: WorkerToolResult; workerReceiptIds: string[]; }
interface WorkerCandidateReceipt { payloadHash: string; artifactRef: ArtifactRef; validation?: CandidateValidation; }
/**
 * Which dispatch produced a candidate, written where the candidate is written.
 *
 * A candidate arrives whenever its worker finishes, which is not when it was asked for; attributing
 * it to whatever leaf is in progress at that moment credits one leaf's output to another. The plan
 * projection reads this bucket instead, and resolves `toolCallId` back to the dispatching step
 * through `task_association`. Both fields are copied, not derived: `submissionKey` already *is* the
 * `aimo_delegate` call id and `planGeneration` already rides on the task, so nothing is recomputed
 * here and the reader never has to know the shape of a `TaskRecord`.
 *
 * `generation` is a string because that is the shape `TaskInput.planGeneration` persists; a reader
 * comparing it against a numeric plan generation must compare it as a string.
 */
interface CandidateOrigin { runId: string; taskId: string; toolCallId: string; generation: string; workPackageId?: string; stepId?: string; }
/** The executions a package's explicit undo decision covered and what each undo returned. */
export interface PackageUndoOutcome { executionId: string; undoExecutionId?: string; state: 'undone' | 'failed' | 'refused'; code?: string }
interface PackageDecision { runId: string; toolCallId: string; payloadHash: string; taskId: string; workPackageId: string; verdict: 'revise' | 'undo'; reason: string; difference?: string; decidedAt: string; taskIds?: string[]; undo?: PackageUndoOutcome[] }
/** One routed input of an aimo_delegate call, persisted before submission so replay never consults a gate twice. */
interface DispatchEntry {
  workPackageId: string; kind: 'new' | 'continuation' | 'merge'; stepId?: string; explicitStep: boolean;
  /** Absent only when the parent named a model itself (or an unconfigured preset); the orchestrator then resolves it as before. */
  model?: ModelRef; tier: Tier; routedBy: WorkPackage['routedBy']; resolution: ModelResolution['source'];
  routing?: GateOutcome<Tier>; lineage: string[]; steerTaskId?: string;
  reroute?: { from: ModelRef; reason: string };
}
interface DispatchPlan { runId: string; toolCallId: string; payloadHash: string; entries: DispatchEntry[] }
/** `worker_stop` gate options; the fallback is `report_to_parent`. */
export type WorkerStopOption = 'resume' | 'retry_fresh' | 'report_to_parent';
export const WORKER_STOP_OPTIONS: readonly WorkerStopOption[] = ['resume', 'retry_fresh', 'report_to_parent'];
/**
 * What happened after a worker's unexpected stop, written once per stopped task (the gate outcome itself is the
 * `decision_gate_call` trace). `gate` is `skipped` when the package already used its one recovery or has no package.
 */
export interface WorkerStopAction {
  runId: string; taskId: string; workPackageId?: string; stopReason: WorkerStopReason;
  gate: 'consulted' | 'skipped'; option: WorkerStopOption;
  /** `not_retryable`: the last request failed for a reason no resume can fix (auth, quota, invalid request, length, abort). */
  skipReason?: 'recovery_limit' | 'no_package' | 'not_retryable';
  /** False when the run stopped before the outcome could be applied, or submission failed (`error`). */
  applied: boolean; error?: string; recoveryTaskId?: string; at: string;
}
interface BridgeOptions {
  wrapStream?: import('@aimo/agent-orchestrator/pi').PiWorkerOptions['wrapStream'];
  store: Store; artifacts: Artifacts; candidates: Artifacts; configuration: WorkerServiceOptions;
  authorize(record: RunRecord, ref?: ArtifactRef): void;
  publish(runId: string): void;
  /** Compile check for saved candidates; absent means every candidate reports not_run, as before it existed. */
  compileSidecar?: CompileSidecar;
  tools?(task: TaskRecord, record: RunRecord): ToolDefinition[];
  /** Fresh target-specific catalog for conditional skill reads; never grants execution authority. */
  skillCatalog?(record: RunRecord): Promise<import('@aimo/agent-orchestrator/pi').SkillCatalog | undefined>;
  /** Extra fields of the worker's task context (e.g. the run's recalled experience block); absent or undefined adds nothing. */
  context?(task: TaskRecord, record: RunRecord): Record<string, unknown> | undefined;
  /** Project workspace of the parent run (aimo-ai-native-workstudio 3.2): the same sandbox tools and project skills; absent when disabled. */
  workspace?(record: RunRecord): Promise<(import('@aimo/agent-orchestrator/pi').WorkerWorkspace & { readText?(path: string): Promise<string> }) | undefined>;
  /** Plan identity: validates explicit delegated steps, binds them to their package and reads call attribution. */
  progress?: Pick<TaskProgress, 'step' | 'bindStep' | 'attribution'>;
  /** Decision-gate port (`aimo-typed-decision-gates`); absent means every gate returns its fallback. */
  decide?: DecisionPort;
  /** Executes an explicit parent undo decision through the package executions' undo checkpoints. */
  undo?(record: RunRecord, pkg: WorkPackage, decisionKey: string, signal?: AbortSignal): Promise<PackageUndoOutcome[]>;
  /**
   * Artifacts a child may be pointed at beyond the refs it is handed (for example, results accepted earlier in the
   * continuation chain). Absent means none: every artifact id named in delegated text must be among its refs.
   */
  referenceAuthorized?(record: RunRecord, artifactId: string): boolean;
}
export function workerScope(record: RunRecord): TaskScope { return { principalId: record.principalId, projectId: record.projectId, conversationId: record.run.conversationId, runId: record.run.runId }; }
/**
 * The candidate text: inline content, or the project sandbox file at path, so a worker saves the file it wrote once
 * with write/edit instead of re-emitting it. The replay identity covers the text, not the path.
 */
export async function candidateSource(args: { name: string; content?: string; path?: string; lane?: string }, readText?: (path: string) => Promise<string>): Promise<{ name: string; content: string; lane?: string }> {
  const { path, content, ...rest } = args;
  if (path === undefined) {
    if (typeof content !== 'string') fail(400, 'candidate_source_missing', 'validation', 'Give content' + (readText ? ' or path.' : '.'));
    return { ...rest, content };
  }
  if (content !== undefined) fail(400, 'candidate_source_ambiguous', 'validation', 'Give either content or path, not both.');
  if (!readText) fail(409, 'candidate_path_unavailable', 'capability', 'The project workspace is unavailable; pass the candidate inline.');
  const text = await readText(path);
  if (!text.length || text.length > 262144) fail(413, 'candidate_path_size', 'validation', 'The file must hold 1 to 262144 characters of code.');
  return { ...rest, content: text };
}

/**
 * One verdict for the candidates a task saved. `errors` wins over `compiled` because a task that
 * produced anything that does not compile has not produced a reviewable set; `not_run` is reported
 * only when nothing was checked at all, so it never reads as a pass.
 */
export function aggregateValidation(receipts: WorkerCandidateReceipt[]): CandidateValidation | undefined {
  const verdicts = receipts.map(receipt => receipt.validation).filter((value): value is CandidateValidation => !!value);
  if (!verdicts.length) return undefined;
  return verdicts.find(value => value.validation === 'errors')
    ?? verdicts.find(value => value.validation === 'not_run')
    ?? verdicts[0];
}
export function projectWorkerTask(task: TaskRecord, validation?: CandidateValidation): WorkerTaskSummary {
  return assertContract<WorkerTaskSummary>('WorkerTaskSummary', {
    taskId: task.id, batchId: task.batchId, purpose: (task.input.purpose ?? task.input.instruction.split('\n')[0]!).slice(0, 100),
    requestedModel: task.requestedModel, resolvedModel: task.resolvedModel, ...(task.observedModel ? { observedModel: task.observedModel } : {}),
    ...(task.thinkingLevel ? { thinkingLevel: task.thinkingLevel } : {}), modelVerification: task.modelVerification,
    state: task.state, dependency: task.input.dependency ?? 'advisory', acceptance: task.acceptance, revision: task.revision,
    queuedAt: task.queuedAt, ...(task.startedAt !== undefined ? { startedAt: task.startedAt } : {}),
    ...(task.modelRequestStartedAt !== undefined ? { modelRequestStartedAt: task.modelRequestStartedAt } : {}),
    ...(task.finishedAt !== undefined ? { finishedAt: task.finishedAt } : {}), usage: task.usage,
    ...(task.failureCode ? { failureCode: task.failureCode } : {}),
    ...(task.result ? { result: { text: task.result.text.slice(0, 262144), ...(task.result.partial ? { partial: true } : {}), ...(task.result.artifactRefs ? { artifactRefs: task.result.artifactRefs } : {}), ...(task.result.structured !== undefined ? { structured: task.result.structured } : {}), ...(validation ? { validation } : {}) } } : {}),
  });
}

const liveFlushMs = 1000;
/** Failure classes no transport resume can fix; a stop for one of these goes to the parent without the gate. */
const NOT_RETRYABLE: ReadonlySet<string> = new Set(['auth', 'quota', 'invalid_request', 'length', 'aborted']);
type StoredLive = WorkerLive & { updatedAt: number };

export class CloudSubagents {
  readonly manager: AgentOrchestrator;
  private runner?: PiWorkerRunner;
  private readonly pendingLive = new Map<string, { runId: string; live: WorkerLive }>();
  private readonly liveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stopping = new Map<string, Promise<WorkerStopAction | undefined>>();
  constructor(private readonly options: BridgeOptions) {
    const store = options.store;
    let indexed = false;
    this.manager = new AgentOrchestrator({
      store: {
        transaction: work => store.transaction(work), get: key => store.get<TaskRecord>('worker_task', key),
        /**
         * Restart recovery's full scan — once per process, and the only place the whole history is
         * parsed. Both run indexes are rebuilt from that same pass, before any scoped read can
         * observe them, so a database written without them (an older release, or a rollback to one)
         * needs no migration and leaves no stale row behind.
         */
        list: () => {
          const tasks = store.all<TaskRecord>('worker_task');
          if (!indexed) { indexed = true; rebuildWorkerTaskIndexes(store, tasks); }
          return tasks;
        },
        listScope: scope => runWorkerTasks(store, scope.runId).filter(task => sameScope(task.scope, scope)),
        // The live index holds only non-terminal ids, and the record itself decides: an id the index
        // kept past its terminal write must not be counted, and one it lost is restored at startup.
        listLive: () => store.all<string>(WORKER_TASK_LIVE)
          .map(taskId => store.get<TaskRecord>('worker_task', taskId))
          .filter((task): task is TaskRecord => !!task && !terminal(task.state)),
        // One transaction: an index that commits apart from its record is an index that can lie.
        put: task => store.transaction(() => {
          const prior = store.get<TaskRecord>('worker_task', task.id);
          // A task that stops without handing a result back (restart, a cancel the runner never answered) keeps what it
          // saved: its candidates stay listed as partial evidence, which grants neither acceptance nor execution.
          if (terminal(task.state) && task.state !== 'succeeded' && !task.result) {
            const saved = store.get<ArtifactRef[]>('worker_candidates', task.id) ?? [];
            if (saved.length) task.result = { text: '', partial: true, artifactRefs: saved.slice(-128), ...(task.failureCode ? { failureCode: task.failureCode } : {}) };
          }
          task.eventSequence = (store.get<number>('worker_cursor', task.scope.runId) ?? 0) + 1;
          store.put('worker_cursor', task.scope.runId, task.eventSequence);
          store.put('worker_task', task.id, task);
          indexWorkerTask(store, task);
          if (terminal(task.state) && (!prior || !terminal(prior.state))) store.put('worker_inbox', task.id, { taskId: task.id, revision: task.revision } satisfies Inbox);
        }),
      },
      runner: { run: (task, signal, emit, ready) => {
        if (!this.runner) throw new OrchestrationError('worker_runtime_not_ready');
        return this.runner.run(task, signal, emit, ready);
      } }, id, hash: digest, limits: options.configuration.limits, handoffIntegrityAccepted: options.configuration.handoffIntegrityAccepted === true,
      validate: (scope, input, model) => {
        const record = this.active(scope.runId); if (!sameScope(scope, workerScope(record))) fail(403, 'worker_scope_invalid', 'auth', 'Worker scope changed.');
        for (const ref of input.inputRefs) this.authorizeRef(record, assertContract<ArtifactRef>('ArtifactRef', ref));
        if (!this.runner) throw new OrchestrationError('worker_runtime_not_ready');
        this.runner.validateModel(model);
      }, changed: task => { if (terminal(task.state)) this.writeLive(task.id); options.publish(task.scope.runId); },
      progress: (task, live) => {
        this.pendingLive.set(task.id, { runId: task.scope.runId, live });
        if (this.liveTimers.has(task.scope.runId)) return;
        const timer = setTimeout(() => this.flushLive(task.scope.runId), liveFlushMs); timer.unref?.();
        this.liveTimers.set(task.scope.runId, timer);
      },
      // Only an unexpected stop consults the worker_stop gate; the gate record and the action record keep it once per task.
      sessionEnded: task => { if (workerStopReason(task)) void this.workerStop(task.id).catch(() => { /* The stop stays reported to the parent. */ }); },
    });
  }
  attach(runtime: ModelRuntime): void {
    const responseModelObserver = this.options.configuration.responseModelRules?.length ? new SseJsonResponseModelObserver(this.options.configuration.responseModelRules) : undefined;
    this.runner ??= new PiWorkerRunner({ runtime, wrapStream: (task, stream) => this.handoffStream(task, this.options.wrapStream?.(task, stream) ?? stream), ...(responseModelObserver ? { responseModelObserver } : {}), environment: async task => {
      const record = this.active(task.scope.runId); const own = () => this.options.store.get<ArtifactRef[]>('worker_candidates', task.id) ?? [];
      const link = taskPackage(this.options.store, task.id);
      // Output of this task's own host executions (previews, reports) is readable like its own candidates.
      const produced = (ref: ArtifactRef) => {
        let source: string | undefined;
        try { source = this.options.artifacts.get(ref).sourceExecutionId; } catch { return false; }
        const execution = source ? this.options.store.get<ExecutionRecord>('execution', source) : undefined;
        if (!execution || execution.submit.runId !== task.scope.runId || !isWorkerCall(execution.toolCallId)) return false;
        // Output of earlier workers of the same package is readable too: a successor inherits its package's receipts.
        const owner = execution.toolCallId.split(':')[1]!;
        return owner === task.id || (!!link && taskPackage(this.options.store, owner)?.workPackageId === link.workPackageId);
      };
      // Candidates saved by any worker of this package (a correction's baseline) are readable like the task's own.
      const packaged = (ref: ArtifactRef) => {
        const pkg = link ? getPackage(this.options.store, task.scope.runId, link.workPackageId) : undefined;
        return [...own(), ...(pkg?.taskIds ?? []).flatMap(member => this.options.store.get<ArtifactRef[]>('worker_candidates', member) ?? [])].some(value => canonicalJson(value) === canonicalJson(ref));
      };
      const permitted = (ref: ArtifactRef) => {
        const mine = produced(ref) || packaged(ref);
        const active = this.active(task.scope.runId);
        // The same continuation predicate that admitted a mention at delegation admits the read: they cannot disagree.
        const chained = !mine && this.chainAuthorized(active, ref);
        if (!mine && !chained && !task.input.inputRefs.some(value => canonicalJson(value) === canonicalJson(ref))) fail(403, 'worker_artifact_forbidden', 'auth', 'Artifact was not delegated to this task.');
        if (!mine && !chained) this.options.authorize(active, ref);
        const artifact = this.options.artifacts.get(ref);
        if (artifact.projectId !== active.projectId || artifact.availability !== 'available') fail(403, 'worker_artifact_forbidden', 'auth', 'Candidate is not available in this project.');
        return artifact;
      };
      const readPort = { authorize: (ref: ArtifactRef) => { permitted(ref); }, artifact: permitted,
        bytes: (ref: ArtifactRef) => readFileSync(this.options.artifacts.path(ref)), execution: () => undefined };
      const read: ToolDefinition = { name: 'aimo_read_artifact', label: 'Read delegated artifact', description: 'Read delegated evidence or this task candidate. Large text/JSON defaults to a bounded root projection, never a whole report. Use slice with JSON pointer, offset and limit, or slices (up to 8 exact fields). Follow omitted pointers and nextOffset. Batch independent text/JSON reads with reads (up to 8); all results share a 32 KiB limit. Images require a single artifactRef and a vision model. Never use another task identity.', parameters: { type: 'object', properties: { artifactRef: modelToolSchema('ArtifactRef'), ...artifactReadSelectionSchema,
        reads: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', properties: { artifactRef: modelToolSchema('ArtifactRef'), ...artifactReadSelectionSchema }, required: ['artifactRef'], additionalProperties: false } },
      }, additionalProperties: false } as never,
        execute: async (_id, raw) => {
          const args = raw as ArtifactReadSelection & { artifactRef?: unknown; reads?: ArtifactBatchRead[] };
          if (args.reads !== undefined) {
            if (args.artifactRef !== undefined || args.slice !== undefined || args.slices !== undefined) fail(400, 'artifact_batch_invalid', 'validation', 'Choose reads or a single artifactRef with selection.');
            const result = readArtifactBatch(readPort, args.reads);
            return { content: [{ type: 'text', text: result.text! }], details: {} };
          }
          const ref = assertContract<ArtifactRef>('ArtifactRef', args.artifactRef); const artifact = permitted(ref);
          if (artifact.mediaType.startsWith('image/') && args.slice === undefined && args.slices === undefined) {
            if (artifact.size > 8 * 1024 * 1024) fail(413, 'artifact_context_limit', 'capability', 'Artifact is too large for worker context.');
            if (!runtime.getModel(task.resolvedModel.provider, task.resolvedModel.id)?.input.includes('image')) fail(409, 'worker_model_no_vision', 'capability', 'Selected worker model cannot read images.');
            const data = readPort.bytes(ref);
            if (data.length > 8 * 1024 * 1024) fail(413, 'artifact_context_limit', 'capability', 'Artifact is too large for worker context.');
            this.options.store.put('worker_image_read', task.id + ':' + _id, { ref, taskId: task.id });
            return { content: [{ type: 'image', data: data.toString('base64'), mimeType: artifact.mediaType }], details: {} };
          }
          const result = readBoundedArtifactText(readPort, artifact, args);
          return { content: [{ type: 'text', text: result.text! }], details: {} };
        },
      };
      const workspace = await this.options.workspace?.(record);
      const readText = workspace?.readText;
      const create: ToolDefinition = { name: 'aimo_create_candidate', label: 'Save candidate', description: 'Save complete immutable candidate code. This does not execute it, change the parent plan or claim verification. Declare lane so the save can compile-check the candidate against the same references the host uses: the result comes back as compiled, errors with line/column diagnostics, or not_run with a reason. An undeclared lane is not guessed — a check against the wrong references would report faults that are not there — so it reports not_run and nothing is verified. Fix reported errors and save again within this task rather than handing the parent a candidate that cannot compile; compiling is not evidence that the geometry is right.' + (readText ? ' Pass path to the project sandbox file you wrote with write/edit instead of pasting its text again: fix errors with edit and save the same path.' : ''), parameters: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 160 }, content: { type: 'string', minLength: 1, maxLength: 262144 },
          ...(readText ? { path: { type: 'string', minLength: 1, maxLength: 1024, description: 'Project sandbox file holding the candidate, instead of pasting it.' } } : {}), lane: { type: 'string', enum: ['CSharpCode', 'GhCode'] } }, required: readText ? ['name'] : ['name', 'content'], additionalProperties: false } as never,
        execute: async (_id, raw) => {
          const args = await candidateSource(raw as { name: string; content?: string; path?: string; lane?: string }, readText); this.active(task.scope.runId);
          const receiptKey = task.id + ':' + _id; const payloadHash = digest(args); let ref!: ArtifactRef;
          let validation: CandidateValidation | undefined;
          this.options.store.transaction(() => {
            const prior = this.options.store.get<WorkerCandidateReceipt | ArtifactRef>('worker_candidate_call', receiptKey);
            if (prior) {
              const versioned = 'payloadHash' in prior && 'artifactRef' in prior;
              ref = versioned ? prior.artifactRef : prior;
              if (versioned) {
                if (prior.payloadHash !== payloadHash) fail(409, 'worker_candidate_replay_conflict', 'conflict', 'worker_candidate_replay_conflict: repeated candidate call changed its immutable name or content.');
                this.options.candidates.get(ref);
                // A replayed call reports the verdict the original save recorded; re-checking could
                // answer differently (a retired sidecar, a changed deadline) for an unchanged candidate.
                validation = prior.validation;
              } else {
                const artifact = this.options.candidates.get(ref);
                if (artifact.name !== args.name || artifact.contentHash !== bytesHash(Buffer.from(args.content, 'utf8')) || canonicalJson(artifact.parentRefs) !== canonicalJson(task.input.inputRefs)) fail(409, 'worker_candidate_replay_conflict', 'conflict', 'worker_candidate_replay_conflict: repeated candidate call changed its immutable name or content.');
                this.options.store.put('worker_candidate_call', receiptKey, { payloadHash, artifactRef: ref } satisfies WorkerCandidateReceipt);
              }
              return;
            }
            ref = this.options.candidates.createManaged(record.projectId, record.run.runId, args.name, args.content, 'code', 'text/plain', task.input.inputRefs as ArtifactRef[]);
            this.options.store.put('worker_candidate_call', receiptKey, { payloadHash, artifactRef: ref } satisfies WorkerCandidateReceipt);
            this.options.store.put('worker_candidates', task.id, [...own(), ref]);
            // Only on the save that created the artifact: a replay returned above, so it neither adds
            // a second origin nor rewrites the first. Provenance is as immutable as the candidate.
            // The package and step travel with the candidate, so its attribution never depends on arrival time.
            const link = taskPackage(this.options.store, task.id);
            this.options.store.put('candidate_origin', ref.artifactId + ':' + ref.version, {
              runId: task.scope.runId, taskId: task.id, toolCallId: task.submissionKey,
              generation: String(task.input.planGeneration ?? this.options.store.get<{ generation: number }>('task_plan', task.scope.runId)?.generation ?? 0),
              ...(link ? { workPackageId: link.workPackageId, ...(link.stepId ? { stepId: link.stepId } : {}) } : {}),
            } satisfies CandidateOrigin);
          });
          validation ??= await this.checkCandidate(task, args.content, args.lane);
          this.options.store.transaction(() => {
            const receipt = this.options.store.get<WorkerCandidateReceipt>('worker_candidate_call', receiptKey);
            if (receipt && 'payloadHash' in receipt) this.options.store.put('worker_candidate_call', receiptKey, { ...receipt, validation });
          });
          return { content: [{ type: 'text', text: JSON.stringify({ artifactRef: ref, ...validation }) }], details: {} };
        },
      };
      const directory = join(this.options.store.directory, 'transcripts', 'workers'); mkdirSync(directory, { recursive: true, mode: 0o700 });
      const transcriptPath = join(directory, task.id + '.jsonl');
      // A worker_stop `resume` continues the stopped task's session: its transcript is copied, never shared, and only
      // from a task of the same run and package. Without a copy the runner falls back to the full task prompt.
      const resumed = task.input.resume ? this.options.store.get<TaskRecord>('worker_task', task.input.resume.taskId) : undefined;
      if (resumed && resumed.scope.runId === task.scope.runId && terminal(resumed.state) && taskPackage(this.options.store, resumed.id)?.workPackageId === taskPackage(this.options.store, task.id)?.workPackageId && !existsSync(transcriptPath)) {
        const source = join(directory, resumed.id + '.jsonl');
        try { if (existsSync(source)) copyFileSync(source, transcriptPath); } catch { /* Fresh prompt instead. */ }
      }
      // Receipt facts the transcript will hold. A fresh start gets every package receipt in its context; a resumed
      // session already holds what the stopped task held, so its first prompt appends only what is new since then.
      const receipts = this.packageReceipts(task);
      let resumePrompt: string | undefined;
      if (task.input.resume && existsSync(transcriptPath)) {
        const delivered = new Set(receiptCheckpoint(this.options.store, task.input.resume.taskId));
        const fresh = receipts.filter(receipt => !delivered.has(receipt.receiptId));
        if (fresh.length) resumePrompt = task.input.resume.prompt + '\n\nPackage execution receipts recorded since your session stopped (latest state of each execution; earlier facts are in your transcript):\n' + canonicalJson(receiptsView(fresh));
        markReceiptsDelivered(this.options.store, task.id, [...delivered, ...receipts.map(receipt => receipt.receiptId)]);
      } else markReceiptsDelivered(this.options.store, task.id, receipts.map(receipt => receipt.receiptId));
      return { cwd: this.options.store.directory, transcriptPath, ...(resumePrompt ? { resumePrompt } : {}), ...(workspace ? { workspace } : {}),
        publicationHash: record.bundle.manifest.contentHash,
        skills: publishedSkills(record.bundle),
        skillCatalog: () => this.options.skillCatalog?.(this.active(task.scope.runId)) ?? Promise.resolve(undefined),
        tools: [read, create, ...(this.options.tools?.(task, record) ?? [])], context: canonicalJson({ ...(task.input.purpose ? { purpose: task.input.purpose } : {}), inputRefs: task.input.inputRefs, selectedTarget: record.run.selectedTarget ?? null, taskId: task.id, ...this.packageContext(task), ...(this.options.context?.(task, record) ?? {}), usagePolicy: this.manager.usagePolicy(), inputReading: 'Read only task-relevant inputs. Batch independent known-required artifact reads in one tool-call round; unchanged references do not need repeated reads. This policy is shared across workers, not a model context-window limit.', workLoop: workerLoopGuidance }),
        resultRefs: own,
        skillRead: (name, contentHash) => this.options.store.put('worker_skill_read', task.id + ':' + name, { taskId: task.id, name, contentHash, publicationHash: record.bundle.manifest.contentHash }),
      };
    } });
  }
  policy(record: RunRecord): WorkerModelPolicy {
    return this.validateConfiguration(record.run.frozenInput.workerConfig);
  }
  validateConfiguration(requested?: WorkerRunConfig): WorkerModelPolicy {
    const service = this.options.configuration.policy;
    const allowed = requested?.allowedModels ?? service.allowed;
    if (allowed.some(model => !service.allowed.some(candidate => modelKey(candidate) === modelKey(model)))) fail(403, 'worker_model_not_allowed', 'auth', 'Worker selection exceeds the configured model set.');
    if (!allowed.length) fail(400, 'worker_model_selection_empty', 'validation', 'Select at least one configured worker model.');
    // An operator lock outranks every user narrowing: every package runs on the locked model.
    if (service.lockedModel !== undefined) {
      let lock: ModelRef;
      try { lock = fixedModel(service, service)!.model; }
      catch { fail(409, 'worker_model_unavailable', 'capability', 'The operator-locked worker model is not in the configured model set.'); }
      return { ...service, allowed: [lock] };
    }
    for (const choice of [requested?.fastModel, requested?.lockedModel]) {
      if (choice === undefined) continue;
      const selected = typeof choice === 'string'
        ? service.aliases?.[choice] ?? service.allowed.find(candidate => modelKey(candidate) === choice)
        : choice;
      if (!selected || !service.allowed.some(candidate => modelKey(candidate) === modelKey(selected)) || !allowed.some(candidate => modelKey(candidate) === modelKey(selected))) {
        fail(403, 'worker_model_not_allowed', 'auth', 'Worker default or lock is outside the configured model set.');
      }
    }
    const policy: WorkerModelPolicy = { ...service, allowed, ...(requested?.fastModel ? { fastModel: requested.fastModel } : {}), ...(requested?.lockedModel ? { lockedModel: requested.lockedModel } : {}) };
    if (requested?.allowedModels && !requested.fastModel) { delete policy.fastModel; policy.serviceFastModel = allowed[0]; }
    return policy;
  }
  /**
   * Run acceptance: the effective configuration must be dispatchable before the run is accepted. Both tiers are
   * resolved within the effective set and, once the model runtime is attached, checked against the catalog and
   * configured credentials. A missing or incompatible model is an actionable error; nothing falls back to the parent.
   */
  acceptRun(requested?: WorkerRunConfig): { policy: WorkerModelPolicy; narrowingOverridden: boolean } {
    const policy = this.validateConfiguration(requested), service = this.options.configuration.policy;
    for (const tier of ['fast', 'strong'] as const) {
      let model: ModelRef;
      try { model = resolveTierModel(service, policy, tier).model; }
      catch { fail(409, 'worker_model_unavailable', 'capability', 'No dispatchable worker model resolves for the ' + tier + ' tier in the selected set.'); }
      try { this.runner?.validateModel(model); }
      catch (error) { fail(409, error instanceof OrchestrationError ? error.code : 'worker_model_unavailable', 'capability', 'Worker model ' + modelKey(model) + ' is not available with configured credentials; choose another allowed model.'); }
    }
    return { policy, narrowingOverridden: service.lockedModel !== undefined && !!(requested?.allowedModels || requested?.fastModel || requested?.lockedModel) };
  }
  /**
   * What an unexplained direct generation is measured against: could this run have delegated instead?
   * `undefined` means the question could not be answered (no worker config, or one that no longer
   * validates), which is never read as "a worker was available".
   */
  capacity(record: RunRecord): (WorkerCapacity & { modelsAllowed: number }) | undefined {
    try { return { ...this.manager.capacity(workerScope(record)), modelsAllowed: this.policy(record).allowed.length }; }
    catch { return undefined; }
  }
  private active(runId: string): RunRecord {
    const record = this.options.store.require<RunRecord>('run', runId); this.options.authorize(record);
    if (record.run.phase === 'terminal' || record.run.cancelSummary.requested) fail(409, 'worker_run_stopped', 'conflict', 'Parent run no longer accepts worker work.');
    return record;
  }
  /**
   * Package identity handed to the worker in its own context, with every execution receipt the package has so far:
   * a successor starts from what earlier workers of the package actually ran, including a worker that crashed.
   */
  private packageContext(task: TaskRecord): Record<string, unknown> {
    const link = taskPackage(this.options.store, task.id);
    if (!link) return {};
    const receipts = this.packageReceipts(task);
    return { workPackageId: link.workPackageId, ...(link.stepId ? { stepId: link.stepId } : {}),
      ...(receipts.length ? { packageExecutionReceipts: receiptsView(receipts) } : {}) };
  }
  /** Every receipt of the task's work package (all member tasks), materialized from the durable execution records. */
  private packageReceipts(task: TaskRecord): WorkerExecutionReceipt[] {
    const link = taskPackage(this.options.store, task.id);
    const pkg = link ? getPackage(this.options.store, task.scope.runId, link.workPackageId) : undefined;
    return pkg ? syncPackageReceipts(this.options.store, task.scope.runId, pkg.workPackageId, pkg.taskIds) : [];
  }
  /** The continuation predicate (`referenceAuthorized`) for one exact ref. */
  private chainAuthorized(record: RunRecord, ref: ArtifactRef): boolean {
    try { return this.options.referenceAuthorized?.(record, ref.artifactId) === true; } catch { return false; }
  }
  /** Run authorization of a handed-over ref, unless the continuation predicate already authorizes it. */
  private authorizeRef(record: RunRecord, ref: ArtifactRef): void {
    if (!this.chainAuthorized(record, ref)) this.options.authorize(record, ref);
  }
  /**
   * Stream hooks of one worker: steer consumption is recorded from the request that carries it, and a transient
   * transport failure before any content resumes the same request within the package's resume budget.
   */
  private handoffStream(task: TaskRecord, stream: NonNullable<BridgeOptions['wrapStream']> extends (task: TaskRecord, stream: infer S) => unknown ? S : never) {
    const store = this.options.store;
    const observed: typeof stream = (model, context, options) => {
      try { const current = store.get<TaskRecord>('worker_task', task.id); if (current) markSteersConsumed(store, current, context.messages); }
      catch { /* Delivery facts never change the request. */ }
      return stream(model, context, options);
    };
    return withTransportResume(observed, {
      reserve: failure => {
        const link = taskPackage(store, task.id), current = store.get<TaskRecord>('worker_task', task.id);
        if (!link || !current || terminal(current.state) || !this.runLive(task.scope.runId)) return undefined;
        return reserveTransportResume(store, task.scope.runId, link.workPackageId, task.id, failure);
      },
      observe: observation => recordTransportFailure(store, task.id, observation),
    });
  }
  /** What a queued or running task can read without being handed anything new. */
  private readableRefs(task: TaskRecord): ArtifactRef[] {
    const store = this.options.store, link = taskPackage(store, task.id);
    const pkg = link ? getPackage(store, task.scope.runId, link.workPackageId) : undefined;
    const produced = pkg ? syncPackageReceipts(store, task.scope.runId, pkg.workPackageId, pkg.taskIds).flatMap(receipt => [...receipt.artifactRefs, ...(receipt.reportRef ? [receipt.reportRef] : [])]) : [];
    const candidates = (pkg?.taskIds ?? [task.id]).flatMap(member => store.get<ArtifactRef[]>('worker_candidates', member) ?? []);
    return [...task.input.inputRefs as ArtifactRef[], ...candidates, ...produced];
  }
  private referenceAuthorized(record: RunRecord): ((artifactId: string) => boolean) | undefined {
    const predicate = this.options.referenceAuthorized;
    return predicate ? artifactId => predicate(record, artifactId) : undefined;
  }
  /**
   * Steer a live task and record the steer's delivery facts in the same transaction. The message carries a marker
   * with a token chosen here and persisted with the record; delivery is matched by that token, never by text.
   */
  private steerTask(scope: TaskScope, taskId: string, message: string, source: SteerDeliveryRecord['source'], carriedFrom?: SteerDeliveryRecord['carriedFrom']): TaskRecord {
    const token = id().replace(/-/g, '').slice(0, 20);
    return this.options.store.transaction(() => {
      const task = this.manager.steer(scope, taskId, message.trim() ? markedSteer(token, message) : message);
      recordSteer(this.options.store, task, source, token, carriedFrom);
      return task;
    });
  }
  private modelUsable(model: ModelRef, effective: WorkerModelPolicy): boolean {
    if (!effective.allowed.some(allowed => modelKey(allowed) === modelKey(model))) return false;
    try { this.runner?.validateModel(model); return true; } catch { return false; }
  }
  /**
   * Explicit lineage of one delegated input: the packages whose candidates or host outputs it consumes, and a
   * package already bound to the same explicit step (a follow-up or retry of that leaf). Timing plays no part.
   */
  private lineage(runId: string, input: DelegatedInput): WorkPackage[] {
    const store = this.options.store, ids = new Set<string>();
    for (const ref of input.inputRefs) {
      const origin = store.get<CandidateOrigin>('candidate_origin', ref.artifactId + ':' + ref.version);
      let taskId = origin?.runId === runId ? origin.taskId : undefined;
      if (!taskId) {
        try {
          const source = this.options.artifacts.get(ref).sourceExecutionId;
          const execution = source ? store.get<ExecutionRecord>('execution', source) : undefined;
          if (execution?.submit.runId === runId && isWorkerCall(execution.toolCallId)) taskId = execution.toolCallId.split(':')[1];
        } catch { /* An unreadable ref carries no lineage; authorization reports it separately. */ }
      }
      const link = taskId ? taskPackage(store, taskId) : undefined;
      if (link) ids.add(link.workPackageId);
    }
    if (input.stepId) for (const pkg of runPackages(store, runId)) if (pkg.explicitStep && pkg.stepId === input.stepId) ids.add(pkg.workPackageId);
    return [...ids].map(pkgId => getPackage(store, runId, pkgId)).filter((pkg): pkg is WorkPackage => !!pkg);
  }
  /**
   * The model of a new independent package (or of a re-route). Precedence: operator lock > one-model user set >
   * the parent's explicit model/preset > the routing gate's tier. The gate is consulted at most once per key and
   * falls back to `strong` when unavailable or below its confidence threshold.
   */
  private async route(record: RunRecord, gateKey: string, input: DelegatedInput, effective: WorkerModelPolicy, explicitAllowed: boolean): Promise<Pick<DispatchEntry, 'model' | 'tier' | 'routedBy' | 'resolution' | 'routing'>> {
    const service = this.options.configuration.policy;
    const fixed = fixedModel(service, effective);
    if (fixed) return { model: fixed.model, tier: 'strong', routedBy: fixed.source === 'operator_lock' ? 'operator_lock' : 'user_single', resolution: fixed.source };
    if (explicitAllowed && (input.model !== undefined || input.preset !== undefined)) {
      // A configured preset resolves inside the effective set; one outside the user's narrowed selection falls back
      // like the tier mapping instead of failing the whole delegate call.
      const presetResolution = input.model === undefined && input.preset !== undefined ? resolvePresetModel(service, effective, input.preset) : undefined;
      if (presetResolution) return { model: presetResolution.model, tier: modelKey(presetResolution.model) === modelKey(resolveTierModel(service, effective, 'fast').model) ? 'fast' : 'strong', routedBy: 'parent', resolution: presetResolution.source };
      const preset = input.preset && Object.hasOwn(effective.presets ?? {}, input.preset) ? effective.presets![input.preset] : undefined;
      const chosen = resolveWorkerModel({ ...effective, serviceFastModel: preset?.model ?? effective.serviceFastModel }, input.model).model;
      return { tier: modelKey(chosen) === modelKey(resolveTierModel(service, effective, 'fast').model) ? 'fast' : 'strong', routedBy: 'parent', resolution: 'tier' };
    }
    const routing = await onceGate(this.options.store, record.run.runId, 'routing', gateKey,
      () => consultGate<Tier>(this.options.decide, 'routing', routingState(input), ['fast', 'strong'], 'strong'));
    const resolution = resolveTierModel(service, effective, routing.option);
    return { model: resolution.model, tier: routing.option, routedBy: routing.fallback ? 'gate_fallback' : 'gate', resolution: resolution.source, routing };
  }
  /**
   * Route every input of one aimo_delegate call before anything is submitted, and persist the result. The gate is
   * asynchronous while submission must be one synchronous transaction; persisting the plan keeps a replay from
   * consulting a gate twice or resolving a different model.
   */
  private async planDispatch(record: RunRecord, callId: string, args: WorkerDelegateRequest): Promise<DispatchPlan> {
    const store = this.options.store, runId = record.run.runId, key = runId + ':' + callId, payloadHash = digest(args);
    const prior = store.get<DispatchPlan>('worker_dispatch_plan', key);
    if (prior) { if (prior.payloadHash !== payloadHash) throw new OrchestrationError('worker_tool_replay_conflict'); return prior; }
    const effective = this.policy(record);
    const dispatchStep = this.options.progress?.attribution(runId, 'tool:' + callId)?.stepId;
    const entries: DispatchEntry[] = [];
    for (const [index, input] of args.tasks.entries()) {
      if (input.stepId !== undefined && this.options.progress && !this.options.progress.step(runId, input.stepId)) fail(409, 'worker_step_unknown', 'conflict', 'stepId must name an execution step of the current plan; use the stepId listed on the plan task.');
      const explicitStep = input.stepId !== undefined;
      const lineage = this.lineage(runId, input);
      if (lineage.length === 1) {
        // Continuing work keeps its package and model and goes to the package's worker while it is still live.
        const pkg = lineage[0]!;
        const live = pkg.taskIds.map(taskId => store.get<TaskRecord>('worker_task', taskId)).find(task => !!task && !terminal(task.state));
        const base = { workPackageId: pkg.workPackageId, kind: 'continuation' as const, ...(input.stepId ?? pkg.stepId ? { stepId: input.stepId ?? pkg.stepId } : {}), explicitStep, lineage: [pkg.workPackageId] };
        if (live || this.modelUsable(pkg.model, effective)) { entries.push({ ...base, model: pkg.model, tier: pkg.tier, routedBy: 'inherited', resolution: pkg.resolution, ...(live ? { steerTaskId: live.id } : {}) }); continue; }
        // The package's model left the effective set or the catalog: re-route through the gate and record why.
        entries.push({ ...base, ...(await this.route(record, callId + ':' + index, input, effective, false)), reroute: { from: pkg.model, reason: 'model_unavailable' } });
        continue;
      }
      const stepId = input.stepId ?? dispatchStep;
      if (lineage.length > 1) {
        const tier = mergedTier(lineage), resolution = resolveTierModel(this.options.configuration.policy, effective, tier);
        entries.push({ workPackageId: id(), kind: 'merge', ...(stepId ? { stepId } : {}), explicitStep, model: resolution.model, tier, routedBy: 'merge', resolution: resolution.source, lineage: lineage.map(pkg => pkg.workPackageId) });
        continue;
      }
      entries.push({ workPackageId: id(), kind: 'new', ...(stepId ? { stepId } : {}), explicitStep, ...(await this.route(record, callId + ':' + index, input, effective, true)), lineage: [] });
    }
    const plan: DispatchPlan = { runId, toolCallId: callId, payloadHash, entries };
    return store.transaction(() => {
      const raced = store.get<DispatchPlan>('worker_dispatch_plan', key); if (raced) return raced;
      store.put('worker_dispatch_plan', key, plan); return plan;
    });
  }
  /** Submit a planned aimo_delegate call. Synchronous: it runs inside the tool receipt transaction. */
  private dispatch(record: RunRecord, callId: string, args: WorkerDelegateRequest): WorkerTaskList {
    const store = this.options.store, runId = record.run.runId, scope = workerScope(record);
    const plan = store.get<DispatchPlan>('worker_dispatch_plan', runId + ':' + callId);
    if (!plan || plan.entries.length !== args.tasks.length) throw new OrchestrationError('worker_dispatch_unplanned');
    const generation = store.get<{ generation: number }>('task_plan', runId)?.generation;
    const steered: string[] = [], inputs: TaskInput[] = [], owners: DispatchEntry[] = [];
    const liveTarget = (index: number) => {
      const entry = plan.entries[index]!, live = entry.steerTaskId ? store.get<TaskRecord>('worker_task', entry.steerTaskId) : undefined;
      return live && !terminal(live.state) ? live : undefined;
    };
    // The whole batch is checked before any child is steered or started. A continuation steered to a live worker
    // delivers only its text, so only what that worker can already read counts as handed over.
    requireAuthorizedReferences(store, args.tasks.map((task, index) => {
      const live = liveTarget(index);
      return { texts: [task.instruction, task.purpose], refs: live ? this.readableRefs(live) : task.inputRefs };
    }), this.referenceAuthorized(record));
    args.tasks.forEach((task, index) => {
      const entry = plan.entries[index]!;
      const live = liveTarget(index);
      if (live) { this.steerTask(scope, live.id, task.instruction, 'delegate'); steered.push(live.id); return; }
      // A preset replaced by a fallback model does not carry its thinking level onto that other model.
      const { preset: _preset, ...unpreset } = task;
      inputs.push({ ...(entry.routedBy === 'parent' && entry.resolution !== 'tier' ? unpreset : task), ...(entry.model ? { model: modelKey(entry.model) } : {}), ...(entry.stepId ? { stepId: entry.stepId } : {}), ...(generation !== undefined ? { planGeneration: String(generation) } : {}) });
      owners.push(entry);
    });
    const tasks = inputs.length ? this.manager.submit(scope, callId, inputs, this.policy(record)) : [];
    tasks.forEach((task, index) => {
      const entry = owners[index]!;
      const pkg: WorkPackage = getPackage(store, runId, entry.workPackageId) ?? { runId, workPackageId: entry.workPackageId, ...(entry.stepId ? { stepId: entry.stepId } : {}), explicitStep: entry.explicitStep,
        model: task.resolvedModel, tier: entry.tier, routedBy: entry.routedBy, resolution: entry.resolution, ...(entry.routing ? { routing: entry.routing } : {}), lineage: entry.lineage, taskIds: [], createdAt: now(), reroutes: [] };
      if (entry.reroute && modelKey(pkg.model) !== modelKey(task.resolvedModel)) {
        pkg.reroutes.push({ at: now(), from: pkg.model, to: task.resolvedModel, reason: entry.reroute.reason, ...(entry.routing ? { routing: entry.routing } : {}) });
        pkg.model = task.resolvedModel; pkg.tier = entry.tier;
      }
      linkTask(store, pkg, task);
      if (entry.explicitStep && entry.stepId) this.options.progress?.bindStep(runId, entry.stepId, pkg.workPackageId);
    });
    const taskIds = [...tasks.map(task => task.id), ...steered];
    recordOrchestrationDecision(store, runId, callId, 'aimo_delegate', { mode: 'delegate', reason: args.tasks.map(task => task.purpose ?? task.instruction.split('\n')[0]).join('; ').slice(0, 1000), workerTaskIds: taskIds });
    return this.list(scope, { taskIds });
  }
  /** Stable routing configuration for the delegate hint; never includes changing usage. */
  private routingHint(record: RunRecord) {
    const service = this.options.configuration.policy, effective = this.policy(record);
    try {
      const fixed = fixedModel(service, effective);
      if (fixed) return { mode: fixed.source, model: fixed.model };
      return { mode: 'tiered', fast: resolveTierModel(service, effective, 'fast').model, strong: resolveTierModel(service, effective, 'strong').model, gateFallback: 'strong' };
    } catch { return { mode: 'unresolved' }; }
  }
  private runLive(runId: string): boolean {
    const run = this.options.store.get<RunRecord>('run', runId);
    return !!run && run.run.phase !== 'terminal' && !run.run.cancelSummary.requested;
  }
  /**
   * Enumerated gate state for an unexpected stop. Only this whitelist leaves the service: stop reason code, turns,
   * saved-candidate count, last tool error code, context usage percentage and the package's earlier continuations.
   * No titles, instructions, transcript excerpts or model output.
   */
  private workerStopState(task: TaskRecord, reason: WorkerStopReason, pkg: WorkPackage): Record<string, unknown> {
    const saved = (this.options.store.get<ArtifactRef[]>('worker_candidates', task.id) ?? []).length;
    const code = task.stop?.lastToolError;
    return { stopReason: reason, turns: Math.max(0, Math.floor(task.stop?.turns ?? 0)), hasSavedCandidates: saved > 0, savedCandidates: saved,
      lastToolError: typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : null,
      contextPercent: typeof task.stop?.contextPercent === 'number' && Number.isFinite(task.stop.contextPercent) ? Math.max(0, Math.min(100, Math.round(task.stop.contextPercent))) : null,
      packageContinuations: Math.max(0, pkg.taskIds.indexOf(task.id)) };
  }
  /**
   * The `worker_stop` gate: consulted once when a worker ends without delivering. `resume` continues the same session,
   * `retry_fresh` starts a fresh worker on the same model with the original task and saved candidates, and
   * `report_to_parent` (the fallback) leaves the stop with the parent. Each package gets at most one such recovery;
   * a later unexpected stop goes to the parent without consulting the gate. Gate outcome (`decision_gate_call`) and
   * action (`worker_stop_action`) are both recorded, and a replay applies neither twice.
   */
  async workerStop(taskId: string): Promise<WorkerStopAction | undefined> {
    // Concurrent calls (session end, restart sweep) share one decision; the durable records keep it once across restarts.
    const inflight = this.stopping.get(taskId); if (inflight) return inflight;
    const decision = this.decideWorkerStop(taskId).finally(() => this.stopping.delete(taskId));
    this.stopping.set(taskId, decision);
    return decision;
  }
  private async decideWorkerStop(taskId: string): Promise<WorkerStopAction | undefined> {
    const store = this.options.store, task = store.get<TaskRecord>('worker_task', taskId);
    const reason = task && workerStopReason(task);
    if (!task || !reason) return undefined;
    const runId = task.scope.runId, actionKey = runId + ':' + taskId;
    const prior = store.get<WorkerStopAction>('worker_stop_action', actionKey); if (prior) return prior;
    if (!this.runLive(runId)) return undefined;
    const link = taskPackage(store, taskId), pkg = link ? getPackage(store, runId, link.workPackageId) : undefined;
    const record = (action: Omit<WorkerStopAction, 'runId' | 'taskId' | 'stopReason' | 'at'>): WorkerStopAction => store.transaction(() => {
      const raced = store.get<WorkerStopAction>('worker_stop_action', actionKey); if (raced) return raced;
      const value: WorkerStopAction = { runId, taskId, stopReason: reason, ...(link ? { workPackageId: link.workPackageId } : {}), ...action, at: now() };
      store.put('worker_stop_action', actionKey, value); return value;
    });
    let action: WorkerStopAction;
    // Transport stops: a failure no resume can fix never reaches the gate, and a transient one stays within the
    // package's resume bound (shared by its workers, never reset). The bound is only spent by a recovery that is
    // actually submitted, after the scheduled delay; a stop that only reports to the parent spends nothing.
    const transport = reason === 'provider_error' ? transportFailure(store, taskId) : undefined;
    const transient = !!transport && transport.failure.class === 'transient' && !transport.resumed;
    const reservationKey = 'stop:' + taskId;
    if (transport && NOT_RETRYABLE.has(transport.failure.class)) action = record({ gate: 'skipped', skipReason: 'not_retryable', option: 'report_to_parent', applied: true });
    else if (!pkg) action = record({ gate: 'skipped', skipReason: 'no_package', option: 'report_to_parent', applied: true });
    else if (pkg.stopRecoveries?.length) action = record({ gate: 'skipped', skipReason: 'recovery_limit', option: 'report_to_parent', applied: true });
    else if (transient && !transportResumeAvailable(store, runId, pkg.workPackageId, reservationKey)) action = record({ gate: 'skipped', skipReason: 'recovery_limit', option: 'report_to_parent', applied: true });
    else {
      const state = this.workerStopState(task, reason, pkg);
      const outcome = await onceGate(store, runId, 'worker_stop', taskId,
        () => consultGate<WorkerStopOption>(this.options.decide, 'worker_stop', state, WORKER_STOP_OPTIONS, 'report_to_parent'));
      if (transient && outcome.option !== 'report_to_parent') {
        // Idempotent: the same stop always holds the same reservation and the same persisted retryAt.
        const grant = reserveTransportResume(store, runId, pkg.workPackageId, taskId, transport!.failure, reservationKey);
        if (!grant) action = this.applyWorkerStop(task, reason, 'report_to_parent');
        else {
          const wait = Date.parse(grant.retryAt) - Date.now();
          if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
          action = this.applyWorkerStop(task, reason, outcome.option);
          if (!action.applied || !action.recoveryTaskId) releaseTransportResume(store, runId, pkg.workPackageId, reservationKey);
        }
      } else action = this.applyWorkerStop(task, reason, outcome.option);
    }
    this.options.publish(runId);
    return action;
  }
  /** Apply a recorded `worker_stop` outcome exactly once; a run that stopped meanwhile is never revived. */
  private applyWorkerStop(task: TaskRecord, reason: WorkerStopReason, option: WorkerStopOption): WorkerStopAction {
    const store = this.options.store, runId = task.scope.runId, actionKey = runId + ':' + task.id, scope = task.scope;
    return store.transaction(() => {
      const raced = store.get<WorkerStopAction>('worker_stop_action', actionKey); if (raced) return raced;
      const link = taskPackage(store, task.id), pkg = link ? getPackage(store, runId, link.workPackageId) : undefined;
      const base = { runId, taskId: task.id, stopReason: reason, ...(link ? { workPackageId: link.workPackageId } : {}), at: now() };
      const save = (value: WorkerStopAction) => { store.put('worker_stop_action', actionKey, value); return value; };
      if (!pkg || pkg.stopRecoveries?.length) return save({ ...base, gate: pkg ? 'consulted' : 'skipped', ...(pkg ? {} : { skipReason: 'no_package' as const }), option: 'report_to_parent', applied: true });
      if (option === 'report_to_parent') return save({ ...base, gate: 'consulted', option, applied: true });
      if (!this.runLive(runId)) return save({ ...base, gate: 'consulted', option, applied: false });
      const current = store.get<TaskRecord>('worker_task', task.id) ?? task;
      const saved = store.get<ArtifactRef[]>('worker_candidates', task.id) ?? [];
      const packageSaved = pkg.taskIds.flatMap(member => store.get<ArtifactRef[]>('worker_candidates', member) ?? []);
      const refs = (values: ArtifactRef[]) => [...new Map(values.map(ref => [canonicalJson(ref), ref])).values()].slice(-32);
      const generation = store.get<{ generation: number }>('task_plan', runId)?.generation;
      const common: TaskInput = { instruction: current.input.instruction, inputRefs: [], model: modelKey(current.resolvedModel),
        ...(current.input.purpose ? { purpose: current.input.purpose } : {}), ...(current.thinkingLevel ? { thinkingLevel: current.thinkingLevel } : {}),
        ...(pkg.stepId ? { stepId: pkg.stepId } : {}), ...(current.input.skillHints ? { skillHints: current.input.skillHints } : {}), ...(current.input.toolHints ? { toolHints: current.input.toolHints } : {}),
        ...(current.input.resultSchema ? { resultSchema: current.input.resultSchema } : {}), dependency: current.input.dependency ?? 'advisory',
        ...(generation !== undefined ? { planGeneration: String(generation) } : {}) };
      const note = 'A previous worker for this work package stopped before delivering (' + reason + '). Candidates it saved are in inputRefs; build on them instead of starting over.\n\n';
      const input: TaskInput = option === 'resume'
        ? { ...common, inputRefs: refs([...current.input.inputRefs as ArtifactRef[], ...saved]),
          resume: { taskId: task.id, prompt: 'Your session stopped before you delivered the result (' + reason + '). Continue this same task from where you stopped: re-read only what you need, then finish and report the result.' } }
        : { ...common, instruction: (note + current.input.instruction).length <= 65536 ? note + current.input.instruction : current.input.instruction, inputRefs: refs([...current.input.inputRefs as ArtifactRef[], ...packageSaved]) };
      let created: TaskRecord[];
      try {
        const record = this.active(runId);
        created = this.manager.submit(scope, 'worker_stop:' + task.id, [input], this.policy(record));
      } catch (error) {
        return save({ ...base, gate: 'consulted', option, applied: false, error: error instanceof OrchestrationError ? error.code : error instanceof CloudError ? error.error.code : 'worker_stop_submit_failed' });
      }
      const recovery = created[0]!;
      pkg.stopRecoveries = [...(pkg.stopRecoveries ?? []), { at: base.at, stoppedTaskId: task.id, taskId: recovery.id, option }];
      linkTask(store, pkg, recovery);
      // Parent steers the stopped worker still owed travel with the recovery, once and in order.
      for (const steer of steersToCarry(store, current, option)) {
        this.steerTask(scope, recovery.id, steer.message, 'carried', { taskId: task.id, steerId: steer.steerId });
        markSteerCarried(store, current, steer.seq, recovery.id);
      }
      // The recovery carries the stopped task's obligation; the stopped attempt no longer blocks completion.
      const stopped = store.get<TaskRecord>('worker_task', task.id);
      if (stopped?.acceptance === 'pending') try { this.manager.decide(scope, task.id, 'superseded', stopped.revision, () => {}); } catch { /* The parent can still decide it explicitly. */ }
      return save({ ...base, gate: 'consulted', option, applied: true, recoveryTaskId: recovery.id });
    });
  }
  /** Recorded worker usage returned with every worker call and notice: raw and input-equivalent tokens, cost and cache hit ratio. */
  usageView(scope: TaskScope): WorkerUsage {
    return { ...this.manager.usage(scope), cacheHitRatio: cacheHitRatio(this.manager.list(scope)) };
  }
  /** Package, step, routing and cache observation for the listed tasks; display and parent guidance only. */
  packageView(runId: string, taskIds: readonly string[]) {
    const store = this.options.store, seen = new Set<string>();
    return taskIds.flatMap(taskId => {
      const link = taskPackage(store, taskId); if (!link || seen.has(link.workPackageId)) return [];
      seen.add(link.workPackageId);
      const pkg = getPackage(store, runId, link.workPackageId); if (!pkg) return [];
      const tasks = pkg.taskIds.map(member => store.get<TaskRecord>('worker_task', member)).filter((task): task is TaskRecord => !!task);
      return [{ workPackageId: pkg.workPackageId, ...(pkg.stepId ? { stepId: pkg.stepId } : {}), taskIds: pkg.taskIds, model: pkg.model, tier: pkg.tier, routedBy: pkg.routedBy,
        ...(pkg.routing ? { routing: { option: pkg.routing.option, fallback: pkg.routing.fallback, ...(pkg.routing.reason ? { reason: pkg.routing.reason } : {}) } } : {}),
        ...(pkg.lineage.length ? { lineage: pkg.lineage } : {}), ...(pkg.reroutes.length ? { reroutes: pkg.reroutes.map(({ routing: _routing, ...value }) => value) } : {}),
        ...(pkg.stopRecoveries?.length ? { stopRecoveries: pkg.stopRecoveries } : {}),
        ...(() => { const receipts = syncPackageReceipts(store, runId, pkg.workPackageId, pkg.taskIds); return receipts.length ? { executionReceipts: receiptsView(receipts) } : {}; })(),
        cacheHitRatio: cacheHitRatio(tasks), conflicts: pkg.taskIds.flatMap(member => workerConflictReports(store, member)) }];
    });
  }
  /**
   * Parent post-check of a package that reported complete. `revise` keeps the package's writes and sends the
   * concrete difference to the package's worker while it is live, otherwise to a new worker on the package's model.
   * `undo` is recorded as an explicit decision first and then executed through the undo checkpoints of the
   * package's host writes; nothing is undone without such a record.
   */
  async reviewPackage(record: RunRecord, callId: string, args: { taskId: string; verdict: 'revise' | 'undo'; reason: string; difference?: string }, signal?: AbortSignal): Promise<PackageDecision> {
    const store = this.options.store, runId = record.run.runId, key = runId + ':' + callId, payloadHash = digest(args), scope = workerScope(record);
    const prior = store.get<PackageDecision>('work_package_decision', key);
    if (prior && prior.payloadHash !== payloadHash) throw new OrchestrationError('worker_tool_replay_conflict');
    if (prior && (prior.verdict === 'revise' || prior.undo)) return prior;
    const task = this.manager.require(scope, args.taskId);
    const link = taskPackage(store, task.id), pkg = link ? getPackage(store, runId, link.workPackageId) : undefined;
    if (!pkg) fail(409, 'work_package_unknown', 'conflict', 'This worker task has no recorded work package.');
    if (args.verdict === 'revise') {
      if (!args.difference?.trim()) fail(400, 'package_difference_required', 'validation', 'Describe the concrete difference the package must correct.');
      return store.transaction(() => {
        const members = pkg.taskIds.map(member => store.get<TaskRecord>('worker_task', member)).filter((member): member is TaskRecord => !!member);
        const live = members.find(member => !terminal(member.state));
        // The correction states what the package actually did (from its execution receipts) and names the exact
        // baseline to change; it never claims host writes a compile-only package did not make.
        const receipts = syncPackageReceipts(store, runId, pkg.workPackageId, pkg.taskIds);
        const saved = members.flatMap(member => (store.get<ArtifactRef[]>('worker_candidates', member.id) ?? []).map(ref => ({ ref, taskId: member.id })));
        const baseline = saved.at(-1);
        if (!live && !baseline) fail(409, 'package_baseline_required', 'validation', 'This package has no saved candidate to correct against. Delegate a new task with the exact artifact to change in inputRefs instead.');
        const instruction = correctionInstruction({ receipts, difference: args.difference!, ...(baseline ? { baseline: baseline.ref, ...(this.candidateValidation(baseline.taskId) ? { validation: this.candidateValidation(baseline.taskId)!.validation } : {}) } : {}) });
        const refs = [...new Map([...task.input.inputRefs as ArtifactRef[], ...saved.map(value => value.ref)].map(ref => [canonicalJson(ref), ref])).values()].slice(-32);
        requireAuthorizedReferences(store, [{ texts: [args.difference], refs: live ? this.readableRefs(live) : refs }], this.referenceAuthorized(record));
        let taskIds: string[];
        if (live) { this.steerTask(scope, live.id, instruction.length <= 16384 ? instruction : args.difference!, 'review'); taskIds = [live.id]; }
        else {
          const generation = store.get<{ generation: number }>('task_plan', runId)?.generation;
          // The review call id keys the submission; it is not a parent tool call, so recovery never replays it as aimo_delegate.
          const created = this.manager.submit(scope, 'review:' + callId, [{ instruction,
            purpose: ('Correction: ' + (task.input.purpose ?? task.input.instruction.split('\n')[0]!)).slice(0, 100), inputRefs: refs, model: modelKey(pkg.model),
            ...(pkg.stepId ? { stepId: pkg.stepId } : {}), ...(task.input.skillHints ? { skillHints: task.input.skillHints } : {}), ...(task.input.toolHints ? { toolHints: task.input.toolHints } : {}),
            dependency: task.input.dependency ?? 'advisory', ...(generation !== undefined ? { planGeneration: String(generation) } : {}) }], this.policy(record));
          for (const member of created) linkTask(store, pkg, member);
          taskIds = created.map(member => member.id);
        }
        const decision: PackageDecision = { runId, toolCallId: callId, payloadHash, taskId: task.id, workPackageId: pkg.workPackageId, verdict: 'revise', reason: args.reason, difference: args.difference, decidedAt: now(), taskIds };
        store.put('work_package_decision', key, decision); return decision;
      });
    }
    if (!this.options.undo) fail(503, 'package_undo_unavailable', 'capability', 'Host undo is not available in this service.');
    const decision: PackageDecision = prior ?? { runId, toolCallId: callId, payloadHash, taskId: task.id, workPackageId: pkg.workPackageId, verdict: 'undo', reason: args.reason, decidedAt: now() };
    if (!prior) store.put('work_package_decision', key, decision);
    decision.undo = await this.options.undo(record, pkg, callId, signal);
    store.put('work_package_decision', key, decision);
    return decision;
  }
  /**
   * Compile-check a saved candidate against the host's own reference set.
   *
   * The lane has to be declared: the check compiles Rhino C# against RhinoCommon, and running a
   * Grasshopper candidate through it would report faults that do not exist. When the worker did not
   * declare one, the parent's own skill hints are the only other honest signal; with neither, the
   * candidate is saved unchecked rather than checked against the wrong references.
   */
  /** Verdicts the task's own candidate saves recorded; keyed `taskId:toolCallId`. */
  private candidateValidation(taskId: string): CandidateValidation | undefined {
    const prefix = taskId + ':';
    const rows = this.options.store.db.prepare('SELECT data FROM records WHERE bucket=? AND id>=? AND id<?')
      .all('worker_candidate_call', prefix, prefix + '\uffff') as { data: string }[];
    return aggregateValidation(rows.map(row => JSON.parse(row.data) as WorkerCandidateReceipt));
  }
  private async checkCandidate(task: TaskRecord, content: string, declared: string | undefined): Promise<CandidateValidation> {
    const sidecar = this.options.compileSidecar;
    if (!sidecar) return { validation: 'not_run', diagnostics: [], reason: 'sidecar_absent', references: {}, hostVersion: 'unknown' };
    const hints = task.input.skillHints ?? [];
    const inferred = hints.some(hint => hint.startsWith('aimo-gh-')) ? 'GhCode' : hints.includes('aimo-rhino-executor') ? 'CSharpCode' : undefined;
    const lane = declared ?? inferred;
    if (!lane) return { validation: 'not_run', diagnostics: [], reason: 'lane_undeclared', references: {}, hostVersion: 'unknown' };
    try { return await sidecar.compile(content, lane); }
    catch { return { validation: 'not_run', diagnostics: [], reason: 'sidecar_failed', references: {}, hostVersion: 'unknown' }; }
  }
  /** UI projection; live output is display-only and is never returned to the parent model. */
  snapshot(runId: string): WorkerTaskSummary[] {
    return runWorkerTasks(this.options.store, runId).map(task => {
      const summary = projectWorkerTask(task, this.candidateValidation(task.id)); const live = this.options.store.get<StoredLive>('worker_live', task.id);
      const pkg = this.packageSummary(runId, task.id);
      return live || pkg ? assertContract<WorkerTaskSummary>('WorkerTaskSummary', { ...summary, ...pkg, ...(live ? { live } : {}) }) : summary;
    });
  }
  /** Package, step, routing, cache and conflict facts of one task for the UI projection. */
  private packageSummary(runId: string, taskId: string): Partial<WorkerTaskSummary> | undefined {
    const store = this.options.store, link = taskPackage(store, taskId), pkg = link ? getPackage(store, runId, link.workPackageId) : undefined;
    if (!pkg) return undefined;
    const tasks = pkg.taskIds.map(member => store.get<TaskRecord>('worker_task', member)).filter((value): value is TaskRecord => !!value);
    return { workPackageId: pkg.workPackageId, ...(link!.stepId ? { stepId: link!.stepId } : {}), tier: pkg.tier, routedBy: pkg.routedBy,
      ...(pkg.routing ? { routing: { option: pkg.routing.option, fallback: pkg.routing.fallback, ...(pkg.routing.reason ? { reason: pkg.routing.reason } : {}) } } : {}),
      cacheHitRatio: cacheHitRatio(tasks),
      conflicts: workerConflictReports(store, taskId).slice(-128).map(report => ({ targetRef: report.targetRef, codes: report.codes.slice(0, 32), ...(report.stepId ? { stepId: report.stepId } : {}), reportedAt: report.reportedAt })),
      reroutes: pkg.reroutes.slice(-64).map(({ at, from, to, reason }) => ({ at, from, to, reason: reason.slice(0, 512) })) };
  }
  private writeLive(taskId: string): boolean {
    const pending = this.pendingLive.get(taskId); if (!pending) return false;
    this.pendingLive.delete(taskId);
    this.options.store.put('worker_live', taskId, { ...pending.live, updatedAt: Date.now() } satisfies StoredLive);
    return true;
  }
  private flushLive(runId: string): void {
    this.liveTimers.delete(runId);
    try {
      let written = false;
      for (const [taskId, pending] of [...this.pendingLive]) if (pending.runId === runId) written = this.writeLive(taskId) || written;
      if (written) this.options.publish(runId);
    } catch { /* Live display cannot fail the worker or the run. */ }
  }
  /**
   * The recorded compile verdict for one worker candidate of this run when that verdict is `errors`.
   * Executing it would only reproduce the same CompileFailed on the host and open a repair blocker;
   * `not_run` is not a failure and stays executable (the host compile remains the real check).
   */
  failedCandidate(runId: string, ref: ArtifactRef): CandidateValidation | undefined {
    for (const task of runWorkerTasks(this.options.store, runId)) {
      const prefix = task.id + ':';
      const rows = this.options.store.db.prepare('SELECT data FROM records WHERE bucket=? AND id>=? AND id<?')
        .all('worker_candidate_call', prefix, prefix + '\uffff') as { data: string }[];
      for (const row of rows) {
        const receipt = JSON.parse(row.data) as WorkerCandidateReceipt;
        if ('payloadHash' in receipt && canonicalJson(receipt.artifactRef) === canonicalJson(ref) && receipt.validation?.validation === 'errors') return receipt.validation;
      }
    }
    return undefined;
  }
  /** Tasks of this run that saved exactly this candidate. */
  private candidateOwners(runId: string, ref: ArtifactRef): TaskRecord[] {
    const key = canonicalJson(ref);
    return runWorkerTasks(this.options.store, runId).filter(task =>
      (this.options.store.get<ArtifactRef[]>('worker_candidates', task.id) ?? []).some(value => canonicalJson(value) === key));
  }
  /** Read authority: any candidate a task of this run saved, whatever that task's state. Reading grants nothing else. */
  readsCandidate(runId: string, ref: ArtifactRef): boolean { return this.candidateOwners(runId, ref).length > 0; }
  /**
   * Execution authority. Saving a candidate — partial evidence of a cancelled, timed-out, failed, interrupted or
   * still-running task — grants none: the parent may execute only a candidate of a task that `succeeded` with a
   * complete result and was not rejected or superseded. The one exception is the worker doing the work: while it
   * runs (`executorTaskId`, checked again right before dispatch) it may execute its own candidates and those its
   * package saved earlier, which is the baseline it continues from.
   */
  authorizesCandidate(runId: string, ref: ArtifactRef, executorTaskId?: string): boolean {
    const executor = executorTaskId ? this.options.store.get<TaskRecord>('worker_task', executorTaskId) : undefined;
    const executorPackage = executor && executor.state === 'running' && executor.scope.runId === runId ? taskPackage(this.options.store, executor.id)?.workPackageId : undefined;
    return this.candidateOwners(runId, ref).some(task =>
      task.state === 'succeeded' && !task.result?.partial && task.acceptance !== 'rejected' && task.acceptance !== 'superseded'
      || executor?.state === 'running' && executor.scope.runId === runId && (task.id === executor.id || !!executorPackage && taskPackage(this.options.store, task.id)?.workPackageId === executorPackage));
  }
  /**
   * What the parent is told, unprompted, when a worker finishes.
   *
   * A task whose candidate does not compile is still announced — a worker that ends without the parent
   * hearing about it is a run that waits forever. What it is *not* announced as is a candidate ready for
   * review: `candidateReady` says so outright, and the compile verdict travels with the notice so the
   * parent sees the diagnostics in the same turn rather than executing something that cannot build.
   * The full record, including every artifact reference, stays available through aimo_subagent_results.
   */
  inbox(runId: string, limit = 16): { id: string; content: string }[] {
    // Sweep 11.35: read only this run's receipts. The run index names its tasks; their receipts are fetched by
    // primary key in one statement, still in receipt (rowid) order, so the result is what the bucket scan returned.
    const taskIds = runWorkerTasks(this.options.store, runId).map(task => task.id);
    const receipts = taskIds.length ? (this.options.store.db.prepare("SELECT data FROM records WHERE bucket='worker_inbox' AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
      .all(JSON.stringify(taskIds)) as { data: string }[]).map(row => JSON.parse(row.data) as Inbox) : [];
    return receipts.flatMap(receipt => {
      const task = this.options.store.get<TaskRecord>('worker_task', receipt.taskId);
      if (!task || task.scope.runId !== runId) return [];
      const validation = this.candidateValidation(task.id);
      const summary = projectWorkerTask(task, validation);
      if (summary.result) summary.result = { text: summary.result.text.slice(0, 1500), ...(summary.result.partial ? { partial: true } : {}), ...(summary.result.artifactRefs ? { artifactRefs: summary.result.artifactRefs } : {}), ...(validation ? { validation } : {}) };
      // Never `true` on an unchecked candidate: `not_run` means nothing was verified, not that it passed. Never `true`
      // on partial evidence either: a stopped task's candidate is readable, not ready to execute or accept.
      const complete = task.state === 'succeeded' && !summary.result?.partial;
      const candidateReady = !summary.result?.artifactRefs?.length ? undefined : complete && validation?.validation === 'compiled';
      const stop = this.options.store.get<WorkerStopAction>('worker_stop_action', runId + ':' + task.id);
      return [{ id: receipt.taskId + ':' + receipt.revision, content: JSON.stringify({
        ...summary, ...(candidateReady === undefined ? {} : { candidateReady }),
        ...(candidateReady === false ? { candidateNotice: !complete
          ? '任务未完成（' + task.state + '），这些候选只是部分证据（partial）：可以读取，但不能直接执行或接受；要用就派一个修复/续做任务并把它们放进 inputRefs。'
          : validation?.validation === 'errors'
          ? '候选未通过编译检查，不要直接执行：按 result.validation.diagnostics 的行列修好再用，或派一个修复任务。'
          : '候选未经过编译检查（' + (validation?.reason ?? 'unknown') + '），未检查不等于通过。' } : {}),
        ...(stop ? { stopRecovery: { stopReason: stop.stopReason, option: stop.option, applied: stop.applied, ...(stop.recoveryTaskId ? { recoveryTaskId: stop.recoveryTaskId } : {}) },
          ...(stop.recoveryTaskId ? { stopNotice: '该任务未交付就停下（' + stop.stopReason + '），已自动' + (stop.option === 'resume' ? '在原会话续跑' : '用同一模型新开 worker') + '（任务 ' + stop.recoveryTaskId + '），不要重复派发；其结果会单独回报。' } : {}) } : {}),
        packages: this.packageView(runId, [task.id]),
        usage: this.usageView(task.scope) }) }];
    }).slice(0, limit);
  }
  acknowledge(ids: string[]): void {
    this.options.store.transaction(() => { for (const key of ids) {
      const taskId = key.slice(0, key.lastIndexOf(':')); const receipt = this.options.store.get<Inbox>('worker_inbox', taskId);
      if (receipt && key === taskId + ':' + receipt.revision) this.options.store.delete('worker_inbox', taskId);
    } });
  }
  recoveries(runId: string): import('../pi.js').PiToolRecovery[] {
    // Tool receipts are keyed `runId:toolCallId`, so this run's are a key range, not a bucket scan.
    const receipts = prefixValues<WorkerToolReceipt>(this.options.store, 'worker_tool_receipt', runId + ':').filter(receipt => receipt.runId === runId);
    const recovered: import('../pi.js').PiToolRecovery[] = receipts.map(receipt => ({ runId, toolCallId: receipt.toolCallId, toolName: receipt.toolName, result: receipt.result, workerReceiptIds: receipt.workerReceiptIds }));
    const groups = new Map<string, TaskRecord[]>();
    for (const task of runWorkerTasks(this.options.store, runId)) {
      const group = groups.get(task.submissionKey) ?? []; group.push(task); groups.set(task.submissionKey, group);
    }
    for (const [callId, tasks] of groups) if (!receipts.some(receipt => receipt.toolCallId === callId)) {
      recovered.push({ runId, toolCallId: callId, toolName: 'aimo_delegate', result: this.list(tasks[0]!.scope, { taskIds: tasks.map(task => task.id) }), workerReceiptIds: this.inbox(runId, 512).filter(item => tasks.some(task => item.id.startsWith(task.id + ':'))).map(item => item.id) });
    }
    return recovered;
  }
  list(scope: TaskScope, request: WorkerResultRequest): WorkerTaskList {
    const current = this.options.store.get<number>('worker_cursor', scope.runId) ?? 0;
    if ((request.cursor ?? 0) > current) throw new OrchestrationError('worker_cursor_invalid');
    const all = this.manager.list(scope);
    const matching = request.taskIds?.map(taskId => this.manager.require(scope, taskId)) ?? all.filter(task => (task.eventSequence ?? 0) > (request.cursor ?? -1)).sort((a, b) => (a.eventSequence ?? 0) - (b.eventSequence ?? 0));
    const tasks = request.taskIds ? matching : matching.slice(0, 16);
    return { tasks: tasks.map(task => projectWorkerTask(task, this.candidateValidation(task.id))), nextCursor: !request.taskIds && matching.length > tasks.length ? tasks.at(-1)?.eventSequence ?? current : current, pending: all.filter(task => !terminal(task.state)).map(task => task.id) };
  }
  async results(record: RunRecord, request: WorkerResultRequest, signal?: AbortSignal): Promise<WorkerTaskList> {
    const scope = workerScope(record); const ids = request.taskIds ?? this.manager.list(scope).filter(task => !terminal(task.state)).map(task => task.id);
    if (request.wait && request.wait !== 'none' && ids.length) await this.manager.wait(scope, ids, request.wait, request.timeoutMs ?? 30_000, signal);
    return this.list(scope, request);
  }
  /**
   * Required results still waiting for the parent's decision. A succeeded baseline whose candidate was the input of a
   * correction the parent has already accepted in the same package is resolved by that acceptance (run a16daa18:
   * the parent rejected the baseline, then had to abandon it before completion) and is not listed here. Any other
   * pending or rejected required result still is; the acceptance records themselves are never rewritten.
   */
  pendingRequired(record: RunRecord): TaskRecord[] {
    const scope = workerScope(record), store = this.options.store;
    return this.manager.blockers(scope).filter(task => {
      if (task.state !== 'succeeded') return true;
      const link = taskPackage(store, task.id); const pkg = link ? getPackage(store, record.run.runId, link.workPackageId) : undefined;
      const candidates = (store.get<ArtifactRef[]>('worker_candidates', task.id) ?? []).map(ref => canonicalJson(ref));
      if (!pkg || !candidates.length) return true;
      return !pkg.taskIds.some(memberId => memberId !== task.id && this.manager.list(scope).some(member => member.id === memberId && member.acceptance === 'accepted' && member.input.inputRefs.some(ref => candidates.includes(canonicalJson(ref)))));
    });
  }
  control(record: RunRecord, request: WorkerControlRequest): WorkerTaskList {
    const scope = workerScope(record); for (const taskId of request.taskIds) this.manager.require(scope, taskId);
    for (const taskId of request.taskIds) {
      if (request.action === 'cancel') this.manager.cancel(scope, taskId);
      else if (request.action === 'steer') this.manager.steer(scope, taskId, request.message ?? '');
      else this.manager.decide(scope, taskId, request.action === 'accept' ? 'accepted' : request.action === 'reject' ? 'rejected' : 'superseded', request.expectedRevision ?? -1, task => {
        for (const ref of task.input.inputRefs) this.options.authorize(record, ref as ArtifactRef);
        if (task.input.planGeneration && task.input.planGeneration !== String(this.options.store.get<{ generation: number }>('task_plan', record.run.runId)?.generation)) fail(409, 'worker_plan_changed', 'conflict', 'Plan changed; inspect the candidate before applying it.');
      });
    }
    return this.list(scope, { taskIds: request.taskIds });
  }
  /**
   * The parent's control call. A steer is checked for undelegated artifact references before any task is steered
   * and gets its delivery record; every other action is `control` unchanged.
   */
  private controlTool(record: RunRecord, request: WorkerControlRequest): WorkerTaskList {
    if (request.action !== 'steer') return this.control(record, request);
    const scope = workerScope(record), tasks = request.taskIds.map(taskId => this.manager.require(scope, taskId));
    requireAuthorizedReferences(this.options.store, tasks.map(task => ({ texts: [request.message], refs: this.readableRefs(task) })), this.referenceAuthorized(record));
    for (const task of tasks) this.steerTask(scope, task.id, request.message ?? '', 'control');
    return this.list(scope, { taskIds: request.taskIds });
  }
  async tools(runId: string, runtime: ModelRuntime): Promise<ToolDefinition[]> {
    await runtime.refresh({ allowNetwork: false, providers: [...new Set(this.options.configuration.policy.allowed.map(model => model.provider))], signal: AbortSignal.timeout(10_000) });
    this.attach(runtime);
    const scope = workerScope(this.active(runId));
    this.manager.reopenRun(scope);
    // Restart sweep: a worker_stop outcome recorded before a crash but not yet applied is applied now (the gate is not asked again).
    for (const task of runWorkerTasks(this.options.store, runId))
      if (workerStopReason(task) && this.options.store.get('decision_gate_call', runId + ':worker_stop:' + task.id) && !this.options.store.get('worker_stop_action', runId + ':' + task.id))
        void this.workerStop(task.id).catch(() => { /* Reported to the parent as before. */ });
    const errorCode = (error: unknown) => error instanceof OrchestrationError ? error.code : error instanceof CloudError ? error.error.code : 'worker_tool_rejected';
    const tool = (name: WorkerToolReceipt['toolName'], schema: Parameters<typeof modelToolSchema>[0], description: string, call: (id: string, args: unknown, signal?: AbortSignal) => WorkerTaskList | Promise<WorkerTaskList>, prepare?: (id: string, args: unknown) => Promise<unknown>): ToolDefinition => ({
      name, label: name, description, parameters: modelToolSchema(schema) as never,
      execute: async (callId, args, signal) => {
        try {
          const checked = assertContract(schema, args); const key = runId + ':' + callId; const payloadHash = digest({ name, args: checked });
          const prior = this.options.store.get<WorkerToolReceipt>('worker_tool_receipt', key);
          if (prior && prior.payloadHash !== payloadHash) throw new OrchestrationError('worker_tool_replay_conflict');
          const save = (result: WorkerTaskList) => {
            const workerReceiptIds = this.inbox(runId, 512).filter(item => result.tasks.some(task => terminal(task.state) && item.id.startsWith(task.taskId + ':'))).map(item => item.id);
            const projected = { ...result, packages: this.packageView(runId, result.tasks.map(task => task.taskId)), usage: this.usageView(workerScope(this.active(runId))) };
            this.options.store.put('worker_tool_receipt', key, { runId, toolCallId: callId, toolName: name, payloadHash, result: projected, workerReceiptIds } satisfies WorkerToolReceipt); return projected;
          };
          // Asynchronous preparation (routing gates) happens before the receipt transaction and is itself persisted.
          if (!prior && prepare) await prepare(callId, checked);
          const result = prior ? prior.result : name === 'aimo_subagent_results'
            ? save(await call(callId, checked, signal))
            : this.options.store.transaction(() => {
              const output = call(callId, checked, signal);
              if (output instanceof Promise) throw new OrchestrationError('worker_mutation_must_be_synchronous');
              return save(output);
            });
          const taskIds = new Set(((result as { tasks?: WorkerTaskSummary[] })?.tasks ?? []).filter(task => terminal(task.state)).map(task => task.taskId));
          const workerReceiptIds = this.inbox(runId, 512).filter(item => taskIds.has(item.id.slice(0, item.id.lastIndexOf(':')))).map(item => item.id);
          // Receipts retain their observed usage (or legacy budget) on replay; older ones gain a current, timestamped observation.
          const projected = 'usage' in result || 'budget' in result ? result : { ...result, usage: this.usageView(workerScope(this.active(runId))) };
          return { content: [{ type: 'text', text: JSON.stringify(projected) }], details: { workerReceiptIds } };
        }
        catch (error) {
          const code = errorCode(error);
          const message = name === 'aimo_subagent_control' && code === 'worker_not_running' ? terminalSteerGuidance : error instanceof CloudError ? code + ': ' + error.error.message : code;
          let usage: WorkerUsage | undefined;
          try { usage = this.usageView(workerScope(this.active(runId))); } catch { /* Unavailable/unauthorized scope is not a usage observation. */ }
          return { content: [{ type: 'text', text: usage ? message + '\n' + JSON.stringify({ usage }) : message }], details: { aimoErrorCode: code, ...(usage ? { usage } : {}) } };
        }
      },
    });
    const tools = [
      tool('aimo_delegate', 'WorkerDelegateRequest', delegationGuidance + '\nConfigured model hints: ' + JSON.stringify({ ...workerModelCatalog(this.policy(this.active(runId))), policyRevision: this.policy(this.active(runId)).revision, presets: allowedPresets(this.options.configuration.policy, this.policy(this.active(runId))), thinkingByModel: this.options.configuration.policy.thinkingByModel ?? {}, routing: this.routingHint(this.active(runId)), usagePolicy: this.manager.usagePolicy() }),
        (callId, raw) => this.dispatch(this.active(runId), callId, raw as WorkerDelegateRequest),
        (callId, raw) => this.planDispatch(this.active(runId), callId, raw as WorkerDelegateRequest)),
      tool('aimo_subagent_results', 'WorkerResultRequest', 'Read available child results without another model call. Default to wait:\'none\': it returns whatever is ready and costs nothing to repeat. Use a wait only when there is no independent work left this turn, and then once \u2014 a second wait is a turn spent watching. Review returned candidates and their revisions before deciding how to integrate them; host execution remains with the parent.', async (_id, raw, signal) => this.results(this.active(runId), raw as WorkerResultRequest, signal)),
      tool('aimo_subagent_control', 'WorkerControlRequest', 'Cancel work, steer a queued/running child, or accept/reject a reviewed candidate with expectedRevision. Terminal tasks stay terminal; a diagnosed repair can be a new aimo_delegate task with the old candidate in inputRefs, followed by explicit decisions on both results.', (_id, raw) => this.controlTool(this.active(runId), raw as WorkerControlRequest)),
      {
        name: 'aimo_package_review', label: 'aimo_package_review',
        description: 'Record your post-check of a work package that reported complete (after reading its evidence). verdict=revise keeps its host writes and sends the concrete difference to the same model: its worker while still running, otherwise a new worker of the same package. verdict=undo is an explicit decision that the approach is wrong: it is recorded with your reason, then each host write of the package is undone through its undo checkpoint (only when no later write on that document followed; Grasshopper has no reliable undo and is reported as refused). A passing package needs no call here; accept required candidates with aimo_subagent_control.',
        parameters: { type: 'object', properties: { taskId: modelToolSchema('ProtocolId'), verdict: { type: 'string', enum: ['revise', 'undo'] }, reason: { type: 'string', minLength: 1, maxLength: 1000 }, difference: { type: 'string', minLength: 1, maxLength: 16384 } }, required: ['taskId', 'verdict', 'reason'], additionalProperties: false } as never,
        execute: async (callId, raw, signal) => {
          try {
            const decision = await this.reviewPackage(this.active(runId), callId, raw as { taskId: string; verdict: 'revise' | 'undo'; reason: string; difference?: string }, signal);
            const listed = decision.taskIds?.length ? this.list(scope, { taskIds: decision.taskIds }) : undefined;
            return { content: [{ type: 'text', text: JSON.stringify({ decision, ...(listed ? { tasks: listed.tasks } : {}), packages: this.packageView(runId, [decision.taskId]) }) }], details: {} };
          } catch (error) {
            const code = errorCode(error);
            return { content: [{ type: 'text', text: error instanceof CloudError ? code + ': ' + error.error.message : code }], details: { aimoErrorCode: code } };
          }
        },
      } satisfies ToolDefinition,
    ];
    recordWorkerPolicySnapshot(this.options.store, runId, this.policy(this.active(runId)), { runtime, toolNames: tools.map(tool => tool.name), exposureScope: 'bridge_returned' });
    return tools;
  }
}

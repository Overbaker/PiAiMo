// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { closeProjectFolders } from './project-folders/service.js';
import { CloudServices } from './services/index.js';
import { inspectRhinoCode, rhinoRoutingRefusal } from './rhino-code-validation.js';
import { consultHostDelivery, createPiHostDeliveryPort, hostDeliveryEnabled, hostDeliveryRequired, type HostDeliveryDecision, type HostDeliveryPort } from './decisions/host-delivery.js';
import { CompletionBlockedError } from './workflow-errors.js';
import { skillCatalogForTarget } from './workspace/skills.js';
import { isLanguageSupportOperation } from './execution-tools.js';
import { detailTransferContext, expandDetailTransferBaseline } from './detail-transfer-context.js';
import { evaluateDetailTransferValidation, hasDetailTransferBaseline, normalizeSkippedCoverage } from './detail-transfer-validation.js';
import { prepareCodeRun, type PreparedCodeRun } from './composed-code.js';
import {readArtifactContext} from './artifact-context.js';
import {recordWorkerPolicySnapshot,workerModelCatalog,recordOrchestrationDecision,UNEXPLAINED,runWorkerTasks,rebuildWorkerTaskIndexes} from './subagents/policy-projection.js';
import type { OrchestrationDecision } from './subagents/policy-projection.js';
import {routeContext} from './route-observation.js';
import { continuationChain, continuationProjection, continuationFacts, serializeProjection, admissionAncestry, isNonvisualDiagnostic, requestedModelFile, declinesRhinoModelUpload, requestsLightweightDelivery } from './continuation-evidence.js';
import { operationPreflight } from './operation-preflight.js';
import { AGENT_BLOCKED_OPERATIONS, AGENT_OPERATION_GUIDANCE } from './agent-operation-policy.js';
import { changesVisualResult, isTrustedReadOnlyInspection, observedReadOnlyOperations } from './visual-policy.js';
import { VisualWorkflow } from './visual-workflow.js';
import { isTrustedViewPreparation } from './visual-policy.js';
import { WorkflowFailures } from './workflow-blockers.js';
import { completionReport, decideRecovery, waitForRecovery } from './workflow-recovery.js';
import { TaskProgress, loadTodoReducer } from './task-progress.js';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { endMarkerId, readBoundary } from './transcript-boundaries.js';
import { cleanupForkStaging, installFork, readSourceSnapshot, selectForkLeaf, snapshotPath } from './fork-transcripts.js';

/** D17: what a forked conversation's model is told about the history it inherited. */
const INHERITED_HISTORY_GUIDANCE = 'History through the recorded fork boundary is inherited reference material. No target, worker, execution or filesystem authority was inherited. Use only this conversation\'s current working set and explicitly authorized inputs. Historical executions must not be replayed; unresolved source work remains owned by the source conversation. A transcript fork is not a host-document or project-filesystem snapshot.';
import { join, win32 } from 'node:path';
import { assertContract, assertSchema, ContractValidationError, executionDigest, canonicalJson, programReferences } from '@aimo/contracts';
import * as contracts from '@aimo/contracts';
import type { RunLineage, ConversationSummary, Artifact, ArtifactRef, Board, BoardPatch, CloseTrackingRequest, CloseTransferRequest, Conversation, CreateConversationRequest, ExecutionResult, InputAnswer, InputBinding, InputQuestion, InputResponseRequest, Message, OperationOrCode, Project, ResumeRequest, Run, RunIntent, RunReceipt, SessionRunContext, TargetAddress, TargetRecoveryRequest } from '@aimo/contracts';
import { Artifacts } from './artifacts.js';
import { LocalTransfers } from './local-transfers.js';
import { Auth } from './auth.js';
import type { Account, Actor, DeviceRecord } from './auth.js';
import { DeviceGateway } from './gateway.js';
import { bundleRef, declarationsSchema, deliverySummary, parseDeliverySummary, EmbeddedPi, loadBundle, type DeliveryDeclaration } from './pi.js';
import { IntentScopeSuggestions, type IntentScopePort } from './decisions/intent-scope.js';
import { parseAnchorJson, type AnchorV1 } from './anchor-entities.js';
import { RowCompositions, createPiCompositionGatePort, type CompositionGatePort } from './row-composition.js';
import { CanvasAgentActions, type AgentAuthor } from './canvas-agent-actions.js';
import { publishRowMessage } from './row-messages.js';
import type { ExecutionDeclarations, ManagedBundle, PiConfiguration, PiFactory, PiSession, PiToolRecovery, PiOpenOptions } from './pi.js';
import { findExecutionOperation, isPythonOperation } from './execution-tools.js';
import { managedOutputError, managedSaveSuffix } from './document-save-operations.js';
import type { ExecutionToolSurface, SurfaceRefresh } from './execution-tools.js';
import { actionObservation, reuseActionObservation, type ActionObservation } from './action-observation.js';
import type { AgentModelGeneration, ConversationRecord, ExecutionRecord, InputAnswerRecord, RunRecord, TargetReference } from './records.js';
import { CloudError, Store, digest, fail, id, now } from './store.js';
import { contextEconomy, cooperationEconomy, isGenerationTool, recordDiagnostic, recordTiming } from './workflow-metrics.js';
import { traceToolCallId } from './task-trace.js';
import { observeTaskStage } from './task-trace.js';
import { projectExecutionContext } from './execution-context.js';
import type { PiDiagnostic, TimingPhase } from './workflow-metrics.js';
import { ExecutionNotices, USER_ACTION_CALL, type NoticeActionLink } from './execution-notices.js';
import { syncPackageReceipts } from './subagents/execution-receipts.js';
import { loadAuthorizedProgram, prepareProgram, publishParameterProgram } from './parameter-programs.js';
import { openProgramSession } from './program-session.js';
import { openWorkflowSession } from './design-workflows/run-session.js';
import type { WorkflowExecutionRecord } from './design-workflows/runs.js';
import { WorkingSets, requireWorkingTarget, targetIdentity, bindRhinoOutput, ghRhinoWriteTarget, completeRhinoOutput } from './working-set.js';
import { approvalModeOf, resolveApprovalMode, deferrable, deferQuestions, DEFERRED_GUIDANCE, recordDeferredAnswer, deferredAnswerItems, markDeferredDelivered, undeliveredDeferredAnswers } from './approval-mode.js';
import { mutatingGeneration } from './host-scope-generation.js';
import { redundantRhinoDeliveryPreference, inferRequirements, isContinuation, namedScopeAuthorized, chainInstructionAuthorized, rhinoModelingInstruction, equivalentScope, chainRequestsModelGeneration } from './task-intent.js';
import { CloudSubagents, workerScope } from './subagents/bridge.js';
import type { CompileSidecar } from './subagents/compile-sidecar.js';
import type { PackageUndoOutcome, WorkerServiceOptions } from './subagents/bridge.js';
import type { DecisionPort } from './subagents/decision-gates.js';
import { createPiGenerationGatePort, generationGateSettingsFromEnv, resolveGateModel, type GenerationGatePort } from './decisions/generation-options.js';
import { consultParentTier, createPiParentTierPort, FAST_PARENT_THINKING, type ParentTierPort } from './decisions/parent-tier.js';
import { ExperienceLibraries, experienceBackfillFromEnv, type ExperienceOptions } from './experience/libraries.js';
import { createPiExperienceGatePort, experienceGateSettingsFromEnv } from './experience/gate.js';
import { workerHostTools, isWorkerCall, type WorkerHostPort } from './subagents/worker-host-tools.js';
import type { WorkPackage } from './subagents/work-packages.js';
import { executionWrites, operationMatchesTarget } from './execution-tools.js';
import { DesignResourceGraph } from './design-workflows/resource-graph.js';
import { trackRunDocuments, trackedDocument } from './design-workflows/document-lineage.js';
import { readViewCapture } from './canvas/view-capture.js';
import { frozenIntentPrompt } from './design-workflows/intent-links.js';
import { ProjectKnowledge } from './knowledge/service.js';
import { backfillProjectPreviews, noteDeliverablePreview } from './project-preview.js';
import type { KnowledgeServiceOptions } from './knowledge/service.js';
import type { LearningFactory, LearningHooks } from './learning/ports.js';
import type { ProjectWorkspace, ProjectWorkspaceSession } from './workspace/index.js';
import { sharedFaultLog } from './diagnostics.js';
import { AGENT_GENERATION_CREDITS, HybridModelingBridge, importedDimensions, readHybridModelingFlag, readTripoGeneration } from './hybrid-modeling/bridge.js';
import { FACE_TIERS, FALLBACK_FACE_TIER } from './decisions/generation-options.js';
import { CanvasGenerationPlacer } from './canvas/model-generation-placement.js';
import type { HybridOptions } from './hybrid-modeling/bridge.js';
import { hybridWorkerTools } from './hybrid-modeling/tools.js';

/** `states`: fact states acknowledged as delivered to the model (the projection's, then each durable update). */
interface ContinuationProjectionRecord { runId: string; projection: string; createdAt: string; states: Record<string, string>; facts: contracts.ContinuationFact[]; }
/** Provenance of one aimo_read_history result: what was read, for whom; re-checked before every later request. */
interface HistoryReadRecord { runId: string; toolCallId: string; principalId: string; projectId: string; conversationId: string; messageIds: string[]; readAt: string; }
const PUBLIC_CONTINUATION_FACTS = 64, CONTINUATION_FACT_PAGE = 256, HISTORY_INDEX_PAGE = 64;
export interface ServiceOptions {
  /** D11: optional test/embedded port; production uses workers.json's fast tier. */
  compositionGate?: CompositionGatePort;
  intentScopeGate?: IntentScopePort;
  /** Project folders and sandboxed Pi built-in tools (aimo-ai-native-workstudio 2.x/3.x). Absent: the feature switch is off. */
  projectWorkspace?: ProjectWorkspace;
  /** Hybrid modeling bridge; defaults to AIMO_HYBRID_MODELING=1, otherwise off. */
  hybridModeling?: boolean | Omit<HybridOptions, 'enabled'>;
  /** `generation_options` gate port (tests: scripted). Absent: the fast-tier worker model through the Pi runtime when both are configured, else fallback decisions. */
  generationGate?: GenerationGatePort;
  /** `parent_tier` gate port; absent with workers and a Pi runtime, the fast-tier worker model is asked. */
  parentTierGate?: ParentTierPort;
  /** E23: one additive delivery decision per accepted run, alongside parent_tier. */
  hostDeliveryGate?: HostDeliveryPort;
  hostDeliveryEnabled?: boolean;
  /** Automatic experience libraries (default on; `false` = `AIMO_EXPERIENCE_AUTO=0`). Tests pass a scripted `gate`; absent: the fast-tier worker model through the Pi runtime when both are configured, else no automatic capture. */
  experience?: Partial<ExperienceOptions> | false;
  decisions?: DecisionPort; learningFactory?: LearningFactory; knowledge?: KnowledgeServiceOptions; workers?: WorkerServiceOptions; compileSidecar?: CompileSidecar; taskProgress?: boolean; dataDirectory: string; initialize?: boolean; publicUrl: string; accounts: Account[]; pi?: PiConfiguration; piFactory?: PiFactory; skillManifest?: string; retainedEvents?: number; maxDatabaseBytes?: number; maxVolumeBytes?: number; maxFileBytes?: number; maxStorageBytes?: number; }
interface InputWaiter { resolve: (value: unknown) => void; reject: (error: unknown) => void; }
interface StreamProjection { conversationId: string; afterMessageId: string | null; message: Message; }
/** 7.2: the durable outcome of one call's declarations, so replay neither re-applies nor forgets a refusal. */
interface DeclarationRecord { runId: string; toolCallId: string; hash: string; accepted: boolean; error?: { code: string; message: string }; at: string }
/** The start-up capture backfill waits this long so the model runtime is loaded and the first runs are served first. */
const EXPERIENCE_BACKFILL_DELAY_MS = 30_000;
const userPrincipal = (actor: Actor): string => actor.kind === 'user' ? actor.principalId : fail(403, 'user_required', 'auth', 'A user must select the device.');
export class AiMoSessionService {
  readonly canvasActions: CanvasAgentActions;
  readonly composition: RowCompositions;
  readonly intentScope: IntentScopeSuggestions;
  readonly services: CloudServices;
  readonly store: Store; readonly auth: Auth; readonly artifacts: Artifacts; readonly devices: DeviceGateway; readonly pi: PiFactory; readonly bundle: ManagedBundle;
  readonly deviceInputs: LocalTransfers;
  private readonly loops = new Map<string, { session?: PiSession; promise: Promise<void> }>();
  private readonly parentTierGate?: ParentTierPort;
  private readonly hostDeliveryGate?: HostDeliveryPort;
  private readonly fastParentModel?: { provider: string; id: string };
  private readonly actionObservations = new Map<string, ActionObservation>();
  private readonly inputWaiters = new Map<string, InputWaiter>();
  private readonly targetRecoveryWaiters = new Map<string, { resolve(): void; reject(error: Error): void }>();
  private readonly targetRecoveryRefreshes = new Map<string, Promise<Run>>();
  private readonly targetRecoveryTurns = new Map<string, { timer?: ReturnType<typeof setTimeout>; forced: boolean }>();
  private readonly userReconciliations = new Map<string, { hash: string; promise: Promise<contracts.Run> }>();
  /** Runs whose model loop is finalizing: no new notice action is admitted, and finished results are reported undelivered. */
  private readonly noticeFinishing = new Set<string>();
  private stopping = false;
  /** Startup marks every device offline until it reconnects; offline only counts as host evidence after this settles. */
  private readonly startedAt = Date.now();
  private experienceBackfill?: ReturnType<typeof setTimeout>;
  readonly progress: TaskProgress;
  readonly failures: WorkflowFailures;
  readonly notices: ExecutionNotices;
  readonly visual: VisualWorkflow;
  readonly workers?: CloudSubagents;
  readonly knowledge?: ProjectKnowledge;
  readonly learning?: LearningHooks;
  readonly experience?: ExperienceLibraries;
  readonly hybrid?: HybridModelingBridge;
  constructor(readonly options: ServiceOptions) {
    this.store = new Store(options.dataDirectory, options.initialize, options.maxDatabaseBytes, options.retainedEvents, options.maxVolumeBytes);
    cleanupForkStaging(join(this.store.directory, 'transcripts'));
    this.failures = new WorkflowFailures(this.store);
    this.notices = new ExecutionNotices({ store: this.store, observed: deviceId => this.devices.observed(deviceId), viewAdmissible: (execution, ids) => this.noticeViewAdmissible(execution, ids),
      delivering: runId => this.loops.has(runId) && !this.noticeFinishing.has(runId) });
    this.visual = new VisualWorkflow(this.store);
    this.progress = new TaskProgress(this.store, options.taskProgress ?? process.env.AIMO_TASK_PROGRESS === '1');
    this.auth = new Auth(this.store, options.accounts);
    this.pi = options.piFactory ?? new EmbeddedPi(options.pi ?? {}); this.bundle = loadBundle(options.skillManifest);
    this.artifacts = new Artifacts(this.store, this.auth, options.publicUrl, artifact => this.artifactAvailable(artifact), options.maxFileBytes, options.maxStorageBytes);
    // Projects whose images predate the preview pointer get one once; a failure only costs thumbnails.
    try { backfillProjectPreviews(this.store, ref => this.artifacts.get(ref)); }
    catch { this.store.put('storage_meta', 'project_preview_backfill_error', { error: 'backfill_failed', at: new Date().toISOString() }); }
    this.devices = new DeviceGateway(this.store, this.auth, options.publicUrl, record => this.executionChanged(record), (record, result) => this.validateExecutionResult(record, result));
    this.deviceInputs = new LocalTransfers(this.store, this.auth, this.devices, options.publicUrl);
    if (options.knowledge) this.knowledge = new ProjectKnowledge(this.store, this.auth, this.artifacts, options.knowledge);
    if (options.learningFactory) {
      try { this.learning = options.learningFactory({ store: this.store, auth: this.auth, artifacts: this.artifacts, knowledgeDriver: this.knowledge?.indexDriver() }); }
      catch { this.store.put('learning_health', 'startup', { error: 'initialization_failed' }); }
    }
    if (options.experience !== false) {
      // Automatic experience libraries: the capture gate uses the fast-tier worker model through the service's own Pi runtime.
      // `runtime` is an optional PiFactory method; a factory may carry a same-named non-function field (test fakes), which is no runtime.
      // Setup failure only disables the libraries: it must never abort service construction (a throw here once left
      // CloudLearning's pump timer running and hung the process).
      try {
        const factory = options.piFactory, runtimeMethod = factory?.runtime;
        const gateRuntime = typeof runtimeMethod === 'function' ? () => runtimeMethod.call(factory) : undefined;
        const gate = options.experience?.gate ?? (options.workers && gateRuntime ? createPiExperienceGatePort({ runtime: gateRuntime, policy: options.workers.policy }) : undefined);
        this.experience = new ExperienceLibraries({ store: this.store, auth: this.auth, artifacts: this.artifacts }, { enabled: options.experience?.enabled ?? true, ...(gate ? { gate } : {}),
          gateSettings: options.experience?.gateSettings ?? experienceGateSettingsFromEnv(), ...(options.experience?.recallBytes !== undefined ? { recallBytes: options.experience.recallBytes } : {}) });
        // Captures that fell back for a transient reason (e.g. the 1500 ms timeouts before 2026-09-29) get their one
        // retry shortly after start, sequentially and bounded; an injected (test) gate backfills only when asked.
        const backfill = options.experience?.backfill ?? (options.experience?.gate ? false : experienceBackfillFromEnv());
        if (backfill && this.experience.autoCapture) {
          const experience = this.experience;
          this.experienceBackfill = setTimeout(() => {
            this.experienceBackfill = undefined;
            void experience.backfill(backfill).then(report => { if (!this.stopping) this.store.put('experience_health', 'backfill', { ...report, at: new Date().toISOString() }); }).catch(() => undefined);
          }, EXPERIENCE_BACKFILL_DELAY_MS);
          this.experienceBackfill.unref?.();
        }
      } catch { this.store.put('experience_health', 'startup', { error: 'initialization_failed', at: new Date().toISOString() }); }
    }
    {
      // Simple runs open the parent on the fast-tier worker model (`parent_tier` gate); no gate keeps the strong parent.
      const runtime = typeof options.piFactory?.runtime === 'function' ? options.piFactory.runtime.bind(options.piFactory) : undefined;
      this.parentTierGate = options.parentTierGate ?? (options.workers && runtime ? createPiParentTierPort({ runtime, policy: options.workers.policy }) : undefined);
      this.hostDeliveryGate = (options.hostDeliveryEnabled ?? hostDeliveryEnabled())
        ? options.hostDeliveryGate ?? (options.workers && runtime ? createPiHostDeliveryPort({ runtime, policy: options.workers.policy }) : undefined)
        : undefined;
      this.fastParentModel = options.workers ? resolveGateModel(options.workers.policy) : undefined;
      // Load the model runtime now so the first gate call does not pay for it inside its deadline.
      if ((this.parentTierGate || this.hostDeliveryGate) && runtime) void runtime().catch(() => undefined);
    }
    const owner = this;
    this.canvasActions = new CanvasAgentActions(this);
    this.intentScope = new IntentScopeSuggestions(this, options.intentScopeGate);
    const compositionRuntime = typeof this.pi.runtime === 'function' ? this.pi.runtime.bind(this.pi) : options.pi?.modelRuntime ? async () => options.pi!.modelRuntime! : undefined;
    this.composition = new RowCompositions(this, options.compositionGate ?? (options.workers && compositionRuntime ? createPiCompositionGatePort({ runtime: compositionRuntime, policy: options.workers.policy }) : undefined));
    this.services = new CloudServices({ store: this.store, auth: this.auth, artifacts: this.artifacts, devices: this.devices, get bundle() { return owner.bundle; },
      progress: this.progress, failures: this.failures, notices: this.notices, visual: this.visual, deviceInputs: this.deviceInputs,
      options, inputWaiters: this.inputWaiters, noticeFinishing: this.noticeFinishing,
      get workers() { return owner.workers; }, get learning() { return owner.learning; }, get experience() { return owner.experience; } });
    const hybrid = options.hybridModeling ?? readHybridModelingFlag();
    if (hybrid) {
      const tripo = typeof hybrid === 'object' && hybrid.tripo ? hybrid.tripo : readTripoGeneration();
      // Canvas 11.8 generation_options gate: the fast-tier worker model sees the card through the service's own Pi runtime.
      const runtime = typeof options.piFactory?.runtime === 'function' ? options.piFactory.runtime.bind(options.piFactory) : undefined;
      const generationGate = options.generationGate ?? (typeof hybrid === 'object' ? hybrid.generationGate : undefined)
        ?? (options.workers && runtime ? createPiGenerationGatePort({ runtime, policy: options.workers.policy }) : undefined);
      this.hybrid = new HybridModelingBridge(this.store, this.artifacts, { generationGateSettings: generationGateSettingsFromEnv(), ...(typeof hybrid === 'object' ? hybrid : {}), ...(tripo ? { tripo } : {}), ...(generationGate ? { generationGate } : {}), enabled: true });
      // Canvas 11.8: finished canvas generations are placed beside their source card and linked by the service, also
      // with no browser open; results that finished before a restart are placed now (idempotent).
      const placer = new CanvasGenerationPlacer(this.store, new DesignResourceGraph(this.store, (a, p) => this.project(a, p), this.artifacts));
      this.hybrid.canvasPlacer = job => placer.place(job);
      this.hybrid.replayCanvasPlacements();
    }
    if (options.workers) this.workers = new CloudSubagents({ store: this.store, artifacts: this.artifacts,
      candidates: new Artifacts(this.store, this.auth, options.publicUrl, () => {}, options.maxFileBytes, options.maxStorageBytes), configuration: options.workers,
      authorize: (record, ref) => { this.auth.authorize({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId); if (ref) this.authorizedRunArtifact(record, ref); },
      referenceAuthorized: (record, artifactId) => this.authorizedRunArtifactId(record, artifactId),
      publish: runId => this.workerChanged(runId),
      ...(options.compileSidecar ? { compileSidecar: options.compileSidecar } : {}),
      ...(this.progress.enabled ? { progress: this.progress } : {}),
      ...(options.decisions ? { decide: options.decisions } : {}),
      undo: (record, pkg, decisionKey, signal) => this.undoPackage(record, pkg, decisionKey, signal),
      workspace: record => this.workspaceSession(record),
      skillCatalog: async record => { const target = record.run.selectedTarget; return target ? skillCatalogForTarget(target, (await this.devices.discover(target.deviceId, target)).capabilities) : undefined; },
      tools: (task, record) => [...(this.knowledge ? [this.knowledge.tool(record, task.input.inputRefs as ArtifactRef[])] : []), ...workerHostTools(this.store, this.workerHostPort(), task), ...(this.hybrid ? hybridWorkerTools(this.hybrid, task, record, callId => this.assertTargetAuthorized(this.store.require<RunRecord>('run', task.scope.runId), 'w:' + task.id + ':' + callId)) : [])],
      // The run's frozen recall block reaches each worker's task context, marked as reference data (experience D5).
      context: (_task, record) => { const recalled = this.experience?.recalledText(record.run.runId); return recalled ? { recalledExperience: recalled } : undefined; },
      wrapStream: (task, stream) => this.learning?.wrapStream({ principalId: task.scope.principalId, projectId: task.scope.projectId }, stream) ?? stream,
    });
    // Without the worker service nobody runs its restart scan, yet continuation and run diagnostics still read worker
    // history through the run index. Rebuild it here so records an older release left without index rows stay visible.
    else rebuildWorkerTaskIndexes(this.store, this.store.all<import('@aimo/agent-orchestrator').TaskRecord>('worker_task'));
    // Recovery reads facts only. No prompt, submit, or automatic continuation runs at startup.
    for (const record of this.store.all<RunRecord>('run')) if (!record.durable && record.run.phase !== 'terminal') {
      record.modelState = 'stopped'; record.run.cancelSummary.modelStopped = true;
      record.run.phase = record.run.executionSummaries.some(e => e.outcome === 'unknown') ? 'recovery_required' : 'interrupted';
      if (this.workers) record.run.workerTasks = this.workers.snapshot(record.run.runId);
      this.saveRun(record);
      // A question left open by a stop is still the next thing the user must act on. Re-announcing
      // it puts the original request back on the workbench instead of leaving the conversation
      // ending on an aborted turn, and it keeps the same inputRequestId so the answer still binds.
      if (record.run.inputRequest?.status === 'open') this.store.append(record.run.conversationId, 'input.requested', record.run.inputRequest, record.run.runId);
    }
    this.notices.recover();
  }
  project(actor: Actor, projectId: string): Project { return this.services.project(actor, projectId); }
  updateProjectSettings(actor: Actor, projectId: string, request: contracts.ProjectSettingsUpdate): Project { return this.services.updateProjectSettings(actor, projectId, request); }
  workerModels(actor: Actor): import('@aimo/contracts').WorkerModelCatalog {
    this.auth.session(actor);
    const policy = this.options.workers?.policy;
    return workerModelCatalog(policy);
  }
  controlWorker(actor: Actor, runId: string, request: import('@aimo/contracts').WorkerControlRequest): import('@aimo/contracts').WorkerTaskList {
    const record = this.getRun(actor, runId);
    if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator controls its workers.');
    if (!this.workers) fail(503, 'workers_unavailable', 'capability', 'Worker execution is disabled.');
    return this.workers.control(record, request);
  }
  private workerChanged(runId: string): void {
    const record = this.store.get<RunRecord>('run', runId); if (!record) return;
    record.run.workerTasks = this.workers!.snapshot(runId);
    if (record.run.phase !== 'terminal') this.saveRun(record); else this.store.put('run', runId, record);
  }
  createProject(actor: Actor, name: string): Project { return this.services.createProject(actor, name); }
  /**
   * 3.1/3.2: the same project sandbox tools and skills for the parent session and its workers. Saved design workflows
   * and parameter-program reruns keep their fixed tool sets. Preparing the folder happens before the first model request.
   */
  private async workspaceSession(record: RunRecord): Promise<ProjectWorkspaceSession | undefined> {
    const workspace = this.options.projectWorkspace;
    if (!workspace || record.run.frozenInput.programArtifactRef || this.store.get<WorkflowExecutionRecord>('design_workflow_run', record.run.runId)) return undefined;
    try { return await workspace.session(record.projectId); }
    catch (error) { sharedFaultLog.record(error, id(), { operationId: 'projectWorkspace' }); fail(503, 'project_workspace_unavailable', 'capability', 'The project folder or its sandbox is unavailable; the run cannot use project files.'); }
  }
  board(actor: Actor, boardId: string): Board { return this.services.board(actor, boardId); }
  createBoard(actor: Actor, projectId: string, name: string): Board { return this.services.createBoard(actor, projectId, name); }
  patchBoard(actor: Actor, boardId: string, request: BoardPatch, author?: AgentAuthor): Board {
    assertContract('BoardPatch', request);
    return this.store.transaction(() => {
      const board = this.services.patchBoard(actor, boardId, request);
      if (actor.kind === 'user') this.canvasActions.recordBoardAuthors(boardId, request, author ?? { kind: 'human', principalId: actor.principalId, at: now() });
      return board;
    });
  }
  async suggestAnchorScope(actor: Actor, projectId: string, request: contracts.AnchorScopeSuggestionRequest): Promise<contracts.AnchorScopeSuggestion> {
    assertContract('AnchorScopeSuggestionRequest', request);
    return this.intentScope.suggest(actor, projectId, request);
  }
  /** Human and agent confirmations share immutable publication; only the trusted server chooses the author. */
  publishAnchor(actor: Actor, projectId: string, request: { content: string; parentAnchorRef?: ArtifactRef | null }, author?: AgentAuthor): ArtifactRef {
    this.project(actor, projectId);
    if (actor.kind !== 'user') fail(403, 'anchor_user_required', 'auth', 'Anchor publication requires a project principal.');
    assertContract('AnchorPublishRequest' as contracts.SchemaName, request);
    return this.store.transaction(() => {
      const stamped = author ?? { kind: 'human' as const, principalId: actor.principalId, at: now() };
      const ref = this.artifacts.createAnchor(projectId, '', request.content, stamped, request.parentAnchorRef ?? null);
      this.canvasActions.recordAnchor(projectId, request.parentAnchorRef ?? null, ref, stamped);
      const anchor = parseAnchorJson(request.content) as AnchorV1;
      if (stamped.kind === 'human' && anchor.kind === 'intent' && anchor.constraint && 'text' in anchor.constraint)
        this.intentScope.recordOverride(actor.principalId, projectId, anchor.target, anchor.constraint.text, 'persistent');
      return ref;
    });
  }
  createConversation(actor: Actor, projectId: string, request: CreateConversationRequest): Conversation {
    this.project(actor, projectId); this.store.admit(); if (request.selectedTarget) this.validateTarget(actor, projectId, request.selectedTarget);
    const conversationId = id(); const timestamp = now();
    const record: ConversationRecord = { ...(actor.kind === 'user' ? { principalId: actor.principalId } : {}), summary: { conversationId, projectId, title: request.title, createdAt: timestamp, updatedAt: timestamp }, agentId: id(), transcriptPath: join(this.store.directory, 'transcripts', conversationId + '.jsonl'), ...(request.selectedTarget ? { selectedTarget: request.selectedTarget } : {}) };
    this.store.put('conversation', conversationId, record); return this.conversation(actor, conversationId);
  }
  /**
   * Pi-style fork: a new conversation of the same project whose transcript is the source path up to the
   * run's boundary, and whose working set starts as a copy of the source's current scope.
   */
  forkConversation(actor: Actor, sourceRun: RunRecord): { conversationId: string; boundaryEntryId: string; transcriptPath: string } {
    const source = this.conversationRecord(actor, sourceRun.run.conversationId), terminal = sourceRun.run.phase === 'terminal';
    // A never-prompted source has no turns yet; only an initialized transcript that disappeared is a storage failure.
    if (!existsSync(source.transcriptPath) || statSync(source.transcriptPath).size === 0) {
      if (source.transcriptInitialized) fail(503, 'transcript_missing', 'storage', 'The authoritative Pi transcript is missing. Restore it before continuing.');
      selectForkLeaf([], sourceRun.run.runId, terminal);
    }
    // Continuations reset Pi's leaf, so a finished run may sit on an earlier branch: cut along the branch holding its end marker.
    const snapshot = readSourceSnapshot(source.transcriptPath), path = snapshotPath(snapshot, terminal ? endMarkerId(snapshot.entries, sourceRun.run.runId) : undefined);
    const leaf = selectForkLeaf(path, sourceRun.run.runId, terminal), boundaryEntryId = path[leaf]!.id;
    const conversationId = id(), transcriptPath = join(this.store.directory, 'transcripts', conversationId + '.jsonl'), timestamp = now();
    const forkedFrom = { sourceConversationId: source.summary.conversationId, sourceRunId: sourceRun.run.runId, boundaryEntryId, createdAt: timestamp };
    const summary = assertContract<ConversationSummary>('ConversationSummary', { conversationId, projectId: source.summary.projectId, title: `${source.summary.title} · 分支`.slice(0, 256), createdAt: timestamp, updatedAt: timestamp, forkedFrom });
    const scope = this.getWorkingSet(actor, source.summary.conversationId);
    installFork(source.transcriptPath, snapshot, boundaryEntryId, transcriptPath, this.store.directory, { sourceConversationId: forkedFrom.sourceConversationId, sourceRunId: forkedFrom.sourceRunId, boundaryEntryId, destinationConversationId: conversationId });
    try {
      this.store.put('conversation', conversationId, { principalId: actor.kind === 'user' ? actor.principalId : source.principalId, summary, agentId: id(), transcriptPath, transcriptInitialized: true } satisfies ConversationRecord);
      this.workingSets(actor, conversationId).seed(scope);
    } catch (error) { rmSync(transcriptPath, { force: true }); throw error; }
    return { conversationId, boundaryEntryId, transcriptPath };
  }
  conversationRecord(actor: Actor, conversationId: string): ConversationRecord { return this.services.conversationRecord(actor, conversationId); }
  private workingSets(actor: Actor, conversationId: string): WorkingSets { return this.services.workingSets(actor, conversationId); }
  getWorkingSet(actor: Actor, conversationId: string): contracts.ConversationWorkingSet { return this.services.getWorkingSet(actor, conversationId); }
  updateWorkingSet(actor: Actor, conversationId: string, change: contracts.WorkingSetUpdate, insertion: 'implicit' | 'explicit' = 'explicit'): contracts.ConversationWorkingSet { return this.services.updateWorkingSet(actor, conversationId, change, insertion); }
  private updateWorkingSetState(actor: Actor, conversationId: string, change: contracts.WorkingSetUpdate, insertion: 'implicit' | 'explicit' = 'explicit'): { next: contracts.ConversationWorkingSet; resumed: Array<{ runId: string; answers: InputAnswer[] }> } { return this.services.updateWorkingSetState(actor, conversationId, change, insertion); }
  private wakeInputWaiters(resumed: Array<{ runId: string; answers: InputAnswer[] }>): void { return this.services.wakeInputWaiters(resumed); }
  private supersedeWorkingSetWait(actor: Extract<Actor, { kind: 'user' }>, conversationId: string, revision: number): Array<{ runId: string; answers: InputAnswer[] }> { return this.services.supersedeWorkingSetWait(actor, conversationId, revision); }
  proposeWorkingSet(actor: Actor, conversationId: string, change: contracts.WorkingSetProposalRequest, source: 'user' | 'model' = 'user'): contracts.WorkingSetProposal { return this.services.proposeWorkingSet(actor, conversationId, change, source); }
  decideWorkingSet(actor: Actor, conversationId: string, decision: contracts.WorkingSetDecision, finishWait = true): contracts.ConversationWorkingSet { return this.services.decideWorkingSet(actor, conversationId, decision, finishWait); }
  conversation(actor: Actor, conversationId: string): Conversation {
    const record = this.conversationRecord(actor, conversationId); this.syncHistory(conversationId);
    const active = this.store.all<RunRecord>('run').filter(r => r.run.conversationId === conversationId).at(-1);
    const messages = this.history(record).map(message => this.progress.decorate(message));
    for (const plan of this.progress.messages(conversationId)) { const first = messages.findIndex(m => m.runId === plan.runId && m.role !== 'user'); if (first >= 0) messages.splice(first, 0, plan); else messages.push(plan); }
    messages.push(...this.visual.messages(conversationId));
    const anchors = new Map<string | null, string>();
    for (const projection of this.store.all<StreamProjection>('stream_projection').filter(value => value.conversationId === conversationId)) {
      if (messages.some(message => message.messageId === projection.message.messageId)) continue;
      const anchor = anchors.get(projection.afterMessageId) ?? projection.afterMessageId;
      const index = messages.findIndex(message => message.messageId === anchor);
      if (index >= 0) messages.splice(index + 1, 0, projection.message); else messages.push(projection.message);
      anchors.set(projection.afterMessageId, projection.message.messageId);
    }
    return assertContract<Conversation>('Conversation', { ...record.summary, workingSet: this.getWorkingSet(actor, conversationId), messages, currentRun: active ? this.visibleRun(actor, active.run) : null, ...(record.selectedTarget ? { selectedTarget: record.selectedTarget } : {}), eventCursor: this.store.cursor(conversationId) });
  }
  getRun(actor: Actor, runId: string): RunRecord { return this.services.getRun(actor, runId); }
  runView(actor: Actor, runId: string): contracts.Run { return this.services.runView(actor, runId); }
  /** Recovery candidates describe the initiator's own devices; other project members see only the recovery state. */
  visibleRun(actor: Actor, run: contracts.Run): contracts.Run { return this.services.visibleRun(actor, run); }
  private outstandingDeferredInputs(record: RunRecord): contracts.InputRequest[] { return this.services.outstandingDeferredInputs(record); }
  private taskActions(record: RunRecord): contracts.TaskAction[] { return this.services.taskActions(record); }
  decideTaskAction(actor: Actor, runId: string, actionId: string, decision: contracts.TaskActionDecision, author?: AgentAuthor): RunReceipt {
    assertContract('TaskActionDecision', decision);
    const record = this.getRun(actor, runId);
    const input = this.store.get<contracts.InputRequest>('deferred_input_request', runId + ':' + actionId) ?? record.run.inputRequest;
    if (input?.inputRequestId !== actionId && !this.store.get('request', 'input:' + runId + ':' + decision.clientRequestId)) fail(409, 'task_action_stale', 'conflict', 'This task has no such pending decision.');
    return this.answer(actor, runId, { inputRequestId: actionId, inputRevision: decision.expectedRevision, clientRequestId: decision.clientRequestId, answers: decision.answers }, author);
  }
  /** Notice actions run inside the live run that produced them, so their result reaches its model before the next request. */
  private noticeActionsLive(runId: string): boolean {
    const record = this.store.get<RunRecord>('run', runId);
    return !!record && !this.stopping && !this.noticeFinishing.has(runId) && this.loops.has(runId) && !record.run.cancelSummary.requested && record.run.phase === 'running' && record.modelState === 'running';
  }
  private noticeViewCall(ids: string[]): Extract<OperationOrCode, { kind: 'operation' }> { return { kind: 'operation', name: 'select_objects', version: '1.1.0', parameters: { Ids: ids, Replace: true } }; }
  /** 查看变化 is offered only when execute() would admit its select call now: the same run, target, device, auth, capability, schema and working-set checks. */
  private noticeViewAdmissible(execution: ExecutionRecord, ids: string[]): boolean {
    try {
      if (!this.noticeActionsLive(execution.submit.runId)) return false;
      const record = this.dispatchable(execution.submit.runId, false), target = execution.submit.target, actor: Actor = { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' };
      this.validateTarget(actor, record.projectId, target);
      this.auth.useDevice(record.principalId, target.deviceId, record.projectId);
      if (this.devices.list(record.principalId, record.projectId).find(device => device.deviceId === target.deviceId)?.connectionState !== 'online') return false;
      const catalog = this.devices.observed(target.deviceId).capabilities, call = this.noticeViewCall(ids);
      const capability = findExecutionOperation(catalog, target, call.name, call.version);
      if (capability?.mutability !== 'read_only') return false;
      assertSchema(capability.parameterSchema, call.parameters);
      if (operationPreflight(call, capability)) return false;
      requireWorkingTarget(this.getWorkingSet(actor, record.run.conversationId), target, call, catalog);
      return true;
    } catch { return false; }
  }
  /**
   * Runs 查看变化 from a live execution notice as a normal recorded execution marked user-initiated. Returns at once: the
   * run is never paused. The action→execution association is durable, so its result is taken from the execution ledger
   * (also after a restart) and reaches the model as `aimo.user-action` before its next request, or is reported undelivered.
   */
  noticeAction(actor: Actor, runId: string, executionId: string, request: contracts.ExecutionNoticeActionRequest): contracts.ExecutionNotice {
    assertContract('ExecutionNoticeActionRequest', request);
    const record = this.getRun(actor, runId);
    if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'notice_action_forbidden', 'auth', '只有任务发起人可以执行这个操作。');
    const notice = this.notices.record(executionId);
    const execution = this.store.get<ExecutionRecord>('execution', executionId);
    if (!notice || !execution || notice.notice.runId !== runId) fail(404, 'notice_not_found', 'validation', '这条执行通知不存在。');
    if (notice.notice.actionResults?.some(result => result.clientRequestId === request.clientRequestId)) return this.notices.view(notice);
    if (notice.notice.actionResults?.some(result => result.state === 'running')) fail(409, 'notice_action_running', 'conflict', '上一个操作仍在进行，完成后再试。');
    if (!this.notices.actions(execution, notice.notice).some(action => action.action === request.action)) fail(409, 'notice_action_unavailable', 'conflict', '这个操作当前不可执行。');
    let targetRef: string;
    try { targetRef = this.targetReference(record, execution.submit.target).targetRef; }
    catch { fail(409, 'notice_action_unavailable', 'conflict', '目标文档当前不可用，这个操作无法执行。'); }
    const link: NoticeActionLink = { runId, toolCallId: USER_ACTION_CALL + 'view:' + executionId + ':' + request.clientRequestId, noticeExecutionId: executionId, clientRequestId: request.clientRequestId, action: request.action, requestedAt: now() };
    let running!: contracts.ExecutionNotice;
    this.store.transaction(() => {
      this.store.put('notice_action_call', runId + ':' + link.toolCallId, link);
      running = this.notices.actionResult(executionId, { action: link.action, clientRequestId: link.clientRequestId, state: 'running', message: '正在 Rhino 中选中变化的对象…', requestedAt: link.requestedAt })!;
    });
    // Outcomes come from executionChanged; only a refusal before any execution existed is recorded here.
    void this.execute(runId, link.toolCallId, this.noticeViewCall(this.notices.viewIds(execution).ids), [], undefined, targetRef, undefined, undefined, false, true)
      .catch((error: unknown) => { try { this.notices.actionRefused(link, error instanceof CloudError ? error.error.code : 'unexpected'); } catch { /* Storage closed; startup recovery settles the action. */ } });
    return running;
  }
  getExecutionResult(actor: Actor, executionId: string): ExecutionResult { return this.services.getExecutionResult(actor, executionId); }
  receipt(run: Run): RunReceipt { return this.services.receipt(run); }
  private duplicate(scope: string, requestId: string, request: unknown): string | undefined {
    const prior = this.store.get<{ hash: string; runId: string }>('request', scope + ':' + requestId);
    if (prior && prior.hash !== digest(request)) fail(409, 'request_conflict', 'conflict', 'Request identity was already used with different content.');
    return prior?.runId;
  }
  private remember(scope: string, requestId: string, request: unknown, runId: string): void { this.store.put('request', scope + ':' + requestId, { hash: digest(request), runId }); }
  /**
   * `lineage` comes only from validated canvas acceptance. A fork may name a previous task of its source
   * conversation; every other submission keeps previous tasks inside the same conversation.
   */
  submit(actor: Actor, conversationId: string, intent: RunIntent, lineage?: RunLineage): RunReceipt {
    assertContract('RunIntent', intent);
    const conversation = this.conversationRecord(actor, conversationId);
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'A user must submit product tasks.');
    const scope = conversation.summary.projectId + ':' + conversationId;
    const prior = this.duplicate(scope, intent.clientRequestId, intent); if (prior) return this.receipt(this.getRun(actor, prior).run);
    if (intent.workerConfig && !this.workers) fail(503, 'workers_unavailable', 'capability', 'Worker model selection is unavailable while delegation is disabled.');
    // Run acceptance checks the effective worker configuration is dispatchable; nothing falls back to the parent model.
    const workerAcceptance = intent.workerConfig ? this.workers!.acceptRun(intent.workerConfig) : undefined;
    const graph = new DesignResourceGraph(this.store, (a, p) => this.project(a, p), this.artifacts);
    const record = this.store.transaction(() => {
      this.store.admit();
      const runs = this.store.all<RunRecord>('run').filter(r => r.run.conversationId === conversationId);
      const active = runs.find(r => r.run.phase !== 'terminal'); if (active) fail(409, 'conversation_busy', 'busy', 'Conversation already has an active task.', { activeRunId: active.run.runId });
      const previous = runs.at(-1);
      if (previous?.run.outcome === 'abandoned' && intent.previousRunId !== previous.run.runId) fail(409, 'previous_run_required', 'conflict', 'Explicitly associate the new task with the abandoned task.');
      if (lineage && intent.previousRunId !== lineage.sourceRunId) fail(403, 'run_lineage_forbidden', 'auth', 'Previous task and validated task ancestry do not match.');
      if (lineage?.mode === 'fork') {
        const source = this.store.get<RunRecord>('run', lineage.sourceRunId);
        if (!source || source.run.conversationId !== lineage.sourceConversationId || source.principalId !== actor.principalId || source.projectId !== conversation.summary.projectId) fail(403, 'run_lineage_forbidden', 'auth', 'Branch source is outside this user and project.');
      } else if (intent.previousRunId && !runs.some(r => r.run.runId === intent.previousRunId)) fail(403, 'previous_run_forbidden', 'auth', 'Previous task belongs to another conversation.');
      const board = this.board(actor, intent.boardId); if (board.projectId !== conversation.summary.projectId) fail(403, 'board_forbidden', 'auth', 'Board belongs to another project.');
      if (board.revision !== intent.expectedBoardRevision) fail(409, 'board_revision_conflict', 'conflict', 'Board revision changed before task acceptance.', { currentRevision: board.revision });
      const refs = [...intent.inputArtifactRefs, ...intent.selectionRefs.map(r => r.artifactRef), ...intent.annotations.map(r => r.artifactRef)];
      if (intent.programArtifactRef) {
        const program = loadAuthorizedProgram(this.artifacts, actor, board.projectId, intent.programArtifactRef);
        const selectedDeviceRefs = intent.inputDeviceFileRefs ?? [];
        const boundDeviceRefs = program.deviceFileBindings?.map(binding => binding.fileRef) ?? [];
        const has = (refs: contracts.DeviceFileRef[], ref: contracts.DeviceFileRef): boolean => refs.some(value => canonicalJson(value) === canonicalJson(ref));
        if (boundDeviceRefs.some(ref => !has(selectedDeviceRefs, ref))) fail(409, 'device_input_dependencies_missing', 'conflict', 'Prepare and select every explicitly bound device file before running this parameter program.');
        if (selectedDeviceRefs.length && (program.execution.kind !== 'operation' || !boundDeviceRefs.length || selectedDeviceRefs.some(ref => !has(boundDeviceRefs, ref)))) fail(409, 'device_file_cloud_sync_required', 'capability', 'This parameter program has no explicit operation file slot for the selected device originals. Explicitly synchronize to Cloud, or submit a device task from the design dialogue.');
        if (program.deviceFileBindings?.length && program.execution.kind === 'operation') {
          const target = intent.selectedTarget ?? conversation.selectedTarget;
          if (!target) fail(409, 'target_required', 'validation', 'Choose the exact execution device before running a device-bound parameter program.');
          const catalog = this.devices.observed(target.deviceId).capabilities;
          let operation: contracts.OperationCapability | undefined;
          try { operation = findExecutionOperation(catalog, target, program.execution.name, program.execution.version); }
          catch { fail(409, 'operation_identity_ambiguous', 'capability', 'Observed operation identity is ambiguous.'); }
          if (!operation || !catalog.observedAt || catalog.completeness === 'unknown') fail(409, 'program_device_binding_unobserved', 'capability', 'Refresh device discovery before running a parameter program with explicit device file bindings.');
          if (program.deviceFileBindings.some(binding => !operation!.fileParameterPointers.includes(binding.slot.pointer))) fail(400, 'file_binding_forbidden', 'validation', 'Parameter program device input is not a declared file parameter of the observed operation.');
        }
        refs.push(intent.programArtifactRef, ...programReferences(program));
      }
      const frozenInputRefs = [...new Map(refs.map(ref => [canonicalJson(ref), ref])).values()];
      for (const ref of frozenInputRefs) {
        const artifact = this.artifacts.authorize(actor, ref);
        if (artifact.projectId !== board.projectId) fail(403, 'artifact_forbidden', 'auth', 'Task input belongs to another project.');
        if (artifact.availability !== 'available') fail(409, 'artifact_unavailable', 'storage', 'Required input bytes are not yet available; complete transfer before submitting the task.');
      }
      const { selectedTarget, recovery } = this.resolveAcceptanceTarget(actor, board.projectId, conversation, intent);
      const deviceFileRefs = intent.inputDeviceFileRefs ?? [];
      if (deviceFileRefs.length) {
        if (!selectedTarget) fail(409, 'target_required', 'validation', 'Select the execution device before submitting device-only files.');
        if (!this.devices.supportsDeviceFileInput(selectedTarget.deviceId)) fail(409, 'connector_update_required', 'capability', 'Selected Connector cannot read registered device inputs.');
        this.deviceInputs.authorizeLease(actor, board.projectId, selectedTarget.deviceId, intent.deviceInputLeaseId!, deviceFileRefs, intent.clientRequestId);
      }
      const inferred = inferRequirements(intent.intent);
      const continued = lineage?.mode !== 'fork' && intent.previousRunId ? runs.find(r => r.run.runId === intent.previousRunId)?.taskIntent : isContinuation(intent.intent) || lineage?.mode === 'continue' ? conversation.pendingIntent : undefined;
      const retryingNewDocuments = inferred?.newDocuments.length && /[，,]\s*(?:再试一次|继续|重试)[。！!]?$/u.test(intent.intent.trim());
      const taskIntent = inferred ? { ...inferred, newDocuments: continued?.newDocuments ?? inferred.newDocuments, ghParametric: inferred.ghParametric || continued?.ghParametric === true || !!retryingNewDocuments && conversation.pendingIntent?.ghParametric === true, id: continued?.id ?? id() } : continued;
      if (taskIntent) conversation.pendingIntent = taskIntent;
      if (intent.programArtifactRef && !selectedTarget) fail(409, 'target_required', 'validation', '运行参数程序前请选择执行目标。');
      let workingSet = this.getWorkingSet(actor, conversationId);
      if (inferred?.ghParametric) workingSet = this.updateWorkingSet(actor, conversationId, { expectedRevision: workingSet.revision, routingMode: workingSet.routingMode, entries: workingSet.entries, deliveryMode: 'gh_parametric' });
      if (intent.selectedTarget && !workingSet.entries.some(e => e.target && targetIdentity(e.target) === targetIdentity(intent.selectedTarget!))) {
        this.updateWorkingSet(actor, conversationId, { expectedRevision: workingSet.revision, routingMode: workingSet.routingMode, entries: [...workingSet.entries, { entryId: id(), target: intent.selectedTarget, role: 'edit', label: 'User selected target', provenance: 'implicit' }] }, 'implicit');
      }
      const runId = id();
      // Continuing a chosen task makes it the explicit ancestor. A branch inherits only its copied transcript, so it starts a new chain.
      const ancestor = lineage?.mode === 'continue' ? this.store.get<RunRecord>('run', lineage.sourceRunId) : lineage?.mode !== 'fork' && intent.previousRunId ? runs.find(r => r.run.runId === intent.previousRunId) : undefined;
      const ancestry = ancestor ? { continuationOfRunId: ancestor.run.runId, chainId: ancestor.run.chainId ?? continuationChain(this.store.all<RunRecord>('run'), ancestor)[0]!.run.runId } : admissionAncestry(runs, runId, intent.intent, previous);
      const approval = resolveApprovalMode(intent, this.store.require<Project>('project', board.projectId).settings);
      const run: Run = { runId, ...ancestry, ...(lineage ? { lineage: structuredClone(lineage) } : {}), conversationId, phase: 'accepted', outcome: null, acceptedAt: now(), revision: 0, eventCursor: this.store.cursor(conversationId) + 1, frozenInput: { ...graph.freezeRunIntent(actor, board.projectId, intent), approvalMode: approval.approvalMode }, approvalResolution: approval.approvalResolution, frozenInputRefs: structuredClone(frozenInputRefs), executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] }, skillBundleHash: this.bundle.manifest.contentHash, ...(selectedTarget ? { selectedTarget } : {}) };
      if (deviceFileRefs.length) { run.frozenDeviceFileRefs = structuredClone(deviceFileRefs); this.deviceInputs.consumeLease(intent.deviceInputLeaseId!, run.runId); }
      if (recovery) run.targetRecovery = recovery;
      const value: RunRecord = { ...(taskIntent ? { taskIntent } : {}), run, projectId: board.projectId, principalId: actor.principalId, bundle: this.bundle, modelState: 'not_started', metrics: { modelTurns: 0, invalidToolCalls: 0 } };
      this.store.put('run_prompt', run.runId, { text: frozenIntentPrompt(run.frozenInput, intent.inputArtifactRefs.filter(ref => this.artifacts.get(ref).mediaType === 'application/vnd.aimo.view-capture+json').map(ref => readViewCapture(this.artifacts, actor, board.projectId, ref))) });
      this.store.put('run', run.runId, value); trackRunDocuments(this.store, value); this.remember(scope, intent.clientRequestId, intent, run.runId); this.store.append(conversationId, 'run.accepted', this.receipt(run), run.runId);
      // Projected as Run.workerAcceptance: an operator lock overrode the user's narrowing.
      if (workerAcceptance?.narrowingOverridden) this.store.put('worker_run_acceptance', run.runId, { runId: run.runId, narrowingOverridden: true, models: workerAcceptance.policy.allowed });
      if (selectedTarget) conversation.selectedTarget = selectedTarget;
      this.store.put('conversation', conversationId, conversation);
      return value;
    });
    const prompt = this.store.get<{ text: string }>('run_prompt', record.run.runId)?.text ?? frozenIntentPrompt(record.run.frozenInput);
    setImmediate(() => this.start(record.run.runId, prompt)); return this.receipt(record.run);
  }
  private resolveAcceptanceTarget(actor: Actor, projectId: string, conversation: ConversationRecord, intent: RunIntent): { selectedTarget?: TargetAddress; recovery?: contracts.TargetRecovery } {
    const explicit = intent.selectedTarget !== undefined, selectedTarget = explicit ? intent.selectedTarget : conversation.selectedTarget;
    if (!selectedTarget) return {};
    try { this.validateTarget(actor, projectId, selectedTarget); return { selectedTarget }; }
    catch (error) {
      if (!(error instanceof CloudError) || error.error.code !== 'target_not_observed' || selectedTarget.kind === 'router_local') throw error;
      if (!explicit) {
        if (intent.programArtifactRef) fail(409, 'target_required', 'validation', '运行参数程序前请选择执行目标。');
        return { recovery: this.buildTargetRecovery(actor, projectId, selectedTarget) };
      }
      const reason = this.targetRecoveryReason(actor, projectId, selectedTarget), current = this.targetCandidates(actor, projectId, selectedTarget);
      const message = reason === 'rhino_output_not_ready'
        ? '请在 Rhino 中打开原文件后刷新，或改选当前可用的文档：所选 Grasshopper 的 Rhino 输出文档当前不可用。'
        : '请在 Rhino 中打开原文件后刷新，或改选当前可用的文档：所选文档当前不可用。';
      throw new CloudError(409, 'target_not_observed', 'conflict', message, { sourceLayer: 'cloud', field: 'selectedTarget', dispatched: false, targetSource: 'explicit', targetReason: reason, currentTargets: current.candidates, currentTargetsTruncated: current.candidatesTruncated, discoveryComplete: current.discoveryComplete, ...(current.observedAt ? { observedAt: current.observedAt } : {}), actions: ['refresh_devices', 'select_target', 'send_without_target'] });
    }
  }
  private targetRecoveryReason(actor: Actor, projectId: string, previousTarget: Exclude<TargetAddress, { kind: 'router_local' }>): contracts.TargetRecovery['reason'] {
    const device = this.auth.useDevice(userPrincipal(actor), previousTarget.deviceId, projectId);
    if (device.connectionState !== 'online') return 'device_offline';
    const previous = previousTarget.kind === 'host_handle' ? previousTarget.metadata : previousTarget;
    if (previous.targetKind === 'Grasshopper' && previous.rhinoDocumentId) {
      const observations = this.devices.observed(previousTarget.deviceId).targets.targets;
      const ready = (targetKind: 'Rhino' | 'Grasshopper', documentId: string) => observations.some(entry => {
        const target = entry.target, metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
        return entry.availability === 'Ready' && target.deviceId === previousTarget.deviceId && metadata?.hostInstanceId === previous.hostInstanceId
          && metadata.targetKind === targetKind && metadata.scope === (targetKind === 'Rhino' ? 'RhinoDocument' : 'GhDocument') && metadata.documentId === documentId;
      });
      if ('documentId' in previous && ready('Grasshopper', previous.documentId) && !ready('Rhino', previous.rhinoDocumentId)) return 'rhino_output_not_ready';
    }
    return 'target_not_ready';
  }
  private targetCandidates(actor: Actor, projectId: string, previousTarget: TargetAddress, observations?: ReadonlyMap<string, contracts.TargetList | undefined>, pinnedResourceId?: string): Pick<contracts.TargetRecovery, 'candidates' | 'candidatesTruncated' | 'discoveryComplete' | 'observedAt'> {
    const principalId = userPrincipal(actor);
    const candidates = new Map<string, contracts.TargetCandidate>();
    // document-lineage D8: the original path is offered first with facts; whether it changed is the user's call.
    const tracked = trackedDocument(this.store, projectId, previousTarget, pinnedResourceId);
    const facts = tracked ? { resourceId: tracked.resource.resourceId, ...(tracked.lastRecorded ? { lastRecorded: tracked.lastRecorded } : {}), ...(tracked.lastSessionModified !== undefined ? { lastSessionModified: tracked.lastSessionModified } : {}) } : {};
    let discoveryComplete = !observations || [...observations.values()].every(value => value !== undefined), observedAt: string | undefined;
    for (const device of this.devices.list(principalId, projectId)) {
      if (device.connectionState !== 'online') continue;
      try { this.auth.useDevice(principalId, device.deviceId, projectId); } catch { continue; }
      let observation: contracts.TargetList;
      try {
        const fresh = observations?.get(device.deviceId);
        if (observations && !fresh) { discoveryComplete = false; continue; }
        observation = fresh ?? this.devices.observed(device.deviceId).targets;
      }
      catch { discoveryComplete = false; continue; }
      if (observation.completeness !== 'complete') discoveryComplete = false;
      if (observation.observedAt && (!observedAt || Date.parse(observation.observedAt) > Date.parse(observedAt))) observedAt = observation.observedAt;
      for (const entry of observation.targets) {
        const target = entry.target;
        if (entry.availability !== 'Ready' || target.kind === 'router_local' || target.deviceId !== device.deviceId) continue;
        const metadata = target.kind === 'host_handle' ? target.metadata : target;
        if (metadata.scope !== 'RhinoDocument' && metadata.scope !== 'GhDocument') continue;
        try { this.validateTarget(actor, projectId, target); } catch { continue; }
        const key = canonicalJson(target);
        const samePath = !!tracked && device.deviceId === previousTarget.deviceId && entry.filePath === tracked.path;
        if (!candidates.has(key)) candidates.set(key, { target: structuredClone(target), hostKind: metadata.targetKind, ...(device.displayName ? { deviceName: device.displayName.slice(0, 256) } : {}), ...(entry.displayName ? { documentName: entry.displayName.slice(0, 512) } : {}), ...(entry.filePath ? { filePath: entry.filePath.slice(0, 2048) } : {}),
          match: samePath ? 'same_path' : 'other', ...(samePath ? { ...facts, ...(entry.fileInfo ? { fileInfo: structuredClone(entry.fileInfo) } : {}) } : {}) });
      }
    }
    const previousKind = previousTarget.kind === 'host_handle' ? previousTarget.metadata.targetKind : previousTarget.kind === 'host_selector' ? previousTarget.targetKind : undefined;
    const documentIdOf = (target: TargetAddress) => target.kind === 'host_handle' ? (target.metadata as { documentId?: string }).documentId : target.kind === 'host_selector' && 'documentId' in target ? target.documentId : undefined;
    const previousDocumentId = documentIdOf(previousTarget);
    const sameEmbeddedId = (candidate: contracts.TargetCandidate) => candidate.hostKind === 'Grasshopper' && !!previousDocumentId && documentIdOf(candidate.target) === previousDocumentId;
    const sorted = [...candidates.entries()].sort(([aKey, a], [bKey, b]) =>
      Number(a.match !== 'same_path') - Number(b.match !== 'same_path')
      // A GH file keeps its DocumentID across reopen but copies share it: a tie-breaker inside a class, never a match.
      || Number(!sameEmbeddedId(a)) - Number(!sameEmbeddedId(b))
      || Number(a.target.deviceId !== previousTarget.deviceId) - Number(b.target.deviceId !== previousTarget.deviceId)
      || Number(a.hostKind !== previousKind) - Number(b.hostKind !== previousKind)
      || (a.documentName ?? '').localeCompare(b.documentName ?? '', 'zh-Hans')
      || (aKey < bKey ? -1 : aKey > bKey ? 1 : 0));
    return { candidates: sorted.slice(0, 8).map(([, candidate]) => candidate), candidatesTruncated: sorted.length > 8, discoveryComplete, ...(observedAt ? { observedAt } : {}) };
  }
  private buildTargetRecovery(actor: Actor, projectId: string, previousTarget: Exclude<TargetAddress, { kind: 'router_local' }>): contracts.TargetRecovery {
    const metadata = previousTarget.kind === 'host_handle' ? previousTarget.metadata : previousTarget;
    const principalId = userPrincipal(actor);
    const device = this.auth.useDevice(principalId, previousTarget.deviceId, projectId), identity = targetIdentity(previousTarget);
    const previous: contracts.TargetRecovery['previous'] = { hostKind: metadata.targetKind, labelSource: 'address', ...(device.displayName ? { deviceName: device.displayName.slice(0, 256) } : {}) };
    // A closed tracked document has no live association any more; its lineage still names it.
    const tracked = trackedDocument(this.store, projectId, previousTarget);
    if (tracked) Object.assign(previous, { resourceId: tracked.resource.resourceId, documentName: tracked.resource.title.slice(0, 512), filePath: tracked.path.slice(0, 2048), labelSource: 'design_resource' });
    const canvas = this.store.all<{ projectId: string; principalId: string; target: TargetAddress; label: string }>('canvas_document_identity')
      .find(value => value.projectId === projectId && value.principalId === principalId && targetIdentity(value.target) === identity);
    if (canvas) { previous.documentName = canvas.label.slice(0, 512); previous.labelSource = 'canvas_identity'; }
    else if (!tracked) {
      for (const resource of this.store.all<contracts.DesignResource>('design_resource')) {
        const live = resource.liveDocument;
        if (resource.projectId !== projectId || resource.trashedAt || !live) continue;
        const target: TargetAddress = { kind: 'host_selector', deviceId: live.deviceId, hostInstanceId: live.hostInstanceId, documentId: live.documentId, ...(live.targetKind === 'Rhino' ? { targetKind: 'Rhino', scope: 'RhinoDocument' } : { targetKind: 'Grasshopper', scope: 'GhDocument' }) };
        if (targetIdentity(target) !== identity) continue;
        if (resource.kind === 'task' && resource.runId && this.store.get<RunRecord>('run', resource.runId)?.projectId !== projectId) continue;
        if (resource.artifactRef) {
          try { const artifact = this.artifacts.authorize(actor, resource.artifactRef); if (artifact.projectId !== projectId || artifact.availability !== 'available') continue; }
          catch (error) { if (error instanceof CloudError) continue; throw error; }
        }
        previous.documentName = resource.title.slice(0, 512); previous.labelSource = 'design_resource';
        if (resource.location && 'deviceId' in resource.location && resource.location.deviceId === previousTarget.deviceId && resource.location.path) previous.filePath = resource.location.path.slice(0, 2048);
        break;
      }
    }
    return { status: 'awaiting_confirmation', revision: 0, reason: this.targetRecoveryReason(actor, projectId, previousTarget), previousTarget: structuredClone(previousTarget), previous, ...this.targetCandidates(actor, projectId, previousTarget, undefined, previous.resourceId), detectedAt: now() };
  }
  private observedDocumentTarget(deviceId: string, hostInstanceId: string, targetKind: 'Rhino' | 'Grasshopper', documentId: string): TargetAddress { return this.services.observedDocumentTarget(deviceId, hostInstanceId, targetKind, documentId); }
  private validateTarget(actor: Actor, projectId: string, target: TargetAddress): void { return this.services.validateTarget(actor, projectId, target); }
  private targetReference(record: RunRecord, target: TargetAddress): TargetReference {
    this.validateTarget({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId, target);
    if (this.devices.list(record.principalId, record.projectId).find(device => device.deviceId === target.deviceId)?.connectionState !== 'online') fail(409, 'target_not_observed', 'conflict', 'A target reference requires a connected device.');
    const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
    const references = conversation.targetReferences ??= [];
    const existing = references.find(reference => canonicalJson(reference.target) === canonicalJson(target));
    if (existing) return structuredClone(existing);
    const reference = { targetRef: id(), target: structuredClone(target) };
    references.push(reference); this.store.put('conversation', record.run.conversationId, conversation);
    return structuredClone(reference);
  }
  private storedTargetReference(record: RunRecord, targetRef: string): TargetReference {
    const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
    const reference = conversation.targetReferences?.find(value => value.targetRef === targetRef);
    if (!reference) fail(409, 'target_reference_unknown', 'conflict', 'Use a targetRef returned by discovery in this conversation.');
    return reference;
  }
  /**
   * The target a targeted discovery observes. A reconnect clears the device's stored observation; validating against
   * that empty record first would refuse the one call that re-observes it, so an online device without an observation
   * is discovered first and the reference is validated after discovery. Every other case validates up front.
   */
  private discoveryTarget(record: RunRecord, targetRef: string): TargetAddress {
    const { target } = this.storedTargetReference(record, targetRef);
    const device = this.devices.list(record.principalId, record.projectId).find(value => value.deviceId === target.deviceId);
    if (device?.connectionState === 'online' && !this.store.get('discovery', target.deviceId)) return structuredClone(target);
    return this.resolveTargetReference(record, targetRef, true);
  }
  private resolveTargetReference(record: RunRecord, targetRef: string, refreshComponent = false): TargetAddress {
    const reference = this.storedTargetReference(record, targetRef);
    const target = reference.target;
    // A later lookup may have inventoried another GH document. A previously
    // registered selector can be refreshed through its still-authorized parent;
    // the exact component MUST be observed again before selecting or dispatching.
    let validationTarget = target;
    if (refreshComponent && target.kind === 'host_selector' && target.scope === 'GhComponent') {
      // Keep the complete current address, including its reported generation.
      // Reconstructing the parent without it cannot pass strict identity validation.
      validationTarget = this.observedDocumentTarget(target.deviceId, target.hostInstanceId, 'Grasshopper', target.documentId);
    }
    this.validateTarget({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId, validationTarget);
    if (this.devices.list(record.principalId, record.projectId).find(device => device.deviceId === reference.target.deviceId)?.connectionState !== 'online') fail(409, 'target_not_observed', 'conflict', 'The referenced device is no longer connected.');
    return structuredClone(reference.target);
  }
  private availableTargetReferences(record: RunRecord): TargetReference[] {
    const candidates: TargetAddress[] = this.devices.list(record.principalId, record.projectId).flatMap(device => this.devices.observed(device.deviceId).targets.targets.filter(entry => entry.availability === 'Ready').map(entry => entry.target));
    for (const execution of this.store.all<ExecutionRecord>('execution')) {
      if (execution.submit.conversationId === record.run.conversationId && execution.result && ['router_response', 'router_query'].includes(execution.result.sourceEvidence) && execution.result.report?.target) candidates.push(execution.result.report.target);
    }
    if (record.run.selectedTarget) candidates.push(record.run.selectedTarget);
    const references = new Map<string, TargetReference>();
    for (const target of candidates) {
      try { const reference = this.targetReference(record, target); references.set(reference.targetRef, reference); }
      catch (error) { if (!(error instanceof CloudError) || !['auth', 'conflict'].includes(error.error.category)) throw error; }
    }
    return [...references.values()];
  }
  private creationContextAllowed(record: RunRecord, target: TargetAddress): boolean {
    const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
    if (!metadata || !record.taskIntent?.newDocuments.includes(metadata.targetKind)) return false;
    if (record.run.frozenInput.selectedTarget && targetIdentity(record.run.frozenInput.selectedTarget) === targetIdentity(target)) return true;
    const selected = record.run.frozenInput.selectedTarget;
    const origin = selected?.kind === 'host_handle' ? selected.metadata : selected?.kind === 'host_selector' ? selected : null;
    if (metadata.targetKind === 'Grasshopper' && metadata.scope === 'Host' && origin?.targetKind === 'Rhino' && origin.scope === 'RhinoDocument' && selected?.deviceId === target.deviceId && origin.hostInstanceId === metadata.hostInstanceId) return true;
    const candidates = this.devices.list(record.principalId, record.projectId).filter(device => device.connectionState === 'online').flatMap(device => this.devices.observed(device.deviceId).targets.targets).filter(entry => {
      const m = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : null;
      return entry.availability === 'Ready' && m?.targetKind === metadata.targetKind && m.scope === metadata.scope;
    });
    return candidates.length === 1 && targetIdentity(candidates[0]!.target) === targetIdentity(target);
  }
  private createdDocument(execution: ExecutionRecord): { kind: 'Rhino' | 'Grasshopper'; documentId: string } | undefined {
    const call = execution.submit.operationOrCode;
    if (call.kind !== 'operation' || !['new_document', 'gh_create_document'].includes(call.name) || execution.result?.snapshot.outcome !== 'succeeded' || execution.result.snapshot.resultCompleteness !== 'complete') return undefined;
    const ref = execution.result.report?.dataArtifactRef; if (!ref) return undefined;
    try {
      const artifact = this.artifacts.get(ref); if (artifact.sourceExecutionId !== execution.submit.executionId || artifact.size > 524288) return undefined;
      const payload = contracts.parseJson<Record<string, unknown>>(readFileSync(this.artifacts.path(ref), 'utf8'));
      const documentId = contracts.assertContract<string>('Uuid', payload.DocumentId ?? payload.documentId);
      if (!execution.beforeDocumentIds || execution.beforeDocumentIds.includes(documentId)) return undefined;
      return { kind: call.name === 'new_document' ? 'Rhino' : 'Grasshopper', documentId };
    } catch { return undefined; }
  }
  private registerCreatedTarget(record: RunRecord, target: TargetAddress): void {
    const m = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
    if (!m || !('documentId' in m)) return;
    const execution = this.store.all<ExecutionRecord>('execution').find(e => {
      if (e.submit.conversationId !== record.run.conversationId || e.submit.target.deviceId !== target.deviceId) return false;
      if (this.store.get('created_target_scope', e.submit.executionId)) return false;
      const original = e.submit.target.kind === 'host_handle' ? e.submit.target.metadata : e.submit.target.kind === 'host_selector' ? e.submit.target : null;
      const created = this.createdDocument(e);
      return original?.hostInstanceId === m.hostInstanceId && created?.kind === m.targetKind && created.documentId === m.documentId;
    });
    if (!execution) return;
    const actor: Actor = { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' };
    const set = this.getWorkingSet(actor, record.run.conversationId);
    // Any subsequent user scope revision revokes an unused automatic grant.
    if (set.revision !== execution.workingSetRevision) return;
    if (set.routingMode === 'fixed' && !record.taskIntent?.newDocuments.includes(m.targetKind)) return;
    const document = this.devices.observed(target.deviceId).targets.targets.find(entry => {
      const candidate = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : null;
      return candidate?.hostInstanceId === m.hostInstanceId && candidate.targetKind === m.targetKind && candidate.scope === (m.targetKind === 'Rhino' ? 'RhinoDocument' : 'GhDocument') && 'documentId' in candidate && candidate.documentId === m.documentId;
    });
    if (!document) return;
    this.store.transaction(() => {
      if (!set.entries.some(e => e.target && targetIdentity(e.target) === targetIdentity(document.target))) this.updateWorkingSet(actor, record.run.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode, entries: [...set.entries, { entryId: id(), target: document.target, role: 'edit', label: document.displayName, provenance: 'host' }] });
      this.store.put('created_target_scope', execution.submit.executionId, { documentId: m.documentId, conversationId: record.run.conversationId });
    });
  }
  /** Generation-scale tool calls the parent made with no reason while a worker was actually available for them. */
  private unexplainedDirectGenerations(runId: string): number { return this.services.unexplainedDirectGenerations(runId); }
  private saveRun(record: RunRecord, accepted = false): void { return this.services.saveRun(record, accepted); }
  private history(record: ConversationRecord) {
    if (record.transcriptInitialized && !existsSync(record.transcriptPath)) fail(503, 'transcript_missing', 'storage', 'The authoritative Pi transcript is missing. Restore it before continuing.');
    try {
      if (record.transcriptInitialized) {
        const firstLine = readFileSync(record.transcriptPath, 'utf8').split('\n', 1)[0]!;
        const header = contracts.parseJson<Record<string, unknown>>(firstLine);
        if (header.type !== 'session' || header.version !== 3 || typeof header.id !== 'string' || !header.id) throw new Error('Invalid initialized Pi session header.');
      }
      const history = this.pi.history(record.transcriptPath);
      const prefix = record.summary.conversationId + ':';
      const retained = this.store.db.prepare('SELECT id FROM records WHERE bucket=? AND id>=? AND id<?').all('message_projection', prefix, prefix + '\uffff');
      const actual = new Set(history.map(message => prefix + message.messageId));
      if (retained.some(entry => !actual.has(String(entry.id)))) throw new Error('Previously projected Pi messages are missing.');
      const promptedRuns = new Set(history.filter(message => message.role === 'user').map(message => message.runId));
      if (this.store.all<ExecutionRecord>('execution').some(execution => execution.submit.conversationId === record.summary.conversationId && !promptedRuns.has(execution.submit.runId))) throw new Error('Execution evidence has lost its authoritative user message.');
      return history;
    }
    catch { fail(503, 'transcript_corrupt', 'storage', 'The authoritative Pi transcript cannot be parsed. Restore it before continuing.'); }
  }
  private syncHistory(conversationId: string): void {
    const record = this.store.require<ConversationRecord>('conversation', conversationId);
    // A branch shows history inherited from its source, but only its own runs update task progress.
    const own = record.summary.forkedFrom ? new Set(this.store.all<RunRecord>('run').filter(run => run.run.conversationId === conversationId).map(run => run.run.runId)) : undefined;
    this.store.transaction(() => {
      for (const original of this.history(record)) {
        const inherited = !!own && !!original.runId && !own.has(original.runId);
        if (!inherited) this.progress.delivered(original);
        const message = inherited ? original : this.progress.decorate(original);
        const key = conversationId + ':' + message.messageId;
        const previous = this.store.get<{ signature?: string }>('message_projection', key);
        const signature = digest(message);
        if (!previous || message.role === 'tool' && previous.signature !== signature) {
          this.store.append(conversationId, 'message.completed', message, message.runId); this.store.put('message_projection', key, { messageId: message.messageId, signature });
        }
        this.store.delete('stream_projection', key);
      }
    });
  }
  private checkpointStream(conversation: ConversationRecord, runId: string, messageId: string, delta: string, offset: number): void {
    if (this.stopping) return;
    this.store.transaction(() => {
      this.progress.associate(runId, 'message:' + messageId);
      const key = conversation.summary.conversationId + ':' + messageId;
      // Once Pi has persisted the authoritative message, stale deltas cannot change it.
      if (this.store.get('message_projection', key)) return;
      const previous = this.store.get<StreamProjection>('stream_projection', key);
      const text = previous?.message.text ?? '';
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length || (offset < text.length && text.slice(offset, offset + delta.length) !== delta)) fail(409, 'stream_fragment_conflict', 'conflict', 'Model text fragment does not follow the persisted stream.');
      if (previous && offset < text.length) return;
      const event = this.store.append(conversation.summary.conversationId, 'message.delta', { messageId, delta, offset }, runId);
      const message = assertContract<Message>('Message', { messageId, runId, role: 'assistant', text: text + delta, artifactRefs: [], createdAt: previous?.message.createdAt ?? event.occurredAt });
      this.store.put('stream_projection', key, { conversationId: conversation.summary.conversationId, afterMessageId: previous?.afterMessageId ?? this.history(conversation).at(-1)?.messageId ?? null, message } satisfies StreamProjection);
    });
  }
  private start(runId: string, text: string): void {
    if (this.stopping || this.loops.has(runId)) return;
    // submit/answer can run within an enclosing domain transaction. Its rollback
    // must also cancel the queued start, without creating a replacement task.
    const record = this.store.get<RunRecord>('run', runId);
    if (!record) return;
    if (record.run.phase === 'terminal' || record.run.cancelSummary.requested) return;
    const holder: { session?: PiSession; promise: Promise<void> } = { promise: Promise.resolve() }; this.loops.set(runId, holder);
    holder.promise = this.runLoop(runId, text, holder).finally(() => { holder.session?.dispose(); this.loops.delete(runId); this.actionObservations.delete(runId); this.noticeFinishing.delete(runId); });
    void holder.promise.catch(() => {});
  }
  private async runLoop(runId: string, text: string, holder: { session?: PiSession }): Promise<void> {
    let record = this.store.require<RunRecord>('run', runId);
    const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
    try {
      this.history(conversation);
      delete record.lastModelStop; delete record.lastModelFailure; delete record.completionAttempted; delete record.completionFailure;
      record.modelState = 'starting'; record.turnIntent = id(); record.run.phase = 'running'; record.run.cancelSummary.modelStopped = false; delete record.completion; delete record.run.deliverableRefs; this.saveRun(record);
      const recoveredToolResults: PiToolRecovery[] = this.store.all<ExecutionRecord>('execution').filter(execution => execution.submit.runId === runId && execution.result && execution.snapshot.outcome !== 'unknown' && execution.snapshot.resultCompleteness === 'complete').map(execution => { const prepared = this.store.get<PreparedCodeRun>('composed_code', runId + ':' + execution.toolCallId); return { runId, toolCallId: execution.toolCallId, toolName: prepared ? 'aimo_run_code' as const : 'aimo_execute' as const, result: prepared ? { ...execution.result!, prepared } : execution.result! }; });
      for (const answer of this.store.all<InputAnswerRecord>('input_answer').filter(answer => answer.runId === runId && answer.toolCallId)) recoveredToolResults.push({ runId, toolCallId: answer.toolCallId!, toolName: 'aimo_request_input', result: answer.answers });
      for (const receipt of this.progress.recoveries(runId)) recoveredToolResults.push({ runId, toolCallId: receipt.toolCallId, toolName: 'todo', result: receipt.result });
      if (this.workers) recoveredToolResults.push(...this.workers.recoveries(runId));
      recordWorkerPolicySnapshot(this.store,runId,this.workers?.validateConfiguration(record.run.frozenInput.workerConfig));
      let reusableDiscovery: { target: string; epoch?: string; observation: Awaited<ReturnType<DeviceGateway['discover']>> } | undefined;
      const discover = async (deviceId: string, target?: TargetAddress) => {
        const started = performance.now();
        try { return await this.devices.discover(deviceId, target); }
        finally { this.recordTiming(runId, 'discovery', performance.now() - started); }
      };
      const prepared = record.run.frozenInput.programArtifactRef ? prepareProgram(this.artifacts, record) : undefined;
      const workflow = this.store.get<WorkflowExecutionRecord>('design_workflow_run', runId);
      const open = (options: PiOpenOptions) => workflow ? openWorkflowSession(this, options, workflow) : prepared ? openProgramSession(options, prepared) : this.pi.open(options);
      const executeForModel: import('./pi.js').PiCallbacks['execute'] = async (toolId, call, bindings, signal, targetRef, repair, output, agentDriven, deviceFileBindings) => {
          const result = await this.execute(runId, toolId, call, bindings, signal, targetRef, repair, output, agentDriven, false, deviceFileBindings);
          try {
            const active = this.store.require<RunRecord>('run', runId);
            const inlineResult = await observeTaskStage({ id: id(), parentId: toolId, toolCallId: toolId, requestId: routeContext.getStore()?.requestId,
              stage: 'projection', task: { executionId: result.snapshot.executionId } }, event => this.recordDiagnostic(runId, event), async () =>
              projectExecutionContext({ authorize: ref => this.authorizedRunArtifact(active, ref), artifact: ref => this.artifacts.get(ref), bytes: ref => readFileSync(this.artifacts.path(ref)), execution: id => this.store.get<ExecutionRecord>('execution', id) }, result));
            return inlineResult ? { ...result, inlineResult } : result;
          } catch {
            return { ...result, inlineContextUnavailable: true, inlineContextGuidance: 'The execution receipt remains authoritative. Use authorized artifact reads for missing context; do not repeat the host operation.' };
          }
        };
      const workspace = await this.workspaceSession(record);
      const continuation = this.continuationBranch(runId);
      const [fastTier] = await Promise.all([
        workflow || prepared ? Promise.resolve(undefined) : this.fastParentTier(record, continuation !== undefined),
        this.acceptHostDelivery(record),
      ]);
      holder.session = await open({ preflight: true, ...(fastTier ? { fastTier } : {}), recoveredToolResults, transcriptPath: conversation.transcriptPath, workingDirectory: this.store.directory, bundle: record.bundle, ...(continuation ? { continuation } : {}), ...(workspace ? { workspace } : {}), callbacks: {
        annotate: (toolCallId, input) => this.canvasActions.annotate(this.dispatchable(runId, false), toolCallId, input),
        confirmAnchor: (toolCallId, ref) => this.canvasActions.confirmAnchor(this.dispatchable(runId, false), toolCallId, ref),
        decide: (toolCallId, input) => this.canvasActions.decide(this.dispatchable(runId, false), toolCallId, input),
        delivery: declaration => this.projectDelivery(runId, declaration),
        ...(continuation ? { continuationUpdates: () => this.continuationUpdates(runId), continuationAcknowledged: (ids: string[]) => this.continuationAcknowledged(runId, ids) } : {}),
        readHistory: (toolCallId, request) => this.readHistory(runId, toolCallId, request),
        historyResultAllowed: toolCallId => this.historyResultAllowed(runId, toolCallId),
        // Recalled experience: the run's frozen library block (automatic libraries) joined with CloudLearning's recall when
        // that module is configured. `null` (revoked) only comes from CloudLearning and only when nothing else is recalled.
        ...(this.learning || this.experience ? { learningContext: async (text: string) => {
          const own = this.experience?.recalledText(runId);
          const learned = this.learning ? await this.learning.context(this.store.require<RunRecord>('run', runId), text) : undefined;
          if (learned === null) return own ?? null;
          const parts = [own, learned].filter((part): part is string => typeof part === 'string' && part.length > 0);
          return parts.length ? parts.join('\n\n') : undefined;
        } } : {}),
        ...(this.learning ? { memoryResultAllowed: (callId: string, content: unknown) => this.learning!.resultAllowed?.(record, callId, content) ?? Promise.resolve(false), wrapModelStream: (stream: import('./learning/ports.js').ModelStream) => this.learning!.wrapStream(record, stream) } : {}),
        ...(!prepared && (this.workers || this.knowledge || this.learning) ? {
          workerTools: async (runtime: import('@earendil-works/pi-coding-agent').ModelRuntime) => { this.learning?.attach(runtime); return [...(await this.workers?.tools(runId, runtime) ?? []), ...(this.knowledge ? [this.knowledge.tool(this.store.require<RunRecord>('run', runId))] : []), ...(this.learning?.tools(record) ?? [])]; },
          workerInbox: () => this.workers?.inbox(runId) ?? [],
          workerAcknowledged: (ids: string[]) => this.workers?.acknowledge(ids),
        } : {}),
        orchestrationDecision:(toolId,name,decision)=>recordOrchestrationDecision(this.store,runId,toolId,name,decision,()=>this.workers?.capacity(this.store.require<RunRecord>('run',runId))),
        workerRegistered:(runtime,names)=>recordWorkerPolicySnapshot(this.store,runId,this.workers?.validateConfiguration(record.run.frozenInput.workerConfig),{runtime,toolNames:names,exposureScope:'pi_registered'}),
        ...(this.progress.enabled ? { todo: (toolId: string, args: unknown) => this.progress.mutate(this.dispatchable(runId, false), toolId, args), todoState: () => this.progress.stateForModel(runId) } : {}),
        messageStarted: messageId => this.progress.associate(runId, 'message:' + messageId),
        activity: (toolId, name) => this.progress.associate(runId, 'tool:' + toolId, name === 'aimo_execute' || name === 'aimo_run_code'),
        toolSurface: async (refresh?: SurfaceRefresh) => {
          const latest = this.store.require<RunRecord>('run', runId);
          const surface: ExecutionToolSurface = { target: latest.run.selectedTarget ?? null, preference: latest.run.frozenInput.preference ?? 'auto' };
          if (surface.target && this.devices.supportsDeviceFileInput(surface.target.deviceId)) surface.deviceFileRefs = (latest.run.frozenDeviceFileRefs ?? []).filter(ref => ref.deviceId === surface.target!.deviceId);
          if (!surface.target || this.stopping || latest.modelState !== 'running' || latest.run.phase !== 'running' || latest.run.cancelSummary.requested) return surface;
          const device = this.devices.list(latest.principalId, latest.projectId).find(device => device.deviceId === surface.target!.deviceId);
          if (device?.connectionState !== 'online') return surface;
          try {
            surface.targetRef = this.targetReference(latest, surface.target).targetRef;
            this.auth.authorize({ kind: 'user', principalId: latest.principalId, sessionId: '', csrfToken: '' }, latest.projectId);
            // A direct targeted response cannot be confused with another request's
            // device-wide cached catalog. Refresh again after the next tool finishes.
            const cached = reusableDiscovery; reusableDiscovery = undefined;
            // 6.5: a refresh after a call that cannot change catalog, targets or scope reuses the action observation
            // while its whole basis holds (target, device epoch, working-set revision, catalog, target content, age).
            const workingSetRevision = this.getWorkingSet({ kind: 'user', principalId: latest.principalId, sessionId: '', csrfToken: '' }, latest.run.conversationId).revision;
            // The discovery this very action just made (aimo_discover) is fresher than any earlier action observation.
            const fresh = cached && cached.target === canonicalJson(surface.target) && cached.epoch === device.connectionEpoch ? cached.observation : undefined;
            const decision = fresh ? undefined : reuseActionObservation(this.actionObservations.get(runId), refresh, { target: surface.target, epoch: device.connectionEpoch, workingSetRevision, latest: this.devices.observed(device.deviceId) });
            const observation = decision?.reusable ? structuredClone(decision.action.observation) : fresh ?? await discover(surface.target.deviceId, surface.target);
            if (!decision?.reusable) this.actionObservations.set(runId, actionObservation(surface.target, device.connectionEpoch, workingSetRevision, observation, fresh ? 'discover' : 'surface'));
            this.targetReference(this.dispatchable(runId, false), surface.target);
            return { ...surface, discovery: observation, ...(decision?.reusable ? { reusedObservation: { ageMs: decision.ageMs, reason: decision.reason } } : decision && refresh?.reusable ? { refreshedObservation: { reason: decision.invalidation } } : {}) };
          } catch { return surface; }
        },
        workingSet: async (change, signal, toolId) => {
          if (change) this.assertTargetAuthorized(this.store.require<RunRecord>('run', runId));
          const latest = this.dispatchable(runId, false);
          const actor: Actor = { kind: 'user', principalId: latest.principalId, sessionId: '', csrfToken: '' };
          if (!change) return this.getWorkingSet(actor, latest.run.conversationId);
          const roles = { reference: '参考', read: '只读', edit: '修改', output: '输出' };
          const current = this.getWorkingSet(actor, latest.run.conversationId);
          // Defer implicit delivery scope to normal acceptance; update() alone decides per-resource promotion.
          const promotionRequired = change.entries.some(entry => (entry.role === 'edit' || entry.role === 'output') && entry.target
            && current.entries.some(old => old.provenance === 'implicit' && old.target && targetIdentity(old.target) === targetIdentity(entry.target!)));
          if (!promotionRequired && change.expectedRevision === current.revision && equivalentScope(current, change)) return current;
          // auto already follows the user's requested outputs. A model-side format guess
          // must neither ask again nor approve a Rhino substitute for required GH work.
          const ghRequired = continuationChain(this.store.all<RunRecord>('run'), latest).some(prior => prior.taskIntent?.ghParametric === true || inferRequirements(prior.run.frozenInput.intent)?.ghParametric === true);
          if (!promotionRequired && redundantRhinoDeliveryPreference(current, change, ghRequired)) return { ...current, adjustment: 'not_needed', guidance: 'The confirmed targets, roles and deliveryMode remain unchanged. auto already follows the user delivery request; PNG previews and Rhino parameter programs do not require rhino_geometry approval. Continue under the current working set and verify the requested lightweight artifacts. deliveryMode is not a file-export selector and never grants execution authority.' };
          const observedLists = this.devices.list(latest.principalId, latest.projectId).filter(device => device.connectionState === 'online').map(device => this.devices.observed(device.deviceId).targets);
          const observed = observedLists.flatMap(list => list.targets);
          // D10: one confirmation covers the Rhino output a GH edit bakes into, whoever authorizes the change.
          change = completeRhinoOutput(change, observedLists);
          const chain = continuationChain(this.store.all<RunRecord>('run'), latest);
          const named = namedScopeAuthorized(current, change, latest.run.frozenInput.intent, observed, latest.run.frozenInputRefs);
          if (named || chainInstructionAuthorized(current, change, chain.map(run => run.run.frozenInput.intent), observed, chain.flatMap(run => run.run.frozenInputRefs))) {
            const { reason: _reason, ...update } = change;
            const result = this.updateWorkingSet(actor, latest.run.conversationId, update);
            this.store.put('working_set_instruction', runId + ':' + result.revision, named ? { intent: latest.run.frozenInput.intent, revision: result.revision }
              : { intent: chain.map(run => run.run.frozenInput.intent).find(rhinoModelingInstruction)!, revision: result.revision, basis: 'chain_instruction', chainRunIds: chain.map(run => run.run.runId) });
            return result;
          }
          // D14: a YOLO run accepts a valid change itself, with the same validation as a person's acceptance; the
          // proposal, its acceptance and the audit commit together or not at all. A replayed tool call applies once.
          if (approvalModeOf(latest.run.frozenInput) === 'yolo') {
            const prior = toolId ? this.store.all<{ runId?: string; toolCallId?: string; basis?: string }>('working_set_instruction').find(value => value.runId === runId && value.toolCallId === toolId && value.basis === 'yolo') : undefined;
            if (prior) return this.getWorkingSet(actor, latest.run.conversationId);
            return this.store.transaction(() => {
              const proposal = this.proposeWorkingSet(actor, latest.run.conversationId, change, 'model');
              const result = this.decideWorkingSet(actor, latest.run.conversationId, { proposalId: proposal.proposalId, expectedRevision: proposal.change.expectedRevision, accept: true }, false);
              this.store.put('working_set_instruction', runId + ':' + result.revision, { intent: latest.run.frozenInput.intent, revision: result.revision, basis: 'yolo', runId, ...(toolId ? { toolCallId: toolId } : {}), proposalId: proposal.proposalId, revisionBefore: current.revision });
              return result;
            });
          }
          const describe = (entries: contracts.WorkingSetEntry[]) => entries.length ? entries.map(entry => {
            if (entry.artifactRef) return `${this.artifacts.get(entry.artifactRef).name} · v${entry.artifactRef.version} · ${roles[entry.role]}`;
            const target = entry.target!;
            const observed = this.devices.observed(target.deviceId).targets.targets.find(item => targetIdentity(item.target) === targetIdentity(target));
            const device = this.devices.list(latest.principalId, latest.projectId).find(item => item.deviceId === target.deviceId);
            const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
            const document = metadata && 'documentId' in metadata ? metadata.documentId?.slice(0, 8) : '宿主';
            const component = metadata && 'componentId' in metadata ? ` / 组件 ${metadata.componentId?.slice(0, 8)}` : '';
            let destination = '';
            if (metadata?.targetKind === 'Grasshopper') {
              if (entry.outputTarget) {
                const output = entry.outputTarget.kind === 'host_handle' ? entry.outputTarget.metadata : entry.outputTarget.kind === 'host_selector' ? entry.outputTarget : null;
                const outputObserved = this.devices.observed(entry.outputTarget.deviceId).targets.targets.find(item => targetIdentity(item.target) === targetIdentity(entry.outputTarget!));
                destination = ` → Rhino 输出：${outputObserved?.displayName ?? '未观测文档'} / ${output && 'documentId' in output ? output.documentId?.slice(0, 8) : ''}（可写入/Bake）`;
              } else destination = ' → Rhino 输出：未指定（执行 Bake 前需确认）';
            }
            return `${observed?.displayName ?? entry.label} · ${device?.displayName ?? target.deviceId} / ${document}${component} · ${roles[entry.role]}${destination}`;
          }).join('\n') : '无';
          const deliveryLabels = { auto: '按任务要求', gh_parametric: 'GH 参数化模型', rhino_geometry: 'Rhino 几何模型' };
          const prompt = `${change.reason}\n当前关联：\n${describe(current.entries)}\n调整为：\n${describe(change.entries)}\n交付形式：${deliveryLabels[current.deliveryMode ?? 'auto']} → ${deliveryLabels[change.deliveryMode ?? current.deliveryMode ?? 'auto']}\n仅影响后续执行，已派发执行保持原目标。`;
          if (prompt.length > 8192) fail(400, 'working_set_too_large', 'validation', 'Scope proposal is too large to review in one question; use the full working-set editor.');
          const proposal = this.proposeWorkingSet(actor, latest.run.conversationId, change, 'model');
          latest.workingSetProposalId = proposal.proposalId; this.store.put('run', runId, latest);
          await this.requestInput(runId, [{ questionId: 'working_set', kind: 'choice', prompt, required: true, options: [{ optionId: 'accept', label: '确认关联范围' }, { optionId: 'reject', label: '保留当前范围' }] }], signal, toolId);
          return this.getWorkingSet(actor, latest.run.conversationId);
        },
        discover: async (targetRef?: string, inspectOnly = false) => {
          let latest = this.dispatchable(runId, false);
          const recoveryInspect = this.recoveryBlocks(latest);
          const target = targetRef ? this.discoveryTarget(latest, targetRef) : undefined;
          reusableDiscovery = undefined;
          const devices = this.devices.list(latest.principalId, latest.projectId);
          const observations = await Promise.all(devices.filter(device=>!target || device.deviceId===target.deviceId).map(async device => {
            try {
              const observation = await discover(device.deviceId, target?.deviceId === device.deviceId ? target : undefined);
              // Untargeted discovery is already authoritative for the Router lane,
              // but never reuse its host catalog as a document-specific response.
              if (!targetRef && latest.run.selectedTarget?.kind === 'router_local' && latest.run.selectedTarget.deviceId === device.deviceId) reusableDiscovery = { target: canonicalJson(latest.run.selectedTarget), epoch: device.connectionEpoch, observation };
              return observation;
            }
            catch (error) { if (target?.deviceId === device.deviceId) throw error; return this.devices.observed(device.deviceId); }
          }));
          latest = this.dispatchable(runId, false);
          for (const observed of observations) for (const entry of observed.targets.targets) this.visual.observeTarget(latest, entry.target);
          if (target && targetRef) {
            this.resolveTargetReference(latest, targetRef);
            const observation = observations.find(value => value.targets.deviceId === target.deviceId)!;
            latest = this.dispatchable(runId, false);
            this.resolveTargetReference(latest, targetRef);
            const conversation = this.store.require<ConversationRecord>('conversation', latest.run.conversationId);
            const actor: Actor = { kind: 'user', principalId: latest.principalId, sessionId: '', csrfToken: '' };
            if (inspectOnly || recoveryInspect || this.recoveryBlocks(latest)) return { devices, observations, targetReferences: this.availableTargetReferences(latest), selectedTarget: latest.run.selectedTarget ?? null, targetDiscovery: { targetRef, ...observation }, workingSet: this.getWorkingSet(actor, latest.run.conversationId) };
            if (latest.run.frozenDeviceFileRefs?.some(ref => ref.deviceId !== target!.deviceId)) fail(409, 'device_file_device_conflict', 'conflict', 'This task is pinned to its input device. Explicitly transfer or synchronize the source before choosing another device.');
            this.registerCreatedTarget(latest, target);
            if (!this.creationContextAllowed(latest, target)) requireWorkingTarget(this.getWorkingSet(actor, latest.run.conversationId), target);
            this.store.transaction(() => {
              latest.run.selectedTarget = target; conversation.selectedTarget = target;
              this.store.put('conversation', latest.run.conversationId, conversation); this.saveRun(latest);
            });
            reusableDiscovery = { target: canonicalJson(target), epoch: this.devices.list(latest.principalId, latest.projectId).find(device => device.deviceId === target.deviceId)?.connectionEpoch, observation };
            this.actionObservations.set(runId, actionObservation(target, reusableDiscovery.epoch, this.getWorkingSet(actor, latest.run.conversationId).revision, observation, 'discover'));
            return { devices, observations, targetReferences: this.availableTargetReferences(latest), selectedTarget: target, selectedTargetRef: targetRef, targetDiscovery: { targetRef, ...observation } };
          }
          return { devices, observations, targetReferences: this.availableTargetReferences(latest), selectedTarget: latest.run.selectedTarget ?? null, workingSet: this.getWorkingSet({ kind: 'user', principalId: latest.principalId, sessionId: '', csrfToken: '' }, latest.run.conversationId) };
        },
        assertTargetAuthorized: callId => {
          if (!this.store.get('tool_call', runId + ':' + callId)) this.assertTargetAuthorized(this.store.require<RunRecord>('run', runId), callId);
        },
        execute: executeForModel,
        runCode: async (callId, request, signal) => {
          // A replay of a call that already produced an execution returns that execution, like execute() does: the
          // retained record is looked up before dispatchability or target resolution can refuse it.
          const replay = !!this.store.get<string>('tool_call', runId + ':' + callId) && !!this.store.get('composed_code', runId + ':' + callId);
          if (!replay) this.assertTargetAuthorized(this.store.require<RunRecord>('run', runId), callId);
          const active = replay ? this.store.require<RunRecord>('run', runId) : this.dispatchable(runId, !request.targetRef);
          if (request.targetRef && !replay) this.resolveTargetReference(active, request.targetRef, true);
          const prepared = await observeTaskStage({ id: id(), parentId: callId, toolCallId: callId, requestId: routeContext.getStore()?.requestId, stage: 'prepare' }, event => this.recordDiagnostic(runId, event), async () => prepareCodeRun(this.store, this.artifacts, active, callId, request));
          const result = await executeForModel(callId, prepared.call, request.inputBindings, signal, request.targetRef, request.repairsExecutionId, undefined, true);
          return { ...(result as ExecutionResult), prepared };
        },
        reconcile: (executionId, signal) => this.reconcileExecution(runId, executionId, signal),
        noticeInbox: () => [...this.notices.modelItems(runId), ...deferredAnswerItems(this.store, runId)],
        noticeDelivered: ids => this.notices.delivered(markDeferredDelivered(this.store, ids)),
        diagnostic: event => this.recordDiagnostic(runId, event),
        requestInput: async (questions, signal, toolCallId) => {
          this.assertTargetAuthorized(this.store.require<RunRecord>('run', runId));
          // D16: a YOLO run publishes design questions without waiting; a target choice still waits.
          if (approvalModeOf(this.store.require<RunRecord>('run', runId).run.frozenInput) === 'yolo' && deferrable(questions)) return this.deferInput(runId, questions, toolCallId);
          // Only the service states an assumption; a waiting question has none.
          questions = questions.map(question => { if (question.kind !== 'choice' || question.assumedOptionId === undefined) return question; const { assumedOptionId: _assumed, ...rest } = question; return rest; });
          const started = performance.now();
          try { return await this.requestInput(runId, questions, signal, toolCallId); }
          finally { this.recordTiming(runId, 'inputWait', performance.now() - started); }
        },
        artifactRead: (callId, ref, sourceRunId) => {
          const active = this.store.require<RunRecord>('run', sourceRunId ?? runId);
          if (active.run.conversationId !== conversation.summary.conversationId || active.projectId !== record.projectId) return;
          if (sourceRunId && sourceRunId !== runId) { try { this.authorizedRunArtifact(active, ref); } catch { return; } }
          else this.authorizedRunArtifact(active, ref);
          this.visual.read(active, ref, callId);
        },
        creationHint: () => {
          // The run's requested new documents and, when exactly one existing document may host the creation, the
          // reference to run it on: the creation grants no other write to that document (creationContextAllowed).
          const latest = this.store.require<RunRecord>('run', runId);
          return (latest.taskIntent?.newDocuments ?? []).map(kind => {
            // new_document runs on a Rhino document, gh_create_document on the Grasshopper host.
            const scope = kind === 'Rhino' ? 'RhinoDocument' : 'Host';
            const reference = this.availableTargetReferences(latest).find(value => { const m = (value.target.kind === 'host_handle' ? value.target.metadata : value.target) as { targetKind?: string; scope?: string };
              return m.targetKind === kind && m.scope === scope && this.creationContextAllowed(latest, value.target); });
            return { kind, operation: kind === 'Rhino' ? 'new_document' : 'gh_create_document', ...(reference ? { targetRef: reference.targetRef, note: 'Creation only: run the operation on this targetRef; the existing document is its context and receives no other write, and no working-set change is needed. Model only in the created document.' } : { note: 'No single Ready document can host the creation; ask the user to open one.' }) };
          });
        },
        visualReview: async args => {
          const active = this.dispatchable(runId, false);
          if (args.action === 'list') return this.visual.list(active);
          for (const ref of [...(args.referenceRefs ?? []), ...(args.previewRef ? [args.previewRef] : [])]) this.authorizedRunArtifact(active, ref);
          if (args.action === 'declare') return this.declareVisual(active, args);
          const value = this.visual.review(active, args); this.progress.refresh(active); return value;
        },
        declare: (toolId, declarations, targetRef, action) => this.applyDeclarations(runId, toolId, declarations, targetRef, action),
        readArtifact: async (ref,scene,slice,slices) => {
          const active=this.dispatchable(runId,false);
          return readArtifactContext({authorize:ref=>{this.authorizedRunArtifact(active,ref);},artifact:ref=>this.artifacts.get(ref),bytes:ref=>readFileSync(this.artifacts.path(ref)),execution:id=>this.store.get<ExecutionRecord>('execution',id)},ref,scene,slice,slices);
        },
        createCode: async (name, content) => { const active = this.dispatchable(runId, false); delete active.completion; delete active.run.deliverableRefs; this.store.put('run', runId, active); return this.artifacts.createCode(active.projectId, runId, name, content); },
        createVisual: async (name, format, content, author) => { const active = this.dispatchable(runId, false); delete active.completion; delete active.run.deliverableRefs; this.store.put('run', runId, active); return this.artifacts.createVisual(active.projectId, runId, name, format, content, { ...author, runId }); },
        createProgram: async request => { const active = this.dispatchable(runId, false); delete active.completion; delete active.run.deliverableRefs; this.store.put('run', runId, active); return publishParameterProgram(this.artifacts, active.projectId, runId, request); },
        ...(this.hybrid?.canvasGenerationAvailable ? {
          generateModel: async (toolCallId: string, args: { prompt?: string; imageRef?: ArtifactRef; faceTier?: number; jobId?: string }, signal?: AbortSignal) => {
            this.assertTargetAuthorized(this.store.require<RunRecord>('run', runId));
            const active = this.dispatchable(runId, false);
            const scope = { principalId: active.principalId, projectId: active.projectId, runId };
            const key = runId + ':' + toolCallId;
            let record = args.jobId ? this.store.all<AgentModelGeneration>('agent_model_generation').find(value => value.runId === runId && value.jobId === args.jobId)
              : this.store.get<AgentModelGeneration>('agent_model_generation', key);
            if (args.jobId && !record) fail(404, 'model_generation_not_found', 'validation', 'No generation with this jobId was started in this run.');
            if (!record) {
              if (!args.prompt === !args.imageRef) fail(400, 'model_generation_input', 'validation', 'Give either a text prompt or one image, not both.');
              if (args.imageRef) this.authorizedRunArtifact(active, args.imageRef);
              const credits = args.imageRef ? AGENT_GENERATION_CREDITS.image : AGENT_GENERATION_CREDITS.text;
              const faceLimit = args.faceTier !== undefined && (FACE_TIERS as readonly number[]).includes(args.faceTier) ? args.faceTier : FALLBACK_FACE_TIER;
              // Paid work needs the person's authorization: the request itself instructed it, or they confirm this
              // generation now in a question that states its cost (never an earlier or unrelated approval).
              const chain = continuationChain(this.store.all<RunRecord>('run'), active);
              let basis = chainRequestsModelGeneration(chain.map(run => run.run.frozenInput.intent)) ? 'request' : '';
              // D15: a YOLO run does not ask about the cost; the per-run limit below still applies.
              if (!basis && approvalModeOf(active.run.frozenInput) === 'yolo') basis = 'yolo';
              if (!basis) {
                const subject = args.prompt ? `文字描述「${args.prompt.slice(0, 160)}」` : '所选图片';
                const answers = await this.requestInput(runId, [{ questionId: 'model_generation_cost', kind: 'choice', required: true,
                  prompt: `助手想用 Tripo3D 根据${subject}生成一个三维参考模型（约 ${credits} credits，面数上限 ${faceLimit}）。是否生成？`,
                  options: [{ optionId: 'confirm', label: `生成（约 ${credits} credits）` }, { optionId: 'decline', label: '不生成' }] }], signal) as { questionId: string; kind: string; optionId?: string }[];
                // Not bound to this tool call: after a restart the call ends and the model asks again, instead of a
                // recovered aimo_request_input result conflicting with the pending generation call.
                if (!answers.some(value => value.questionId === 'model_generation_cost' && value.kind === 'choice' && value.optionId === 'confirm'))
                  fail(409, 'model_generation_declined', 'validation', 'The person declined this generation. Continue without it or explain what is missing; do not ask again for the same subject.');
                basis = 'confirmed';
              }
              // Limit and reservation in one transaction, so parallel calls cannot both pass the check.
              const reserved: AgentModelGeneration = { runId, toolCallId, jobId: '', faceLimit, credits, basis, at: now() };
              this.store.transaction(() => {
                if (this.store.all<AgentModelGeneration>('agent_model_generation').filter(value => value.runId === runId).length >= 2) fail(409, 'model_generation_limit', 'validation', 'This run already made 2 paid generations; use their results.');
                this.store.put('agent_model_generation', key, reserved);
              });
              try { record = { ...reserved, jobId: this.hybrid!.generateForRun(scope, 'agent:' + key, { ...(args.prompt ? { prompt: args.prompt } : {}), ...(args.imageRef ? { imageRef: args.imageRef } : {}), faceLimit }).jobId }; }
              catch (error) { this.store.delete('agent_model_generation', key); throw error; }
              this.store.put('agent_model_generation', key, record);
            }
            if (!record.jobId) {
              // A reservation whose submit never recorded its job (a crash in between): the same submission key is
              // idempotent in the module jobs, so this either finds the job already admitted or admits it once.
              if (args.jobId || !args.prompt === !args.imageRef) fail(409, 'model_generation_pending', 'conflict', 'This generation is still being started; repeat the original call.');
              record = { ...record, jobId: this.hybrid!.generateForRun(scope, 'agent:' + key, { ...(args.prompt ? { prompt: args.prompt } : {}), ...(args.imageRef ? { imageRef: args.imageRef } : {}), faceLimit: record.faceLimit }).jobId };
              this.store.put('agent_model_generation', key, record);
            }
            await this.hybrid!.waitSettled(record.jobId, signal);
            let view = this.hybrid!.status(scope, record.jobId);
            // After a restart or an exhausted poll budget: ask the provider about the recorded task (never submits new paid work).
            if (view.state === 'interrupted' || view.state === 'unknown') { try { view = await this.hybrid!.reconcile(scope, record.jobId); } catch { /* the recorded state stands */ } }
            const payload = view.payload && typeof view.payload === 'object' && !Array.isArray(view.payload) ? view.payload as Parameters<typeof importedDimensions>[0] : {};
            const dimensions = importedDimensions(payload);
            // Which output is which: the neutral mesh is what aimo_model_read measures; the GLB is what the person views.
            const typed = view.outputRefs.map(ref => ({ ref, mediaType: this.artifacts.get(ref).mediaType }));
            const meshRef = typed.find(value => value.mediaType !== 'model/gltf-binary')?.ref, glbRef = typed.find(value => value.mediaType === 'model/gltf-binary')?.ref;
            return { jobId: view.jobId, state: view.state, outputRefs: view.outputRefs, ...(meshRef ? { meshRef } : {}), ...(glbRef ? { glbRef } : {}), ...(dimensions ? { dimensions } : {}), ...(view.error ? { error: view.error } : {}), credits: record.credits, faceLimit: record.faceLimit,
              ...(view.state === 'succeeded' ? { next: 'Reference geometry only: read meshRef with aimo_model_read (summary, then sections at the heights or offsets you need) and rebuild the parts as editable Rhino geometry. Do not generate again for the same subject.' }
                : view.state === 'queued' || view.state === 'running' ? { next: `Still running; call aimo_generate_model with only jobId "${view.jobId}" to wait for it (no new charge).` }
                : { next: 'The generation did not succeed; report it and continue without it, or with the person\'s agreement try once more.' }) };
          },
          readModel: async (args: { artifactRef: ArtifactRef; view: 'summary' | 'samples' | 'section'; count?: number; axis?: 'x' | 'y' | 'z'; offset?: number }) => {
            const active = this.dispatchable(runId, false);
            this.authorizedRunArtifact(active, args.artifactRef);
            if (this.artifacts.get(args.artifactRef).mediaType === 'model/gltf-binary') fail(415, 'model_read_mesh_required', 'validation', 'Pass the generation\'s meshRef; a GLB is for viewing only.');
            const scope = { principalId: active.principalId, projectId: active.projectId, runId };
            return this.hybrid!.read(scope, args.artifactRef, args.view === 'section' ? { kind: 'section', axis: args.axis ?? 'z', offset: args.offset ?? 0 } : args.view === 'samples' ? { kind: 'samples', ...(args.count ? { count: args.count } : {}) } : { kind: 'summary' });
          },
        } : {}),
        complete: async (summary, refs, request) => {
          this.assertTargetAuthorized(this.store.require<RunRecord>('run', runId));
          // A late design answer reaches the model before the run can finish: the next request carries it (D17).
          if (undeliveredDeferredAnswers(this.store, runId)) fail(409, 'input_answer_pending', 'conflict', 'The person just answered a design question you continued past; read the aimo.input-answer message in your next turn and adjust the work if it differs from your assumption before completing.');
          const report = this.complete(runId, summary, refs, request);
          if (report.status === 'verified') await this.composition.compose(runId);
          return report;
        },
        delta: (messageId, delta, offset) => this.checkpointStream(conversation, runId, messageId, delta, offset),
        syncHistory: () => this.syncHistory(conversation.summary.conversationId),
        modelTurn: () => { const latest = this.store.require<RunRecord>('run', runId); latest.metrics.modelTurns++; this.store.put('run', runId, latest); },
      } });
      Object.assign(conversation, this.store.require<ConversationRecord>('conversation', conversation.summary.conversationId));
      conversation.transcriptInitialized = true; this.store.put('conversation', conversation.summary.conversationId, conversation);
      record = this.store.require<RunRecord>('run', runId);
      if (record.run.cancelSummary.requested || this.stopping) { await holder.session.abort(); return; }
      record.modelState = 'running'; this.store.put('run', runId, record);
      // Automatic recall, once per run and before its first prompt: evidence on the record, text through learningContext.
      if (this.experience && !record.experienceRecall) {
        try { const recall = this.experience.recall(record, text); if (recall) { record.experienceRecall = recall.evidence; this.store.put('run', runId, record); } }
        catch { /* a failed recall is no recall */ }
      }
      const context = (latest: RunRecord): SessionRunContext => ({ conversationId: latest.run.conversationId, runId, agentId: conversation.agentId, frozenInput: latest.run.frozenInput, skillBundleRef: bundleRef(latest.bundle), authorizedArtifactRefs: latest.run.frozenInputRefs, ...(latest.run.frozenDeviceFileRefs?.length ? { authorizedDeviceFileRefs: structuredClone(latest.run.frozenDeviceFileRefs), deviceInputMetadata: latest.run.frozenDeviceFileRefs.map(ref => this.deviceInputs.describeInput(latest.principalId, latest.projectId, ref.deviceId, ref)) } : {}), ...(latest.run.targetRecovery ? { targetRecovery: latest.run.targetRecovery } : {}), ...(latest.run.selectedTarget ? { selectedTarget: latest.run.selectedTarget } : {}) , ...(conversation.summary.forkedFrom ? { inheritedHistory: { forkedFrom: conversation.summary.forkedFrom, guidance: INHERITED_HISTORY_GUIDANCE } } : {}) });
      this.store.admit(); // Recovered facts remain readable; a new model turn still needs storage admission.
      const recovery = record.run.targetRecovery;
      const recovering = recovery !== undefined && (recovery.status !== 'rebound' || !!recovery.explainedAt && !holder.session.hasTargetRecoveryResolved?.(runId));
      const skipPrompt = recovery?.explainedAt && recovering;
      if (!skipPrompt) {
        const turn = { forced: false, timer: undefined as ReturnType<typeof setTimeout> | undefined };
        if (this.recoveryBlocks(record)) this.targetRecoveryTurns.set(runId, turn);
        if (recovery?.status === 'awaiting_confirmation') {
          turn.timer = setTimeout(() => {
            if (this.store.require<RunRecord>('run', runId).run.targetRecovery?.status === 'awaiting_confirmation') this.forceTargetRecoveryEnd(runId);
          }, 180_000);
          turn.timer.unref();
        }
        try { await holder.session.prompt(text, context(record)); }
        catch (error) {
          const latest = this.store.require<RunRecord>('run', runId);
          if (!recovering || latest.run.cancelSummary.requested || this.stopping) throw error;
          // Even a failed explanatory turn yields to the target gate, never automatic continuation.
        } finally {
          this.clearTargetRecoveryTimer(runId); this.targetRecoveryTurns.delete(runId);
          if (turn.forced) {
            const latest = this.store.require<RunRecord>('run', runId);
            delete latest.lastModelFailure; delete latest.lastModelStop; this.store.put('run', runId, latest);
          }
        }
      }
      record = this.store.require<RunRecord>('run', runId);
      const afterPrompt = record.run.targetRecovery;
      const explained = afterPrompt && !afterPrompt.explainedAt && holder.session.hasTargetRecoveryExplained?.(runId);
      if (explained) afterPrompt.explainedAt = now();
      if (afterPrompt && (afterPrompt.status !== 'rebound' || afterPrompt.explainedAt && !holder.session.hasTargetRecoveryResolved?.(runId))) {
        if (afterPrompt.status === 'awaiting_confirmation') {
          record.run.recovery = { state: 'waiting', cause: 'target', attempt: record.completionContinuations ?? 0, transportAttempts: record.transportRecoveries ?? 0, message: '等待你在任务卡上选择要继续的文档。' };
        } else delete record.run.recovery;
        this.saveRun(record);
        if (record.run.cancelSummary.requested || this.stopping) return;
        if (afterPrompt.status === 'awaiting_confirmation') await this.waitForTargetRecovery(runId);
        record = this.store.require<RunRecord>('run', runId);
        if (record.run.cancelSummary.requested || this.stopping) return;
        delete record.run.recovery; delete record.lastModelFailure; delete record.lastModelStop;
        this.saveRun(record);
        if (record.run.targetRecovery?.status === 'history_only') return;
        if (record.run.targetRecovery?.status === 'rebound') {
          if (record.run.targetRecovery.explainedAt) {
            if (!holder.session.hasTargetRecoveryResolved?.(runId)) {
              if (!holder.session.resolveTargetRecovery) fail(409, 'target_recovery_unsupported', 'capability', 'This session cannot continue after target recovery.');
              const target = record.run.targetRecovery.resolvedTarget!;
              const candidate = record.run.targetRecovery.candidates.find(value => canonicalJson(value.target) === canonicalJson(target));
              const label = this.recoveryTargetLabel(candidate);
              await holder.session.resolveTargetRecovery(runId, `目标已恢复：用户选择继续修改「${label}」。此前的恢复限制已解除，按原任务继续，先确认该文档的当前状态。`);
            }
          } else await holder.session.prompt(text, context(record));
        }
      } else {
        if (explained) this.saveRun(record);
        // Selection may have committed while the explanatory prompt failed before recording its message.
        if (recovering && afterPrompt?.status === 'rebound' && !afterPrompt.explainedAt && !record.run.cancelSummary.requested && !this.stopping)
          await holder.session.prompt(text, context(record));
      }
      while (holder.session.continue) {
        record = this.store.require<RunRecord>('run', runId);
        if (this.workers && !prepared && !record.completion && !record.run.blockers?.length && !record.run.cancelSummary.requested && !this.stopping) {
          const scope = workerScope(record);
          // Advisory workers are waited on too: the delegation guidance tells the model it may end
          // its turn because children report back. Waiting only for `required` ones made every such
          // stop an unprogressed recovery attempt (run 1580d00f stalled out while its worker ran).
          const live = () => this.workers!.manager.list(scope).filter(task => ['queued', 'running'].includes(task.state));
          let pending = live();
          while (pending.length && !this.stopping && !this.store.require<RunRecord>('run', runId).run.cancelSummary.requested) {
            await this.workers.manager.wait(scope, pending.map(task => task.id), 'any', 30_000);
            pending = live();
          }
          const delivered = await holder.session.deliverWorkers?.() ?? 0;
          record = this.store.require<RunRecord>('run', runId);
          if (delivered && holder.session.continue && (record.completionContinuations ?? 0) < 8 && !record.run.cancelSummary.requested && !this.stopping && !record.run.error) {
            record.completionContinuations = (record.completionContinuations ?? 0) + 1;
            this.store.put('run', runId, record);
            await holder.session.continue('New worker results are persisted in this session. Inspect and integrate them, accept required candidates through aimo_subagent_control, and continue the existing design. Do not redo the workers implementation or replay host writes.');
            continue;
          }
        }
        // Accepted answers own a model turn even when an earlier aimo_complete succeeded or recovery ran out.
        // The final pending check and finalization below are synchronous with answerDeferred's admission check.
        if (undeliveredDeferredAnswers(this.store, runId) && !record.run.cancelSummary.requested && !this.stopping && !record.run.error) {
          await holder.session.continue('Read the new aimo.input-answer message, adjust the work to the answer, and verify completion again.');
          continue;
        }
        if (!this.recoveryBlocks(record) && this.completeHostPrerequisiteStop(record, conversation)) break;
        const blockers = this.failures.sync(record);
        const verifiedProgress = (this.progress.record(runId)?.plan.steps.filter(step => step.kind !== 'group' && step.status === 'completed').length ?? 0)
          + this.store.all<ExecutionRecord>('execution').filter(e => {
            const count = e.submit.operationOrCode?.kind === 'sequence' ? e.submit.operationOrCode.steps.length : 1;
            return e.submit.runId === runId && e.snapshot.outcome === 'succeeded' && e.snapshot.resultCompleteness === 'complete' && e.readOnlySteps?.length !== count;
          }).length + blockers.filter(b => b.state === 'resolved').length + this.visual.list(record).filter(v => v.state === 'passed').length;
        const attempts = record.completionContinuations ?? 0;
        const decision = decideRecovery({ attempts, transports: record.transportRecoveries ?? 0,
          normalAttempts: record.normalContinuations ?? Math.max(0, attempts - (record.transportRecoveries ?? 0)),
          stalls: record.completionStalls ?? Math.min(attempts, 2), progress: record.completionProgress ?? 0 }, {
          phase: record.run.phase, stopped: record.lastModelStop, failure: record.lastModelFailure,
          cancelled: record.run.cancelSummary.requested, shuttingDown: this.stopping, complete: !!record.completion || !!record.run.blockers?.length,
          unsafe: !!record.run.error,
          completionRejected: !!record.completionAttempted,
          repairableCompletion: ['host_delivery_required', 'blocker_unverified', 'model_file_delivery_required', 'plan_incomplete', 'visual_review_required', 'visual_declaration_required', 'detail_transfer_quality_required', 'workflow_repair_required', 'worker_required_pending'].includes(record.completionFailure ?? ''), verifiedProgress,
        });
        if (decision.kind === 'stop') {
          if (!record.run.cancelSummary.requested && !this.stopping && ['auth', 'authentication', 'quota'].includes(record.lastModelFailure ?? '')) {
            const blockedBy = record.lastModelFailure === 'quota' ? 'quota' : 'auth';
            record.run.blockers = [{ blockedBy, code: 'model_' + blockedBy, message: blockedBy === 'auth' ? 'Model authentication expired.' : 'Model quota is exhausted.', next: { hint: blockedBy === 'auth' ? 'Sign in to the model provider again, then continue.' : 'Restore the provider quota, then continue.' } }];
            delete record.completion; delete record.run.deliverableRefs;
          }
          if (decision.reason === 'stalled') record.completionStalls = 2;
          if (record.lastModelFailure && !record.run.blockers?.length && !record.run.error && !record.run.cancelSummary.requested && !this.stopping) record.run.error = new CloudError(502, 'model_response_incomplete', 'execution',
            record.lastModelFailure === 'length' ? '模型达到响应长度限制，任务尚未完成。请检查已生成内容后继续。'
            : decision.reason === 'transport' ? '模型连接恢复已达到 2 次上限，任务尚未完成。'
            : decision.reason === 'total' ? '自动继续已达到整项任务的 8 次上限，任务仍未完成。'
            : '模型响应中断，任务尚未完成。已有结果已保留，可点击「继续完成剩余部分」从中断处继续。').error;
          if (record.run.recovery) record.run.recovery.state = 'stopped';
          this.store.put('run', runId, record); break;
        }
        record.completionContinuations = decision.budget.attempts;
        record.transportRecoveries = decision.budget.transports;
        record.normalContinuations = decision.budget.normalAttempts;
        record.completionStalls = decision.budget.stalls; record.completionProgress = decision.budget.progress;
        record.run.recovery = { state: decision.delayMs ? 'waiting' : 'resuming', cause: decision.cause,
          attempt: decision.budget.attempts, transportAttempts: decision.budget.transports,
          ...(decision.delayMs ? { retryAt: new Date(Date.now() + decision.delayMs).toISOString() } : {}),
          message: decision.cause === 'transport' ? '模型连接中断，正在恢复已有任务。' : '正在继续未完成的任务和核验。' };
        this.store.admit(); this.saveRun(record);
        if (!await waitForRecovery(decision.delayMs, () => this.stopping || this.store.require<RunRecord>('run', runId).run.cancelSummary.requested)) break;
        record = this.store.require<RunRecord>('run', runId);
        if (record.run.error || record.run.phase !== 'running') break;
        record.run.recovery!.state = 'resuming'; delete record.run.recovery!.retryAt;
        delete record.lastModelStop; delete record.lastModelFailure;
        this.store.admit(); this.saveRun(record);
        await holder.session.continue(`The task is not verified complete. Continue the remaining user-requested work in this same run (continuation ${record.completionContinuations}/8; consecutive stops without new verified progress ${record.completionStalls}/2; cause ${decision.cause}). Use persisted messages and tool results. Preserve the existing plan hierarchy, current executable leaf, checks and deliveries; do not add work merely to reset continuation limits. Do not repeat the user request, replay existing host writes, or dispatch partial calls from an interrupted response. A progress report is not task completion. Inspect existing evidence and resume only unfinished work. Repair missing completion evidence when safe; if blocked report the blocker. Deliver the results, complete the plan, and call aimo_complete with only final deliverable refs (or [] for text-only work). Current persisted plan: ${canonicalJson(this.progress.stateForModel(runId))}. Execution blockers: ${canonicalJson(record.run.workflowBlockers ?? [])}. Visual work: ${canonicalJson(this.visual.list(record))}`);
      }
    } catch (error) {
      record = this.store.require<RunRecord>('run', runId);
      // Stopping the service aborts the turn, and that abort arrives here as a failure. Stamping
      // a run error for it makes the stop permanent: the run is later resolved as `failed`, so
      // answering the question that the stop preserved could never succeed. A stop is not a task
      // outcome, and the phase set below already records that the run was interrupted.
      if (!record.run.cancelSummary.requested && !this.stopping) record.run.error = error instanceof CloudError ? error.error : new CloudError(500, 'pi_run_failed', 'execution', 'Pi execution stopped unexpectedly; inspect protected service diagnostics.').error;
      this.store.put('run', runId, record);
    } finally {
      this.clearTargetRecoveryTimer(runId); this.targetRecoveryTurns.delete(runId); this.targetRecoveryWaiters.delete(runId);
      // No request follows: stop admitting notice actions and report finished results the model never received.
      this.noticeFinishing.add(runId); try { this.notices.undelivered(runId); } catch { /* Delivery state is advisory; the action records remain. */ }
      if (this.workers) this.workers.manager.cancelRun(workerScope(this.store.require<RunRecord>('run', runId)));
      record = this.store.require<RunRecord>('run', runId); record.modelState = 'stopped'; record.run.cancelSummary.modelStopped = true;
      if (record.run.recovery) {
        record.run.recovery.state = 'stopped'; delete record.run.recovery.retryAt;
        record.run.recovery.message = record.run.cancelSummary.requested ? '任务恢复已取消。' : this.stopping ? '恢复已中断，等待显式继续。' : record.completion && !record.run.error && !record.lastModelFailure ? '任务恢复后已完成核验。' : '恢复已停止，任务仍有未完成事项。';
      }
      if (record.run.phase !== 'terminal') {
        // A transfer the user has explicitly written off is resolved: its outputs are known to be
        // missing. Leaving it in `unresolved` is what pinned the run in `recovery_required`.
        const unresolved = record.run.executionSummaries.some(e => e.outcome === 'unknown' || e.resultCompleteness !== 'complete' && !e.transferClosed);
        if (record.run.targetRecovery?.status === 'history_only') {
          record.run.phase = 'terminal'; record.run.outcome = 'blocked'; delete record.run.error; delete record.run.recovery;
          record.run.blockers = [{ blockedBy: 'host', code: 'target_recovery_history_only', message: '原文档不可用，按你的选择仅查看了历史，未写入任何文档。', next: { hint: 'Open the original document or choose another one, then send a new request to continue editing.' } }];
        }
        else if (this.stopping) record.run.phase = unresolved ? 'recovery_required' : 'interrupted';
        else if (unresolved) record.run.phase = record.run.cancelSummary.requested ? 'cancelling' : 'recovery_required';
        else if (record.run.cancelSummary.requested) { record.run.phase = 'terminal'; record.run.outcome = 'cancelled'; }
        else {
          record.run.phase = 'terminal'; record.run.outcome = record.run.blockers?.length && !record.run.error ? 'blocked' : record.completion && !record.run.error && !record.lastModelFailure ? 'succeeded' : 'failed';
          if (!record.completion && !record.run.blockers?.length && !record.run.error) record.run.error = new CloudError(409, 'completion_unverified', 'execution', record.completionAttempted
            ? `任务完成核验未通过：${record.completionFailure === 'plan_incomplete' ? '仍有步骤未交付或未核验' : record.completionFailure === 'artifact_forbidden' || record.completionFailure === 'not_found' ? '交付文件不可用或不属于当前任务' : '执行结果或交付信息不满足完成条件'}。请查看任务步骤和执行报告。`
            : (record.completionContinuations ?? 0) >= 8 ? '自动继续已达到整项任务的 8 次上限，任务仍未完成。请查看剩余步骤和已交付内容。'
            : (record.completionStalls ?? 0) >= 2 ? '助手连续 2 次自动继续后没有新增已核验进展，已停止自动继续。请查看剩余步骤和执行报告。'
            : '助手已停止，但尚未确认任务结果和交付成果。请查看任务步骤及执行报告。').error;
        }
        this.recordBoundary(record, holder.session);
        this.saveRun(record);
      }
    }
  }
  /** A terminal run is sealed through its own session before it is published; failure only leaves the boundary open. */
  private recordBoundary(record: RunRecord, session: PiSession | undefined): void {
    const { runId } = record.run, conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
    try {
      if (record.run.phase === 'terminal') session?.seal?.(runId);
      const boundary = readBoundary(conversation.transcriptPath, runId);
      if (boundary) record.run.transcriptBoundary = boundary;
    } catch (error) {
      this.store.put('transcript_boundary_error', runId, { occurredAt: now(), message: error instanceof Error ? error.message : String(error) });
    }
  }
  private recoveryBlocks(record: RunRecord): boolean { return record.run.targetRecovery !== undefined && record.run.targetRecovery.status !== 'rebound'; }
  private assertTargetAuthorized(record: RunRecord, toolCallId?: string): void {
    if (!this.recoveryBlocks(record)) return;
    const key = toolCallId === undefined ? undefined : record.run.runId + ':' + toolCallId;
    this.store.transaction(() => {
      if (key && this.store.get('target_recovery_refusal', key)) return;
      record.recoveryRefusals = (record.recoveryRefusals ?? 0) + 1; this.store.put('run', record.run.runId, record);
      if (key) this.store.put('target_recovery_refusal', key, true);
    });
    if ((record.recoveryRefusals ?? 0) >= 3) this.forceTargetRecoveryEnd(record.run.runId);
    fail(409, 'target_recovery_pending', 'conflict', '原执行文档当前不可用，请先在任务卡上选择要继续的文档。');
  }
  private clearTargetRecoveryTimer(runId: string): void {
    const turn = this.targetRecoveryTurns.get(runId);
    if (turn?.timer) { clearTimeout(turn.timer); delete turn.timer; }
  }
  private forceTargetRecoveryEnd(runId: string): void {
    const turn = this.targetRecoveryTurns.get(runId);
    if (!turn || turn.forced) return;
    turn.forced = true; this.clearTargetRecoveryTimer(runId);
    void this.loops.get(runId)?.session?.abort().catch(() => {});
  }
  private waitForTargetRecovery(runId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const waiter = { resolve: () => { this.targetRecoveryWaiters.delete(runId); resolve(); }, reject: (error: Error) => { this.targetRecoveryWaiters.delete(runId); reject(error); } };
      this.targetRecoveryWaiters.set(runId, waiter);
      try {
        const record = this.store.require<RunRecord>('run', runId);
        if (this.stopping) waiter.reject(new CloudError(503, 'service_stopping', 'transport', '服务正在停机，恢复后可继续选择文档。', undefined, 'retry_same_request'));
        else if (record.run.cancelSummary.requested) waiter.reject(new CloudError(409, 'input_cancelled', 'conflict', 'Task was cancelled.'));
        else if (record.run.targetRecovery?.status !== 'awaiting_confirmation') waiter.resolve();
      } catch (error) { this.targetRecoveryWaiters.delete(runId); reject(error); }
    });
  }
  private dispatchable(runId: string, targetRequired: boolean): RunRecord {
    const record = this.store.require<RunRecord>('run', runId);
    if (this.stopping || record.run.cancelSummary.requested || record.run.phase !== 'running' || record.modelState !== 'running') fail(409, 'run_not_dispatchable', 'conflict', 'Task is not allowed to produce new tool calls.');
    this.auth.authorize({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId);
    if (targetRequired && record.run.selectedTarget) this.auth.useDevice(record.principalId, record.run.selectedTarget.deviceId, record.projectId);
    if (targetRequired && !record.run.selectedTarget) fail(409, 'target_required', 'conflict', 'Ask the user to choose a target before host execution.');
    return record;
  }
  /** Visual criteria for an authorized working target; shared by aimo_visual_review and execution declarations. */
  private declareVisual(active: RunRecord, args: contracts.VisualReviewRequest): unknown {
    for (const ref of args.referenceRefs ?? []) this.authorizedRunArtifact(active, ref);
    if (isNonvisualDiagnostic(continuationChain(this.store.all<RunRecord>('run'), active)[0]!.run.frozenInput.intent)) return { required: false, reason: 'The user requested a nonvisual diagnostic. Verify the execution output; no appearance review or viewport change is required. This does not grant additional execution authority.' };
    if (!args.targetRef) fail(400, 'target_required', 'validation', 'Declare the visual targetRef.');
    const target = this.resolveTargetReference(active, args.targetRef, false);
    requireWorkingTarget(this.getWorkingSet({ kind: 'user', principalId: active.principalId, sessionId: '', csrfToken: '' }, active.run.conversationId), target);
    // Criteria may be declared while reading references, before any modeling step.
    // Bind them to the first actual model write, not the preparation step.
    return this.visual.declare(active, args, target);
  }
  /**
   * 7.2: the optional plan and visual declarations of one execution call. Both are validated and committed in one
   * transaction before the host call; any refusal rolls both back, is recorded truthfully and throws, so nothing is
   * dispatched. A replay of the same call returns the recorded outcome instead of applying twice. Declarations never
   * accept a result: completion still passes the plan's evidence/visual verification.
   */
  private async applyDeclarations(runId: string, toolCallId: string, declarations: ExecutionDeclarations, targetRef?: string, action?: unknown): Promise<void> {
    const record = this.store.require<RunRecord>('run', runId);
    const target = targetRef ? this.store.require<ConversationRecord>('conversation', record.run.conversationId).targetReferences?.find(reference => reference.targetRef === targetRef)?.target ?? { targetRef } : record.run.selectedTarget ?? null;
    const key = runId + ':' + toolCallId, hash = digest({ declarations, target, action: action ?? null });
    const prior = this.store.get<DeclarationRecord>('task_declaration', key);
    if (prior) {
      if (prior.hash !== hash) fail(409, 'declaration_call_conflict', 'conflict', 'This call identity already carried different declarations.');
      if (prior.accepted) return;
      fail(409, prior.error?.code ?? 'declaration_rejected', 'validation', prior.error?.message ?? 'The declarations of this call were refused; nothing was dispatched.');
    }
    try {
      assertSchema(declarationsSchema, declarations);
      if (declarations.visual && !targetRef) fail(400, 'target_required', 'validation', 'A visual declaration needs the execution targetRef.');
      const apply = declarations.plan ? await loadTodoReducer() : undefined;
      this.store.transaction(() => {
        const active = this.dispatchable(runId, false);
        if (declarations.plan) this.progress.declare(active, declarations.plan, apply!);
        if (declarations.visual) this.declareVisual(active, assertContract<contracts.VisualReviewRequest>('VisualReviewRequest', { action: 'declare', targetRef, ...declarations.visual }));
        this.store.put('task_declaration', key, { runId, toolCallId, hash, accepted: true, at: now() } satisfies DeclarationRecord);
      });
    } catch (error) {
      const detail = error instanceof CloudError ? error.error : error instanceof ContractValidationError ? { code: 'invalid_contract', message: error.message } : { code: 'declaration_rejected', message: 'The declarations could not be validated.' };
      this.store.put('task_declaration', key, { runId, toolCallId, hash, accepted: false, error: { code: detail.code, message: detail.message.slice(0, 2000) }, at: now() } satisfies DeclarationRecord);
      throw error;
    }
  }
  private recordTiming(runId: string, phase: TimingPhase, elapsedMs: number): void {
    try {
      const record = this.store.require<RunRecord>('run', runId);
      recordTiming(record.metrics, phase, elapsedMs); this.store.put('run', runId, record);
    } catch { /* Observations cannot mask execution or storage errors from the authoritative path. */ }
  }
  private recordRoute(runId:string,event:Extract<PiDiagnostic,{kind:'route'}>):void {
    try{this.recordDiagnostic(runId,event);}catch{/* Route diagnostics must not mask an authoritative result. */}
  }
  private recordDiagnostic(runId: string, event: PiDiagnostic): void {
    const record = this.store.require<RunRecord>('run', runId);
    // Enrich only from this run's persisted associations. Parallel calls cannot borrow
    // whichever plan step happens to be active when a delayed result arrives.
    const callId = traceToolCallId(event, record.metrics.trace?.events ?? []);
    const stepId = callId ? this.failures.step(runId, callId) : undefined;
    const executionId = callId ? this.store.get<string>('tool_call', runId + ':' + callId) : undefined;
    const execution = executionId ? this.store.get<ExecutionRecord>('execution', executionId) : undefined;
    const ownedExecution = execution?.submit.runId === runId && execution.submit.projectId === record.projectId ? execution : undefined;
    try {
      const task = assertContract<import('@aimo/contracts').TaskTraceContext>('TaskTraceContext', {
        ...event.task, ...(stepId ? { stepId } : {}),
        ...(ownedExecution ? { executionId: ownedExecution.submit.executionId, evidenceRefs: ownedExecution.snapshot.artifactRefs.slice(0, 8) } : {}),
      });
      if (Object.keys(task).length) event = { ...event, task };
    } catch { const { task: _invalid, ...rest } = event; event = rest as PiDiagnostic; }
    if (event.kind === 'model') {
      record.lastModelStop = event.stopReason;
      record.lastModelFailure = this.targetRecoveryTurns.get(runId)?.forced ? undefined : event.failureKind ?? (event.stopReason === 'length' ? 'length' : event.stopReason === 'aborted' ? 'aborted' : event.stopReason === 'error' ? 'unknown' : undefined);
      if (event.provider && event.model && event.provider.length <= 128 && event.model.length <= 128) {
        const models = record.run.models ??= [];
        if (models.length < 16 && !models.some(model => model.provider === event.provider && model.model === event.model)) models.push({ provider: event.provider, model: event.model });
      }
    }
    if (event.kind === 'tool' && event.name === 'aimo_complete' && event.isError && event.code !== 'target_recovery_pending') { record.completionAttempted = true; record.completionFailure = event.code ?? 'invalid_completion_call'; }
    recordDiagnostic(record.metrics, event); this.store.put('run', runId, record);
  }
  private async reconcileExecution(runId: string, executionId: string, signal?: AbortSignal, timeoutMs?: number): Promise<ExecutionResult> {
    const record = this.store.require<RunRecord>('run', runId);
    this.auth.authorize({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId);
    // Queries can resolve unknown outcomes; dispatchable() correctly forbids
    // new work in that state and therefore cannot guard this control path.
    if (this.stopping || record.run.cancelSummary.requested || record.modelState !== 'running' || record.run.phase !== 'running' || signal?.aborted) fail(409, 'run_not_dispatchable', 'conflict', 'Task cannot initiate a new reconciliation wait.');
    const execution = this.store.get<ExecutionRecord>('execution', executionId);
    const source = execution ? this.store.get<RunRecord>('run', execution.submit.runId) : undefined;
    if (!execution || !source || execution.submit.projectId !== record.projectId || source.projectId !== record.projectId
      || execution.submit.conversationId !== record.run.conversationId || source.run.conversationId !== record.run.conversationId
      || source.principalId !== record.principalId) fail(403, 'execution_forbidden', 'auth', 'Only executions from this authorized conversation may be reconciled.');
    this.auth.useDevice(record.principalId, execution.submit.target.deviceId, record.projectId);
    const started = performance.now();
    try { return await this.devices.reconcile(executionId, signal, timeoutMs); }
    finally { this.recordTiming(runId, 'reconciliation', performance.now() - started);const context=routeContext.getStore();this.recordRoute(runId,{kind:'route',id:id(),parentId:context?.parentId,requestId:context?.requestId,phase:'reconciliation',trigger:context?.trigger??'transfer-recovery',startedAt:new Date(Date.now()-(performance.now()-started)).toISOString(),durationMs:performance.now()-started,executionId}); }
  }
  private async execute(runId: string, toolCallId: string, rawCall: OperationOrCode, bindings: InputBinding[], signal?: AbortSignal, targetRef?: string, repairsExecutionId?: string, managedOutput?: contracts.ManagedOutput, agentDriven = false, userNoticeAction = false, deviceFileBindings: contracts.DeviceFileBinding[] = []): Promise<ExecutionResult> {
    // Validation warnings are Cloud evidence, kept separate from the immutable Router report.
    const presentResult = async (pending: ExecutionResult | Promise<ExecutionResult>): Promise<ExecutionResult> => {
      const result = await pending;
      const warnings = this.store.get<string[]>('rhino_code_warnings', result.snapshot.executionId) ?? [];
      if (!warnings.length || !result.report) return result;
      return { ...result, report: { ...result.report, warnings: [...new Set([...result.report.warnings, ...warnings])] } };
    };
    const call=structuredClone(rawCall);
    const deviceBindings = deviceFileBindings.map(binding => assertContract<contracts.DeviceFileBinding>('DeviceFileBinding', structuredClone(binding)));
    if (agentDriven && (call.kind === 'sequence' ? call.steps : [call]).some(step => step.kind === 'operation' && AGENT_BLOCKED_OPERATIONS.has(step.name))) {
      fail(409, 'agent_operation_forbidden', 'capability', AGENT_OPERATION_GUIDANCE + ' Refused before dispatch; no execution was created.');
    }
    const sourceToolDigest = digest({ call, bindings, ...(deviceBindings.length ? { deviceFileBindings: deviceBindings } : {}), ...(repairsExecutionId ? { repairsExecutionId } : {}), ...(managedOutput ? { managedOutput } : {}), ...(targetRef !== undefined ? { targetRef } : {}) });
    const retainedId = this.store.get<string>('tool_call', runId + ':' + toolCallId);
    const retained = retainedId ? this.store.require<ExecutionRecord>('execution', retainedId) : undefined;
    if (retained?.sourceToolDigest) {
      if (retained.sourceToolDigest !== sourceToolDigest) fail(409, 'tool_call_conflict', 'conflict', 'Pi tool call identity changed its original domain arguments.');
      return presentResult(retained.result ?? this.devices.wait(retained.submit.executionId, signal));
    }
    if (call.kind === 'operation' && call.name === 'verify_detail_transfer' && call.parameters.BaselineExecutionId) {
      const initial = this.store.require<RunRecord>('run', runId);
      const initialTarget = targetRef ? this.resolveTargetReference(initial, targetRef, true) : initial.run.selectedTarget;
      if (initialTarget) expandDetailTransferBaseline(this.store, this.artifacts, initial, call, initialTarget);
    }
    const skippedCoverageReasons = normalizeSkippedCoverage(call);
    const toolDigest = digest({ call, bindings, ...(deviceBindings.length ? { deviceFileBindings: deviceBindings } : {}), ...(repairsExecutionId ? { repairsExecutionId } : {}), ...(managedOutput ? { managedOutput } : {}), ...(targetRef !== undefined ? { targetRef } : {}) });
    const replay = (): ExecutionRecord | undefined => {
      const existingId = this.store.get<string>('tool_call', runId + ':' + toolCallId);
      if (!existingId) return undefined;
      const existing = this.store.require<ExecutionRecord>('execution', existingId);
      if (existing.toolDigest !== toolDigest) fail(409, 'tool_call_conflict', 'conflict', 'Pi tool call identity changed its domain arguments.');
      return existing;
    };
    const priorId = this.store.get<string>('tool_call', runId + ':' + toolCallId);
    if (priorId) { const prior = this.store.require<ExecutionRecord>('execution', priorId); if (prior.toolDigest !== toolDigest) fail(409, 'tool_call_conflict', 'conflict', 'Pi tool call identity changed its domain arguments.'); return presentResult(prior.result ?? this.devices.wait(priorId, signal)); }
    this.assertTargetAuthorized(this.store.require<RunRecord>('run', runId), toolCallId);
    let record = this.dispatchable(runId, !targetRef);
    if(managedOutput?.name.toLowerCase().endsWith('.3dm') && declinesRhinoModelUpload(continuationChain(this.store.all<RunRecord>('run'),record)[0]?.run.frozenInput.intent ?? record.run.frozenInput.intent)) {
      fail(409,'native_model_upload_declined','validation','The user declined a full Rhino model upload. Deliver the requested screenshots and lightweight programs; do not save or upload a managed .3dm for this task.');
    }
    let target = targetRef ? this.resolveTargetReference(record, targetRef, true) : structuredClone(record.run.selectedTarget!);
    for (const binding of deviceBindings) {
      if (!(record.run.frozenDeviceFileRefs ?? []).some(ref => canonicalJson(ref) === canonicalJson(binding.fileRef))) fail(403, 'device_file_forbidden', 'auth', 'Device file is not an exact frozen input of this task.');
      this.deviceInputs.authorizeInput(record.principalId, record.projectId, target.deviceId, binding.fileRef);
    }
    const validateExecutionTarget = () => {
      const actor: Actor = { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' };
      this.validateTarget(actor, record.projectId, target);
    };
    if (!targetRef) validateExecutionTarget();
    delete record.completion; delete record.run.deliverableRefs; this.store.put('run', runId, record);
    const discoveryStart = performance.now();
    let discovery: Awaited<ReturnType<DeviceGateway['discover']>>;
    try { discovery = await this.devices.discover(target.deviceId, target); }
    finally { this.recordTiming(runId, 'discovery', performance.now() - discoveryStart); }
    const afterDiscovery = replay(); if (afterDiscovery) return presentResult(afterDiscovery.result ?? this.devices.wait(afterDiscovery.submit.executionId, signal));
    record = this.dispatchable(runId, false);
    validateExecutionTarget();
    const catalog = discovery.capabilities;
    const executionActor: Actor = { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' };
    const workingSet = this.getWorkingSet(executionActor, record.run.conversationId);
    // 6.5: this pre-dispatch observation of the focused target is the latest action observation of the run.
    if (record.run.selectedTarget && targetIdentity(record.run.selectedTarget) === targetIdentity(target)) this.actionObservations.set(runId, actionObservation(record.run.selectedTarget, this.devices.list(record.principalId, record.projectId).find(device => device.deviceId === target.deviceId)?.connectionEpoch, workingSet.revision, discovery, 'execution'));
    const creationOnly = call.kind === 'operation' && ['new_document', 'gh_create_document'].includes(call.name) && this.creationContextAllowed(record, target);
    if (!creationOnly) requireWorkingTarget(workingSet, target, call, catalog);
    target = bindRhinoOutput(workingSet, target, call, discovery);
    const outputMetadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
    if (outputMetadata?.targetKind === 'Grasshopper' && outputMetadata.rhinoDocumentId && !this.devices.supportsRhinoTargetBinding(target.deviceId)) fail(409, 'connector_update_required', 'capability', 'Update Connector before using explicit Rhino output binding.');
    const calls = call.kind === 'sequence' ? call.steps : [call];
    const outputError = managedOutputError(call, target, managedOutput);
    if (outputError) fail(400, outputError.code, 'validation', outputError.message);
    // Narrow exemption: the user's own read-only notice action (select_objects) is not a model language choice.
    const userRead = userNoticeAction && !agentDriven && call.kind === 'operation' && call.name === 'select_objects' && (() => { try { return findExecutionOperation(catalog, target, call.name, call.version)?.mutability === 'read_only'; } catch { return false; } })();
    const observedTarget=discovery.targets.targets.find(entry=>entry.availability==='Ready' && targetIdentity(entry.target)===targetIdentity(target))?.target;
    const generation=observedTarget && (observedTarget.kind==='host_handle'?observedTarget.metadata:observedTarget.kind==='host_selector'?observedTarget:undefined)?.targetGeneration;
    let rhinoRoutingBlocked = false;
    const rhinoCodeWarnings: string[] = [];
    for (const step of calls) {
      if((step.kind==='operation' || step.kind==='code') && generation!==undefined){
        if(step.expectedGeneration!==undefined && step.expectedGeneration!==generation)fail(409,'target_generation_conflict','conflict',`Explicit generation ${step.expectedGeneration} conflicts with current target generation ${generation}.`);
        step.expectedGeneration??=generation;
      }
      // host-integration 9.6 / P7: GH Host scope has no reported generation; its host generation is the constant 1.
      if(step.kind==='operation' && generation===undefined && step.expectedGeneration===undefined) { const hostGeneration=mutatingGeneration(target); if(hostGeneration!==undefined) step.expectedGeneration=hostGeneration; }
      if (step.kind === 'operation') {
        let capability;
        try { capability = findExecutionOperation(catalog, target, step.name, step.version); }
        catch { fail(409, 'operation_identity_ambiguous', 'capability', 'Current discovery contains conflicting operation identities.'); }
        if (!capability) {
          if (catalog.operations.some(operation => operation.name === step.name && operation.version === step.version)) fail(409, 'operation_target_mismatch', 'capability', 'Operation does not match the frozen target source, lane and scope.');
          fail(409, 'operation_not_advertised', 'capability', 'Exact operation version is not in current discovery.');
        }
        if (record.run.frozenInput.preference === 'python' && !isLanguageSupportOperation(capability) && !userRead) {
          if (!isPythonOperation(capability)) fail(409, 'execution_preference_conflict', 'capability', 'User explicitly requested the observed Python operation path.');
          if (step.parameters.HumanRequestedPython !== true) fail(400, 'python_confirmation_required', 'validation', 'The observed Python operation requires explicit human-request confirmation.');
        }
        assertSchema(capability.parameterSchema, step.parameters);
        const preflight = operationPreflight(step, capability);
        if (preflight) fail(400, 'operation_preflight_failed', 'validation', preflight + ' Refused before dispatch: no execution was created. Correct the arguments without repairsExecutionId.');
        const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
        if ((target.kind === 'router_local' && capability.source !== 'router') || (metadata && (capability.source !== 'host' || (capability.targetKind !== 'Any' && capability.targetKind !== metadata.targetKind) || capability.scope !== metadata.scope))) fail(409, 'operation_target_mismatch', 'capability', 'Operation does not match the frozen target lane and scope.');
        for (const binding of bindings.filter(b => b.slot.kind === 'parameter' && (call.kind !== 'sequence' || b.slot.stepIndex === calls.indexOf(step)))) if (binding.slot.kind === 'parameter' && !capability.fileParameterPointers.includes(binding.slot.pointer)) fail(400, 'file_binding_forbidden', 'validation', 'Binding is not a declared file parameter.');
        for (const binding of deviceBindings.filter(b => call.kind !== 'sequence' || b.slot.stepIndex === calls.indexOf(step))) if (!capability.fileParameterPointers.includes(binding.slot.pointer)) fail(400, 'file_binding_forbidden', 'validation', 'Device input binding is not a declared file parameter.');
      } else if (step.kind === 'code') {
        if (!catalog.codeLanes.includes(step.lane)) fail(409, 'code_lane_unavailable', 'capability', 'Code lane was not advertised by the device.');
        this.authorizedRunArtifact(record, step.codeArtifactRef, { toolCallId });
        if (step.supportFiles) {
          // Package files ride only on a single CSharpCode run to a device advertising the package lane.
          if (call.kind !== 'code' || step.lane !== 'CSharpCode' || !catalog.codeLanes.includes('CSharpCodePackage')) fail(409, 'code_package_lane_unavailable', 'capability', 'Multi-file code packages need a single CSharpCode run on a device advertising CSharpCodePackage.');
          for (const file of step.supportFiles) this.authorizedRunArtifact(record, file.artifactRef, { toolCallId });
        }
        if (step.lane === 'CSharpCode') {
          for (const ref of [step.codeArtifactRef, ...(step.supportFiles ?? []).map(file => file.artifactRef)]) {
            const validation = inspectRhinoCode(readFileSync(this.artifacts.path(ref), 'utf8'));
            rhinoRoutingBlocked ||= !!validation.code;
            rhinoCodeWarnings.push(...validation.warnings);
          }
        }
        const failedCandidate = rhinoRoutingBlocked ? undefined : this.workers?.failedCandidate(record.run.runId, step.codeArtifactRef);
        if (failedCandidate) fail(409, 'candidate_compile_failed', 'validation', 'This worker candidate failed its compile check; executing it would reproduce the same CompileFailed on the host. Fix these diagnostics (or delegate a repair with the candidate in inputRefs) and execute the corrected candidate: ' + JSON.stringify(failedCandidate.diagnostics.slice(0, 5)));
      }
    }
    if (record.run.frozenInput.preference === 'csharp' && !userRead && !calls.every(s => s.kind === 'code' || s.kind === 'operation' && (() => { const capability = findExecutionOperation(catalog, target, s.name, s.version); return !!capability && isLanguageSupportOperation(capability); })())) fail(409, 'execution_preference_conflict', 'capability', 'User explicitly requested the C# code path.');
    if (record.run.frozenInput.preference === 'python' && !calls.every(step => step.kind === 'operation')) fail(409, 'execution_preference_conflict', 'capability', 'User explicitly requested Python; a C# or Composer call cannot replace it.');
    for (const binding of bindings) this.authorizedRunArtifact(record, binding.artifactRef, { toolCallId });
    const readOnlySteps = calls.flatMap((step, index) => step.kind === 'operation' && findExecutionOperation(catalog, target, step.name, step.version)?.mutability === 'read_only' ? [index] : []);
    const visualChange = changesVisualResult(call, target, catalog);
    const viewPreparation = isTrustedViewPreparation(call, target, catalog);
    const visualStep = this.failures.step(runId, toolCallId);
    if (!rhinoRoutingBlocked && agentDriven && !isTrustedReadOnlyInspection(call, target, catalog) && visualChange && !isNonvisualDiagnostic(continuationChain(this.store.all<RunRecord>('run'), record)[0]!.run.frozenInput.intent)) {
      try { this.visual.requireDeclared(record, target, visualStep, viewPreparation); }
      catch (error) {
        if (error instanceof CloudError && error.error.code.startsWith('visual_') && calls.some(step => step.kind === 'code')) {
          const alternatives = observedReadOnlyOperations(target, catalog);
          const hint = alternatives.length ? ` Inspect this target with its observed read_only operations instead: ${alternatives.join(', ')}.` : ' No read_only inspection operations are observed for this target; refresh discovery to check availability.';
          throw new CloudError(error.status, error.error.code, error.error.category, error.error.message + hint, error.error.details, error.error.retryPolicy);
        }
        throw error;
      }
    }
    const unknownWrite = !rhinoRoutingBlocked && readOnlySteps.length < calls.length ? this.failures.unobservedUnknownWrite(record, target, toolCallId) : undefined;
    if (unknownWrite) await this.observeBeforeRedo(runId, toolCallId, unknownWrite, target, generation, signal);
    const repair = rhinoRoutingBlocked ? undefined : this.failures.prepare(record, toolCallId, target, call, readOnlySteps.length === calls.length, repairsExecutionId);
    const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
    // Cloud and Connector clocks need not agree to the millisecond. Leave admission
    // headroom instead of issuing a deadline exactly at the unchanged 600s host limit.
    const deadlineUtc = new Date(Date.now() + 590_000).toISOString();
    const base = { executionId: id(), projectId: record.projectId, runId, conversationId: record.run.conversationId, agentId: conversation.agentId, deadlineUtc, target, operationOrCode: call, inputBindings: bindings, ...(deviceBindings.length ? { deviceFileBindings: deviceBindings } : {}), ...(managedOutput ? { managedOutput } : {}) };
    const submit = assertContract<ExecutionRecord['submit']>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
    const afterDigest = replay(); if (afterDigest) return presentResult(afterDigest.result ?? this.devices.wait(afterDigest.submit.executionId, signal));
    record = this.dispatchable(runId, false);
    validateExecutionTarget();
    const latestWorkingSet = this.getWorkingSet(executionActor, record.run.conversationId);
    if (latestWorkingSet.revision !== workingSet.revision) fail(409, 'working_set_stale', 'conflict', 'Working set changed before dispatch; prepare the execution again.');
    if (!creationOnly) requireWorkingTarget(latestWorkingSet, target, call, catalog);
    const execution: ExecutionRecord = { visualChange, viewPreparation, sourceToolDigest, ...(repair ? { repairsExecutionId: repair } : {}), readOnlySteps, workingSetRevision: workingSet.revision, scopeDigest: digest({ requestDigest: submit.requestDigest, workingSetRevision: workingSet.revision }), submit, snapshot: { executionId: submit.executionId, revision: 0, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }, toolCallId, toolDigest, sent: false, cancelRequested: false };
    execution.beforeDocumentIds = discovery.targets.targets.flatMap(entry => { const m = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : null; return m && 'documentId' in m && m.documentId ? [m.documentId] : []; });
    execution.mutatesGh = outputMetadata?.targetKind === 'Grasshopper' && calls.some(step => step.kind === 'code' || step.kind === 'compose' && step.action === 'ComponentApply' || step.kind === 'operation' && !(['gh_create_document', 'gh_associate_rhino_document', 'gh_save_document', 'gh_close_document'].includes(step.name) && !managedSaveSuffix(step)) && findExecutionOperation(catalog, target, step.name, step.version)?.mutability === 'mutating');
    // Unknown or missing mutability writes, as in executionWrites: only a catalog `read_only` operation reads.
    execution.mutatesRhino = !viewPreparation && outputMetadata?.targetKind === 'Rhino' && calls.some(step => step.kind === 'code' || step.kind === 'operation' && !['new_document', 'open_document', 'save_document', 'save_document_as', 'close_document'].includes(step.name) && findExecutionOperation(catalog, target, step.name, step.version)?.mutability !== 'read_only');
    // A GH write bound to an editable Rhino output can bake into that document (the working-set rule that demanded the
    // editable output): the detail-transfer baseline gate, proof invalidation and completion guard key on it.
    const rhinoWrite = viewPreparation ? undefined : ghRhinoWriteTarget(latestWorkingSet, target, call);
    if (rhinoWrite) execution.writesRhinoDocument = rhinoWrite;
    if (skippedCoverageReasons) execution.skippedCoverageReasons = skippedCoverageReasons;
    if (!rhinoRoutingBlocked && agentDriven && (execution.mutatesRhino || rhinoWrite)) {
      const quality = detailTransferContext(this.store, this.artifacts, record, rhinoWrite ?? target);
      if (quality.required && !hasDetailTransferBaseline(quality.executions, quality.readReport)) fail(409, 'detail_transfer_baseline_required', 'validation', 'Before copying/adapting details, discover verify_detail_transfer and capture a whole-document baseline with ExpectedCoverage (and authorized placeholder visibility IDs). No modeling execution was created.');
    }
    // Nothing below awaits before dispatch. A worker's call is dispatched only while that worker still runs: a task
    // cancelled, timed out or superseded while this call awaited discovery or the digest must not reach the host.
    signal?.throwIfAborted();
    this.requireLiveWorkerCall(runId, toolCallId);
    if (rhinoRoutingBlocked) {
      execution.result = rhinoRoutingRefusal(execution.snapshot, [...new Set(rhinoCodeWarnings)]);
      execution.snapshot = execution.result.snapshot;
      this.store.transaction(() => {
        this.store.admit(); this.store.put('execution', submit.executionId, execution);
        this.store.put('tool_call', runId + ':' + toolCallId, submit.executionId); this.executionChanged(execution);
      });
      return execution.result;
    }
    this.store.transaction(() => { this.store.admit(); this.store.put('execution', submit.executionId, execution); this.store.put('tool_call', runId + ':' + toolCallId, submit.executionId); if (rhinoCodeWarnings.length) this.store.put('rhino_code_warnings', submit.executionId, [...new Set(rhinoCodeWarnings)]); this.visual.changed(record, execution, visualStep); this.executionChanged(execution); });
    this.devices.submit(execution);
    const waitStart = performance.now();
    let result: ExecutionResult;
    try { result = await this.devices.wait(submit.executionId, signal); }
    catch (error) { if (error instanceof CloudError && error.error.code === 'execution_unresolved') this.notices.changed(this.store.require<ExecutionRecord>('execution', submit.executionId)); throw error; }
    finally { this.recordTiming(runId, 'executionWait', performance.now() - waitStart);const context=routeContext.getStore();this.recordRoute(runId,{kind:'route',id:id(),parentId:toolCallId,requestId:context?.requestId,phase:'executionWait',trigger:'execution-dispatch',startedAt:new Date(Date.now()-(performance.now()-waitStart)).toISOString(),durationMs:performance.now()-waitStart,executionId:submit.executionId}); }
    if (result.sourceEvidence === 'router_response' && result.snapshot.outcome !== 'unknown' && result.snapshot.resultCompleteness !== 'complete' && result.snapshot.error?.category === 'storage') {
      try { result = await this.reconcileExecution(runId, submit.executionId, signal); }
      catch (error) {
        if (signal?.aborted || !(error instanceof CloudError) || !['transport', 'storage'].includes(error.error.category)) throw error;
        // Keep the original failure evidence; the explicit reconciliation tool
        // can retry the transfer later without rerunning the host operation.
      }
    }
    if (result.snapshot.outcome === 'unknown') fail(409, 'execution_unresolved', 'execution', 'Execution outcome is unknown. Use aimo_reconcile for the original execution before continuing.', { executionId: submit.executionId });
    return presentResult(result);
  }
  /** Shows a model what became of an unknown write before it can redo it; nothing is dispatched and no user is asked. */
  private async observeBeforeRedo(runId: string, toolCallId: string, prior: ExecutionRecord, target: TargetAddress, generation: number | undefined, signal?: AbortSignal): Promise<never> {
    const refuse = (text: string): never => fail(409, 'observed_before_redo', 'execution', text, { executionId: prior.submit.executionId });
    const held = prior.redoObservation;
    if (held?.text) refuse(held.text);
    if (held && held.toolCallId !== toolCallId && Date.now() - Date.parse(held.reservedAt) < 30_000) refuse(`Execution ${prior.submit.executionId} wrote to this document with an unknown outcome and is being observed now. Nothing was dispatched; retry this call shortly.`);
    prior.redoObservation = { toolCallId, reservedAt: now() }; this.store.put('execution', prior.submit.executionId, prior);
    let reconciled: string;
    try { const result = await this.reconcileExecution(runId, prior.submit.executionId, signal, 5_000); reconciled = canonicalJson({ outcome: result.snapshot.outcome, resultCompleteness: result.snapshot.resultCompleteness, code: result.report?.code ?? result.snapshot.error?.code, effects: result.report?.effects ?? null }); }
    catch (error) { if (signal?.aborted) throw error; reconciled = canonicalJson({ reconcileFailed: error instanceof CloudError ? error.error.code : 'unexpected' }); }
    const document = (address: TargetAddress) => { const m = address.kind === 'host_handle' ? address.metadata : address.kind === 'host_selector' ? address : null; return m && 'documentId' in m ? m.documentId : undefined; };
    const steps = prior.submit.operationOrCode.kind === 'sequence' ? prior.submit.operationOrCode.steps : [prior.submit.operationOrCode];
    const submitted = (steps.find(step => 'expectedGeneration' in step && step.expectedGeneration !== undefined) as { expectedGeneration?: number } | undefined)?.expectedGeneration;
    const sameDocument = !!document(target) && document(target) === document(prior.submit.target);
    const generations = sameDocument && submitted !== undefined && generation !== undefined ? `document generation at its submission ${submitted}, now ${generation} (a higher generation means the document changed)` : 'document generations are not comparable for this target';
    const text = `Execution ${prior.submit.executionId} wrote to this document with an unknown outcome. Observation: ${reconciled.slice(0, 1200)}; ${generations}. Nothing was dispatched. Re-issue this call only if the earlier write did not already apply.`;
    const latest = this.store.require<ExecutionRecord>('execution', prior.submit.executionId);
    latest.redoObservation = { toolCallId, reservedAt: prior.redoObservation.reservedAt, text }; this.store.put('execution', prior.submit.executionId, latest);
    return refuse(text);
  }
  /**
   * Host access for workers. Writes take the parent's own execute path with an explicit targetRef, so the working-set
   * role check refuses a write to a document not granted for editing before anything is dispatched, the same agent
   * gates apply, and the host queue serializes writes per host process. Listing never changes the run's selection.
   */
  private workerHostPort(): WorkerHostPort {
    return {
      attribute: (runId, key, stepId, workPackageId, host) => this.progress.attribute(runId, key, stepId, workPackageId, host),
      execute: (runId, toolCallId, call, bindings, targetRef, repairsExecutionId, signal) => this.execute(runId, toolCallId, call, bindings, signal, targetRef, repairsExecutionId, undefined, true),
      targets: async (runId, targetRef, operationNames) => {
        const record = this.dispatchable(runId, false);
        const set = this.getWorkingSet({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.run.conversationId);
        if (!targetRef) return { deliveryMode: set.deliveryMode ?? 'auto', targets: set.entries.flatMap((entry): Record<string, unknown>[] => {
          if (!entry.target) return [];
          try { return [{ targetRef: this.targetReference(record, entry.target).targetRef, label: entry.label, role: entry.role, writable: entry.role === 'edit' || entry.role === 'output' }]; }
          catch { return [{ label: entry.label, role: entry.role, available: false }]; }
        }) };
        const target = this.resolveTargetReference(record, targetRef, true);
        const discovery = await this.devices.discover(target.deviceId, target);
        const observed = discovery.targets.targets.find(entry => entry.availability === 'Ready' && targetIdentity(entry.target) === targetIdentity(target))?.target;
        const metadata = observed?.kind === 'host_handle' ? observed.metadata : observed?.kind === 'host_selector' ? observed : undefined;
        const role = set.entries.find(entry => entry.target && targetIdentity(entry.target) === targetIdentity(target))?.role ?? null;
        return { targetRef, role, writable: role === 'edit' || role === 'output', observed: !!observed, ...(metadata?.targetGeneration !== undefined ? { generation: metadata.targetGeneration } : {}),
          codeLanes: discovery.capabilities.codeLanes,
          operations: discovery.capabilities.operations.filter(operation => operationMatchesTarget(operation, target) && !AGENT_BLOCKED_OPERATIONS.has(operation.name)).slice(0, 256)
            .map(operation => ({ name: operation.name, version: operation.version, mutability: operation.mutability ?? 'unknown', writes: executionWrites({ kind: 'operation', name: operation.name, version: operation.version, parameters: {} }, discovery.capabilities, target),
              ...(operationNames?.includes(operation.name) ? { description: operation.description, parameterSchema: operation.parameterSchema, fileParameterPointers: operation.fileParameterPointers } : {}) })) };
      },
    };
  }
  /**
   * Execute an explicit parent undo decision through undo checkpoints. Each successful host write is one Rhino undo
   * record and the host can only undo a document's latest record, so a document is undone only when no later write
   * on it followed the package's writes; Grasshopper has no reliable undo and is refused. Undo calls use stable
   * tool-call ids derived from the decision, so a replay never undoes twice.
   */
  private async undoPackage(record: RunRecord, pkg: WorkPackage, decisionKey: string, signal?: AbortSignal): Promise<PackageUndoOutcome[]> {
    const runId = record.run.runId, at = (execution: ExecutionRecord) => Date.parse(execution.submit.deadlineUtc);
    const stepCount = (execution: ExecutionRecord) => execution.submit.operationOrCode.kind === 'sequence' ? execution.submit.operationOrCode.steps.length : 1;
    const wrote = (execution: ExecutionRecord) => execution.snapshot.outcome === 'succeeded' && execution.snapshot.resultCompleteness === 'complete' && (execution.readOnlySteps?.length ?? 0) !== stepCount(execution);
    const conversation = this.store.all<ExecutionRecord>('execution').filter(execution => execution.submit.conversationId === record.run.conversationId);
    const own = conversation.filter(execution => execution.submit.runId === runId && wrote(execution) && pkg.taskIds.some(taskId => isWorkerCall(execution.toolCallId, taskId)));
    const byTarget = new Map<string, ExecutionRecord[]>();
    for (const execution of own) { const key = targetIdentity(execution.submit.target); byTarget.set(key, [...(byTarget.get(key) ?? []), execution]); }
    const outcomes: PackageUndoOutcome[] = [];
    for (const [key, executions] of byTarget) {
      executions.sort((a, b) => at(b) - at(a));
      const refuse = (items: ExecutionRecord[], code: string) => { for (const execution of items) outcomes.push({ executionId: execution.submit.executionId, state: 'refused', code }); };
      const target = executions[0]!.submit.target;
      const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
      if (metadata?.targetKind !== 'Rhino') { refuse(executions, 'undo_unavailable_for_target'); continue; }
      const earliest = at(executions.at(-1)!);
      if (conversation.some(execution => !executions.includes(execution) && wrote(execution) && targetIdentity(execution.submit.target) === key && at(execution) > earliest && !execution.toolCallId.startsWith('undo:'))) { refuse(executions, 'undo_not_latest'); continue; }
      let targetRef: string;
      try { targetRef = this.targetReference(this.store.require<RunRecord>('run', runId), target).targetRef; }
      catch (error) { refuse(executions, error instanceof CloudError ? error.error.code : 'target_not_observed'); continue; }
      for (const [index, execution] of executions.entries()) {
        const toolCallId = 'undo:' + decisionKey + ':' + execution.submit.executionId;
        this.progress.attribute(runId, 'tool:' + toolCallId, pkg.stepId, pkg.workPackageId, true);
        try {
          const result = await this.execute(runId, toolCallId, { kind: 'operation', name: 'undo', version: '1.0.0', parameters: {} }, [], signal, targetRef);
          const undone = result.snapshot.outcome === 'succeeded';
          outcomes.push({ executionId: execution.submit.executionId, undoExecutionId: result.snapshot.executionId, state: undone ? 'undone' : 'failed', ...(!undone && (result.report?.code ?? result.snapshot.error?.code) ? { code: result.report?.code ?? result.snapshot.error?.code } : {}) });
          if (!undone) { refuse(executions.slice(index + 1), 'undo_interrupted'); break; }
        } catch (error) {
          outcomes.push({ executionId: execution.submit.executionId, state: 'failed', code: error instanceof CloudError ? error.error.code : 'undo_failed' });
          refuse(executions.slice(index + 1), 'undo_interrupted'); break;
        }
      }
    }
    return outcomes;
  }
  /**
   * 3.11/3.12: a continuation's projection is generated once, when the run first starts, and stored with the fact states it
   * showed. Every later open reuses the same bytes; Run.continuationFacts is the web's frozen copy of its fact list.
   */
  private continuationBranch(runId: string): import('./pi.js').PiContinuationBranch | undefined {
    const saved = this.store.get<ContinuationProjectionRecord>('continuation_projection', runId);
    if (saved) return { runId, projection: saved.projection };
    const record = this.store.require<RunRecord>('run', runId);
    // A task chosen on the canvas keeps its Pi history: continuing stays on the same leaf, a branch keeps its copied path.
    if (record.run.lineage) return undefined;
    if (!record.run.continuationOfRunId && (record.run.chainId || !isContinuation(record.run.frozenInput.intent))) return undefined;
    const runs = this.store.byProject<RunRecord>('run', record.projectId), chain = continuationChain(runs, record);
    if (chain.length < 2) return undefined;
    const candidates = chain.filter(r => r.run.runId !== runId).flatMap(r => runWorkerTasks(this.store, r.run.runId).flatMap(task => (this.store.get<ArtifactRef[]>('worker_candidates', task.id) ?? []).map(ref => ({ ref, originRunId: r.run.runId, source: 'candidate' as const }))));
    const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
    const projection = continuationProjection(runs, this.store.all<ExecutionRecord>('execution'), record, { blockers: this.failures.sync(structuredClone(record), false), candidates, visual: this.visual.list(record), history: this.history(conversation) });
    const content = serializeProjection(projection);
    this.store.transaction(() => {
      const facts = continuationFacts(projection);
      this.store.put('continuation_projection', runId, { runId, projection: content, createdAt: now(), states: Object.fromEntries(projection.facts.map(fact => [fact.executionId, fact.state])), facts } satisfies ContinuationProjectionRecord);
      // The public run carries a bounded view; every identity stays in the model projection and in the paged route.
      const latest = this.store.require<RunRecord>('run', runId); latest.run.continuationFacts = facts.slice(0, PUBLIC_CONTINUATION_FACTS); latest.run.continuationFactCount = facts.length; this.saveRun(latest);
    });
    return { runId, projection: content };
  }
  /** Paged public view of a continuation's frozen facts, for the run's initiator. */
  continuationFactPage(actor: Actor, runId: string, offset = 0): contracts.ContinuationFactPage {
    this.getRun(actor, runId);
    const facts = this.store.get<ContinuationProjectionRecord>('continuation_projection', runId)?.facts ?? [];
    const page = facts.slice(offset, offset + CONTINUATION_FACT_PAGE), next = offset + page.length;
    return assertContract<contracts.ContinuationFactPage>('ContinuationFactPage', { runId, total: facts.length, offset, facts: page, ...(next < facts.length ? { nextOffset: next } : {}) });
  }
  /** Outbox: each projected fact whose current state differs from the acknowledged one, under a stable transition id. */
  private continuationUpdates(runId: string): { id: string; update: unknown }[] {
    const saved = this.store.get<ContinuationProjectionRecord>('continuation_projection', runId); if (!saved) return [];
    const current = new Map(this.failures.sync(structuredClone(this.store.require<RunRecord>('run', runId)), false).map(blocker => [blocker.executionId, blocker]));
    return Object.entries(saved.states).flatMap(([executionId, from]) => {
      const blocker = current.get(executionId), to = blocker?.state ?? 'resolved';
      return to === from ? [] : [{ id: executionId + ':' + from + '>' + to, update: { executionId, from, to, ...(blocker?.repairedByExecutionId ? { repairedByExecutionId: blocker.repairedByExecutionId } : {}) } }];
    });
  }
  /** Called only for ids found in durable transcript entries; advances the acknowledged state of exactly those transitions. */
  private continuationAcknowledged(runId: string, ids: string[]): void {
    const saved = this.store.get<ContinuationProjectionRecord>('continuation_projection', runId); if (!saved) return;
    let changed = false;
    for (const key of ids) {
      const match = /^(.+):([a-z_]+)>([a-z_]+)$/.exec(key); if (!match) continue;
      if (saved.states[match[1]!] === match[2]) { saved.states[match[1]!] = match[3]!; changed = true; }
    }
    if (changed) this.store.put('continuation_projection', runId, saved);
  }
  /** Re-authorizes the run initiator for this project and conversation; throws when access is gone. */
  private historyScope(runId: string): { record: RunRecord; conversation: ConversationRecord } {
    const record = this.store.require<RunRecord>('run', runId);
    this.auth.authorize({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId);
    const conversation = this.store.get<ConversationRecord>('conversation', record.run.conversationId);
    if (!conversation || conversation.summary.projectId !== record.projectId) fail(403, 'history_forbidden', 'auth', 'The conversation is no longer part of this project.');
    return { record, conversation };
  }
  /** Bounded earlier messages of this run's own conversation; the transcript file is the authority. */
  private readHistory(runId: string, toolCallId: string, request: { messageIds?: string[]; runId?: string; cursor?: number }): unknown {
    const { record, conversation } = this.historyScope(runId);
    if (!!request.messageIds === (request.runId !== undefined)) fail(400, 'history_request_invalid', 'validation', 'Supply either messageIds or runId (with an optional cursor).');
    const history = this.history(conversation);
    const remember = (messageIds: string[]) => this.store.put('history_read', runId + ':' + toolCallId, { runId, toolCallId, principalId: record.principalId, projectId: record.projectId, conversationId: conversation.summary.conversationId, messageIds, readAt: now() } satisfies HistoryReadRecord);
    if (request.runId !== undefined) {
      const cursor = request.cursor ?? 0, all = history.filter(message => message.runId === request.runId && (message.role === 'user' || message.role === 'assistant'));
      const page = all.slice(cursor, cursor + HISTORY_INDEX_PAGE);
      remember(page.map(message => message.messageId));
      return { runId: request.runId, total: all.length, cursor, messages: page.map(message => ({ messageId: message.messageId, role: message.role, preview: message.text.slice(0, 160) })), ...(cursor + page.length < all.length ? { nextCursor: cursor + page.length } : {}) };
    }
    const wanted = new Set(request.messageIds!.slice(0, 8));
    const messages = history.filter(message => wanted.has(message.messageId)).map(message => ({ messageId: message.messageId, ...(message.runId ? { runId: message.runId } : {}), role: message.role, text: message.text.slice(0, 16384), ...(message.text.length > 16384 ? { truncated: true } : {}) }));
    remember(messages.map(message => message.messageId));
    return { messages, missing: [...wanted].filter(value => !messages.some(message => message.messageId === value)) };
  }
  /** A history result stays in the model context only while its recorded scope is still authorized for the run initiator. */
  private historyResultAllowed(runId: string, toolCallId: string): boolean {
    const read = this.store.get<HistoryReadRecord>('history_read', runId + ':' + toolCallId); if (!read) return false;
    try { const { record, conversation } = this.historyScope(runId); return read.principalId === record.principalId && read.projectId === record.projectId && read.conversationId === conversation.summary.conversationId; }
    catch { return false; }
  }
  /** A mark answer is a project image drawn by the initiator over an image of the same project. */
  private validateAnswerMark(actor: Actor, projectId: string, mark: contracts.InputAnswerMark): void {
    const sketch = this.artifacts.authorize(actor, mark.artifactRef);
    if (sketch.projectId !== projectId) fail(403, 'artifact_forbidden', 'auth', 'The answer sketch belongs to another project.');
    if (sketch.availability !== 'available' || sketch.kind !== 'image' || !sketch.mediaType.startsWith('image/')) fail(400, 'input_mark_invalid', 'validation', 'An answer mark must be an available project image.');
    if (mark.sourceArtifactRef) {
      const source = this.artifacts.authorize(actor, mark.sourceArtifactRef);
      if (source.projectId !== projectId) fail(403, 'artifact_forbidden', 'auth', 'The marked image belongs to another project.');
    }
    const region = mark.region;
    if (region && (region.x + region.width > 1 + 1e-9 || region.y + region.height > 1 + 1e-9)) fail(400, 'input_mark_invalid', 'validation', 'The marked region must lie inside the image.');
  }
  /** Sketches (and the images they mark) that the initiator attached to accepted answers of this run are its input evidence. */
  private answerMarkRefs(runId: string): ArtifactRef[] { return this.services.answerMarkRefs(runId); }
  /** A worker's host call (`w:<taskId>:<callId>`) may dispatch only while that worker task is running. */
  private requireLiveWorkerCall(runId: string, toolCallId: string): void {
    if (!isWorkerCall(toolCallId)) return;
    const taskId = toolCallId.split(':')[1]!;
    const task = this.store.get<import('@aimo/agent-orchestrator').TaskRecord>('worker_task', taskId);
    if (!task || task.scope.runId !== runId || task.state !== 'running' || task.acceptance === 'superseded') fail(409, 'worker_not_running', 'conflict', 'Worker task ' + taskId + ' is ' + (task?.state ?? 'missing') + (task?.acceptance === 'superseded' ? ' and superseded' : '') + '; its host call was refused before dispatch and nothing was sent to the host.');
  }
  /**
   * Run artifact authorization. `executor` marks an execution input (code, support files, file bindings): a worker
   * candidate then needs execution authority — a succeeded, complete, unrejected task, or the running worker's own
   * package — while a read accepts any candidate of the run (partial evidence stays readable).
   */
  private authorizedRunArtifact(record: RunRecord, ref: ArtifactRef, executor?: { toolCallId: string }): void { return this.services.authorizedRunArtifact(record, ref, executor); }
  /** Whether any version of an artifact named by id is readable by this run; used to authorize references in worker text. */
  private authorizedRunArtifactId(record: RunRecord, artifactId: string): boolean { return this.services.authorizedRunArtifactId(record, artifactId); }
  private requestInput(runId: string, questions: InputQuestion[], signal?: AbortSignal, toolCallId?: string): Promise<unknown> {
    const record = this.dispatchable(runId, false);
    for (const question of questions) if (question.kind === 'target') {
      for (const target of question.targets) this.validateTarget({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId, target);
    }
    delete record.completion; delete record.run.deliverableRefs;
    if (toolCallId) record.inputToolCallId = toolCallId; else delete record.inputToolCallId;
    record.run.inputRequest = { inputRequestId: id(), runId, inputRevision: 0, questions: questions as [InputQuestion, ...InputQuestion[]], createdAt: now(), status: 'open' };
    record.run.phase = 'waiting_input';
    this.store.transaction(() => { this.saveRun(record); this.store.append(record.run.conversationId, 'input.requested', record.run.inputRequest, runId); });
    return new Promise((resolve, reject) => {
      const abort = () => { this.inputWaiters.delete(runId); reject(new CloudError(409, 'input_cancelled', 'conflict', 'Input wait was cancelled.')); };
      this.inputWaiters.set(runId, { resolve: value => { signal?.removeEventListener('abort', abort); resolve(value); }, reject });
      signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    });
  }
  /**
   * D16: publishes design questions of a YOLO run without waiting. The run stays running, each choice states the option
   * it continues with, and the tool returns at once; a later answer is delivered to the next model turn (D17).
   */
  private deferInput(runId: string, questions: InputQuestion[], toolCallId?: string): { deferred: true; questionIds: string[]; assumed: ReturnType<typeof deferQuestions>['assumed']; guidance: string } {
    const record = this.dispatchable(runId, false);
    const prior = toolCallId ? this.store.all<contracts.InputRequest & { toolCallId?: string }>('deferred_input_request').find(input => input.runId === runId && input.toolCallId === toolCallId) : undefined;
    const deferred = deferQuestions(prior?.questions ?? questions);
    if (!prior) {
      // Run.taskActions permits 16 items; keep one available for blocking input. Replay consumes no new slot.
      if (this.outstandingDeferredInputs(record).length >= 15) fail(409, 'deferred_input_capacity', 'conflict', 'Answer earlier questions or proceed with the stated assumptions; do not ask more design questions until earlier ones are answered.');
      const input: contracts.InputRequest = { inputRequestId: id(), runId, inputRevision: 0, questions: deferred.questions as [InputQuestion, ...InputQuestion[]], createdAt: now(), status: 'open', blocking: false };
      this.store.transaction(() => {
        this.store.put('deferred_input_request', runId + ':' + input.inputRequestId, { ...input, ...(toolCallId ? { toolCallId } : {}) });
        this.saveRun(record); this.store.append(record.run.conversationId, 'input.requested', input, runId);
      });
    }
    return { deferred: true, questionIds: deferred.questions.map(question => question.questionId), assumed: deferred.assumed, guidance: DEFERRED_GUIDANCE };
  }
  answer(actor: Actor, runId: string, request: InputResponseRequest, author?: AgentAuthor): RunReceipt {
    let record = this.getRun(actor, runId); const scope = 'input:' + runId;
    if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can continue this task.');
    if (this.duplicate(scope, request.clientRequestId, request)) return this.receipt(record.run);
    const input = this.store.get<contracts.InputRequest>('durable_input_request', runId + ':' + request.inputRequestId) ?? this.store.get<contracts.InputRequest>('deferred_input_request', runId + ':' + request.inputRequestId) ?? record.run.inputRequest;
    const override = !author && this.canvasActions.canOverride(record, input);
    if (!override && input?.blocking === false && input.inputRequestId === request.inputRequestId) return this.answerDeferred(actor, record, request, input, author);
    if (!override && !['waiting_input', 'interrupted', 'recovery_required'].includes(record.run.phase)) fail(409, 'input_stale', 'conflict', 'This task is no longer waiting for an answer.');
    if (!input || input.inputRequestId !== request.inputRequestId || input.inputRevision !== request.inputRevision || !override && input.status !== 'open' || (input.expiresAt && Date.parse(input.expiresAt) <= Date.now()) || record.run.cancelSummary.requested) fail(409, 'input_stale', 'conflict', 'Input request was already answered, changed or cancelled.');
    if (new Set(request.answers.map(a => a.questionId)).size !== request.answers.length) fail(400, 'input_duplicate', 'validation', 'Each question can have one answer.');
    for (const question of input.questions) if (question.required && !request.answers.some(a => a.questionId === question.questionId)) fail(400, 'input_required', 'validation', 'A required question is unanswered.');
    let targetToBind: TargetAddress | undefined;
    for (const answer of request.answers) {
      const question = input.questions.find(q => q.questionId === answer.questionId);
      if (!question || question.kind !== answer.kind) fail(400, 'input_kind_invalid', 'validation', 'Answer does not match its question.');
      if (answer.kind === 'choice' && question.kind === 'choice' && !question.options.some(o => o.optionId === answer.optionId)) fail(400, 'input_option_invalid', 'validation', 'Answer option is not offered by the question.');
      if (answer.kind === 'text' && answer.mark) this.validateAnswerMark(actor, record.projectId, answer.mark);
      if (answer.kind === 'target' && question.kind === 'target') {
        if (targetToBind || !question.targets.some(t => canonicalJson(t) === canonicalJson(answer.target))) fail(409, 'target_choice_invalid', 'conflict', 'Select one offered target for the next execution focus.');
        if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'device_forbidden', 'auth', 'Only the task initiator can choose its device.');
        if (record.run.frozenDeviceFileRefs?.some(ref => ref.deviceId !== answer.target.deviceId)) fail(409, 'device_file_device_conflict', 'conflict', 'This task is pinned to its input device. Explicitly transfer or synchronize the source before choosing another device.');
        this.validateTarget(actor, record.projectId, answer.target); targetToBind = answer.target;
      }
    }
    const acceptedAnswers = structuredClone(request.answers);
    this.store.transaction(() => {
      if (record.workingSetProposalId && input.inputRequestId === record.run.inputRequest?.inputRequestId) {
        const proposal = this.store.require<contracts.WorkingSetProposal>('working_set_proposal', record.workingSetProposalId);
        const decision = request.answers.find(a => a.questionId === 'working_set');
        if (!decision || decision.kind !== 'choice') fail(400, 'working_set_decision_required', 'validation', 'Answer the working-set proposal.');
        this.decideWorkingSet(actor, record.run.conversationId, { proposalId: proposal.proposalId, expectedRevision: proposal.change.expectedRevision, accept: decision.optionId === 'accept' }, false);
        delete record.workingSetProposalId;
      }
      if (targetToBind) {
        const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
        const set = this.getWorkingSet(actor, record.run.conversationId);
        if (!set.entries.some(e => e.target && targetIdentity(e.target) === targetIdentity(targetToBind!))) this.updateWorkingSet(actor, record.run.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode, entries: [...set.entries, { entryId: id(), target: targetToBind, role: 'edit', label: 'User confirmed target', provenance: 'implicit' }] }, 'implicit');
        conversation.selectedTarget = targetToBind; record.run.selectedTarget = targetToBind;
        this.store.put('conversation', record.run.conversationId, conversation);
      }
      this.store.put('input_answer', runId + ':' + input.inputRequestId, { runId, inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, ...(record.inputToolCallId ? { toolCallId: record.inputToolCallId } : {}), answers: acceptedAnswers, clientRequestId: request.clientRequestId, acceptedAt: now(), principalId: record.principalId } satisfies InputAnswerRecord);
      this.canvasActions.recordAnswer(record, input.inputRequestId, acceptedAnswers, author ?? { kind: 'human', principalId: actor.principalId, at: now() });
      input.status = 'answered'; input.inputRevision++;
      if (override) {
        if (record.run.inputRequest?.inputRequestId === input.inputRequestId) record.run.inputRequest = input;
        if (this.store.get('durable_input_request', runId + ':' + input.inputRequestId)) this.store.put('durable_input_request', runId + ':' + input.inputRequestId, input);
        if (this.store.get('deferred_input_request', runId + ':' + input.inputRequestId)) this.store.put('deferred_input_request', runId + ':' + input.inputRequestId, input);
        if (record.run.phase !== 'terminal') {
          delete record.completion; delete record.run.deliverableRefs;
          const itemId = `input-answer:${runId}:${input.inputRequestId}:override:${input.inputRevision}`;
          this.store.put('deferred_input_answer', itemId, { itemId, runId, inputRequestId: input.inputRequestId, questions: input.questions, answers: acceptedAnswers, acceptedAt: now(), author: { kind: 'human', principalId: actor.principalId, at: now() } });
        }
      } else record.run.phase = 'running';
      this.remember(scope, request.clientRequestId, request, runId); this.saveRun(record);
    });
    if (override) return this.receipt(record.run);
    const waiter = this.inputWaiters.get(runId); this.inputWaiters.delete(runId);
    if (waiter) waiter.resolve(acceptedAnswers); else setImmediate(() => this.start(runId, 'User answers to the existing input request: ' + canonicalJson(acceptedAnswers)));
    return this.receipt(record.run);
  }
  /** D17: an answer to a non-blocking question while the run works is stored for its next turn; after it ended it is refused. */
  private answerDeferred(actor: Extract<Actor, { kind: 'user' }>, record: RunRecord, request: InputResponseRequest, input: contracts.InputRequest, author?: AgentAuthor): RunReceipt {
    const runId = record.run.runId;
    // Shared with runLoop finalization: no asynchronous gap between closing delivery and publishing the outcome.
    if (!this.loops.has(runId) || this.noticeFinishing.has(runId) || this.stopping || !['running', 'waiting_input'].includes(record.run.phase) || record.run.cancelSummary.requested) fail(409, 'run_not_running', 'conflict', 'The task has ended; continue from it with this answer as a new task.');
    if (input.inputRevision !== request.inputRevision || input.status !== 'open' || (input.expiresAt && Date.parse(input.expiresAt) <= Date.now())) fail(409, 'input_stale', 'conflict', 'Input request was already answered, changed or cancelled.');
    if (new Set(request.answers.map(a => a.questionId)).size !== request.answers.length) fail(400, 'input_duplicate', 'validation', 'Each question can have one answer.');
    for (const question of input.questions) if (question.required && !request.answers.some(a => a.questionId === question.questionId)) fail(400, 'input_required', 'validation', 'A required question is unanswered.');
    for (const answer of request.answers) {
      const question = input.questions.find(q => q.questionId === answer.questionId);
      if (!question || question.kind !== answer.kind || answer.kind === 'target') fail(400, 'input_kind_invalid', 'validation', 'Answer does not match its question.');
      if (answer.kind === 'choice' && question.kind === 'choice' && !question.options.some(o => o.optionId === answer.optionId)) fail(400, 'input_option_invalid', 'validation', 'Answer option is not offered by the question.');
      if (answer.kind === 'text' && answer.mark) this.validateAnswerMark(actor, record.projectId, answer.mark);
    }
    const acceptedAnswers = structuredClone(request.answers);
    this.store.transaction(() => {
      this.store.put('input_answer', runId + ':' + input.inputRequestId, { runId, inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: acceptedAnswers, clientRequestId: request.clientRequestId, acceptedAt: now(), principalId: record.principalId } satisfies InputAnswerRecord);
      this.canvasActions.recordAnswer(record, input.inputRequestId, acceptedAnswers, author ?? { kind: 'human', principalId: actor.principalId, at: now() });
      recordDeferredAnswer(this.store, runId, input.inputRequestId, input.questions, acceptedAnswers, author);
      delete record.completion; delete record.run.deliverableRefs;
      input.status = 'answered'; input.inputRevision++;
      this.store.put('deferred_input_request', runId + ':' + input.inputRequestId, input);
      this.remember('input:' + runId, request.clientRequestId, request, runId); this.saveRun(record);
    });
    return this.receipt(record.run);
  }
  cancel(actor: Actor, runId: string, clientRequestId: string): Run {
    const record = this.getRun(actor, runId); const request = { clientRequestId }; const scope = 'cancel:' + runId;
    if (this.duplicate(scope, clientRequestId, request) || record.run.phase === 'terminal') return record.run;
    this.store.transaction(() => {
      record.run.cancelSummary.requested = true; record.run.phase = 'cancelling';
      if (record.run.inputRequest?.status === 'open') record.run.inputRequest.status = 'cancelled';
      for (const execution of this.store.all<ExecutionRecord>('execution').filter(e => e.submit.runId === runId && e.snapshot.outcome === 'unknown')) {
        execution.cancelRequested = true; execution.snapshot.cancelState = 'requested'; this.store.put('execution', execution.submit.executionId, execution);
      }
      this.remember(scope, clientRequestId, request, runId); this.saveRun(record);
    });
    void this.stopLegacyRun(record, 'Task was cancelled.', true).catch(() => {});
    return this.store.require<RunRecord>('run', runId).run;
  }
  private stopLegacyRun(record: RunRecord, message: string, cancelExecutions: boolean): Promise<void> {
    const runId = record.run.runId;
    this.workers?.manager.cancelRun(workerScope(record));
    if (cancelExecutions) for (const execution of this.store.all<ExecutionRecord>('execution').filter(e => e.submit.runId === runId && executionPending(e))) this.devices.control(execution, true);
    this.inputWaiters.get(runId)?.reject(new CloudError(409, 'input_cancelled', 'conflict', message)); this.inputWaiters.delete(runId);
    this.targetRecoveryWaiters.get(runId)?.reject(new CloudError(409, 'input_cancelled', 'conflict', message)); this.targetRecoveryWaiters.delete(runId);
    this.clearTargetRecoveryTimer(runId);
    const loop = this.loops.get(runId);
    if (!loop) {
      record.modelState = 'stopped'; record.run.cancelSummary.modelStopped = true;
      this.refreshExecutions(record);
      if (!record.run.executionSummaries.some(e => e.outcome === 'unknown')) { record.run.phase = 'terminal'; record.run.outcome = 'cancelled'; }
      this.saveRun(record);
    }
    return loop?.session?.abort() ?? Promise.resolve();
  }
  async abortLegacyRun(runId: string, reason: 'runtime cutover'): Promise<void> {
    const record = this.store.require<RunRecord>('run', runId);
    if (record.durable) fail(409, 'runtime_mismatch', 'conflict', 'Cutover can only abort legacy runs.');
    if (record.run.phase === 'terminal') return;
    this.store.transaction(() => {
      record.run.cancelSummary.requested = true; record.run.phase = 'cancelling';
      this.saveRun(record);
    });
    const loop = this.loops.get(runId);
    await this.stopLegacyRun(record, reason, false);
    await loop?.promise;
  }
  async closeLegacyQuestions(conversationId: string, status: 'frozen'): Promise<void> {
    this.store.transaction(() => {
      for (const record of this.store.all<RunRecord>('run').filter(record => record.run.conversationId === conversationId && !record.durable)) {
        let changed = false;
        if (record.run.inputRequest?.status === 'open') {
          record.run.inputRequest.status = status; record.run.inputRequest.inputRevision++; changed = true;
        }
        for (const input of this.store.all<contracts.InputRequest>('deferred_input_request').filter(input => input.runId === record.run.runId && input.status === 'open')) {
          input.status = status; input.inputRevision++;
          this.store.put('deferred_input_request', record.run.runId + ':' + input.inputRequestId, input);
          if (record.run.inputRequest?.inputRequestId === input.inputRequestId) record.run.inputRequest = input;
          changed = true;
        }
        if (changed) this.saveRun(record);
      }
    });
  }
  resume(actor: Actor, runId: string, request: ResumeRequest): RunReceipt {
    const record = this.getRun(actor, runId); const scope = 'resume:' + runId;
    if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can continue this task.');
    if (this.duplicate(scope, request.resumeRequestId, request)) return this.receipt(record.run);
    if (!['interrupted', 'recovery_required'].includes(record.run.phase) || record.run.revision !== request.expectedRunRevision || this.loops.has(runId) || record.run.cancelSummary.requested) fail(409, 'resume_conflict', 'conflict', 'Task cannot resume at this revision.', { currentRevision: record.run.revision });
    if (record.run.executionSummaries.some(e => e.outcome === 'unknown' || e.resultCompleteness !== 'complete')) {
      for (const execution of this.store.all<ExecutionRecord>('execution').filter(e => e.submit.runId === runId)) this.devices.control(execution, false);
      fail(409, 'execution_unresolved', 'execution', 'Wait for execution reconciliation before resuming.');
    }
    if (record.run.inputRequest?.status === 'open' && record.run.inputRequest.blocking !== false) fail(409, 'input_required', 'conflict', 'Answer the existing input request instead of resuming without input.');
    this.startResumedLoop(record, () => this.remember(scope, request.resumeRequestId, request, runId));
    return this.receipt(record.run);
  }
  private startResumedLoop(record: RunRecord, remember?: () => void): void {
    const runId = record.run.runId;
    if (this.loops.has(runId) || this.stopping || record.run.cancelSummary.requested || record.run.phase === 'terminal') return;
    const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
    const alreadyPrompted = this.history(conversation).some(message => message.runId === runId && message.role === 'user');
    const nextPrompt = alreadyPrompted ? 'Resume the existing user task after interruption. Do not replay existing tool calls. Reconciled executions: ' + canonicalJson(record.run.executionSummaries) : this.store.get<{ text: string }>('run_prompt', record.run.runId)?.text ?? frozenIntentPrompt(record.run.frozenInput);
    delete record.run.error; record.run.phase = 'accepted';
    this.store.transaction(() => { remember?.(); this.saveRun(record); });
    setImmediate(() => this.start(runId, nextPrompt));
  }
  private authorizeTargetRecovery(actor: Actor, runId: string): RunRecord {
    const record = this.getRun(actor, runId);
    if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can continue this task.');
    return record;
  }
  /** Returns true for a terminal recovery replay, before pending/revision checks. */
  private checkTargetRecovery(record: RunRecord, request: TargetRecoveryRequest): boolean {
    const recovery = record.run.targetRecovery;
    if (request.action === 'select' && recovery?.status === 'rebound' && request.target && canonicalJson(request.target) === canonicalJson(recovery.resolvedTarget)
      || request.action === 'history_only' && recovery?.status === 'history_only') return true;
    if (!recovery || recovery.status !== 'awaiting_confirmation' || !['accepted', 'running', 'interrupted'].includes(record.run.phase) || record.run.cancelSummary.requested)
      fail(409, 'target_recovery_not_pending', 'conflict', 'This task is not waiting for target recovery.');
    if (request.expectedRevision !== recovery.revision) fail(409, 'target_recovery_revision_conflict', 'conflict', 'Target recovery changed; refresh the task.', { currentRevision: recovery.revision });
    return false;
  }
  async resolveTargetRecovery(actor: Actor, runId: string, request: TargetRecoveryRequest, authorizeWrite?: () => void): Promise<Run> {
    const initial = this.authorizeTargetRecovery(actor, runId);
    if (request.action === 'select' && request.target && initial.run.frozenDeviceFileRefs?.some(ref => ref.deviceId !== request.target!.deviceId)) fail(409, 'device_file_device_conflict', 'conflict', 'This task is pinned to its input device. Explicitly transfer or synchronize the source before choosing another device.');
    if (request.action === 'select' && !request.target) fail(400, 'target_required', 'validation', 'Select a target document.');
    assertContract('TargetRecoveryRequest', request);
    if (this.checkTargetRecovery(initial, request)) {
      if (initial.run.phase === 'interrupted') this.startResumedLoop(initial);
      return this.authorizeTargetRecovery(actor, runId).run;
    }
    if (request.action === 'refresh') {
      const key = runId + ':' + request.expectedRevision;
      let promise = this.targetRecoveryRefreshes.get(key);
      if (!promise) {
        promise = this.refreshTargetRecovery(actor, initial, authorizeWrite).finally(() => this.targetRecoveryRefreshes.delete(key));
        this.targetRecoveryRefreshes.set(key, promise);
      }
      await promise;
      return this.authorizeTargetRecovery(actor, runId).run;
    }
    let invalid: CloudError | undefined;
    let resumed: Array<{ runId: string; answers: InputAnswer[] }> = [];
    const resolved = this.store.transaction(() => {
      const record = this.authorizeTargetRecovery(actor, runId);
      if (this.checkTargetRecovery(record, request)) return record;
      const recovery = record.run.targetRecovery!;
      if (request.action === 'history_only') { recovery.status = 'history_only'; recovery.revision++; this.saveRun(record); return record; }
      const target = request.target!;
      const candidate = recovery.candidates.find(value => canonicalJson(value.target) === canonicalJson(target));
      if (!candidate) fail(409, 'target_choice_invalid', 'conflict', 'Choose a currently offered document.', { currentRevision: recovery.revision });
      try { this.validateTarget(actor, record.projectId, target); }
      catch {
        const candidates = this.targetCandidates(actor, record.projectId, recovery.previousTarget, undefined, recovery.previous.resourceId ?? '');
        delete recovery.observedAt; Object.assign(recovery, candidates); recovery.revision++; this.saveRun(record);
        invalid = new CloudError(409, 'target_choice_invalid', 'conflict', 'The chosen document is no longer available; choose again.', { currentRevision: recovery.revision });
        return record; // Commit the new candidates before returning the refusal.
      }
      const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
      record.run.selectedTarget = structuredClone(target); conversation.selectedTarget = structuredClone(target);
      this.store.put('conversation', record.run.conversationId, conversation);
      resumed = this.rebindRecoveryWorkingSet(actor, record, candidate);
      recovery.status = 'rebound'; recovery.resolvedTarget = structuredClone(target); recovery.resolvedAt = now(); recovery.revision++;
      this.saveRun(record); return record;
    });
    if (invalid) throw invalid;
    this.wakeInputWaiters(resumed);
    this.clearTargetRecoveryTimer(runId);
    this.targetRecoveryWaiters.get(runId)?.resolve();
    if (resolved.run.phase === 'interrupted') this.startResumedLoop(resolved);
    return this.authorizeTargetRecovery(actor, runId).run;
  }
  private hostTargetMetadata(target: TargetAddress) { return target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined; }
  private recoveryTargetLabel(value?: { documentName?: string; filePath?: string }): string {
    return value?.documentName ?? (value?.filePath ? win32.basename(value.filePath) || undefined : undefined) ?? '恢复的目标';
  }
  private rebindRecoveryWorkingSet(actor: Actor, record: RunRecord, candidate: contracts.TargetCandidate): Array<{ runId: string; answers: InputAnswer[] }> {
    const target = candidate.target, set = this.getWorkingSet(actor, record.run.conversationId), entries = structuredClone(set.entries);
    const upsert = (target: TargetAddress, role: 'edit' | 'output', description?: { documentName?: string; filePath?: string }): contracts.WorkingSetEntry => {
      const identity = targetIdentity(target);
      const existing = entries.find(entry => entry.target && targetIdentity(entry.target) === identity);
      if (existing) { existing.target = structuredClone(target); existing.role = role; return existing; }
      const entry: contracts.WorkingSetEntry = { entryId: id(), target: structuredClone(target), role, label: this.recoveryTargetLabel(description).slice(0, 256), provenance: 'implicit' };
      entries.push(entry); return entry;
    };
    const entry = upsert(target, 'edit', candidate);
    delete entry.outputTarget;
    const meta = this.hostTargetMetadata(target);
    if (meta?.targetKind === 'Grasshopper' && meta.scope === 'GhDocument') {
      const observed = this.devices.observed(target.deviceId).targets;
      const rhinoIds = [...new Set((observed.relationships ?? []).filter(value => value.hostInstanceId === meta.hostInstanceId && value.ghDocumentId === meta.documentId).map(value => value.rhinoDocumentId))];
      if (rhinoIds.length === 1) {
        for (const value of observed.targets) {
          const output = value.target, m = this.hostTargetMetadata(output);
          if (value.availability !== 'Ready' || output.deviceId !== target.deviceId || m?.targetKind !== 'Rhino' || m.scope !== 'RhinoDocument' || m.hostInstanceId !== meta.hostInstanceId || m.documentId !== rhinoIds[0]) continue;
          try { this.validateTarget(actor, record.projectId, output); } catch { continue; }
          upsert(output, 'output', { documentName: value.displayName, filePath: value.filePath }); entry.outputTarget = structuredClone(output); break;
        }
      }
    }
    return this.updateWorkingSetState(actor, record.run.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode, entries, ...(set.deliveryMode ? { deliveryMode: set.deliveryMode } : {}) }, 'implicit').resumed;
  }
  private async refreshTargetRecovery(actor: Actor, initial: RunRecord, authorizeWrite?: () => void): Promise<Run> {
    const runId = initial.run.runId, revision = initial.run.targetRecovery!.revision, phase = initial.run.phase;
    const observations = new Map<string, contracts.TargetList | undefined>();
    await Promise.all(this.devices.list(userPrincipal(actor), initial.projectId).filter(device => device.connectionState === 'online').map(async device => {
      try { this.auth.useDevice(userPrincipal(actor), device.deviceId, initial.projectId); } catch { return; }
      try { observations.set(device.deviceId, (await this.devices.discover(device.deviceId)).targets); }
      catch { observations.set(device.deviceId, undefined); }
    }));
    return this.store.transaction(() => {
      authorizeWrite?.();
      const record = this.authorizeTargetRecovery(actor, runId), recovery = record.run.targetRecovery;
      if (!recovery || recovery.status !== 'awaiting_confirmation' || recovery.revision !== revision || record.run.phase !== phase || record.run.cancelSummary.requested) return record.run;
      const candidates = this.targetCandidates(actor, record.projectId, recovery.previousTarget, observations, recovery.previous.resourceId ?? '');
      delete recovery.observedAt; Object.assign(recovery, candidates); recovery.revision++; this.saveRun(record);
      return record.run;
    });
  }
  reconcileRun(actor: Actor, runId: string, request: contracts.ReconcileRunRequest, authorizeWrite?: () => void): Promise<contracts.Run> {
    assertContract('ReconcileRunRequest', request);
    const key = runId + ':' + request.clientRequestId, hash = digest(request), pending = this.userReconciliations.get(key);
    if (pending) {
      if (pending.hash !== hash) return Promise.reject(new CloudError(409, 'request_conflict', 'conflict', 'Reconciliation request identity was reused with different input.'));
      return pending.promise;
    }
    const promise = this.performUserReconciliation(actor, runId, request, authorizeWrite).finally(() => { if (this.userReconciliations.get(key)?.promise === promise) this.userReconciliations.delete(key); });
    this.userReconciliations.set(key, { hash, promise }); return promise;
  }
  private async performUserReconciliation(actor: Actor, runId: string, request: contracts.ReconcileRunRequest, authorizeWrite?: () => void): Promise<contracts.Run> {
    let record = this.getRun(actor, runId); const scope = 'reconcile-run:' + runId;
    if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can reconcile this execution.');
    if (this.duplicate(scope, request.clientRequestId, request)) return this.runView(actor, runId);
    if (!['recovery_required', 'interrupted', 'cancelling'].includes(record.run.phase) || record.run.revision !== request.expectedRunRevision || this.loops.has(runId) || record.modelState !== 'stopped') fail(409, 'reconcile_conflict', 'conflict', 'Task must be stopped at the current recovery revision.', { currentRevision: record.run.revision });
    const execution = this.store.require<ExecutionRecord>('execution', request.executionId);
    if (execution.submit.runId !== runId || execution.submit.projectId !== record.projectId || execution.submit.conversationId !== record.run.conversationId) fail(403, 'execution_forbidden', 'auth', 'Execution does not belong to this task.');
    if (execution.snapshot.transferClosed) fail(409, 'transfer_closed', 'conflict', 'This execution transfer was explicitly closed.');
    if (execution.snapshot.outcome === 'unknown' || execution.snapshot.resultCompleteness !== 'complete') await this.devices.reconcile(request.executionId);
    const reconciled = this.store.require<ExecutionRecord>('execution', request.executionId);
    if (reconciled.snapshot.outcome === 'unknown' || reconciled.snapshot.resultCompleteness !== 'complete') fail(409, 'execution_unresolved', 'execution', 'The original execution remains unresolved; it was not replayed.', { executionId: request.executionId });
    this.store.transaction(() => {
      authorizeWrite?.();
      record = this.getRun(actor, runId); this.refreshExecutions(record);
      if (!record.run.cancelSummary.requested && record.run.phase === 'recovery_required' && !record.run.executionSummaries.some(value => value.outcome === 'unknown' || value.resultCompleteness !== 'complete' && !value.transferClosed)) record.run.phase = 'interrupted';
      this.remember(scope, request.clientRequestId, request, runId); this.saveRun(record);
    });
    return this.runView(actor, runId);
  }
  closeTracking(actor: Actor, runId: string, request: CloseTrackingRequest): RunReceipt {
    const record = this.getRun(actor, runId); const scope = 'close:' + runId;
    if (this.duplicate(scope, request.clientRequestId, request)) return this.receipt(record.run);
    if (!['interrupted', 'recovery_required'].includes(record.run.phase) || record.run.revision !== request.expectedRunRevision || record.modelState !== 'stopped' || this.loops.has(runId)) fail(409, 'close_tracking_conflict', 'conflict', 'Task must be interrupted with a confirmed stopped model at this revision.', { currentRevision: record.run.revision });
    this.store.transaction(() => {
      record.run.phase = 'terminal'; record.run.outcome = 'abandoned'; this.store.put('closed_tracking', runId, { actor: actor.kind === 'user' ? actor.principalId : actor.deviceId, reason: request.reason, unresolved: record.run.executionSummaries.filter(e => e.outcome === 'unknown').map(e => e.executionId), closedAt: now() }); this.remember(scope, request.clientRequestId, request, runId); this.saveRun(record);
    });
    return this.receipt(record.run);
  }
  /**
   * Record that an execution's outputs could not be transferred, without replaying the host work.
   *
   * A preview capture succeeded on the host and its image upload failed with the same service
   * error on dispatch and again on reconciliation. `resultCompleteness` therefore stayed
   * `incomplete`, which pins the run in `recovery_required` forever, while the only offered
   * recovery — reconcile — is exactly what already failed twice (2026-09-14 execution dd9cee85,
   * run 376868cb). The host report is kept; the missing outputs stay missing and stay blocking
   * for anything that depended on them.
   */
  closeTransfer(actor: Actor, runId: string, request: CloseTransferRequest): RunReceipt {
    const record = this.getRun(actor, runId); const scope = 'close-transfer:' + runId;
    if (this.duplicate(scope, request.clientRequestId, request)) return this.receipt(record.run);
    if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can close a transfer.');
    if (record.run.revision !== request.expectedRunRevision || this.loops.has(runId) || record.modelState !== 'stopped') fail(409, 'close_transfer_conflict', 'conflict', 'Task must be stopped at this revision before closing a transfer.', { currentRevision: record.run.revision });
    const execution = this.store.get<ExecutionRecord>('execution', request.executionId);
    if (!execution || execution.submit.runId !== runId || execution.submit.projectId !== record.projectId) fail(403, 'execution_forbidden', 'auth', 'Only executions recorded for this task may be closed.');
    // An unknown outcome is a different problem: the host may still be writing, so closing it
    // would discard evidence rather than record its absence. That stays with reconciliation.
    if (execution.snapshot.outcome === 'unknown') fail(409, 'execution_unresolved', 'execution', 'An execution with an unknown outcome must be reconciled, not closed.', { executionId: request.executionId });
    if (execution.snapshot.resultCompleteness !== 'incomplete') fail(409, 'transfer_not_incomplete', 'conflict', 'This execution has no incomplete transfer to close.', { executionId: request.executionId });
    if (execution.snapshot.transferClosed) { this.devices.notifyTransferClosed(request.executionId); return this.receipt(record.run); }
    const error = execution.snapshot.error;
    if (!error) fail(409, 'transfer_not_incomplete', 'conflict', 'An incomplete transfer without a recorded error is not established.', { executionId: request.executionId });
    // One failure can be transient, so a counted single failure must survive a reconciliation
    // before it can be written off.
    //
    // An *absent* count is a different thing: executions that predate this counter carry no
    // record either way, and reading that absence as "zero attempts" would make the one run this
    // action exists to rescue permanently uncloseable (production run 376868cb, whose transfer
    // failed twice on 2026-09-14 — before anything counted it). Absence means unrecorded, not
    // zero, so it falls to the explicit user request that this whole call already is.
    if (execution.transferAttempts !== undefined && execution.transferAttempts < 2) fail(409, 'transfer_not_reconciled', 'conflict', 'Reconcile the execution first; a single failed transfer is not yet established as broken.', { executionId: request.executionId });
    const missingOutputs = [...new Set(this.store.all<UploadRecordLike>('upload').filter(upload => upload.request?.sourceExecutionId === request.executionId && !upload.completed).map(upload => upload.request.name))].sort();
    this.store.transaction(() => {
      execution.snapshot = { ...execution.snapshot, transferClosed: { closedAt: now(), ...(error.traceId ? { traceId: error.traceId } : {}), errorCode: error.code, attempts: execution.transferAttempts ?? 0, missingOutputs } };
      if (execution.result) execution.result = { ...execution.result, snapshot: execution.snapshot };
      this.store.put('execution', request.executionId, execution);
      this.refreshExecutions(record);
      // Nothing is left unresolved once the last broken transfer is written off, so the run is
      // simply interrupted: the user can resume it, close tracking, or let it fail explicitly.
      // Leaving it in `recovery_required` is the state that had no exit.
      if (record.run.phase === 'recovery_required' && !record.run.executionSummaries.some(e => e.outcome === 'unknown' || e.resultCompleteness !== 'complete' && !e.transferClosed)) record.run.phase = 'interrupted';
      this.remember(scope, request.clientRequestId, request, runId);
      this.saveRun(record);
    });
    this.devices.notifyTransferClosed(request.executionId);
    return this.receipt(this.store.require<RunRecord>('run', runId).run);
  }
  /**
   * `parent_tier`: decided once per run and kept across reopens; an escalated run stays on the strong parent. Returns the
   * fast-tier open option only for a fast decision with a resolvable fast model.
   */
  private async fastParentTier(record: RunRecord, continuation: boolean): Promise<PiOpenOptions['fastTier']> {
    const runId = record.run.runId;
    let decision = record.parentTier;
    if (!decision) {
      // Rule and fallback decisions are recorded too, so a reopen never classifies a run that already started strong.
      const consulted = await consultParentTier(this.parentTierGate, { intent: record.run.frozenInput.intent,
        attachments: record.run.frozenInputRefs.length + record.run.frozenInput.selectionRefs.length,
        continuation: continuation || !!record.run.continuationOfRunId || record.run.lineage?.mode === 'continue' || isContinuation(record.run.frozenInput.intent) }, undefined,
        late => { try { this.store.put('parent_tier_late', runId, { runId, ...late, at: now() }); } catch { /* diagnostics only */ } });
      decision = consulted.tier === 'fast' && !this.fastParentModel ? { ...consulted, tier: 'strong', fallback: true, reason: 'fallback:fast_model_unavailable' } : consulted;
      // Merge only this field into the current record: a cancellation written while the gate was consulted stays.
      const latest = this.store.require<RunRecord>('run', runId); latest.parentTier = decision; this.store.put('run', runId, latest);
      record.parentTier = decision;
    }
    if (decision.tier !== 'fast' || decision.escalatedAt || !this.fastParentModel) return undefined;
    return { provider: this.fastParentModel.provider, model: this.fastParentModel.id, thinkingLevel: FAST_PARENT_THINKING, escalated: toolName => {
      const latest = this.store.require<RunRecord>('run', runId);
      if (latest.parentTier) { latest.parentTier = { ...latest.parentTier, escalatedAt: now(), escalatedBy: toolName }; this.store.put('run', runId, latest); }
    } };
  }
  /**
   * A stop on a missing host prerequisite ends the run instead of an automatic continuation (run 1c2bb8c2 spent two
   * more turns re-reading the same empty discovery). Only when the model ended normally, nothing ran on a host or in
   * a worker, and fresh complete authenticated discovery proves that the required document is unavailable.
   * The blocker preserves unfinished plan, delivery and visual work for a new continuation.
   */
  private completeHostPrerequisiteStop(record: RunRecord, conversation: ConversationRecord): boolean {
    if (record.completion || record.run.blockers?.length || record.completionAttempted || record.run.error || record.run.cancelSummary.requested || this.stopping) return false;
    if (record.lastModelStop !== 'stop' || record.lastModelFailure || !this.requiresHostDelivery(record)) return false;
    if (this.store.all<ExecutionRecord>('execution').some(e => e.submit.runId === record.run.runId)) return false;
    if (this.workers?.manager.list(workerScope(record)).length) return false;
    const blockers: contracts.CompletionBlocker[] = [{ blockedBy: 'host', code: 'host_not_ready', message: 'No required host document is Ready.', next: { hint: 'Connect Rhino/Grasshopper and open the required document, then continue.' } }];
    if (!this.verifiedBlockers(record, blockers)) return false;
    const answer = this.pi.history(conversation.transcriptPath).filter(message => message.runId === record.run.runId && message.role === 'assistant' && message.text?.trim()).at(-1)?.text?.trim();
    if (!answer) return false;
    this.complete(record.run.runId, answer.slice(0, 4000), [], { disposition: 'blocked', blockers: blockers as contracts.CompletionRequest['blockers'] });
    return true;
  }
  /** Persist the trace once; reopens reuse it and a cancelled/terminal run never receives a new obligation. */
  private async acceptHostDelivery(record: RunRecord): Promise<void> {
    const runId = record.run.runId, key = runId + ':host_delivery:acceptance';
    if (this.store.get('decision_gate_call', key)) return;
    const chain = continuationChain(this.store.all<RunRecord>('run'), record);
    const workingSet = this.getWorkingSet({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.run.conversationId);
    const decision = await consultHostDelivery(this.hostDeliveryGate, { intent: chain.map(r => r.run.frozenInput.intent).join('\n'), workingSet });
    const latest = this.store.require<RunRecord>('run', runId);
    this.store.put('decision_gate_call', key, { ...decision, runId, key: 'acceptance',
      applied: latest.run.phase !== 'terminal' && !latest.run.cancelSummary.requested });
  }
  private requiresHostDelivery(record: RunRecord): boolean {
    const chain = continuationChain(this.store.all<RunRecord>('run'), record);
    const set = this.getWorkingSet({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.run.conversationId);
    return chain.some(r => {
      const requirements = inferRequirements(r.run.frozenInput.intent);
      return !!requirements && (requirements.newDocuments.length > 0 || requirements.ghParametric);
    }) || set.entries.some(entry => (entry.role === 'edit' || entry.role === 'output') && entry.provenance !== 'implicit')
      || this.progress.declaresHostDelivery(record.run.runId)
      || chain.some(r => {
        const decision = this.store.get<HostDeliveryDecision & { applied: boolean }>('decision_gate_call', r.run.runId + ':host_delivery:acceptance');
        return decision?.applied === true && hostDeliveryRequired(decision);
      });
  }
  /**
   * Only current, complete observations of this principal's devices can prove absence. The server's own connection
   * state also proves a host blocker: an offline selected device (or no online device at all) has no Ready target and
   * no observation to read (run 69455bda failed on blocker_unverified while its device was offline).
   */
  private verifiedBlockers(record: RunRecord, blockers: contracts.CompletionBlocker[]): boolean {
    const all = this.devices.list(record.principalId, record.projectId);
    const devices = all.filter(d => d.connectionState === 'online');
    const target = record.run.selectedTarget;
    const settled = Date.now() - this.startedAt >= 30000;
    const disconnected = settled && (target ? all.some(d => d.deviceId === target.deviceId && d.connectionState !== 'online') : devices.length === 0);
    const observations = devices.filter(d => !target || d.deviceId === target.deviceId).map(d => this.devices.observed(d.deviceId));
    const fresh = (date: string | null | undefined) => !!date && Date.now() - Date.parse(date) >= 0 && Date.now() - Date.parse(date) < 30000;
    return blockers.length > 0 && blockers.length <= 8 && blockers.every(blocker => {
      if (blocker.blockedBy === 'auth') return record.lastModelFailure === 'auth' || record.lastModelFailure === 'authentication';
      if (blocker.blockedBy === 'quota') return record.lastModelFailure === 'quota';
      if (blocker.blockedBy === 'host' && disconnected) return true;
      if (!observations.length || observations.some(o => o.targets.completeness !== 'complete' || o.capabilities.completeness !== 'complete' || !fresh(o.targets.observedAt) || !fresh(o.capabilities.observedAt))) return false;
      if (blocker.blockedBy === 'host') return observations.every(o => !o.targets.targets.some(entry => entry.availability === 'Ready' && (target ? targetIdentity(entry.target) === targetIdentity(target) : ['RhinoDocument','GhDocument'].includes((entry.target.kind === 'host_selector' ? entry.target : entry.target.kind === 'host_handle' ? entry.target.metadata : undefined)?.scope ?? ''))));
      // The code identifies the exact missing operation; free-form model prose is never evidence.
      const operation = /^operation_missing:([^@]+)@([^@]+)$/.exec(blocker.code);
      const bound = this.actionObservations.get(record.run.runId);
      const device = devices.find(d => d.deviceId === target?.deviceId);
      if (!target || !operation || !bound || !device?.connectionEpoch || bound.epoch !== device.connectionEpoch || bound.target !== canonicalJson(target)) return false;
      const catalog = bound.observation.capabilities;
      return catalog.deviceId === target.deviceId && catalog.completeness === 'complete' && fresh(catalog.observedAt)
        && bound.observation.targets.completeness === 'complete' && fresh(bound.observation.targets.observedAt)
        && catalog.catalogHash === this.devices.observed(target.deviceId).capabilities.catalogHash
        && !catalog.operations.some(op => op.name === operation[1] && op.version === operation[2] && operationMatchesTarget(op, target));
    });
  }
  private complete(runId: string, summary: string, refs: ArtifactRef[], request: Partial<contracts.CompletionRequest> & { cursor?: string } = {}): contracts.CompletionReport {
    const record = this.dispatchable(runId, false);
    record.completionAttempted = true; delete record.completion; delete record.run.deliverableRefs; this.store.put('run', runId, record);
    try {
      if (request.disposition === 'blocked') {
        const blockers = request.blockers?.map(blocker => assertContract<contracts.CompletionBlocker>('CompletionBlocker', blocker)) ?? [];
        if (!this.verifiedBlockers(record, blockers)) fail(409, 'blocker_unverified', 'validation', 'No fresh complete authenticated observation or classified provider failure verifies this blocker. Discover the target before reporting it. For capability absence use code operation_missing:<name>@<version>.');
        record.run.blockers = blockers as NonNullable<Run['blockers']>;
        delete record.completion; delete record.run.deliverableRefs; delete record.completionFailure;
        this.store.put('run', runId, record);
        return { status: 'blocked', checkedRevision: record.run.revision ?? 0, unmet: [] };
      }
      if (record.run.blockers?.length) fail(409, 'run_blocked', 'conflict', 'This run reported an evidenced blocker. Start a continuation after resolving it.');
      if (request.cursor) {
        const separator = request.cursor.lastIndexOf(':');
        const key = request.cursor.slice(0, separator), page = request.cursor.slice(separator + 1);
        const snapshot = this.store.get<{ key: string; checkedRevision: number; unmet: contracts.CompletionUnmet[] }>('completion_report', runId);
        const offset = Number(page);
        if (!snapshot || snapshot.key !== key || !/^\d+$/.test(page) || !Number.isSafeInteger(offset) || offset < 0 || offset >= snapshot.unmet.length) fail(409, 'completion_cursor_invalid', 'conflict', 'This completion page is unavailable. Request the first page again.');
        const report = completionReport(snapshot.checkedRevision, [() => snapshot.unmet], offset);
        if (report.nextCursor) report.nextCursor = key + ':' + report.nextCursor;
        const primary = report.unmet[0]!;
        throw Object.assign(new CloudError(409, primary.code, 'validation', primary.message), { completionReport: report });
      }
      // Synchronous collectors share one SQLite snapshot; no await permits a late worker to interleave.
      const { report, blockers, chainIds } = this.store.transaction(() => {
        const unmet: contracts.CompletionUnmet[] = [];
        const add = (kind: contracts.CompletionUnmet['kind'], code: string, message: string, tool: string, key = code, extra: Partial<contracts.CompletionUnmet> = {}) => unmet.push({ id: kind + ':' + key, kind, code, message: message.slice(0,1024), next: { tool, hint: message.slice(0,1024) }, ...extra });
        // A written-off transfer still blocks delivery — its outputs really are missing — but
        // reconciling it again is exactly what already failed, so it is not offered as the next step.
        const blockers = record.run.executionSummaries.filter(e => e.outcome === 'succeeded' && e.resultCompleteness !== 'complete').map(e => ({ executionId: e.executionId, outcome: e.outcome, resultCompleteness: e.resultCompleteness, ...(e.error ? { code: e.error.code } : {}), nextAction: e.transferClosed ? 'rerun_to_reproduce_outputs' : 'aimo_reconcile' }));
        for (const b of blockers) add('execution', 'completion_unverified', 'Original execution results remain incomplete.', b.nextAction, b.executionId, { executionId: b.executionId });
        for (const e of record.run.executionSummaries.filter(e => e.outcome === 'unknown')) add('execution', 'completion_unverified', 'Execution effects are unresolved; reconcile before completing.', 'aimo_reconcile', e.executionId, { executionId: e.executionId });
        if (!summary.trim()) fail(409, 'completion_unverified', 'validation', 'A verified summary is required.');
        for (const ref of refs) this.authorizedRunArtifact(record, ref);
        const chain = continuationChain(this.store.all<RunRecord>('run'), record);
        const chainIds = new Set(chain.map(r => r.run.runId));
        const requiredFile = requestedModelFile(chain[0]?.run.frozenInput.intent ?? '');
        if (requestsLightweightDelivery(chain[0]?.run.frozenInput.intent ?? '') && !refs.some(ref => {
          const artifact=this.artifacts.get(ref);
          if(artifact.origin!=='generated' || artifact.availability!=='available' || !artifact.sourceRunId || !chainIds.has(artifact.sourceRunId) || artifact.presentation==='evidence')return false;
          if(artifact.mediaType===contracts.PROGRAM_MEDIA_TYPE){
            try{loadAuthorizedProgram(this.artifacts,{kind:'user',principalId:record.principalId,sessionId:'',csrfToken:''},record.projectId,ref);return true;}catch{return false;}
          }
          if(artifact.kind!=='image' && !artifact.name.toLowerCase().endsWith('.gh'))return false;
          const execution=artifact.sourceExecutionId ? this.store.get<ExecutionRecord>('execution',artifact.sourceExecutionId) : undefined;
          return execution?.snapshot.outcome==='succeeded' && execution.snapshot.resultCompleteness==='complete';
        }))add('delivery','lightweight_delivery_required','The user requested lightweight delivery. Include available generated screenshots, GH files or reusable parameter programs; a text-only response does not deliver them.', 'aimo_execute');
        if (requiredFile && !refs.some(ref => {
          const artifact = this.artifacts.get(ref);
          if (artifact.kind !== 'model' || artifact.origin !== 'generated' || artifact.availability !== 'available' || !artifact.name.toLowerCase().endsWith(requiredFile) || !artifact.sourceRunId || !chainIds.has(artifact.sourceRunId) || !artifact.sourceExecutionId) return false;
          const source = this.store.get<ExecutionRecord>('execution', artifact.sourceExecutionId);
          return source?.snapshot.outcome === 'succeeded' && source.snapshot.resultCompleteness === 'complete';
        })) add('delivery', 'model_file_delivery_required', 'The requested model file is not delivered. Save or reconcile the original output, then include its available model artifactRef; a text-only completion cannot discharge this requirement.', 'aimo_execute');

        if (record.taskIntent) {
          const relatedRuns = chainIds;
          const related = this.store.all<ExecutionRecord>('execution').filter(e => relatedRuns.has(e.submit.runId));
          for (const kind of record.taskIntent.newDocuments) if (!related.some(e => this.createdDocument(e)?.kind === kind)) add('delivery', 'creation_unverified', `A new ${kind} document has not been verified; selecting an existing document is insufficient.`, 'aimo_execute', kind);
          const set = this.getWorkingSet({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.run.conversationId);
          if (record.taskIntent.ghParametric && set.deliveryMode !== 'rhino_geometry' && !related.some(e => e.mutatesGh && e.result?.snapshot.outcome === 'succeeded' && e.result.snapshot.resultCompleteness === 'complete')) add('delivery', 'gh_delivery_required', 'The user requested GH parametric work. Verify a GH result or ask the user to approve a different delivery mode.', 'aimo_execute');
          if (record.taskIntent.ghParametric && set.deliveryMode === 'rhino_geometry' && !related.some(e => e.mutatesRhino && e.result?.snapshot.outcome === 'succeeded' && e.result.snapshot.resultCompleteness === 'complete')) add('delivery', 'rhino_delivery_required', 'The approved Rhino delivery still requires a verified Rhino result.', 'aimo_execute');
        }
        for (const ref of refs) this.authorizedRunArtifact(record, ref);
        for (const ref of record.run.artifactRefs) this.authorizedRunArtifact(record, ref);
        if (this.requiresHostDelivery(record) && !this.store.all<ExecutionRecord>('execution').some(e => {
          if (!chainIds.has(e.submit.runId) || e.snapshot.outcome !== 'succeeded' || e.snapshot.resultCompleteness !== 'complete' || e.result?.report?.success !== true) return false;
          const count = e.submit.operationOrCode?.kind === 'sequence' ? e.submit.operationOrCode.steps.length : 1;
          return e.readOnlySteps?.length !== count && !!(e.mutatesRhino || e.mutatesGh || e.writesRhinoDocument || this.createdDocument(e));
        })) add('delivery', 'host_delivery_required', 'Verify a host delivery in this authorized continuation chain; queries do not count.', 'aimo_execute');
        if (!isNonvisualDiagnostic(chain[0]!.run.frozenInput.intent)) unmet.push(...this.visual.assertComplete(record, true));
        for (const worker of this.workers?.pendingRequired(record) ?? []) add('worker', 'worker_required_pending', 'Inspect and accept, abandon, or replace the required worker result.', 'aimo_worker_result', worker.id);
        const qualityTargets = [...new Map(this.store.all<ExecutionRecord>('execution').filter(e => chainIds.has(e.submit.runId) && (e.mutatesRhino || e.writesRhinoDocument)).map(e => { const key = e.writesRhinoDocument ?? e.submit.target; return [canonicalJson(key), key] as const; })).values()];
        for (const target of qualityTargets) {
          const quality = evaluateDetailTransferValidation(detailTransferContext(this.store, this.artifacts, record, target));
          if (!quality.passed) add('quality', 'detail_transfer_quality_required', 'Detail transfer quality remains unresolved: ' + quality.reason + '. After the latest modeling change run verify_detail_transfer with the original BaselineExecutionId and a successful mapping for every ExpectedCoverage key; a key you deliberately do not transfer goes in SkippedCoverage as {CoverageKey, Reason} with a non-empty reason (a bare key stays unresolved). Protected objects must stay unchanged — an exclusion never covers a protection failure; repair failed invariants before completion.', 'aimo_execute', digest(target));
        }
        unmet.push(...this.progress.assertComplete(record, true));
        const snapshot = { checkedRevision: record.run.revision ?? 0, unmet };
        const key = digest(snapshot);
        this.store.put('completion_report', runId, { key, ...snapshot });
        const report = completionReport(snapshot.checkedRevision, [() => unmet]);
        if (report.nextCursor) report.nextCursor = key + ':' + report.nextCursor;
        return { report, blockers, chainIds };
      });
      if (report.status === 'unmet') {
        const primary = report.unmet[0]!;
        const error = primary.code === 'completion_unverified' && blockers.length
          ? new CompletionBlockedError(blockers)
          : new CloudError(409, primary.code, primary.kind === 'execution' || primary.kind === 'worker' ? 'execution' : 'validation', primary.message);
        throw Object.assign(error, { completionReport: report, blockers });
      }
      record.run.deliverableRefs = [...new Map(refs.filter(ref => {
        const artifact = this.artifacts.get(ref);
        return artifact.origin === 'generated' && !!artifact.sourceRunId && chainIds.has(artifact.sourceRunId) && artifact.presentation !== 'evidence';
      }).map(ref => [canonicalJson(ref), ref])).values()];
      delete record.completionFailure;
      record.completion = { summary, verifiedAt: now() };
      this.composition.prepare(record);
      this.store.put('run', runId, record);
      this.projectDelivery(runId, parseDeliverySummary(summary).declaration, summary, record.run.deliverableRefs);
      noteDeliverablePreview(this.store, record.projectId, record.run.deliverableRefs.map(ref => this.artifacts.get(ref)));
      if (record.taskIntent) {
        const conversation = this.store.require<ConversationRecord>('conversation', record.run.conversationId);
        if (conversation.pendingIntent?.id === record.taskIntent.id) { delete conversation.pendingIntent; this.store.put('conversation', record.run.conversationId, conversation); }
      }
      return report;
    } catch (error) {
      record.completionFailure = error instanceof CloudError ? error.error.code : 'verification_rejected';
      this.store.put('run', runId, record); throw error;
    }
  }
  /** Existing conversation messages make declarations visible to the canvas before and after completion. */
  projectDelivery(runId: string, declaration: DeliveryDeclaration, summary?: string, refs: ArtifactRef[] = []): void {
    if (!Object.keys(declaration).length && summary === undefined) return;
    const record = this.store.require<RunRecord>('run', runId);
    const messageId = `delivery:${runId}`, key = `${record.run.conversationId}:${messageId}`;
    this.store.transaction(() => {
      const previous = this.store.get<StreamProjection>('stream_projection', key);
      const message = assertContract<Message>('Message', { messageId, runId, role: 'tool', text: deliverySummary(summary ?? '', declaration), artifactRefs: refs, createdAt: previous?.message.createdAt ?? now(), tool: { toolCallId: messageId, name: 'aimo_delivery', status: summary === undefined ? 'running' : 'succeeded' } });
      if (previous && canonicalJson(previous.message) === canonicalJson(message)) return;
      publishRowMessage(this.store, record, message);
    });
  }
  private refreshExecutions(record: RunRecord): void { return this.services.refreshExecutions(record); }
  private executionChanged(execution: ExecutionRecord): void { return this.services.executionChanged(execution); }
  private validateExecutionResult(execution: ExecutionRecord, result: ExecutionResult): void { return this.services.validateExecutionResult(execution, result); }
  private artifactAvailable(artifact: Artifact): void {
    if (!artifact.sourceRunId) return;
    this.progress.artifactAvailable(artifact);
    const record = this.store.require<RunRecord>('run', artifact.sourceRunId); const ref = { artifactId: artifact.artifactId, version: artifact.version };
    if (!record.run.artifactRefs.some(r => r.artifactId === ref.artifactId && r.version === ref.version)) record.run.artifactRefs.push(ref);
    this.store.append(record.run.conversationId, 'artifact.available', { ...ref,
      readPath: `/aimo/artifacts/${ref.artifactId}/${ref.version}/${artifact.name}` }, record.run.runId, artifact.sourceExecutionId); this.saveRun(record);
  }
  private closed?: Promise<void>;
  /** Idempotent: a second close (an HTTP server and its owner both closing) waits for the first instead of touching a closed store. */
  close(): Promise<void> { return this.closed ??= this.closeOnce(); }
  private async closeOnce(): Promise<void> {
    closeProjectFolders(this);
    this.stopping = true;
    await this.composition.close();
    this.workers?.manager.shutdown();
    await this.learning?.close();
    if (this.experienceBackfill) { clearTimeout(this.experienceBackfill); this.experienceBackfill = undefined; }
    await this.experience?.close();
    await this.knowledge?.close();
    await this.hybrid?.close();
    // Stopping the service is not an answer and not a cancellation. A plain Error here became a
    // `tool_failed` result telling the model to inspect diagnostics that did not exist, and the
    // user's pending question vanished (2026-09-14 [69]->[70]). A published CloudError keeps it a
    // known, retryable condition; `inputRequest.status` stays `open` so the same question can be
    // answered after restart.
    for (const waiter of this.inputWaiters.values()) waiter.reject(new CloudError(503, 'service_stopping', 'transport', '服务正在停机，提问仍然有效；恢复后可继续回答。', undefined, 'retry_same_request'));
    this.inputWaiters.clear();
    for (const waiter of this.targetRecoveryWaiters.values()) waiter.reject(new CloudError(503, 'service_stopping', 'transport', '服务正在停机，恢复后可继续选择文档。', undefined, 'retry_same_request'));
    this.targetRecoveryWaiters.clear();
    for (const runId of this.targetRecoveryTurns.keys()) this.clearTargetRecoveryTimer(runId);
    await Promise.all([...this.loops.values()].map(async loop => { try { await loop.session?.abort(); } catch {} }));
    this.devices.close(); await Promise.all([...this.loops.values()].map(loop => loop.promise.catch(() => {})));
    await this.workers?.manager.settled(); this.store.close();
  }
}
/** The upload bucket is owned by Artifacts; only the two fields needed to name a missing output are read here. */
interface UploadRecordLike { request: { name: string; sourceExecutionId?: string }; completed?: unknown }
const executionPending = (execution: ExecutionRecord): boolean => execution.cancelRequested && execution.snapshot.outcome === 'unknown';

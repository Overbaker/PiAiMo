// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { durableWorkerCatalog } from './worker-models.js';
import { semanticJobs } from '../ifc/semantic-job.js';
import { ifcSuggestions } from '../ifc/suggestions.js';
import { createDurableSuggestPort } from '../ifc/suggest-gate.js';
import { gateWorkerSupervisor, WorkflowTaskRuntime } from '@aimo/durable-host';
import { createSupervisorPort } from '@aimo/ext-aimo-workers';
import { createWorkflowDomainServices } from '../design-workflows/run-session.js';
import { WorkflowRuns } from '../design-workflows/runs.js';
import { createAdvisoryHttpPort } from './advisory-http.js';
import { cloudWorkerHost, cloudWorkerProjection } from './workers.js';
import { randomUUID, createHash } from 'node:crypto';
import { createCloudMemoryServices } from './memory-services.js';
import { gatedMemoryProfiles } from './memory-profiles.js';
import { localAgents } from '../local-agent/service.js';
import { bindHostHumanReviews } from '../design-verification/host-human-review.js';
import { serviceFor as designVerificationService } from '../design-verification/service.js';
import { join } from 'node:path';
import { requireHostRecord } from '../host/cloud-refusal.js';
import { cloudConversationEnvironment } from './environment.js';
import { publishedSkillBundle } from './skill-index.js';
import { prepareConversationPrompt } from './prompt-pages.js';
import {
  ConversationAdmission, ConversationComposition, ExtensionGateStore, LocalDirectoryRunner, RuntimeConversations,
  readRuntimeCode, bindRuntimeTasks, createDurableQuestionBridge, durableConversationId, durableSettings,
  startExtensionSettings, type DurableModels, type ExtensionPackage, type InstalledExtension, type GateInputs,
  guardedCommitContext,
  type ExecutionEnv, type ConversationContainerRunner,
} from '@aimo/durable-host';
import type { HostApi, HostContext } from '@aimo/host-api';
import type { AiMoSessionService } from '../sessions.js';
import { SessionHostAuthority } from '../host/authorization.js';
import { SessionQuestionService, createQuestionConversationPort } from '../host/question-service.js';
import { HostDeliveryService, createSessionDeliverySource } from '../host/delivery-service.js';
import { conversationKey, type ConversationGate } from '../host/conversation-gate.js';
import { startDurableRuntime } from './runtime.js';
import { ConversationRuntimeTable } from './conversations-metadata.js';
import { mapProjectionRun } from './projection-run-ids.js';
import { DurableProjector, ProjectionEventStore } from './projector.js';
import type { DurableHttpPorts } from './ports.js';
import { createCloudSnapshot, migrateLegacySnapshot, serviceActor, scopeView, syncSnapshotDocuments } from './snapshot-adapter.js';
import { DurableRuns, type CloudExecutionRuntime } from './runs.js';
import { unwrapHost } from './conversations.js';
import type { QuestionScopePort } from '../host/scope-service.js';
import type { ConversationRecord, ExecutionRecord, RunRecord } from '../records.js';
import { activeCommitCheck, captureSessionCommitFence, commitAfterAwait } from '../host/commit-after-await.js';
import type { BuiltSnapshot } from '../host/snapshot.js';
import { createDurableCanvasPort } from './canvas-tools.js';
import { createDurableIntentScopePort } from '../decisions/intent-scope.js';
import { createDurableCompositionGatePort } from '../row-composition.js';
import { readWorkerConfiguration } from '../subagents/config.js';
import { fastCanvasRuntime } from './fast-canvas-runtime.js';
import { briefAnchorBatchRuntime } from './brief-anchor-batch.js';
import { createDurableExperienceGate } from './experience-gate.js';

export function cancelledExecutionsByConversation(store: Pick<AiMoSessionService['store'], 'all'>): Map<string, ExecutionRecord[]> {
  const cancellations = new Map<string, ExecutionRecord[]>();
  for (const execution of store.all<ExecutionRecord>('execution')) {
    if (!execution.cancelRequested) continue;
    const id = execution.submit.conversationId;
    const group = cancellations.get(id) ?? [];
    group.push(execution);
    cancellations.set(id, group);
  }
  return cancellations;
}

export interface CloudDurableStartupOptions {
  compositionPolicyPath?: string;
  sessions: AiMoSessionService;
  dataDirectory: string;
  models: DurableModels;
  settingsPath: string;
  gatesDirectory?: string;
  gateInputs: GateInputs;
  load(entry: ExtensionPackage, host: HostApi): InstalledExtension | Promise<InstalledExtension>;
  runner?: ConversationContainerRunner;
  fixture?: { localRunner?: boolean; briefAnchorBatch?: boolean; environment?(context: HostContext): Promise<ExecutionEnv> };
  onError(error: unknown): void;
  onSessionFailed?(error: unknown): void;
}

export async function startCloudDurable(options: CloudDurableStartupOptions): Promise<DurableHttpPorts & {
  runtime: CloudExecutionRuntime; snapshot: ReturnType<typeof createCloudSnapshot>;
}> {
  const { dataDirectory, onError } = options;
  const runner: ConversationContainerRunner | undefined = options.runner ?? (options.fixture?.localRunner ? new LocalDirectoryRunner() : undefined);
  if (!runner && !options.fixture?.environment) throw new Error('Durable startup requires a configured Docker sandbox runner. Local execution is available only through the fixture option.');
  if (!options.fixture && runner?.kind !== 'docker') throw new Error('Durable startup requires a configured Docker sandbox runner.');
  await runner?.check?.();
  if (runner instanceof LocalDirectoryRunner && !options.fixture?.localRunner) throw new Error('LocalDirectoryRunner requires fixture.localRunner=true.');
  const sessions = options.sessions.services;
  const semantic = semanticJobs(options.sessions, options.models);
  ifcSuggestions(options.sessions).configure({ fast: createDurableSuggestPort(options.models) });
  await (await import('@aimo/durable-host')).validateModels(options.models);
  // Libraries are constructed before Durable starts; bind their real model port after auth validation.
  if (options.sessions.experience && !options.sessions.experience.options.gate) {
    options.sessions.experience.options.gate = createDurableExperienceGate(options.models);
  }
  if (!options.sessions.options.compositionGate || !options.sessions.options.intentScopeGate) {
    try {
      const policy = options.sessions.options.workers?.policy ?? readWorkerConfiguration(options.compositionPolicyPath ?? process.env.AIMO_WORKER_CONFIG)?.policy;
      if (!options.sessions.options.compositionGate) options.sessions.composition.configure(createDurableCompositionGatePort(options.models, policy));
      if (!options.sessions.options.intentScopeGate) options.sessions.intentScope.configure(createDurableIntentScopePort(options.models, policy));
    } catch (error) { if (!options.sessions.options.compositionGate) options.sessions.composition.configure(undefined); if (!options.sessions.options.intentScopeGate) options.sessions.intentScope.configure(undefined); onError(error); }
  }
  const metadata = new ConversationRuntimeTable(sessions.store);
  const resolver = (logicalId: string) => {
    const id = metadata.read(logicalId).durableId;
    if (!id) throw new Error('Conversation has no persisted Durable id.');
    return durableConversationId(id);
  };
  let hostResolver: (() => HostApi) | undefined;
  let canvasRuns: DurableRuns | undefined;
  let syncCanvas: ((context: HostContext) => Promise<void>) | undefined;
  const canvas = createDurableCanvasPort(options.sessions, {
    authorize(context) { const allowed = authority.authorize(context); unwrapHost(allowed); metadata.assertMutable(context.conversationId); },
    async sync(context) { await syncCanvas?.(context); },
    async answer(context, input, author) { if (!canvasRuns) throw new Error('Durable canvas is not ready.'); return canvasRuns.answer(context, metadata.read(context.conversationId).durableId!, input, author); },
    canvasEditCheck(context, identity, current) { fastCanvas.checkEdit(context, identity, current); },
  });
  const host = new Proxy({} as HostApi, { get(_target, key: keyof HostApi) {
    if (String(key) === 'canvas') return canvas;
    if (!hostResolver) throw new Error('Durable host is not mounted.');
    return hostResolver()[key];
  } });
  const gates = new ExtensionGateStore(options.gatesDirectory ?? join(dataDirectory, 'extension-gates'));
  const settings = await startExtensionSettings({ path: options.settingsPath,
    gates,
    gateInputs: options.gateInputs, load: entry => options.load(entry, host), onReloadError: onError });
  let runtime: CloudExecutionRuntime | undefined;
  const fastCanvas = fastCanvasRuntime(options.sessions, options.models, canvas, () => {
    if (!runtime) throw new Error('Fast canvas runtime is not mounted.');
    return runtime;
  }, resolver, onError);
  const briefAnchors = briefAnchorBatchRuntime(options.sessions, options.models, () => {
    if (!runtime) throw new Error('Brief anchor batch runtime is not mounted.');
    return runtime;
  }, resolver, { fixture: options.fixture?.briefAnchorBatch, onError });
  const boundedAdmission = {
    async preflight(...args: Parameters<typeof fastCanvas.preflight>) { await briefAnchors.preflight(...args); await fastCanvas.preflight(...args); },
    async busy(...args: Parameters<typeof fastCanvas.busy>) { return await briefAnchors.busy(...args) || await fastCanvas.busy(...args); },
    async schedule(...args: Parameters<typeof fastCanvas.schedule>) { return await briefAnchors.schedule(...args) || await fastCanvas.schedule(...args); },
  };
  let conversations!: RuntimeConversations;
  let promptHarness!: import('@aimo/durable-host').Harness;
  let questions!: SessionQuestionService;
  let receiptRuntime!: import('@aimo/durable-host').ExecutionReceiptRuntime;
  let questionBridge!: ReturnType<typeof createDurableQuestionBridge>;
  let workflowRuntime: WorkflowTaskRuntime | undefined;
  let unbindWorkflows: (() => void) | undefined;
  let unbindTasks: (() => void) | undefined;
  let unsubscribeLedger: (() => void) | undefined;
  const projectors = new Map<string, DurableProjector>();
  const authority = new SessionHostAuthority(sessions, sessions.auth, serviceActor, projectId => projectId);
  // Snapshots built before a conversation has its Durable id; the first read after admission takes them over. One left by
  // an admission that never completed is dropped after a while (admission retries rebuild it).
  const pendingSnapshots = new Map<string, { value: BuiltSnapshot; at: number }>();
  const PENDING_SNAPSHOT_MS = 15 * 60_000;
  const snapshot = createCloudSnapshot(sessions, authority, () => hostResolver?.(), {
    async read(context) {
      if (!metadata.read(context.conversationId).durableId) return pendingSnapshots.get(conversationKey(context))?.value;
      pendingSnapshots.delete(conversationKey(context));
      return await conversations.snapshot(context) as BuiltSnapshot | undefined;
    },
    async pages(context, snapshotId) {
      const current = await this.read(context);
      return current?.document.snapshotId === snapshotId ? current.pages : undefined;
    },
    async write(context, value) {
      if (metadata.read(context.conversationId).durableId) await conversations.replaceSnapshot(context, value);
      else {
        const now = Date.now();
        for (const [key, entry] of pendingSnapshots) if (now - entry.at > PENDING_SNAPSHOT_MS) pendingSnapshots.delete(key);
        pendingSnapshots.set(conversationKey(context), { value: structuredClone(value), at: now });
      }
    },
    async unresolved(context, document) {
      if (metadata.read(context.conversationId).durableId) await conversations.unresolved(context, document);
    },
  });
  const refreshUnresolved = async (context: HostContext) => {
    unwrapHost(await snapshot.updateUnresolved(context));
  };
  // Ledger changes still to reach the conversations that observe their targets. Changes are drained in batches, one
  // conversation scan per batch, so bursts coalesce; each conversation's own refresh is ordered by the snapshot service.
  const dirtyExecutions = new Map<string, Pick<HostContext, 'tenant' | 'projectId'> | undefined>();
  let draining: Promise<void> | undefined;
  const drainObservers = async (): Promise<void> => {
    while (dirtyExecutions.size) {
      const changes = [...dirtyExecutions].flatMap(([executionId, owner]) => {
        const link = runtime?.services.ledger.byExecutionId(executionId), identity = owner ?? link?.identity;
        const targetRef = sessions.store.get<{ targetRef: string }>('host_execution_target', executionId)?.targetRef ?? link?.targetRef;
        return identity && targetRef ? [{ tenant: identity.tenant, projectId: identity.projectId, targetRef }] : [];
      });
      dirtyExecutions.clear();
      if (!changes.length) continue;
      for (const { context } of await conversations.admissions()) {
        const state = metadata.read(context.conversationId);
        const targets = changes.filter(change => change.tenant === context.tenant && change.projectId === context.projectId).map(change => change.targetRef);
        if (!targets.length || state.runtime !== 'durable-1' || state.frozen || !state.durableId) continue;
        try {
          const observed = await snapshot.observedTargets(context);
          if (observed.ok && observed.value.some(target => targets.includes(target.targetRef))) await refreshUnresolved(context);
        } catch (error) { onError(error); }
      }
    }
  };
  const scheduleDrain = (): Promise<void> => draining ??= drainObservers().catch(onError).finally(() => {
    draining = undefined;
    if (dirtyExecutions.size) void scheduleDrain();
  });
  const refreshObservers = (executionId: string, owner?: Pick<HostContext, 'tenant' | 'projectId'>): Promise<void> => {
    dirtyExecutions.set(executionId, owner ?? dirtyExecutions.get(executionId));
    return scheduleDrain();
  };
  let snapshotGate!: ConversationGate;
  const originalRefresh = snapshot.refresh.bind(snapshot);
  snapshot.refresh = async (context, input) => snapshotGate.run(context, async () => {
    const result = await originalRefresh(context, input);
    if (result.ok) unwrapHost(await syncSnapshotDocuments(snapshot, conversations, sessions, context));
    return result;
  });
  const environment = options.fixture?.environment ?? cloudConversationEnvironment(sessions, dataDirectory, authority, snapshot,
    runner!, (context, bundle) => {
      const fence = captureSessionCommitFence(sessions, context);
      return prepareConversationPrompt(promptHarness, (context as HostContext & { workerTaskId?: string; durableConversationId?: string }).workerTaskId
        ? durableConversationId((context as HostContext & { durableConversationId: string }).durableConversationId) : resolver(context.conversationId), bundle,
        guardedCommitContext(() => unwrapHost(commitAfterAwait(fence, () => undefined, { allowLocked: true }))));
    });
  let scopeResolver!: () => QuestionScopePort;
  const scopePort: QuestionScopePort = {
    binding: (...args) => scopeResolver().binding(...args),
    prepareQuestionDecision: (...args) => scopeResolver().prepareQuestionDecision(...args),
    rebaseQuestion: (...args) => scopeResolver().rebaseQuestion(...args),
  };
  try {
    runtime = await startDurableRuntime({ storagePath: join(dataDirectory, 'durable.sqlite'), lockPath: join(dataDirectory, 'durable.owner.lock'),
      models: options.models.models, settings: durableSettings(),
      guardHost: (mountedHost, harness) => {
        const domain = createWorkflowDomainServices(sessions, mountedHost);
        const withWorkflows = new Proxy(mountedHost, { get(target, key, receiver) { return key === 'designWorkflows' ? domain : Reflect.get(target, key, receiver); } });
        const guarded = cloudWorkerHost(withWorkflows, harness, sessions, options.models, options.sessions.options.workers);
        const supervise = gateWorkerSupervisor(createSupervisorPort(guarded), resolver);
        return new Proxy(guarded, { get(target, key, receiver) { return key === 'workers' ? { ...target.workers, supervise } : Reflect.get(target, key, receiver); } });
      },
      extensions: () => [...settings.settings.registry.resolve(settings.settings.registry.installed.map(entry => entry.manifest.name)), semantic.extension, fastCanvas.extension, briefAnchors.extension],
      conversationId: resolver, onError, onSessionFailed: options.onSessionFailed,
      receiptsReady: receipts => { receiptRuntime = receipts; },
      interactions({ harness, gate, host, scope }) {
        promptHarness = harness;
        snapshotGate = gate;
        scopeResolver = scope;
        const memory = createCloudMemoryServices({ store: sessions.store, authority, actor: serviceActor,
          knowledge: options.sessions.knowledge, experience: sessions.experience });
        // Preserve virtual ports (notably workers) supplied by the mounted host's proxy.
        hostResolver = () => new Proxy(host(), { get(target, key, receiver) {
          if (key === 'knowledge' || key === 'experience') return memory[key];
          return Reflect.get(target, key, receiver);
        } });
        conversations = new RuntimeConversations(harness, resolver, context => {
          const fence = captureSessionCommitFence(sessions, context);
          return guardedCommitContext(() => unwrapHost(commitAfterAwait(fence, () => undefined, { allowLocked: true })));
        });
        questionBridge = createDurableQuestionBridge(harness, resolver, context => {
          const fence = captureSessionCommitFence(sessions, context);
          return guardedCommitContext(() => unwrapHost(commitAfterAwait(fence, () => undefined, { allowLocked: true })));
        });
        questions = new SessionQuestionService(sessions.store, authority, gate,
          createQuestionConversationPort(questionBridge, context => captureSessionCommitFence(sessions, context)), scopePort,
          (context,input)=>bindHostHumanReviews(sessions,context,input));
        const delivery = new HostDeliveryService(authority, gate, createSessionDeliverySource({
          store: sessions.store, sessions, authority, artifacts: sessions.artifacts, actor: serviceActor,
          artifactService: { authorize: (context, ref) => host().artifacts.authorize(context, ref) },
        }), guardedCommitContext, context => {
          const runId = sessions.store.get<string>('durable_active_run', context.conversationId);
          const record = runId ? sessions.store.get<RunRecord>('run', runId) : undefined;
          if (!record) return { ok: false, error: { code: 'scope_forbidden', message: 'No accepted task scope is available for delivery.' } };
          if (record.projectId !== context.projectId || record.principalId !== context.principalId) return { ok: false, error: { code: 'unauthorized', message: 'Delivery task scope belongs to another principal or project.' } };
          const pendingLocal=localAgents(sessions).list(serviceActor(context),runId!).jobs.filter(job=>job.phase!=='terminal'||job.outcome==='unknown');
          if(pendingLocal.length)return {ok:false,error:{code:'evidence_missing',message:'Local worker outcomes remain unresolved. Query or cancel the existing jobs: '+pendingLocal.map(job=>job.jobId).join(', ')}};
          const unmetCriteria = designVerificationService(sessions).unmet(record);
          return unmetCriteria.length ? { ok: false, error: { code: 'evidence_missing', message: 'Design acceptance is unresolved. ' + JSON.stringify({ unmetCriteria }) } }
            : { ok: true, value: undefined };
        });
        const local = localAgents(sessions);
        local.configure(dataDirectory);
        const localRun = (context:HostContext, identity:import('@aimo/host-api').CallIdentity) => {
          const runId = requireHostRecord<string>(sessions.store,'durable_task_run',identity.taskId);
          const run = requireHostRecord<RunRecord>(sessions.store,'run',runId);
          if(run.principalId!==context.principalId || run.projectId!==context.projectId || run.run.conversationId!==context.conversationId)throw new Error('Task is outside conversation.');
          return run;
        };
        const localCommitCheck = (context:HostContext) => {
          const fence=captureSessionCommitFence(sessions,context);
          return () => { unwrapHost(commitAfterAwait(fence,()=>undefined)); };
        };
        return { localAgents: {
          async action(context,identity,input) { const check=localCommitCheck(context),run=localRun(context,identity); return {ok:true,value:await local.action(serviceActor(context),run.run.runId,{...input,requestId:identity.taskId+':'+identity.callId} as import('@aimo/contracts').LocalAgentAction,identity,check,context.signal)}; },
          async mcp(context,identity,input) { const check=localCommitCheck(context),run=localRun(context,identity); return {ok:true,value:input.action==='list' ? await local.mcpList(serviceActor(context),run.run.runId,identity,input.serverId,check,context.signal) : await local.mcpCall(serviceActor(context),run.run.runId,{serverId:input.serverId!,toolName:input.toolName!,arguments:input.arguments??{},requestId:identity.taskId+':'+identity.callId} as import('@aimo/contracts').ScopedMcpCall,identity,check,context.signal)}; },
        }, questions: { ask: (...args) => questions.ask(...args), answer: async (...args) => {
            const result = await questions.answerInGate(...args);
            if (result.ok) unwrapHost(await syncSnapshotDocuments(snapshot, conversations, sessions, args[0]));
            return result;
          } },
          delivery: { checkpoint: async (context, input, commit) => {
            const runId = sessions.store.require<string>('durable_active_run', context.conversationId);
            const record = sessions.store.require<RunRecord>('run', runId);
            if (record.projectId !== context.projectId || record.principalId !== context.principalId || record.run.phase === 'terminal') return { ok: false, error: { code: 'scope_forbidden', message: 'Checkpoint requires the current active task.' } };
            const deliveryId = createHash('sha256').update(JSON.stringify([context.projectId, context.conversationId, runId, input.batchId])).digest('hex');
            return delivery.checkpointInGate(context, input, deliveryId, commit);
          }, complete: async (...args) => {
            const result = await delivery.completeInGate(...args);
            if (result.ok) { await questionBridge.recoverPassive(args[0]); await receiptRuntime.recoverConversationInGate(args[0]); await syncCanvas?.(args[0]); }
            return result;
          } },
          environment: async context => {
            await refreshUnresolved(context);
            return { ok: true, value: await environment(context) };
          } };
      },
      async recoverInteractions(harness, storage) {
        workflowRuntime = new WorkflowTaskRuntime(harness, host, resolver);
        unbindWorkflows = workflowRuntime.bindProjections(state => host.designWorkflows!.project(state));
        await workflowRuntime.recover(state => host.designWorkflows!.project(state));
        metadata.recoverPending(await conversations.admissions());
        await new WorkflowRuns(sessions, undefined, workflowRuntime).reconcilePendingStarts();
        unbindTasks = await bindRuntimeTasks(harness, storage, {
          read: taskId => sessions.store.get<string>('durable_task_run', taskId),
          save: (taskId, runId) => sessions.store.put('durable_task_run', taskId, runId),
          requestRun(durableId, requestId) {
            const worker = /^worker:([1-9][0-9]*):/.exec(requestId);
            if (worker) return sessions.store.get<string>('durable_task_run', worker[1]!);
            const row = sessions.store.db.prepare('SELECT conversation_id FROM durable_conversations WHERE durable_id=?').get(durableId);
            if (!row) return undefined;
            const conversationId = String(row.conversation_id);
            const runId = requestId.startsWith('user:') ? sessions.store.get<{ runId: string }>('durable_run_request',
              JSON.stringify([conversationId, requestId.slice('user:'.length)]))?.runId
              : requestId.startsWith('receipt:') ? sessions.store.get<ExecutionRecord>('execution', /^receipt:(.+):[0-9]+$/.exec(requestId)?.[1] ?? '')?.submit.runId
              : sessions.store.get<string>('durable_active_run', conversationId);
            if (runId) sessions.store.put('durable_active_run', conversationId, runId);
            return runId;
          },
        });
        const cancellations = cancelledExecutionsByConversation(sessions.store);
        // The host is mounted, though startDurableRuntime has not returned yet.
        for (const record of sessions.store.all<ConversationRecord>('conversation')) {
          const row = sessions.store.db.prepare('SELECT 1 FROM durable_conversations WHERE conversation_id=?').get(record.summary.conversationId);
          if (!row) continue;
          const state = metadata.read(record.summary.conversationId);
          if (state.runtime !== 'durable-1' || state.frozen || !state.durableId) continue;
          // One damaged conversation must not stop the service: report it and recover the others.
          try {
            await conversations.ensureModelRoles(state.durableId, options.models);
            const context = await conversations.context(state.durableId);
            await migrateLegacySnapshot(sessions.store, conversations, context);
            await refreshUnresolved(context);
            const cancelled = cancellations.get(context.conversationId) ?? [];
            await conversations.cancellation(context, Object.fromEntries(cancelled.map(execution => [execution.submit.executionId, { cancelState: 'requested' as const }])));
            await questionBridge.recoverPassive(context);
            unwrapHost(await questions.recover(context));
          } catch (error) {
            onError(new Error(`Durable recovery skipped conversation ${record.summary.conversationId}: ${error instanceof Error ? error.message : String(error)}`));
          }
        }
      },
      onStop: context => questionBridge.recoverPassive(context),
      async onReceipt(context, executionId, receipt) {
        unwrapHost(await snapshot.mergeCreatedTargets(context, executionId, receipt));
        unwrapHost(await syncSnapshotDocuments(snapshot, conversations, sessions, context));
        await refreshObservers(executionId, context);
        const runId = sessions.store.get<ExecutionRecord>('execution', executionId)?.submit.runId;
        const workflow = runId && sessions.store.get<import('@aimo/host-api').WorkflowState>('design_workflow_task_projection', runId);
        if (workflow) host.designWorkflows?.project(workflow);
      },
      services: { sessions, snapshot, pairId: sessions.store.get<{ pairId: string }>('durable_pair', 'pair')?.pairId ?? randomUUID(),
        actor: serviceActor, tenantOfProject: projectId => projectId,
        runForTask(context, identity) {
          const runId = requireHostRecord<string>(sessions.store, 'durable_task_run', identity.taskId);
          const run = requireHostRecord<RunRecord>(sessions.store, 'run', runId);
          if (!run.durable || run.principalId !== context.principalId || run.projectId !== context.projectId || run.run.conversationId !== context.conversationId) throw new Error('Durable task is not bound to an authorized web run.');
          return runId;
        },
        code: async (context, path) => {
          const env = await environment(context);
          return readRuntimeCode(env, path);
        },
        cancelChanged: (context, states) => conversations.cancellation(context, states),
        admissionOpen: context => conversations.accepting(context),
        scopeChanged: async context => { unwrapHost(await syncSnapshotDocuments(snapshot, conversations, sessions, context)); },
        approvalMode: context => (sessions.project(serviceActor(context), context.projectId), sessions.store.require<import('@aimo/contracts').Project>('project', context.projectId).settings?.approvalMode ?? (process.env.AIMO_DEFAULT_APPROVAL_MODE === 'yolo' ? 'yolo' : 'ask')),
        createdTarget: (context, targetRef) => sessions.store.get<{ targets: { targetRef: string }[] }>('aimo.created_targets', conversationKey(context))?.targets.some(target => target.targetRef === targetRef) ?? false,
        scopeDecisionAuthorized: () => false, onError,
      },
    });
    const mounted = runtime;
    fastCanvas.start();
    briefAnchors.start();
    ifcSuggestions(options.sessions).configure({ semantic: semantic.schedule(mounted.harness) });
    unsubscribeLedger = mounted.services.ledger.subscribeChanges(executionId => { void refreshObservers(executionId).catch(onError); });
    const observeRunStart = async (context: HostContext, durableId: string, runId: string) => {
      const profile = await composition.profile(durableId);
      const fence = captureSessionCommitFence(sessions, context);
      const commitContext = guardedCommitContext(() => unwrapHost(commitAfterAwait(fence, () => undefined, { allowLocked: true })));
      for (const entry of settings.settings.registry.installed) {
        if (profile.extensions.includes(entry.manifest.name)) await entry.onRunStart?.(mounted.harness, durableConversationId(durableId), runId, commitContext);
      }
    };
    const runs = new DurableRuns(sessions, mounted, observeRunStart, options.sessions, () => durableWorkerCatalog(options.models), boundedAdmission);
    canvasRuns = runs;
    const events = new ProjectionEventStore(sessions.store);
    const ensureProjector = async (logicalId: string, durableId: string) => {
      let projector = projectors.get(logicalId);
      if (!projector) {
        projector = new DurableProjector(logicalId, conversations.projection(durableId), events, {
          event: event => mapProjectionRun(sessions.store, logicalId, event),
          runtime: () => ({ conversationId: logicalId, runtime: 'durable-1', frozen: metadata.read(logicalId).frozen }),
          snapshot: document => ({ snapshotId: String(document.snapshotId), contentHash: String(document.contentHash),
            changes: document.changes as { added: string[]; removed: string[]; replaced: string[] } ?? { added: [], removed: [], replaced: [] } }),
          questions: (document, eventId, at) => runs.questionEvents(logicalId, document, eventId, at),
          statusEvents: (status, eventId, at) => runs.statusEvents(logicalId, status, eventId, at),
          entry: (entry, at) => {
            // Metrics are observation only; a malformed entry must never stall the conversation's projection.
            try { runs.observeEntry(logicalId, entry); } catch { /* the run keeps its previous metrics */ }
            return runs.deliveryEvents(logicalId, entry, at);
          },
        }, Date.now, onError);
        projectors.set(logicalId, projector);
        await projector.start();
      }
      await projector.wake();
    };
    syncCanvas = context => ensureProjector(context.conversationId, metadata.read(context.conversationId).durableId!);
    const composition = new ConversationAdmission({ harness: mounted.harness,
      writeContext: () => guardedCommitContext(activeCommitCheck()),
      composition: new ConversationComposition(settings.settings.registry, () => settings.settings.defaultProfile),
      agent: options.models.parent,
      initialize: input => async (tx, id) => {
        const unresolved = unwrapHost(await snapshot.updateUnresolved(input.context));
        await conversations.initialize({ ...input, unresolved, scope: scopeView(sessions, input.context), parent: options.models.parent, modelRoles: Object.fromEntries(Object.values(options.models.roles).map(({ role, provider, id, configRevision }) => [role, { role, provider, id, configRevision }])),
          skillBundle: publishedSkillBundle(sessions.bundle) })(tx, id);
      },
    });
    const gatedComposition = await gatedMemoryProfiles(composition, settings.settings.registry.installed.map(entry => entry.manifest),
      gates, options.gateInputs, () => settings.settings.defaultProfile);
    sessions.devices.durableSettlement = record => {
      if (mounted.services.ledger.byExecutionId(record.submit.executionId)) {
        if (!sessions.store.db.isTransaction) throw new Error('Durable settlement requires the gateway result transaction.');
        mounted.recordGatewaySettlement(record);
      }
    };
    for (const row of sessions.store.db.prepare("SELECT conversation_id,durable_id FROM durable_conversations WHERE runtime='durable-1' AND durable_id IS NOT NULL").all()) {
      await ensureProjector(String(row.conversation_id), String(row.durable_id));
    }
    for (const record of sessions.store.all<RunRecord>('run')) {
      if (!record.durable || record.run.phase === 'terminal') continue;
      try {
        const state = metadata.read(record.run.conversationId);
        if (state.frozen || !state.durableId) continue;
        await observeRunStart({ tenant: record.projectId, projectId: record.projectId, principalId: record.principalId,
          conversationId: record.run.conversationId }, state.durableId, record.run.runId);
      }
      catch (error) { onError(error); }
    }
    await mounted.services.progress.start();
    let closing: Promise<void> | undefined;
    return { workerModels: () => durableWorkerCatalog(options.models), runtime: mounted, workflows: workflowRuntime, composition: gatedComposition, workers: cloudWorkerProjection(mounted.harness, resolver), modelHealth: () => options.models.health, defaultProfile: () => settings.settings.defaultProfile,
      advisory: createAdvisoryHttpPort(mounted, sessions),
      snapshot, snapshotRefresh: (context, input) => mounted.host.snapshot.refresh(context, input),
      cutover: {
        abortLegacyRun: (runId, reason) => options.sessions.abortLegacyRun(runId, reason),
        closeLegacyQuestions: (conversationId, status) => options.sessions.closeLegacyQuestions(conversationId, status),
      },
      runtimeStart: {
        async start(context, durableId, input) {
          await ensureProjector(context.conversationId, durableId);
          const receipt = await runs.start(context, durableId, input);
          await ensureProjector(context.conversationId, durableId);
          return receipt;
        },
        async read(context, durableId) { await ensureProjector(context.conversationId, durableId); return runs.read(context); },
        async stop(context, durableId) { await runs.stop(context); await ensureProjector(context.conversationId, durableId); }, answer: (...args) => runs.answer(...args), cancelExecution: (...args) => runs.cancelExecution(...args),
      },
      close() { return closing ??= (async () => {
        fastCanvas.close(); briefAnchors.close();
        unsubscribeLedger?.(); unbindWorkflows?.();
        localAgents(sessions).close();
        sessions.devices.close();
        settings.close();
        await draining;
        await Promise.all([...projectors.values()].map(projector => projector.stop()));
        try { await mounted.close(); }
        finally { unbindTasks?.(); sessions.devices.durableSettlement = undefined; await runner?.close?.(); }
      })(); },
    };
  } catch (error) {
    fastCanvas.close(); briefAnchors.close();
    unsubscribeLedger?.(); unbindWorkflows?.();
    localAgents(sessions).close();
    sessions.devices.close();
    settings.close();
    await draining;
    await Promise.all([...projectors.values()].map(projector => projector.stop()));
    try { await runtime?.close(); }
    finally { unbindTasks?.(); sessions.devices.durableSettlement = undefined; await runner?.close?.(); }
    throw error;
  }
}

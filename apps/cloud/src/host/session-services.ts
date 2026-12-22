// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
import type { ConversationSnapshotService } from './snapshot-service.js';
import type { HostApi, HostContext, HostEnvironment, CallIdentity, ExecutionReceipt } from '@aimo/host-api';
import { SessionHostAuthority } from './authorization.js';
import { ConversationGate } from './conversation-gate.js';
import { ExecutionIdentityLedger, type OutboxClaim, type OutboxItem } from './execution-identity.js';
import { ExecutionLinkReconciler, type DurableLinkBridge } from './link-reconciler.js';
import { CachedHostTargets } from './cached-targets.js';
import { SessionScopeService } from './scope-service.js';
import { HostAdmissionService } from './admission-service.js';
import { HostExecutionService } from './execution-service.js';
import { HostArtifactService } from './artifact-service.js';
import { createLedgerExecution } from './ledger-execution.js';
import { createHostServices } from './host-services.js';
import { createSettlementWait } from './execution-notifications.js';
import { HostOutboxWorker } from './outbox-worker.js';
import type { ExecutionRecord } from '../records.js';
import { targetIncarnation } from './target-refs.js';
import { executionReceipt } from './execution-receipt.js';
import { HostProgressService } from './progress-service.js';
import { readProgress } from './progress-state.js';
import { ProjectionEventStore } from '../durable/projector-store.js';
import { canonicalJson, type Artifact } from '@aimo/contracts';
import type { ExecuteInput } from '@aimo/host-api';
import { affectedScopePermits, opaqueInstanceTargetsMatch, resolveAffectedTargets, stableAddress, type AffectedTarget } from './affected-targets.js';
import { saveDestinationsMatch, type SaveDestination } from './save-destinations.js';
import { captureCommitFence, commitAfterAwait, registerCommitAuthority, registerConversationGate, sharedConversationGate, type CommitFence } from './commit-after-await.js';

export interface SessionHostOptions<TEnvironment extends HostEnvironment> {
  sessions: CloudServices;
  snapshot: ConversationSnapshotService;
  durable: DurableLinkBridge;
  pairId: string;
  actor(context: HostContext): Actor;
  tenantOfProject(projectId: string): string | undefined;
  runForTask(context: HostContext, identity: CallIdentity): string;
  code(context: HostContext, path: string): Promise<string>;
  approvalMode(context: HostContext): 'ask' | 'yolo';
  createdTarget(context: HostContext, targetRef: string): boolean;
  scopeDecisionAuthorized(context: HostContext, input: { proposalId: string; expectedRevision: number; decision: 'accepted' | 'rejected' }): boolean;
  interactions: Pick<HostApi<TEnvironment>, 'questions' | 'delivery' | 'environment' | 'localAgents'>;
  deliverReceipt(item: OutboxClaim): Promise<void>;
  onError(error: unknown): void;
  gate?: ConversationGate;
  cancelChanged?(context: HostContext, states: import('@aimo/host-api').ExecutionCancelResult): Promise<void>;
  scopeChanged?(context: HostContext): Promise<void>;
  admissionOpen?(context: HostContext): Promise<boolean>;
}

export function createSessionHostServices<TEnvironment extends HostEnvironment>(options: SessionHostOptions<TEnvironment>) {
  const { sessions, snapshot } = options;
  const store = sessions.store;
  const authority = new SessionHostAuthority(sessions, sessions.auth, options.actor, options.tenantOfProject);
  const gate = options.gate ?? sharedConversationGate(store);
  registerConversationGate(store, gate);
  registerCommitAuthority(store, authority);
  const ledger = new ExecutionIdentityLedger(store, options.pairId);
  const links = new ExecutionLinkReconciler(ledger, options.durable, options.onError);
  const targets = new CachedHostTargets(snapshot, sessions.devices);
  const scope = new SessionScopeService(sessions, store, authority, gate, options.actor,
    async (context, ref) => {
      const observed = await snapshot.observedTargets(context);
      if (!observed.ok) return observed;
      const target = observed.value.find(target => target.targetRef === ref);
      if (!target) return { ok: false as const, error: { code: 'target_unknown' as const, message: 'Target is not observed in this conversation.' } };
      const cached = sessions.devices.observed(target.deviceId);
      const exact = cached.targets.targets.find(entry => entry.availability === 'Ready' && targetIncarnation(entry.target) === target.incarnation);
      return exact ? { ok: true as const, value: exact.target } : { ok: false as const, error: { code: 'target_unknown' as const, message: 'The observed target is no longer installed.' } };
    }, options.approvalMode, options.createdTarget, options.scopeDecisionAuthorized);
  const executions = new HostExecutionService(store, ledger, authority, sessions, sessions.devices, options.actor, Date.now, async id => await options.durable.receiptCommitted?.(id) ?? false, createSettlementWait(store), async (context, ref) => {
    const targets = await snapshot.observedTargets(context);
    const target = targets.ok ? targets.value.find(target => target.targetRef === ref) : undefined;
    return !!target && authority.device(context, target.deviceId).ok;
  });
  const artifacts = new HostArtifactService(sessions.artifacts, authority, options.actor, store, (context, executionId) => {
    const record = store.get<ExecutionRecord>('execution', executionId);
    return record && authority.execution(context, record).ok ? record.submit.runId : undefined;
  });
  const admission = new HostAdmissionService(authority, gate, ledger, links, {
    admissionOpen: options.admissionOpen,
    discovery: target => sessions.devices.observed(target.deviceId),
    workingSet: context => sessions.getWorkingSet(options.actor(context), context.conversationId),
    commitIntent: (context, intent) => options.durable.commitIntent(context, intent),
    target: (context, ref, write) => targets.resolve(context, ref, write), scope: context => scope.read(context), code: options.code,
    scopeCurrent: context => scope.readCurrent(context),
    receipt: async (context, receiptId, targetRef, incarnation) => {
      const notification = store.get<OutboxItem>('notification_outbox', receiptId);
      if (!notification) return undefined;
      const execution = await executions.get(context, notification.executionId);
      const receipt = notification.payload as unknown as ExecutionReceipt;
      return execution.ok && execution.value.targetRef === targetRef && execution.value.incarnation === incarnation
        && receipt.receiptId === receiptId ? receipt : undefined;
    },
    createExecution: (context, intent, target, source) => createLedgerExecution(store, sessions.artifacts,
      options.runForTask(context, intent.identity), context, intent, target, source),
  });
  const progressEvents = new ProjectionEventStore(store);
  const progress = new HostProgressService(progressEvents, {
    async read(context, executionId) {
      const execution = await executions.get(context, executionId);
      if (!execution.ok) return execution;
      const link = ledger.byExecutionId(executionId);
      if (!link) return { ok: false, error: { code: 'execution_unknown', message: `Execution link missing for ${executionId}` } };
      return { ok: true, value: { executionId, context, admittedAt: link.createdAt, progress: execution.value.progress, settlementRevision: execution.value.settlementRevision } };
    },
    async running() {
      const active = [];
      for (const link of ledger.links()) {
        const record = store.get<ExecutionRecord>('execution', link.executionId);
        // A settled execution whose settlement is already in its recorded progress has nothing more to report.
        if (record?.result && ['terminal', 'suppressed'].includes(record.snapshot.dispatchState)
          && readProgress(progressEvents.db, link.executionId)?.settlementRevision === record.snapshot.revision) continue;
        const run = store.get<{ principalId: string }>('run', record?.submit.runId ?? '');
        if (!run) continue;
        const context = { ...link.identity, principalId: run.principalId };
        const execution = await executions.get(context, link.executionId);
        if (execution.ok) active.push({ executionId: link.executionId, context, admittedAt: link.createdAt, progress: execution.value.progress, settlementRevision: execution.value.settlementRevision });
      }
      return active;
    },
  }, { onError: options.onError, fence: context => captureCommitFence(context, authority, gate, () => scope.readCurrent(context)) });
  const executionApi = Object.create(executions) as HostApi['executions'];
  executionApi.cancel = async (...args) => {
    const result = await executions.cancel(...args);
    if (result.ok) await options.cancelChanged?.(args[0], result.value);
    return result;
  };
  executionApi.status = (context, ids) => progress.status(context, ids);
  const scopeApi = Object.create(scope) as HostApi['scope'];
  scopeApi.propose = async (...args) => { const result = await scope.propose(...args); if (result.ok) await options.scopeChanged?.(args[0]); return result; };
  scopeApi.apply = async (...args) => { const result = await scope.apply(...args); if (result.ok) await options.scopeChanged?.(args[0]); return result; };
  const host = createHostServices({ admission, executions: executionApi, artifacts, snapshot, scope: scopeApi, progress,
    localAgents: options.interactions.localAgents, questions: options.interactions.questions, delivery: options.interactions.delivery, environment: options.interactions.environment,
  }, authority, gate);
  const dispatchFences = new WeakMap<ExecutionRecord, CommitFence>();
  const outboxes = new HostOutboxWorker(store, ledger, sessions.devices, {
    async withDispatchGate(record, work) {
      const link = ledger.byExecutionId(record.submit.executionId);
      const run = store.get<{ principalId: string }>('run', record.submit.runId);
      if (!link || !run) return;
      await gate.run({ ...link.identity, principalId: run.principalId }, work);
    },
    async authorizeDispatch(record) {
      const link = ledger.byExecutionId(record.submit.executionId);
      if (!link) return false;
      const run = store.get<{ principalId: string }>('run', record.submit.runId);
      if (!run) return false;
      const context = { tenant: link.identity.tenant, projectId: link.identity.projectId, conversationId: link.identity.conversationId, principalId: run.principalId };
      dispatchFences.set(record, captureCommitFence(context, authority, gate, () => scope.readCurrent(context)));
      if (!authority.execution(context, record).ok) return false;
      const binding = store.get<{ targetRef: string; affectedTargets?: AffectedTarget[]; saveDestinations?: SaveDestination[] }>('host_execution_target', record.submit.executionId);
      if (!binding?.affectedTargets?.length) return false;
      const target = await targets.resolve(context, binding.targetRef, false);
      if (!target.ok) return false;
      const accepted = await scope.read(context);
      if (!accepted.ok) return false;
      const call = { ...record.submit.operationOrCode,
        ...(record.submit.operationOrCode.kind === 'operation' && record.submit.managedOutput ? { managedOutput: record.submit.managedOutput } : {}) };
      const effects = await resolveAffectedTargets(context, { targetRef: binding.targetRef, call } as unknown as ExecuteInput,
        target.value, accepted.value, authority, {
          target: (context, ref, write) => targets.resolve(context, ref, write),
          discovery: target => sessions.devices.observed(target.deviceId),
          workingSet: context => sessions.getWorkingSet(options.actor(context), context.conversationId),
        });
      // Bindings recorded before generations were archived may still carry generationBasis; it is not part of identity.
      const recorded = binding.affectedTargets.map(({ generationBasis: _generationBasis, ...effect }: AffectedTarget & { generationBasis?: number }) => effect);
      if (!effects.ok || canonicalJson(effects.value.affectedTargets) !== canonicalJson(recorded)
        || canonicalJson(effects.value.saveDestinations) !== canonicalJson(binding.saveDestinations ?? [])
        || canonicalJson(stableAddress(effects.value.target)) !== canonicalJson(stableAddress(record.submit.target))) return false;
      const finalScope = await scope.read(context);
      return finalScope.ok && affectedScopePermits(finalScope.value, binding.affectedTargets)
        && saveDestinationsMatch(binding.saveDestinations ?? [], target.value.target, sessions.devices.observed(target.value.target.deviceId), binding.affectedTargets)
        && opaqueInstanceTargetsMatch({ call: record.submit.operationOrCode } as unknown as Pick<ExecuteInput, 'call'>,
          target.value.target, sessions.devices.observed(target.value.target.deviceId), binding.affectedTargets, target.value.catalog)
        && binding.affectedTargets.every(effect => authority.device(context, effect.target.deviceId).ok) && authority.execution(context, record).ok;
    },
    revalidateDispatch(record) {
      const binding = store.get<{ affectedTargets?: AffectedTarget[]; saveDestinations?: SaveDestination[] }>('host_execution_target', record.submit.executionId);
      if (!binding?.affectedTargets?.length) return false;
      // Targets come from the device observation; the catalog must be the instance's, as in authorizeDispatch —
      // an untargeted discovery leaves only Router operations at device level.
      const observed = sessions.devices.observed(record.submit.target.deviceId);
      const fence = dispatchFences.get(record);
      if (!fence || !commitAfterAwait(fence, () => undefined, { affected: binding.affectedTargets }).ok) return false;
      return binding.affectedTargets.every(effect => authority.device(fence.context, effect.target.deviceId).ok)
        && authority.execution(fence.context, record).ok
        && saveDestinationsMatch(binding.saveDestinations ?? [], record.submit.target, observed, binding.affectedTargets)
        && opaqueInstanceTargetsMatch({ call: record.submit.operationOrCode } as unknown as Pick<ExecuteInput, 'call'>,
          record.submit.target, observed, binding.affectedTargets, sessions.devices.observed(record.submit.target.deviceId, record.submit.target).capabilities);
    },
    settlement(record) {
      if (!record.result || !['terminal', 'suppressed'].includes(record.snapshot.dispatchState)) return undefined;
      const metadata = store.get<Pick<ExecutionReceipt, 'generation' | 'createdTargets'>>('host_execution_receipt_metadata', record.submit.executionId);
      const binding = store.get<{ incarnation: string }>('host_execution_target', record.submit.executionId);
      if (!binding) return undefined;
      const receipt = executionReceipt(record.submit.executionId, binding.incarnation, { ...record.result, snapshot: record.snapshot }, metadata,
        ref => store.get<Artifact>('artifact', `${ref.artifactId}:${ref.version}`)?.name);
      if (!receipt) return undefined;
      return { revision: record.snapshot.revision, receipt: JSON.parse(JSON.stringify(receipt)) as OutboxClaim['payload'] };
    }, async deliverReceipt(item) {
      await options.deliverReceipt(item);
      if (!await options.durable.receiptCommitted?.(item.id)) throw new Error('Durable receipt is not committed; notification remains pending.');
    },
  }, options.onError);
  return { host, gate, ledger, links, outboxes, authority, scope, executions, artifacts, progress,
    recordGatewaySettlement(record: ExecutionRecord): void {
      if (ledger.byExecutionId(record.submit.executionId) !== undefined) {
        outboxes.recordSettlement(record);
        // The gateway publishes execution.updated after this hook in the same transaction.
        // That committed event wakes settlement listeners with a valid ProductEvent payload.
      }
    },
    async start() { await links.start(); await outboxes.start(); },
    async close() { try { await progress.stop(); await outboxes.close(); } finally { await links.close(); } },
  };
}

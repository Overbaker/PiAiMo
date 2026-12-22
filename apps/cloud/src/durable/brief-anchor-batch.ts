// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT, RuntimeStatus, defineDoc, defineExtension, durableConversationId, guardedCommitContext, type DurableModels, type EntryId, type JsonObject, type TaskId, type Tx, type ConversationId } from '@aimo/durable-host';
import { createWorkerBatchTasks, workerLimits, type WorkerBatchAnswer, type WorkerBatchInput, type WorkerBatchJobInput, type WorkerBatchSpec } from '@aimo/ext-aimo-workers';
import { ReviewObligationsDoc } from '@aimo/ext-aimo-advisory-sidecar';
import { canonicalJson, type ArtifactRef, type RunIntent } from '@aimo/contracts';
import { nextStatus, type HostContext } from '@aimo/host-api';
import type { AiMoSessionService } from '../sessions.js';
import type { RunRecord } from '../records.js';
import { BRIEF_ANCHOR_CANDIDATES, hashWorkerBatchContract, briefAnchorCandidateKey, briefAnchorBatchEnabled, briefAnchorBatchSpecs, briefAnchorBatchPrompt, checkBriefAnchorCandidate, validateBriefAnchorBatch, publishBriefAnchorBatch, type BriefAnchorCandidate } from '../brief-anchor-batch.js';
import { captureSessionCommitFence, commitAfterAwait } from '../host/commit-after-await.js';
import { unwrapHost } from './conversations.js';
import { serviceActor } from './snapshot-adapter.js';
import { selectedWorkerRole } from './worker-models.js';
import { remainingLocalDeadline } from './delivery-policy.js';
import type { CloudExecutionRuntime } from './runs.js';
import type { PreparedRunInput } from './run-inputs.js';

const Jobs = defineDoc<{ requests: Record<string, { taskId: number; runId: string; delivered?: boolean; entryId?: number; deliveryId?: string }> }>({ checkpointWhen: () => false, kind: 'aimo.brief_anchor_batch_jobs', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ requests: {} }) });
const Deliveries = defineDoc<{ deliveries: Record<string, { deliveryId: string; entryId: EntryId }> }>({ checkpointWhen: () => false, kind: 'aimo.deliveries', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ deliveries: {} }) });
const json = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value));

export function briefAnchorBatchRuntime(service: AiMoSessionService, models: DurableModels, mounted: () => CloudExecutionRuntime,
  resolve: (id: string) => ReturnType<typeof durableConversationId>, options: { fixture?: boolean; onError?: (error: unknown) => void } = {}) {
  let ready!: () => void;
  const mountedReady = new Promise<void>(resolveReady => { ready = resolveReady; });
  const guarded = (context: HostContext) => {
    const fence = captureSessionCommitFence(service.services, context);
    return guardedCommitContext(() => unwrapHost(commitAfterAwait(fence, () => undefined, { allowLocked: true })));
  };
  const candidateFor = (conversationId: string, requestId: string) => service.store.get<BriefAnchorCandidate>(BRIEF_ANCHOR_CANDIDATES, briefAnchorCandidateKey(conversationId, requestId.replace(/^user:/, '')));
  const assertActive = (input: WorkerBatchInput | WorkerBatchJobInput, signal?: AbortSignal, requireAreaBinding = true) => {
    signal?.throwIfAborted();
    unwrapHost(mounted().services.authority.authorize({ ...input.identity, signal }));
    service.project(serviceActor(input.identity), input.identity.projectId);
    const run = service.store.require<RunRecord>('run', input.run), candidate = candidateFor(input.identity.conversationId, input.requestId);
    if (!candidate || candidate.runId !== input.run || candidate.principalId !== input.identity.principalId || candidate.projectId !== input.identity.projectId || candidate.conversationId !== input.identity.conversationId
      || run.run.phase === 'terminal' || run.run.cancelSummary.requested || !run.durable || run.principalId !== input.identity.principalId || run.projectId !== input.identity.projectId || run.run.conversationId !== input.identity.conversationId
      || service.store.get('durable_active_run', input.identity.conversationId) !== input.run || run.run.frozenInput.clientRequestId !== candidate.clientRequestId
      || canonicalJson(run.run.frozenInput.inputArtifactRefs) !== canonicalJson([candidate.source]) || run.run.frozenInput.boardId !== candidate.boardId) throw new Error('brief_batch_not_active');
    const area = checkBriefAnchorCandidate(service, candidate);
    if (requireAreaBinding && !area.runRefs.includes(input.run)) throw new Error('brief_batch_area_unbound');
    const deadline = Date.parse(remainingLocalDeadline(run.run));
    if (deadline !== input.deadline || deadline <= Date.now()) throw new Error('brief_batch_deadline_changed');
    const roleName = selectedWorkerRole(models, 'workerFast', run.run.frozenInput.workerConfig), role = roleName && models.roles[roleName];
    if (!role || !models.health[roleName!]?.available || canonicalJson({ role: roleName, provider: role.provider, id: role.id, configRevision: role.configRevision, model: role.model, ...(role.thinkingLevel ? { thinkingLevel: role.thinkingLevel } : {}), ...(role.providerRouting ? { providerRouting: role.providerRouting } : {}) }) !== canonicalJson(input.model)) throw new Error('brief_batch_configuration_changed');
    const frozen = briefAnchorBatchSpecs(candidate);
    if ('batches' in input ? canonicalJson(frozen) !== canonicalJson(input.batches) : !frozen.some(spec => canonicalJson(spec) === canonicalJson({ id: input.id, purpose: input.purpose, stageIds: input.stageIds, contractHash: input.contractHash, payload: input.payload }))) throw new Error('brief_batch_contract_changed');
    return { candidate, run };
  };
  const authorFor = (input: WorkerBatchInput) => ({ kind: 'agent' as const, runId: input.run, toolCallId: `worker-batch:${input.supervisorId}:${input.id}`, at: service.store.require<RunRecord>('run', input.run).run.acceptedAt });
  const specFor = (input: WorkerBatchInput): WorkerBatchSpec => ({ id: input.id, purpose: input.purpose, stageIds: input.stageIds, contractHash: input.contractHash, payload: input.payload });
  const tasks = createWorkerBatchTasks({
    hashContract: hashWorkerBatchContract,
    get waitForCapacity() { return mounted().host.workers?.waitForCapacity; },
    journalCommit: work => mounted().harness.commit(work, BACKGROUND_CONTEXT),
    async completed(input) {
      const runtime = mounted(), id = resolve(input.identity.conversationId);
      const job = (await runtime.harness.snapshot(Jobs, id, BACKGROUND_CONTEXT))?.requests[input.requestId];
      if (!job?.delivered || !job.entryId || !job.deliveryId || job.runId !== input.run) return false;
      const task = await runtime.storage.task(job.taskId as TaskId, BACKGROUND_CONTEXT);
      const entry = (await runtime.storage.entry(id, job.entryId as EntryId, BACKGROUND_CONTEXT))?.entry;
      const value = entry?.data;
      const data = value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
      return task?.kind === 'aimo.worker_batch_job' && Number(task.conversationId) === Number(id) && canonicalJson(task.input) === canonicalJson(input)
        && entry?.kind === 'aimo.delivery' && data?.runId === input.run && data?.requestId === input.requestId && data?.taskId === job.taskId && data?.deliveryId === job.deliveryId;
    },
    limits: workerLimits(service.options.workers?.limits, service.options.workers?.handoffIntegrityAccepted),
    async active(input) {
      await mountedReady;
      try {
        // Producer binds the accepted run to its area immediately after schedule returns.
        for (let until = Date.now() + 2000;;) {
          const { candidate } = assertActive(input, undefined, false);
          if (checkBriefAnchorCandidate(service, candidate).runRefs.includes(input.run)) break;
          if (Date.now() >= until) return false;
          await new Promise(resolveWait => setTimeout(resolveWait, 10));
        }
        assertActive(input);
        const status = await mounted().harness.snapshot(RuntimeStatus, resolve(input.identity.conversationId), BACKGROUND_CONTEXT);
        return status?.state === 'answering' && status.stopRevision === input.stopRevision;
      } catch { return false; }
    },
    async generate(input, signal, effectiveDeadline): Promise<WorkerBatchAnswer> {
      assertActive(input, signal);
      const model = models.models.getModel(input.model.provider, input.model.id);
      if (!model || !await models.models.checkAuth(input.model.provider, { signal })) throw new Error('brief_batch_model_unavailable');
      assertActive(input, signal);
      if (effectiveDeadline <= Date.now()) throw new Error('brief_batch_model_deadline_expired');
      const prompt = briefAnchorBatchPrompt(specFor(input), authorFor(input));
      const answer = await models.models.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: prompt.user, timestamp: Date.now() }], tools: [] },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, effectiveDeadline - Date.now()))]), reasoning: input.model.thinkingLevel === 'off' ? undefined : input.model.thinkingLevel ?? 'low', maxTokens: 16384, maxRetries: 0, transport: 'sse',
          ...(input.model.providerRouting ? { onPayload: (payload: unknown) => {
            if (input.model.provider !== 'openrouter' || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('brief_batch_provider_routing_invalid');
            const body = payload as Record<string, unknown>, prior = body.provider;
            if (prior !== undefined && (!prior || typeof prior !== 'object' || Array.isArray(prior))) throw new Error('brief_batch_provider_routing_invalid');
            return { ...body, provider: { ...prior as Record<string, unknown> | undefined, sort: 'latency' } };
          } } : {}) });
      return { raw: json(answer), text: answer.stopReason === 'stop' ? answer.content.filter(part => part.type === 'text').map(part => part.type === 'text' ? part.text : '').join('\n') : '', usage: json(answer.usage), physicallySettled: ['stop', 'length', 'toolUse'].includes(answer.stopReason) };
    },
    validate(input, answer) {
      const { candidate } = assertActive(input);
      return { texts: validateBriefAnchorBatch(service, candidate, specFor(input), answer.text, authorFor(input)) };
    },
    async publish(input, validated, receipt, signal) {
      const runtime = mounted();
      const child = await runtime.storage.conversation(receipt.conversationId as ConversationId, BACKGROUND_CONTEXT);
      const task = await runtime.storage.task(receipt.taskId as TaskId, BACKGROUND_CONTEXT);
      const entry = (await runtime.storage.entry(receipt.conversationId as ConversationId, receipt.entryId as EntryId, BACKGROUND_CONTEXT))?.entry;
      const value = entry?.data;
      const data = value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
      if (child?.owner?.taskId !== receipt.taskId || Number(child.owner.conversationId) !== input.parentId || task?.kind !== 'aimo.worker_batch' || Number(task.owner) !== input.supervisorId || canonicalJson(task.input) !== canonicalJson(input)
        || entry?.kind !== 'aimo.worker_batch_model' || data?.runId !== input.run || data?.requestId !== input.requestId || data?.taskId !== String(receipt.taskId) || data?.contractHash !== input.contractHash) throw new Error('brief_batch_receipt_identity');
      const status = await runtime.harness.snapshot(RuntimeStatus, resolve(input.identity.conversationId), BACKGROUND_CONTEXT);
      if (status?.state !== 'answering' || status.stopRevision !== input.stopRevision) throw new Error('brief_batch_stopped_before_publication');
      // This last Durable observation precedes the synchronous Cloud transaction; it is not a cross-store CAS.
      const { candidate } = assertActive(input, signal);
      return publishBriefAnchorBatch(service, candidate, specFor(input), validated.texts as string[], authorFor(input), () => {
        assertActive(input, signal);
        // Publication proof ties real task-owned model receipt to this Cloud atomic effect.
        if (!Number.isSafeInteger(receipt.taskId) || !Number.isSafeInteger(receipt.entryId) || !Number.isSafeInteger(receipt.conversationId)) throw new Error('brief_batch_receipt_missing');
      }, receipt);
    },
    async complete(input, outputs, call, signal) {
      assertActive(input, signal);
      const runtime = mounted(), id = resolve(input.identity.conversationId);
      if ((await runtime.harness.snapshot(Jobs, id, BACKGROUND_CONTEXT))?.requests[input.requestId]?.delivered) return;
      const refs = outputs.flatMap(output => output.artifactRefs as unknown as ArtifactRef[]);
      const summary = `deliverable: cards\nexpected: ${refs.length}\n\nBrief constraint drafts await human confirmation.`;
      const deliverables = refs.map(artifactRef => { const artifact = service.artifacts.get(artifactRef); return { kind: 'file' as const, artifactRef, evidence: { sha256: artifact.contentHash, size: artifact.size } }; });
      const result = await runtime.host.delivery.complete({ ...input.identity, signal }, { summary, deliverables }, async (delivery, commitContext) => {
        await call.commit(async (tx: Tx) => {
          const jobs = await tx.doc(Jobs, id), job = jobs.requests[input.requestId];
          if (!job || job.taskId !== Number(call.taskId) || job.runId !== input.run) throw new Error('brief_batch_job_missing');
          if (job.delivered) return;
          if (Object.values((await tx.doc(ReviewObligationsDoc, id)).obligations).some(obligation => obligation.required)) throw new Error('brief_batch_required_reviews');
          const status = await tx.doc(RuntimeStatus, id);
          if (status.state !== 'answering' || status.runningExecutions !== 0 || status.stopRevision !== input.stopRevision) throw new Error('brief_batch_delivery_not_active');
          const entry = await tx.appendEntry(id, { kind: 'aimo.delivery', data: json({ ...delivery, summary, deliverables, runId: input.run, requestId: input.requestId, taskId: Number(call.taskId) }) });
          (await tx.doc(Deliveries, id)).deliveries[delivery.deliveryId] = { deliveryId: delivery.deliveryId, entryId: entry.id };
          status.state = nextStatus(status.state, 'delivery_committed'); status.revision++; job.delivered = true; job.entryId = Number(entry.id); job.deliveryId = delivery.deliveryId;
        }, commitContext ?? guarded(input.identity));
      });
      unwrapHost(result);
    },
    async failed(input, reason) {
      // Never acquire the conversation gate from a task handler: stop() holds that
      // gate while awaiting this handler. Failure bookkeeping is instead conditional
      // on the exact run/job/stop revision in one independent Durable transaction.
      const runtime = mounted(), id = resolve(input.identity.conversationId);
      await runtime.harness.commit(async tx => {
        const job = (await tx.doc(Jobs, id)).requests[input.requestId];
        if (!job || job.runId !== input.run || job.delivered) return;
        const task = await tx.task(job.taskId as TaskId);
        if (task?.kind !== 'aimo.worker_batch_job' || canonicalJson(task.input) !== canonicalJson(input)) return;
        const status = await tx.doc(RuntimeStatus, id);
        if (status.stopRevision !== input.stopRevision || status.state !== 'answering'
          || service.store.get('durable_active_run', input.identity.conversationId) !== input.run) return;
        status.error = reason; status.revision++;
        const next = nextStatus(status.state, 'provider_failed');
        if (status.state !== next) { status.state = next; status.revision++; }
      }, BACKGROUND_CONTEXT);
    },
  });
  return {
    extension: defineExtension({ name: 'aimo-brief-anchor-batch', tasks: [tasks.batch, tasks.job] }),
    start() { ready(); }, close() {},
    async preflight(context: HostContext, _durableId: string, input: RunIntent) {
      const candidate = candidateFor(context.conversationId, `user:${input.clientRequestId}`);
      if (!candidate) return;
      // A previously nominated candidate is never silently rerouted to generic ordinary execution.
      checkBriefAnchorCandidate(service, candidate);
      if (candidate.principalId !== context.principalId || candidate.projectId !== context.projectId || canonicalJson(input.inputArtifactRefs) !== canonicalJson([candidate.source]) || input.boardId !== candidate.boardId || input.selectedTarget || input.executionContext || input.designVerification || input.designBasis || input.selectionRefs.length || input.annotations.length || input.modelViews?.length || input.inputResourceIds?.length || input.programArtifactRef || input.inputDeviceFileRefs?.length || input.deviceInputLeaseId) throw new Error('brief_batch_scope_invalid');
    },
    async busy(context: HostContext) {
      const runtime = mounted(), jobs = await runtime.harness.snapshot(Jobs, resolve(context.conversationId), BACKGROUND_CONTEXT);
      for (const job of Object.values(jobs?.requests ?? {})) {
        if (job.delivered) continue;
        const task = await runtime.storage.task(job.taskId as TaskId, BACKGROUND_CONTEXT);
        if (!task || task.state.status !== 'terminal') return true;
      }
      return false;
    },
    async schedule(context: HostContext, durableId: string, runId: string, submission: PreparedRunInput): Promise<boolean> {
      const runtime = mounted(), id = durableConversationId(durableId), requestId = `user:${submission.frozenInput.clientRequestId}`;
      if ((await runtime.harness.snapshot(Jobs, id, BACKGROUND_CONTEXT))?.requests[requestId]) return true;
      const candidate = candidateFor(context.conversationId, requestId);
      if (!candidate) return false;
      if (!briefAnchorBatchEnabled(options.fixture)) throw new Error('brief_batch_admission_disabled');
      await this.preflight(context, durableId, submission.frozenInput);
      const run = service.store.require<RunRecord>('run', runId), roleName = selectedWorkerRole(models, 'workerFast', run.run.frozenInput.workerConfig), role = roleName && models.roles[roleName];
      if (!role || !models.health[roleName!]?.available) throw new Error('brief_batch_model_unavailable');
      candidate.runId = runId; service.store.put(BRIEF_ANCHOR_CANDIDATES, briefAnchorCandidateKey(candidate.conversationId, candidate.clientRequestId), candidate);
      await runtime.receipts.transition(context, 'user_input');
      await runtime.harness.commit(async tx => {
        const jobs = await tx.doc(Jobs, id);
        if (jobs.requests[requestId]) return;
        if (Object.values((await tx.doc(ReviewObligationsDoc, id)).obligations).some(obligation => obligation.required)) throw new Error('brief_batch_required_reviews');
        const status = await tx.doc(RuntimeStatus, id);
        const taskId = await tx.createTask(tasks.job, { identity: { tenant: context.tenant, projectId: context.projectId, principalId: context.principalId, conversationId: context.conversationId }, run: runId, requestId, stopRevision: status.stopRevision, deadline: Date.parse(remainingLocalDeadline(run.run)),
          model: { role: roleName!, provider: role.provider, id: role.id, configRevision: role.configRevision, model: role.model, ...(role.thinkingLevel ? { thinkingLevel: role.thinkingLevel } : {}), ...(role.providerRouting ? { providerRouting: role.providerRouting } : {}) }, batches: briefAnchorBatchSpecs(candidate), ...(process.env.AIMO_BRIEF_ANCHOR_BATCH_OVERLAP === '1' ? { dispatch: 'bounded-overlap' as const } : {}) }, { ownership: { kind: 'conversation' }, conversationId: id });
        jobs.requests[requestId] = { taskId: Number(taskId), runId };
      }, guarded(context));
      return true;
    },
  };
}

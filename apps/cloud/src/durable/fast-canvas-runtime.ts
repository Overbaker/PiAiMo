// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT, defineDoc, defineExtension, type TaskId, type EntryId } from '@aimo/durable-host';
import { guardCommitObserver, RuntimeStatus, durableConversationId, guardedCommitContext, type DurableModels } from '@aimo/durable-host';
import { nextStatus, type HostContext, type JsonValue } from '@aimo/host-api';
import type { CoreCanvasPort } from '@aimo/ext-aimo-core';
import { canonicalJson, type CanvasTaskArea, type RunIntent, type CanvasVisualAction } from '@aimo/contracts';
import type { AiMoSessionService } from '../sessions.js';
import type { RunRecord } from '../records.js';
import { CanvasAgentEdits } from '../canvas/agent-edits.js';
import { fastCanvasPrompt, type FastCanvasSnapshot } from '../canvas/fast-planner.js';
import { createFastCanvasTask, type FastCanvasTaskInput, type FastCanvasProviderAnswer, type FastCanvasTaskCall } from './fast-canvas-task.js';
import type { CloudExecutionRuntime } from './runs.js';
import type { PreparedRunInput } from './run-inputs.js';
import { captureSessionCommitFence, commitAfterAwait } from '../host/commit-after-await.js';
import { unwrapHost } from './conversations.js';
import { fail } from '../store.js';
import { inspectFastCanvasJobs } from './fast-canvas-job-index.js';
import { remainingLocalDeadline } from './delivery-policy.js';

const Jobs = defineDoc<{ requests: Record<string, { taskId: number; runId: string; modelEntry?: number; answer?: JsonValue; delivered?: boolean; terminal?: boolean }>; active?: Record<string, number> }>({ checkpointWhen: () => false, kind: 'aimo.canvas_fast_jobs', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ requests: {}, active: {} }) });
// Same persisted contract as the existing aimo_complete tool, not a separate delivery authority.
const Deliveries = defineDoc<{ deliveries: Record<string, { deliveryId: string; entryId: EntryId }> }>({ checkpointWhen: () => false, kind: 'aimo.deliveries', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ deliveries: {} }) });
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));

export function fastCanvasRuntime(service: AiMoSessionService, models: DurableModels, canvas: CoreCanvasPort,
  mounted: () => CloudExecutionRuntime, resolve: (logicalId: string) => ReturnType<typeof durableConversationId>, onError?: (error: unknown) => void) {
  const edits = new CanvasAgentEdits(service);
  let ready!: () => void;
  const mountedReady = new Promise<void>(resolveReady => { ready = resolveReady; });
  const terminalTasks = new Set<number>();
  const commandScope = (context: HostContext, input: RunIntent) => {
    const key = canonicalJson([context.principalId, context.conversationId, input.clientRequestId]);
    const lookup = service.store.get<{ areaId: string; sourceKey: string }>('canvas_durable_action_lookup', key);
    if (!lookup) return;
    const prepared = service.store.get<{ areaId?: string; conversationId: string; input: RunIntent; command?: CanvasVisualAction['command']; commandAreaRevision?: number }>('canvas_durable_action', lookup.sourceKey);
    if (!prepared?.command) return;
    if (lookup.sourceKey !== canonicalJson([lookup.areaId, context.principalId, input.clientRequestId]) || prepared.areaId !== lookup.areaId || prepared.conversationId !== context.conversationId || prepared.input.clientRequestId !== input.clientRequestId || prepared.input.boardId !== input.boardId) fail(400, 'canvas_command_scope_invalid', 'validation', 'Canvas command scope does not match its accepted request.');
    const area = service.store.get<CanvasTaskArea>('canvas_task_area', lookup.areaId);
    if (!area || area.projectId !== context.projectId || area.boardId !== input.boardId || !area.placements.length || area.placements.length > 149 || prepared.command.selectedPlacementIds.some(id => !area.placements.some(p => p.placementId === id))) fail(400, 'canvas_command_scope_invalid', 'validation', 'Choose existing cards in this canvas.');
    if (prepared.commandAreaRevision !== area.revision) fail(409, 'canvas_command_scope_stale', 'conflict', 'Canvas changed before command admission.');
    return { area, prepared };
  };
  const guarded = (context: HostContext) => {
    const fence = captureSessionCommitFence(service.services, context);
    return guardedCommitContext(() => unwrapHost(commitAfterAwait(fence, () => undefined, { allowLocked: true })));
  };
  const assertActive = (input: FastCanvasTaskInput, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    unwrapHost(mounted().services.authority.authorize({ ...input.identity, signal }));
    const run = service.store.require<RunRecord>('run', input.runId);
    if (run.run.cancelSummary.requested || run.principalId !== input.identity.principalId || run.projectId !== input.identity.projectId
      || run.run.conversationId !== input.identity.conversationId || service.store.get('durable_active_run', input.identity.conversationId) !== input.runId
      || run.run.phase === 'terminal' && run.run.outcome !== 'succeeded') throw new Error('canvas_fast_not_active');
    return run;
  };
  const recordAnswer = async (input: FastCanvasTaskInput, answer: FastCanvasProviderAnswer, call: FastCanvasTaskCall) => {
    await mounted().harness.commit(async tx => {
      const id = resolve(input.identity.conversationId), jobs = await tx.doc(Jobs, id), job = jobs.requests[input.requestId];
      if (!job || job.taskId !== Number(call.taskId) || job.runId !== input.runId) throw new Error('canvas_fast_identity_missing');
      if (job.modelEntry) return;
      const entry = await tx.appendEntry(id, { kind: 'aimo.canvas_model', data: json({ runId: input.runId, requestId: input.requestId, taskId: call.taskId, modelResolution: input.model, model: [answer.raw ?? { model: input.model.id, provider: input.model.provider, usage: answer.usage }] }) });
      job.modelEntry = Number(entry.id); delete job.answer;
    }, BACKGROUND_CONTEXT);
  };
  const task = createFastCanvasTask({
    active: async (input, signal) => { await mountedReady; try { assertActive(input, signal); return true; } catch { return false; } },
    async capture(input, signal) {
      const until = Date.now() + 2000;
      while (Date.now() < until) {
        const run = assertActive(input, signal);
        const area = service.store.get<CanvasTaskArea>('canvas_task_area', input.input.snapshot.areaId);
        if (area?.runRefs.includes(input.runId)) {
          const snapshot = edits.list(run) as FastCanvasSnapshot;
          if (snapshot.areaId !== input.input.snapshot.areaId || snapshot.truncated || !snapshot.placements.length) return;
          return { ...input, input: { ...input.input, snapshot } };
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('canvas_fast_area_binding_unresolved');
    },
    async plan(input, signal, call) {
      assertActive(input, signal);
      const saved = (await mounted().harness.snapshot(Jobs, resolve(input.identity.conversationId), BACKGROUND_CONTEXT))?.requests[input.requestId];
      if (saved?.modelEntry) {
        const entry = (await mounted().storage.entry(resolve(input.identity.conversationId), saved.modelEntry as EntryId, BACKGROUND_CONTEXT))?.entry;
        const data = entry?.data as { runId?: string; requestId?: string; taskId?: string; modelResolution?: FastCanvasTaskInput['model']; model?: Array<{ stopReason?: string; content?: Array<{ type: string; text?: string }>; usage?: JsonValue }> } | undefined;
        const raw = data?.model?.[0];
        if (entry?.kind !== 'aimo.canvas_model' || data?.runId !== input.runId || data.requestId !== input.requestId || data.taskId !== call.taskId || canonicalJson(data.modelResolution) !== canonicalJson(input.model) || !raw) throw new Error('canvas_model_receipt_unresolved');
        return { text: raw.stopReason === 'stop' ? (raw.content ?? []).filter(part => part.type === 'text').map(part => part.text ?? '').join('\n') : '', model: input.model.provider + '/' + input.model.id, usage: raw.usage ?? {} };
      }
      const role = models.roles.canvasPlanner;
      if (!role || role.provider !== input.model.provider || role.id !== input.model.id || role.configRevision !== input.model.configRevision || canonicalJson(role.providerRouting ?? null) !== canonicalJson(input.model.providerRouting ?? null)) throw new Error('canvas_planner_configuration_changed');
      const model = models.models.getModel(role.provider, role.id);
      if (!model || !await models.models.checkAuth(role.provider, { signal })) throw new Error('canvas_planner_unavailable');
      // A bounded opportunity to return a valid plan, not a 15-second performance promise.
      // Re-read after auth so preparation time consumes the original run's frozen deadline.
      const now = Date.now(), run = assertActive(input, signal);
      const remaining = Date.parse(remainingLocalDeadline(run.run, now)) - now;
      if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('canvas_planner_deadline_expired');
      const budgetMs = Math.min(15_000, Math.floor(remaining));
      const prompt = fastCanvasPrompt(input.input);
      const answer = await models.models.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: prompt.user, timestamp: Date.now() }] },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(budgetMs)]), reasoning: role.thinkingLevel === 'off' ? undefined : role.thinkingLevel ?? 'low', maxTokens: 2048, maxRetries: 0,
          ...(input.model.providerRouting ? { onPayload: (payload: unknown) => {
            if (input.model.provider !== 'openrouter' || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('canvas_provider_routing_invalid');
            const body = payload as Record<string, unknown>;
            const prior = body.provider;
            if (prior !== undefined && (!prior || typeof prior !== 'object' || Array.isArray(prior))) throw new Error('canvas_provider_routing_invalid');
            return { ...body, provider: { ...prior as Record<string, unknown> | undefined, sort: input.model.providerRouting!.sort } };
          } } : {}) });
      // Preserve even invalid/aborted provider answers for billing and diagnostics; parsing will reject them.
      const value = { text: answer.stopReason === 'stop' ? answer.content.filter(part => part.type === 'text').map(part => part.type === 'text' ? part.text : '').join('\n') : '',
        model: role.provider + '/' + role.id, usage: json(answer.usage), raw: json(answer) };
      await recordAnswer(input, value, call);
      const { raw: _raw, ...memo } = value;
      return memo;
    },
    record: recordAnswer,
    async apply(input, plan, call, signal) {
      assertActive(input, signal);
      if (input.canvasOnly && plan.request.operations?.some(operation => operation.op === 'place' || operation.targets.some(id => !input.allowedPlacementIds?.includes(id)))) return { status: 'defer', reason: 'selected_scope_exceeded' };
      service.store.put('canvas_fast_expected', call.callId, { runId: input.runId, taskId: call.taskId, snapshotKey: plan.snapshotKey });
      const result = await canvas.invoke({ ...input.identity, signal }, call, 'canvas_edit', plan.request as unknown as Record<string, unknown>);
      if (!result.ok) {
        if (result.error.code === 'identity_conflict') return { status: 'defer', reason: 'stale_snapshot' };
        throw new Error(result.error.message);
      }
      return { status: 'applied', result: json(result.value) };
    },
    async complete(input, applied, call, signal) {
      assertActive(input, signal);
      const runtime = mounted(), id = resolve(input.identity.conversationId);
      if ((await runtime.harness.snapshot(Jobs, id, BACKGROUND_CONTEXT))?.requests[input.requestId]?.delivered) return;
      const suggested = applied && typeof applied === 'object' && !Array.isArray(applied) && applied.status === 'suggested';
      const summary = suggested ? 'Canvas arrangement proposed; waiting for your confirmation.' : 'Canvas arrangement updated.';
      if (!call.commit) throw new Error('canvas_fast_task_commit_required');
      const result = await runtime.host.delivery.complete({ ...input.identity, signal }, { summary, deliverables: [] }, async (delivery, commitContext) => {
        await call.commit!(async tx => {
          const jobs = await tx.doc(Jobs, id), job = jobs.requests[input.requestId];
          if (!job || job.runId !== input.runId) throw new Error('canvas_fast_identity_missing');
          if (job.delivered) return;
          const status = await tx.doc(RuntimeStatus, id);
          if (status.state !== 'answering' || status.runningExecutions !== 0) throw new Error('Canvas delivery requires answering with no running executions.');
          // Only a successful fast route adds this user input; fallback uses ordinary submit exactly once.
          await tx.appendEntry(id, { kind: 'aimo.canvas_user', model: [{ role: 'user', content: input.input.intent, timestamp: Date.now() }], data: { runId: input.runId } });
          const entry = await tx.appendEntry(id, { kind: 'aimo.delivery', data: json({ ...delivery, summary, deliverables: [] }) });
          (await tx.doc(Deliveries, id)).deliveries[delivery.deliveryId] = { deliveryId: delivery.deliveryId, entryId: entry.id };
          status.state = nextStatus(status.state, 'delivery_committed'); status.revision++; job.delivered = true;
        }, commitContext as typeof BACKGROUND_CONTEXT ?? guarded(input.identity));
      });
      unwrapHost(result);
    },
    async fallback(input, _reason, signal) {
      assertActive(input, signal);
      await mounted().receipts.submit({ ...input.identity, signal }, { type: 'input', content: input.ordinaryInput as PreparedRunInput['content'], requestId: input.requestId, whenBusy: 'reject' });
    },
  });
  let unsubscribe: (() => void) | undefined;
  return {
    /** Canvas arrangement commands carry placement scope only and never adopt a default workspace. */
    isCommand(context: HostContext, input: RunIntent): boolean {
      const lookup = service.store.get<{ sourceKey: string }>('canvas_durable_action_lookup', canonicalJson([context.principalId, context.conversationId, input.clientRequestId]));
      return !!lookup && !!service.store.get<{ command?: unknown }>('canvas_durable_action', lookup.sourceKey)?.command;
    },
    async preflight(context: HostContext, durableId: string, input: RunIntent) {
      // An already admitted task keeps its frozen configuration and recovery contract.
      if ((await mounted().harness.snapshot(Jobs, durableConversationId(durableId), BACKGROUND_CONTEXT))?.requests[`user:${input.clientRequestId}`]) return;
      const scope = commandScope(context, input);
      if (!scope) {
        const prior = input.previousRunId && service.store.get<RunRecord>('run', input.previousRunId);
        if (prior && service.store.get('canvas_command_run', prior.run.runId) && prior.run.frozenInput.intent === input.intent) fail(409, 'canvas_command_required', 'conflict', 'Retry this arrangement from the canvas editor so its scope is preserved.');
        return;
      }
      if (!models.roles.canvasPlanner || !models.health.canvasPlanner?.available) fail(409, 'canvas_planner_unavailable', 'conflict', 'Canvas arrangement is temporarily unavailable. Your instruction is unchanged.');
      if (input.selectedTarget || input.executionContext || input.designVerification || input.designBasis || input.inputArtifactRefs.length || input.selectionRefs.length || input.annotations.length || input.modelViews?.length || input.inputResourceIds?.length || input.programArtifactRef || input.inputDeviceFileRefs?.length || input.deviceInputLeaseId || input.intent.length > 2000) fail(400, 'canvas_command_scope_invalid', 'validation', 'Canvas arrangement accepts placement instructions only; referenced content requires the ordinary conversation.');
    },
    start() {
      const observation = mounted().harness.observeCommits({ advance: guardCommitObserver(mounted().harness, (publication, _context, report) => {
        for (const change of publication.changes) {
          if (change.type !== 'task' || change.value.kind !== 'aimo.canvas_fast' || change.value.state.status !== 'terminal') continue;
          const outcome = change.value.state.outcome;
          const input = change.value.input as unknown as FastCanvasTaskInput;
          terminalTasks.add(Number(change.value.id));
          void mounted().harness.commit(async tx => {
            const jobs = await tx.doc(Jobs, resolve(input.identity.conversationId)), job = jobs.requests[input.requestId];
            if (job?.taskId === Number(change.value.id)) { job.terminal = true; delete job.answer; if (jobs.active) delete jobs.active[input.requestId]; }
          }, BACKGROUND_CONTEXT).then(() => terminalTasks.delete(Number(change.value.id))).catch(report);
          if (outcome.status !== 'failed' && outcome.status !== 'faulted') continue;
          if (service.store.get('durable_active_run', input.identity.conversationId) !== input.runId) continue;
          void mounted().receipts.transition(input.identity, 'provider_failed', outcome.error.message).catch(report);
        }
      }, onError), end() {} });
      unsubscribe = () => observation.detach();
      ready();
    },
    close() { unsubscribe?.(); },
    extension: defineExtension({ name: 'aimo-canvas-fast', tasks: [task] }),
    checkEdit(context: HostContext, identity: { taskId: string; callId: string }, current: unknown) {
      const expected = service.store.get<{ runId: string; taskId: string; snapshotKey: string }>('canvas_fast_expected', identity.callId);
      if (!expected) return;
      if (expected.taskId !== identity.taskId || service.store.get('durable_task_run', identity.taskId) !== expected.runId
        || service.store.get('durable_active_run', context.conversationId) !== expected.runId || canonicalJson(current) !== expected.snapshotKey) fail(409, 'canvas_fast_stale', 'conflict', 'Canvas changed during planning.');
    },
    async busy(context: HostContext): Promise<boolean> {
      const runtime = mounted(), jobs = await runtime.harness.snapshot(Jobs, resolve(context.conversationId), BACKGROUND_CONTEXT);
      if (!jobs) return false;
      const state = await inspectFastCanvasJobs(jobs, terminalTasks, async taskId => {
        const record = await runtime.storage.task(taskId as TaskId, BACKGROUND_CONTEXT);
        return !record ? 'missing' : record.state.status === 'terminal' ? 'terminal' : 'live';
      });
      if (state.rebuild) {
        await runtime.harness.commit(async tx => {
          const current = await tx.doc(Jobs, resolve(context.conversationId));
          // Preserve tasks admitted after the inspected snapshot.
          current.active ??= Object.fromEntries(Object.entries(current.requests).filter(([, job]) => !job.terminal && !job.delivered).map(([key, job]) => [key, job.taskId]));
          for (const key of state.terminal) {
            const job = current.requests[key];
            if (!job || job.taskId !== jobs.requests[key]?.taskId) continue;
            job.terminal = true; delete job.answer; delete current.active[key];
          }
        }, BACKGROUND_CONTEXT);
      }
      return state.busy;
    },
    async schedule(context: HostContext, durableId: string, runId: string, submission: PreparedRunInput): Promise<boolean> {
      const runtime = mounted(), id = durableConversationId(durableId), requestId = `user:${submission.frozenInput.clientRequestId}`;
      if ((await runtime.harness.snapshot(Jobs, id, BACKGROUND_CONTEXT))?.requests[requestId]) return true;
      const role = models.roles.canvasPlanner, run = service.store.require<RunRecord>('run', runId), input = submission.frozenInput;
      const scope = commandScope(context, input);
      if (!scope) { service.store.put('canvas_fast_eligibility', runId, { reason: 'canvas_command_not_requested', eligible: false }); return false; }
      const bypass = (reason: string): false => { service.store.put('canvas_fast_eligibility', runId, { reason, eligible: false }); return fail(400, 'canvas_command_scope_invalid', 'validation', `Canvas-only command cannot proceed: ${reason}`); };
      if (!role || !models.health.canvasPlanner?.available) return bypass('planner_unavailable');
      if (input.designVerification || input.designBasis) return bypass('design_verification_required');
      if (input.annotations.length || input.modelViews?.length || input.inputResourceIds?.length || input.programArtifactRef || input.inputDeviceFileRefs?.length || input.deviceInputLeaseId) return bypass('referenced_content_required');
      if (input.intent.length > 2000) return bypass('intent_too_large');
      // Only the existing authenticated canvas submission path can nominate an area. General chat is not probed.
      const lookup = service.store.get<{ areaId: string; sourceKey: string }>('canvas_durable_action_lookup', canonicalJson([context.principalId, context.conversationId, input.clientRequestId]));
      if (!lookup) return bypass('authenticated_canvas_scope_missing');
      if (lookup.sourceKey !== canonicalJson([lookup.areaId, context.principalId, input.clientRequestId])) return bypass('canvas_scope_mismatch');
      const prepared = service.store.get<{ areaId?: string; conversationId: string; input: RunIntent }>('canvas_durable_action', lookup.sourceKey);
      if (prepared?.areaId !== lookup.areaId || prepared.conversationId !== context.conversationId || prepared.input.clientRequestId !== input.clientRequestId || prepared.input.boardId !== input.boardId) return bypass('canvas_scope_mismatch');
      const areaId = lookup.areaId;
      const area = service.store.get<CanvasTaskArea>('canvas_task_area', areaId);
      if (!area || area.projectId !== context.projectId || area.boardId !== input.boardId) return bypass('canvas_scope_mismatch');
      // Eligibility is evaluated before this request's task placement is admitted.
      if (area.placements.length > 149 || !area.placements.length) return bypass('canvas_empty_or_incomplete');
      if (input.previousRunId) {
        const prior = service.store.get<RunRecord>('run', input.previousRunId);
        if (!prior || prior.projectId !== context.projectId || prior.principalId !== context.principalId || prior.run.phase !== 'terminal' || !area.runRefs.includes(input.previousRunId)) return bypass('continuation_not_available');
      }
      const references = [...input.inputArtifactRefs, ...input.selectionRefs.map(selection => selection.artifactRef)];
      const selected = new Set<string>(scope.prepared.command!.selectedPlacementIds);
      for (const ref of references) {
        const placements = area.placements.filter(placement => placement.resourceRef.kind === 'artifact' && placement.resourceRef.resourceId === ref.artifactId && placement.resourceRef.version === ref.version && (!scope.prepared.command!.selectedPlacementIds.length || scope.prepared.command!.selectedPlacementIds.includes(placement.placementId)));
        if (placements.length !== 1) return bypass('reference_not_unique_placement');
        selected.add(placements[0]!.placementId);
      }
      for (const selection of input.selectionRefs) {
        if (selection.coordinateSpace.kind !== 'normalized' || selection.region.x !== 0 || selection.region.y !== 0 || selection.region.width !== 1 || selection.region.height !== 1) return bypass('selected_region_requires_content');
        const placement = area.placements.find(p => selected.has(p.placementId) && p.resourceRef.resourceId === selection.artifactRef.artifactId && p.resourceRef.version === selection.artifactRef.version);
        if (!placement || (placement.resourceRef.pageId ?? 'page-1') !== selection.pageId) return bypass('reference_page_not_on_canvas');
      }
      const snapshot: FastCanvasSnapshot = { areaId, areaRevision: area.revision, truncated: false, placements: [] };
      const allowed = new Set(scope.prepared.command!.selectedPlacementIds.length ? scope.prepared.command!.selectedPlacementIds : area.placements.map(p => p.placementId));
      for (let previous = -1; previous !== allowed.size;) { previous = allowed.size; for (const placement of area.placements) if (placement.parentPlacementId && allowed.has(placement.parentPlacementId)) allowed.add(placement.placementId); }
      await runtime.receipts.transition(context, 'user_input');
      service.store.put('canvas_command_run', runId, { areaId, command: scope.prepared.command });
      service.store.put('canvas_fast_eligibility', runId, { reason: 'qualified_canvas_scope', eligible: true });
      await runtime.harness.commit(async tx => {
        const jobs = await tx.doc(Jobs, id);
        if (jobs.requests[requestId]) return;
        const taskId = await tx.createTask(task, { identity: { tenant: context.tenant, projectId: context.projectId, principalId: context.principalId, conversationId: context.conversationId }, runId, requestId, canvasOnly: true, allowedPlacementIds: [...allowed],
          model: { provider: role.provider, id: role.id, configRevision: role.configRevision, ...(role.providerRouting ? { providerRouting: { ...role.providerRouting } } : {}) }, input: { mode: 'canvas-only', intent: input.intent, snapshot, ...(selected.size ? { selectedPlacementIds: [...selected] } : {}), ...(input.previousRunId ? { continuation: true } : {}) }, ordinaryInput: json(submission.content) }, { ownership: { kind: 'conversation' }, conversationId: id });
        jobs.requests[requestId] = { taskId: Number(taskId), runId };
        jobs.active ??= Object.fromEntries(Object.entries(jobs.requests).filter(([, job]) => !job.terminal && !job.delivered).map(([key, job]) => [key, job.taskId]));
        jobs.active[requestId] = Number(taskId);
      }, guarded(context));
      return true;
    },
  };
}
export type FastCanvasRuntime = ReturnType<typeof fastCanvasRuntime>;

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { guardCommitObserver } from './runtime/projection.js';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { AgentDoc, defineDoc, type ConversationId, type Harness, type JsonObject, type TaskId } from '@earendil-works/pi-durable';
import type { FrozenWorkflow, HostApi, WorkflowState } from '@aimo/host-api';
import { createWorkflowTasks, frozenIdentity, orderedNodes, WorkflowRunsDoc } from '@aimo/ext-aimo-design-workflows';
const StatusDoc = defineDoc<{ state: string; revision: number; stopRevision: number; runningExecutions: number }>({ checkpointWhen: () => false, kind: 'aimo.status', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ state: 'idle', revision: 0, stopRevision: 0, runningExecutions: 0 }) });
export interface WorkflowRuntimePort {
  start(frozen: FrozenWorkflow, requestId: string): Promise<number>;
  assertSelected(conversationId: string, workers?: boolean): Promise<void>;
  rebind(conversationId: string, runId: string, binding: JsonObject, requestId: string): Promise<void>;
  stop(conversationId: string, runId: string): Promise<void>;
}
export class WorkflowTaskRuntime implements WorkflowRuntimePort {
  constructor(readonly harness: Harness, readonly host: HostApi, readonly resolve: (conversationId: string) => ConversationId) {}
  async assertSelected(conversationId: string, workers = false) {
    const conversation = await this.harness.conversation(this.resolve(conversationId), BACKGROUND_CONTEXT);
    const agent = await conversation?.agent(BACKGROUND_CONTEXT);
    if (!agent?.extensions.some(value => value.name === 'design-workflows')) throw new Error('workflow_extension_not_selected');
    if (workers && !agent.extensions.some(value => value.name === 'workers')) throw new Error('workflow_workers_not_selected');
  }
  async start(frozen: FrozenWorkflow, requestId: string) {
    await this.assertSelected(frozen.identity.conversationId); orderedNodes(frozen.nodes);
    const agent = await (await this.harness.conversation(this.resolve(frozen.identity.conversationId), BACKGROUND_CONTEXT))!.agent(BACKGROUND_CONTEXT);
    if (frozen.nodes.some(node => node.planning === 'adaptive') && !agent.extensions.some(value => value.name === 'workers')) throw new Error('workflow_workers_not_selected');
    const conversation = (await this.harness.conversation(this.resolve(frozen.identity.conversationId), BACKGROUND_CONTEXT))!;
    const digest = frozenIdentity(frozen), services = this.host.designWorkflows!;
    const id = await conversation.commit(async tx => {
      const configured = await tx.doc(AgentDoc, conversation.id);
      if (!Array.isArray(configured.extensions)) throw new Error('workflow_extension_profile_invalid');
      const names = configured.extensions;
      if (!names.includes('design-workflows') || frozen.nodes.some(node => node.planning === 'adaptive') && !names.includes('workers')) throw new Error('workflow_extension_not_selected');
      const doc = await tx.doc(WorkflowRunsDoc, conversation.id), prior = doc.requests[requestId];
      if (prior) {
        if (prior.digest !== digest) throw new Error('workflow_request_conflict');
        return doc.runs[prior.runId]!.supervisorId;
      }
      const existing = doc.runs[frozen.runId];
      if (existing) {
        if (frozenIdentity(existing.frozen) !== digest) throw new Error('workflow_request_conflict');
        doc.requests[requestId] = { digest, runId: frozen.runId };
        return existing.supervisorId;
      }
      const status = await tx.doc(StatusDoc, conversation.id);
      const supervisorId = Number(await tx.createTask(createWorkflowTasks(this.host, services).supervisor, frozen, { ownership: { kind: 'conversation' }, conversationId: conversation.id }));
      status.state = 'running'; status.revision++;
      doc.requests[requestId] = { digest, runId: frozen.runId };
      doc.runs[frozen.runId] = { supervisorId, frozen, nodes: {}, state: 'running' } as WorkflowState & JsonObject;
      return supervisorId;
    }, BACKGROUND_CONTEXT);
    services.bind(frozen.runId, String(id));
    this.harness.resume();
    return id;
  }
  async rebind(conversationId: string, runId: string, binding: JsonObject, requestId: string) {
    const id = this.resolve(conversationId);
    const frozen = (await this.harness.snapshot(WorkflowRunsDoc, id, BACKGROUND_CONTEXT))?.runs[runId]?.frozen;
    if (!frozen || frozen.identity.conversationId !== conversationId) throw new Error('workflow_task_not_owned');
    const refreshed = await this.host.snapshot.refresh(frozen.identity, { reason: 'workflow binding renewed' });
    if (!refreshed.ok) throw new Error(refreshed.error.message);
    await this.harness.commit(async tx => {
      const run = (await tx.doc(WorkflowRunsDoc, id)).runs[runId]!;
      const previous = run.rebindings?.find(value => value.clientRequestId === requestId);
      if (previous) { if (previous.bindingId !== binding.bindingId) throw new Error('workflow_rebind_conflict'); return; }
      run.activeBinding = binding; run.rebindings ??= [];
      run.rebindings.push({ bindingId: String(binding.bindingId), clientRequestId: requestId, at: new Date().toISOString() });
    }, BACKGROUND_CONTEXT);
  }
  async stop(conversationId: string, runId: string) {
    const run = (await this.harness.snapshot(WorkflowRunsDoc, this.resolve(conversationId), BACKGROUND_CONTEXT))?.runs[runId];
    if (!run || run.frozen.identity.conversationId !== conversationId) throw new Error('workflow_task_not_owned');
    await this.harness.commit(async tx => { (await tx.doc(WorkflowRunsDoc, this.resolve(conversationId))).runs[runId]!.abortRequested = true; }, BACKGROUND_CONTEXT);
    await this.harness.abortTask(run.supervisorId as TaskId, BACKGROUND_CONTEXT);
  }
  bindProjections(project: (state: WorkflowState) => void) {
    const observation = this.harness.observeCommits({ advance: guardCommitObserver(this.harness, (publication, _context, report) => {
      for (const change of publication.changes) if (change.type === 'document' && change.record.kind === 'aimo.workflow_runs' && change.kind === 'change') {
        for (const run of Object.values(change.value.runs as unknown as Record<string, WorkflowState>)) void Promise.resolve(project(run)).catch(report);
      }
    }), end() {} });
    return () => observation.detach();
  }
  async recover(project: (state: WorkflowState) => void) {
    let cursor: import('@earendil-works/pi-durable').Cursor | undefined;
    do {
      const page = await this.harness.commit(tx => tx.scanConversations({}, 100, cursor), BACKGROUND_CONTEXT);
      for (const conversation of page.items) {
        const doc = await this.harness.snapshot(WorkflowRunsDoc, conversation.id, BACKGROUND_CONTEXT);
        for (const run of Object.values(doc?.runs ?? {})) project(run);
      }
      cursor = page.next;
    } while (cursor);
  }
}

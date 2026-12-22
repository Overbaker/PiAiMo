// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { InputResponseRequest, ResumeRequest, RunIntent, RunLineage, RunReceipt, TaskActionDecision } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ConversationModelPort } from '../conversation-model-port.js';
import type { CloudServices } from '../services/index.js';
import { fail } from '../store.js';
import type { DurableConversations } from './conversations.js';

export class ConversationModelRouter implements ConversationModelPort {
  constructor(private readonly service: Pick<CloudServices, 'getRun' | 'runView'>, private readonly durable: DurableConversations) {}
  create(actor: Actor, projectId: string, request: import('@aimo/contracts').CreateConversationRequest) { return this.durable.create(actor, projectId, request); }
  createBackground(actor: Actor, projectId: string, request: import('@aimo/contracts').CreateConversationRequest, purpose: import('../conversation-model-port.js').BackgroundConversationPurpose) { return this.durable.createBackground(actor, projectId, request, purpose); }
  submitBackground(actor: Actor, conversationId: string, input: RunIntent) { return this.durable.submitBackground(actor, conversationId, input); }

  isDurable(conversationId: string): boolean { return this.durable.metadata.read(conversationId).runtime === 'durable-1'; }
  authorize(actor: Actor, conversationId: string) { return this.durable.authorize(actor, conversationId, true); }

  requireLegacy(actor: Actor, conversationId: string): void {
    this.durable.authorize(actor, conversationId);
    fail(410, 'runtime_unsupported', 'capability', 'Legacy model operations are unavailable.');
  }

  async submit(actor: Actor, conversationId: string, input: RunIntent, lineage?: RunLineage): Promise<RunReceipt> {
    this.authorize(actor, conversationId);
    return this.durable.submit(actor, conversationId, input);
  }

  async answer(actor: Actor, runId: string, input: InputResponseRequest): Promise<RunReceipt> {
    const record = this.service.getRun(actor, runId);
    this.authorize(actor, record.run.conversationId);
    return this.durable.answer(actor, runId, input);
  }

  async resume(actor: Actor, runId: string, input: ResumeRequest): Promise<RunReceipt> {
    const record = this.service.getRun(actor, runId);
    this.authorize(actor, record.run.conversationId);
    return this.durable.resume(actor, runId, input);
  }

  async decideTaskAction(actor: Actor, runId: string, actionId: string, decision: TaskActionDecision): Promise<RunReceipt> {
    const record = this.service.getRun(actor, runId);
    this.authorize(actor, record.run.conversationId);
    return this.answer(actor, runId, { inputRequestId: actionId, inputRevision: decision.expectedRevision,
      clientRequestId: decision.clientRequestId, answers: decision.answers });
  }

  fork(actor: Actor, conversationId: string, title: string) { return this.durable.branch(actor, conversationId, title, false); }

  async cancel(actor: Actor, runId: string, clientRequestId: string) {
    const record = this.service.getRun(actor, runId);
    this.authorize(actor, record.run.conversationId);
    await this.durable.stop(actor, record.run.conversationId);
    return this.service.runView(actor, runId);
  }

  async stop(actor: Actor, conversationId: string): Promise<void> {
    this.authorize(actor, conversationId);
    await this.durable.stop(actor, conversationId);
  }
}

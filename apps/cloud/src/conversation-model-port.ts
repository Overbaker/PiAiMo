// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Conversation, InputResponseRequest, ResumeRequest, RunIntent, RunLineage, RunReceipt } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';
import type { Actor } from './auth.js';

/** Cloud-only admission purpose, never accepted from CreateConversationRequest. */
export interface BackgroundConversationPurpose { areaId: string; purpose: 'brief_anchors' }

export interface ConversationModelPort {
  create?(actor: Actor, projectId: string, request: import('@aimo/contracts').CreateConversationRequest): Promise<Conversation>;
  createBackground?(actor: Actor, projectId: string, request: import('@aimo/contracts').CreateConversationRequest, purpose: BackgroundConversationPurpose): Promise<Conversation>;
  submitBackground?(actor: Actor, conversationId: string, input: RunIntent): Promise<RunReceipt>;
  isDurable(conversationId: string): boolean;
  authorize(actor: Actor, conversationId: string): HostContext;
  requireLegacy(actor: Actor, conversationId: string): void;
  submit(actor: Actor, conversationId: string, input: RunIntent, lineage?: RunLineage): Promise<RunReceipt>;
  answer(actor: Actor, runId: string, input: InputResponseRequest): Promise<RunReceipt>;
  resume(actor: Actor, runId: string, input: ResumeRequest): Promise<RunReceipt>;
  fork(actor: Actor, conversationId: string, title: string): Promise<Conversation>;
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Conversation, ExecutionProgress, ExtensionProfile, ProductEvent, SnapshotRefreshResult } from '@aimo/contracts/web';

export type ConversationFeatures = Pick<Conversation, 'runtime' | 'frozen' | 'extensions'>;
export type OptionalFeature = 'design-workflows' | 'workers' | 'experience-memory' | 'hybrid-modeling' | 'advisory-sidecar';

/** Without a conversation, a project whose new conversations run legacy offers every feature, as a legacy conversation does. */
export function featureSelected(conversation: ConversationFeatures | undefined, feature: OptionalFeature, profile?: ExtensionProfile, defaultRuntime?: Conversation['runtime']): boolean {
  if (conversation && conversation.runtime !== 'durable-1') return true;
  const extension = feature === 'experience-memory' ? 'aimo-experience' : feature;
  if (conversation) return conversation.extensions?.includes(extension) ?? false;
  if (defaultRuntime && defaultRuntime !== 'durable-1') return true;
  return profile?.extensions.includes(extension) ?? false;
}

export interface ConversationView extends ConversationFeatures {
  conversationId: string;
  cursor: number;
  metadataCursor: number;
  snapshot?: { result: SnapshotRefreshResult; observedAt?: string };
  refreshing?: boolean;
  refreshError?: string;
  unavailable?: string;
  executions: Record<string, { progress?: ExecutionProgress; sequence: number; cancelState?: 'requested' | 'already_settled'; cancelling?: boolean; error?: string }>;
}

export function conversationView(conversation: Conversation, previous?: ConversationView): ConversationView {
  if (previous && conversation.eventCursor < previous.cursor) return previous;
  return { ...previous, conversationId: conversation.conversationId, runtime: conversation.runtime, frozen: conversation.frozen, extensions: conversation.extensions, unavailable: undefined, metadataCursor: conversation.eventCursor, cursor: previous?.cursor ?? 0, executions: previous?.executions ?? {} };
}

const stages = ['admitted', 'dispatched', 'running', 'returning'];
export function executionSettled(progress: ExecutionProgress): boolean {
  return !stages.includes(progress.stage) && progress.stage !== 'unknown';
}

export function applyConversationEvent(view: ConversationView, event: ProductEvent): ConversationView {
  if (event.conversationId !== view.conversationId || event.sequence <= view.cursor) return view;
  const next = { ...view, cursor: event.sequence };
  if (event.type === 'conversation.runtime') return event.sequence <= view.metadataCursor ? next : { ...next, ...event.payload, metadataCursor: event.sequence };
  if (view.runtime !== 'durable-1') return next;
  if (event.type === 'snapshot.refreshed') return { ...next, snapshot: { result: event.payload, observedAt: event.occurredAt }, refreshError: undefined };
  if (event.type === 'execution.progress') {
    const previous = view.executions[event.executionId];
    const progress = event.payload;
    if (previous?.progress && (progress.elapsedMs < previous.progress.elapsedMs || executionSettled(previous.progress) && !executionSettled(progress) || stages.includes(progress.stage) && stages.indexOf(progress.stage) < stages.indexOf(previous.progress.stage))) return next;
    return { ...next, executions: { ...view.executions, [event.executionId]: { ...previous, progress, sequence: event.sequence } } };
  }
  if (event.type === 'execution.cancel_requested') return { ...next, executions: { ...view.executions, [event.executionId]: { ...view.executions[event.executionId], sequence: event.sequence, cancelState: 'requested' } } };
  if (event.type === 'execution.updated') {
    const execution = event.payload;
    const previous = view.executions[execution.executionId];
    if (!previous?.progress) return next;
    const terminal = execution.dispatchState === 'terminal' && execution.outcome !== 'unknown' && execution.outcome !== 'input_required';
    return { ...next, executions: { ...view.executions, [execution.executionId]: { ...previous, sequence: event.sequence, ...(terminal ? { progress: { ...previous.progress, stage: execution.outcome as ExecutionProgress['stage'], outcome: execution.outcome as ExecutionProgress['outcome'] } } : {}), ...(execution.cancelState === 'requested' ? { cancelState: 'requested' as const } : {}) } } };
  }
  return next;
}

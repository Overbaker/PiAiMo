// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationRuntimeState, Message, SnapshotRefreshResult } from '@aimo/host-api';
import { createHash } from 'node:crypto';
import type { StatusDocument } from '@aimo/host-api';
import type { EntryRecord, JsonObject } from '@earendil-works/pi-durable';
import type { ProjectionCheckpoint, ProjectionEventDraft, LiveOffset } from './projector-store.js';

export interface RuntimeProjectionState extends ConversationRuntimeState { status?: StatusDocument | null }
export interface CompletedProjectionMessage extends Message { aborted?: boolean }
export interface ProjectionMapping {
  event?(event: ProjectionEventDraft): ProjectionEventDraft | undefined;
  runtime(status: Readonly<JsonObject> | undefined): RuntimeProjectionState;
  snapshot(document: Readonly<JsonObject>): SnapshotRefreshResult;
  questions?(document: Readonly<JsonObject>, eventId: (kind: string) => string, occurredAt: string): readonly ProjectionEventDraft[];
  statusEvents?(status: Readonly<StatusDocument> | undefined, eventId: (kind: string) => string, occurredAt: string): readonly ProjectionEventDraft[];
  entry?(entry: EntryRecord, occurredAt: string): readonly ProjectionEventDraft[] | undefined;
}

export function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(item => item?.type === 'text').map(item => item.text as string).join('\n');
}

export function liveKey(taskId: string, attempt: number): string { return `${taskId}:${attempt}`; }
export function liveMessageId(conversationId: string, taskId: string, attempt: number): string {
  return `${conversationId}:m:${taskId}:${attempt}`;
}
function toolIdentity(callId: string): string { return createHash('sha256').update(callId).digest('hex'); }

function projectionAttempt(offsets: Record<string, LiveOffset>, taskId: string, timestamp: number, providerAttempt = 1): number {
  const attempts = Object.values(offsets).filter(value => value.taskId === taskId);
  const pending = attempts.find(value => !value.completed && value.timestamp === timestamp);
  return pending?.attempt ?? Math.max(providerAttempt, ...attempts.map(value => value.attempt + 1));
}

export function projectEntry(
  conversationId: string, entry: EntryRecord, checkpoint: ProjectionCheckpoint,
  live: Readonly<JsonObject> | undefined, occurredAt: string,
): ProjectionEventDraft[] {
  if (entry.kind === 'aimo.checkpoint') {
    const data = entry.data as unknown as { taskId: string; summary: string; deliverables: { artifactRef?: Message['artifactRefs'][number] }[]; localDocuments?: { previewRef?: Message['artifactRefs'][number] }[] };
    const runId = data.taskId;
    const refs = [...data.deliverables.map(item => item.artifactRef), ...(data.localDocuments ?? []).map(item => item.previewRef)]
      .filter((ref): ref is Message['artifactRefs'][number] => ref !== undefined);
    const artifactRefs = [...new Map(refs.map(ref => [`${ref.artifactId}:${ref.version}`, ref])).values()];
    return [{ eventId: `${conversationId}:e:${entry.id}:checkpoint`, conversationId, occurredAt, type: 'message.completed', ...(runId ? { runId } : {}),
      payload: { messageId: `${conversationId}:m:checkpoint:${entry.id}`, role: 'assistant', text: `Partial result — ${data.summary}`,
        artifactRefs, createdAt: occurredAt, ...(runId ? { runId } : {}) } }];
  }
  if (!['pi.user', 'pi.assistant', 'pi.tool-result', 'aimo.receipt', 'aimo.question-answer'].includes(entry.kind)) return [];
  const events: ProjectionEventDraft[] = [];
  for (const [index, message] of (entry.model ?? []).entries()) {
    if (message.role === 'system') continue;
    const timestamp = 'timestamp' in message ? message.timestamp : Date.parse(occurredAt);
    const createdAt = new Date(timestamp).toISOString();
    let messageId = `${conversationId}:m:e:${entry.id}:${index}`;
    let runId: string | undefined;
    let aborted: boolean | undefined;
    let tool: Message['tool'];
    if (message.role === 'assistant') {
      const offsets = Object.values(checkpoint.liveOffsets);
      const pending = offsets.find(value => !value.completed && value.timestamp === timestamp
        && (entry.byTaskId === undefined || value.taskId === String(entry.byTaskId)));
      const generation = live?.generation as { attempt: number; message?: { timestamp?: number } } | undefined;
      const run = live?.run as { taskId: number } | undefined;
      const taskId = String(entry.byTaskId ?? pending?.taskId ??
        (generation?.message?.timestamp === timestamp ? run?.taskId : undefined) ?? `entry-${entry.id}`);
      const attempt = projectionAttempt(checkpoint.liveOffsets, taskId, timestamp,
        generation?.message?.timestamp === timestamp ? generation.attempt : 1);
      const key = liveKey(taskId, attempt);
      checkpoint.liveOffsets[key] = { taskId, attempt, offset: messageText(message.content).length, timestamp, completed: true };
      messageId = liveMessageId(conversationId, taskId, attempt);
      runId = taskId;
      aborted = message.stopReason === 'aborted' || undefined;
    } else if (message.role === 'toolResult') {
      const identity = toolIdentity(message.toolCallId);
      messageId = `${conversationId}:m:tool:${identity}`;
      runId = String(entry.byTaskId ?? `entry-${entry.id}`);
      tool = { toolCallId: message.toolCallId, name: message.toolName, status: message.isError ? 'failed' : 'succeeded' };
      const taskId = `tool-${identity}`;
      checkpoint.liveOffsets[liveKey(taskId, 1)] = {
        taskId, attempt: 1, offset: messageText(message.content).length, timestamp, completed: true,
      };
    }
    const payload: CompletedProjectionMessage = {
      messageId, role: message.role === 'toolResult' ? 'tool' : message.role,
      text: messageText(message.content), artifactRefs: [], createdAt,
      ...(runId ? { runId } : {}), ...(tool ? { tool } : {}),
      ...(aborted ? { aborted: true, incomplete: true } : {}),
    };
    events.push({ eventId: `${conversationId}:e:${entry.id}:message.completed${index ? `:${index}` : ''}`,
      conversationId, occurredAt, type: 'message.completed', payload, ...(runId ? { runId } : {}) });
  }
  if (entry.kind === 'aimo.receipt' && !entry.model?.length) {
    events.push({ eventId: `${conversationId}:e:${entry.id}:message.completed`, conversationId,
      occurredAt, type: 'message.completed', payload: {
        messageId: `${conversationId}:m:e:${entry.id}`, role: 'tool', text: JSON.stringify(entry.data ?? null),
        artifactRefs: [], createdAt: occurredAt,
      } });
  }
  return events;
}

export function projectLive(
  conversationId: string, live: Readonly<JsonObject> | undefined,
  offsets: Record<string, LiveOffset>, occurredAt: string,
): ProjectionEventDraft[] {
  const events: ProjectionEventDraft[] = [];
  const emit = (taskId: string, attempt: number, text: string, timestamp: number, messageId: string, runId: string) => {
    const key = liveKey(taskId, attempt);
    const previous = offsets[key];
    if (previous?.completed) return;
    let offset = previous?.offset ?? 0;
    while (offset < text.length) {
      let end = Math.min(text.length, offset + 32768);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end]!)) end--;
      const delta = text.slice(offset, end);
      events.push({ eventId: `${conversationId}:l:${taskId}:${attempt}:${offset}`, conversationId, runId,
        occurredAt, type: 'message.delta', payload: { messageId, delta, offset } });
      offset += delta.length;
    }
    offsets[key] = { taskId, attempt, offset: Math.max(offset, previous?.offset ?? 0), timestamp, completed: false };
  };
  const run = live?.run as { taskId: number } | undefined;
  const generation = live?.generation as { attempt: number; message?: { content: unknown; timestamp: number } } | undefined;
  if (run && generation?.message) {
    const taskId = String(run.taskId);
    const completed = Object.values(offsets).filter(value => value.taskId === taskId && value.completed);
    if (!completed.some(value => value.timestamp === generation.message!.timestamp)) {
      const attempt = projectionAttempt(offsets, taskId, generation.message.timestamp, generation.attempt);
      emit(taskId, attempt, messageText(generation.message.content), generation.message.timestamp,
        liveMessageId(conversationId, taskId, attempt), taskId);
    }
  }
  const tools = live?.tools as { callId: string; taskId?: number; output?: string; status: string }[] | undefined;
  for (const tool of tools ?? []) {
    if (tool.status !== 'done' && tool.output !== undefined) {
      const identity = toolIdentity(tool.callId);
      emit(`tool-${identity}`, 1, tool.output, 0, `${conversationId}:m:tool:${identity}`,
        String(run?.taskId ?? tool.taskId ?? `tool-${identity}`));
    }
  }
  return events;
}

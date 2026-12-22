// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { RunRecord } from '../records.js';
import type { Store } from '../store.js';
import type { ProjectionEventDraft } from './projector-store.js';
import { userInputProjectionKey, type UserInputProjection } from './run-inputs.js';

export function mapProjectionRun(store: Pick<Store, 'get'>, conversationId: string, event: ProjectionEventDraft): ProjectionEventDraft | undefined {
  if (event.type === 'message.completed' && event.payload.role === 'user') {
    const input = store.get<UserInputProjection>('durable_user_input', userInputProjectionKey(conversationId, event.payload.text));
    if (input && store.get<RunRecord>('run', input.runId)?.run.conversationId === conversationId) {
      return { ...event, runId: input.runId, payload: { ...event.payload, text: input.text, runId: input.runId, artifactRefs: input.artifactRefs } };
    }
  }
  if (event.type !== 'message.completed' && event.type !== 'message.delta' || !event.runId) return event;
  const direct = store.get<RunRecord>('run', event.runId);
  const runId = direct ? event.runId : store.get<string>('durable_task_run', event.runId);
  const record = runId ? store.get<RunRecord>('run', runId) : undefined;
  const authorizedRun = record?.run.conversationId === conversationId ? runId : undefined;
  if (event.type === 'message.delta') {
    if (!authorizedRun) return undefined;
    return { ...event, runId: authorizedRun };
  }
  const { runId: _eventRun, ...draft } = event;
  const { runId: _messageRun, ...message } = event.payload;
  return authorizedRun ? { ...draft, runId: authorizedRun, payload: { ...message, runId: authorizedRun } } : { ...draft, payload: message };
}

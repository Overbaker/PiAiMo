// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { apiText } from './api.text.js';
import { eventsText as text } from './events.text.js';
import { assertResponse, parseJson } from '@aimo/contracts/events';
import type { Conversation, Message, ProductEvent, Run, RunReceipt } from '@aimo/contracts/events';
import { readApiResponse, routeUrl } from './api.js';

/** Applies a conversation event stream to a snapshot exactly once; the protocol oracle for event replay tests. */
export class EventProjection {
  cursor: number;
  messages: Message[];
  private seen = new Set<string>();
  constructor(snapshot: Conversation) { this.cursor = snapshot.eventCursor; this.messages = structuredClone(snapshot.messages); }
  accept(event: ProductEvent): 'applied' | 'duplicate' | 'resync' {
    if (event.sequence <= this.cursor || this.seen.has(event.eventId)) return 'duplicate';
    if (event.sequence !== this.cursor + 1) return 'resync';
    if (event.type === 'message.delta') {
      let message = this.messages.find((candidate) => candidate.messageId === event.payload.messageId);
      if (!message) { message = { messageId: event.payload.messageId, runId: event.runId, role: 'assistant', text: '', artifactRefs: [], createdAt: event.occurredAt }; this.messages.push(message); }
      if (event.payload.offset > message.text.length) return 'resync';
      if (event.payload.offset === message.text.length) message.text += event.payload.delta;
      else if (message.text.slice(event.payload.offset, event.payload.offset + event.payload.delta.length) !== event.payload.delta) return 'resync';
    }
    if (event.type === 'message.completed') {
      const index = this.messages.findIndex((message) => message.messageId === event.payload.messageId);
      if (index < 0) {
        const first = event.payload.taskPlan ? this.messages.findIndex(m => m.runId === event.runId && m.role !== 'user') : -1;
        if (first >= 0) this.messages.splice(first, 0, structuredClone(event.payload)); else this.messages.push(structuredClone(event.payload));
      } else this.messages[index] = structuredClone(event.payload);
    }
    this.cursor = event.sequence;
    this.seen.add(event.eventId);
    if (this.seen.size > 2048) this.seen.delete(this.seen.values().next().value!);
    return 'applied';
  }
}

export function runLabel(run: Pick<RunReceipt, 'phase' | 'outcome'>): string {
  if (run.phase === 'terminal') return { succeeded: text.succeeded, failed: text.failed, blocked: text.blocked, cancelled: text.cancelled, abandoned: text.abandoned }[run.outcome ?? 'failed'];
  return { accepted: text.accepted, running: text.running, waiting_input: text.waitingInput, cancelling: text.cancelling, interrupted: text.interrupted, recovery_required: text.recoveryRequired }[run.phase];
}

/**
 * Executions whose host outcome is known but whose outputs never arrived, and whose failure has
 * already survived a reconciliation.
 *
 * These are what pin a run in `recovery_required` with no way out: the only offered recovery is
 * the reconcile that already failed (2026-09-14 execution dd9cee85, run 376868cb).
 */
export function closableTransfers(run: Pick<Run, 'phase' | 'executionSummaries'> | null | undefined): Run['executionSummaries'] {
  if (!run || !['interrupted', 'recovery_required'].includes(run.phase)) return [];
  return run.executionSummaries.filter(execution =>
    execution.outcome !== 'unknown'
    && execution.resultCompleteness === 'incomplete'
    && !execution.transferClosed
    && !!execution.error);
}

/** Fetch streaming allows expired-cursor responses to return an explicit authoritative snapshot. */
export class EventStreamEnded extends Error {
  constructor() { super(text.ended); }
}

export async function subscribeEvents(conversationId: string, after: number, options: { signal: AbortSignal; onEvent: (event: ProductEvent) => void; onSnapshot: (snapshot: Conversation) => void; onConnected?: () => void }): Promise<void> {
  const response = await fetch(routeUrl('conversationEvents', { id: conversationId }, { after }), { headers: { Accept: 'text/event-stream' }, credentials: 'same-origin', signal: options.signal });
  if (options.signal.aborted) return;
  if (response.status === 409) {
    const value = parseJson<{ snapshot?: unknown }>(await response.text());
    if (options.signal.aborted) return;
    if (!value.snapshot) throw new Error(text.expiredCursor);
    options.onSnapshot(assertResponse<Conversation>('Conversation', value.snapshot));
    return;
  }
  if (!response.ok) await readApiResponse(response, apiText.request);
  if (!response.body) throw new Error(text.disconnected);
  options.onConnected?.();
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  const cancel = () => { void reader.cancel().catch(() => {}); };
  options.signal.addEventListener('abort', cancel, { once: true });
  try {
  while (!options.signal.aborted) {
    const chunk = await reader.read();
    if (options.signal.aborted) return;
    if (chunk.done) {
      if (buffer.trim()) throw new Error(text.incompleteMessage);
      throw new EventStreamEnded();
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    if (buffer.length > 4_194_304) throw new Error(text.messageLimit);
    buffer = buffer.replace(/\r\n/g, '\n');
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      // Unknown event kinds fail here and the caller resynchronizes the snapshot; no invented state.
      options.onEvent(assertResponse<ProductEvent>('ProductEvent', parseJson(data)));
    }
  }
  } finally {
    options.signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { canonicalJson } from '@aimo/host-api';
import type { StatusDocument } from '@aimo/host-api';
import type { JsonObject } from '@earendil-works/pi-durable';
import { projectEntry, projectLive, type ProjectionMapping } from './projector-events.js';
import { projectionDocumentKinds, type ProjectionSource } from '../runtime/projection.js';
import { ProjectionEventStore, type ProjectionEventDraft } from './projector-store.js';
import { ProjectionValidationError } from './validation-error.js';

export { createDurableProjectionSource } from '../runtime/projection.js';
export type { ProjectionSource, ProjectionDocumentKind } from '../runtime/projection.js';
export type { ProjectionMapping, RuntimeProjectionState, CompletedProjectionMessage } from './projector-events.js';
export { ProjectionEventStore } from './projector-store.js';

export interface CancellationProjectionLink {
  executionId: string;
  cancelState?: 'requested' | 'already_settled';
  cancelRequested?: boolean;
}

export interface ProjectionRetryOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  schedule?(work: () => void, delayMs: number): () => void;
}

export class DurableProjector {
  private tail: Promise<unknown> = Promise.resolve();
  private starting?: Promise<void>;
  private unwatch?: () => Promise<void>;
  private closed = false;
  private retryCount = 0;
  private cancelRetry?: () => void;
  private readonly validationFailures = new Set<string>();

  constructor(
    readonly conversationId: string,
    private readonly source: ProjectionSource,
    private readonly events: ProjectionEventStore,
    private readonly mapping: ProjectionMapping,
    private readonly clock: () => number = Date.now,
    private readonly onError: (error: unknown) => void = error => { console.error('Durable projection failed:', error); },
    private readonly retry: ProjectionRetryOptions = {},
  ) {}

  wake(): Promise<void> {
    if (this.closed) return Promise.resolve();
    const next = this.tail.catch(() => {}).then(async () => {
      if (this.closed) return;
      try {
        const deferred = await this.project();
        if (deferred) this.scheduleRetry();
        else { this.retryCount = 0; this.cancelRetry?.(); this.cancelRetry = undefined; }
      } catch (error) {
        if (error instanceof ProjectionValidationError) {
          this.cancelRetry?.(); this.cancelRetry = undefined;
          const key = canonicalJson([error.eventId, error.message]);
          if (!this.validationFailures.has(key)) {
            this.validationFailures.add(key);
            this.onError(error);
          }
        } else {
          this.scheduleRetry();
          this.onError(error);
        }
        throw error;
      }
    });
    this.tail = next;
    return next;
  }

  start(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('Projector is closed.'));
    this.starting ??= (async () => {
      const unwatch = await this.source.watch(() => this.wake().catch(() => {}));
      if (this.closed) { await unwatch(); return; }
      this.unwatch = unwatch;
      try { await this.wake(); }
      catch (error) { this.closed = true; this.cancelRetry?.(); this.cancelRetry = undefined; await unwatch(); this.unwatch = undefined; throw error; }
    })();
    return this.starting;
  }

  async stop(): Promise<void> {
    this.closed = true;
    this.cancelRetry?.(); this.cancelRetry = undefined;
    await this.starting?.catch(() => {});
    await this.unwatch?.();
    await this.tail.catch(() => {});
    this.unwatch = undefined;
  }

  private scheduleRetry(): void {
    if (this.closed || this.cancelRetry) return;
    const delay = Math.min(this.retry.maxDelayMs ?? 30_000, (this.retry.initialDelayMs ?? 100) * 2 ** Math.min(this.retryCount++, 20));
    const schedule = this.retry.schedule ?? ((work: () => void, delayMs: number) => {
      const timer = setTimeout(work, delayMs); timer.unref(); return () => clearTimeout(timer);
    });
    this.cancelRetry = schedule(() => {
      this.cancelRetry = undefined;
      void this.wake().catch(() => {});
    }, delay);
  }

  private async project(): Promise<boolean> {
    let deferred = false;
    const before = this.events.checkpoint(this.conversationId);
    const documents = await this.source.documents();
    const entries = await this.source.entries(before.lastEntryId);
    const occurredAt = new Date(this.clock()).toISOString();
    this.events.transaction(persist => {
      const append = (event: ProjectionEventDraft) => {
        const mapped = this.mapping.event ? this.mapping.event(event) : event;
        if (!mapped) return false;
        persist(mapped);
        return true;
      };
      const checkpoint = this.events.checkpoint(this.conversationId);
      for (const entry of [...entries].sort((a, b) => a.id - b.id)) {
        if (entry.id <= checkpoint.lastEntryId) continue;
        const mapped = this.mapping.entry?.(entry, occurredAt)
          ?? projectEntry(this.conversationId, entry, checkpoint, documents['pi.live'], occurredAt);
        for (const event of mapped) append(event);
        checkpoint.lastEntryId = entry.id;
      }
      for (const kind of projectionDocumentKinds) {
        const document = documents[kind];
        const hash = document === undefined ? null : createHash('sha256').update(canonicalJson(document)).digest('hex');
        const previous = checkpoint.documents[kind];
        if (previous?.hash === hash || (!previous && hash === null)) continue;
        const sequence = (previous?.sequence ?? 0) + 1;
        const eventId = (eventKind: string) => `${this.conversationId}:d:${kind}:${sequence}:${eventKind}`;
        if (kind === 'aimo.status') {
          append({ eventId: eventId('conversation.runtime'), conversationId: this.conversationId,
            occurredAt, type: 'conversation.runtime', payload: this.mapping.runtime(document) });
          for (const event of this.mapping.statusEvents?.(document as unknown as StatusDocument, eventId, occurredAt) ?? []) append(event);
        } else if (kind === 'aimo.snapshot' && document) {
          append({ eventId: eventId('snapshot.refreshed'), conversationId: this.conversationId,
            occurredAt, type: 'snapshot.refreshed', payload: this.mapping.snapshot(document) });
        } else if (kind === 'aimo.questions' && document) {
          for (const event of this.mapping.questions?.(document, eventId, occurredAt) ?? []) append(event);
        } else if (kind === 'aimo.execution_links') {
          const cancellations = structuredClone(previous?.cancellations ?? {});
          const requests = new Set(document ? cancellationRequests(document) : []);
          for (const executionId of requests) {
            const before = cancellations[executionId];
            if (before?.requested) continue;
            const ordinal = (before?.ordinal ?? 0) + 1;
            const event: ProjectionEventDraft = { eventId: `${this.conversationId}:c:${executionId}:${ordinal}:execution.cancel_requested`,
              conversationId: this.conversationId, occurredAt, type: 'execution.cancel_requested', executionId,
              payload: { executionId, cancelState: 'requested' } };
            if (append(event)) cancellations[executionId] = { ordinal, requested: true };
          }
          for (const [id, state] of Object.entries(cancellations)) if (!requests.has(id)) state.requested = false;
          checkpoint.documents[kind] = { hash, sequence, cancellations };
          continue;
        }
        checkpoint.documents[kind] = { hash, sequence };
      }
      const offsets = structuredClone(checkpoint.liveOffsets);
      const deferredTasks = new Set<string>();
      for (const event of projectLive(this.conversationId, documents['pi.live'], offsets, occurredAt)) {
        if (!append(event) && event.type === 'message.delta') { deferredTasks.add(event.payload.messageId); deferred = true; }
      }
      for (const [key, offset] of Object.entries(offsets)) {
        if (!deferredTasks.has(`${this.conversationId}:m:${offset.taskId}:${offset.attempt}`)
          && !deferredTasks.has(`${this.conversationId}:m:tool:${offset.taskId.replace(/^tool-/, '')}`)) checkpoint.liveOffsets[key] = offset;
      }
      this.events.saveCheckpoint(this.conversationId, checkpoint);
    });
    return deferred;
  }
}

function cancellationRequests(document: Readonly<JsonObject>): string[] {
  const links = document.links as Record<string, CancellationProjectionLink> | undefined;
  return Object.values(links ?? {}).filter(link => link.cancelState === 'requested' || link.cancelRequested === true)
    .map(link => link.executionId).sort();
}

export async function startDurableProjectors(projectors: readonly DurableProjector[]): Promise<() => Promise<void>> {
  try { for (const projector of projectors) await projector.start(); }
  catch (error) { await Promise.all(projectors.map(projector => projector.stop())); throw error; }
  return async () => { await Promise.all(projectors.map(projector => projector.stop())); };
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from 'node:sqlite';
import { assertContract, type ProductEvent } from '@aimo/host-api';
import { ProjectionValidationError } from './validation-error.js';
export interface ProjectionStoragePort {
  db: DatabaseSync;
  transaction<T>(work: () => T): T;
  get<T>(bucket: string, id: string): T | undefined;
  put(bucket: string, id: string, value: unknown): void;
  events: { emit(name: string, event: ProductEvent): unknown };
  retainedEvents: number;
}

export interface DocumentProjectionState {
  hash: string | null; sequence: number;
  cancellations?: Record<string, { ordinal: number; requested: boolean }>;
}
export interface LiveOffset {
  taskId: string;
  attempt: number;
  offset: number;
  timestamp: number;
  completed: boolean;
}
export interface ProjectionCheckpoint {
  lastEntryId: number;
  documents: Record<string, DocumentProjectionState>;
  liveOffsets: Record<string, LiveOffset>;
}
export type ProjectionEventDraft = ProductEvent extends infer E
  ? E extends ProductEvent ? Omit<E, 'schemaVersion' | 'sequence'> : never : never;

export function installProjectionSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS durable_projection (
      conversation_id TEXT PRIMARY KEY NOT NULL,
      last_entry_id INTEGER NOT NULL,
      doc_state_json TEXT NOT NULL,
      live_offsets_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS durable_event_identity (
      event_id TEXT PRIMARY KEY NOT NULL
    );
  `);
}

export class ProjectionEventStore {
  constructor(
    private readonly store: ProjectionStoragePort,
    private readonly validate: (event: ProductEvent) => void = event => { assertContract('ProductEvent', event); },
  ) {
    installProjectionSchema(store.db);
  }

  get db(): DatabaseSync { return this.store.db; }

  checkpoint(conversationId: string): ProjectionCheckpoint {
    const row = this.db.prepare('SELECT * FROM durable_projection WHERE conversation_id=?').get(conversationId);
    return row ? {
      lastEntryId: row.last_entry_id as number,
      documents: JSON.parse(row.doc_state_json as string) as ProjectionCheckpoint['documents'],
      liveOffsets: JSON.parse(row.live_offsets_json as string) as ProjectionCheckpoint['liveOffsets'],
    } : { lastEntryId: 0, documents: {}, liveOffsets: {} };
  }

  saveCheckpoint(conversationId: string, checkpoint: ProjectionCheckpoint): void {
    if (!this.db.isTransaction) throw new Error('Projection checkpoint requires an event transaction.');
    this.db.prepare(`INSERT INTO durable_projection VALUES(?,?,?,?)
      ON CONFLICT(conversation_id) DO UPDATE SET last_entry_id=excluded.last_entry_id,
        doc_state_json=excluded.doc_state_json, live_offsets_json=excluded.live_offsets_json`)
      .run(conversationId, checkpoint.lastEntryId, JSON.stringify(checkpoint.documents), JSON.stringify(checkpoint.liveOffsets));
  }

  transaction(work: (append: (draft: ProjectionEventDraft) => void) => void): ProductEvent[] {
    if (this.db.isTransaction) throw new Error('Projection events require an outermost transaction.');
    const committed: ProductEvent[] = [];
    this.store.transaction(() => work(draft => {
      const inserted = this.db.prepare('INSERT OR IGNORE INTO durable_event_identity VALUES(?)').run(draft.eventId);
      if (!inserted.changes) return;
      const sequence = (this.store.get<number>('cursor', draft.conversationId) ?? 0) + 1;
      const event: ProductEvent = { ...draft, schemaVersion: 'aimo/events/v1', sequence };
      try { this.validate(event); }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'invalid_contract') throw new ProjectionValidationError(draft, error);
        throw error;
      }
      this.store.put('cursor', draft.conversationId, sequence);
      if (draft.type === 'message.completed') this.store.put('durable_message', draft.payload.messageId,
        { ...draft.payload, conversationId: draft.conversationId });
      if (draft.type === 'message.delta') {
        const before = this.store.get<import('@aimo/host-api').Message>('durable_message', draft.payload.messageId);
        this.store.put('durable_message', draft.payload.messageId, { ...before, messageId: draft.payload.messageId,
          role: before?.role ?? 'assistant', text: (before?.text ?? '').slice(0, draft.payload.offset) + draft.payload.delta,
          artifactRefs: before?.artifactRefs ?? [], createdAt: before?.createdAt ?? draft.occurredAt,
          conversationId: draft.conversationId, ...(draft.runId ? { runId: draft.runId } : {}) });
      }
      this.db.prepare('INSERT INTO events VALUES(?,?,?)').run(draft.conversationId, sequence, JSON.stringify(event));
      this.db.prepare('DELETE FROM events WHERE conversation_id=? AND sequence<=?')
        .run(draft.conversationId, sequence - this.store.retainedEvents);
      committed.push(event);
    }));
    for (const event of committed) this.store.events.emit(event.conversationId, event);
    return committed;
  }
}

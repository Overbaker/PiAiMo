// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext } from '@aimo/host-api';
import type { ConversationRuntime } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import type { ConversationRecord } from '../records.js';
import { fail, type Store } from '../store.js';

export interface ConversationRuntimeMetadata {
  runtime: ConversationRuntime;
  frozen: boolean;
  durableId?: string;
  handoff?: string;
}

export class ConversationRuntimeTable {
  constructor(readonly store: Store) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS durable_cutover(project_id TEXT PRIMARY KEY, plan_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS durable_conversations (
      conversation_id TEXT PRIMARY KEY, runtime TEXT NOT NULL CHECK(runtime IN ('legacy-0.85','durable-1')),
      frozen INTEGER NOT NULL DEFAULT 0 CHECK(frozen IN (0,1)), durable_id TEXT UNIQUE, handoff TEXT
    );
    CREATE TRIGGER IF NOT EXISTS durable_conversation_runtime_immutable BEFORE UPDATE OF runtime ON durable_conversations
      WHEN NEW.runtime != OLD.runtime BEGIN SELECT RAISE(ABORT,'Conversation runtime is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS durable_conversation_frozen_monotonic BEFORE UPDATE OF frozen ON durable_conversations
      WHEN OLD.frozen = 1 AND NEW.frozen = 0 BEGIN SELECT RAISE(ABORT,'Frozen conversation cannot be thawed'); END;`);

  }

  read(conversationId: string): ConversationRuntimeMetadata {
    const row = this.store.db.prepare('SELECT * FROM durable_conversations WHERE conversation_id=?').get(conversationId);
    if (!row) fail(404, 'conversation_not_found', 'validation', 'Conversation runtime metadata is missing.');
    return { runtime: row.runtime as ConversationRuntime, frozen: row.frozen === 1,
      ...(row.durable_id === null ? {} : { durableId: String(row.durable_id) }),
      ...(row.handoff === null ? {} : { handoff: String(row.handoff) }) };
  }

  insert(conversationId: string, metadata: ConversationRuntimeMetadata): void {
    assertContract('ConversationRuntime', metadata.runtime);
    this.store.db.prepare('INSERT INTO durable_conversations(conversation_id,runtime,frozen,durable_id,handoff) VALUES (?,?,?,?,?)')
      .run(conversationId, metadata.runtime, Number(metadata.frozen), metadata.durableId ?? null, metadata.handoff ?? null);
  }

  complete(conversationId: string, durableId: string): void {
    this.store.db.prepare('UPDATE durable_conversations SET durable_id=? WHERE conversation_id=? AND durable_id IS NULL AND runtime=?')
      .run(durableId, conversationId, 'durable-1');
  }

  removePending(conversationId: string): void {
    this.store.transaction(() => {
      const row = this.store.db.prepare("SELECT 1 FROM durable_conversations WHERE conversation_id=? AND runtime='durable-1' AND durable_id IS NULL").get(conversationId);
      if (!row) return;
      this.store.delete('conversation', conversationId);
      this.store.db.prepare('DELETE FROM durable_conversations WHERE conversation_id=?').run(conversationId);
    });
  }

  recoverPending(admissions: readonly { durableId: string; context: HostContext }[] = []): void {
    const rows = this.store.db.prepare("SELECT conversation_id FROM durable_conversations WHERE runtime='durable-1' AND durable_id IS NULL").all();
    for (const row of rows) {
      const conversationId = String(row.conversation_id);
      const matches = admissions.filter(admission => admission.context.conversationId === conversationId);
      if (matches.length > 1) throw new Error(`Multiple Durable admissions for conversation ${conversationId}`);
      const admission = matches[0];
      if (!admission) { this.removePending(conversationId); continue; }
      const record = this.store.require<ConversationRecord>('conversation', conversationId);
      if (record.summary.projectId !== admission.context.projectId || record.principalId !== admission.context.principalId) {
        throw new Error(`Durable admission identity conflicts with conversation ${conversationId}`);
      }
      this.complete(conversationId, admission.durableId);
    }
  }

  freeze(conversationId: string): void {
    this.read(conversationId);
    this.store.db.prepare('UPDATE durable_conversations SET frozen=1 WHERE conversation_id=?').run(conversationId);
  }

  assertMutable(conversationId: string): void {
    const metadata = this.read(conversationId);
    if (metadata.frozen) fail(409, 'conversation_frozen', 'conflict', 'This conversation is read-only. Continue it through a handoff.');
    if (metadata.runtime !== 'durable-1') fail(410, 'runtime_unsupported', 'capability', 'This conversation cannot execute on the Durable runtime.');
    if (metadata.runtime === 'durable-1' && !metadata.durableId) fail(503, 'durable_unavailable', 'capability', 'Conversation admission is incomplete.');
  }
}

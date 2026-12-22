// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Context } from '@earendil-works/chord';
import type {
  CommitObserver, CommitPublication, ConversationDocToken, ConversationId, Cursor, EntryId, EntryRecord, Harness, JsonObject, Storage,
} from '@earendil-works/pi-durable';

export function guardCommitObserver(
  harness: object,
  advance: (publication: CommitPublication, context: Context, report: (error: unknown) => void) => unknown,
  onError?: (error: unknown) => unknown,
): CommitObserver['advance'] {
  return (publication, context) => {
    const report = (error: unknown): void => {
      try {
        const host = harness as { report?: (error: unknown, info: { kind: 'listener_error' }, context: Context) => unknown };
        const result = onError ? onError(error) : typeof host.report === 'function'
          ? host.report(error, { kind: 'listener_error' }, context) : console.error(error);
        void Promise.resolve(result).catch(reportError => console.error(error, reportError));
      } catch (reportError) { console.error(error, reportError); }
    };
    try { void Promise.resolve(advance(publication, context, report)).catch(report); }
    catch (error) { report(error); }
  };
}

export const projectionDocumentKinds = ['aimo.status', 'aimo.execution_links', 'aimo.snapshot', 'pi.live', 'aimo.questions'] as const;
export type ProjectionDocumentKind = typeof projectionDocumentKinds[number];
export interface ProjectionSource {
  entries(afterEntryId: number): Promise<readonly EntryRecord[]>;
  documents(): Promise<Record<ProjectionDocumentKind, Readonly<JsonObject> | undefined>>;
  watch(wake: () => Promise<void>): Promise<() => Promise<void>>;
}

export function createDurableProjectionSource(options: {
  harness: Pick<Harness, 'snapshot' | 'conversation' | 'observeCommits'>;
  storage: Pick<Storage, 'scanEntries'>;
  conversationId: ConversationId;
  documents: Record<ProjectionDocumentKind, ConversationDocToken<JsonObject>>;
  context: Context;
  pageSize?: number;
}): ProjectionSource {
  const { harness, storage, conversationId, documents, context, pageSize = 128 } = options;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error('Projection page size must be positive.');
  return {
    async entries(afterEntryId) {
      const entries: EntryRecord[] = [];
      let cursor: Cursor | undefined;
      do {
        const page = await storage.scanEntries({ conversationId, minEntryId: (afterEntryId + 1) as EntryId }, pageSize, cursor, context);
        entries.push(...page.items);
        cursor = page.next;
      } while (cursor !== undefined);
      return entries.sort((a, b) => a.id - b.id);
    },
    async documents() {
      const values = await Promise.all(projectionDocumentKinds.map(kind => harness.snapshot(documents[kind], conversationId, context)));
      return Object.fromEntries(projectionDocumentKinds.map((kind, index) => [kind, values[index]])) as
        Record<ProjectionDocumentKind, Readonly<JsonObject> | undefined>;
    },
    async watch(wake) {
      const conversation = await harness.conversation(conversationId, context);
      if (!conversation) throw new Error('Durable projection conversation is missing.');
      const watch = await conversation.watch(context);
      watch.start(async () => { await wake(); });
      // Pi's conversation view mounts only its own documents. Extension-only commits
      // (notably a blocking question) must wake projection without waiting for a model entry.
      const unwatchDocuments = harness.observeCommits({ advance: guardCommitObserver(harness, (publication, _context, report) => {
        if (publication.changes.some(change => change.type === 'document' && change.conversationId === conversationId
          && projectionDocumentKinds.includes(change.record.kind as ProjectionDocumentKind))) void Promise.resolve(wake()).catch(report);
      }), end() {} });
      return async () => { unwatchDocuments.detach(); await watch.stop(); };
    },
  };
}

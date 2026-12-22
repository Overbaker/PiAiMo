// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Context } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineDoc, type Session, type Task, type ConversationId, type Cursor, type TaskId } from '@earendil-works/pi-durable';
import type { ExecutionIdentityRecord, DurablePair, DurableLinkBridge } from '@aimo/host-api';
import type { ExecutionIntent, HostContext, JsonValue, OperationCatalogBinding } from '@aimo/host-api';
import { RuntimeIdentity } from './documents.js';

export type TrackerInput = { executionId: string; tenant: string; projectId: string; conversationId: string };
type StoredLink = { identity?: { tenant: string; projectId: string; conversationId: string; taskId: string; callId: string }; executionId: string; conversationId: string; targetRef: string; identityKey: string; commandDigest: string; trackerTaskId: string;
  pairId: string; linkSeq: number; state: 'linked' | 'orphaned'; settled?: boolean; settlementRevision?: number; outcome?: 'unknown'; unresolved?: boolean };
type Links = { links: Record<string, StoredLink> };
type LinkIndex = { conversations: Record<string, number> };

export const HostPairDoc = defineDoc<{ pairId: string; linkSeq: number }>({ checkpointWhen: () => false, kind: 'aimo.pair', version: 1,
  scope: 'session', initial: () => ({ pairId: '', linkSeq: 0 }) });
export const HostExecutionLinksDoc = defineDoc<Links>({ checkpointWhen: () => false, kind: 'aimo.execution_links', version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ links: {} }) });
export const HostLinkIndexDoc = defineDoc<LinkIndex>({ checkpointWhen: () => false, kind: 'aimo.execution_link_index', version: 1,
  scope: 'session', initial: () => ({ conversations: {} }) });
export const HostUnresolvedDoc = defineDoc<{ executions: { executionId: string; targetRef: string; conversationId: string; outcome: 'unknown' }[] }>({ checkpointWhen: () => false,
  kind: 'aimo.unresolved', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ executions: [] }),
});

const HostStatusDoc = defineDoc<{ state: string; runningExecutions: number; stopRevision: number; revision: number }>({ checkpointWhen: () => false,
  kind: 'aimo.status', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ state: 'idle', runningExecutions: 0, stopRevision: 0, revision: 0 }),
});

const ReceiptStatesDoc = defineDoc<{ receipts: Record<string, { state: string }> }>({ checkpointWhen: () => false,
  kind: 'aimo.receipts', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ receipts: {} }),
});

export const HostExecutionIntentsDoc = defineDoc<{ intents: Record<string, { taskId: string; callId: string; catalogBinding?: OperationCatalogBinding; commandDigest: string; normalizedCommand: JsonValue }> }>({ checkpointWhen: () => false,
  kind: 'aimo.execution_intents', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ intents: {} }),
});

export class DurableExecutionLinks<S extends { phase: string }, R, H extends object> implements DurableLinkBridge {
  constructor(private readonly session: Pick<Session, 'commit' | 'snapshot'>,
    private readonly tracker: Task<TrackerInput, S, R, H>,
    private readonly targetRef: (executionId: string) => string,
    private readonly conversationId: (logicalId: string) => ConversationId,
    private readonly writeContext: (context: HostContext, intent: ExecutionIntent) => Context,
  ) {}

  async read() {
    return this.session.commit(async tx => {
      const pair = await tx.doc(HostPairDoc);
      const index = await tx.doc(HostLinkIndexDoc);
      const links = [];
      for (const conversationId of new Set(Object.values(index.conversations))) {
        const document = await tx.doc(HostExecutionLinksDoc, conversationId as ConversationId);
        const identity = await tx.doc(RuntimeIdentity, conversationId as ConversationId);
        const intents = await tx.doc(HostExecutionIntentsDoc, conversationId as ConversationId);
        for (const link of Object.values(document.links)) {
          const intent = intents.intents[link.identityKey];
          links.push({ executionId: link.executionId, linkState: link.state, identityKey: link.identityKey, commandDigest: link.commandDigest, targetRef: link.targetRef,
            identity: link.identity ? { ...link.identity } : (intent ? { tenant: identity.tenant, projectId: identity.projectId, conversationId: link.conversationId,
              taskId: intent.taskId, callId: intent.callId } : undefined) });
        }
      }
      return { pair: { pairId: pair.pairId || 'unpaired', linkSeq: pair.linkSeq }, links };
    }, BACKGROUND_CONTEXT);
  }

  async commitIntent(context: HostContext, intent: ExecutionIntent): Promise<void> {
    const commitContext = this.writeContext(context, intent);
    await this.session.commit(async tx => {
      const document = await tx.doc(HostExecutionIntentsDoc, this.conversationId(context.conversationId));
      const previous = document.intents[intent.identityKey];
      if (previous && previous.commandDigest !== intent.commandDigest) {
        throw Object.assign(new Error('This Durable call already committed a different command.'), { code: 'identity_conflict' });
      }
      if (!previous) document.intents[intent.identityKey] = { ...(intent.catalogBinding ? { catalogBinding: structuredClone(intent.catalogBinding) } : {}), taskId: intent.identity.taskId, callId: intent.identity.callId,
        commandDigest: intent.commandDigest, normalizedCommand: intent.normalizedCommand };
    }, commitContext);
  }

  async ensureLinkAndTracker(record: ExecutionIdentityRecord, pair: DurablePair): Promise<void> {
    await this.session.commit(async tx => {
      const conversationId = this.conversationId(record.identity.conversationId);
      const document = await tx.doc(HostExecutionLinksDoc, conversationId);
      const index = await tx.doc(HostLinkIndexDoc);
      const checkpoint = await tx.doc(HostPairDoc);
      const existing = document.links[record.executionId];
      if (existing && (existing.identityKey !== record.identityKey || existing.commandDigest !== record.commandDigest || existing.state === 'orphaned')) {
        throw new Error('Durable execution link conflicts with its ledger identity.');
      }
      if (!existing) {
        let trackerTaskId: TaskId | undefined;
        let cursor: Cursor | undefined;
        do {
          const page = await tx.scanTasks({ conversationId, kind: this.tracker.definition.name, background: true }, 100, cursor);
          for (const task of page.items) {
            const input = task.input as Partial<TrackerInput>;
            if (input.executionId === record.executionId && input.tenant === record.identity.tenant
              && input.projectId === record.identity.projectId && task.owner === undefined) {
              if (trackerTaskId !== undefined) throw new Error('Multiple trackers already exist for this execution.');
              trackerTaskId = task.id;
            }
          }
          cursor = page.next;
        } while (cursor !== undefined);
        trackerTaskId ??= await tx.createTask(this.tracker, {
          executionId: record.executionId, tenant: record.identity.tenant, projectId: record.identity.projectId, conversationId: record.identity.conversationId,
        }, { conversationId, ownership: { kind: 'conversation' }, background: true });
        document.links[record.executionId] = { identity: { ...record.identity }, executionId: record.executionId, conversationId: record.identity.conversationId, targetRef: this.targetRef(record.executionId),
          identityKey: record.identityKey, commandDigest: record.commandDigest, trackerTaskId: String(trackerTaskId), ...pair, state: 'linked' };
      }
      const status = await tx.doc(HostStatusDoc, conversationId);
      const count = Object.values(document.links).filter(link => !link.settled).length;
      if (status.runningExecutions !== count) { status.runningExecutions = count; status.revision++; }
      index.conversations[record.executionId] = conversationId;
      if (checkpoint.pairId && checkpoint.pairId !== pair.pairId) throw new Error('Durable storage pair requires reconciliation.');
      checkpoint.pairId = pair.pairId;
      checkpoint.linkSeq = Math.max(checkpoint.linkSeq, pair.linkSeq);
    }, BACKGROUND_CONTEXT);
  }

  async orphan(executionId: string): Promise<void> {
    await this.session.commit(async tx => {
      const index = await tx.doc(HostLinkIndexDoc);
      const conversationId = index.conversations[executionId];
      if (conversationId === undefined) return;
      const document = await tx.doc(HostExecutionLinksDoc, conversationId as ConversationId);
      const link = document.links[executionId];
      if (link) {
        link.state = 'orphaned'; link.outcome = 'unknown'; link.unresolved = true; link.settled = false;
        const status = await tx.doc(HostStatusDoc, conversationId as ConversationId);
        const count = Object.values(document.links).filter(link => !link.settled).length;
        if (status.runningExecutions !== count) { status.runningExecutions = count; status.revision++; }
        const unresolved = await tx.doc(HostUnresolvedDoc, conversationId as ConversationId);
        if (!unresolved.executions.some(execution => execution.executionId === executionId)) {
          unresolved.executions.push({ executionId, targetRef: link.targetRef, conversationId: link.conversationId, outcome: 'unknown' });
        }
      }
    }, BACKGROUND_CONTEXT);
  }

  async receiptCommitted(receiptId: string): Promise<boolean> {
    const match = /^receipt:(.+):[0-9]+$/.exec(receiptId);
    if (!match) return false;
    const index = await this.session.snapshot(HostLinkIndexDoc, BACKGROUND_CONTEXT);
    const conversationId = index?.conversations[match[1]!];
    if (conversationId === undefined) return false;
    const receipts = await this.session.snapshot(ReceiptStatesDoc, conversationId as ConversationId, BACKGROUND_CONTEXT);
    return ['written', 'queued', 'placed'].includes(receipts?.receipts[receiptId]?.state ?? '');
  }

  async synchronizePair(pair: DurablePair): Promise<void> {
    await this.session.commit(async tx => {
      const checkpoint = await tx.doc(HostPairDoc);
      if (pair.linkSeq < checkpoint.linkSeq) throw new Error('Pair checkpoints must advance monotonically.');
      checkpoint.pairId = pair.pairId;
      checkpoint.linkSeq = pair.linkSeq;
    }, BACKGROUND_CONTEXT);
  }
}

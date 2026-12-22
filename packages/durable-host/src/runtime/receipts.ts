// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { nextStatus, type ExecutionReceipt, type HostApi, type HostContext, type JsonValue, type StatusEvent } from '@aimo/host-api';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { LiveDoc, type ConversationId, type Cursor, type Harness, type InputSubmissionDraft, type SubmissionRecord } from '@earendil-works/pi-durable';
import { RuntimeIdentity, RuntimeLinks, RuntimeReceipts, RuntimeStatus, type StoredReceipt } from './documents.js';
import { compatibleReceipt } from './receipt-compatibility.js';

export interface RuntimeGate {
  run<T>(context: HostContext, work: () => Promise<T>): Promise<T>;
}
export type ReceiptBoundary = 'submitting' | 'submitted' | 'recorded';
export interface ReceiptRuntimeOptions {
  writeContext?(context: HostContext): typeof BACKGROUND_CONTEXT;
  harness: Harness;
  host: HostApi;
  gate: RuntimeGate;
  conversationId(logicalId: string): ConversationId;
  onStop?(context: HostContext): Promise<void>;
  onReceipt?(context: HostContext, executionId: string, receipt: ExecutionReceipt): Promise<void>;
  crash?(boundary: ReceiptBoundary): void;
}
const passive = (state: string) => ['stopping', 'stopped', 'delivered'].includes(state);
const content = (receipt: JsonValue) => JSON.stringify({ type: 'aimo.receipt', receipt });
const stored = (receipt: ExecutionReceipt): JsonValue => JSON.parse(JSON.stringify(receipt)) as JsonValue;

export class ExecutionReceiptRuntime {
  constructor(private readonly options: ReceiptRuntimeOptions) {}

  async identity(conversationId: ConversationId): Promise<HostContext> {
    const identity = await this.options.harness.snapshot(RuntimeIdentity, conversationId, BACKGROUND_CONTEXT);
    if (!identity?.tenant || !identity.principalId || !identity.projectId || !identity.conversationId) {
      throw new Error('Tracker requires the committed conversation identity.');
    }
    return { ...identity };
  }

  async transition(context: HostContext, event: StatusEvent, error?: string): Promise<void> {
    await this.options.gate.run(context, () => this.transitionInGate(context, event, error));
  }

  async submit(context: HostContext, input: InputSubmissionDraft) {
    const commitContext = this.options.writeContext?.(context) ?? BACKGROUND_CONTEXT;
    return this.options.gate.run(context, async () => {
      const conversation = await this.options.harness.conversation(this.options.conversationId(context.conversationId), BACKGROUND_CONTEXT);
      if (!conversation) throw new Error('Execution conversation is missing.');
      await this.transitionInGate(context, 'user_input');
      return conversation.submit(input, commitContext);
    });
  }

  async transitionInGate(context: HostContext, event: StatusEvent, error?: string): Promise<void> {
    const commitContext = this.options.writeContext?.(context) ?? BACKGROUND_CONTEXT;
    await this.options.harness.commit(async tx => {
      const id = this.options.conversationId(context.conversationId);
      const status = await tx.doc(RuntimeStatus, id);
      if (['run_ended', 'provider_failed'].includes(event) && (await tx.doc(LiveDoc, id)).run) return;
      if (error && event === 'provider_failed') { status.error = error; status.revision++; }
      if (event === 'user_input' && status.error !== undefined) { delete status.error; status.revision++; }
      const next = nextStatus(status.state, event);
      if (next !== status.state) { status.state = next; status.revision++; }
    }, commitContext);
  }

  async deliver(context: HostContext, executionId: string, settlementRevision: number, receipt: ExecutionReceipt): Promise<void> {
    const commitContext = this.options.writeContext?.(context) ?? BACKGROUND_CONTEXT;
    const receiptId = `receipt:${executionId}:${settlementRevision}`;
    if (receipt.receiptId !== receiptId) throw new Error('Settlement receipt identity does not match its ledger revision.');
    await this.options.gate.run(context, async () => {
      const execution = await this.options.host.executions.get(context, executionId);
      if (!execution.ok) throw new Error(execution.error.message);
      if (!execution.value.receipt || execution.value.settlementRevision === undefined
        || execution.value.settlementRevision < settlementRevision) throw new Error('Receipt requires committed host settlement evidence.');
      if (execution.value.settlementRevision === settlementRevision && !compatibleReceipt(execution.value.receipt, receipt)) {
        throw new Error('Receipt content conflicts with the committed host settlement.');
      }
      if (execution.value.settlementRevision === settlementRevision) receipt = execution.value.receipt;
      const id = this.options.conversationId(context.conversationId);
      await this.options.onReceipt?.(context, executionId, receipt);
      await this.options.harness.commit(async tx => {
        const receipts = await tx.doc(RuntimeReceipts, id);
        const previous = receipts.receipts[receiptId];
        const value = stored(receipt);
        if (previous && !compatibleReceipt(previous.receipt as unknown as ExecutionReceipt, value as unknown as ExecutionReceipt)) throw new Error('Receipt revision has conflicting content.');
        if (previous) previous.receipt = value;
        receipts.receipts[receiptId] ??= { executionId, settlementRevision, receipt: value, state: 'pending' };
        const links = await tx.doc(RuntimeLinks, id);
        const link = links.links[executionId];
        if (link && link.settlementRevision === undefined) {
          link.settlementRevision = Math.max(0, ...Object.values(receipts.receipts)
            .filter(record => record.executionId === executionId && record.settlementRevision !== settlementRevision)
            .map(record => record.settlementRevision));
        }
        if (link && settlementRevision > (link.settlementRevision ?? 0)) {
          link.settled = receipt.outcome !== 'unknown';
          link.settlementRevision = settlementRevision;
        }
        const status = await tx.doc(RuntimeStatus, id);
        const count = Object.values(links.links).filter(link => !link.settled).length;
        if (status.runningExecutions !== count) { status.runningExecutions = count; status.revision++; }
      }, commitContext);
      await this.recoverLocked(context, receiptId);
      this.options.crash?.('recorded');
      const acknowledged = await this.options.host.executions.acknowledgeReceipt(context, executionId, settlementRevision);
      if (!acknowledged.ok) throw new Error(acknowledged.error.message);
    });
  }

  private async recoverLocked(context: HostContext, receiptId: string): Promise<void> {
    const commitContext = this.options.writeContext?.(context) ?? BACKGROUND_CONTEXT;
    const { harness } = this.options;
    const id = this.options.conversationId(context.conversationId);
    const workflowReceipt = this.options.host.designWorkflows?.ownsExecution?.(/^receipt:(.+):[0-9]+$/.exec(receiptId)?.[1] ?? '') ?? false;
    const before = await harness.commit(async tx => ({
      submission: await tx.submissionByRequest(id, receiptId),
      status: (await tx.doc(RuntimeStatus, id)).state,
    }), commitContext);
    if ((workflowReceipt || passive(before.status)) && before.submission?.status === 'queued') {
      await harness.abortSubmission(before.submission.id, commitContext, id);
    }
    const state = await harness.commit(async tx => {
      const submission = await tx.submissionByRequest(id, receiptId);
      const receipts = await tx.doc(RuntimeReceipts, id);
      const record = receipts.receipts[receiptId];
      if (!record || record.state === 'written' || record.state === 'placed') return 'done';
      const status = await tx.doc(RuntimeStatus, id);
      if (submission?.entry !== undefined) {
        this.applySubmission(record, submission);
        if (status.state === 'idle') { status.state = nextStatus(status.state, 'receipt_input_placed'); status.revision++; }
        return 'done';
      }
      if (submission?.status === 'queued' && !workflowReceipt && !passive(status.state)) {
        this.applySubmission(record, submission);
        return 'done';
      }
      if (submission?.status === 'unanswered' || record.state === 'withdrawn' || workflowReceipt || passive(status.state)) {
        if (submission?.status === 'queued') throw new Error('Queued receipt must be withdrawn before passive placement.');
        record.state = 'withdrawn';
        const entry = await tx.appendEntry(id, { kind: 'aimo.receipt', data: record.receipt,
          model: [{ role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: content(record.receipt) }] }] });
        record.entryId = String(entry.id); record.state = 'written';
        return 'done';
      }
      record.state = 'submitting';
      return 'submit';
    }, commitContext);
    if (state === 'done') return;
    this.options.crash?.('submitting');
    const conversation = await harness.conversation(id, BACKGROUND_CONTEXT);
    if (!conversation) throw new Error('Execution conversation is missing.');
    const receipts = await harness.snapshot(RuntimeReceipts, id, BACKGROUND_CONTEXT);
    const submission = await conversation.submit({ type: 'input', whenBusy: 'steer', requestId: receiptId,
      content: content(receipts!.receipts[receiptId]!.receipt) }, commitContext);
    this.options.crash?.('submitted');
    const current = await submission.status(BACKGROUND_CONTEXT);
    await harness.commit(async tx => {
      const receipts = await tx.doc(RuntimeReceipts, id);
      const record = receipts.receipts[receiptId]!;
      this.applySubmission(record, current);
      const status = await tx.doc(RuntimeStatus, id);
      if (current.entry !== undefined && status.state === 'idle') {
        status.state = nextStatus(status.state, 'receipt_input_placed'); status.revision++;
      }
    }, commitContext);
    if (current.status === 'unanswered' && current.entry === undefined) await this.recoverLocked(context, receiptId);
  }

  private applySubmission(record: StoredReceipt, submission: SubmissionRecord): void {
    record.submissionId = String(submission.id);
    if (submission.entry !== undefined) { record.entryId = String(submission.entry); record.state = 'placed'; }
    else record.state = submission.status === 'queued' ? 'queued' : 'withdrawn';
  }

  async stop(context: HostContext): Promise<void> {
    const commitContext = this.options.writeContext?.(context) ?? BACKGROUND_CONTEXT;
    await this.options.gate.run(context, async () => {
      const id = this.options.conversationId(context.conversationId);
      const shouldStop = await this.options.harness.commit(async tx => {
        const status = await tx.doc(RuntimeStatus, id);
        if (status.state === 'delivered' || status.state === 'stopped') return false;
        if (status.state !== 'stopping') {
          status.state = nextStatus(status.state, 'stop_requested'); status.stopRevision++; status.revision++;
        }
        return true;
      }, commitContext);
      if (!shouldStop) return;
      const conversation = await this.options.harness.conversation(id, BACKGROUND_CONTEXT);
      if (!conversation) throw new Error('Execution conversation is missing.');
      await conversation.abort(commitContext);
      const receipts = await this.options.harness.snapshot(RuntimeReceipts, id, BACKGROUND_CONTEXT);
      for (const [receiptId, record] of Object.entries(receipts?.receipts ?? {})) {
        if (['pending', 'submitting', 'queued', 'withdrawn'].includes(record.state)) await this.recoverLocked(context, receiptId);
      }
      await this.options.onStop?.(context);
      await this.transitionInGate(context, 'stop_finished');
    });
  }

  async recoverConversation(context: HostContext): Promise<void> {
    await this.options.gate.run(context, () => this.recoverConversationInGate(context));
  }

  async recoverConversationInGate(context: HostContext): Promise<void> {
    const commitContext = this.options.writeContext?.(context) ?? BACKGROUND_CONTEXT;
    const id = this.options.conversationId(context.conversationId);
    const receipts = await this.options.harness.snapshot(RuntimeReceipts, id, BACKGROUND_CONTEXT);
    for (const [receiptId, record] of Object.entries(receipts?.receipts ?? {})) {
      if (!['written', 'placed'].includes(record.state)) await this.recoverLocked(context, receiptId);
    }
    await this.options.harness.commit(async tx => {
      const status = await tx.doc(RuntimeStatus, id);
      const live = await tx.doc(LiveDoc, id);
      const event = live.run ? 'receipt_input_placed' : 'run_ended';
      const next = nextStatus(status.state, event);
      if (next !== status.state) { status.state = next; status.revision++; }
    }, commitContext);
  }

  async recover(): Promise<void> {
    const ids = await this.options.harness.commit(async tx => {
      const ids: ConversationId[] = [];
      let cursor: Cursor | undefined;
      do {
        const page = await tx.scanConversations({}, 100, cursor);
        ids.push(...page.items.map(conversation => conversation.id)); cursor = page.next;
      } while (cursor !== undefined);
      return ids;
    }, BACKGROUND_CONTEXT);
    for (const id of ids) {
      const identity = await this.options.harness.snapshot(RuntimeIdentity, id, BACKGROUND_CONTEXT);
      if (!identity?.conversationId) continue;
      const context = { ...identity };
      const status = await this.options.harness.snapshot(RuntimeStatus, id, BACKGROUND_CONTEXT);
      if (status?.state === 'stopping') await this.stop(context);
      await this.recoverConversation(context);
    }
  }
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DeviceGateway } from '../gateway.js';
import type { ExecutionRecord } from '../records.js';
import type { Store } from '../store.js';
import { ExecutionIdentityLedger, type OutboxClaim } from './execution-identity.js';

export interface OutboxDependencies {
  withDispatchGate?(record: ExecutionRecord, work: () => Promise<void>): Promise<void>;
  authorizeDispatch(record: ExecutionRecord): boolean | Promise<boolean>;
  revalidateDispatch?(record: ExecutionRecord): boolean;
  deliverReceipt(item: OutboxClaim): Promise<void>;
  settlement(record: ExecutionRecord): { revision: number; receipt: Parameters<ExecutionIdentityLedger['enqueueNotification']>[2] } | undefined;
}

export class HostOutboxWorker {
  private pendingDrain?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly store: Pick<Store, 'get' | 'put' | 'transaction'>,
    private readonly ledger: ExecutionIdentityLedger,
    private readonly gateway: Pick<DeviceGateway, 'submit' | 'control'>,
    private readonly dependencies: OutboxDependencies,
    private readonly onError: (error: unknown) => void,
  ) {}

  recordSettlement(record: ExecutionRecord): void {
    // The periodic sweep revisits every link; an already recorded settlement revision has nothing left to write.
    if (this.store.get('notification_outbox', `receipt:${record.submit.executionId}:${record.snapshot.revision}`)) return;
    const settlement = this.dependencies.settlement(record);
    if (!settlement) return;
    this.ledger.settle(record.submit.executionId, settlement.revision, settlement.receipt, () => {
      this.store.put('execution', record.submit.executionId, record);
      this.store.put('host_settled_receipt', record.submit.executionId, settlement.receipt);
    });
  }

  drain(): Promise<void> {
    if (this.pendingDrain) return this.pendingDrain;
    const drain = this.drainOnce();
    this.pendingDrain = drain;
    void drain.finally(() => { if (this.pendingDrain === drain) this.pendingDrain = undefined; }).catch(() => {});
    return drain;
  }

  private async drainOnce(): Promise<void> {
    let item: OutboxClaim | undefined;
    while ((item = this.ledger.claim('dispatch_outbox', 30_000))) {
      const claim = item;
      const dispatch = async () => {
        const record = this.store.get<ExecutionRecord>('execution', claim.executionId)!;
        if (record.sent) this.gateway.control(record, record.cancelRequested);
        else if (!record.result) {
          // `sent` is persisted under this gate before any device I/O, so an unsent execution never reached the host.
          // A cancelled or expired one settles here as not dispatched; the gateway records that settlement.
          const settleUnsent = record.cancelRequested || Date.parse(record.submit.deadlineUtc) <= Date.now();
          if (!settleUnsent) {
            // A refusal is retried at the next lease until the deadline settles the execution as timed out.
            if (!await this.dependencies.authorizeDispatch(record)) return;
            if (this.dependencies.revalidateDispatch && !this.dependencies.revalidateDispatch(record)) return;
          }
          this.gateway.submit(record);
        }
        this.ledger.ack('dispatch_outbox', claim.id, claim.claimToken);
      };
      {
        const record = this.store.get<ExecutionRecord>('execution', claim.executionId)!;
        if (this.dependencies.withDispatchGate) await this.dependencies.withDispatchGate(record, dispatch);
        else await dispatch();
      }
    }
    for (const link of this.ledger.links().filter(link => link.linkState !== 'orphaned')) {
      const record = this.store.get<ExecutionRecord>('execution', link.executionId);
      if (!record) continue;
      // One divergent settlement must not stop the sweep for every other execution.
      try { this.recordSettlement(record); } catch (error) { try { this.onError(error); } catch {} }
    }
    while ((item = this.ledger.claim('notification_outbox', 30_000))) {
      try {
        await this.dependencies.deliverReceipt(item);
        this.ledger.ack('notification_outbox', item.id, item.claimToken);
      } catch (error) {
        this.store.put('host_receipt_delivery_failure', item.id, { receiptId: item.id, failedAt: Date.now(),
          message: error instanceof Error ? error.message : String(error) });
        try { this.onError(error); } catch {}
      }
    }
  }

  async start(): Promise<void> {
    if (this.timer) return;
    // Startup must not exit the service on an outbox error; the periodic drain retries.
    await this.drain().catch(error => { try { this.onError(error); } catch {} });
    this.timer = setInterval(() => { void this.drain().catch(this.onError); }, 1000);
    this.timer.unref();
  }

  async close(): Promise<void> { clearInterval(this.timer); this.timer = undefined; await this.pendingDrain; }
}

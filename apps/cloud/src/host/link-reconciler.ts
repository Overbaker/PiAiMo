// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionIntent, HostContext } from '@aimo/host-api';
import type { DurableLink, DurablePair, ExecutionIdentityRecord } from './execution-identity.js';
import { ExecutionIdentityLedger } from './execution-identity.js';

export type { DurableLinkBridge } from '@aimo/host-api';
import type { DurableLinkBridge } from '@aimo/host-api';
export type AdmissionBoundary = 'after_admission' | 'after_link_creation' | 'before_ledger_ack';

export class ExecutionLinkReconciler {
  private tail: Promise<void> = Promise.resolve();
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly ledger: ExecutionIdentityLedger,
    private readonly durable: DurableLinkBridge,
    private readonly onError: (error: unknown) => void,
  ) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work);
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }

  link(executionId: string, crash?: (boundary: AdmissionBoundary) => void): Promise<void> {
    return this.serialize(async () => {
      const record = this.ledger.byExecutionId(executionId);
      if (!record) throw new Error('Execution identity is missing.');
      try {
        const pair = this.ledger.reserveLink(executionId);
        await this.durable.ensureLinkAndTracker(record, pair);
        crash?.('after_link_creation');
        crash?.('before_ledger_ack');
        this.ledger.markLinked(executionId);
      } catch (error) { this.ledger.blockAdmission(); throw error; }
    });
  }

  reconcile(): Promise<void> {
    return this.serialize(async () => {
      const snapshot = await this.durable.read();
      const plan = this.ledger.reconcile(snapshot.pair, snapshot.links);
      if (!plan.admissionBlocked) {
        if (this.durable.receiptCommitted) await this.ledger.reconcileNotifications(id => this.durable.receiptCommitted!(id));
        return;
      }
      this.ledger.blockAdmission();
      try {
        if (snapshot.pair.pairId !== this.ledger.pair().pairId) {
          const synchronization = plan.actions.find(action => action.kind === 'synchronize_pair');
          if (synchronization?.kind === 'synchronize_pair') {
            this.ledger.synchronizePair(synchronization.pair);
            await this.durable.synchronizePair(synchronization.pair);
          }
        }
        for (const action of plan.actions) {
          switch (action.kind) {
            case 'create_link_and_tracker': {
              const record = this.ledger.byExecutionId(action.executionId)!;
              const pair = this.ledger.reserveLink(action.executionId);
              await this.durable.ensureLinkAndTracker(record, pair);
              break;
            }
            case 'mark_linked': this.ledger.markLinked(action.executionId); break;
            case 'mark_orphaned':
              if (action.side === 'ledger') this.ledger.markOrphaned(action.executionId);
              else await this.durable.orphan(action.executionId);
              break;
            case 'synchronize_pair': {
              const pair = { ...action.pair, linkSeq: Math.max(action.pair.linkSeq, this.ledger.pair().linkSeq) };
              this.ledger.blockAdmission();
              this.ledger.synchronizePair(pair);
              await this.durable.synchronizePair(pair);
              break;
            }
          }
        }
        const repaired = await this.durable.read();
        if (this.ledger.reconcile(repaired.pair, repaired.links).admissionBlocked) throw new Error('Execution storage reconciliation did not converge.');
        if (this.durable.receiptCommitted) await this.ledger.reconcileNotifications(id => this.durable.receiptCommitted!(id));
      } catch (error) { this.ledger.blockAdmission(); throw error; }
    });
  }

  async start(): Promise<void> {
    if (this.timer) return;
    await this.reconcile();
    this.timer = setInterval(() => {
      if (this.ledger.reconciliationRequired || this.ledger.pendingLinks(5000).length > 0) {
        void this.reconcile().catch(this.onError);
      }
    }, 30_000);
    this.timer.unref();
  }

  async close(): Promise<void> { clearInterval(this.timer); this.timer = undefined; await this.tail; }
}

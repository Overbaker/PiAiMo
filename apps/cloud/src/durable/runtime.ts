// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionReceipt, HostContext, HostApi } from '@aimo/host-api';
import type { ExecutionEnv } from '@aimo/durable-host';
import type { ConversationId, Harness } from '@aimo/durable-host';
import { startExecutionRuntime, type ExecutionRuntimeOptions } from '@aimo/durable-host';
import { ConversationGate } from '../host/conversation-gate.js';
import { activeCommitCheck, captureSessionCommitFence, commitAfterAwait, sharedConversationGate } from '../host/commit-after-await.js';
import { guardedCommitContext } from '@aimo/durable-host';
import { DurableExecutionLinks } from '../host/durable-links.js';
import { createSessionHostServices, type SessionHostOptions } from '../host/session-services.js';
import type { AffectedTarget } from '../host/affected-targets.js';
import type { ExecutionRecord } from '../records.js';

export class SettlementLinkMissingError extends Error {
  readonly code = 'settlement_link_missing';
  constructor(readonly executionId: string) {
    super(`Settlement link missing for execution ${executionId}`);
  }
}

export function settlementIdentity(ledger: Pick<import('../host/execution-identity.js').ExecutionIdentityLedger, 'byExecutionId'>, executionId: string) {
  const link = ledger.byExecutionId(executionId);
  if (!link) throw new SettlementLinkMissingError(executionId);
  return link.identity;
}

export interface CloudDurableRuntimeOptions<TEnvironment extends ExecutionEnv>
  extends Omit<ExecutionRuntimeOptions, 'mount' | 'onReceipt'> {
  services: Omit<SessionHostOptions<TEnvironment>, 'durable' | 'deliverReceipt' | 'gate' | 'interactions'> & {
    interactions?: SessionHostOptions<TEnvironment>['interactions'];
  };
  interactions?(ports: { harness: Harness; gate: ConversationGate; host: () => HostApi<TEnvironment>; scope: () => ReturnType<typeof createSessionHostServices<TEnvironment>>['scope'] }): SessionHostOptions<TEnvironment>['interactions'];
  guardHost?(host: HostApi<TEnvironment>, harness: Harness): HostApi<TEnvironment>;
  receiptsReady?(receipts: import('@aimo/durable-host').ExecutionReceiptRuntime): void;
  recoverInteractions?(harness: Harness, storage: Awaited<ReturnType<typeof startExecutionRuntime>>['storage']): Promise<void>;
  onReceipt?(context: HostContext, executionId: string, receipt: ExecutionReceipt): Promise<void>;
}

export async function startDurableRuntime<TEnvironment extends ExecutionEnv>(options: CloudDurableRuntimeOptions<TEnvironment>) {
  let services: ReturnType<typeof createSessionHostServices<TEnvironment>> | undefined;
  let deliver!: (context: HostContext, executionId: string, revision: number, receipt: ExecutionReceipt) => Promise<void>;
  let setDeliver!: (value: typeof deliver) => void;
  const receiptReady = new Promise<void>(resolve => { setDeliver = value => { deliver = value; resolve(); }; });
  const runtime = await startExecutionRuntime({ ...options,
    writeContext: context => {
      const fence = captureSessionCommitFence(options.services.sessions, context);
      return guardedCommitContext(() => {
        const allowed = commitAfterAwait(fence, () => undefined, { allowLocked: true });
        if (!allowed.ok) throw new Error(allowed.error.message);
      });
    },
    mount(harness, tracker, storage) {
      const durable = new DurableExecutionLinks(harness, tracker, executionId => {
        const binding = options.services.sessions.store.require<{ targetRef: string }>('host_execution_target', executionId);
        return binding.targetRef;
      }, options.conversationId, (context, intent) => {
        const fence = captureSessionCommitFence(options.services.sessions, context);
        const affected = (intent.normalizedCommand as unknown as { affectedTargets: AffectedTarget[] }).affectedTargets;
        const admissionCheck = activeCommitCheck({ affected });
        return guardedCommitContext(() => {
          admissionCheck();
          const allowed = commitAfterAwait(fence, () => {
            for (const effect of affected) options.services.sessions.auth.useDevice(context.principalId, effect.target.deviceId, context.projectId);
          }, { affected });
          if (!allowed.ok) throw new Error(allowed.error.message);
        });
      });
      const gate = sharedConversationGate(options.services.sessions.store);
      const interactions = options.interactions?.({ harness, gate, host: () => {
        if (!services) throw new Error('Session host is not mounted.');
        return services.host;
      }, scope: () => {
        if (!services) throw new Error('Session scope is not mounted.');
        return services.scope;
      } }) ?? options.services.interactions;
      if (!interactions) throw new Error('Durable runtime requires interaction and environment services.');
      services = createSessionHostServices({ ...options.services, interactions, durable, gate,
        async deliverReceipt(item) {
          await receiptReady;
          if (!services) throw new Error('Session host is not mounted.');
          const identity = settlementIdentity(services.ledger, item.executionId);
          const run = options.services.sessions.store.require<{ principalId: string }>('run',
            options.services.sessions.store.require<ExecutionRecord>('execution', item.executionId).submit.runId);
          const context = { tenant: identity.tenant, projectId: identity.projectId, conversationId: identity.conversationId, principalId: run.principalId };
          const receipt = item.payload as unknown as ExecutionReceipt;
          const match = /^receipt:.+:([0-9]+)$/.exec(item.id);
          if (!match) throw new Error('Invalid settlement notification identity.');
          await deliver(context, item.executionId, Number(match[1]), receipt);
        },
      });
      if (options.guardHost) services.host = options.guardHost(services.host, harness);
      return { ...services,
        bindReceipts: options.receiptsReady,
        async start() { await services!.links.start(); await options.recoverInteractions?.(harness, storage); },
      };
    },
  });
  setDeliver((context, id, revision, receipt) => runtime.receipts.deliver(context, id, revision, receipt));
  try { await services!.outboxes.start(); }
  catch (error) { await runtime.close(); throw error; }
  return { ...runtime, services: services!,
    recordGatewaySettlement: (record: ExecutionRecord) => services!.recordGatewaySettlement(record),
  };
}

export type DurableConversationResolver = (logicalId: string) => ConversationId;
